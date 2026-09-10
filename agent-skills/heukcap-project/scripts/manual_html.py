#!/usr/bin/env python3
"""Render a portable, dependency-free HTML training manual from JSON."""

from __future__ import annotations

import argparse
import html
import json
import re
import sys
from pathlib import Path


for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")


def esc(value: object) -> str:
    return html.escape(str(value or ""), quote=True)


def safe_id(value: str, fallback: str) -> str:
    cleaned = re.sub(r"[^0-9A-Za-z가-힣_-]+", "-", value).strip("-").lower()
    return cleaned or fallback


def render_list(items: list[object], css_class: str = "plain-list") -> str:
    if not items:
        return ""
    rows = "".join(f"<li>{esc(item)}</li>" for item in items)
    return f'<ul class="{css_class}">{rows}</ul>'


def render_markers(markers: list[object]) -> str:
    rendered = []
    for index, raw_marker in enumerate(markers, start=1):
        marker = raw_marker if isinstance(raw_marker, dict) else {}
        try:
            x = min(100.0, max(0.0, float(marker.get("x", 50))))
            y = min(100.0, max(0.0, float(marker.get("y", 50))))
        except (TypeError, ValueError):
            continue
        label = esc(marker.get("label") or index)
        rendered.append(
            f'<span class="marker" style="left:{x:.3f}%;top:{y:.3f}%" '
            f'aria-label="화면 표시 {label}">{label}</span>'
        )
    return "".join(rendered)


def render_manual(data: dict) -> str:
    title = str(data.get("title") or "교육 매뉴얼")
    summary = str(data.get("summary") or "화면을 따라 순서대로 진행하세요.")
    meta = data.get("meta") if isinstance(data.get("meta"), dict) else {}
    steps = data.get("steps") if isinstance(data.get("steps"), list) else []
    prerequisites = data.get("prerequisites") if isinstance(data.get("prerequisites"), list) else []
    tips = data.get("tips") if isinstance(data.get("tips"), list) else []

    toc = []
    sections = []
    for index, raw_step in enumerate(steps, start=1):
        step = raw_step if isinstance(raw_step, dict) else {"title": str(raw_step)}
        step_title = str(step.get("title") or f"단계 {index}")
        step_id = safe_id(step_title, f"step-{index}")
        toc.append(
            f'<a href="#{esc(step_id)}"><span>{index:02d}</span><b>{esc(step_title)}</b></a>'
        )
        image = str(step.get("image") or "")
        figure = ""
        if image:
            caption = str(step.get("caption") or step_title)
            alt = str(step.get("imageAlt") or f"{step_title} 화면")
            markers = step.get("markers") if isinstance(step.get("markers"), list) else []
            figure = (
                '<figure class="screen">'
                '<div class="screen-image">'
                f'<img src="{esc(image)}" alt="{esc(alt)}">'
                f'{render_markers(markers)}</div>'
                f'<figcaption><span>화면 {index}</span>{esc(caption)}</figcaption>'
                "</figure>"
            )

        detail_image = str(step.get("detailImage") or "")
        detail_figure = ""
        if detail_image:
            detail_caption = str(step.get("detailCaption") or "눌러야 할 위치를 확대했습니다.")
            detail_alt = str(step.get("detailImageAlt") or f"{step_title} 확대 화면")
            detail_markers = step.get("detailMarkers") if isinstance(step.get("detailMarkers"), list) else []
            detail_figure = (
                '<figure class="screen detail">'
                '<div class="screen-image">'
                f'<img src="{esc(detail_image)}" alt="{esc(detail_alt)}">'
                f'{render_markers(detail_markers)}</div>'
                f'<figcaption><span>확대</span>{esc(detail_caption)}</figcaption>'
                "</figure>"
            )

        action = str(step.get("action") or "")
        expected = str(step.get("expected") or "")
        note = str(step.get("note") or "")
        actions = step.get("actions") if isinstance(step.get("actions"), list) else []
        path = str(step.get("path") or "")
        callouts = ""
        if action:
            callouts += f'<div class="callout action"><b>이렇게 하세요</b><p>{esc(action)}</p></div>'
        if expected:
            callouts += f'<div class="callout expected"><b>완료 확인</b><p>{esc(expected)}</p></div>'
        if note:
            callouts += f'<div class="callout note"><b>알아두기</b><p>{esc(note)}</p></div>'

        sections.append(
            f'''<section class="step{' has-detail' if detail_image else ''}" id="{esc(step_id)}" data-step="{index}">
              {f'<p class="menu-path"><span>메뉴 경로</span>{esc(path)}</p>' if path else ''}
              <header class="step-head">
                <span class="step-number">{index:02d}</span>
                <div><p>STEP {index}</p><h2>{esc(step_title)}</h2></div>
              </header>
              <p class="step-description">{esc(step.get("description") or "")}</p>
              <div class="visuals{' has-detail' if detail_image else ''}">{figure}{detail_figure}</div>
              {render_list(actions, "action-list")}
              <div class="callout-grid">{callouts}</div>
            </section>'''
        )

    meta_items = []
    for key, label in (("audience", "대상"), ("duration", "예상 시간"), ("updated", "작성일")):
        if meta.get(key):
            meta_items.append(f'<div><span>{label}</span><b>{esc(meta[key])}</b></div>')

    prerequisite_block = ""
    if prerequisites:
        prerequisite_block = (
            '<section class="before"><div><span>시작 전에</span><h2>미리 준비해 주세요</h2></div>'
            f'{render_list(prerequisites, "check-list")}</section>'
        )

    tips_block = ""
    if tips:
        tips_block = (
            '<section class="finish"><p class="eyebrow">마무리</p><h2>작업을 더 활용하려면</h2>'
            f'{render_list(tips, "tip-list")}'
            '<p class="optional-tool"><b>선택 사항</b> 이 매뉴얼과 화면 이미지는 PPT 스튜디오 스킬로 교육용 슬라이드를 만들 때 재사용할 수 있습니다.</p>'
            '</section>'
        )

    return f'''<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <title>{esc(title)}</title>
  <style>
    :root {{
      --ink:#102033; --muted:#52667d; --blue:#3770bf; --blue-dark:#244d85;
      --lime:#cef26d; --ice:#e8f2ff; --page:#f4f7fb; --paper:#fff;
      --line:#d6e4f7; --warn:#fff2df; --max:860px;
      font-family:"Segoe UI Variable","Pretendard","Noto Sans KR","Malgun Gothic",sans-serif;
      color:var(--ink); background:var(--page); font-synthesis:none;
    }}
    *{{box-sizing:border-box}} html{{scroll-behavior:smooth}} body{{margin:0;font-size:17px;line-height:1.75}}
    a{{color:inherit}} button{{font:inherit}} img{{max-width:100%}}
    .skip{{position:fixed;top:10px;left:10px;z-index:20;padding:10px 14px;background:#fff;transform:translateY(-160%)}}
    .skip:focus{{transform:none}}
    .hero{{position:relative;overflow:hidden;padding:72px max(28px,calc((100vw - 1180px)/2));color:#fff;background:var(--blue-dark)}}
    .hero:after{{content:"";position:absolute;right:-80px;bottom:-150px;width:420px;height:420px;border:70px solid #3770bf;border-radius:50%;opacity:.55}}
    .hero-inner{{position:relative;z-index:1;max-width:820px}}
    .brand{{display:inline-flex;align-items:center;gap:9px;margin:0 0 28px;font-size:14px;font-weight:800;letter-spacing:.08em}}
    .brand i{{width:13px;height:13px;border:3px solid var(--lime);border-radius:50%;box-shadow:0 0 0 4px #3770bf}}
    .kicker,.eyebrow{{margin:0 0 10px;color:var(--lime);font-size:14px;font-weight:850;letter-spacing:.12em;text-transform:uppercase}}
    h1{{max-width:780px;margin:0;font-size:clamp(36px,5.2vw,60px);line-height:1.1;letter-spacing:-.05em;text-wrap:balance}}
    .summary{{max-width:700px;margin:25px 0 0;color:#e8f2ff;font-size:clamp(18px,2vw,22px);line-height:1.65}}
    .meta{{display:flex;flex-wrap:wrap;gap:10px 32px;margin-top:38px;padding-top:24px;border-top:1px solid #ffffff35}}
    .meta div{{display:grid;gap:1px}} .meta span{{color:#bcd3f0;font-size:13px}} .meta b{{font-size:16px}}
    .layout{{display:grid;grid-template-columns:250px minmax(0,var(--max));gap:64px;justify-content:center;padding:54px 28px 110px}}
    .toc{{position:sticky;top:28px;align-self:start;max-height:calc(100vh - 56px);overflow:auto;padding:22px;border:1px solid var(--line);border-radius:18px;background:#ffffffd9;box-shadow:0 12px 30px #244d8510;backdrop-filter:blur(12px)}}
    .toc>p{{margin:0 0 15px;color:var(--muted);font-size:13px;font-weight:800;letter-spacing:.08em}}
    .toc a{{display:grid;grid-template-columns:32px 1fr;gap:9px;align-items:start;padding:11px 7px;border-top:1px solid #e7eef8;text-decoration:none}}
    .toc a span{{color:var(--blue);font-size:13px;font-weight:850}} .toc a b{{font-size:14px;line-height:1.45}}
    .toc a.active{{margin:0 -8px;padding-right:15px;padding-left:15px;border-radius:9px;background:var(--ice)}}
    .print{{width:100%;margin-top:17px;padding:10px;border:1px solid var(--blue);border-radius:9px;color:var(--blue-dark);background:#fff;font-weight:800;cursor:pointer}}
    main{{min-width:0}} .before{{display:grid;grid-template-columns:220px 1fr;gap:32px;margin-bottom:72px;padding:30px;border:1px solid #b9d681;border-radius:20px;background:#f7faef}}
    .before span{{color:#147a4b;font-size:13px;font-weight:850}} .before h2{{margin:3px 0;font-size:24px;line-height:1.25;letter-spacing:-.035em}}
    .check-list,.plain-list,.tip-list{{margin:0;padding:0;list-style:none}} .check-list li{{position:relative;padding:5px 0 5px 31px}}
    .check-list li:before{{content:"✓";position:absolute;left:0;top:7px;display:grid;place-items:center;width:21px;height:21px;border-radius:50%;color:#fff;background:#147a4b;font-size:12px;font-weight:900}}
    .step{{scroll-margin-top:32px;margin-bottom:96px}} .step-head{{display:flex;gap:20px;align-items:center;margin-bottom:15px}}
    .menu-path{{display:flex;align-items:center;gap:12px;margin:0 0 16px;padding:11px 15px;border:1px solid var(--line);border-radius:10px;color:var(--blue-dark);background:#fff;font-size:15px;font-weight:750}}
    .menu-path span{{flex:none;padding:3px 8px;border-radius:5px;color:#fff;background:var(--blue-dark);font-size:12px;font-weight:850}}
    .step-number{{display:grid;place-items:center;flex:none;width:68px;height:68px;border-radius:20px;color:var(--ink);background:var(--lime);box-shadow:inset 0 -6px 0 #b7dc52;font-size:26px;font-weight:900}}
    .step-head p{{margin:0;color:var(--blue);font-size:13px;font-weight:850;letter-spacing:.13em}}
    .step h2{{margin:1px 0 0;font-size:clamp(27px,4vw,38px);line-height:1.2;letter-spacing:-.045em}}
    .step-description{{margin:0 0 26px;color:var(--muted);font-size:18px;line-height:1.75}}
    .screen{{margin:0 0 24px;overflow:hidden;border:1px solid #bfd1e8;border-radius:18px;background:#e7eef8;box-shadow:0 22px 50px #244d8520}}
    .screen-image{{position:relative}} .screen img{{display:block;width:100%;height:auto;background:#dce7f5}}
    .marker{{position:absolute;z-index:2;display:grid;place-items:center;width:36px;height:36px;border:3px solid #fff;border-radius:50%;color:#fff;background:#df3e35;box-shadow:0 2px 0 #9d1f1a,0 0 0 3px #df3e3580;font-size:16px;font-weight:900;transform:translate(-50%,-50%)}}
    .screen figcaption{{display:flex;gap:12px;padding:13px 17px;color:var(--muted);background:#fff;font-size:14px}}
    .screen figcaption span{{color:var(--blue-dark);font-weight:850}}
    .visuals.has-detail{{display:grid;grid-template-columns:minmax(0,1.05fr) minmax(0,.95fr);gap:16px;align-items:start;margin-bottom:24px}}
    .visuals.has-detail .screen{{height:100%;margin:0}} .visuals.has-detail .screen-image{{display:grid;align-items:center;min-height:240px;background:#edf2f8}}
    .screen.detail{{width:100%;margin:0;border:4px solid var(--blue)}}
    .screen.detail figcaption{{background:var(--ice)}}
    .action-list{{display:grid;gap:10px;margin:0 0 16px;padding:0;list-style:none;counter-reset:actions}}
    .action-list li{{position:relative;min-height:42px;padding:8px 10px 8px 52px;border-bottom:1px solid #e3ebf5;font-weight:700;counter-increment:actions}}
    .action-list li:before{{content:counter(actions);position:absolute;left:4px;top:5px;display:grid;place-items:center;width:32px;height:32px;border-radius:9px;color:#fff;background:var(--blue);font-size:14px;font-weight:900}}
    .callout-grid{{display:grid;gap:12px}} .callout{{padding:20px 22px;border-left:6px solid var(--blue);background:var(--ice)}}
    .callout b{{display:block;margin-bottom:3px;font-size:14px}} .callout p{{margin:0;font-size:17px}}
    .callout.expected{{border-color:#8bbd36;background:#f5fbe7}} .callout.note{{border-color:#e69b3c;background:var(--warn)}}
    .finish{{margin-top:20px;padding:38px;border-radius:24px;color:#fff;background:var(--ink)}}
    .finish h2{{margin:0 0 19px;font-size:32px;letter-spacing:-.04em}} .tip-list{{display:grid;gap:8px}}
    .tip-list li{{padding-left:20px;position:relative}} .tip-list li:before{{content:"";position:absolute;left:0;top:.75em;width:8px;height:8px;border-radius:50%;background:var(--lime)}}
    .optional-tool{{margin:28px 0 0;padding-top:22px;border-top:1px solid #ffffff2b;color:#d9e4f2;font-size:15px}}
    .optional-tool b{{display:inline-block;margin-right:8px;color:var(--lime)}}
    .footer{{padding:28px;color:var(--muted);background:#e8eef6;text-align:center;font-size:14px}}
    :focus-visible{{outline:3px solid #8dc2ff;outline-offset:3px}}
    @media(max-width:900px){{.layout{{display:block;padding:34px 20px 80px}}.toc{{position:relative;top:auto;max-height:none;margin-bottom:48px}}.toc nav{{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 12px}}.before{{grid-template-columns:1fr}}}}
    @media(max-width:700px){{.visuals.has-detail{{grid-template-columns:1fr}}.visuals.has-detail .screen-image{{min-height:0}}}}
    @media(max-width:560px){{body{{font-size:16px}}.hero{{padding:50px 22px}}.brand{{margin-bottom:25px}}.meta{{display:grid;grid-template-columns:1fr 1fr}}.toc nav{{grid-template-columns:1fr}}.before{{padding:23px}}.step{{margin-bottom:72px}}.step-head{{align-items:flex-start}}.step-number{{width:56px;height:56px;border-radius:16px;font-size:21px}}.step-description{{font-size:17px}}.menu-path{{display:grid;gap:4px}}.menu-path span{{width:max-content}}.screen{{margin-right:-6px;margin-left:-6px;border-radius:13px}}.visuals.has-detail{{margin-right:-6px;margin-left:-6px}}.screen.detail{{width:100%;margin-left:0;margin-right:0}}.marker{{width:32px;height:32px;font-size:14px}}.callout{{padding:17px}}.finish{{padding:27px 22px}}}}
    @media print{{@page{{size:A4;margin:14mm}}body{{font-size:10.5pt;background:#fff}}.hero{{min-height:118mm;padding:18mm 0;background:#fff!important;color:var(--ink)}}.hero:after,.toc,.print,.brand,.skip{{display:none!important}}.summary{{color:var(--muted)}}.meta{{border-color:var(--line)}}.layout{{display:block;padding:8mm 0}}.before{{padding:7mm}}.before,.step,.screen,.callout,.finish{{break-inside:avoid;box-shadow:none}}.step{{break-before:page;margin:0}}.step-head{{margin-bottom:3mm}}.step-number{{width:15mm;height:15mm;border-radius:5mm}}.step-description{{margin-bottom:4mm;font-size:11pt}}.menu-path{{margin-bottom:4mm;padding:2.5mm 4mm}}.visuals.has-detail{{grid-template-columns:1fr 1fr;gap:4mm;margin-bottom:4mm}}.visuals.has-detail .screen-image{{min-height:0}}.screen{{margin-bottom:4mm}}.screen img{{display:block;width:auto;max-width:100%;max-height:88mm;margin:auto;object-fit:contain}}.visuals.has-detail .screen img{{max-height:70mm}}.screen figcaption{{padding:2.5mm 4mm}}.action-list{{gap:0;margin-bottom:3mm}}.action-list li{{min-height:8mm;padding-top:1.5mm;padding-bottom:1.5mm}}.callout-grid{{gap:2mm;break-inside:avoid}}.callout{{padding:3mm 4mm}}.finish{{break-before:page;min-height:90mm;color:var(--ink);background:#f1f4f8}}.optional-tool{{color:var(--muted);border-color:var(--line)}}.footer{{display:none}}}}
    @media screen {{
      .hero{{padding:32px max(24px,calc((100vw - 1180px)/2));color:var(--ink);background:#fff;border-bottom:1px solid var(--line)}}
      .hero:after,.brand,.kicker{{display:none}} .hero-inner{{max-width:980px}}
      h1{{max-width:none;font-size:clamp(28px,3.2vw,40px);line-height:1.2}}
      .summary{{max-width:900px;margin-top:12px;color:var(--muted);font-size:17px;line-height:1.55}}
      .meta{{margin-top:20px;padding-top:14px;border-color:var(--line)}} .meta span{{color:var(--muted)}} .meta b{{font-size:15px}}
      .layout{{grid-template-columns:210px minmax(0,1080px);gap:32px;padding:32px 24px 72px}}
      .toc{{top:18px;padding:14px;border-radius:10px;box-shadow:none;backdrop-filter:none}} .toc a{{grid-template-columns:28px 1fr;padding:8px 4px}}
      .before{{grid-template-columns:180px 1fr;margin-bottom:42px;padding:22px;border-radius:10px}}
      .step{{margin-bottom:58px}} .menu-path{{margin-bottom:12px;padding:8px 12px;border-radius:7px}}
      .step-head{{gap:13px;margin-bottom:9px}} .step-number{{width:42px;height:42px;border-radius:50%;box-shadow:none;font-size:18px}}
      .step-head p{{display:none}} .step h2{{font-size:clamp(24px,3vw,30px)}} .step-description{{margin-bottom:16px;font-size:16px;line-height:1.6}}
      .screen{{margin-bottom:15px;border-radius:8px;box-shadow:none;background:#eef3f8}} .screen figcaption{{padding:9px 13px;font-size:13px}}
      .visuals.has-detail{{gap:12px;margin-bottom:15px}} .action-list{{gap:0;margin-bottom:10px}}
      .action-list li{{min-height:36px;padding:6px 8px 6px 44px;font-size:16px}} .action-list li:before{{top:4px;width:28px;height:28px;border-radius:50%;font-size:12px}}
      .callout-grid{{grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:8px}} .callout{{padding:13px 15px;border-left-width:4px}} .callout p{{font-size:16px}}
      .finish{{padding:25px;border-radius:10px}}
    }}
    @media print {{ .hero{{min-height:0;padding:7mm 0}} .layout{{padding-top:5mm}} .step-number{{width:11mm;height:11mm;border-radius:50%}} .screen img{{max-height:105mm}} }}
  </style>
</head>
<body>
  <a class="skip" href="#content">본문으로 바로가기</a>
  <header class="hero">
    <div class="hero-inner">
      <p class="brand"><i></i> 화면 따라하기</p>
      <p class="kicker">Step-by-step guide</p>
      <h1>{esc(title)}</h1>
      <p class="summary">{esc(summary)}</p>
      <div class="meta">{''.join(meta_items)}</div>
    </div>
  </header>
  <div class="layout">
    <aside class="toc" aria-label="단계 목차">
      <p>진행 순서</p><nav>{''.join(toc)}</nav>
      <button class="print" type="button" onclick="window.print()">인쇄 · PDF 저장</button>
    </aside>
    <main id="content">{prerequisite_block}{''.join(sections)}{tips_block}</main>
  </div>
  <footer class="footer">이 문서는 흙캡 프로젝트에서 생성되었습니다.</footer>
  <script>
    const links=[...document.querySelectorAll('.toc a')];
    const sections=[...document.querySelectorAll('.step')];
    if('IntersectionObserver' in window){{
      const observer=new IntersectionObserver(entries=>{{
        const current=entries.filter(e=>e.isIntersecting).sort((a,b)=>b.intersectionRatio-a.intersectionRatio)[0];
        if(!current)return;
        links.forEach(a=>a.classList.toggle('active',a.hash==='#'+current.target.id));
      }},{{rootMargin:'-18% 0px -62% 0px',threshold:[0,.2,.5]}});
      sections.forEach(section=>observer.observe(section));
    }}
  </script>
</body>
</html>'''


def main() -> int:
    parser = argparse.ArgumentParser(description="흙캡 교육 매뉴얼 HTML 생성기")
    parser.add_argument("input", type=Path, help="매뉴얼 JSON")
    parser.add_argument("output", type=Path, help="출력 HTML")
    args = parser.parse_args()
    try:
        data = json.loads(args.input.read_text(encoding="utf-8-sig"))
        if not isinstance(data, dict):
            raise ValueError("최상위 JSON은 객체여야 합니다.")
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(render_manual(data), encoding="utf-8")
        print(str(args.output.resolve()))
        return 0
    except (OSError, ValueError, json.JSONDecodeError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    raise SystemExit(main())
