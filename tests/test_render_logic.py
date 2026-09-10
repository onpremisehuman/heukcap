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
    cursor_render_time,
    draw_click_effect,
    draw_cursor,
    draw_subtitle,
    export_speed,
    generate_zoom_segments,
    next_export_path,
    parse_subtitle_runs,
    prepare_pointer,
    sequence_intervals,
    source_time_at,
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

    def test_cursor_uses_shared_clock_default_and_editable_legacy_override(self):
        self.assertAlmostEqual(cursor_render_time(1.0, {}), 1.0)
        self.assertAlmostEqual(cursor_render_time(1.0, {"cursorTimeOffset": 0.12}), 0.88)
        self.assertEqual(cursor_render_time(0.04, {}), 0.04)
        self.assertAlmostEqual(cursor_render_time(1.0, {"cursorTimeOffset": 2}), 0.7)

    def test_export_names_are_korean_and_increment_per_project(self):
        with tempfile.TemporaryDirectory() as directory:
            exports = Path(directory)
            target_date = date(2026, 8, 28)
            self.assertEqual(next_export_path(exports, export_date=target_date).name, "흙캡_녹화_20260828_000.mp4")
            (exports / "흙캡_녹화_20260828_000.mp4").touch()
            (exports / "흙캡_녹화_20260828_002.mp4").touch()
            (exports / "흙캡_녹화_20260827_099.mp4").touch()
            (exports / "HeukCap_20260828_060210.mp4").touch()
            self.assertEqual(next_export_path(exports, export_date=target_date).name, "흙캡_녹화_20260828_003.mp4")

    def test_export_names_use_safe_project_name_without_overwrite(self):
        with tempfile.TemporaryDirectory() as directory:
            exports = Path(directory)
            self.assertEqual(next_export_path(exports, "교육: 사용자/등록").name, "교육_ 사용자_등록.mp4")
            (exports / "교육_ 사용자_등록.mp4").touch()
            self.assertEqual(next_export_path(exports, "교육: 사용자/등록").name, "교육_ 사용자_등록_002.mp4")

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

    def test_camera_uses_cropped_source_center_when_zoom_is_idle(self):
        center_x, center_y, zoom = camera_at(
            0.0, [], 1920, 1080, 0.4, 0.5, base_center=(1100.0, 510.0)
        )
        self.assertEqual((center_x, center_y, zoom), (1100.0, 510.0, 1.0))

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

    def test_audio_filter_applies_volume_and_mute(self):
        lowered = audio_filter_for_intervals([(0.0, 2.0)], gain=0.65)
        self.assertIn("volume=0.6500", lowered)
        muted = audio_filter_for_intervals([(0.0, 2.0)], gain=1.0, muted=True)
        self.assertIn("volume=0", muted)

    def test_export_speed_shortens_audio_without_changing_pitch_filter_chain(self):
        expression = audio_filter_for_intervals([(5.0, 7.5), (1.0, 3.0)], speed=2.0)
        self.assertIn("atempo=2.000000", expression)
        self.assertIn("atrim=duration=2.250000", expression)

    def test_export_speed_clamps_and_maps_output_clock_to_edit_clock(self):
        self.assertEqual(export_speed({}), 1.0)
        self.assertEqual(export_speed({"exportSpeed": 1.5}), 1.5)
        self.assertEqual(export_speed({"exportSpeed": 9}), 4.0)
        self.assertIn("atempo=2.000000,atempo=2.000000", audio_filter_for_intervals([(0.0, 4.0)], speed=4.0))
        intervals = [(5.0, 7.5), (1.0, 3.0)]
        self.assertAlmostEqual(source_time_at(1.0 * export_speed({"exportSpeed": 2}), intervals), 7.0)
        self.assertAlmostEqual(source_time_at(1.5 * export_speed({"exportSpeed": 2}), intervals), 1.5)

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
                "subtitleFont": "malgunBold",
                "subtitleAlignment": "center",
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

    def test_subtitle_font_and_horizontal_alignment_are_applied(self):
        blank = np.zeros((540, 960, 3), dtype=np.uint8)
        base = {
            "subtitleStyle": "lowerThird",
            "subtitlePosition": "center",
            "subtitleSize": 42,
            "subtitleFont": "batang",
            "subtitleColor": "#ffffff",
            "subtitleAccentColor": "#cef26d",
            "subtitleBackgroundColor": "#102033",
            "subtitleBackgroundOpacity": 0,
            "subtitleOutlineColor": "#000000",
            "subtitleOutlineWidth": 0,
        }
        frames = [
            draw_subtitle(blank.copy(), {"text": "정렬 확인"}, {**base, "subtitleAlignment": alignment})
            for alignment in ("left", "center", "right")
        ]

        def center_x(frame):
            xs = np.where(np.any(frame > 0, axis=2))[1]
            return float(xs.mean())

        self.assertLess(center_x(frames[0]), center_x(frames[1]))
        self.assertLess(center_x(frames[1]), center_x(frames[2]))


if __name__ == "__main__":
    unittest.main()
