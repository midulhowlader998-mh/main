import { createHmac, timingSafeEqual } from "node:crypto";
import { CONTEXTS } from "./events.js";
import { fail } from "./errors.js";
import { secretWeakness } from "../../shared/secret-policy.js";

export const VISIBILITIES = Object.freeze(["public", "members", "private"]);
export const defaultPrivacy = () => ({ visibility: "members", showBadges: true,
  visibleContexts: [...CONTEXTS], sharePortableCredential: false });

export function validatePrivacy(patch, current) {
  const next = { ...current, ...patch };
  if (!VISIBILITIES.includes(next.visibility)) fail("INVALID_PRIVACY", "bad visibility");
  for (const k of ["showBadges", "sharePortableCredential"])
    if (typeof next[k] !== "boolean") fail("INVALID_PRIVACY", `${k} must be boolean`);
  if (!Array.isArray(next.visibleContexts) ||
      next.visibleContexts.some((c) => !CONTEXTS.includes(c)))
    fail("INVALID_PRIVACY", "visibleContexts must be known contexts");
  next.visibleContexts = [...new Set(next.visibleContexts)];
  return next;
}

/** Who may see a subject's aggregate profile. Raw events/actor ids are never public. */
export function canView(privacy, { viewerId, viewerRole } = {}, subjectId) {
  if (viewerId === subjectId || viewerRole === "ops") return true;
  if (privacy.visibility === "public") return true;
  if (privacy.visibility === "members") return Boolean(viewerId);
  return false;
}

// Portable credential: a signed, expiring summary the subject can present to
// another surface/partner. HMAC-SHA256 over base64url(JSON); verify offline
// with the shared secret. It carries aggregates only — no events, no actors.
//
// SEC-08 limits (Wave 21): the signing secret must pass the shared
// secret-policy gate (>=32 chars, no placeholders/repeated patterns,
// test-marked fixtures refused in production); iss/aud/sub/iat/exp are
// all mandatory claims, iss/aud must match the expected issuer/audience
// (the platform constants by default), and the lifetime exp-iat is
// capped at 90 days. A credential minted before these limits (no
// iss/aud, decade-long ttl, 16-char secret) no longer verifies — that
// is deliberate: it was exactly the forgeable shape the audit proved.
export const CREDENTIAL_ISSUER = "main-reputation";
export const CREDENTIAL_AUDIENCE = "main-portable-credential";
export const MAX_CREDENTIAL_TTL_MS = 90 * 86_400_000;
const b64url = (buf) => Buffer.from(buf).toString("base64url");
const claimString = (v) => typeof v === "string" && v.length > 0 && v.length <= 200;

/** Reason a payload's claims are unacceptable, or null. Shared sign/verify. */
function credentialClaimProblem(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return "malformed";
  if (!claimString(payload.iss)) return "missing_iss";
  if (!claimString(payload.aud)) return "missing_aud";
  if (!claimString(payload.sub)) return "missing_sub";
  if (typeof payload.iat !== "number" || !Number.isFinite(payload.iat)) return "missing_iat";
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) return "missing_exp";
  if (payload.exp <= payload.iat) return "malformed";
  if (payload.exp - payload.iat > MAX_CREDENTIAL_TTL_MS) return "ttl_exceeded";
  return null;
}

export function signCredential(payload, secret) {
  if (secretWeakness(secret)) fail("INVALID_CREDENTIAL", "signing secret is not configured strongly enough");
  const problem = credentialClaimProblem(payload);
  if (problem) fail("INVALID_CREDENTIAL", `credential payload claims invalid: ${problem}`);
  const body = b64url(JSON.stringify(payload));
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}
export function verifyCredential(token, secret,
    { now = Date.now(), expectedSubject = null,
      expectedIssuer = CREDENTIAL_ISSUER,
      expectedAudience = CREDENTIAL_AUDIENCE } = {}) {
  // Fail closed: a missing/weak secret must never verify anything (an empty
  // HMAC key is public knowledge, so anyone could forge a credential).
  if (secretWeakness(secret)) return { ok: false, reason: "secret_not_configured" };
  if (typeof token !== "string") return { ok: false, reason: "malformed" };
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1])
    return { ok: false, reason: "malformed" };
  const [body, sig] = parts;
  const expected = createHmac("sha256", secret).update(body).digest();
  let given; try { given = Buffer.from(sig, "base64url"); } catch { return { ok: false, reason: "malformed" }; }
  if (given.length !== expected.length || !timingSafeEqual(given, expected))
    return { ok: false, reason: "bad_signature" };
  let payload; try { payload = JSON.parse(Buffer.from(body, "base64url").toString()); }
  catch { return { ok: false, reason: "malformed" }; }
  const problem = credentialClaimProblem(payload);
  if (problem) return { ok: false, reason: problem };
  if (payload.iat > now) return { ok: false, reason: "malformed" };
  if (now > payload.exp) return { ok: false, reason: "expired" };
  if (expectedSubject !== null && payload.sub !== expectedSubject)
    return { ok: false, reason: "subject_mismatch" };
  if (expectedIssuer !== null && payload.iss !== expectedIssuer)
    return { ok: false, reason: "issuer_mismatch" };
  if (expectedAudience !== null && payload.aud !== expectedAudience)
    return { ok: false, reason: "audience_mismatch" };
  return { ok: true, payload };
}
