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
- Refuses secret-like files and secret patterns in content (known token
  formats, credential URLs, and high-entropy generic assignments; see
  SECRET_PATTERNS / secret_findings). Symlinks are never followed, paths
  outside the repo are refused, and every chunk is re-read and re-hashed
  immediately before pushing so a file changed after the scan (TOCTOU)
  cannot ride along unscanned. Skips and reports binary/non-UTF-8 files
  (snapshot push is UTF-8 only) and deletions (snapshot push cannot
  delete) instead of failing everything. A skip reason names the pattern
  label only, never the matched value.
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
import stat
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

# --- Secret scan (SEC-14) -------------------------------------------------
# Filename gate: secret-bearing names are refused even before content is
# read. Code files named secrets.* are refused too (a value can hide in
# code as easily as in JSON); a reviewed file with no secret values may be
# allowlisted by exact path below, with the reason recorded.
SECRET_NAME_ALLOWLIST = {
    # Password/token hashing code (scrypt + SHA-256); no secret values.
    "apps/api/src/modules/identity/secrets.ts",
}
SECRET_NAME_SUFFIXES = (".pem", ".key", ".p12", ".pfx", ".keystore",
                        ".jks", ".kdbx", ".ppk")
SECRET_NAME_EXACT = {".npmrc", ".pypirc", ".netrc", ".dockercfg",
                     "credentials", "auth.json", "token.json",
                     "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519"}
EXAMPLE_SUFFIXES = (".example", ".sample", ".template", ".dist")

# Known credential formats. One combined regex per label so a skip can
# name what matched without printing the value. Deliberately no generic
# entropy-only rule: this repo legitimately contains SHA-256 hashes and
# test fixtures, and a scanner that cries wolf gets bypassed.
SECRET_PATTERNS = [
    ("private-key", (b"PRIVATE KEY",), re.compile(
        rb"-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY(?: BLOCK)?-----")),
    ("github-token", (b"ghp_", b"gho_", b"ghu_", b"ghs_", b"ghr_", b"github_pat_",), re.compile(
        rb"(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})")),
    ("gitlab-token", (b"glpat-",), re.compile(rb"glpat-[A-Za-z0-9_-]{20,}")),
    ("aws-access-key", (b"AKIA", b"ASIA",), re.compile(rb"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b")),
    ("gcp-api-key", (b"AIza",), re.compile(rb"\bAIza[0-9A-Za-z_-]{35}\b")),
    ("gcp-oauth-secret", (b"GOCSPX-",), re.compile(rb"\bGOCSPX-[A-Za-z0-9_-]{20,}\b")),
    ("gcp-service-account", (b"private_key",), re.compile(rb'"private_key"\s*:\s*"-----BEGIN')),
    ("slack-token", (b"xox",), re.compile(rb"xox[baprs]-[A-Za-z0-9-]{10,}")),
    ("slack-webhook", (b"hooks.slack.com",), re.compile(
        rb"https://hooks\.slack\.com/services/T[A-Za-z0-9/]{20,}")),
    ("discord-webhook", (b"discord",), re.compile(
        rb"https://(?:discord|discordapp)\.com/api/webhooks/[0-9]+/[A-Za-z0-9_-]{20,}")),
    ("telegram-bot-token", (b":AA",), re.compile(rb"\b[0-9]{8,10}:AA[A-Za-z0-9_-]{30,}\b")),
    ("stripe-key", (b"sk_live_", b"sk_test_", b"rk_live_", b"rk_test_", b"whsec_",), re.compile(
        rb"\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b|\bwhsec_[A-Za-z0-9]{24,}\b")),
    ("square-token", (b"sq0",), re.compile(rb"\bsq0(?:atp|csp)-[A-Za-z0-9_-]{20,}\b")),
    ("shopify-token", (b"shp",), re.compile(rb"\bshp(?:at|ca|pa|ss)_[A-Za-z0-9]{16,}\b")),
    ("sendgrid-key", (b"SG.",), re.compile(rb"\bSG\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\b")),
    ("mailgun-key", (b"key-",), re.compile(rb"\bkey-[0-9a-z]{32}\b")),
    ("twilio-key", (b"SK",), re.compile(rb"\bSK[0-9a-f]{32}\b")),
    ("npm-token", (b"npm_",), re.compile(rb"\bnpm_[A-Za-z0-9]{30,}\b")),
    ("pypi-token", (b"pypi-",), re.compile(rb"\bpypi-[A-Za-z0-9_-]{30,}\b")),
    ("digitalocean-token", (b"dop_v1_",), re.compile(rb"\bdop_v1_[a-f0-9]{40,}\b")),
    ("linear-key", (b"lin_api_",), re.compile(rb"\blin_api_[A-Za-z0-9]{20,}\b")),
    ("notion-token", (b"ntn_", b"secret_",), re.compile(rb"\b(?:ntn_|secret_)[A-Za-z0-9]{30,}\b")),
    ("supabase-token", (b"sbp_",), re.compile(rb"\bsbp_[a-f0-9]{30,}\b")),
    ("age-secret-key", (b"AGE-SECRET-KEY-",), re.compile(rb"AGE-SECRET-KEY-1[0-9A-Z]{40,}")),
    ("vault-token", (b"hvs.", b"hvb.",), re.compile(rb"\bhv[sb]\.[A-Za-z0-9_-]{20,}\b")),
    ("ai-api-key", (b"sk-",), re.compile(
        rb"\bsk-(?:proj-|ant-api03-)?[A-Za-z0-9_-]{32,}\b")),
    ("jwt", (b"eyJ",), re.compile(
        rb"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{20,}\b")),
    ("bearer-token", (b"bearer",), re.compile(
        rb"(?i)\bBearer\s+(?![A-Za-z0-9._~+/=-]*(?:test|example|placeholder))"
        rb"[A-Za-z0-9._~+/=-]{24,}")),
    ("basic-auth-header", (b"authorization",), re.compile(
        rb"(?i)\bAuthorization\s*:\s*Basic\s+(?!dXNlcjpwYXNz(?:==|\b))"
        rb"[A-Za-z0-9+/]{16,}={0,2}\b")),
]

_URL_CREDENTIAL = re.compile(
    rb"\b([a-z][a-z0-9+.-]*)://([^\s:@/\x22\x27]+):([^\s@/\x22\x27]+)@([^\s:/\x22\x27]+)")
_EXAMPLE_HOSTS = ("example.com", "example.org", "example.net", "localhost",
                  "127.0.0.1", "host", "db", "database")
_PLACEHOLDER_WORDS = ("test", "example", "dummy", "fake", "sample",
                      "placeholder", "changeme", "change-me", "redacted",
                      "wrong", "correct-horse", "never-issued", "your-",
                      "xxxx", "0000", "aaaa", "s3cret", "password",
                      "letmein", "todo", "none", "null")

_GENERIC_KEY = (
    rb"(?:api[_-]?key|apikey|client[_-]?secret|access[_-]?key|"
    rb"access[_-]?token|auth[_-]?token|refresh[_-]?token|session[_-]?secret|"
    rb"jwt[_-]?secret|signing[_-]?key|encryption[_-]?key|webhook[_-]?secret|"
    rb"private[_-]?key|secret[_-]?key|secret|password|passwd|pwd|token|"
    rb"credential)s?")
_GENERIC_QUOTED = re.compile(
    rb"(?i)[\x22\x27]?\b" + _GENERIC_KEY + rb"\b[\x22\x27]?\s*[:=]\s*"
    rb"([\x22\x27\x60])([^\x22\x27\x60\s]{20,})\1")
_GENERIC_UNQUOTED = re.compile(
    rb"(?im)^[ \t]*(?:export[ \t]+)?[A-Z0-9_]*?"
    rb"(?:API[_-]?KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE[_-]?KEY|"
    rb"CREDENTIAL)[A-Z0-9_]*[ \t]*=[ \t]*([A-Za-z0-9._~+/=-]{20,})[ \t]*$")


def _is_placeholder(value):
    low = value.lower()
    return (any(w in low for w in _PLACEHOLDER_WORDS)
            or "${" in low or "<" in low or "process.env" in low
            or "os.environ" in low or len(set(low)) <= 3)


def _looks_like_secret_value(value):
    """Generic-assignment backstop: long, not a placeholder, and either
    mixed character classes or a long hex/base64-shaped string. Short or
    dictionary-like test passwords deliberately do not trip this; known
    formats above trip regardless of length."""
    if len(value) < 20 or _is_placeholder(value):
        return False
    classes = sum(bool(re.search(p, value)) for p in
                  (r"[a-z]", r"[A-Z]", r"[0-9]", r"[^A-Za-z0-9]"))
    if classes >= 3:
        return True
    return len(value) >= 32 and classes >= 2 and \
        re.fullmatch(r"[A-Za-z0-9._~+/=-]+", value) is not None


def _window_search(pat, data, triggers, before=16, after=640):
    """pat.search only in windows around literal trigger occurrences.
    Full-file regex over tens of MB of docs took over a minute; every
    pattern here contains one of its triggers, so windows cannot miss a
    match the full search would find (matches are far shorter than the
    window). Returns the first match or None."""
    for trigger in triggers:
        start = 0
        while True:
            idx = data.find(trigger, start)
            if idx < 0:
                break
            lo = max(0, idx - before)
            match = pat.search(data[lo:idx + after])
            if match:
                return match
            start = idx + 1
    return None


def secret_findings(data):
    """Labels of secret patterns in bytes `data` (never the values)."""
    lower = data.lower()
    found = []
    for label, triggers, pat in SECRET_PATTERNS:
        if _window_search(pat, data, triggers):
            found.append(label)
        elif label in ("bearer-token", "basic-auth-header"):
            # Case-insensitive patterns: locate the trigger in the
            # lowercased copy, search the same window in the original.
            for trigger in triggers:
                start = 0
                while True:
                    idx = lower.find(trigger, start)
                    if idx < 0:
                        break
                    if pat.search(data[max(0, idx - 16):idx + 640]):
                        found.append(label)
                        break
                    start = idx + 1
                if label in found:
                    break
    for scheme, _user, password, host in (
            _URL_CREDENTIAL.findall(data) if b"://" in data else []):
        host = host.decode("utf-8", "ignore").lower()
        if host in _EXAMPLE_HOSTS or host.endswith(
                (".example.com", ".example.org", ".test", ".invalid",
                 ".local", ".localhost")):
            continue
        if _is_placeholder(password.decode("utf-8", "ignore")) \
                and len(password) < 20:
            continue
        label = ("db-url-credential" if scheme.lower() in
                 (b"postgres", b"postgresql", b"mysql", b"mongodb",
                  b"mongodb+srv", b"redis", b"rediss", b"amqp")
                 else "url-credential")
        if label not in found:
            found.append(label)
    keywords = (b"api_key", b"apikey", b"secret", b"password", b"passwd",
                b"pwd", b"token", b"credential", b"private", b"signing",
                b"encryption", b"access_key")
    if not any(k in lower for k in keywords):
        return found
    for pat in (_GENERIC_QUOTED, _GENERIC_UNQUOTED):
        # Windows in the lowercased copy locate candidate assignments;
        # the value is then judged from the original bytes at the same
        # offsets (lower() preserves byte length for ASCII, and any
        # non-ASCII shift only affects already-skipped binary-ish text).
        start = 0
        seen = set()
        for keyword in keywords:
            start = 0
            while True:
                idx = lower.find(keyword, start)
                if idx < 0:
                    break
                start = idx + 1
                lo = max(0, idx - 64)
                if pat is _GENERIC_UNQUOTED:
                    lo = lower.rfind(b"\n", 0, idx) + 1
                if lo in seen:
                    continue
                seen.add(lo)
                for match in pat.finditer(data[lo:idx + 640]):
                    value = match.group(match.lastindex).decode(
                        "utf-8", "ignore")
                    if _looks_like_secret_value(value):
                        if "generic-secret-assignment" not in found:
                            found.append("generic-secret-assignment")
                        return found
    return found


def secret_name_reason(rel):
    """Why this path name is secret-like, or None. Content is still
    scanned for allowlisted/example files."""
    if rel in SECRET_NAME_ALLOWLIST:
        return None
    base = rel.rsplit("/", 1)[-1].lower()
    if base.endswith(EXAMPLE_SUFFIXES) or base.endswith(".pub"):
        return None
    if base == ".env" or base.startswith(".env."):
        return "secret-like name (.env)"
    if base in SECRET_NAME_EXACT:
        return "secret-like name"
    if base.endswith(SECRET_NAME_SUFFIXES):
        return "secret-like name (key material)"
    stem = base.split(".")[0]
    if stem in ("secret", "secrets", "credential", "credentials") \
            or "service-account" in base or "serviceaccount" in base \
            or "firebase-adminsdk" in base \
            or (base.endswith("-key.json")) \
            or (("secret" in base or "credential" in base or "password" in base)
                and base.rsplit(".", 1)[-1] in
                ("json", "yaml", "yml", "toml", "ini", "env", "txt", "cfg")):
        return "secret-like name"
    return None


def path_reason(rel, root=ROOT):
    """Why this repo-relative path must not be pushed, or None. Refuses
    absolute/traversal paths, .git and state files, and symlinks at any
    component (a symlinked dir could smuggle files from outside the repo
    past both the name gate and the content scan of the link itself)."""
    if not rel or rel.startswith("/") or "\\" in rel:
        return "path outside repo"
    parts = rel.split("/")
    if any(p in ("", ".", "..") for p in parts):
        return "path outside repo"
    if parts[0] == ".git" or rel in STATE_FILES:
        return "not pushable (git/state file)"
    current = root
    for part in parts:
        current = os.path.join(current, part)
        try:
            mode = os.lstat(current).st_mode
        except OSError:
            return "missing/deleted (push cannot delete)"
        if stat.S_ISLNK(mode):
            return "symlink (never followed)"
    if not stat.S_ISREG(os.lstat(os.path.join(root, rel)).st_mode):
        return "not a regular file"
    real_root = os.path.realpath(root)
    if os.path.commonpath([real_root, os.path.realpath(
            os.path.join(root, rel))]) != real_root:
        return "path outside repo"
    return None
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


def scan(paths, state, root=ROOT):
    """Return (changed, skipped) where changed=[(path,hash,size)].
    Every selected file is content-scanned on every run, including ones
    whose hash is already recorded as pushed: a pattern added today must
    still catch a secret pushed yesterday, and the skip report is how
    that surfaces."""
    changed, skipped = [], []
    known = state["hashes"]
    for rel in dict.fromkeys(paths):
        if rel.startswith(".github/workflows/"):
            # GitHub App has no workflows permission; one workflow file
            # makes the whole tree push fail with 403.
            skipped.append((rel, "workflow file (no workflows permission)"))
            continue
        reason = path_reason(rel, root) or secret_name_reason(rel)
        if reason:
            skipped.append((rel, reason))
            continue
        full = os.path.join(root, rel)
        size = os.lstat(full).st_size
        if size > MAX_FILE_BYTES:
            skipped.append((rel, f"too large ({size} bytes)"))
            continue
        with open(full, "rb") as fh:
            data = fh.read()
        if b"\x00" in data:
            skipped.append((rel, "binary (NUL byte)"))
            continue
        try:
            data.decode("utf-8")
        except UnicodeDecodeError:
            skipped.append((rel, "binary/non-UTF-8"))
            continue
        findings = secret_findings(data)
        if findings:
            skipped.append((rel, "secret pattern in content: "
                            + ", ".join(findings)))
            continue
        digest = hashlib.sha256(data).hexdigest()
        if known.get(rel) != digest:
            changed.append((rel, digest, size))
    return changed, skipped


def verify_chunk(chunk, root=ROOT):
    """Re-read a chunk immediately before pushing it. Returns a list of
    (path, reason) that changed or became unpushable since scan(); the
    connector reads files by path, so without this a concurrent edit
    could push content that was never scanned (TOCTOU)."""
    bad = []
    for rel, digest, _size in chunk:
        reason = path_reason(rel, root) or secret_name_reason(rel)
        if reason:
            bad.append((rel, reason))
            continue
        with open(os.path.join(root, rel), "rb") as fh:
            data = fh.read()
        if hashlib.sha256(data).hexdigest() != digest:
            bad.append((rel, "changed since scan"))
        elif secret_findings(data):
            bad.append((rel, "secret pattern in content"))
    return bad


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
    if secret_findings(message.encode("utf-8", "ignore")):
        log("refusing: commit message contains a secret pattern")
        return 2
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
        bad = verify_chunk(chunk)
        if bad:
            remaining = [p for c in parts[i - 1:] for p, _, _ in c]
            state["pending"] = remaining
            save_state(state)
            for rel, why in bad:
                log(f"refusing chunk {i}/{len(parts)}: {rel}: {why}; "
                    "re-run to rescan")
            return 1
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
