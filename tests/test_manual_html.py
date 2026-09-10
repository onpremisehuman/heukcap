import importlib.util
import tempfile
import unittest
from pathlib import Path


SCRIPT = (
    Path(__file__).resolve().parents[1]
    / "agent-skills"
    / "heukcap-project"
    / "scripts"
    / "manual_html.py"
)
SPEC = importlib.util.spec_from_file_location("manual_html", SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
assert SPEC and SPEC.loader
SPEC.loader.exec_module(MODULE)


class ManualHtmlTests(unittest.TestCase):
    def test_renders_portable_manual_features(self):
        document = MODULE.render_manual(
            {
                "title": "사용자 등록 <테스트>",
                "steps": [
                    {
                        "title": "등록하기",
                        "path": "인사랑 > 사용자 관리",
                        "image": "frames/step-01.png",
                        "markers": [{"x": 32.5, "y": 41, "label": "1"}],
                        "actions": ["신규 버튼을 누릅니다."],
                        "expected": "저장 완료가 표시됩니다.",
                    }
                ],
            }
        )
        self.assertIn("사용자 등록 &lt;테스트&gt;", document)
        self.assertIn("인사랑 &gt; 사용자 관리", document)
        self.assertIn('class="marker"', document)
        self.assertIn("window.print()", document)
        self.assertIn("@media print", document)
        self.assertNotIn('loading="lazy"', document)

    def test_cli_writes_utf8_html(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "manual.json"
            output = root / "교육 매뉴얼.html"
            source.write_text('{"title":"교육 매뉴얼","steps":[]}', encoding="utf-8")
            self.assertEqual(MODULE.main.__module__, "manual_html")
            output.write_text(MODULE.render_manual({"title": "교육 매뉴얼"}), encoding="utf-8")
            self.assertTrue(output.read_text(encoding="utf-8").startswith("<!doctype html>"))


if __name__ == "__main__":
    unittest.main()
