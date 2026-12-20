import { invalidScope } from "./errors.js";

/**
 * Scope catalog. This is the complete list a third-party site can ever ask
 * for; there is deliberately no scope that exposes a password, password hash,
 * payment instrument, or private content. "Login with platform" shares only
 * identity claims the user consented to, filtered again at userinfo time.
 */
export const SCOPES = Object.freeze({
  openid: Object.freeze({
    label: "Sign you in",
    description: "Confirm who you are with a stable, per-platform user id (sub).",
    claims: Object.freeze(["sub"]),
    required: true,
  }),
  profile: Object.freeze({
    label: "Basic profile",
    description: "Your display name, avatar and language preference.",
    claims: Object.freeze(["name", "picture", "locale"]),
    required: false,
  }),
  email: Object.freeze({
    label: "Email address",
    description: "Your email address and whether it is verified.",
    claims: Object.freeze(["email", "email_verified"]),
    required: false,
  }),
  offline_access: Object.freeze({
    label: "Stay signed in",
    description: "Keep you signed in on this site with a refresh token until you revoke access.",
    claims: Object.freeze([]),
    required: false,
  }),
});

export const SCOPE_NAMES = Object.freeze(Object.keys(SCOPES));

/** Accept an array or the OAuth space-delimited string; return deduped array. */
export function parseScopes(input, { required = true } = {}) {
  let list;
  if (input === undefined || input === null || input === "") list = [];
  else if (typeof input === "string") list = input.split(/\s+/).filter(Boolean);
  else if (Array.isArray(input)) list = input.map((s) => String(s).trim()).filter(Boolean);
  else invalidScope("scope must be a space-delimited string or an array");
  const deduped = [...new Set(list)];
  for (const s of deduped) {
    if (!SCOPE_NAMES.includes(s)) invalidScope(`unknown scope: ${s}`);
  }
  if (required && deduped.length === 0) invalidScope("at least one scope is required");
  return deduped;
}

/** Every requested scope must be inside the allowed set. */
export function assertScopesWithin(requested, allowed, what = "client") {
  for (const s of requested) {
    if (!allowed.includes(s)) invalidScope(`scope ${s} is not allowed for this ${what}`);
  }
}

/** Consent-screen descriptor: exactly what the user is being asked to share. */
export function describeScopes(scopes) {
  return scopes.map((s) => ({
    scope: s,
    label: SCOPES[s].label,
    description: SCOPES[s].description,
    claims: [...SCOPES[s].claims],
    required: SCOPES[s].required,
  }));
}

/** Claims a scope set may release. Allowlist only — never pass provider data through. */
export function claimsForScopes(scopes) {
  const claims = new Set(["sub"]);
  for (const s of scopes) for (const c of SCOPES[s].claims) claims.add(c);
  return claims;
}
