#!/usr/bin/env python3
"""Generate a quick visual QA sheet for cursor and click presets."""

from __future__ import annotations

import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from render_project import draw_click_effect, draw_cursor, gradient_background  # noqa: E402


def font(size: int, bold: bool = False):
    path = Path(f"C:/Windows/Fonts/malgun{'bd' if bold else ''}.ttf")
    return ImageFont.truetype(str(path), size) if path.exists() else ImageFont.load_default()


def label(frame: np.ndarray, xy: tuple[int, int], text: str, size: int, color=(235, 239, 248), bold=False):
    image = Image.fromarray(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB))
    ImageDraw.Draw(image).text(xy, text, font=font(size, bold), fill=color)
    frame[:] = cv2.cvtColor(np.asarray(image), cv2.COLOR_RGB2BGR)


def main() -> None:
    width, height = 1440, 900
    frame = gradient_background(width, height, "#090d18", "#24234d")
    label(frame, (70, 46), "Focus Capture · 모션 스타일 시안", 38, bold=True)
    label(frame, (72, 98), "클릭은 실제 클릭 좌표에 남고, 커서는 별도로 부드럽게 움직입니다.", 19, color=(164, 173, 194))

    click_styles = [
        ("ripple", "소프트 링", 0.2),
        ("glow", "글로우", 0.22),
        ("dot", "팝 도트", 0.14),
        ("spark", "스파크", 0.18),
        ("none", "효과 없음", 0.0),
    ]
    card_y, card_w, card_h, gap = 168, 240, 246, 22
    for index, (style, title, age) in enumerate(click_styles):
        left = 70 + index * (card_w + gap)
        cv2.rectangle(frame, (left, card_y), (left + card_w, card_y + card_h), (25, 29, 42), -1, lineType=cv2.LINE_AA)
        cv2.rectangle(frame, (left, card_y), (left + card_w, card_y + card_h), (49, 56, 75), 2, lineType=cv2.LINE_AA)
        center = (left + card_w // 2, card_y + 110)
        draw_click_effect(frame, center[0], center[1], age, style, "#29b6ff", 1.25)
        draw_cursor(frame, center[0] + 6, center[1] + 4, 1.0, "clean", "#9bea24")
        label(frame, (left + 22, card_y + 184), title, 20, bold=True)
        label(frame, (left + 22, card_y + 216), style.upper(), 12, color=(120, 137, 170))

    label(frame, (72, 470), "커서 프리셋", 24, bold=True)
    cursor_styles = [("clean", "클린 화이트"), ("dark", "다크 대비"), ("accent", "컬러 포인터"), ("dot", "미니멀 도트")]
    cursor_y, cursor_w, cursor_h = 525, 306, 260
    for index, (style, title) in enumerate(cursor_styles):
        left = 70 + index * (cursor_w + 28)
        cv2.rectangle(frame, (left, cursor_y), (left + cursor_w, cursor_y + cursor_h), (21, 25, 37), -1, lineType=cv2.LINE_AA)
        cv2.rectangle(frame, (left, cursor_y), (left + cursor_w, cursor_y + cursor_h), (49, 56, 75), 2, lineType=cv2.LINE_AA)
        center = (left + cursor_w // 2 - 18, cursor_y + 88)
        draw_cursor(frame, center[0], center[1], 1.8, style, "#9bea24")
        label(frame, (left + 24, cursor_y + 186), title, 20, bold=True)
        label(frame, (left + 24, cursor_y + 219), style.upper(), 12, color=(120, 137, 170))

    output = ROOT / "tests" / "motion-style-gallery.png"
    ok, encoded = cv2.imencode(".png", frame)
    if not ok:
        raise RuntimeError("Could not encode gallery")
    encoded.tofile(str(output))
    print(output)


if __name__ == "__main__":
    main()
