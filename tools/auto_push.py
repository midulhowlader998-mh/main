#!/usr/bin/env python3
"""Auto-push (autopost) this repository to GitHub, changed files only.

Usage:
    python3 tools/auto_push.py "commit message"   # push changed files now
    python3 tools/auto_push.py --dry-run          # show what would push
    python3 tools/auto_push.py --status           # pending/changed summary
    python3 tools/auto_push.py --watch            # keep watching, auto-push
    python3 tools/auto_push.py --only a.md b.py   # push only these paths

How it works:
- Selects tracked + unignored untracked files (git ls-files).
- Compares SHA-256 of each file with tools/.auto-push-state.json, which
  records the hash last confirmed pushed. Only new/changed files push,
  so a run is small and needs at most a few approval cards.
- Refuses secret-like files and secret patterns in content; skips and
  reports binary/non-UTF-8 files (snapshot push is UTF-8 only) and
  deletions (snapshot push cannot delete) instead of failing everything.
- Chunks pushes (max 30 files / 4 MiB per chunk) under connector limits.
- A chunk's hashes are recorded only after the connector confirms it.
  If approval is not given or a chunk fails, the files stay pending and
  the next run retries them; work never blocks waiting for a push.
- --watch polls for changes and pushes only after the tree has been
  quiet for a while, so half-written wave files are not pushed. Failed
  attempts back off instead of spamming approval cards.
- A system approval card may still appear per chunk; choose
  "always allow" for this repository if offered. Nothing here can or
  should bypass that approval.
"""
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time

OWNER = "midulhowlader998-mh"
REPO = "main"
BRANCH = "main"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GITHUB_CLI = "/opt/hatch/bin/github"
STATE_PATH = os.path.join(ROOT, "tools", ".auto-push-state.json")
LOG_PATH = os.path.join(ROOT, "tools", "auto-push.log")
LOCK_PATH = os.path.join(ROOT, "tools", ".auto-push.lock")
MAX_FILES_PER_CHUNK = 30
MAX_BYTES_PER_CHUNK = 4 * 1024 * 1024
MAX_FILE_BYTES = 450 * 1024
WATCH_POLL_SECONDS = 20
WATCH_QUIET_SECONDS = 120
BACKOFF_START_SECONDS = 300
BACKOFF_MAX_SECONDS = 3600

SECRET_NAME_HINTS = (".env", ".pem", ".key", "id_rsa", "credentials",
                     "secret.", ".p12", ".pfx", "keystore")
SECRET_CONTENT = re.compile(
    rb"(-----BEGIN [A-Z ]*PRIVATE KEY-----|ghp_[A-Za-z0-9]{30,}|"
    rb"github_pat_[A-Za-z0-9_]{30,}|AKIA[0-9A-Z]{16}|"
    rb"sk-[A-Za-z0-9]{32,}|xox[baprs]-[A-Za-z0-9-]{10,})")
STATE_FILES = {"tools/.auto-push-state.json", "tools/auto-push.log",
               "tools/.auto-push.lock"}


def log(msg):
    line = time.strftime("%Y-%m-%d %H:%M:%S") + " " + msg
    print(line, flush=True)
    try:
        with open(LOG_PATH, "a", encoding="utf-8") as fh:
            fh.write(line + "\n")
    except OSError:
        pass


def selected_files():
    out = subprocess.check_output(
        ["git", "-C", ROOT, "ls-files", "--cached", "--others",
         "--exclude-standard", "-z", "--", ".",
         ":(glob,exclude)**/*.muse-github-snapshot-sync.json",
         ":(glob,exclude)**/*.muse-github-snapshot-sync.json.tmp-*"])
    return [p.decode() for p in out.split(b"\0") if p
            and p.decode() not in STATE_FILES]


def load_state():
    try:
        with open(STATE_PATH, encoding="utf-8") as fh:
            state = json.load(fh)
        if isinstance(state, dict) and isinstance(state.get("hashes"), dict):
            return state
    except (OSError, ValueError):
        pass
    return {"hashes": {}, "pending": [], "failures": 0, "next_retry": 0}


def save_state(state):
    tmp = STATE_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(state, fh, ensure_ascii=False, indent=1, sort_keys=True)
    os.replace(tmp, STATE_PATH)


def scan(paths, state):
    """Return (changed, skipped) where changed=[(path,hash,size)]."""
    changed, skipped = [], []
    known = state["hashes"]
    for rel in paths:
        low = rel.lower()
        if any(h in low for h in SECRET_NAME_HINTS) \
                and not low.endswith(".example"):
            skipped.append((rel, "secret-like name"))
            continue
        full = os.path.join(ROOT, rel)
        if not os.path.isfile(full):
            skipped.append((rel, "missing/deleted (push cannot delete)"))
            continue
        size = os.path.getsize(full)
        if size > MAX_FILE_BYTES:
            skipped.append((rel, f"too large ({size} bytes)"))
            continue
        with open(full, "rb") as fh:
            data = fh.read()
        try:
            data.decode("utf-8")
        except UnicodeDecodeError:
            skipped.append((rel, "binary/non-UTF-8"))
            continue
        if SECRET_CONTENT.search(data):
            skipped.append((rel, "secret pattern in content"))
            continue
        digest = hashlib.sha256(data).hexdigest()
        if known.get(rel) != digest:
            changed.append((rel, digest, size))
    return changed, skipped


def chunks(changed):
    chunk, total = [], 0
    for item in changed:
        if chunk and (len(chunk) >= MAX_FILES_PER_CHUNK
                      or total + item[2] > MAX_BYTES_PER_CHUNK):
            yield chunk
            chunk, total = [], 0
        chunk.append(item)
        total += item[2]
    if chunk:
        yield chunk


def push_chunk(chunk, message):
    with tempfile.NamedTemporaryFile(delete=False, suffix=".paths") as fh:
        fh.write(b"\0".join(p.encode() for p, _, _ in chunk) + b"\0")
        manifest = fh.name
    try:
        result = subprocess.run(
            [GITHUB_CLI, "push-files", "--owner", OWNER, "--repo", REPO,
             "--branch", BRANCH, "--message", message,
             "--source-dir", ROOT, "--paths-file", manifest],
            capture_output=True, text=True)
    finally:
        os.unlink(manifest)
    out = (result.stdout + result.stderr).strip()
    sha = re.search(r"\b[0-9a-f]{40}\b", out)
    return result.returncode == 0, (sha.group(0) if sha else None), out[-500:]


def run_once(message, only=None, dry=False):
    state = load_state()
    paths = only if only else selected_files()
    changed, skipped = scan(paths, state)
    for rel, why in skipped:
        log(f"skip {rel}: {why}")
    if not changed:
        log("nothing changed; nothing to push")
        state["pending"] = []
        if not dry:
            save_state(state)
        return 0
    log(f"{len(changed)} changed file(s) to push")
    if dry:
        for rel, _, size in changed:
            log(f"  would push {rel} ({size} bytes)")
        return 0
    pushed = 0
    parts = list(chunks(changed))
    for i, chunk in enumerate(parts, 1):
        label = message if len(parts) == 1 else f"{message} ({i}/{len(parts)})"
        ok, sha, out = push_chunk(chunk, label)
        if not ok:
            remaining = [p for c in parts[i - 1:] for p, _, _ in c]
            state["pending"] = remaining
            state["failures"] = state.get("failures", 0) + 1
            backoff = min(BACKOFF_MAX_SECONDS,
                          BACKOFF_START_SECONDS * 2 ** (state["failures"] - 1))
            state["next_retry"] = time.time() + backoff
            save_state(state)
            log(f"chunk {i}/{len(parts)} not pushed; {len(remaining)} "
                f"file(s) stay pending, retry after backoff. {out}")
            return 1
        for rel, digest, _ in chunk:
            state["hashes"][rel] = digest
        pushed += len(chunk)
        state["pending"] = [p for c in parts[i:] for p, _, _ in c]
        save_state(state)
        log(f"chunk {i}/{len(parts)} pushed ({len(chunk)} files)"
            + (f" commit {sha}" if sha else ""))
    state["failures"] = 0
    state["next_retry"] = 0
    state["pending"] = []
    save_state(state)
    log(f"done: {pushed} file(s) pushed")
    return 0


def seed_from_remote():
    """Seed pushed-hashes from the public remote so only truly unpushed
    or changed files are pending. Read-only clone; no credentials."""
    state = load_state()
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.check_call(
            ["git", "clone", "--depth", "1", "--branch", BRANCH,
             f"https://github.com/{OWNER}/{REPO}.git", tmp],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        seeded = 0
        for base, dirs, files in os.walk(tmp):
            if ".git" in dirs:
                dirs.remove(".git")
            for name in files:
                full = os.path.join(base, name)
                rel = os.path.relpath(full, tmp)
                with open(full, "rb") as fh:
                    state["hashes"][rel] = hashlib.sha256(fh.read()).hexdigest()
                seeded += 1
    save_state(state)
    log(f"seeded {seeded} file hash(es) from remote {OWNER}/{REPO}")
    return 0


def tree_signature():
    latest, count = 0, 0
    for rel in selected_files():
        try:
            latest = max(latest, os.path.getmtime(os.path.join(ROOT, rel)))
            count += 1
        except OSError:
            pass
    return count, latest


def watch(message):
    log("watch mode: auto-push after quiet period; Ctrl-C to stop")
    last_sig, quiet_since = None, None
    while True:
        sig = tree_signature()
        now = time.time()
        if sig != last_sig:
            last_sig, quiet_since = sig, now
        state = load_state()
        if quiet_since and now - quiet_since >= WATCH_QUIET_SECONDS \
                and now >= state.get("next_retry", 0):
            changed, _ = scan(selected_files(), state)
            if changed:
                run_once(message)
                last_sig, quiet_since = tree_signature(), time.time()
        time.sleep(WATCH_POLL_SECONDS)


def acquire_lock():
    try:
        fd = os.open(LOCK_PATH, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        os.write(fd, str(os.getpid()).encode())
        os.close(fd)
        return True
    except FileExistsError:
        try:
            pid = int(open(LOCK_PATH).read().strip())
            os.kill(pid, 0)
            return False  # another run is alive
        except (ValueError, ProcessLookupError, PermissionError, OSError):
            os.unlink(LOCK_PATH)
            return acquire_lock()


def main():
    args = sys.argv[1:]
    dry = "--dry-run" in args
    status = "--status" in args
    watching = "--watch" in args
    only = None
    if "--only" in args:
        i = args.index("--only")
        only = args[i + 1:]
        args = args[:i]
    args = [a for a in args if not a.startswith("--")]
    message = args[0] if args else "auto-push: update project files"

    if "--seed-from-remote" in sys.argv:
        return seed_from_remote()

    if status:
        state = load_state()
        changed, skipped = scan(selected_files(), state)
        print(f"tracked-as-pushed: {len(state['hashes'])}")
        print(f"changed/pending:   {len(changed)}")
        print(f"skipped:           {len(skipped)}")
        for rel, why in skipped[:20]:
            print(f"  skip {rel}: {why}")
        return 0

    if not acquire_lock():
        log("another auto-push run is active; exiting")
        return 0
    try:
        if watching:
            watch(message)
            return 0
        return run_once(message, only=only, dry=dry)
    except KeyboardInterrupt:
        return 130
    finally:
        try:
            os.unlink(LOCK_PATH)
        except OSError:
            pass


if __name__ == "__main__":
    sys.exit(main())
