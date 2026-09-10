#!/usr/bin/env python3

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from project_package import pack  # noqa: E402


class ProjectPackageTests(unittest.TestCase):
    def test_package_contains_agent_context_and_skill_can_inspect_it(self):
        fixture = ROOT / "tests" / "fixture_project"
        skill_script = ROOT / "agent-skills" / "heukcap-project" / "scripts" / "heukcap_project.py"
        with tempfile.TemporaryDirectory() as directory:
            archive_path = Path(directory) / "fixture.heukcap"
            unpacked = Path(directory) / "unpacked"
            pack(fixture, archive_path)
            with zipfile.ZipFile(archive_path, "r") as archive:
                self.assertIn("agent/README.md", archive.namelist())
                self.assertIn("agent/context.json", archive.namelist())
                context = json.loads(archive.read("agent/context.json").decode("utf-8"))
                self.assertEqual(context["format"], "heukcap-agent-context")
                self.assertEqual(context["privacy"]["defaultProcessing"], "local")

            inspected = subprocess.run(
                [sys.executable, str(skill_script), "inspect", str(archive_path)],
                check=True,
                capture_output=True,
                text=True,
                encoding="utf-8",
                env={**os.environ, "PYTHONUTF8": "1"},
            )
            summary = json.loads(inspected.stdout)
            self.assertTrue(summary["agentGuide"])
            self.assertGreater(summary["clicks"], 0)

            subprocess.run(
                [sys.executable, str(skill_script), "unpack", str(archive_path), str(unpacked)],
                check=True,
                capture_output=True,
                text=True,
                encoding="utf-8",
                env={**os.environ, "PYTHONUTF8": "1"},
            )
            self.assertTrue((unpacked / "agent-output").is_dir())
            self.assertTrue((unpacked / "project.json").is_file())

    def test_skill_repacks_an_agent_edited_copy_without_agent_outputs(self):
        fixture = ROOT / "tests" / "fixture_project"
        skill_script = ROOT / "agent-skills" / "heukcap-project" / "scripts" / "heukcap_project.py"
        with tempfile.TemporaryDirectory() as directory:
            source_archive = Path(directory) / "source.heukcap"
            unpacked = Path(directory) / "working-copy"
            output_archive = unpacked / "agent-output" / "edited.heukcap"
            pack(fixture, source_archive)
            subprocess.run(
                [sys.executable, str(skill_script), "unpack", str(source_archive), str(unpacked)],
                check=True,
                capture_output=True,
                text=True,
                encoding="utf-8",
                env={**os.environ, "PYTHONUTF8": "1"},
            )
            edit_path = unpacked / "edit.json"
            edit = json.loads(edit_path.read_text(encoding="utf-8"))
            edit["subtitles"] = [
                {"id": "agent-caption", "start": 0.2, "end": 1.2, "text": "에이전트 자막"}
            ]
            edit_path.write_text(json.dumps(edit, ensure_ascii=False, indent=2), encoding="utf-8")
            (unpacked / "agent-output" / "transcript.json").write_text("{}", encoding="utf-8")

            subprocess.run(
                [sys.executable, str(skill_script), "pack", str(unpacked), str(output_archive)],
                check=True,
                capture_output=True,
                text=True,
                encoding="utf-8",
                env={**os.environ, "PYTHONUTF8": "1"},
            )

            with zipfile.ZipFile(output_archive, "r") as archive:
                names = archive.namelist()
                repacked_edit = json.loads(archive.read("edit.json").decode("utf-8"))
            self.assertEqual(repacked_edit["subtitles"][0]["text"], "에이전트 자막")
            self.assertFalse(any(name.startswith("agent-output/") for name in names))


if __name__ == "__main__":
    unittest.main()
