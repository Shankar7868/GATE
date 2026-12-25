#!/usr/bin/env python3
"""
Extract individual GATE CS questions (2012-2026) from CS/*.pdf into crisp,
lightweight WebP images + structured metadata (JSON & JS global for file://).
Also parses embedded official answer keys (2012, 2014, 2015, 2016, 2017_CS2,
2018, 2020) and handles multi-page questions and linked/common-data stems.
"""

import json
import os
import re
import shutil
import sys
import pymupdf
from PIL import Image, ImageChops

OUT_IMG_DIR = "images"
OUT_DATA_DIR = "data"
DPI = 140
WEBP_QUALITY = 80
PADDING = 14
MAX_WIDTH = 1150

# Clean white background trim
def trim_whitespace(img, pad=PADDING, thresh=248):
    gray = img.convert("L")
    # Create mask of pixels darker than threshold
    mask = gray.point(lambda p: 255 if p < thresh else 0)
    bbox = mask.getbbox()
    if not bbox:
        return None
    left = max(0, bbox[0] - pad)
    top = max(0, bbox[1] - pad)
    right = min(img.width, bbox[2] + pad)
    bottom = min(img.height, bbox[3] + pad)
    if right - left < 30 or bottom - top < 18:
        return None
    return img.crop((left, top, right, bottom))

def vstack_images(imgs, gap=10):
    imgs = [im for im in imgs if im is not None]
    if not imgs:
        return None
    if len(imgs) == 1:
        return imgs[0]
    w = max(im.width for im in imgs)
    h = sum(im.height for im in imgs) + gap * (len(imgs) - 1)
    out = Image.new("RGB", (w, h), (255, 255, 255))
    y = 0
    for im in imgs:
        out.paste(im, (0, y))
        y += im.height + gap
    return out

def render_clip(page, clip_rect, dpi=DPI):
    if clip_rect.height < 6 or clip_rect.width < 20:
        return None
    pix = page.get_pixmap(dpi=dpi, clip=clip_rect, alpha=False)
    img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
    if img.width > MAX_WIDTH:
        ratio = MAX_WIDTH / img.width
        img = img.resize((MAX_WIDTH, int(img.height * ratio)), Image.Resampling.LANCZOS)
    return img

def is_blank_slice(img, thresh=245, min_dark_ratio=0.0005):
    if img is None:
        return True
    gray = img.convert("L")
    # Sample fast via histogram
    hist = gray.histogram()
    dark = sum(hist[:thresh])
    total = img.width * img.height
    return (dark / max(total, 1)) < min_dark_ratio

def guess_qtype_from_text(text, has_key_type=None):
    if has_key_type in ("MCQ", "MSQ", "NAT"):
        return has_key_type
    t = text or ""
    if re.search(r"\bMSQ\b|multiple\s+select", t, re.I):
        return "MSQ"
    has_opts = bool(re.search(r"\(A\)", t) and re.search(r"\(B\)", t) and re.search(r"\(C\)", t) and re.search(r"\(D\)", t))
    if has_opts:
        if re.search(r"\b(is/are|are\s+true|statements?\s+is/are|which\s+of\s+the\s+following\s+are|which\s+one\s+or\s+more)\b", t, re.I):
            return "MSQ"
        return "MCQ"
    if re.search(r"____+|rounded\s+off|round\s+off|nearest\s+integer|in\s+decimal|in\s+bits|in\s+seconds|in\s+ms", t, re.I):
        return "NAT"
    return "MCQ" if has_opts else "NAT"

def default_marks_and_section(qno, layout):
    """Return (section, marks) for standard GATE CS layouts."""
    if layout == "cs_first_55_ga_10":
        # 2012, 2013, 2017: CS 1-55 (1-25: 1M, 26-55: 2M), GA 56-65 (56-60: 1M, 61-65: 2M)
        if qno <= 55:
            return "CS", (1 if qno <= 25 else 2)
        return "GA", (1 if qno <= 60 else 2)
    else:
        # 2015, 2022-2026: GA 1-10 (1-5: 1M, 6-10: 2M), CS 11-65 (11-35: 1M, 36-65: 2M)
        if qno <= 10:
            return "GA", (1 if qno <= 5 else 2)
        return "CS", (1 if qno <= 35 else 2)

def normalize_dashes(s):
    return re.sub(r"[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]", "-", s)

def parse_nat_range(raw):
    s = normalize_dashes(raw.replace("\xa0", " ")).strip()
    if re.search(r"(?i)(marks?\s*to\s*all|mta)", s):
        return {"type": "MTA", "raw": "MTA"}
    # Handle "13.3 to 13.3 OR 13.5 to 13.5"
    parts = re.split(r"\s+OR\s+", s, flags=re.I)
    ranges = []
    for part in parts:
        m = re.search(r"(-?\d+(?:\.\d+)?)\s*(?:to|:)\s*(-?\d+(?:\.\d+)?)", part, re.I)
        if m:
            a, b = float(m.group(1)), float(m.group(2))
            ranges.append([min(a, b), max(a, b)])
        else:
            m2 = re.search(r"(-?\d+(?:\.\d+)?)", part)
            if m2:
                v = float(m2.group(1))
                ranges.append([v, v])
    if ranges:
        return {"type": "NAT", "ranges": ranges, "raw": s}
    return None

def parse_key_entry(sec, qtype, key_str, marks_val):
    ks = key_str.replace("\xa0", " ").strip()
    if re.search(r"(?i)(marks?\s*to\s*all|\bmta\b)", ks):
        return {"section": sec, "type": qtype or "MCQ", "answer": "MTA", "marks": int(marks_val)}
    if qtype == "NAT" or re.search(r"\bto\b|\d\s*:\s*\d|^-?\d+(?:\.\d+)?$", ks):
        parsed = parse_nat_range(ks)
        if parsed and parsed["type"] == "NAT":
            return {"section": sec, "type": "NAT", "ranges": parsed["ranges"], "answer": ks, "marks": int(marks_val)}
    m = re.search(r"\b([A-D])\b", ks)
    if m:
        # Check multi-letter MSQ just in case
        return {"section": sec, "type": qtype or "MCQ", "answer": m.group(1), "marks": int(marks_val)}
    return None

# ---------- Answer Key Parsers ----------

def parse_keys_2012(doc):
    """2012_CS Code A key on pages 18-19 (0-indexed 17-18)."""
    keys = {}
    for pno in (17, 18):
        text = doc[pno].get_text("text").replace("\xa0", " ")
        tokens = [t.strip() for t in text.splitlines() if t.strip()]
        i = 0
        while i < len(tokens):
            if tokens[i] == "CS" and i + 2 < len(tokens) and tokens[i+1].isdigit():
                qno = int(tokens[i+1])
                ans = tokens[i+2]
                sec, marks = default_marks_and_section(qno, "cs_first_55_ga_10")
                entry = parse_key_entry(sec, "MCQ", ans, marks)
                if entry:
                    keys[(sec, qno)] = entry
                i += 6
            else:
                i += 1
    return keys

def parse_keys_2014(doc, page_idx):
    """2014_CS two-column table: Section | QNo | Key/Range | Marks."""
    keys = {}
    text = normalize_dashes(doc[page_idx].get_text("text").replace("\xa0", " "))
    # Flatten lines into regex matches
    pat = re.compile(
        r"\b(GA|CS)\s+(\d{1,2})\s+(Marks\s+to\s+All|[A-D]|-?\d+(?:\.\d+)?\s+to\s+-?\d+(?:\.\d+)?(?:\s+OR\s+-?\d+(?:\.\d+)?\s+to\s+-?\d+(?:\.\d+)?)?)\s+([12])\b",
        re.I
    )
    flat = re.sub(r"\s+", " ", text)
    for m in pat.finditer(flat):
        sec = m.group(1).upper()
        qno = int(m.group(2))
        val = m.group(3).strip()
        marks = int(m.group(4))
        qtype = "NAT" if "to" in val.lower() and "marks" not in val.lower() else "MCQ"
        entry = parse_key_entry(sec, qtype, val, marks)
        if entry:
            keys[(sec, qno)] = entry
    return keys

def parse_keys_2016_2017_2018_2020(doc, page_indices):
    """Generic tabular key parser for 2016, 2017_CS2, 2018, 2020."""
    keys = {}
    full = ""
    for p in page_indices:
        full += "\n" + doc[p].get_text("text").replace("\xa0", " ")
    flat = re.sub(r"\s+", " ", full)
    # Remove header noise in 2020
    flat = re.sub(r"GATE 2020.*", "", flat) if False else flat
    # Patterns:
    # 2020: QNo Session(6) Type Sec Key Marks
    # Others: QNo Type Sec Key Marks
    pat_2020 = re.compile(
        r"\b(\d{1,2})\s+6\s+(MCQ|NAT|MSQ)\s+(GA|CS(?:-[12])?)\s+(MTA|Marks\s*to\s*All|[A-D]|-?\d+(?:\.\d+)?\s+to\s+-?\d+(?:\.\d+)?(?:\s+OR\s+-?\d+(?:\.\d+)?\s+to\s+-?\d+(?:\.\d+)?)?)\s+([12])\b",
        re.I
    )
    pat_std = re.compile(
        r"\b(\d{1,2})\s+(MCQ|NAT|MSQ)\s+(GA|CS(?:-[12])?)\s+(MTA|Marks\s*to\s*All|[A-D]|-?\d+(?:\.\d+)?\s*(?:to|:)\s*-?\d+(?:\.\d+)?(?:\s+OR\s+-?\d+(?:\.\d+)?\s+to\s+-?\d+(?:\.\d+)?)?)\s+([12])\b",
        re.I
    )
    # Try 2020 first if it matches >= 30 rows
    m20 = list(pat_2020.finditer(flat))
    matches = m20 if len(m20) >= 30 else list(pat_std.finditer(flat))
    for m in matches:
        qno = int(m.group(1))
        qtype = m.group(2).upper()
        sec_raw = m.group(3).upper()
        sec = "GA" if sec_raw.startswith("GA") else "CS"
        val = m.group(4).strip()
        marks = int(m.group(5))
        entry = parse_key_entry(sec, qtype, val, marks)
        if entry:
            keys[(sec, qno)] = entry
    return keys

def extract_2015_green_choice(page, y_top, y_bot):
    """Detect which option row (1=A, 2=B, 3=C, 4=D) has a green checkmark."""
    if y_bot <= y_top + 10:
        return None
    clip = pymupdf.Rect(0, y_top, min(140, page.rect.width), y_bot)
    pix = page.get_pixmap(dpi=100, clip=clip, alpha=False)
    img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
    w, h = img.size
    # Divide horizontally into non-empty row bands where check/cross icons exist
    # Better: find Y positions of distinctly colored pixels (green check vs red X)
    px = img.load()
    green_ys = []
    red_ys = []
    for y in range(h):
        g_cnt = 0
        r_cnt = 0
        for x in range(w):
            r, g, b = px[x, y]
            if g > 130 and g > r + 30 and g > b + 30:
                g_cnt += 1
            elif r > 170 and r > g + 50 and r > b + 50:
                r_cnt += 1
        if g_cnt >= 3:
            green_ys.append(y)
        if r_cnt >= 3:
            red_ys.append(y)
    if not green_ys:
        return None
    # Group consecutive Y's into icon centers
    def clusters(ys):
        if not ys:
            return []
        groups = [[ys[0]]]
        for y in ys[1:]:
            if y - groups[-1][-1] <= 8:
                groups[-1].append(y)
            else:
                groups.append([y])
        return [sum(g) / len(g) for g in groups]

    g_centers = clusters(green_ys)
    r_centers = clusters(red_ys)
    if len(g_centers) != 1:
        return None
    all_icons = sorted([(y, "G") for y in g_centers] + [(y, "R") for y in r_centers])
    if len(all_icons) != 4:
        return None
    for idx, (_, kind) in enumerate(all_icons):
        if kind == "G":
            return ["A", "B", "C", "D"][idx]
    return None

# ---------- Line-Based Marker Extraction ----------

def get_page_lines(page):
    """Return list of (y0, y1, x0, text) sorted top-to-bottom, merging split lines on same row for 2017 markers."""
    lines = []
    d = page.get_text("dict")
    for b in d["blocks"]:
        if b["type"] != 0:
            continue
        for l in b["lines"]:
            t = "".join(s["text"] for s in l["spans"]).replace("\xa0", " ").strip()
            if t:
                lines.append((l["bbox"][1], l["bbox"][3], l["bbox"][0], t))
    lines.sort(key=lambda r: (r[0], r[2]))
    # Merge split "Question Number :" + "1  Correct : ..." sitting on the same baseline
    merged = []
    i = 0
    while i < len(lines):
        y0, y1, x0, t = lines[i]
        if t.rstrip().endswith("Question Number :") and i + 1 < len(lines) and abs(lines[i+1][0] - y0) < 6:
            ny0, ny1, nx0, nt = lines[i+1]
            merged.append((min(y0, ny0), max(y1, ny1), x0, f"{t} {nt}"))
            i += 2
        else:
            # Collapse accidental space inside "Question Number : 3 5"
            t = re.sub(r"^(Question\s+Number\s*:\s*)(\d)\s+(\d)\b", r"\1\2\3", t, flags=re.I)
            merged.append((y0, y1, x0, t))
            i += 1
    return merged

def save_webp(img, out_path):
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    # Check if essentially grayscale to shrink file size even further while keeping crisp text
    img.save(out_path, "WEBP", quality=WEBP_QUALITY, method=4)
    return img.width, img.height

def extract_standard_paper(doc, cfg):
    """
    Generic high-precision question splitter for text-marker & image-embedded PDFs.
    Supports:
      - continuous 1..65 (2012, 2013, 2017, 2022-2026)
      - split GA 1..10 + CS 1..55 (2014, 2016, 2018, 2020)
      - 2015 inline 'Options :' & 'Correct Answer :' stripping + green-check key extraction
      - Common Data / Linked Answer preamble attachment
    """
    paper_id = cfg["id"]
    pdf_name = cfg["pdf"]
    year = cfg["year"]
    session = cfg["session"]
    keys = cfg.get("keys", {})
    sections_cfg = cfg["sections"]  # list of {name, start_page, end_page, y_min, y_max, x_min, x_max, marker_re, layout}
    is_2015 = cfg.get("is_2015", False)
    is_2017 = cfg.get("is_2017", False)

    out_questions = []
    paper_dir = os.path.join(OUT_IMG_DIR, paper_id)
    if os.path.exists(paper_dir):
        shutil.rmtree(paper_dir)
    os.makedirs(paper_dir, exist_ok=True)

    for sc in sections_cfg:
        sec_override = sc.get("section")  # "GA", "CS", or None (auto from qno)
        p_start = sc["start_page"] - 1
        p_end = sc["end_page"]  # exclusive-style: 1-based inclusive
        y_min_d = sc["y_min"]
        y_max_d = sc["y_max"]
        x_min_d = sc.get("x_min", 0)
        x_max_d = sc.get("x_max", 9999)
        marker_re = re.compile(sc["marker_re"], re.I)
        layout = sc.get("layout", "ga_first_10_cs_55")
        max_x_marker = sc.get("max_x_marker", 160)

        # Step 1: scan all markers in page order
        markers = []  # (page_idx, y0, y1, qno, raw_line)
        preambles = []  # (page_idx, y0, text) for Common Data / Linked Answer
        strip_marks = []  # For 2015: (page_idx, y0, kind) where kind in ('options','correct')

        for pi in range(p_start, p_end):
            page = doc[pi]
            pw, ph = page.rect.width, page.rect.height
            y_hi = y_min_d if isinstance(y_min_d, (int, float)) else 0
            y_lo = y_max_d if y_max_d > 0 else ph + y_max_d
            lines = get_page_lines(page)

            for (y0, y1, x0, t) in lines:
                if y0 < y_hi - 8 or y0 > y_lo + 8:
                    continue
                if x0 <= max_x_marker:
                    m = marker_re.match(t)
                    if m:
                        qno = int(m.group(1))
                        # Avoid matching range headings like "Q.1 - Q.5" or "Q.1 to Q.25"
                        if re.search(r"Q\.?\s*\d+\s*[-–—to]+\s*Q\.?\s*\d+", t, re.I):
                            continue
                        if not (1 <= qno <= 65):
                            continue
                        # Avoid duplicate marker on same line
                        if markers and markers[-1][0] == pi and markers[-1][3] == qno and abs(markers[-1][1] - y0) < 12:
                            continue
                        markers.append((pi, y0, y1, qno, t))
                        continue
                if re.search(r"^(?:Common\s+Data\s+for|Statement\s+for\s+Linked\s+Answer)\s+Questions?\s+(\d+)\s+and\s+(\d+)", t, re.I):
                    pm = re.search(r"Questions?\s+(\d+)\s+and\s+(\d+)", t, re.I)
                    preambles.append((pi, y0, int(pm.group(1)), int(pm.group(2)), t))
                if is_2015:
                    if re.match(r"^Options\s*:\s*$", t, re.I):
                        strip_marks.append((pi, y0, "options"))
                    elif re.match(r"^Correct\s+Answer\s*:", t, re.I):
                        strip_marks.append((pi, y0, "correct"))

        # Deduplicate strictly non-increasing glitches (keep first occurrence of each qno in order)
        cleaned = []
        seen_q = set()
        for mk in markers:
            qno = mk[3]
            # Special case: some headers mention Q.1 inside prose
            if qno in seen_q:
                continue
            if cleaned and qno < cleaned[-1][3] and len(cleaned) >= 10:
                continue
            seen_q.add(qno)
            cleaned.append(mk)
        markers = cleaned

        # Build preamble images map: qno -> PIL image
        preamble_imgs = {}
        for (ppi, py0, qa, qb, pt) in preambles:
            # Preamble ends at qa marker
            end_pi, end_y = ppi, None
            for mk in markers:
                if mk[3] == qa:
                    end_pi, end_y = mk[0], mk[1] - 2
                    break
            if end_y is not None and end_pi == ppi and end_y > py0 + 8:
                page = doc[ppi]
                clip = pymupdf.Rect(x_min_d, max(y_min_d, py0 - 4), min(page.rect.width, x_max_d), end_y)
                im = trim_whitespace(render_clip(page, clip), pad=8)
                if im is not None:
                    preamble_imgs[qa] = im
                    preamble_imgs[qb] = im

        # Step 2: extract each question region [mk[i] .. mk[i+1])
        for idx, (pi, y0, y1, qno, raw_line) in enumerate(markers):
            if idx + 1 < len(markers):
                npi, ny0, _, _, _ = markers[idx + 1]
            else:
                npi = p_end - 1
                ny0 = None

            slices = []
            text_acc = []
            ans_2015 = None
            qtype_2015 = None
            if is_2015:
                qm = re.search(r"Question\s+Type\s*:\s*(MCQ|NAT|MSQ)", raw_line, re.I)
                if qm:
                    qtype_2015 = qm.group(1).upper()

            for p in range(pi, npi + 1):
                page = doc[p]
                pw, ph = page.rect.width, page.rect.height
                y_hi = y_min_d if isinstance(y_min_d, (int, float)) else 0
                y_lo = y_max_d if y_max_d > 0 else ph + y_max_d

                # For 2017, skip the red "Question Number : X   Correct : 1  Wrong : -0.33" header line so marks aren't spoiled or awkward (we show badges in UI!)
                if p == pi:
                    top = (y1 + 2) if is_2017 else max(y_hi, y0 - 4)
                    if is_2015:
                        top = y1 + 1
                else:
                    top = y_hi

                if p == npi and ny0 is not None:
                    bot = min(y_lo, ny0 - 3)
                else:
                    bot = y_lo

                if bot <= top + 4:
                    continue

                # For 2015: strip 'Options :' / 'Correct Answer :' region AND parse answer!
                page_stop = bot
                if is_2015:
                    for (spi, sy0, skind) in strip_marks:
                        if spi == p and top - 6 <= sy0 <= bot:
                            if skind == "options":
                                # Extract green checkmark from [sy0 .. bot] (or next page top if needed)
                                ans_end = bot
                                if ans_end - sy0 < 35 and p + 1 < p_end:
                                    # Options icons are on top of next page
                                    np_pg = doc[p + 1]
                                    ans_2015 = extract_2015_green_choice(np_pg, 0, min(180, np_pg.rect.height))
                                else:
                                    ans_2015 = extract_2015_green_choice(page, sy0, ans_end)
                                page_stop = min(page_stop, sy0 - 2)
                                break
                            elif skind == "correct":
                                # Read NAT answer text from [sy0-4 .. sy0+26]
                                txt_nat = page.get_text("text", clip=pymupdf.Rect(0, max(0, sy0 - 4), pw, min(ph, sy0 + 26)))
                                nm = re.search(r"Correct\s+Answer\s*:\s*([-\d.]+(?:\s*(?:to|:)\s*[-\d.]+)?)", txt_nat, re.I)
                                if nm:
                                    ans_2015 = nm.group(1).strip()
                                page_stop = min(page_stop, sy0 - 2)
                                break

                if page_stop <= top + 4:
                    continue

                # Also stop before section footer headings like "General Aptitude (GA) Questions" or "Q.26 to Q.55 carry" or "Linked Answer Questions" or "Number of Questions:"
                p_lines = get_page_lines(page)
                for (ly0, ly1, lx0, lt) in p_lines:
                    if top + 12 < ly0 < page_stop:
                        if re.match(r"^(?:General\s+Aptitude|Q\.?\s*\d+\s*[-–—to]+\s*Q\.?\s*\d+|Linked\s+Answer\s+Questions|Common\s+Data\s+Questions|Common\s+Data\s+for|Statement\s+for\s+Linked|Number\s+of\s+Questions\s*:|Section\s+Marks\s*:)", lt, re.I):
                            page_stop = min(page_stop, ly0 - 3)
                            break

                clip = pymupdf.Rect(x_min_d, top, min(pw, x_max_d), page_stop)
                txt = page.get_text("text", clip=clip).strip()
                text_acc.append(txt)
                # In 2023_CS, ignore blank/gray spacer pages that only have page footer or tiny stray text
                if paper_id == "2023_CS" and p > pi:
                    clean_txt = re.sub(r"(?i)(gate\s+2023|computer\s+science|page\s+\d+\s+of\s+\d+|organizing\s+institute[^\n]*|\bcs\b)", "", txt).strip()
                    n_imgs = len(page.get_images())
                    n_draws = len(page.get_drawings())
                    if len(clean_txt) < 10 and n_imgs == 0 and n_draws < 20:
                        continue
                im = render_clip(page, clip)
                if im is not None and not is_blank_slice(im):
                    trimmed = trim_whitespace(im, pad=10)
                    if trimmed is not None:
                        slices.append(trimmed)

                # In 2015, once we hit options/correct we shouldn't grab anything further on subsequent pages for this question
                if is_2015 and page_stop < bot:
                    break

            # Prepend preamble if this is a Common Data / Linked Answer question
            if qno in preamble_imgs:
                slices.insert(0, preamble_imgs[qno])

            full_img = vstack_images(slices, gap=8)
            if full_img is None:
                continue

            # Add clean uniform outer padding
            canvas = Image.new("RGB", (full_img.width + PADDING * 2, full_img.height + PADDING * 2), (255, 255, 255))
            canvas.paste(full_img, (PADDING, PADDING))

            # Determine section, marks, type, and answer key
            sec, marks = (sec_override, (1 if qno <= (5 if sec_override == "GA" else 25) else 2)) if sec_override else default_marks_and_section(qno, layout)
            key_info = keys.get((sec, qno))

            if is_2015 and ans_2015:
                if qtype_2015 == "NAT":
                    parsed = parse_nat_range(ans_2015)
                    if parsed and parsed["type"] == "NAT":
                        key_info = {"section": sec, "type": "NAT", "ranges": parsed["ranges"], "answer": ans_2015, "marks": marks}
                elif ans_2015 in ("A", "B", "C", "D"):
                    key_info = {"section": sec, "type": "MCQ", "answer": ans_2015, "marks": marks}

            joined_text = re.sub(r"\s+", " ", " ".join(text_acc)).strip()
            qtype = key_info["type"] if key_info else (qtype_2015 or guess_qtype_from_text(joined_text))
            if key_info and key_info.get("marks"):
                marks = key_info["marks"]

            img_name = f"{sec.lower()}{qno:02d}.webp"
            img_path = os.path.join(paper_dir, img_name)
            w, h = save_webp(canvas, img_path)

            qobj = {
                "id": f"{paper_id}_{sec}{qno:02d}",
                "paperId": paper_id,
                "year": year,
                "session": session,
                "qNo": qno,
                "section": sec,
                "type": qtype,
                "marks": marks,
                "image": f"images/{paper_id}/{img_name}",
                "width": w,
                "height": h,
                "hasKey": key_info is not None,
                "answer": key_info["answer"] if key_info else None,
                "snippet": joined_text[:280],
            }
            if key_info and key_info.get("ranges"):
                qobj["ranges"] = key_info["ranges"]
            if key_info and key_info.get("answer") == "MTA":
                qobj["type"] = "MTA"
            out_questions.append(qobj)

    return out_questions

def build_paper_configs():
    configs = []

    def open_keys(pdf_name, parser, *args):
        d = pymupdf.open(os.path.join("CS", pdf_name))
        k = parser(d, *args)
        d.close()
        return k

    # 2012 CS (Code A, Q1-55 CS, Q56-65 GA)
    configs.append({
        "id": "2012_CS",
        "title": "GATE 2012 CS",
        "pdf": "2012_CS.pdf",
        "year": 2012,
        "session": "CS",
        "keys": open_keys("2012_CS.pdf", parse_keys_2012),
        "sections": [{
            "start_page": 2, "end_page": 17,
            "y_min": 68, "y_max": -42, "x_min": 42, "x_max": 560,
            "marker_re": r"^Q\.?\s*(\d{1,2})\b",
            "max_x_marker": 95,
            "layout": "cs_first_55_ga_10",
        }],
    })

    # 2013 CS (Code CS-A only, pages 3-15, avoid duplicates from CS-B/C/D)
    configs.append({
        "id": "2013_CS",
        "title": "GATE 2013 CS",
        "pdf": "2013_CS.pdf",
        "year": 2013,
        "session": "CS",
        "keys": {},
        "sections": [{
            "start_page": 3, "end_page": 15,
            "y_min": 68, "y_max": -42, "x_min": 55, "x_max": 565,
            "marker_re": r"^Q\.?\s*(\d{1,2})\b",
            "max_x_marker": 115,
            "layout": "cs_first_55_ga_10",
        }],
    })

    # 2014 CS - 3 Sessions
    for s_idx, (ga_s, ga_e, cs_s, cs_e, key_p) in enumerate([
        (6, 7, 8, 21, 21),
        (28, 29, 30, 44, 44),
        (51, 52, 53, 66, 66),
    ], start=1):
        configs.append({
            "id": f"2014_CS{s_idx}",
            "title": f"GATE 2014 CS (Set {s_idx})",
            "pdf": "2014_CS.pdf",
            "year": 2014,
            "session": f"Set {s_idx}",
            "keys": open_keys("2014_CS.pdf", parse_keys_2014, key_p),
            "sections": [
                {
                    "section": "GA", "start_page": ga_s, "end_page": ga_e,
                    "y_min": 42, "y_max": -35, "x_min": 55, "x_max": 565,
                    "marker_re": r"^Q\.?\s*(\d{1,2})\b", "max_x_marker": 115,
                },
                {
                    "section": "CS", "start_page": cs_s, "end_page": cs_e,
                    "y_min": 42, "y_max": -35, "x_min": 55, "x_max": 565,
                    "marker_re": r"^Q\.?\s*(\d{1,2})\b", "max_x_marker": 115,
                },
            ],
        })

    # 2015 CS - 3 Sessions (inline images + green checkmarks & Correct Answer stripping!)
    for s_idx, (p_s, p_e) in enumerate([
        (2, 25),
        (27, 51),
        (53, 79),
    ], start=1):
        configs.append({
            "id": f"2015_CS{s_idx}",
            "title": f"GATE 2015 CS (Set {s_idx})",
            "pdf": "2015_CS.pdf",
            "year": 2015,
            "session": f"Set {s_idx}",
            "keys": {},
            "is_2015": True,
            "sections": [{
                "start_page": p_s, "end_page": p_e,
                "y_min": 8, "y_max": -10, "x_min": 6, "x_max": 590,
                "marker_re": r"^Question\s+Number\s*:\s*(\d{1,2})\b",
                "max_x_marker": 80,
                "layout": "ga_first_10_cs_55",
            }],
        })

    # 2016 CS - 2 Sessions
    for s_idx, (ga_s, ga_e, cs_s, cs_e, key_ps) in enumerate([
        (1, 3, 4, 20, [20, 21]),
        (23, 25, 26, 43, [43, 44]),
    ], start=1):
        configs.append({
            "id": f"2016_CS{s_idx}",
            "title": f"GATE 2016 CS (Set {s_idx})",
            "pdf": "2016_CS.pdf",
            "year": 2016,
            "session": f"Set {s_idx}",
            "keys": open_keys("2016_CS.pdf", parse_keys_2016_2017_2018_2020, key_ps),
            "sections": [
                {
                    "section": "GA", "start_page": ga_s, "end_page": ga_e,
                    "y_min": 52, "y_max": -40, "x_min": 42, "x_max": 565,
                    "marker_re": r"^Q\.?\s*(\d{1,2})\b", "max_x_marker": 100,
                },
                {
                    "section": "CS", "start_page": cs_s, "end_page": cs_e,
                    "y_min": 52, "y_max": -40, "x_min": 42, "x_max": 565,
                    "marker_re": r"^Q\.?\s*(\d{1,2})\b", "max_x_marker": 100,
                },
            ],
        })

    # 2017 CS1 (no key) & CS2 (key pp. 26-27)
    configs.append({
        "id": "2017_CS1",
        "title": "GATE 2017 CS (Set 1)",
        "pdf": "2017_CS1.pdf",
        "year": 2017,
        "session": "Set 1",
        "keys": {},
        "is_2017": True,
        "sections": [{
            "start_page": 2, "end_page": 27,
            "y_min": 18, "y_max": -15, "x_min": 6, "x_max": 590,
            "marker_re": r"^Question\s+Number\s*:\s*(\d{1,2})\b",
            "max_x_marker": 80,
            "layout": "cs_first_55_ga_10",
        }],
    })
    configs.append({
        "id": "2017_CS2",
        "title": "GATE 2017 CS (Set 2)",
        "pdf": "2017_CS2.pdf",
        "year": 2017,
        "session": "Set 2",
        "keys": open_keys("2017_CS2.pdf", parse_keys_2016_2017_2018_2020, [25, 26]),
        "is_2017": True,
        "sections": [{
            "start_page": 2, "end_page": 25,
            "y_min": 18, "y_max": -15, "x_min": 6, "x_max": 590,
            "marker_re": r"^Question\s+Number\s*:\s*(\d{1,2})\b",
            "max_x_marker": 80,
            "layout": "cs_first_55_ga_10",
        }],
    })

    # 2018 CS (GA 1-10 pp.1-3, CS 1-55 pp.4-23, key pp.24-26)
    configs.append({
        "id": "2018_CS",
        "title": "GATE 2018 CS",
        "pdf": "2018_CS.pdf",
        "year": 2018,
        "session": "CS",
        "keys": open_keys("2018_CS.pdf", parse_keys_2016_2017_2018_2020, [23, 24, 25]),
        "sections": [
            {
                "section": "GA", "start_page": 1, "end_page": 3,
                "y_min": 55, "y_max": -40, "x_min": 42, "x_max": 560,
                "marker_re": r"^Q\.?\s*(\d{1,2})\b", "max_x_marker": 100,
            },
            {
                "section": "CS", "start_page": 4, "end_page": 23,
                "y_min": 55, "y_max": -40, "x_min": 42, "x_max": 560,
                "marker_re": r"^Q\.?\s*(\d{1,2})\b", "max_x_marker": 100,
            },
        ],
    })

    # 2020 CS (GA 1-10 pp.1-3, CS 1-55 pp.3-16, key pp.17-18)
    # Note: let's handle split carefully by finding where "CS: Computer" or second Q.No. 1 occurs
    configs.append({
        "id": "2020_CS",
        "title": "GATE 2020 CS",
        "pdf": "2020_CS.pdf",
        "year": 2020,
        "session": "CS",
        "keys": open_keys("2020_CS.pdf", parse_keys_2016_2017_2018_2020, [16, 17]),
        "special": "2020",
    })

    # 2022 - 2026 clean bordered single-column boxes (GA Q1-10, CS Q11-65)
    modern = [
        ("2022_CS", "GATE 2022 CS", "2022_CS.pdf", 2022, "CS", 41, 62, -45, 50, 575, 130),
        ("2023_CS", "GATE 2023 CS", "2023_CS.pdf", 2023, "CS", 69, 68, -72, 45, 560, 120),
        ("2024_CS1", "GATE 2024 CS (Set 1)", "2024_CS1.pdf", 2024, "CS1", 36, 68, -55, 45, 560, 120),
        ("2024_CS2", "GATE 2024 CS (Set 2)", "2024_CS2.pdf", 2024, "CS2", 40, 68, -55, 45, 560, 120),
        ("2025_CS1", "GATE 2025 CS (Set 1)", "2025_CS1.pdf", 2025, "CS1", 64, 68, -55, 45, 560, 120),
        ("2025_CS2", "GATE 2025 CS (Set 2)", "2025_CS2.pdf", 2025, "CS2", 48, 68, -55, 45, 560, 120),
        ("2026_CS1", "GATE 2026 CS (Set 1)", "2026_CS1.pdf", 2026, "CS1", 46, 68, -78, 45, 560, 120),
        ("2026_CS2", "GATE 2026 CS (Set 2)", "2026_CS2.pdf", 2026, "CS2", 42, 68, -78, 45, 560, 120),
    ]
    for pid, title, pdf, yr, sess, pages, ymin, ymax, xmin, xmax, maxx in modern:
        configs.append({
            "id": pid,
            "title": title,
            "pdf": pdf,
            "year": yr,
            "session": sess,
            "keys": {},
            "sections": [{
                "start_page": 1, "end_page": pages,
                "y_min": ymin, "y_max": ymax, "x_min": xmin, "x_max": xmax,
                "marker_re": r"^Q\.?\s*(\d{1,2})\b",
                "max_x_marker": maxx,
                "layout": "ga_first_10_cs_55",
            }],
        })

    return configs

def extract_2020_paper(doc, cfg):
    """Specialized clean extractor for GATE 2020 CS (GA 1-10 then CS 1-55 with inline Q.No. X markers)."""
    paper_id = cfg["id"]
    keys = cfg["keys"]
    paper_dir = os.path.join(OUT_IMG_DIR, paper_id)
    if os.path.exists(paper_dir):
        shutil.rmtree(paper_dir)
    os.makedirs(paper_dir, exist_ok=True)

    markers = []  # (pi, y0, y1, sec, qno)
    cur_sec = "GA"
    prev_qno = 0
    for pi in range(0, 16):  # pages 1..16
        page = doc[pi]
        lines = get_page_lines(page)
        for (y0, y1, x0, t) in lines:
            if pi == 0 and y0 < 150:
                continue
            if y0 > page.rect.height - 22:
                continue
            if x0 < 95:
                m = re.match(r"^Q\.No\.\s*(\d{1,2})\b", t, re.I)
                if m:
                    qno = int(m.group(1))
                    if qno == 1 and prev_qno >= 8 and cur_sec == "GA":
                        cur_sec = "CS"
                    markers.append((pi, y0, y1, cur_sec, qno))
                    prev_qno = qno

    out_questions = []
    for idx, (pi, y0, y1, sec, qno) in enumerate(markers):
        if idx + 1 < len(markers):
            npi, ny0, _, _, _ = markers[idx + 1]
        else:
            npi = 15
            ny0 = None
        slices = []
        for p in range(pi, npi + 1):
            page = doc[p]
            top = max(20, y0 - 4) if p == pi else 20
            bot = min(page.rect.height - 20, ny0 - 4) if (p == npi and ny0 is not None) else (page.rect.height - 20)
            # Stop before section headers like "Q6 - Q10 carry" or "Q1 - Q25 carry"
            p_lines = get_page_lines(page)
            for (ly0, ly1, lx0, lt) in p_lines:
                if top + 10 < ly0 < bot:
                    if re.match(r"^(?:Q\d+\s*-\s*Q\d+\s+carry|CS\s*:\s*Computer|GA\s*-\s*General)", lt, re.I):
                        bot = min(bot, ly0 - 4)
                        break
            if bot <= top + 4:
                continue
            clip = pymupdf.Rect(42, top, page.rect.width - 30, bot)
            im = render_clip(page, clip)
            if im is not None and not is_blank_slice(im):
                tr = trim_whitespace(im, pad=10)
                if tr is not None:
                    slices.append(tr)

        full = vstack_images(slices, gap=8)
        if full is None:
            continue
        canvas = Image.new("RGB", (full.width + PADDING * 2, full.height + PADDING * 2), (255, 255, 255))
        canvas.paste(full, (PADDING, PADDING))
        key_info = keys.get((sec, qno))
        marks = key_info["marks"] if key_info else (1 if (sec == "GA" and qno <= 5) or (sec == "CS" and qno <= 25) else 2)
        qtype = key_info["type"] if key_info else "MCQ"
        img_name = f"{sec.lower()}{qno:02d}.webp"
        w, h = save_webp(canvas, os.path.join(paper_dir, img_name))
        qobj = {
            "id": f"{paper_id}_{sec}{qno:02d}",
            "paperId": paper_id,
            "year": 2020,
            "session": "CS",
            "qNo": qno,
            "section": sec,
            "type": qtype,
            "marks": marks,
            "image": f"images/{paper_id}/{img_name}",
            "width": w,
            "height": h,
            "hasKey": key_info is not None,
            "answer": key_info["answer"] if key_info else None,
            "snippet": "",
        }
        if key_info and key_info.get("ranges"):
            qobj["ranges"] = key_info["ranges"]
        if key_info and key_info.get("answer") == "MTA":
            qobj["type"] = "MTA"
        out_questions.append(qobj)
    return out_questions

def main():
    os.makedirs(OUT_IMG_DIR, exist_ok=True)
    os.makedirs(OUT_DATA_DIR, exist_ok=True)

    configs = build_paper_configs()
    all_questions = []
    papers_meta = []

    for cfg in configs:
        doc = pymupdf.open(os.path.join("CS", cfg["pdf"]))
        if cfg.get("special") == "2020":
            qs = extract_2020_paper(doc, cfg)
        else:
            qs = extract_standard_paper(doc, cfg)
        doc.close()

        keyed = sum(1 for q in qs if q["hasKey"])
        ga_cnt = sum(1 for q in qs if q["section"] == "GA")
        cs_cnt = sum(1 for q in qs if q["section"] == "CS")
        print(f"{cfg['id']:10s} -> {len(qs):2d} qs (GA={ga_cnt:2d}, CS={cs_cnt:2d}, keyed={keyed:2d})")
        all_questions.extend(qs)
        papers_meta.append({
            "id": cfg["id"],
            "title": cfg["title"],
            "year": cfg["year"],
            "session": cfg["session"],
            "count": len(qs),
            "gaCount": ga_cnt,
            "csCount": cs_cnt,
            "keyedCount": keyed,
        })

    # Also copy metadata for scanned archive PDFs (don't duplicate if huge, link directly or copy!)
    archive_papers = [
        {"id": "2007_CS", "title": "GATE 2007 CS", "year": 2007, "file": "CS/2007_CS.pdf", "pages": 21, "note": "Scanned paper"},
        {"id": "2008_CS", "title": "GATE 2008 CS", "year": 2008, "file": "CS/2008_CS.pdf", "pages": 18, "note": "Scanned paper"},
        {"id": "2009_CS", "title": "GATE 2009 CS", "year": 2009, "file": "CS/2009_CS.pdf", "pages": 14, "note": "Scanned paper"},
        {"id": "2010_CS", "title": "GATE 2010 CS", "year": 2010, "file": "CS/2010_CS.pdf", "pages": 23, "note": "Scanned paper"},
        {"id": "2011_CS", "title": "GATE 2011 CS", "year": 2011, "file": "CS/2011_CS.pdf", "pages": 17, "note": "Scanned paper"},
        {"id": "2019_CS", "title": "GATE 2019 CS", "year": 2019, "file": "CS/2019_CS.pdf", "pages": 19, "note": "Image-only PDF"},
        {"id": "2021_CS", "title": "GATE 2021 CS", "year": 2021, "file": "CS/2021_CS.pdf", "pages": 91, "note": "Vector-outlined PDF"},
    ]

    bundle = {
        "generated": "2026-12-25",
        "totalQuestions": len(all_questions),
        "totalKeyed": sum(1 for q in all_questions if q["hasKey"]),
        "papers": papers_meta,
        "archivePapers": archive_papers,
        "questions": all_questions,
    }

    with open(os.path.join(OUT_DATA_DIR, "questions.json"), "w", encoding="utf-8") as f:
        json.dump(bundle, f, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(OUT_DATA_DIR, "questions.js"), "w", encoding="utf-8") as f:
        f.write("window.GATE_DATA = ")
        json.dump(bundle, f, ensure_ascii=False, separators=(",", ":"))
        f.write(";\n")

    # Report total size of images/
    total_bytes = 0
    for root, _, files in os.walk(OUT_IMG_DIR):
        for fn in files:
            total_bytes += os.path.getsize(os.path.join(root, fn))
    print(f"\nDONE! Total questions: {len(all_questions)}, Keyed: {bundle['totalKeyed']}, Images size: {total_bytes / (1024*1024):.2f} MB")

if __name__ == "__main__":
    main()
