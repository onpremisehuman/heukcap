#!/usr/bin/env python3

from __future__ import annotations

import sys
import unittest
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from render_project import (  # noqa: E402
    camera_at,
    draw_click_effect,
    draw_cursor,
    generate_zoom_segments,
    sequence_intervals,
)


class RenderLogicTests(unittest.TestCase):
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


if __name__ == "__main__":
    unittest.main()
