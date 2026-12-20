import { test } from "node:test";
import assert from "node:assert/strict";
import { SignedLinks, DEFAULT_MAX_DOWNLOADS } from "../signed-links.js";

const SECRET = "test-only-signing-secret-0123456789abcdef";

// SEC-32: signed links are never unlimited by default.
test("SEC-32: default maxDownloads applied; explicit null rejected", () => {
  const links = new SignedLinks({ secret: SECRET });
  const link = links.issue({ fileId: "f1", tenantId: "t1" });
  assert.equal(link.maxDownloads, DEFAULT_MAX_DOWNLOADS.download);
  assert.throws(
    () => links.issue({ fileId: "f1", tenantId: "t1", maxDownloads: null }),
    (e) => e.code === "LINK_MAX_DOWNLOADS_INVALID");
  assert.throws(
    () => links.issue({ fileId: "f1", tenantId: "t1", maxDownloads: 100000 }),
    (e) => e.code === "LINK_MAX_DOWNLOADS_INVALID");
  const preview = links.issue({ fileId: "f1", tenantId: "t1", purpose: "preview" });
  assert.equal(preview.maxDownloads, DEFAULT_MAX_DOWNLOADS.preview);
});

test("SEC-32: download budget enforced; legacy null capped at default", () => {
  const links = new SignedLinks({ secret: SECRET });
  const link = links.issue({ fileId: "f1", tenantId: "t1", maxDownloads: 2 });
  const payload = links.verify(link.token);
  assert.equal(links.consume(payload).downloadsRemaining, 1);
  assert.equal(links.consume(payload).downloadsRemaining, 0);
  assert.throws(() => links.consume(payload),
    (e) => e.code === "LINK_DOWNLOAD_LIMIT");
  // Pre-fix token shape (maxDownloads:null) is capped, not unlimited.
  const legacy = { jti: "legacy-1", purpose: "download", maxDownloads: null };
  for (let i = 0; i < DEFAULT_MAX_DOWNLOADS.download; i++) links.consume(legacy);
  assert.throws(() => links.consume(legacy),
    (e) => e.code === "LINK_DOWNLOAD_LIMIT");
});
