import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { fail } from "./errors.js";
import { secretWeakness } from "../../shared/secret-policy.js";

// HMAC-SHA256 signed download links: v1.<base64url payload>.<base64url sig>.
// Payload binds fileId + tenantId + purpose + iat/exp + jti (+ optional
// maxDownloads). Verification is constant-time, expiry is enforced on every
// redemption (not just issue), links are revocable by jti or per-file, and
// the service re-checks tenant/scan/kill-switch state at redemption — a link
// issued while clean stops working the moment the file is quarantined/deleted.
export const LINK_PURPOSES = Object.freeze(["download", "preview"]);
export const MIN_TTL_SECONDS = 60;
export const MAX_TTL_SECONDS = 7 * 24 * 3600;
// SEC-32: a signed link is never unlimited by default. Download links
// get a small default budget, previews a larger one; callers may ask
// for an explicit positive cap up to MAX_DOWNLOADS. Explicit null
// (the old "unlimited") is rejected, and pre-fix tokens carrying
// maxDownloads:null are capped at the default on redemption.
export const DEFAULT_MAX_DOWNLOADS = Object.freeze({ download: 5, preview: 20 });
export const MAX_DOWNLOADS = 1000;
const CLOCK_SKEW_SECONDS = 60;

const b64u = (buf) => Buffer.from(buf).toString("base64url");
export class SignedLinks {
  constructor({ secret, now = () => Date.now(), idGen = () => randomUUID() } = {}) {
    const weakness = secretWeakness(secret);
    if (weakness)
      fail("SIGNING_SECRET_WEAK", `signed-link secret is weak (${weakness}); use at least 32 random characters, host-injected, never stored`);
    this.secret = secret; this.now = now; this.idGen = idGen;
    this.revoked = new Map();     // jti -> exp (unix s)
    this.redemptions = new Map(); // jti -> count
    this.byFile = new Map();      // fileId -> Set<jti>
  }
  #sign(payloadB64) {
    return createHmac("sha256", this.secret).update(`v1.${payloadB64}`).digest();
  }
  issue({ fileId, tenantId, purpose = "download", ttlSeconds = 3600, maxDownloads = undefined } = {}) {
    if (!fileId || !tenantId) fail("LINK_BINDING_REQUIRED", "signed link requires fileId and tenantId");
    if (!LINK_PURPOSES.includes(purpose)) fail("LINK_PURPOSE_INVALID", `purpose must be one of ${LINK_PURPOSES.join(", ")}`);
    if (!Number.isInteger(ttlSeconds) || ttlSeconds < MIN_TTL_SECONDS || ttlSeconds > MAX_TTL_SECONDS)
      fail("LINK_TTL_INVALID", `ttlSeconds must be an integer ${MIN_TTL_SECONDS}-${MAX_TTL_SECONDS}`);
    if (maxDownloads === undefined) maxDownloads = DEFAULT_MAX_DOWNLOADS[purpose];
    if (!Number.isInteger(maxDownloads) || maxDownloads < 1 || maxDownloads > MAX_DOWNLOADS)
      fail("LINK_MAX_DOWNLOADS_INVALID", `maxDownloads must be a positive integer up to ${MAX_DOWNLOADS} (unlimited links are not issued)`);
    const iat = Math.floor(this.now() / 1000);
    const payload = { fileId, tenantId, purpose, iat, exp: iat + ttlSeconds, jti: this.idGen(), maxDownloads };
    const body = b64u(JSON.stringify(payload));
    const token = `v1.${body}.${b64u(this.#sign(body))}`;
    if (!this.byFile.has(fileId)) this.byFile.set(fileId, new Set());
    this.byFile.get(fileId).add(payload.jti);
    return { token, jti: payload.jti, purpose, issuedAt: new Date(iat * 1000).toISOString(),
             expiresAt: new Date(payload.exp * 1000).toISOString(), maxDownloads };
  }
  /** Verify signature + expiry + revocation. Does NOT consume a download. */
  verify(token) {
    const invalid = (msg) => fail("LINK_INVALID", msg, { statusCode: 403 });
    if (typeof token !== "string") invalid("signed link token must be a string");
    const parts = token.split(".");
    if (parts.length !== 3 || parts[0] !== "v1") invalid("malformed signed link");
    const expected = this.#sign(parts[1]);
    let given;
    try { given = Buffer.from(parts[2], "base64url"); } catch { invalid("malformed signature"); }
    if (given.length !== expected.length || !timingSafeEqual(given, expected))
      invalid("signature mismatch");
    let payload;
    try { payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")); }
    catch { invalid("malformed payload"); }
    if (!payload.fileId || !payload.tenantId || !payload.jti ||
        !Number.isInteger(payload.exp) || !Number.isInteger(payload.iat))
      invalid("payload missing required bindings");
    const nowS = Math.floor(this.now() / 1000);
    if (payload.iat > nowS + CLOCK_SKEW_SECONDS) invalid("signed link not yet valid");
    if (payload.exp <= nowS)
      fail("LINK_EXPIRED", "signed link has expired", { statusCode: 410, details: { expiresAt: new Date(payload.exp * 1000).toISOString() } });
    if (this.revoked.has(payload.jti))
      fail("LINK_REVOKED", "signed link has been revoked", { statusCode: 403 });
    return payload;
  }
  /** Consume one redemption after the service's state checks pass. */
  consume(payload) {
    // Legacy tokens (maxDownloads:null) are capped at the purpose
    // default, never treated as unlimited (SEC-32).
    const cap = Number.isInteger(payload.maxDownloads) && payload.maxDownloads >= 1
      ? Math.min(payload.maxDownloads, MAX_DOWNLOADS)
      : (DEFAULT_MAX_DOWNLOADS[payload.purpose] ?? DEFAULT_MAX_DOWNLOADS.download);
    const count = (this.redemptions.get(payload.jti) ?? 0) + 1;
    if (count > cap)
      fail("LINK_DOWNLOAD_LIMIT", "signed link download limit reached", { statusCode: 403 });
    this.redemptions.set(payload.jti, count);
    return { downloadsUsed: count, downloadsRemaining: cap - count };
  }
  revoke(jti) { if (jti) this.revoked.set(jti, Math.floor(this.now() / 1000)); return { jti, revoked: true }; }
  revokeAllForFile(fileId) {
    const set = this.byFile.get(fileId) ?? new Set();
    for (const jti of set) this.revoke(jti);
    return { fileId, revokedCount: set.size };
  }
  /** Drop revocation/redemption records whose links are long expired. */
  sweep() {
    const cutoff = Math.floor(this.now() / 1000) - MAX_TTL_SECONDS;
    let dropped = 0;
    for (const [jti, at] of this.revoked) if (at < cutoff) { this.revoked.delete(jti); dropped++; }
    return { dropped };
  }
}
