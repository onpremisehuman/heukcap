from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.request
from urllib.parse import urlparse
from pathlib import Path


MODEL_NAME = "ggml-small-q5_1.bin"
MODEL_URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/c521a4b02f422512d734391fdf08bb08c0862f68/ggml-small-q5_1.bin"
MODEL_HOST = "huggingface.co"
MODEL_PATH = "/ggerganov/whisper.cpp/resolve/c521a4b02f422512d734391fdf08bb08c0862f68/ggml-small-q5_1.bin"
MODEL_BYTES = 190_085_487
MODEL_SHA256 = "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb"


def write_progress(path: Path, status: str, percent: float, message: str, **extra) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {"status": status, "percent": round(max(0.0, min(100.0, percent)), 1), "message": message, **extra}
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary.replace(path)


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def download_model(model_root: Path, progress_path: Path) -> Path:
    model_root.mkdir(parents=True, exist_ok=True)
    model_path = model_root / MODEL_NAME
    partial_path = model_root / f"{MODEL_NAME}.part"
    if model_path.is_file() and model_path.stat().st_size == MODEL_BYTES:
        if file_sha256(model_path) == MODEL_SHA256:
            write_progress(progress_path, "ready", 100, "한국어 자막 모델이 준비되어 있습니다.", modelInstalled=True)
            return model_path
        model_path.unlink()

    existing = partial_path.stat().st_size if partial_path.exists() else 0
    endpoint = urlparse(MODEL_URL)
    if endpoint.scheme != "https" or endpoint.hostname != MODEL_HOST or endpoint.path != MODEL_PATH:
        raise RuntimeError("자막 모델 주소가 허용된 HTTPS 주소가 아닙니다.")
    request = urllib.request.Request(MODEL_URL, headers={"User-Agent": "HeukCap/0.4 local transcription"})
    if 0 < existing < MODEL_BYTES:
        request.add_header("Range", f"bytes={existing}-")
    # The endpoint is validated against the fixed HTTPS host/path immediately above.
    response = urllib.request.urlopen(request, timeout=60)  # nosemgrep: python.lang.security.audit.dynamic-urllib-use-detected.dynamic-urllib-use-detected
    append = existing > 0 and getattr(response, "status", 200) == 206
    if not append:
        existing = 0
    mode = "ab" if append else "wb"
    downloaded = existing
    with response, partial_path.open(mode) as destination:
        while True:
            block = response.read(1024 * 1024)
            if not block:
                break
            destination.write(block)
            downloaded += len(block)
            write_progress(
                progress_path,
                "downloading",
                downloaded / MODEL_BYTES * 100,
                f"한국어 자막 모델 내려받는 중 · {downloaded // (1024 * 1024)} / {MODEL_BYTES // (1024 * 1024)} MB",
                bytesDownloaded=downloaded,
                totalBytes=MODEL_BYTES,
                modelInstalled=False,
            )
    if downloaded != MODEL_BYTES:
        raise RuntimeError(f"모델 크기가 올바르지 않습니다: {downloaded} / {MODEL_BYTES} bytes")
    write_progress(progress_path, "verifying", 99, "내려받은 자막 모델을 한 번 확인하는 중입니다.", modelInstalled=False)
    actual_hash = file_sha256(partial_path)
    if actual_hash != MODEL_SHA256:
        partial_path.unlink(missing_ok=True)
        raise RuntimeError("자막 모델 SHA-256이 공식 값과 일치하지 않습니다.")
    partial_path.replace(model_path)
    write_progress(progress_path, "ready", 100, "한국어 자막 모델 준비 완료", modelInstalled=True)
    return model_path


def parse_srt_timestamp(value: str) -> float:
    match = re.fullmatch(r"(\d+):(\d+):(\d+)[,.](\d+)", value.strip())
    if not match:
        raise ValueError(f"잘못된 SRT 시각: {value}")
    hours, minutes, seconds, milliseconds = map(int, match.groups())
    return hours * 3600 + minutes * 60 + seconds + milliseconds / 1000


def parse_srt(path: Path) -> list[dict]:
    content = path.read_text(encoding="utf-8-sig").replace("\r\n", "\n").strip()
    if not content:
        return []
    subtitles: list[dict] = []
    for block in re.split(r"\n\s*\n", content):
        lines = [line.strip() for line in block.splitlines() if line.strip()]
        timing_index = next((index for index, line in enumerate(lines) if "-->" in line), None)
        if timing_index is None:
            continue
        start_text, end_text = [part.strip() for part in lines[timing_index].split("-->", 1)]
        text = " ".join(lines[timing_index + 1 :]).strip()
        if not text:
            text = "[불명확]"
        subtitles.append({"start": parse_srt_timestamp(start_text), "end": parse_srt_timestamp(end_text), "text": text})
    return subtitles


def transcribe(project_dir: Path, model_root: Path, whisper: Path, ffmpeg: Path, progress_path: Path) -> dict:
    model_path = model_root / MODEL_NAME
    if not model_path.is_file() or model_path.stat().st_size != MODEL_BYTES:
        raise RuntimeError("한국어 자막 모델을 먼저 내려받아 주세요.")
    media_path = project_dir / "media" / "screen.mp4"
    if not media_path.is_file():
        raise RuntimeError("프로젝트 원본 영상을 찾지 못했습니다.")
    output_dir = project_dir / "agent-output"
    output_dir.mkdir(parents=True, exist_ok=True)
    work_dir = model_root.parents[1] / "transcription-work"
    work_dir.mkdir(parents=True, exist_ok=True)
    wav_path = work_dir / "input.wav"
    output_base = work_dir / "captions"
    work_srt_path = output_base.with_suffix(".srt")
    srt_path = output_dir / "local-captions.srt"
    transcript_path = output_dir / "local-transcript.json"
    for stale in (wav_path, work_srt_path):
        stale.unlink(missing_ok=True)
    write_progress(progress_path, "preparing", 2, "음성을 자막용 형식으로 준비하는 중입니다.", modelInstalled=True)
    conversion = subprocess.run(
        [str(ffmpeg), "-y", "-hide_banner", "-loglevel", "error", "-i", str(media_path), "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(wav_path)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
    )
    if conversion.returncode != 0:
        raise RuntimeError(f"음성 추출 실패: {conversion.stderr.strip()}")

    write_progress(progress_path, "transcribing", 5, "한국어 발화를 한 번 전사하는 중입니다.", modelInstalled=True)
    command = [
        str(whisper), "--model", str(model_path), "--file", str(wav_path), "--language", "ko",
        "--threads", str(max(2, min(8, os.cpu_count() or 4))), "--no-gpu", "--output-srt",
        "--output-file", str(output_base), "--max-len", "42", "--split-on-word", "--print-progress",
    ]
    process = subprocess.Popen(
        command,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
    )
    output_lines: list[str] = []
    assert process.stdout is not None
    for line in process.stdout:
        output_lines.append(line)
        match = re.search(r"progress\s*=\s*(\d+)%", line)
        if match:
            percent = 5 + int(match.group(1)) * 0.9
            write_progress(progress_path, "transcribing", percent, f"한국어 자막 만드는 중 · {match.group(1)}%", modelInstalled=True)
    return_code = process.wait()
    if return_code != 0:
        raise RuntimeError("자막 전사 실패: " + "".join(output_lines[-12:]).strip())
    if not work_srt_path.is_file():
        raise RuntimeError("전사가 끝났지만 SRT 파일을 찾지 못했습니다.")
    subtitles = parse_srt(work_srt_path)
    if not subtitles:
        raise RuntimeError("음성에서 자막 구간을 찾지 못했습니다.")
    shutil.copyfile(work_srt_path, srt_path)
    transcript_path.write_text(json.dumps(subtitles, ensure_ascii=False, indent=2), encoding="utf-8")
    wav_path.unlink(missing_ok=True)
    work_srt_path.unlink(missing_ok=True)
    result = {"subtitles": subtitles, "srtPath": str(srt_path), "transcriptPath": str(transcript_path), "count": len(subtitles)}
    write_progress(progress_path, "complete", 100, f"한국어 자막 {len(subtitles)}개를 만들었습니다.", modelInstalled=True, **result)
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description="흙캡 선택형 로컬 자막 도구")
    parser.add_argument("mode", choices=("download", "transcribe"))
    parser.add_argument("model_root", type=Path)
    parser.add_argument("progress_path", type=Path)
    parser.add_argument("--project-dir", type=Path)
    parser.add_argument("--whisper", type=Path)
    parser.add_argument("--ffmpeg", type=Path)
    args = parser.parse_args()
    try:
        if args.mode == "download":
            model_path = download_model(args.model_root, args.progress_path)
            print(json.dumps({"modelPath": str(model_path)}, ensure_ascii=False))
        else:
            if not args.project_dir or not args.whisper or not args.ffmpeg:
                raise RuntimeError("전사 실행 경로가 빠졌습니다.")
            result = transcribe(args.project_dir.resolve(), args.model_root.resolve(), args.whisper.resolve(), args.ffmpeg.resolve(), args.progress_path.resolve())
            print(json.dumps(result, ensure_ascii=False))
        return 0
    except Exception as error:
        write_progress(args.progress_path, "error", 0, str(error), modelInstalled=(args.model_root / MODEL_NAME).is_file())
        print(str(error), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
