#!/usr/bin/env python3
"""Auto-push this repository through the connected GitHub connector.

Usage:
    python3 tools/auto_push.py "commit message"
    python3 tools/auto_push.py --dry-run

Selects tracked + unignored untracked files, refuses secrets/binaries,
and calls `github push-files`. A system approval card may still appear;
choose "always allow" for this repository if offered.
"""
import os
import subprocess
import sys
import tempfile

OWNER = "midulhowlader998-mh"
REPO = "main"
BRANCH = "main"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GITHUB_CLI = "/opt/hatch/bin/github"
SECRET_HINTS = (".env", ".pem", ".key", "id_rsa", "credentials", "secret.")


def selected_files():
    out = subprocess.check_output(
        ["git", "-C", ROOT, "ls-files", "--cached", "--others",
         "--exclude-standard", "-z", "--", ".",
         ":(glob,exclude)**/*.muse-github-snapshot-sync.json",
         ":(glob,exclude)**/*.muse-github-snapshot-sync.json.tmp-*"])
    return [p.decode() for p in out.split(b"\0") if p]


def check(paths):
    problems = []
    for rel in paths:
        low = rel.lower()
        if any(h in low for h in SECRET_HINTS) and not low.endswith(".example"):
            problems.append(f"secret-like file refused: {rel}")
            continue
        full = os.path.join(ROOT, rel)
        if not os.path.isfile(full):
            problems.append(f"missing/deleted file (push cannot delete): {rel}")
            continue
        with open(full, "rb") as fh:
            data = fh.read()
        try:
            data.decode("utf-8")
        except UnicodeDecodeError:
            problems.append(f"binary/non-UTF-8 file refused: {rel}")
    return problems


def main():
    args = [a for a in sys.argv[1:]]
    dry = "--dry-run" in args
    args = [a for a in args if a != "--dry-run"]
    message = args[0] if args else "auto-push: update project files"

    paths = selected_files()
    if not paths:
        print("Nothing to push.")
        return 0
    problems = check(paths)
    if problems:
        print("Refusing to push:")
        for p in problems:
            print(" -", p)
        return 1
    print(f"{len(paths)} file(s) selected:")
    for p in paths:
        print(" -", p)
    if dry:
        print("Dry run only; nothing pushed.")
        return 0

    for i in range(0, len(paths), 10):
        chunk = paths[i:i+10]
        with tempfile.NamedTemporaryFile(delete=False, suffix=".paths") as fh:
            fh.write(b"\0".join(p.encode() for p in chunk) + b"\0")
            manifest = fh.name
        try:
            result = subprocess.run(
                [GITHUB_CLI, "push-files", "--owner", OWNER, "--repo", REPO,
                 "--branch", BRANCH, "--message", f"{message} ({i//10+1})",
                 "--source-dir", ROOT, "--paths-file", manifest],
                capture_output=True, text=True)
            print(result.stdout[-500:])
            if result.returncode != 0:
                print(result.stderr, file=sys.stderr)
                return result.returncode
        finally:
            os.unlink(manifest)
    return 0


if __name__ == "__main__":
    sys.exit(main())
