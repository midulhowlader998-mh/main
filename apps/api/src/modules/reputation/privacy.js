import { createHmac, timingSafeEqual } from "node:crypto";
import { CONTEXTS } from "./events.js";
import { fail } from "./errors.js";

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
const b64url = (buf) => Buffer.from(buf).toString("base64url");
export function signCredential(payload, secret) {
  if (!secret || secret.length < 16) fail("INVALID_CREDENTIAL", "signing secret too short");
  const body = b64url(JSON.stringify(payload));
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}
export function verifyCredential(token, secret, { now = Date.now() } = {}) {
  if (typeof token !== "string" || !token.includes(".")) return { ok: false, reason: "malformed" };
  const [body, sig] = token.split(".");
  const expected = createHmac("sha256", secret ?? "").update(body).digest();
  let given; try { given = Buffer.from(sig, "base64url"); } catch { return { ok: false, reason: "malformed" }; }
  if (given.length !== expected.length || !timingSafeEqual(given, expected))
    return { ok: false, reason: "bad_signature" };
  let payload; try { payload = JSON.parse(Buffer.from(body, "base64url").toString()); }
  catch { return { ok: false, reason: "malformed" }; }
  if (payload.exp && now > payload.exp) return { ok: false, reason: "expired" };
  return { ok: true, payload };
}
