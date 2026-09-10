#!/usr/bin/env python3
"""Pack or unpack a portable 흙캡 .heukcap archive."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import zipfile
from pathlib import Path


AGENT_GUIDE = """# 흙캡 프로젝트를 AI 에이전트에게 맡기기

이 `.heukcap` 파일은 ZIP 형식의 휴대용 흙캡 프로젝트입니다. 원본 영상과 편집 정보를 보존한 채 복사본에서 작업하세요.

## 들어 있는 자료

- `project.json`: 프로젝트 이름, 녹화 크기, 길이와 원본 정보
- `edit.json`: 클립 순서, 자막, 화면·커서·클릭 효과 설정
- `media/`: 원본 영상과 음성
- `events/pointer.json`: 시간별 커서 좌표
- `events/clicks.json`: 실제 클릭 시각과 좌표

## 권장 작업

1. 원본 `.heukcap` 파일을 수정하지 말고 별도 폴더에 안전하게 해제합니다.
2. 자막은 로컬 음성인식 도구로 한 번 전사합니다. 들리는 발화를 요약·생략·재작성하지 않고 반복·짧은 말·추임새도 보존하며, 불명확한 부분은 삭제하지 않고 `[불명확]`으로 남깁니다.
3. 요청문에 선택 자막 스타일이 있으면 프리셋 이름과 색·위치 기준을 `edit.json`에 반영합니다.
4. 음성이 있으면 약한 기본값으로 배경 잡음과 음량을 한 번 보정합니다. 여러 설정이나 전후 후보를 만들지 않습니다.
5. 매뉴얼은 클릭 시각과 화면 변화 지점의 대표 프레임, 주변 음성을 함께 사용해 프로젝트 이름의 휴대용 HTML로 만듭니다.
6. 개인정보 선별·삭제는 기본 작업에 포함하지 않고 원본 화면을 그대로 사용합니다.
7. 요청한 산출물만 한 번 만들고, 파일이 생성되고 열리는지만 한 번 확인합니다.
8. 수정된 새 `.heukcap`을 만들고 최종 MP4를 한 번 렌더링합니다.
9. 여러 후보 생성, 전체 영상 반복 분석, 전후 비교, 해시 대조와 중복 검증은 기본적으로 수행하지 않습니다.

함께 배포되는 `heukcap-project` 에이전트 스킬이 설치되어 있다면 해당 스킬을 사용하세요.
"""


def project_files(project_dir: Path):
    for relative in (Path("project.json"), Path("edit.json")):
        path = project_dir / relative
        if path.is_file():
            yield path, relative
    for folder in ("media", "events"):
        root = project_dir / folder
        if not root.exists():
            continue
        for path in root.rglob("*"):
            if path.is_file():
                yield path, path.relative_to(project_dir)


def pack(project_dir: Path, output: Path) -> None:
    if not (project_dir / "project.json").exists():
        raise RuntimeError("project.json이 없는 흙캡 프로젝트입니다.")
    output.parent.mkdir(parents=True, exist_ok=True)
    handle, temp_name = tempfile.mkstemp(prefix=output.stem + "-", suffix=".tmp", dir=output.parent)
    os.close(handle)
    temp_path = Path(temp_name)
    try:
        with zipfile.ZipFile(temp_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=3) as archive:
            for path, relative in project_files(project_dir):
                archive.write(path, relative.as_posix())
            manifest_path = project_dir / "project.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            context = {
                "format": "heukcap-agent-context",
                "version": 1,
                "projectName": manifest.get("name", "흙캡 프로젝트"),
                "duration": manifest.get("duration", 0),
                "width": manifest.get("width", 0),
                "height": manifest.get("height", 0),
                "fps": manifest.get("fps", 0),
                "hasAudio": bool(manifest.get("hasAudio", False)),
                "captureMode": manifest.get("captureMode", "full"),
                "privacy": {"defaultProcessing": "local", "externalUpload": "requires-user-consent"},
            }
            archive.writestr("agent/README.md", AGENT_GUIDE)
            archive.writestr("agent/context.json", json.dumps(context, ensure_ascii=False, indent=2))
        temp_path.replace(output)
    finally:
        temp_path.unlink(missing_ok=True)


def unpack(archive_path: Path, output_dir: Path) -> None:
    output_dir.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(archive_path, "r") as archive:
        base = output_dir.resolve()
        for member in archive.infolist():
            destination = (output_dir / member.filename).resolve()
            if base not in destination.parents and destination != base:
                raise RuntimeError("안전하지 않은 프로젝트 파일 경로입니다.")
        archive.extractall(output_dir)


def main() -> int:
    if len(sys.argv) != 4 or sys.argv[1] not in {"pack", "unpack"}:
        print("Usage: project_package.py pack|unpack INPUT OUTPUT", file=sys.stderr)
        return 2
    try:
        if sys.argv[1] == "pack":
            pack(Path(sys.argv[2]).resolve(), Path(sys.argv[3]).resolve())
        else:
            unpack(Path(sys.argv[2]).resolve(), Path(sys.argv[3]).resolve())
        print(str(Path(sys.argv[3]).resolve()))
        return 0
    except Exception as error:
        print(str(error), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
