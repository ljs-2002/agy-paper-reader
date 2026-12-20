#!/usr/bin/env python3
"""Extract structured reading-order sections, paragraphs, and figures from an academic PDF.

Also detects and strips hidden/invisible/repeated prompt-injection blocks without leaking
their instructions into the extracted paper JSON.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
from collections import Counter
from datetime import datetime, timezone
from typing import Any

import fitz  # PyMuPDF
from PIL import Image, ImageChops


def slugify_id(raw: str) -> str:
    s = re.sub(r"[^a-zA-Z0-9._-]+", "-", raw.strip()).strip("-")
    return (s[:72] or "paper")


def clean_hyphenation(text: str) -> str:
    # Fix soft/hard line-break hyphenation and normalize whitespace
    text = re.sub(r"(\w)-\s*\n\s*(\w)", r"\1\2", text)
    text = re.sub(r"\s*\n\s*", " ", text)
    text = re.sub(r"\s{2,}", " ", text)
    return text.strip()


def is_hidden_span(span: dict[str, Any]) -> bool:
    size = float(span.get("size", 10.0))
    color = int(span.get("color", 0))
    r = (color >> 16) & 0xFF
    g = (color >> 8) & 0xFF
    b = color & 0xFF
    text = str(span.get("text", "")).strip()
    if not text:
        return False
    # White or near-white text on white paper
    if r >= 242 and g >= 242 and b >= 242:
        return True
    # Extremely tiny hidden text (ignoring single superscript footnote markers)
    if size < 5.0 and len(text) > 3:
        return True
    return False


def is_margin_line_numbers(block_bbox: tuple[float, float, float, float], text: str, page_w: float) -> bool:
    x0, _, x1, _ = block_bbox
    stripped = text.strip()
    if not stripped:
        return True
    # Outer margin line-number columns
    if (x1 < page_w * 0.085 or x0 > page_w * 0.915) and re.fullmatch(r"[\d\s]+", stripped):
        return True
    return False


def is_running_header_footer(block_bbox: tuple[float, float, float, float], text: str, page_h: float) -> bool:
    _, y0, _, y1 = block_bbox
    stripped = text.strip()
    if y1 < page_h * 0.065 or y0 > page_h * 0.925:
        if len(stripped) < 260:
            return True
    return False


def detect_heading(text: str, avg_size: float, is_bold: bool) -> tuple[bool, int]:
    """Return (is_heading, level) for a candidate block."""
    t = text.strip()
    if not t or len(t) > 140 or "\n" in t and len(t.splitlines()) > 2:
        return False, 1
    single = re.sub(r"\s+", " ", t)
    if re.fullmatch(r"(Abstract|Introduction|Related Work|Conclusion|Conclusions|Limitations|References|Acknowledgments|Acknowledgements)", single, re.I):
        return True, 1
    if re.match(r"^(?:[1-9]\d?|[A-Z])\s+[A-Z][A-Za-z0-9\s:,\-&/()]{1,90}$", single) and not single.endswith("."):
        return True, 1
    if re.match(r"^(?:[1-9]\d?\.[1-9]\d?|[A-Z]\.[1-9]\d?)\s+[A-Z][A-Za-z0-9\s:,\-&/()]{1,90}$", single) and not single.endswith("."):
        return True, 2
    if is_bold and avg_size >= 10.2 and len(single.split()) <= 10 and not single.endswith("."):
        if re.match(r"^(?:\d+(\.\d+)?|[A-Z](\.\d+)?)\b", single):
            lvl = 2 if "." in single.split()[0] else 1
            return True, lvl
    return False, 1


def crop_figure(page: fitz.Page, cap_bbox: tuple[float, float, float, float], prev_text_y1: float, out_path: str) -> bool:
    page_rect = page.rect
    cx0, cy0, cx1, _ = cap_bbox
    cap_w = cx1 - cx0
    is_wide = cap_w > page_rect.width * 0.48

    if is_wide:
        rx0 = max(32.0, page_rect.x0 + 30.0)
        rx1 = min(page_rect.width - 32.0, page_rect.x1 - 30.0)
    else:
        mid = page_rect.width / 2.0
        if (cx0 + cx1) / 2.0 < mid:
            rx0 = max(32.0, page_rect.x0 + 30.0)
            rx1 = mid - 4.0
        else:
            rx0 = mid + 4.0
            rx1 = min(page_rect.width - 32.0, page_rect.x1 - 30.0)

    ry0 = max(page_rect.height * 0.065, prev_text_y1 + 2.0)
    ry1 = max(ry0 + 24.0, cy0 - 3.0)
    clip = fitz.Rect(rx0, ry0, rx1, ry1)
    if clip.height < 35 or clip.width < 60:
        return False

    pix = page.get_pixmap(matrix=fitz.Matrix(3.0, 3.0), clip=clip, alpha=False)
    img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
    bg = Image.new("RGB", img.size, (255, 255, 255))
    diff = ImageChops.difference(img, bg)
    bbox = diff.getbbox()
    if not bbox:
        return False

    pad = 16
    cropped = img.crop((
        max(0, bbox[0] - pad),
        max(0, bbox[1] - pad),
        min(img.width, bbox[2] + pad),
        min(img.height, bbox[3] + pad),
    ))
    if cropped.width < 60 or cropped.height < 35:
        return False
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    cropped.save(out_path, optimize=True)
    return True


def order_page_blocks(blocks: list[dict[str, Any]], page_w: float) -> list[dict[str, Any]]:
    """Order blocks in 1-column or 2-column reading order."""
    mid = page_w / 2.0
    wide_blocks = []
    left_blocks = []
    right_blocks = []

    for b in blocks:
        x0, y0, x1, y1 = b["bbox"]
        # Spans across column center with significant width on both sides
        if x0 < mid - 24 and x1 > mid + 24 and (x1 - x0) > page_w * 0.46:
            wide_blocks.append(b)
        elif (x0 + x1) / 2.0 < mid:
            left_blocks.append(b)
        else:
            right_blocks.append(b)

    # If mostly wide blocks, it's single-column
    if len(left_blocks) <= 1 and len(right_blocks) <= 1 and wide_blocks:
        all_b = wide_blocks + left_blocks + right_blocks
        all_b.sort(key=lambda item: (item["bbox"][1], item["bbox"][0]))
        return all_b

    wide_blocks.sort(key=lambda item: item["bbox"][1])
    left_blocks.sort(key=lambda item: item["bbox"][1])
    right_blocks.sort(key=lambda item: item["bbox"][1])

    # Top wide blocks (above two-column content), then left col, then right col, then bottom wide blocks
    col_min_y = min([b["bbox"][1] for b in (left_blocks + right_blocks)], default=1e9)
    top_wide = [b for b in wide_blocks if b["bbox"][1] < col_min_y + 15]
    bottom_wide = [b for b in wide_blocks if b["bbox"][1] >= col_min_y + 15]
    return top_wide + left_blocks + right_blocks + bottom_wide


def extract_pdf(pdf_path: str, out_dir: str, paper_id: str | None = None, title_override: str | None = None) -> dict[str, Any]:
    doc = fitz.open(pdf_path)
    figures_dir = os.path.join(out_dir, "figures")
    os.makedirs(out_dir, exist_ok=True)
    os.makedirs(figures_dir, exist_ok=True)

    hidden_block_count = 0
    page_blocks_raw: list[list[dict[str, Any]]] = []
    repeated_counter: Counter[str] = Counter()

    # Pass 1: extract text blocks & identify hidden spans
    for page_idx, page in enumerate(doc):
        page_w = float(page.rect.width)
        page_h = float(page.rect.height)
        text_dict = page.get_text("dict")
        page_items: list[dict[str, Any]] = []
        seen_on_page: set[str] = set()

        for blk in text_dict.get("blocks", []):
            if blk.get("type", 0) != 0:
                continue
            bbox = tuple(float(v) for v in blk["bbox"])
            visible_parts: list[str] = []
            sizes: list[float] = []
            bold_chars = 0
            total_chars = 0
            blk_hidden = 0

            for line in blk.get("lines", []):
                line_parts: list[str] = []
                for span in line.get("spans", []):
                    stext = str(span.get("text", ""))
                    if not stext:
                        continue
                    if is_hidden_span(span):
                        blk_hidden += 1
                        continue
                    line_parts.append(stext)
                    sizes.append(float(span.get("size", 10.0)))
                    flags = int(span.get("flags", 0))
                    font_name = str(span.get("font", "")).lower()
                    if (flags & 16) or "bold" in font_name:
                        bold_chars += len(stext)
                    total_chars += len(stext)
                if line_parts:
                    visible_parts.append("".join(line_parts))

            if blk_hidden > 0 and not visible_parts:
                hidden_block_count += 1
                continue

            raw_text = "\n".join(visible_parts).strip()
            if not raw_text:
                continue
            if is_margin_line_numbers(bbox, raw_text, page_w):
                continue
            if is_running_header_footer(bbox, raw_text, page_h):
                continue

            cleaned = clean_hyphenation(raw_text)
            if not cleaned:
                continue

            norm_key = re.sub(r"\s+", " ", cleaned).strip()
            if len(norm_key.split()) >= 8 and norm_key not in seen_on_page:
                seen_on_page.add(norm_key)
                repeated_counter[norm_key] += 1

            avg_size = sum(sizes) / len(sizes) if sizes else 10.0
            is_bold = total_chars > 0 and (bold_chars / total_chars) > 0.55

            page_items.append({
                "page": page_idx,
                "bbox": bbox,
                "text": cleaned,
                "norm": norm_key,
                "avg_size": avg_size,
                "is_bold": is_bold,
            })

        page_blocks_raw.append(page_items)

    # Identify suspicious repeated blocks across >= 3 pages (prompt injection / watermark boilerplate)
    repeated_keys = {k for k, cnt in repeated_counter.items() if cnt >= 3 and len(doc) >= 3}
    suspicious_repeated = 0
    for k in repeated_keys:
        if any(w in k.lower() for w in ("summary:", "conclusion:", "prompt", "instruction", "as you write", "quoted exactly", "banach")):
            suspicious_repeated += 1

    # Pass 2: title, figures, and ordered blocks
    title_en = title_override or ""
    if not title_en and page_blocks_raw:
        p1_candidates = [b for b in page_blocks_raw[0] if b["bbox"][1] < doc[0].rect.height * 0.35 and len(b["text"]) >= 8]
        if p1_candidates:
            p1_candidates.sort(key=lambda b: (-b["avg_size"], b["bbox"][1]))
            title_en = p1_candidates[0]["text"]
    if not title_en:
        title_en = os.path.splitext(os.path.basename(pdf_path))[0]

    pid = slugify_id(paper_id or f"{os.path.splitext(os.path.basename(pdf_path))[0]}-{hashlib.sha1(pdf_path.encode('utf-8')).hexdigest()[:6]}")

    sections: list[dict[str, Any]] = []
    abstract_parts: list[str] = []
    in_abstract = False
    sec_counter = 0
    blk_counter = 0
    extracted_figs: set[str] = set()

    def ensure_section(title: str, level: int = 1) -> dict[str, Any]:
        nonlocal sec_counter
        sec_counter += 1
        sec = {
            "id": f"sec_{sec_counter}",
            "level": level,
            "titleEn": title,
            "titleZh": "",
            "blocks": [],
        }
        sections.append(sec)
        return sec

    current_sec: dict[str, Any] | None = None

    for page_idx, page in enumerate(doc):
        page_w = float(page.rect.width)
        ordered = order_page_blocks(page_blocks_raw[page_idx], page_w)

        # Track previous text block bottom in each region for figure cropping
        prev_bottom_wide = page.rect.height * 0.065
        prev_bottom_left = page.rect.height * 0.065
        prev_bottom_right = page.rect.height * 0.065
        mid_x = page_w / 2.0

        for item in ordered:
            txt = item["text"]
            if item["norm"] in repeated_keys:
                continue

            # Skip title block on page 1
            if page_idx == 0 and txt == title_en:
                continue
            if page_idx == 0 and re.fullmatch(r"Anonymous Author\(s\)", txt, re.I):
                continue

            bbox = item["bbox"]
            x0, _, x1, y1 = bbox
            is_wide = (x0 < mid_x - 24 and x1 > mid_x + 24 and (x1 - x0) > page_w * 0.46)
            is_left = (x0 + x1) / 2.0 < mid_x

            # Figure caption detection
            fig_match = re.match(r"^(?:Figure|Fig\.?)\s+(\d+)\s*[:.]\s*(.+)$", txt, re.I)
            if fig_match:
                fig_num = fig_match.group(1)
                fig_file = f"fig{fig_num}.png"
                fig_out = os.path.join(figures_dir, fig_file)
                if fig_file not in extracted_figs:
                    prev_y = prev_bottom_wide if is_wide else (prev_bottom_left if is_left else prev_bottom_right)
                    ok = crop_figure(page, bbox, prev_y, fig_out)
                    if ok:
                        extracted_figs.add(fig_file)
                if os.path.exists(fig_out):
                    if current_sec is None:
                        current_sec = ensure_section("Introduction / Opening", 1)
                    blk_counter += 1
                    current_sec["blocks"].append({
                        "id": f"fig_{fig_num}_{blk_counter}",
                        "type": "figure",
                        "en": txt,
                        "zh": "",
                        "figureFile": fig_file,
                        "captionEn": txt,
                        "captionZh": "",
                    })
                if is_wide:
                    prev_bottom_wide = y1
                    prev_bottom_left = max(prev_bottom_left, y1)
                    prev_bottom_right = max(prev_bottom_right, y1)
                elif is_left:
                    prev_bottom_left = y1
                else:
                    prev_bottom_right = y1
                continue

            # Update previous bottom coordinate using real prose/headings (ignore short chart axis/legend labels)
            word_count = len(txt.split())
            is_prose_or_head, _ = detect_heading(txt, item["avg_size"], item["is_bold"])
            if is_prose_or_head or word_count >= 10 or txt.endswith((".", "!", "?", ":")):
                if is_wide:
                    prev_bottom_wide = max(prev_bottom_wide, y1)
                    prev_bottom_left = max(prev_bottom_left, y1)
                    prev_bottom_right = max(prev_bottom_right, y1)
                elif is_left:
                    prev_bottom_left = max(prev_bottom_left, y1)
                else:
                    prev_bottom_right = max(prev_bottom_right, y1)

            # Heading detection
            is_head, level = detect_heading(txt, item["avg_size"], item["is_bold"])
            if is_head:
                if re.fullmatch(r"Abstract", txt, re.I):
                    in_abstract = True
                    continue
                in_abstract = False
                current_sec = ensure_section(txt, level)
                continue

            if in_abstract and current_sec is None:
                if re.match(r"^(CCS Concepts|Keywords)\b", txt):
                    in_abstract = False
                    current_sec = ensure_section("Metadata & Keywords", 1)
                else:
                    abstract_parts.append(txt)
                    continue

            if current_sec is None:
                # Skip short author/affiliation lines before Abstract if no section yet
                if page_idx == 0 and bbox[1] < doc[0].rect.height * 0.25 and len(txt.split()) < 14:
                    continue
                current_sec = ensure_section("Main Content", 1)

            # Merge short continuing paragraph fragment if previous block ended mid-sentence without terminal punctuation
            blocks = current_sec["blocks"]
            if (
                blocks
                and blocks[-1]["type"] == "paragraph"
                and not re.search(r"[.!?:\"”\)\]]$", blocks[-1]["en"])
                and not re.match(r"^(Table\s+\d+|Algorithm\s+\d+|•|-|\[\d+\])", txt)
                and len(blocks[-1]["en"]) < 2400
            ):
                blocks[-1]["en"] = blocks[-1]["en"] + " " + txt
            else:
                blk_counter += 1
                blocks.append({
                    "id": f"p_{blk_counter}",
                    "type": "paragraph",
                    "en": txt,
                    "zh": "",
                })

    # Remove empty sections
    sections = [s for s in sections if s["blocks"]]

    notice = None
    if hidden_block_count > 0 or suspicious_repeated > 0:
        notice = (
            f"检测到并已自动剥离疑似隐藏/重复的提示词注入内容"
            f"（隐形文本块 {hidden_block_count} 处，跨页重复可疑块 {suspicious_repeated} 处），内容已做安全隔离。"
        )

    now = datetime.now(timezone.utc).isoformat()
    paper_doc = {
        "paperId": pid,
        "titleEn": title_en,
        "titleZh": "",
        "authors": "",
        "venue": "",
        "abstractEn": "\n\n".join(abstract_parts).strip(),
        "abstractZh": "",
        "sourcePdfPath": os.path.abspath(pdf_path),
        "importMode": "fast",
        "promptInjectionNotice": notice,
        "sections": sections,
        "paperRev": 1,
        "createdAt": now,
        "updatedAt": now,
    }

    paper_json_path = os.path.join(out_dir, "paper.json")
    with open(paper_json_path, "w", encoding="utf-8") as f:
        json.dump(paper_doc, f, ensure_ascii=False, indent=2)

    summary = {
        "paperId": pid,
        "titleEn": title_en,
        "sectionCount": len(sections),
        "blockCount": sum(len(s["blocks"]) for s in sections),
        "figureCount": len(extracted_figs),
        "figures": sorted(extracted_figs),
        "promptInjectionDetected": bool(notice),
        "paperJsonPath": paper_json_path,
    }
    print(json.dumps(summary, ensure_ascii=False))
    return summary


def main() -> int:
    parser = argparse.ArgumentParser(description="Extract paper sections and figures from PDF.")
    parser.add_argument("--pdf", required=True, help="Path to input PDF")
    parser.add_argument("--out-dir", default=None, help="Output paper directory")
    parser.add_argument("--paper-id", default=None, help="Optional paper ID")
    parser.add_argument("--title", default=None, help="Optional title override")
    parser.add_argument("--page-count", action="store_true", help="Print PDF page count JSON and exit")
    parser.add_argument("--render-pdf-fig", default=None, help="Render page 1 of PDF to this PNG path and exit")
    args = parser.parse_args()

    if not os.path.exists(args.pdf):
        print(f"PDF not found: {args.pdf}", file=sys.stderr)
        return 1

    if args.page_count:
        doc = fitz.open(args.pdf)
        count = len(doc)
        doc.close()
        print(json.dumps({"pageCount": count}))
        return 0

    if args.render_pdf_fig:
        os.makedirs(os.path.dirname(os.path.abspath(args.render_pdf_fig)), exist_ok=True)
        doc = fitz.open(args.pdf)
        if len(doc) == 0:
            doc.close()
            print("Empty PDF figure", file=sys.stderr)
            return 1
        page = doc[0]
        pix = page.get_pixmap(matrix=fitz.Matrix(2.5, 2.5), alpha=False)
        pix.save(args.render_pdf_fig)
        doc.close()
        print(json.dumps({"outPng": os.path.abspath(args.render_pdf_fig)}))
        return 0

    if not args.out_dir:
        print("--out-dir is required for full extraction", file=sys.stderr)
        return 1

    extract_pdf(args.pdf, args.out_dir, paper_id=args.paper_id, title_override=args.title)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
