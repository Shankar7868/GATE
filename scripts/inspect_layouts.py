import os, re, pymupdf

def check_all():
    pdfs = sorted(f for f in os.listdir("CS") if f.endswith(".pdf"))
    scanned = []
    for fn in pdfs:
        p = os.path.join("CS", fn)
        sz_mb = os.path.getsize(p) / (1024 * 1024)
        doc = pymupdf.open(p)
        avg_chars = sum(len(pg.get_text("text").strip()) for pg in doc) / len(doc)
        if avg_chars < 50:
            scanned.append((fn, len(doc), sz_mb))
        doc.close()
    print("SCANNED/OUTLINED PDFs:")
    tot = 0
    for fn, n, sz in scanned:
        tot += sz
        print(f"  {fn:14s} {n:3d}p  {sz:5.2f} MB")
    print(f"  Total scanned: {tot:.2f} MB")

    # Detailed check on key pages of 2014 and 2016
    for fn, pages in [("2014_CS.pdf", [22, 45, 67]), ("2016_CS.pdf", [21, 22, 44, 45])]:
        doc = pymupdf.open(os.path.join("CS", fn))
        print(f"\n=== KEY CHECK: {fn} ({len(doc)}p) ===")
        for p in pages:
            t = doc[p-1].get_text("text").strip()
            print(f"  P{p} ({len(t)} chars): {re.sub(chr(10)+'+', ' | ', t)[:220]}")
        doc.close()

    # Check 2015_CS, 2017_CS1, 2017_CS2, 2020_CS question bounding boxes
    for fn in ["2015_CS.pdf", "2017_CS1.pdf", "2017_CS2.pdf", "2020_CS.pdf"]:
        doc = pymupdf.open(os.path.join("CS", fn))
        print(f"\n=== IMG-EMBEDDED: {fn} ({len(doc)}p) ===")
        for pno in [1, 2, 3, len(doc)]:
            pg = doc[pno-1]
            blocks = pg.get_text("dict")["blocks"]
            tblocks = [b for b in blocks if b["type"] == 0]
            iblocks = [b for b in blocks if b["type"] == 1]
            print(f"  P{pno}: size=({pg.rect.width:.0f}x{pg.rect.height:.0f}) text_blocks={len(tblocks)} img_blocks={len(iblocks)}")
            for b in tblocks[:4]:
                txt = "".join(s["text"] for l in b["lines"] for s in l["spans"]).strip()
                if txt:
                    print(f"    T y={b['bbox'][1]:5.0f}-{b['bbox'][3]:5.0f} x={b['bbox'][0]:4.0f}: {txt[:70]!r}")
            for b in iblocks[:4]:
                print(f"    I y={b['bbox'][1]:5.0f}-{b['bbox'][3]:5.0f} x={b['bbox'][0]:4.0f}-{b['bbox'][2]:4.0f}")
        doc.close()

    # Check 2013_CS Session 1 page range & 2012_CS page range
    for fn in ["2012_CS.pdf", "2013_CS.pdf", "2018_CS.pdf"]:
        doc = pymupdf.open(os.path.join("CS", fn))
        print(f"\n=== TEXT-MULTI: {fn} ({len(doc)}p) ===")
        for pno in [1, 2, 3, 14, 15, 16, 17]:
            if pno <= len(doc):
                t = doc[pno-1].get_text("text").strip().splitlines()
                head = " | ".join(x.strip() for x in t[:3] if x.strip())[:100]
                print(f"  P{pno:2d} ({len(t):3d}L): {head}")
        doc.close()

if __name__ == "__main__":
    check_all()
