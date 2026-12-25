#!/usr/bin/env python3
"""
Merge official final GATE CS answer keys (2013, 2022, 2023, 2024_CS1/2,
2025_CS1/2, 2026_CS1/2) downloaded from the links inside
GATE_CS_Answer_Keys_2007_2026.pdf into data/questions.json and data/questions.js.
Also recovers 2015_CS1 Q38 (5) & Q58 (-1) NAT answers wrapped to the next page.
"""

import json
import os
import re
import pymupdf

def norm_dashes(s):
    return re.sub(r"[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]", "-", s).replace("\xa0", " ").strip()

def parse_nat_ranges(s):
    s = norm_dashes(s)
    parts = re.split(r"\s+OR\s+", s, flags=re.I)
    ranges = []
    for p in parts:
        m = re.search(r"(-?\d+(?:\.\d+)?)\s*(?:to|:)\s*(-?\d+(?:\.\d+)?)", p, re.I)
        if m:
            a, b = float(m.group(1)), float(m.group(2))
            ranges.append([min(a, b), max(a, b)])
        else:
            m2 = re.search(r"(-?\d+(?:\.\d+)?)", p)
            if m2:
                v = float(m2.group(1))
                ranges.append([v, v])
    return ranges if ranges else None

def normalize_msq(s):
    letters = sorted(set(re.findall(r"[A-D]", s.upper())))
    return "".join(letters)

def parse_2013_key(pdf_path):
    """2013 ORS Code A key (matches our extracted 2013_CS booklet CS-A)."""
    doc = pymupdf.open(pdf_path)
    text = "\n".join(pg.get_text("text") for pg in doc)
    doc.close()
    text = norm_dashes(text)
    flat = re.sub(r"\s+", " ", text)
    # Rows look like: CS 1 A C D C   OR   CS 36 B C D Marks to All   OR   CS 42 Marks to All ...
    tokens = []
    for pg in pymupdf.open(pdf_path):
        for b in pg.get_text("dict")["blocks"]:
            if b["type"] != 0:
                continue
            for l in b["lines"]:
                t = norm_dashes("".join(sp["text"] for sp in l["spans"]))
                if t:
                    tokens.append((pg.number, round(l["bbox"][1], 1), round(l["bbox"][0], 1), t))
    # Group by (page, y rounded to 4pt)
    rows = {}
    for p, y, x, t in tokens:
        key_y = (p, round(y / 4.0) * 4)
        rows.setdefault(key_y, []).append((x, t))
    keys = {}
    for ky in sorted(rows):
        items = sorted(rows[ky], key=lambda r: r[0])
        joined = [t for _, t in items]
        if len(joined) >= 3 and joined[0] == "CS" and joined[1].isdigit():
            qno = int(joined[1])
            ans_a = joined[2].strip()
            sec = "CS" if qno <= 55 else "GA"
            marks = (1 if qno <= 25 else 2) if sec == "CS" else (1 if qno <= 60 else 2)
            if re.search(r"marks?\s*to\s*all|\bmta\b", ans_a, re.I):
                keys[(sec, qno)] = {"type": "MTA", "answer": "MTA", "marks": marks}
            elif re.match(r"^[A-D]$", ans_a, re.I):
                keys[(sec, qno)] = {"type": "MCQ", "answer": ans_a.upper(), "marks": marks}
            elif re.match(r"^[A-D]\s*[;,/]\s*[A-D]", ans_a, re.I):
                keys[(sec, qno)] = {"type": "MSQ", "answer": normalize_msq(ans_a), "marks": marks}
    return keys

def parse_modern_iit_key(pdf_path):
    """Parse official IIT GATE 2022–2026 final answer key tables (all 65 questions)."""
    doc = pymupdf.open(pdf_path)
    full = "\n".join(pg.get_text("text") for pg in doc)
    doc.close()
    full = norm_dashes(full)
    # Remove headers / page markers
    full = re.sub(r"Page\s+\d+\s+of\s+\d+", " ", full, flags=re.I)
    flat = re.sub(r"\s+", " ", full)

    # Match rows: QNo  Session(1-8)  Type(MCQ|MSQ|NAT)  Section(GA|CS|CS-1|CS-2)  Key/Range  Marks(1|2)
    pat = re.compile(
        r"\b(\d{1,2})\s+[1-8]\s+(MCQ|MSQ|NAT)\s+(GA|CS(?:-[12])?)\s+"
        r"(MTA|Marks\s*to\s*All|"
        r"[A-D](?:\s*[;,]\s*[A-D])*|"
        r"-?\d+(?:\.\d+)?\s+to\s+-?\d+(?:\.\d+)?(?:\s+OR\s+-?\d+(?:\.\d+)?\s+to\s+-?\d+(?:\.\d+)?)?|"
        r"-?\d+(?:\.\d+)?)\s+([12])\b",
        re.I
    )
    keys = {}
    for m in pat.finditer(flat):
        qno = int(m.group(1))
        if not (1 <= qno <= 65):
            continue
        qtype = m.group(2).upper()
        sec_raw = m.group(3).upper()
        sec = "GA" if sec_raw.startswith("GA") else "CS"
        val = m.group(4).strip()
        marks = int(m.group(5))

        if re.search(r"^(?:mta|marks?\s*to\s*all)$", val, re.I):
            keys[(sec, qno)] = {"type": "MTA", "answer": "MTA", "marks": marks}
        elif qtype == "MCQ":
            keys[(sec, qno)] = {"type": "MCQ", "answer": val.upper().strip(), "marks": marks}
        elif qtype == "MSQ":
            norm = normalize_msq(val)
            keys[(sec, qno)] = {"type": "MSQ", "answer": norm, "marks": marks}
        elif qtype == "NAT":
            ranges = parse_nat_ranges(val)
            if ranges:
                keys[(sec, qno)] = {"type": "NAT", "answer": val, "ranges": ranges, "marks": marks}
    return keys

def main():
    data = json.load(open("data/questions.json", encoding="utf-8"))
    sources = [
        ("2013_CS", "keys_raw/2013_key.pdf", parse_2013_key),
        ("2022_CS", "keys_raw/2022_key.pdf", parse_modern_iit_key),
        ("2023_CS", "keys_raw/2023_key.pdf", parse_modern_iit_key),
        ("2024_CS1", "keys_raw/2024_CS1_key.pdf", parse_modern_iit_key),
        ("2024_CS2", "keys_raw/2024_CS2_key.pdf", parse_modern_iit_key),
        ("2025_CS1", "keys_raw/2025_CS1_key.pdf", parse_modern_iit_key),
        ("2025_CS2", "keys_raw/2025_CS2_key.pdf", parse_modern_iit_key),
        ("2026_CS1", "keys_raw/2026_CS1_key.pdf", parse_modern_iit_key),
        ("2026_CS2", "keys_raw/2026_CS2_key.pdf", parse_modern_iit_key),
    ]

    parsed_map = {}
    for pid, path, parser in sources:
        k = parser(path)
        parsed_map[pid] = k
        print(f"Parsed {pid:10s}: {len(k):2d}/65 keys")

    # Apply to questions
    extra_2015 = {
        "2015_CS1_CS12": {"type": "MCQ", "answer": "C", "marks": 1},
        "2015_CS1_CS25": {"type": "MCQ", "answer": "C", "marks": 1},
        "2015_CS1_CS38": {"type": "NAT", "answer": "5", "ranges": [[5.0, 5.0]], "marks": 2},
        "2015_CS1_CS58": {"type": "NAT", "answer": "-1", "ranges": [[-1.0, -1.0]], "marks": 2},
        "2015_CS2_CS39": {"type": "MCQ", "answer": "A", "marks": 2},
        "2015_CS2_CS50": {"type": "MCQ", "answer": "B", "marks": 2},
        "2015_CS2_CS61": {"type": "MCQ", "answer": "D", "marks": 2},
        "2015_CS3_CS13": {"type": "MCQ", "answer": "C", "marks": 1},
        "2015_CS3_CS16": {"type": "MCQ", "answer": "B", "marks": 1},
        "2023_CS_CS27": {"type": "MSQ", "answer": "ACD OR CD", "marks": 1},
    }

    updated = 0
    for q in data["questions"]:
        pid = q["paperId"]
        if pid in parsed_map:
            entry = parsed_map[pid].get((q["section"], q["qNo"]))
            if entry:
                q["type"] = entry["type"]
                q["answer"] = entry["answer"]
                q["marks"] = entry["marks"]
                q["hasKey"] = True
                if entry.get("ranges"):
                    q["ranges"] = entry["ranges"]
                elif "ranges" in q:
                    del q["ranges"]
                updated += 1
        if q["id"] in extra_2015:
            e = extra_2015[q["id"]]
            q["type"] = e["type"]
            q["answer"] = e["answer"]
            if e.get("ranges"):
                q["ranges"] = e["ranges"]
            elif "ranges" in q:
                del q["ranges"]
            q["marks"] = e["marks"]
            q["hasKey"] = True
            updated += 1

    # Recompute per-paper keyedCount & totals
    by_p = {}
    for q in data["questions"]:
        by_p.setdefault(q["paperId"], []).append(q)
    for p in data["papers"]:
        qs = by_p.get(p["id"], [])
        p["keyedCount"] = sum(1 for q in qs if q["hasKey"])
        print(f"  {p['id']:10s} -> keyed {p['keyedCount']:2d}/{p['count']:2d}")

    data["totalKeyed"] = sum(1 for q in data["questions"] if q["hasKey"])
    print(f"\nUPDATED {updated} questions -> TOTAL KEYED: {data['totalKeyed']} / {data['totalQuestions']}")

    with open("data/questions.json", "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    with open("data/questions.js", "w", encoding="utf-8") as f:
        f.write("window.GATE_DATA = ")
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
        f.write(";\n")

if __name__ == "__main__":
    main()
