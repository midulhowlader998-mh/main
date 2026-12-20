#!/usr/bin/env python3
"""CI secret-scan gate (SEC-33).

Reuses the exact scanner auto_push.py applies before pushing
(SEC-14: filename gate + content patterns), but as a hard CI gate
over every tracked/untracked-unignored file instead of a push-time
skip. Exit 1 with `path: label` lines (never the matched value) on
any finding; exit 0 when clean.

Usage: python3 tools/secret_scan.py [paths...]
With no paths, scans `git ls-files -co --exclude-standard`.
"""
import importlib.util
import os
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_spec = importlib.util.spec_from_file_location(
    "auto_push", os.path.join(ROOT, "tools", "auto_push.py"))
ap = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(ap)


def selected(paths):
    if paths:
        return paths
    out = subprocess.run(
        ["git", "ls-files", "-co", "--exclude-standard"],
        cwd=ROOT, capture_output=True, text=True, check=True)
    return [line for line in out.stdout.splitlines() if line]


def main(argv):
    findings = []
    scanned = 0
    for rel in selected(argv):
        reason = ap.path_reason(rel, root=ROOT)
        if reason:
            findings.append((rel, reason))
            continue
        full = os.path.join(ROOT, rel)
        if not os.path.isfile(full) or os.path.islink(full):
            continue
        with open(full, "rb") as fh:
            data = fh.read()
        scanned += 1
        for label in ap.secret_findings(data):
            findings.append((rel, label))
    for rel, label in findings:
        print(f"SECRET-SCAN {rel}: {label}")
    print(f"secret-scan: {scanned} files scanned, {len(findings)} findings")
    return 1 if findings else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
