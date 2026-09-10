#!/usr/bin/env python3
"""Inspect, unpack, repack, and render a portable HeukCap project."""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path, PurePosixPath


for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")


def safe_members(archive: zipfile.ZipFile) -> list[zipfile.ZipInfo]:
    members = archive.infolist()
    for member in members:
        name = PurePosixPath(member.filename)
        if name.is_absolute() or ".." in name.parts or not name.parts:
            raise RuntimeError(f"안전하지 않은 패키지 경로입니다: {member.filename}")
    return members


def read_json(archive: zipfile.ZipFile, name: str, default):
    try:
        return json.loads(archive.read(name).decode("utf-8"))
    except KeyError:
        return default


def inspect_project(archive_path: Path) -> dict:
    with zipfile.ZipFile(archive_path, "r") as archive:
        members = safe_members(archive)
        names = {member.filename.rstrip("/") for member in members}
        if "project.json" not in names:
            raise RuntimeError("project.json이 없는 흙캡 프로젝트입니다.")
        manifest = read_json(archive, "project.json", {})
        edit = read_json(archive, "edit.json", {})
        clicks = read_json(archive, "events/clicks.json", [])
        pointers = read_json(archive, "events/pointer.json", [])
        media = sorted(name for name in names if name.startswith("media/") and name != "media")
        return {
            "archive": str(archive_path.resolve()),
            "name": manifest.get("name", "흙캡 프로젝트"),
            "duration": manifest.get("duration", 0),
            "size": [manifest.get("width", 0), manifest.get("height", 0)],
            "fps": manifest.get("fps", 0),
            "hasAudio": bool(manifest.get("hasAudio", False)),
            "captureMode": manifest.get("captureMode", "full"),
            "clicks": len(clicks) if isinstance(clicks, list) else 0,
            "pointerSamples": len(pointers) if isinstance(pointers, list) else 0,
            "subtitles": len(edit.get("subtitles", [])) if isinstance(edit, dict) else 0,
            "media": media,
            "agentGuide": "agent/README.md" in names,
        }


def unpack_project(archive_path: Path, output_dir: Path) -> None:
    output_dir.mkdir(parents=True, exist_ok=True)
    base = output_dir.resolve()
    with zipfile.ZipFile(archive_path, "r") as archive:
        for member in safe_members(archive):
            destination = (output_dir / member.filename).resolve()
            if destination != base and base not in destination.parents:
                raise RuntimeError(f"안전하지 않은 패키지 경로입니다: {member.filename}")
        archive.extractall(output_dir)
    (output_dir / "agent-output").mkdir(exist_ok=True)


def project_files(project_dir: Path):
    base = project_dir.resolve()
    for relative in (Path("project.json"), Path("edit.json")):
        path = project_dir / relative
        if path.is_file():
            yield path, relative
    for folder in ("media", "events", "agent"):
        root = project_dir / folder
        if not root.is_dir():
            continue
        for path in root.rglob("*"):
            if not path.is_file():
                continue
            resolved = path.resolve()
            if base not in resolved.parents:
                raise RuntimeError(f"프로젝트 밖을 가리키는 파일입니다: {path}")
            yield path, path.relative_to(project_dir)


def pack_project(project_dir: Path, output_path: Path) -> Path:
    if not (project_dir / "project.json").is_file():
        raise RuntimeError("project.json이 없는 흙캡 프로젝트입니다.")
    if not (project_dir / "edit.json").is_file():
        raise RuntimeError("edit.json이 없어 편집 결과를 패키징할 수 없습니다.")
    if output_path.suffix.lower() != ".heukcap":
        output_path = output_path.with_suffix(".heukcap")
    output_path.parent.mkdir(parents=True, exist_ok=True)
    handle, temp_name = tempfile.mkstemp(
        prefix=f"{output_path.stem}-", suffix=".tmp", dir=output_path.parent
    )
    os.close(handle)
    temp_path = Path(temp_name)
    try:
        with zipfile.ZipFile(
            temp_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=3
        ) as archive:
            for path, relative in project_files(project_dir):
                archive.write(path, relative.as_posix())
        temp_path.replace(output_path)
    finally:
        temp_path.unlink(missing_ok=True)
    return output_path.resolve()


def renderer_home(explicit_home: Path | None) -> Path:
    candidates: list[Path] = []
    if explicit_home is not None:
        candidates.append(explicit_home)
    configured_home = os.environ.get("HEUKCAP_HOME")
    if configured_home:
        candidates.append(Path(configured_home))
    try:
        candidates.append(Path(__file__).resolve().parents[3])
    except IndexError:
        pass
    program_files = os.environ.get("ProgramFiles")
    if program_files:
        candidates.append(Path(program_files) / "흙캡")

    checked: list[str] = []
    for candidate in candidates:
        home = candidate.expanduser().resolve()
        if str(home) in checked:
            continue
        checked.append(str(home))
        if (home / "scripts" / "render_project.py").is_file():
            return home
    locations = ", ".join(checked) if checked else "확인 가능한 경로 없음"
    raise RuntimeError(
        "흙캡 렌더러를 찾지 못했습니다. 흙캡을 설치하거나 "
        f"--heukcap-home을 지정하세요. 확인 경로: {locations}"
    )


def safe_output_name(value: str) -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", value).strip(" .")
    return cleaned or "흙캡_프로젝트"


def available_output_path(path: Path) -> Path:
    if not path.exists():
        return path
    for index in range(1, 1000):
        candidate = path.with_name(f"{path.stem}_{index:03d}{path.suffix}")
        if not candidate.exists():
            return candidate
    raise RuntimeError(f"빈 결과 파일명을 만들 수 없습니다: {path.parent}")


def render_project(
    project_dir: Path, explicit_home: Path | None, output_path: Path | None
) -> tuple[Path, Path]:
    if not (project_dir / "project.json").is_file():
        raise RuntimeError("project.json이 없는 흙캡 프로젝트입니다.")
    if not (project_dir / "edit.json").is_file():
        raise RuntimeError("edit.json이 없어 렌더링할 수 없습니다.")

    home = renderer_home(explicit_home)
    renderer = home / "scripts" / "render_project.py"
    runtime_root = home / "runtime"
    bundled_python = runtime_root / "python" / "python.exe"
    python = bundled_python if bundled_python.is_file() else Path(sys.executable)
    environment = os.environ.copy()
    environment.update(
        {
            "PYTHONNOUSERSITE": "1",
            "PYTHONDONTWRITEBYTECODE": "1",
            "PYTHONUTF8": "1",
        }
    )
    if bundled_python.is_file():
        environment["PYTHONHOME"] = str(runtime_root / "python")
        environment["HEUKCAP_FFMPEG"] = str(runtime_root / "ffmpeg.exe")
        environment["HEUKCAP_FFPROBE"] = str(runtime_root / "ffprobe.exe")

    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    completed = subprocess.run(
        [str(python), str(renderer), str(project_dir.resolve())],
        cwd=project_dir,
        env=environment,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        creationflags=creationflags,
        check=False,
    )
    if completed.returncode != 0:
        detail = completed.stderr.strip() or completed.stdout.strip()
        raise RuntimeError(f"흙캡 렌더링 실패: {detail or completed.returncode}")
    lines = [line.strip() for line in completed.stdout.splitlines() if line.strip()]
    rendered = Path(lines[-1]).resolve() if lines else Path()
    if not rendered.is_file():
        raise RuntimeError("렌더러가 완료됐지만 최종 MP4를 찾지 못했습니다.")

    if output_path is None:
        manifest = json.loads((project_dir / "project.json").read_text(encoding="utf-8"))
        project_name = safe_output_name(str(manifest.get("name", "흙캡_프로젝트")))
        output_path = project_dir / "agent-output" / f"{project_name}_완성.mp4"
    elif output_path.suffix.lower() != ".mp4":
        output_path = output_path.with_suffix(".mp4")
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path = available_output_path(output_path)
    if rendered != output_path.resolve():
        shutil.copy2(rendered, output_path)
    return output_path.resolve(), rendered


def main() -> int:
    parser = argparse.ArgumentParser(description="흙캡 프로젝트 점검·해제·패키징·렌더링 도구")
    subparsers = parser.add_subparsers(dest="command", required=True)
    inspect_parser = subparsers.add_parser("inspect")
    inspect_parser.add_argument("archive", type=Path)
    unpack_parser = subparsers.add_parser("unpack")
    unpack_parser.add_argument("archive", type=Path)
    unpack_parser.add_argument("output", type=Path)
    pack_parser = subparsers.add_parser("pack")
    pack_parser.add_argument("project", type=Path)
    pack_parser.add_argument("output", type=Path)
    render_parser = subparsers.add_parser("render")
    render_parser.add_argument("project", type=Path)
    render_parser.add_argument("--heukcap-home", type=Path)
    render_parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    try:
        if args.command == "inspect":
            print(json.dumps(inspect_project(args.archive), ensure_ascii=False, indent=2))
        elif args.command == "unpack":
            unpack_project(args.archive, args.output)
            print(str(args.output.resolve()))
        elif args.command == "pack":
            print(str(pack_project(args.project.resolve(), args.output.resolve())))
        else:
            output, renderer_output = render_project(
                args.project.resolve(), args.heukcap_home, args.output
            )
            print(json.dumps(
                {"output": str(output), "rendererOutput": str(renderer_output)},
                ensure_ascii=False,
            ))
        return 0
    except (OSError, RuntimeError, zipfile.BadZipFile, json.JSONDecodeError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    raise SystemExit(main())
