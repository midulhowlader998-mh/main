import { fail } from "./errors.js";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export function requireId(value, field) {
  if (typeof value !== "string" || value.trim() === "" || value.length > 200)
    fail("INVALID_ID", `${field} is required (non-empty string, max 200 chars)`);
  return value;
}

export function validateClientName(name) {
  if (typeof name !== "string" || name.trim().length < 2 || name.trim().length > 80)
    fail("INVALID_CLIENT_NAME", "client name must be 2-80 characters");
  return name.trim();
}

/**
 * Redirect URI rules (RFC 6749 §3.1.2 + OAuth 2.0 Security BCP):
 * absolute https URI (http only for loopback development), no fragment,
 * no embedded credentials, no wildcards. Matching at authorize/exchange
 * time is exact string equality against the registered value — no prefix,
 * subdomain, trailing-slash or query tolerance, so a code can only ever
 * be delivered to the exact address the owner registered.
 */
export function validateRedirectUri(uri) {
  if (typeof uri !== "string" || uri.length === 0 || uri.length > 2048 || uri !== uri.trim())
    fail("INVALID_REDIRECT_URI", "redirect_uri must be a trimmed string of at most 2048 chars");
  if (uri.includes("*")) fail("INVALID_REDIRECT_URI", "redirect_uri must not contain wildcards");
  if (/[\s\x00-\x1f\x7f]/.test(uri)) fail("INVALID_REDIRECT_URI", "redirect_uri must not contain spaces or control characters");
  let url;
  try { url = new URL(uri); } catch { fail("INVALID_REDIRECT_URI", `redirect_uri is not a valid absolute URI: ${uri}`); }
  if (url.hash) fail("INVALID_REDIRECT_URI", "redirect_uri must not contain a fragment");
  if (url.username || url.password)
    fail("INVALID_REDIRECT_URI", "redirect_uri must not contain embedded credentials");
  if (!url.hostname) fail("INVALID_REDIRECT_URI", "redirect_uri must have a host");
  const loopback = LOOPBACK_HOSTS.has(url.hostname);
  if (url.protocol === "http:" && !loopback)
    fail("INVALID_REDIRECT_URI", "redirect_uri must use https (http is allowed only for loopback)");
  if (url.protocol !== "https:" && url.protocol !== "http:")
    fail("INVALID_REDIRECT_URI", "redirect_uri scheme must be https (or http on loopback)");
  return uri; // stored verbatim; exact-match compares this exact string
}

export function validateRedirectUris(uris) {
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > 10)
    fail("INVALID_REDIRECT_URI", "register 1-10 redirect URIs");
  const validated = uris.map(validateRedirectUri);
  if (new Set(validated).size !== validated.length)
    fail("INVALID_REDIRECT_URI", "redirect URIs must be unique");
  return validated;
}

/** Optional public https URL (homepage/logo shown on the consent screen). */
export function validatePublicUrl(value, field) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.length > 2048)
    fail("INVALID_URL", `${field} must be a string of at most 2048 chars`);
  let url;
  try { url = new URL(value); } catch { fail("INVALID_URL", `${field} is not a valid absolute URI`); }
  if (url.protocol !== "https:" || url.username || url.password || url.hash)
    fail("INVALID_URL", `${field} must be https with no credentials or fragment`);
  return value;
}

/** PKCE is mandatory for every client (public and confidential), S256 only. */
export function validateCodeChallenge(challenge, method) {
  if (method !== undefined && method !== null && method !== "S256")
    fail("INVALID_PKCE", "code_challenge_method must be S256 (plain is not accepted)");
  if (typeof challenge !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(challenge))
    fail("INVALID_PKCE", "code_challenge is required: 43-char base64url S256 digest (PKCE is mandatory)");
  return challenge;
}

export function validateCodeVerifier(verifier) {
  if (typeof verifier !== "string" || !/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier))
    fail("INVALID_PKCE", "code_verifier must be 43-128 unreserved characters (RFC 7636)");
  return verifier;
}

export function validateOpaqueParam(value, field, max = 512) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.length > max)
    fail("INVALID_REQUEST", `${field} must be a string of at most ${max} chars`);
  return value;
}

export const PROMPTS = Object.freeze(["none", "consent", "login"]);
export function validatePrompt(prompt) {
  if (prompt === undefined || prompt === null || prompt === "") return null;
  const parts = String(prompt).split(/\s+/).filter(Boolean);
  for (const p of parts)
    if (!PROMPTS.includes(p)) fail("INVALID_REQUEST", `unknown prompt value: ${p}`);
  if (parts.includes("none") && parts.length > 1)
    fail("INVALID_REQUEST", "prompt=none must not be combined with other prompt values");
  return parts;
}
