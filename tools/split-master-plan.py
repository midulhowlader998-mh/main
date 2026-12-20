#!/usr/bin/env python3
"""Split docs/MASTER-PLAN-BANGLA.md into docs/master-plan-parts/ for push.

The full master plan is larger than the auto-push per-file limit
(tools/auto_push.py MAX_FILE_BYTES = 450 KiB), so the full file is
gitignored and the parts are the canonical copy in the repo — the same
pattern as the developer-doc volumes and the quality schedule.

The split is an exact byte partition at the existing part boundaries:
concatenating the parts in filename order reproduces the full file
byte for byte (verified by SHA-256 on every run). No headers are added
or removed. If a boundary heading is renamed or duplicated this fails
loudly instead of silently producing stale parts; update MARKERS here
and docs/master-plan-parts/README.md together.

Usage:
    python3 tools/split-master-plan.py           # rewrite the parts
    python3 tools/split-master-plan.py --check   # verify parts == full
"""
import hashlib
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FULL = os.path.join(ROOT, "docs", "MASTER-PLAN-BANGLA.md")
PARTS_DIR = os.path.join(ROOT, "docs", "master-plan-parts")
MAX_FILE_BYTES = 450 * 1024  # keep in sync with tools/auto_push.py

# (filename, heading that starts the part). Part 01 starts at byte 0 and
# therefore carries the title + table of contents. Filenames are kept
# stable: auto-push cannot delete remote files, so renaming a part
# would leave a stale orphan in the repo.
MARKERS = [
    ("part-01.md", None),
    ("part-02.md", "# UKEEA ইকোসিস্টেম মাস্টার প্ল্যান — দ্বিতীয় অংশ"),
    ("part-03.md", "# UKEEA ইকোসিস্টেম মাস্টার প্ল্যান — তৃতীয় অংশ"),
    ("part-04.md", "## অধ্যায় ১৬:"),
    ("part-05.md", "# UKEEA ইকোসিস্টেম মাস্টার প্ল্যান — পঞ্চম অংশ"),
    ("part-06.md", "# UKEEA ইকোসিস্টেম মাস্টার প্ল্যান — ষষ্ঠ খণ্ড"),
    ("part-07.md", "# UKEEA ইকোসিস্টেম মাস্টার প্ল্যান — সপ্তম খণ্ড"),
    ("part-08.md", "# UKEEA ইকোসিস্টেম মাস্টার প্ল্যান — অষ্টম অংশ"),
    ("part-09.md", "# UKEEA ইকোসিস্টেম মাস্টার প্ল্যান — নবম অংশ"),
    ("part-10.md", "## অধ্যায় ৪৬:"),
    # Historical name (chapter 52, the "10/10" chapter); now also carries
    # chapters 51 and 53. Kept to avoid a stale remote orphan.
    ("part-11-10of10.md", "# সংশোধনী অধ্যায় ৫১"),
]


def split(full_bytes):
    text = full_bytes.decode("utf-8")
    starts = []
    for name, marker in MARKERS:
        if marker is None:
            starts.append(0)
            continue
        needle = "\n" + marker
        first = text.find(needle)
        if first < 0 or text.find(needle, first + 1) >= 0:
            raise SystemExit(
                f"boundary heading for {name} must occur exactly once "
                f"at a line start: {marker!r}"
            )
        starts.append(len(text[: first + 1].encode("utf-8")))
    if starts != sorted(starts):
        raise SystemExit("boundary headings are out of order in the full file")
    parts = []
    for i, (name, _) in enumerate(MARKERS):
        end = starts[i + 1] if i + 1 < len(starts) else len(full_bytes)
        chunk = full_bytes[starts[i]:end]
        if len(chunk) > MAX_FILE_BYTES:
            raise SystemExit(
                f"{name} would be {len(chunk)} bytes, over the "
                f"{MAX_FILE_BYTES}-byte push limit; add a boundary"
            )
        parts.append((name, chunk))
    if b"".join(chunk for _, chunk in parts) != full_bytes:
        raise SystemExit("internal error: parts do not reassemble to the full file")
    return parts


def main():
    check = "--check" in sys.argv[1:]
    with open(FULL, "rb") as fh:
        full = fh.read()
    parts = split(full)
    digest = hashlib.sha256(full).hexdigest()
    if check:
        on_disk = []
        for name, _ in MARKERS:
            with open(os.path.join(PARTS_DIR, name), "rb") as fh:
                on_disk.append(fh.read())
        if b"".join(on_disk) != full:
            print("STALE: master-plan-parts do not reassemble to "
                  "docs/MASTER-PLAN-BANGLA.md; run: "
                  "python3 tools/split-master-plan.py")
            return 1
        print(f"master-plan parts ok — {len(parts)} parts, "
              f"{len(full)} bytes, sha256 {digest}")
        return 0
    os.makedirs(PARTS_DIR, exist_ok=True)
    for name, chunk in parts:
        with open(os.path.join(PARTS_DIR, name), "wb") as fh:
            fh.write(chunk)
        print(f"  {name}: {len(chunk)} bytes")
    print(f"master-plan: wrote {len(parts)} parts, {len(full)} bytes total, "
          f"sha256 {digest} (concat == full, verified)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
