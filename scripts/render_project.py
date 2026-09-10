#!/usr/bin/env python3
"""Render a 흙캡 project without modifying its source recording."""

from __future__ import annotations

import bisect
import json
import math
import os
import re
import subprocess
import sys
from datetime import date
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont


def read_json(path: Path, fallback):
    if not path.exists():
        return fallback
    return json.loads(path.read_text(encoding="utf-8"))


def write_render_progress(
    path: Path,
    status: str,
    current_frame: int = 0,
    total_frames: int = 0,
    message: str = "",
    output: str = "",
) -> None:
    percent = 0.0 if total_frames <= 0 else min(100.0, current_frame / total_frames * 100.0)
    payload = {
        "status": status,
        "percent": 100.0 if status == "complete" else percent,
        "currentFrame": current_frame,
        "totalFrames": total_frames,
        "message": message,
        "output": output,
    }
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    os.replace(temporary, path)


def safe_export_name(value: object) -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", str(value or "")).strip().rstrip(".")
    cleaned = re.sub(r"\s+", " ", cleaned)
    return cleaned[:100].strip()


def next_export_path(exports: Path, project_name: str = "", export_date: date | None = None) -> Path:
    """Return a project-named export path without overwriting prior renders."""
    safe_name = safe_export_name(project_name)
    if safe_name:
        direct = exports / f"{safe_name}.mp4"
        if not direct.exists():
            return direct
        index = 2
        while (exports / f"{safe_name}_{index:03d}.mp4").exists():
            index += 1
        return exports / f"{safe_name}_{index:03d}.mp4"
    date_stamp = (export_date or date.today()).strftime("%Y%m%d")
    prefix = f"흙캡_녹화_{date_stamp}_"
    pattern = re.compile(rf"^{re.escape(prefix)}(\d{{3,}})\.mp4$")
    indices = []
    for path in exports.iterdir():
        match = pattern.fullmatch(path.name)
        if path.is_file() and match:
            indices.append(int(match.group(1)))
    next_index = max(indices, default=-1) + 1
    return exports / f"{prefix}{next_index:03d}.mp4"


def color_bgr(value: str) -> np.ndarray:
    value = value.lstrip("#")
    if len(value) != 6:
        value = "111827"
    return np.array([int(value[4:6], 16), int(value[2:4], 16), int(value[0:2], 16)], dtype=np.float32)


def color_tuple(value: str) -> tuple[int, int, int]:
    color = color_bgr(value)
    return int(color[0]), int(color[1]), int(color[2])


def color_rgba(value: str, alpha: int = 255) -> tuple[int, int, int, int]:
    blue, green, red = color_tuple(value)
    return red, green, blue, max(0, min(255, alpha))


def smoothstep(value: float) -> float:
    value = max(0.0, min(1.0, value))
    return value * value * (3.0 - 2.0 * value)


def subtract_cuts(start: float, end: float, cuts: list[dict]) -> list[tuple[float, float]]:
    intervals = [(start, end)]
    for cut in sorted(cuts, key=lambda item: float(item.get("start", 0))):
        cut_start = max(start, float(cut.get("start", 0)))
        cut_end = min(end, float(cut.get("end", 0)))
        if cut_end <= cut_start:
            continue
        result: list[tuple[float, float]] = []
        for left, right in intervals:
            if cut_end <= left or cut_start >= right:
                result.append((left, right))
            else:
                if left < cut_start:
                    result.append((left, cut_start))
                if cut_end < right:
                    result.append((cut_end, right))
        intervals = result
    return [(left, right) for left, right in intervals if right - left > 0.02]


def source_time_at(output_time: float, intervals: list[tuple[float, float]]) -> float:
    remaining = output_time
    for start, end in intervals:
        length = end - start
        if remaining < length:
            return start + remaining
        remaining -= length
    return intervals[-1][1] - 1e-4


def export_speed(edit: dict) -> float:
    return max(1.0, min(4.0, float(edit.get("exportSpeed", 1.0))))


def sequence_intervals(edit: dict, duration: float) -> list[tuple[float, float]]:
    clips = list(edit.get("clips", []))
    if clips:
        intervals: list[tuple[float, float]] = []
        for clip in clips:
            start = max(0.0, min(duration, float(clip.get("sourceStart", 0.0))))
            end = max(start, min(duration, float(clip.get("sourceEnd", duration))))
            if end - start > 0.02:
                intervals.append((start, end))
        return intervals
    trim_start = max(0.0, min(duration, float(edit.get("trimStart", 0))))
    trim_end = max(trim_start + 0.04, min(duration, float(edit.get("trimEnd", duration))))
    return subtract_cuts(trim_start, trim_end, list(edit.get("cuts", [])))


def media_has_audio(path: Path) -> bool:
    result = subprocess.run(
        [
            os.environ.get("HEUKCAP_FFPROBE", "ffprobe"),
            "-v", "error", "-select_streams", "a:0",
            "-show_entries", "stream=index", "-of", "csv=p=0", str(path),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    return result.returncode == 0 and bool(result.stdout.strip())


def audio_filter_for_intervals(
    intervals: list[tuple[float, float]],
    input_index: int = 1,
    gain: float = 1.0,
    muted: bool = False,
    speed: float = 1.0,
) -> str:
    filters = []
    labels = []
    for index, (start, end) in enumerate(intervals):
        label = f"a{index}"
        filters.append(
            f"[{input_index}:a:0]atrim=start={start:.6f}:end={end:.6f},"
            f"asetpts=PTS-STARTPTS[{label}]"
        )
        labels.append(f"[{label}]")
    joined_label = labels[0]
    if len(labels) > 1:
        filters.append(f"{''.join(labels)}concat=n={len(labels)}:v=0:a=1[ajoined]")
        joined_label = "[ajoined]"
    safe_speed = max(1.0, min(4.0, float(speed)))
    output_duration = sum(end - start for start, end in intervals) / safe_speed
    output_filters = []
    if abs(safe_speed - 1.0) > 0.0001:
        remaining_speed = safe_speed
        while remaining_speed > 2.0 + 0.0001:
            output_filters.append("atempo=2.000000")
            remaining_speed /= 2.0
        output_filters.append(f"atempo={remaining_speed:.6f}")
    output_filters.extend(["apad", f"atrim=duration={output_duration:.6f}", "asetpts=PTS-STARTPTS"])
    safe_gain = max(0.0, min(1.0, float(gain)))
    if muted or safe_gain <= 0.0001:
        output_filters.append("volume=0")
    elif abs(safe_gain - 1.0) > 0.0001:
        output_filters.append(f"volume={safe_gain:.4f}")
    filters.append(f"{joined_label}{','.join(output_filters)}[aout]")
    return ";".join(filters)


def prepare_pointer(samples: list[dict]) -> tuple[np.ndarray, np.ndarray]:
    if not samples:
        return np.array([0.0]), np.array([[0.0, 0.0]])
    times = np.array([float(item["t"]) for item in samples], dtype=np.float64)
    raw = np.array([[float(item["x"]), float(item["y"])] for item in samples], dtype=np.float64)
    # 125Hz 원본 좌표를 30fps 출력 시점에 선형 보간한다. 인과형 smoothing은
    # 커서를 실제 위치보다 뒤에 남기므로 좌표 자체에는 저역통과 필터를 적용하지 않는다.
    return times, raw


def pointer_at(times: np.ndarray, positions: np.ndarray, time_s: float) -> np.ndarray:
    index = int(np.searchsorted(times, time_s, side="right")) - 1
    index = max(0, min(index, len(times) - 1))
    if index >= len(times) - 1:
        return positions[index].copy()
    span = max(1e-6, times[index + 1] - times[index])
    amount = max(0.0, min(1.0, (time_s - times[index]) / span))
    return positions[index] * (1.0 - amount) + positions[index + 1] * amount


def cursor_render_time(source_time: float, edit: dict) -> float:
    delay = max(0.0, min(0.3, float(edit.get("cursorTimeOffset", 0.0))))
    return max(0.0, source_time - delay)


def generate_zoom_segments(
    clicks: list[dict],
    duration: float,
    zoom_level: float,
    zoom_in_duration: float,
    zoom_hold_duration: float,
    zoom_out_duration: float,
) -> list[dict]:
    left_clicks = [event for event in clicks if event.get("button", "left") == "left"]
    if not left_clicks:
        return []
    groups: list[list[dict]] = []
    for event in left_clicks:
        if not groups:
            groups.append([event])
            continue
        previous = groups[-1][-1]
        distance = math.hypot(float(event["x"]) - float(previous["x"]), float(event["y"]) - float(previous["y"]))
        if float(event["t"]) - float(previous["t"]) <= 0.85 and distance <= 220:
            groups[-1].append(event)
        else:
            groups.append([event])

    segments: list[dict] = []
    for group in groups:
        first, last = group[0], group[-1]
        start = max(0.0, float(first["t"]) - min(0.18, zoom_in_duration * 0.3))
        end = min(
            duration,
            max(
                float(last["t"]) + zoom_hold_duration + zoom_out_duration,
                start + zoom_in_duration + zoom_hold_duration + zoom_out_duration,
            ),
        )
        focus_x = sum(float(item["x"]) for item in group) / len(group)
        focus_y = sum(float(item["y"]) for item in group) / len(group)
        candidate = {
            "start": start,
            "end": end,
            "x": focus_x,
            "y": focus_y,
            "zoom": zoom_level,
            "enterDuration": zoom_in_duration,
            "leaveDuration": zoom_out_duration,
        }
        if segments and start < float(segments[-1]["end"]) + 0.28:
            previous = segments[-1]
            if math.hypot(focus_x - float(previous["x"]), focus_y - float(previous["y"])) < 300:
                previous["end"] = max(float(previous["end"]), end)
                previous["x"] = (float(previous["x"]) + focus_x) / 2.0
                previous["y"] = (float(previous["y"]) + focus_y) / 2.0
                continue
        segments.append(candidate)
    return segments


def camera_at(
    time_s: float,
    segments: list[dict],
    source_w: int,
    source_h: int,
    zoom_in_duration: float = 0.42,
    zoom_out_duration: float = 0.55,
    base_center: tuple[float, float] | None = None,
) -> tuple[float, float, float]:
    center = np.array(base_center or (source_w / 2.0, source_h / 2.0), dtype=np.float64)
    zoom = 1.0
    best_amount = 0.0
    for item in segments:
        start, end = float(item["start"]), float(item["end"])
        if not (start <= time_s <= end):
            continue
        enter_duration = max(0.05, float(item.get("enterDuration", zoom_in_duration)))
        leave_duration = max(0.05, float(item.get("leaveDuration", zoom_out_duration)))
        enter = smoothstep((time_s - start) / enter_duration)
        leave = smoothstep((end - time_s) / leave_duration)
        amount = min(enter, leave)
        if amount >= best_amount:
            target = np.array([float(item["x"]), float(item["y"])], dtype=np.float64)
            center = center * (1.0 - amount) + target * amount
            zoom = 1.0 + (float(item.get("zoom", 1.35)) - 1.0) * amount
            best_amount = amount
    return float(center[0]), float(center[1]), zoom


def gradient_background(width: int, height: int, first: str, second: str) -> np.ndarray:
    top = color_bgr(first)
    bottom = color_bgr(second)
    y = np.linspace(0.0, 1.0, height, dtype=np.float32)[:, None, None]
    x = np.linspace(0.0, 1.0, width, dtype=np.float32)[None, :, None]
    amount = np.clip(y * 0.72 + x * 0.28, 0.0, 1.0)
    result = top[None, None, :] * (1.0 - amount) + bottom[None, None, :] * amount
    return np.clip(result, 0, 255).astype(np.uint8)


def rounded_mask(width: int, height: int, radius: int) -> np.ndarray:
    radius = max(0, min(radius, width // 2, height // 2))
    mask = np.zeros((height, width), dtype=np.uint8)
    if radius == 0:
        mask[:] = 255
        return mask
    cv2.rectangle(mask, (radius, 0), (width - radius, height), 255, -1)
    cv2.rectangle(mask, (0, radius), (width, height - radius), 255, -1)
    for center in ((radius, radius), (width - radius, radius), (radius, height - radius), (width - radius, height - radius)):
        cv2.circle(mask, center, radius, 255, -1, lineType=cv2.LINE_AA)
    return mask


def blend_shape(frame: np.ndarray, draw, alpha: float) -> None:
    if alpha <= 0.0:
        return
    overlay = frame.copy()
    draw(overlay)
    cv2.addWeighted(overlay, max(0.0, min(1.0, alpha)), frame, 1.0 - max(0.0, min(1.0, alpha)), 0, frame)


def draw_click_effect(
    frame: np.ndarray,
    x: int,
    y: int,
    age: float,
    style: str,
    color_value: str,
    size_scale: float,
) -> None:
    color = color_tuple(color_value)
    size_scale = max(0.5, min(2.0, size_scale))

    if style == "none" or age < 0.0:
        return

    if style == "ripple":
        duration = 0.72
        if age > duration:
            return
        for delay, weight in ((0.0, 1.0), (0.15, 0.62)):
            local = (age - delay) / max(0.01, duration - delay)
            if local < 0.0 or local > 1.0:
                continue
            eased = 1.0 - (1.0 - local) ** 3
            radius = int((11 + 39 * eased) * size_scale)
            alpha = (1.0 - local) ** 1.6 * weight
            thickness = max(1, int((3.2 - local * 1.5) * size_scale))
            blend_shape(
                frame,
                lambda target, radius=radius, thickness=thickness: cv2.circle(
                    target, (x, y), radius, color, thickness, lineType=cv2.LINE_AA
                ),
                alpha,
            )
        return

    if style == "glow":
        duration = 0.52
        if age > duration:
            return
        local = age / duration
        pulse = math.sin(min(1.0, local) * math.pi)
        for multiplier, alpha in ((2.3, 0.08), (1.65, 0.14), (1.0, 0.28)):
            radius = max(2, int((12 + 22 * pulse) * multiplier * size_scale))
            blend_shape(
                frame,
                lambda target, radius=radius: cv2.circle(target, (x, y), radius, color, -1, lineType=cv2.LINE_AA),
                alpha * (1.0 - local),
            )
        blend_shape(
            frame,
            lambda target: cv2.circle(target, (x, y), max(2, int(8 * size_scale)), (255, 255, 255), -1, lineType=cv2.LINE_AA),
            0.42 * (1.0 - local),
        )
        return

    if style == "dot":
        duration = 0.38
        if age > duration:
            return
        local = age / duration
        bounce = math.sin(local * math.pi)
        radius = max(2, int((7 + 12 * bounce) * size_scale))
        blend_shape(
            frame,
            lambda target: cv2.circle(target, (x, y), radius, color, -1, lineType=cv2.LINE_AA),
            0.72 * (1.0 - local),
        )
        return

    if style == "spark":
        duration = 0.64
        if age > duration:
            return
        local = age / duration
        eased = 1.0 - (1.0 - local) ** 2
        inner = (8 + 12 * eased) * size_scale
        outer = (18 + 30 * eased) * size_scale
        alpha = (1.0 - local) ** 1.35

        def draw_sparks(target: np.ndarray) -> None:
            for index in range(8):
                angle = index * math.pi / 4.0 + (0.08 if index % 2 else 0.0)
                start = (int(x + math.cos(angle) * inner), int(y + math.sin(angle) * inner))
                end = (int(x + math.cos(angle) * outer), int(y + math.sin(angle) * outer))
                cv2.line(target, start, end, color, max(1, int(2.5 * size_scale)), lineType=cv2.LINE_AA)
                cv2.circle(target, end, max(1, int(2.2 * size_scale)), color, -1, lineType=cv2.LINE_AA)

        blend_shape(frame, draw_sparks, alpha)


def draw_cursor(
    frame: np.ndarray,
    x: int,
    y: int,
    scale: float,
    style: str,
    color_value: str,
) -> None:
    scale = max(0.5, min(2.2, scale))
    color = color_tuple(color_value)
    if style == "dot":
        radius = max(5, int(9 * scale))
        blend_shape(
            frame,
            lambda target: cv2.circle(target, (x + 2, y + 3), radius + 3, (4, 7, 12), -1, lineType=cv2.LINE_AA),
            0.34,
        )
        cv2.circle(frame, (x, y), radius + 2, (248, 249, 252), -1, lineType=cv2.LINE_AA)
        cv2.circle(frame, (x, y), radius, color, -1, lineType=cv2.LINE_AA)
        cv2.circle(frame, (x, y), max(1, radius // 4), (255, 255, 255), -1, lineType=cv2.LINE_AA)
        return

    size = max(18, int(34 * scale))
    origin = np.array([x, y])
    points = np.array([
        [x, y], [x + int(size * 0.15), y + int(size * 0.83)],
        [x + int(size * 0.34), y + int(size * 0.61)],
        [x + int(size * 0.53), y + size],
        [x + int(size * 0.72), y + int(size * 0.90)],
        [x + int(size * 0.53), y + int(size * 0.54)],
        [x + int(size * 0.83), y + int(size * 0.51)],
    ], dtype=np.int32)
    shadow = points + np.array([max(2, int(3 * scale)), max(2, int(4 * scale))])
    blend_shape(frame, lambda target: cv2.fillPoly(target, [shadow], (3, 5, 9), lineType=cv2.LINE_AA), 0.42)

    if style == "dark":
        outer, inner_color = (133, 77, 36), (252, 252, 252)
    elif style == "accent":
        outer, inner_color = color, (51, 32, 16)
    else:
        outer, inner_color = (15, 18, 23), (250, 250, 250)

    cv2.fillPoly(frame, [points], outer, lineType=cv2.LINE_AA)
    inner = ((points - origin) * 0.78 + np.array([x + 2, y + 2])).astype(np.int32)
    cv2.fillPoly(frame, [inner], inner_color, lineType=cv2.LINE_AA)


def active_subtitle(subtitles: list[dict], time_s: float) -> dict | None:
    for item in subtitles:
        if float(item.get("start", 0)) <= time_s <= float(item.get("end", 0)):
            return item
    return None


def parse_subtitle_runs(text: str) -> list[tuple[str, bool]]:
    return [
        (part[2:-2], True) if part.startswith("**") and part.endswith("**") else (part, False)
        for part in re.split(r"(\*\*.+?\*\*)", text)
        if part
    ]


def load_subtitle_font(edit: dict, font_size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    selected = str(edit.get("subtitleFont", "malgunBold"))
    font_options = {
        "malgunBold": (Path("C:/Windows/Fonts/malgunbd.ttf"), 0),
        "malgun": (Path("C:/Windows/Fonts/malgun.ttf"), 0),
        "gulim": (Path("C:/Windows/Fonts/gulim.ttc"), 0),
        "batang": (Path("C:/Windows/Fonts/batang.ttc"), 0),
        "gungsuh": (Path("C:/Windows/Fonts/batang.ttc"), 2),
    }
    candidates = [font_options.get(selected), font_options["malgunBold"], font_options["malgun"]]
    for option in candidates:
        if not option:
            continue
        path, index = option
        if not path.exists():
            continue
        try:
            return ImageFont.truetype(str(path), font_size, index=index)
        except OSError:
            continue
    return ImageFont.load_default()


def draw_subtitle(frame: np.ndarray, subtitle: dict, edit: dict) -> np.ndarray:
    text = str(subtitle.get("text", "")).strip()
    if not text:
        return frame
    style = str(edit.get("subtitleStyle", "box"))
    position = str(edit.get("subtitlePosition", "bottom"))
    font_size = max(22, min(86, int(edit.get("subtitleSize", 42))))
    if style == "youtube":
        font_size = min(96, int(font_size * 1.16))
    rgba = cv2.cvtColor(frame, cv2.COLOR_BGR2RGBA)
    image = Image.fromarray(rgba)
    overlay = Image.new("RGBA", image.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)
    font = load_subtitle_font(edit, font_size)

    outline_width = max(0, min(8, int(edit.get("subtitleOutlineWidth", 1))))
    text_color = color_rgba(str(edit.get("subtitleColor", "#ffffff")))
    accent_color = color_rgba(str(edit.get("subtitleAccentColor", "#cef26d")))
    outline_color = color_rgba(str(edit.get("subtitleOutlineColor", "#000000")))
    background_alpha = int(max(0.0, min(1.0, float(edit.get("subtitleBackgroundOpacity", 0.8)))) * 255)
    background_color = color_rgba(str(edit.get("subtitleBackgroundColor", "#102033")), background_alpha)

    lines = text.splitlines() or [text]
    runs = [parse_subtitle_runs(line) for line in lines]
    line_widths = [sum(float(draw.textlength(part, font=font)) for part, _ in line) for line in runs]
    reference_bbox = draw.textbbox((0, 0), "가Ag", font=font, stroke_width=outline_width)
    line_height = max(1, reference_bbox[3] - reference_bbox[1])
    line_spacing = max(6, int(font_size * 0.2))
    text_width = max(1, int(max(line_widths, default=1)))
    text_height = line_height * len(lines) + line_spacing * max(0, len(lines) - 1)
    pad_x = max(18, int(font_size * (0.82 if style == "lowerThird" else 0.7)))
    pad_y = max(10, int(font_size * 0.34))
    box_width = min(image.width - 40, text_width + pad_x * 2)
    box_height = text_height + pad_y * 2

    if style in ("lowerThird", "bubble"):
        left = int(image.width * (0.05 if style == "lowerThird" else 0.08))
    else:
        left = (image.width - box_width) // 2
    if style == "lowerThird":
        box_width = min(int(image.width * 0.72), max(box_width, int(image.width * 0.42)))
    right = min(image.width - 20, left + box_width)
    box_width = right - left
    if position == "top":
        top = int(image.height * 0.07)
    elif position == "center":
        top = (image.height - box_height) // 2
    else:
        top = image.height - box_height - int(image.height * 0.07)
    bottom = top + box_height

    if style in ("box", "highlight", "lowerThird", "bubble") and background_alpha > 0:
        radius = max(6, int(font_size * (0.58 if style == "bubble" else 0.38)))
        draw.rounded_rectangle((left, top, right, bottom), radius=radius, fill=background_color)
        if style == "bubble":
            tail = max(8, int(font_size * 0.28))
            tail_left = left + pad_x
            draw.polygon(
                [(tail_left, bottom - 2), (tail_left + tail * 2, bottom - 2), (tail_left + tail, bottom + tail)],
                fill=background_color,
            )
    if style == "lowerThird":
        accent_width = max(5, int(font_size * 0.14))
        draw.rounded_rectangle((left, top, left + accent_width, bottom), radius=accent_width // 2, fill=accent_color)
    if style == "highlight":
        line_size = max(4, int(font_size * 0.12))
        draw.rounded_rectangle((left + pad_x // 2, bottom - line_size, right - pad_x // 2, bottom), radius=line_size // 2, fill=accent_color)

    y = top + pad_y - reference_bbox[1]
    alignment = str(edit.get("subtitleAlignment", "center"))
    for line_runs, line_width in zip(runs, line_widths):
        if alignment == "left":
            x = left + pad_x
        elif alignment == "right":
            x = left + box_width - pad_x - line_width
        else:
            x = left + (box_width - line_width) / 2
        for part, emphasized in line_runs:
            draw.text(
                (x, y),
                part,
                font=font,
                fill=accent_color if emphasized else text_color,
                stroke_width=outline_width,
                stroke_fill=outline_color,
            )
            x += float(draw.textlength(part, font=font))
        y += line_height + line_spacing
    image = Image.alpha_composite(image, overlay)
    return cv2.cvtColor(np.asarray(image), cv2.COLOR_RGBA2BGR)


def render(project_dir: Path, edit_path: Path | None = None) -> Path:
    progress_path = project_dir / "render.progress.json"
    write_render_progress(progress_path, "preparing", message="원본과 편집 정보를 준비하고 있습니다.")
    manifest = read_json(project_dir / "project.json", {})
    edit = read_json(edit_path or project_dir / "edit.json", {})
    screen_path = project_dir / manifest.get("media", {}).get("screen", "media/screen.mkv")
    pointer_samples = read_json(project_dir / "events" / "pointer.json", [])
    clicks = read_json(project_dir / "events" / "clicks.json", [])

    cap = cv2.VideoCapture(str(screen_path))
    if not cap.isOpened():
        raise RuntimeError(f"Could not open source video: {screen_path}")
    # Desktop capture can miss frames under load. OpenCV then reports the
    # effective/average source rate (for example 16 fps), while the project
    # still targets a stable 30 fps deliverable. Sample the source at its
    # effective rate and duplicate frames as needed for a constant-rate export.
    source_fps = float(cap.get(cv2.CAP_PROP_FPS) or 30.0)
    output_fps = float(manifest.get("capture", {}).get("fps", 30.0) or 30.0)
    output_fps = max(1.0, min(120.0, output_fps))
    source_w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    source_h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    frame_count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    media_duration = frame_count / source_fps if frame_count > 0 else float(manifest["capture"]["duration"])
    duration = min(media_duration, float(manifest.get("capture", {}).get("duration", media_duration)))

    intervals = sequence_intervals(edit, duration)
    if not intervals:
        raise RuntimeError("All footage has been cut.")
    render_speed = export_speed(edit)
    output_duration = sum(end - start for start, end in intervals) / render_speed
    has_audio = media_has_audio(screen_path)
    expects_audio = bool(manifest.get("capture", {}).get("audio", {}).get("enabled", False))
    if expects_audio and not has_audio:
        raise RuntimeError("마이크 음성이 포함된 원본이어야 하지만 오디오 스트림을 찾지 못했습니다.")
    audio_gain = max(0.0, min(1.0, float(edit.get("audioGain", 1.0))))
    audio_muted = bool(edit.get("audioMuted", False))

    output_w = int(edit.get("outputWidth", 1920))
    output_h = int(edit.get("outputHeight", 1080))
    output_w -= output_w % 2
    output_h -= output_h % 2
    crop_left = max(0.0, min(0.45, float(edit.get("cropLeft", 0.0))))
    crop_right = max(0.0, min(0.45, float(edit.get("cropRight", 0.0))))
    crop_top = max(0.0, min(0.45, float(edit.get("cropTop", 0.0))))
    crop_bottom = max(0.0, min(0.45, float(edit.get("cropBottom", 0.0))))
    if crop_left + crop_right > 0.8:
        crop_right = max(0.0, 0.8 - crop_left)
    if crop_top + crop_bottom > 0.8:
        crop_bottom = max(0.0, 0.8 - crop_top)
    source_crop_x = source_w * crop_left
    source_crop_y = source_h * crop_top
    source_crop_w = max(2.0, source_w * (1.0 - crop_left - crop_right))
    source_crop_h = max(2.0, source_h * (1.0 - crop_top - crop_bottom))

    padding = max(0.0, min(0.25, float(edit.get("padding", 0.075))))
    available_w = max(2, int(output_w * (1.0 - 2.0 * padding)))
    available_h = max(2, int(output_h * (1.0 - 2.0 * padding)))
    available_w -= available_w % 2
    available_h -= available_h % 2
    video_fit = str(edit.get("videoFit", "contain"))
    if video_fit == "cover":
        viewport_w, viewport_h = available_w, available_h
    else:
        contain = min(available_w / source_crop_w, available_h / source_crop_h)
        viewport_w = max(2, int(source_crop_w * contain))
        viewport_h = max(2, int(source_crop_h * contain))
    viewport_w -= viewport_w % 2
    viewport_h -= viewport_h % 2
    viewport_x = (output_w - viewport_w) // 2
    viewport_y = (output_h - viewport_h) // 2

    if video_fit == "cover":
        viewport_aspect = viewport_w / viewport_h
        source_aspect = source_crop_w / source_crop_h
        if source_aspect > viewport_aspect:
            base_crop_h = source_crop_h
            base_crop_w = base_crop_h * viewport_aspect
        else:
            base_crop_w = source_crop_w
            base_crop_h = base_crop_w / viewport_aspect
    else:
        base_crop_w = source_crop_w
        base_crop_h = source_crop_h

    background = gradient_background(
        output_w, output_h, str(edit.get("backgroundA", "#111827")), str(edit.get("backgroundB", "#4f46e5"))
    )
    radius = int(edit.get("cornerRadius", 28))
    mask = rounded_mask(viewport_w, viewport_h, radius)
    shadow_blur = max(0, int(edit.get("shadowBlur", 42)))
    shadow_opacity = max(0.0, min(0.9, float(edit.get("shadowOpacity", 0.42))))
    shadow_mask = np.zeros((output_h, output_w), dtype=np.uint8)
    shadow_mask[viewport_y:viewport_y + viewport_h, viewport_x:viewport_x + viewport_w] = mask
    if shadow_blur > 0:
        shadow_mask = cv2.GaussianBlur(shadow_mask, (0, 0), sigmaX=shadow_blur / 2.8, sigmaY=shadow_blur / 2.8)
    shadow_alpha = shadow_mask.astype(np.float32)[:, :, None] / 255.0 * shadow_opacity
    background = (background.astype(np.float32) * (1.0 - shadow_alpha)).astype(np.uint8)

    pointer_times, pointer_positions = prepare_pointer(pointer_samples)
    zoom_level = max(1.05, min(2.2, float(edit.get("zoomLevel", 1.38))))
    zoom_in_duration = max(0.1, min(1.5, float(edit.get("zoomInDuration", 0.42))))
    zoom_hold_duration = max(0.2, min(4.0, float(edit.get("zoomHoldDuration", 1.15))))
    zoom_out_duration = max(0.1, min(2.0, float(edit.get("zoomOutDuration", 0.55))))
    segments = list(edit.get("zooms", []))
    if not segments and bool(edit.get("autoZoom", True)):
        disabled_zoom_indices = {
            int(index) for index in edit.get("disabledZooms", [])
            if isinstance(index, (int, float)) or str(index).isdigit()
        }
        zoom_clicks = [event for index, event in enumerate(clicks) if index not in disabled_zoom_indices]
        segments = generate_zoom_segments(
            zoom_clicks,
            duration,
            zoom_level,
            zoom_in_duration,
            zoom_hold_duration,
            zoom_out_duration,
        )
    click_times = [float(item["t"]) for item in clicks]
    cursor_scale = float(edit.get("cursorScale", 1.15))
    cursor_style = str(edit.get("cursorStyle", "clean"))
    cursor_color = str(edit.get("cursorColor", "#7c6df2"))
    click_style = str(edit.get("clickStyle", "ripple"))
    click_color = str(edit.get("clickColor", "#78d8ff"))
    click_size = float(edit.get("clickSize", 1.0))
    subtitles = list(edit.get("subtitles", []))

    exports = project_dir / "exports"
    exports.mkdir(parents=True, exist_ok=True)
    final_output_path = next_export_path(exports, str(edit.get("projectName") or manifest.get("name") or ""))
    output_path = final_output_path.with_name(f"{final_output_path.stem}.partial.mp4")
    command = [
        os.environ.get("HEUKCAP_FFMPEG", "ffmpeg"),
        "-y", "-hide_banner", "-loglevel", "error",
        "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{output_w}x{output_h}",
        "-r", f"{output_fps:.6f}", "-i", "-",
    ]
    if has_audio:
        command.extend([
            "-i", str(screen_path),
            "-filter_complex", audio_filter_for_intervals(intervals, gain=audio_gain, muted=audio_muted, speed=render_speed),
            "-map", "0:v:0", "-map", "[aout]",
            "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
        ])
    else:
        command.extend(["-map", "0:v:0", "-an"])
    command.extend([
        "-c:v", "libx264", "-preset", "medium", "-crf", "18",
        "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-shortest", str(output_path),
    ])
    encoder = subprocess.Popen(command, stdin=subprocess.PIPE)
    if encoder.stdin is None:
        raise RuntimeError("Could not open encoder pipe")

    output_frames = max(1, int(math.floor(output_duration * output_fps)))
    write_render_progress(progress_path, "rendering", total_frames=output_frames)
    last_source_frame = -2
    written_frames = 0
    frame_error = ""
    progress_interval = max(1, int(round(output_fps / 3.0)))
    try:
        for output_index in range(output_frames):
            output_time = output_index / output_fps
            edit_time = output_time * render_speed
            source_time = source_time_at(edit_time, intervals)
            source_index = min(frame_count - 1, max(0, int(round(source_time * source_fps))))
            if source_index != last_source_frame + 1:
                cap.set(cv2.CAP_PROP_POS_FRAMES, source_index)
            ok, frame = cap.read()
            if not ok:
                frame_error = f"원본 영상의 {source_time:.2f}초 프레임을 읽지 못했습니다."
                break
            last_source_frame = source_index

            center_x, center_y, zoom = camera_at(
                source_time,
                segments,
                source_w,
                source_h,
                zoom_in_duration,
                zoom_out_duration,
                (source_crop_x + source_crop_w / 2.0, source_crop_y + source_crop_h / 2.0),
            )
            crop_w = base_crop_w / zoom
            crop_h = base_crop_h / zoom
            left = max(source_crop_x, min(source_crop_x + source_crop_w - crop_w, center_x - crop_w / 2.0))
            top = max(source_crop_y, min(source_crop_y + source_crop_h - crop_h, center_y - crop_h / 2.0))
            right = min(source_crop_x + source_crop_w, left + crop_w)
            bottom = min(source_crop_y + source_crop_h, top + crop_h)
            crop = frame[int(top):max(int(top) + 1, int(bottom)), int(left):max(int(left) + 1, int(right))]
            screen = cv2.resize(crop, (viewport_w, viewport_h), interpolation=cv2.INTER_LINEAR)

            pointer = pointer_at(pointer_times, pointer_positions, cursor_render_time(source_time, edit))
            px = int((pointer[0] - left) / max(1.0, crop_w) * viewport_w)
            py = int((pointer[1] - top) / max(1.0, crop_h) * viewport_h)
            click_index = bisect.bisect_right(click_times, source_time) - 1
            if click_index >= 0:
                click_event = clicks[click_index]
                click_age = source_time - click_times[click_index]
                click_x = int((float(click_event.get("x", pointer[0])) - left) / max(1.0, crop_w) * viewport_w)
                click_y = int((float(click_event.get("y", pointer[1])) - top) / max(1.0, crop_h) * viewport_h)
                draw_click_effect(screen, click_x, click_y, click_age, click_style, click_color, click_size)
            draw_cursor(screen, px, py, cursor_scale, cursor_style, cursor_color)

            canvas = background.copy()
            destination = canvas[viewport_y:viewport_y + viewport_h, viewport_x:viewport_x + viewport_w]
            alpha = mask.astype(np.float32)[:, :, None] / 255.0
            destination[:] = (screen.astype(np.float32) * alpha + destination.astype(np.float32) * (1.0 - alpha)).astype(np.uint8)
            subtitle = active_subtitle(subtitles, edit_time)
            if subtitle:
                canvas = draw_subtitle(canvas, subtitle, edit)
            encoder.stdin.write(canvas.tobytes())
            written_frames = output_index + 1
            if written_frames % progress_interval == 0 or written_frames == output_frames:
                write_render_progress(progress_path, "rendering", written_frames, output_frames)
    finally:
        cap.release()
        encoder.stdin.close()
    return_code = encoder.wait()
    if return_code != 0:
        raise RuntimeError(f"FFmpeg encoder exited with code {return_code}")
    if frame_error:
        raise RuntimeError(frame_error)
    output_path.replace(final_output_path)
    write_render_progress(progress_path, "complete", output_frames, output_frames, output=str(final_output_path))
    return final_output_path


def main() -> int:
    if len(sys.argv) not in (2, 3):
        print("Usage: render_project.py PROJECT_DIR [EDIT_JSON]", file=sys.stderr)
        return 2
    project_dir = Path(sys.argv[1]).resolve()
    try:
        edit_path = Path(sys.argv[2]).resolve() if len(sys.argv) == 3 else None
        output = render(project_dir, edit_path)
        print(str(output))
        return 0
    except Exception as error:  # surfaced verbatim in the Tauri UI
        for partial in (project_dir / "exports").glob("*.partial.mp4"):
            partial.unlink(missing_ok=True)
        try:
            progress_path = project_dir / "render.progress.json"
            previous = read_json(progress_path, {})
            write_render_progress(
                progress_path,
                "error",
                int(previous.get("currentFrame", 0)),
                int(previous.get("totalFrames", 0)),
                message=str(error),
            )
        except Exception:
            pass
        print(str(error), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
