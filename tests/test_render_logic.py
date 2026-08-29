#!/usr/bin/env python3

from __future__ import annotations

import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from render_project import (  # noqa: E402
    audio_filter_for_intervals,
    camera_at,
    draw_click_effect,
    draw_cursor,
    draw_subtitle,
    generate_zoom_segments,
    next_export_path,
    parse_subtitle_runs,
    prepare_pointer,
    sequence_intervals,
    write_render_progress,
)


class RenderLogicTests(unittest.TestCase):
    def test_pointer_preparation_preserves_recorded_positions_without_lag(self):
        samples = [
            {"t": 0.0, "x": 0.0, "y": 0.0},
            {"t": 0.1, "x": 120.0, "y": 40.0},
            {"t": 0.2, "x": 360.0, "y": 100.0},
        ]
        times, positions = prepare_pointer(samples)
        np.testing.assert_allclose(times, [0.0, 0.1, 0.2])
        np.testing.assert_allclose(positions, [[0.0, 0.0], [120.0, 40.0], [360.0, 100.0]])

    def test_export_names_are_korean_and_increment_per_project(self):
        with tempfile.TemporaryDirectory() as directory:
            exports = Path(directory)
            target_date = date(2026, 8, 28)
            self.assertEqual(next_export_path(exports, target_date).name, "흙캡_녹화_20260828_000.mp4")
            (exports / "흙캡_녹화_20260828_000.mp4").touch()
            (exports / "흙캡_녹화_20260828_002.mp4").touch()
            (exports / "흙캡_녹화_20260827_099.mp4").touch()
            (exports / "HeukCap_20260828_060210.mp4").touch()
            self.assertEqual(next_export_path(exports, target_date).name, "흙캡_녹화_20260828_003.mp4")

    def test_zoom_timing_is_carried_into_segments(self):
        segments = generate_zoom_segments(
            [{"t": 1.0, "x": 300, "y": 240, "button": "left"}],
            duration=5.0,
            zoom_level=1.45,
            zoom_in_duration=0.7,
            zoom_hold_duration=1.2,
            zoom_out_duration=0.8,
        )
        self.assertEqual(len(segments), 1)
        self.assertEqual(segments[0]["enterDuration"], 0.7)
        self.assertEqual(segments[0]["leaveDuration"], 0.8)
        midpoint = segments[0]["start"] + 0.9
        _, _, zoom = camera_at(midpoint, segments, 1280, 720, 0.7, 0.8)
        self.assertGreater(zoom, 1.3)

    def test_every_click_and_cursor_preset_draws(self):
        blank = np.zeros((240, 320, 3), dtype=np.uint8)
        for style in ("ripple", "glow", "dot", "spark"):
            frame = blank.copy()
            draw_click_effect(frame, 150, 100, 0.16, style, "#29b6ff", 1.0)
            self.assertGreater(int(frame.sum()), 0, style)
        for style in ("clean", "dark", "accent", "dot"):
            frame = blank.copy()
            draw_cursor(frame, 150, 100, 1.1, style, "#9bea24")
            self.assertGreater(int(frame.sum()), 0, style)

    def test_sequence_order_is_used_for_rendering(self):
        edit = {
            "clips": [
                {"id": "b", "sourceStart": 5.0, "sourceEnd": 7.5},
                {"id": "a", "sourceStart": 1.0, "sourceEnd": 3.0},
            ]
        }
        self.assertEqual(sequence_intervals(edit, 10.0), [(5.0, 7.5), (1.0, 3.0)])

    def test_audio_filter_follows_clip_order_and_trims(self):
        expression = audio_filter_for_intervals([(5.0, 7.5), (1.0, 3.0)])
        self.assertIn("atrim=start=5.000000:end=7.500000", expression)
        self.assertIn("atrim=start=1.000000:end=3.000000", expression)
        self.assertIn("[a0][a1]concat=n=2:v=0:a=1[ajoined]", expression)
        self.assertTrue(expression.endswith("[ajoined]apad,atrim=duration=4.500000,asetpts=PTS-STARTPTS[aout]"))

    def test_render_progress_is_atomic_and_complete(self):
        with tempfile.TemporaryDirectory() as directory:
            progress_path = Path(directory) / "render.progress.json"
            write_render_progress(progress_path, "rendering", 45, 100)
            payload = __import__("json").loads(progress_path.read_text(encoding="utf-8"))
            self.assertEqual(payload["status"], "rendering")
            self.assertEqual(payload["currentFrame"], 45)
            self.assertEqual(payload["percent"], 45.0)
            self.assertFalse(progress_path.with_suffix(".json.tmp").exists())

            write_render_progress(progress_path, "complete", 100, 100, output="result.mp4")
            payload = __import__("json").loads(progress_path.read_text(encoding="utf-8"))
            self.assertEqual(payload["percent"], 100.0)
            self.assertEqual(payload["output"], "result.mp4")

    def test_every_subtitle_style_draws_and_emphasis_markers_are_removed(self):
        self.assertEqual(
            parse_subtitle_runs("기본 **강조** 문구"),
            [("기본 ", False), ("강조", True), (" 문구", False)],
        )
        blank = np.zeros((540, 960, 3), dtype=np.uint8)
        fingerprints = set()
        for style in ("outline", "box", "highlight", "youtube", "lowerThird", "bubble"):
            edit = {
                "subtitleStyle": style,
                "subtitlePosition": "center" if style == "youtube" else "bottom",
                "subtitleSize": 42,
                "subtitleColor": "#ffffff" if style != "bubble" else "#102033",
                "subtitleAccentColor": "#cef26d",
                "subtitleBackgroundColor": "#ffffff" if style == "bubble" else "#102033",
                "subtitleBackgroundOpacity": 0.92,
                "subtitleOutlineColor": "#000000",
                "subtitleOutlineWidth": 0 if style in ("lowerThird", "bubble") else 2,
            }
            frame = draw_subtitle(blank.copy(), {"text": "기본 **강조** 문구"}, edit)
            self.assertGreater(int(frame.sum()), 0, style)
            fingerprints.add(int(frame.sum()))
        self.assertEqual(len(fingerprints), 6)


if __name__ == "__main__":
    unittest.main()
