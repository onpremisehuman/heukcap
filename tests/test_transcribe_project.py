import importlib.util
import tempfile
import unittest
from pathlib import Path


SCRIPT_PATH = Path(__file__).resolve().parents[1] / "scripts" / "transcribe_project.py"
SPEC = importlib.util.spec_from_file_location("transcribe_project", SCRIPT_PATH)
MODULE = importlib.util.module_from_spec(SPEC)
assert SPEC and SPEC.loader
SPEC.loader.exec_module(MODULE)


class TranscriptionScriptTests(unittest.TestCase):
    def test_srt_parser_preserves_repeats_fillers_and_marks_blank_segments(self):
        content = """1
00:00:00,000 --> 00:00:01,200
어, 어, 잠깐만요

2
00:00:01,300 --> 00:00:02,000
네 네

3
00:00:02,100 --> 00:00:02,800

"""
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "captions.srt"
            path.write_text(content, encoding="utf-8")
            subtitles = MODULE.parse_srt(path)

        self.assertEqual([item["text"] for item in subtitles], ["어, 어, 잠깐만요", "네 네", "[불명확]"])
        self.assertEqual(subtitles[0]["start"], 0.0)
        self.assertEqual(subtitles[-1]["end"], 2.8)

    def test_timestamp_parser_accepts_comma_and_period(self):
        self.assertEqual(MODULE.parse_srt_timestamp("01:02:03,450"), 3723.45)
        self.assertEqual(MODULE.parse_srt_timestamp("00:00:04.125"), 4.125)


if __name__ == "__main__":
    unittest.main()
