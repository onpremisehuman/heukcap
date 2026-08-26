#!/usr/bin/env python3
"""Pack or unpack a portable 흙캡 .heukcap archive."""

from __future__ import annotations

import os
import sys
import tempfile
import zipfile
from pathlib import Path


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
