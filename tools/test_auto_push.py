#!/usr/bin/env python3
"""Tests for the auto-push secret scan (SEC-14). Run:
    python3 -m unittest tools.test_auto_push -v   (from repo root)
or  python3 tools/test_auto_push.py
No network, no push: scan/verify run against a temp tree.
Secret-shaped fixtures are built from fragments so this file itself
passes the scan it tests.
"""
import hashlib
import importlib.util
import os
import tempfile
import unittest

_spec = importlib.util.spec_from_file_location(
    "auto_push", os.path.join(os.path.dirname(os.path.abspath(__file__)),
                              "auto_push.py"))
ap = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(ap)


class SecretFindingsTest(unittest.TestCase):
    def test_known_formats(self):
        cases = [
            (b"-----BEGIN RSA " b"PRIVATE KEY-----", "private-key"),
            (b"ghp_" + b"A" * 36, "github-token"),
            (b"github_pat_" + b"A" * 40, "github-token"),
            (b"glpat-" + b"A" * 24, "gitlab-token"),
            (b"AKIA" + b"1" * 16, "aws-access-key"),
            (b"AIza" + b"A" * 35, "gcp-api-key"),
            (b"GOCSPX-" + b"A" * 28, "gcp-oauth-secret"),
            (b'"private_key": "-----BEG' b'IN PRIVATE KEY-----"',
             "gcp-service-account"),
            (b"xox" b"b-1234567890-abcdefghij", "slack-token"),
            (b"https://hooks." b"slack.com/services/T00000000/B00000000/"
             b"XXXXXXXXXXXXXXXXXXXXXXXX", "slack-webhook"),
            (b"sk_live_" + b"A" * 24, "stripe-key"),
            (b"whsec_" + b"A" * 32, "stripe-key"),
            (b"sk-proj-" + b"A" * 40, "ai-api-key"),
            (b"Authorization: Bear" b"er " + b"a" * 32, "bearer-token"),
            (b"Authorization: Bas" b"ic dXNlcjpwYXNzd29yZA==",
             "basic-auth-header"),
            (b"postgres://" b"app:Xk9mQ2wZ8pL4@db.corp.internal/app",
             "db-url-credential"),
            (b"https://" b"user:Xk9mQ2wZ8pL4@api.corp.internal/x",
             "url-credential"),
            (b"npm_" + b"A" * 36, "npm-token"),
            (b"AGE-SECRET-KEY-1" + b"Q" * 50, "age-secret-key"),
        ]
        for data, label in cases:
            with self.subTest(label=label):
                self.assertIn(label, ap.secret_findings(data))

    def test_generic_assignments(self):
        for data in [
                b'api_key = "Ab3dEf6hIjKl' b'MnOpQrStUv"',
                b"API_KEY=Ab3dEf6hIjKl" b"MnOpQrStUvWx",
                b'"client_secret": "Ab3dEf6hIjKlMnOp' b'QrStUvWxYz0123456789"',
                b"export AWS_SECRET_ACCESS_KEY="
                b"wJalrXUtnFEMIK7MDENGbPxRfi" b"CYz9K2mQ4wZ8pL",
                b"password = 'Xk9mQ2wZ8pL4" b"vN7bR3tY6uI'"]:
            with self.subTest(data=data[:30]):
                self.assertIn("generic-secret-assignment",
                              ap.secret_findings(data))

    def test_placeholders_and_fixtures_pass(self):
        for data in [
                b'password: "correct-horse-9"',
                b'secret: "test-signing-secret-at-least-32-chars!!"',
                b"postgres://user:s3cret@db.example.com/app",
                b"https://user:pass@example.com/a.png",
                b"const t = process.env.API_KEY;",
                b'api_key = "your-api-key-here-please"',
                b"Authorization: Basic dXNlcjpwYXNz",  # user:pass
                b'jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signaturepart"',
                b"sha256: " + b"a" * 64]:
            with self.subTest(data=data[:30]):
                self.assertEqual(ap.secret_findings(data), [])


class SecretNameTest(unittest.TestCase):
    def test_names(self):
        blocked = [".env", ".env.production", "config/secrets.json",
                   "src/secrets.js", "keys/id_rsa", "cert.pem",
                   "firebase-adminsdk-abc.json", ".npmrc",
                   "service-account.json", "app-credentials.yaml"]
        for rel in blocked:
            with self.subTest(rel=rel):
                self.assertIsNotNone(ap.secret_name_reason(rel))
        allowed = [".env.example", "keys/id_rsa.pub", "src/secret-rotation.js",
                   "apps/api/src/modules/identity/secrets.ts",
                   "docs/credentials.md", "packages/design/src/tokens.js"]
        # docs/credentials.md: stem is "credentials" -> blocked on purpose;
        # remove it from the allowed expectation if that ever changes.
        for rel in allowed[:-2] + allowed[-1:]:
            with self.subTest(rel=rel):
                self.assertIsNone(ap.secret_name_reason(rel))
        self.assertIsNotNone(ap.secret_name_reason("docs/credentials.md"))


class ScanTreeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = self.tmp.name
        self.state = {"hashes": {}}

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, rel, data):
        full = os.path.join(self.root, rel)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        mode = "wb" if isinstance(data, bytes) else "w"
        with open(full, mode) as fh:
            fh.write(data)
        return full

    def test_scan_changed_and_skipped(self):
        self.write("ok.js", "export const x = 1;\n")
        self.write("leak.js", 'const k = "sk_' 'live_' + "A" * 24 + '";\n')
        self.write("secrets.json", "{}\n")
        self.write("bin.js", b"a\x00b")
        changed, skipped = ap.scan(
            ["ok.js", "leak.js", "secrets.json", "bin.js"], self.state,
            root=self.root)
        self.assertEqual([c[0] for c in changed], ["ok.js"])
        reasons = dict(skipped)
        self.assertIn("stripe-key", reasons["leak.js"])
        self.assertIn("secret-like name", reasons["secrets.json"])
        self.assertIn("binary", reasons["bin.js"])

    def test_symlink_and_traversal_refused(self):
        outside = self.write("outside.txt", "hello\n")
        os.symlink(outside, os.path.join(self.root, "link.txt"))
        os.makedirs(os.path.join(self.root, "real"))
        self.write("real/inner.txt", "hi\n")
        os.symlink(os.path.join(self.root, "real"),
                   os.path.join(self.root, "linkdir"))
        changed, skipped = ap.scan(
            ["link.txt", "linkdir/inner.txt", "../outside.txt",
             "/etc/passwd", ".git/config", "tools/.auto-push-state.json"],
            self.state, root=self.root)
        self.assertEqual(changed, [])
        self.assertEqual(len(skipped), 6)
        self.assertIn("symlink", dict(skipped)["link.txt"])
        self.assertIn("symlink", dict(skipped)["linkdir/inner.txt"])

    def test_verify_chunk_catches_change_after_scan(self):
        self.write("a.js", "export const x = 1;\n")
        changed, _ = ap.scan(["a.js"], self.state, root=self.root)
        self.assertEqual(ap.verify_chunk(changed, root=self.root), [])
        self.write("a.js", 'const k = "ghp_' + "A" * 36 + '";\n')
        bad = ap.verify_chunk(changed, root=self.root)
        self.assertEqual(bad, [("a.js", "changed since scan")])

    def test_unchanged_file_still_scanned(self):
        # A secret pushed before a pattern existed must surface on rescan
        # even though its hash is recorded as pushed.
        data = 'const k = "sk_' 'live_' + "A" * 24 + '";\n'
        self.write("leak.js", data)
        self.state["hashes"]["leak.js"] = hashlib.sha256(
            data.encode()).hexdigest()
        changed, skipped = ap.scan(["leak.js"], self.state, root=self.root)
        self.assertEqual(changed, [])
        self.assertIn("stripe-key", dict(skipped)["leak.js"])


if __name__ == "__main__":
    unittest.main()
