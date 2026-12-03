#!/usr/bin/env python3
"""
Check that the taka amount in each image file name matches the sum of its note_* labels.

Export from CVAT:  Menu -> Export job/task dataset -> "CVAT for images 1.1" (Save images: off)

Usage:
    python check_note_totals.py export.zip            # or annotations.xml
    python check_note_totals.py export.zip -o report.csv
    python check_note_totals.py export.zip --all      # also print images that pass
"""
import argparse
import csv
import re
import sys
import zipfile
import xml.etree.ElementTree as ET
from collections import Counter

# Amount in the file name: "..._170tk_..." or "..._170taka_..."
AMOUNT_RE = re.compile(r"(?<![0-9])(\d+)\s*(?:tk|taka)(?![a-z])", re.IGNORECASE)
NOTE_RE = re.compile(r"^note_(\d+)$", re.IGNORECASE)
NUM_RE = re.compile(r"^num_(\d+)$", re.IGNORECASE)
TEXT_NUM_RE = re.compile(r"^text_num_(\d+)$", re.IGNORECASE)
MAX_NUM_PER_NOTE, MAX_TEXT_PER_NOTE = 3, 1
SHAPES = ("box", "polygon", "polyline", "points", "ellipse", "mask", "tag")


def load_root(path):
    if path.lower().endswith(".zip"):
        with zipfile.ZipFile(path) as z:
            name = next(n for n in z.namelist() if n.endswith("annotations.xml"))
            return ET.fromstring(z.read(name))
    return ET.parse(path).getroot()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("path", help="CVAT for images 1.1 export (.zip or annotations.xml)")
    ap.add_argument("-o", "--out", default="note_total_report.csv")
    ap.add_argument("--all", action="store_true", help="print OK images too")
    args = ap.parse_args()

    root = load_root(args.path)
    rows, counts = [], Counter()

    for img in root.iter("image"):
        name = img.get("name", "")
        notes, nums, texts = Counter(), Counter(), Counter()
        for shape in img:
            if shape.tag not in SHAPES or shape.get("outside") == "1":
                continue
            label = shape.get("label", "")
            if m := NOTE_RE.match(label):
                notes[int(m.group(1))] += 1
            elif m := TEXT_NUM_RE.match(label):
                texts[int(m.group(1))] += 1
            elif m := NUM_RE.match(label):
                nums[int(m.group(1))] += 1

        found = AMOUNT_RE.findall(name.rsplit("/", 1)[-1])
        expected = int(found[-1]) if found else None
        total = sum(v * c for v, c in notes.items())
        warnings = []

        if expected is None:
            status = "NO_AMOUNT_IN_NAME"
        elif not notes:
            status = "NO_NOTES"
        elif total == expected:
            status = "OK"
        else:
            status = "MISMATCH"

        # Label rules: per note_X, at most 3 num_X and 1 text_num_X (scaled by note count)
        for counter, prefix, per_note in ((nums, "num_", MAX_NUM_PER_NOTE),
                                          (texts, "text_num_", MAX_TEXT_PER_NOTE)):
            for v, c in sorted(counter.items(), reverse=True):
                n = notes.get(v, 0)
                if not n:
                    warnings.append(f"{prefix}{v} without note_{v}")
                elif c > per_note * n:
                    warnings.append(f"{prefix}{v} x{c} (max {per_note * n})")

        counts[status] += 1
        breakdown = " + ".join(f"{v}x{c}" if c > 1 else str(v)
                               for v, c in sorted(notes.items(), reverse=True))
        rows.append({
            "image_id": img.get("id"), "name": name, "status": status,
            "expected": expected, "annotated_total": total,
            "difference": (total - expected) if expected is not None else "",
            "notes": breakdown, "warnings": "; ".join(warnings),
        })

        if status != "OK" or warnings or args.all:
            diff = f" (diff {total - expected:+d})" if expected is not None and notes else ""
            print(f"[{status}] #{img.get('id')} {name}\n"
                  f"    name says {expected}, notes = {breakdown or '-'} = {total}{diff}"
                  + (f"\n    warning: {'; '.join(warnings)}" if warnings else ""))

    with open(args.out, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()) if rows else ["name"])
        w.writeheader()
        w.writerows(rows)

    print("\nSummary:", dict(counts), f"| {len(rows)} images | report: {args.out}")
    sys.exit(1 if counts["MISMATCH"] or counts["NO_NOTES"] else 0)


if __name__ == "__main__":
    main()
