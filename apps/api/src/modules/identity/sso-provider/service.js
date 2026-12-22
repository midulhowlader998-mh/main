// ধাপ ৬৫৬–৬৬০ অন্য সাইটে লগইন (SSO identity provider) সেবা-স্তর।
// OAuth2/OIDC-ধাঁচের authorization-code প্রবাহ, একটিমাত্র নিয়ম-জায়গা:
// পর্দা ও পথ সবাই এই চুক্তি মানে। বিদ্যমান identity ও developer/api-key
// মডিউল শুধু পড়া হয়েছে, ছোঁয়া হয়নি।
//
// নিরাপত্তা-ভিত্তি:
// - পাসওয়ার্ড কখনো অন্য সাইটে যায় না; সম্মতি ছাড়া লগইন হয় না;
//   সব-তথ্যের টোকেন নেই — স্কোপ নির্দিষ্ট তালিকা থেকে হুবহু মিল,
//   ওয়াইল্ডকার্ড কখনো নয়, টোকেন নির্দিষ্ট ক্লায়েন্ট/ভাড়াটে/ব্যবহারকারীতে
//   বাঁধা, মূল অ্যাকাউন্টের সব ক্ষমতা টোকেনে নেই (বিলিং/চাবি/অ্যাডমিন
//   স্কোপ তালিকাতেই নেই)।
// - redirect URI শুধু https, নিবন্ধিত তালিকার সঙ্গে হুবহু (exact)
//   মিল; fragment/userinfo/wildcard/localhost/IP-ঠিকানা নয়।
// - authorization code, access/refresh token ও client secret কাঁচা
//   আকারে শুধু একবার উত্তরে; সংরক্ষণে শুধু SHA-256 হ্যাশ। কোড
//   একবারই ব্যবহারযোগ্য ও স্বল্পমেয়াদি; কোড পুনঃব্যবহারে তা থেকে
//   জন্ম নেওয়া সব টোকেন বাতিল। PKCE S256 সবার জন্য বাধ্যতামূলক
//   (plain নয়); public ক্লায়েন্টের secret নেই, confidential-এর
//   secret হ্যাশে ও একবারই দেখানো হয়।
// - স্বাক্ষরিত id_token শুধু signing port যুক্ত থাকলে; অসংযুক্ত
//   থাকলে সৎভাবে idToken: null ও signingBound: false — ভুয়া
//   স্বাক্ষরিত টোকেন কখনো বানানো হয় না, টোকেন অস্বচ্ছ (opaque) ও
//   হ্যাশে যাচাই হয়। profile port অসংযুক্ত থাকলে userinfo-তে শুধু
//   sub, বানানো নাম/ইমেইল নয়; port যা-ই ফেরত দিক, স্কোপ অনুযায়ী
//   অনুমতি-তালিকার বাইরের ক্ষেত্র (জন্মতারিখ, ঠিকানা…) কখনো যায় না।
// - অপ্রাপ্তবয়স্ক বা বয়স-অজানা অ্যাকাউন্টে শুধু openid+profile;
//   email/phone/offline_access নয়। বয়স-অবস্থা হোস্ট অধিবেশন থেকে,
//   দেহ থেকে কখনো নয়।
// - সম্মতি ও টোকেন যেকোনো সময় ফিরিয়ে নেওয়া যায়; সম্মতি বাতিলে
//   ওই ক্লায়েন্টের সব টোকেন/কোড সঙ্গে সঙ্গে অচল। নতুন লেখা বন্ধ
//   (kill-switch) থাকলেও বাতিল চলবে।
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { fail } from "./errors.js";

export const SSO_SCOPES = Object.freeze(
  ["openid", "profile", "email", "phone", "offline_access"]);
export const SSO_MINOR_SCOPES = Object.freeze(["openid", "profile"]);
export const SSO_ROLES = Object.freeze(
  ["member", "developer", "security_operator", "super_admin"]);
export const SSO_CLIENT_TYPES = Object.freeze(["confidential", "public"]);
export const SSO_CODE_TTL_SEC = 120;
export const SSO_REQUEST_TTL_SEC = 600;
export const SSO_ACCESS_TTL_SEC = 3600;
export const SSO_REFRESH_TTL_SEC = 30 * 86400;
// সম্মতি পর্দায় হুবহু এই লেখাই দেখা যাবে — কোন তথ্য যাবে তা
// সহজ বাংলা ও ইংরেজিতে, অস্পষ্ট "তথ্য" নয়।
export const SSO_SCOPE_DESCRIPTIONS = Object.freeze({
  openid: { bn: "আপনি কে, তা নিশ্চিত করা (একটি স্থায়ী পরিচয়-নম্বর যাবে)",
    en: "Confirm who you are (a stable identity number is shared)" },
  profile: { bn: "আপনার নাম, ছবি ও ভাষার পছন্দ",
    en: "Your name, photo, and language preference" },
  email: { bn: "আপনার ইমেইল ঠিকানা ও তা যাচাই করা কিনা",
    en: "Your email address and whether it is verified" },
  phone: { bn: "আপনার ফোন নম্বর ও তা যাচাই করা কিনা",
    en: "Your phone number and whether it is verified" },
  offline_access: { bn: "আপনি না থাকলেও সাইটটি লগইন ধরে রাখতে পারবে (রিফ্রেশ টোকেন)",
    en: "The site can stay signed in while you are away (refresh token)" },
});
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id", "userId",
  "user_id", "role", "ageBand", "age_band", "isMinor", "is_minor", "staffGrant",
  "secretHash", "secret_hash", "codeHash", "tokenHash", "scopesGranted",
  "consentGranted", "consent", "verified", "isAdmin", "superAdmin", "ip",
  "sourceIp", "sub"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const STATE_RE = /^[A-Za-z0-9._~!$&'()*+,;=:@%/-]{8,256}$/;
const CHALLENGE_RE = /^[A-Za-z0-9_-]{43,128}$/;
const VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;
const hashOf = (s) => createHash("sha256").update(s).digest("hex");
const b64urlSha256 = (s) =>
  createHash("sha256").update(s).digest("base64url");
const safeEqual = (a, b) => {
  const ba = Buffer.from(String(a)); const bb = Buffer.from(String(b));
  return ba.length === bb.length && timingSafeEqual(ba, bb);
};
const cleanText = (v, max) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t && t.length <= max && !/[<>\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(t)
    ? t : null;
};

// redirect URI যাচাই: শুধু https, fragment/userinfo/wildcard নয়,
// localhost/.local/.internal/IP-ঠিকানা নয়। ফেরত হুবহু মূল লেখাটাই —
// পরে মিল হবে হুবহু লেখায়, স্বাভাবিকীকরণে নয়।
export function validateRedirectUri(value) {
  if (typeof value !== "string" || value.length > 2048
    || /[\s\\<>"\u0000-\u001f]/.test(value) || value.includes("*")
    || value.includes("#")) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password
    || url.hash) return null;
  const host = url.hostname.toLowerCase();
  if (!host.includes(".") || host === "localhost"
    || host.endsWith(".localhost") || host.endsWith(".local")
    || host.endsWith(".internal") || isIP(host)
    || host.startsWith(".") || host.endsWith(".")
    || host.includes("..")) return null;
  return value;
}
const cleanRedirectUris = (v) => {
  if (!Array.isArray(v) || !v.length || v.length > 10) fail("INVALID_REDIRECT_URI");
  const uris = v.map(validateRedirectUri);
  if (uris.some((u) => !u) || new Set(uris).size !== uris.length)
    fail("INVALID_REDIRECT_URI");
  return uris;
};
const cleanScopes = (v) => {
  const list = typeof v === "string" ? v.split(/\s+/).filter(Boolean) : v;
  if (!Array.isArray(list) || !list.length || list.length > SSO_SCOPES.length
    || new Set(list).size !== list.length
    || list.some((s) => !SSO_SCOPES.includes(s))) fail("INVALID_SCOPE");
  return [...list];
};

// লগের জন্য গভীর ছাঁটাই: গোপন-নামের ক্ষেত্র ও কাঁচা গোপনের আকার মুছে যায়।
const SECRET_FIELD =
  /(secret|authorization|token|password|code_?verifier|private|api[-_]?key)/i;
export function redactForLog(value, knownSecrets = []) {
  const secrets = knownSecrets.filter((s) => typeof s === "string" && s.length >= 8);
  const walk = (v, depth) => {
    if (depth > 6) return "[ছাঁটা]";
    if (typeof v === "string") {
      let out = v;
      for (const s of secrets) out = out.split(s).join("[গোপন]");
      return out.replace(/sso_(secret|code|at|rt)_[A-Za-z0-9_-]+/g, "[গোপন]");
    }
    if (Array.isArray(v)) return v.slice(0, 100).map((x) => walk(x, depth + 1));
    if (v && typeof v === "object") {
      const out = {};
      for (const [k, val] of Object.entries(v))
        out[k] = SECRET_FIELD.test(k) && k !== "tokenType" ? "[গোপন]"
          : walk(val, depth + 1);
      return out;
    }
    return v;
  };
  return walk(value, 0);
}

export class SsoProviderService {
  // পোর্ট: tokenSigner({claims}) → স্বাক্ষরিত id_token লেখা (তিন অংশ);
  // অসংযুক্ত থাকলে id_token দেওয়াই হয় না। profileResolver({tenantId,
  // userId}) → প্রোফাইল ক্ষেত্র; অসংযুক্ত থাকলে userinfo-তে শুধু sub।
  // audit sink port নেই — অভ্যন্তরীণ append-only অডিট, auditChain:false
  // সৎভাবে ঘোষিত।
  constructor({ now = () => Date.now(), writesEnabled = true,
    issuer = "https://identity.example.invalid",
    tokenSigner = null, profileResolver = null,
    maxClientsPerDeveloper = 20,
    maxFailedExchangePerWindow = 30, failedExchangeWindowSec = 60,
    maxAuditRows = 5000 } = {}) {
    if (typeof issuer !== "string" || !validateRedirectUri(issuer + "/"))
      fail("VALIDATION");
    this.now = now; this.writesEnabled = writesEnabled;
    this.issuer = issuer.replace(/\/$/, "");
    this.tokenSigner = tokenSigner; this.profileResolver = profileResolver;
    this.maxClientsPerDeveloper = maxClientsPerDeveloper;
    this.maxFailedExchangePerWindow = maxFailedExchangePerWindow;
    this.failedExchangeWindowSec = failedExchangeWindowSec;
    this.maxAuditRows = maxAuditRows;
    this.clients = new Map();   // clientId -> record (secret হ্যাশসহ)
    this.requests = new Map();  // requestId -> pending authorization
    this.consents = new Map();  // consentId -> record
    this.codes = new Map();     // codeHash -> record (কাঁচা কোড নয়)
    this.tokens = new Map();    // tokenHash -> record (কাঁচা টোকেন নয়)
    this.failedExchange = new Map(); // `${clientId}\0${ipHash}` -> ts[]
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  get signingBound() { return typeof this.tokenSigner === "function"; }
  get profileBound() { return typeof this.profileResolver === "function"; }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "") || !SSO_ROLES.includes(actor.role))
      fail("FORBIDDEN", 403);
    return { tenantId: actor.tenantId, actorId: actor.actorId, role: actor.role,
      staff: (actor.role === "security_operator" || actor.role === "super_admin")
        && actor.staffGrant === true,
      // বয়স-অবস্থা শুধু হোস্ট অধিবেশন থেকে; অজানা হলে অপ্রাপ্তবয়স্কের
      // মতোই সীমিত (fail-closed), প্রাপ্তবয়স্ক বলে ধরে নেওয়া হয় না।
      ageBand: actor.ageBand === "adult" ? "adult" : "minor_or_unknown" };
  }
  #body(body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) fail("VALIDATION");
    for (const f of FORBIDDEN_BODY) if (f in body) fail("FORBIDDEN_FIELD");
    return body;
  }
  #writable() { if (!this.writesEnabled) fail("MODULE_DISABLED", 503); }
  #audit(tenantId, actorId, action, targetId, outcome) {
    this.audit.push({ seq: ++this.seq,
      at: new Date(this.now()).toISOString(),
      tenantId, actorId, action, targetId, outcome });
    if (this.audit.length > this.maxAuditRows) {
      this.audit.splice(0, this.audit.length - this.maxAuditRows);
      this.auditDropped += 1;
    }
  }
  #publicClient(c) {
    return { clientId: c.id, name: c.name, description: c.description,
      clientType: c.clientType, redirectUris: [...c.redirectUris],
      scopes: [...c.scopes], state: c.state,
      hasSecret: c.secretHash !== null,
      createdAt: c.createdAt, disabledAt: c.disabledAt };
  }
  #ownClient(a, clientId, { staffMayView = true } = {}) {
    const c = this.clients.get(clientId);
    if (!c || c.tenantId !== a.tenantId
      || (c.ownerId !== a.actorId && !(staffMayView && a.staff)))
      fail("NOT_FOUND", 404);
    return c;
  }
  #revokeClientArtifacts(c, { tokens = true } = {}) {
    const at = new Date(this.now()).toISOString();
    for (const r of this.requests.values())
      if (r.clientId === c.id && r.status === "pending") r.status = "cancelled";
    for (const code of this.codes.values())
      if (code.clientId === c.id && !code.consumedAt) code.consumedAt = at;
    if (tokens) for (const t of this.tokens.values())
      if (t.clientId === c.id && !t.revokedAt) t.revokedAt = at;
  }

  // ---- ক্লায়েন্ট নিবন্ধন / তালিকা / হালনাগাদ / বন্ধ / secret ঘূর্ণন ----
  registerClient(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    if (a.role !== "developer") fail("FORBIDDEN", 403);
    if (a.ageBand !== "adult") fail("MINOR_SCOPE_DENIED", 403);
    const name = cleanText(body.name, 80);
    if (!name) fail("VALIDATION");
    const description = body.description == null ? null
      : cleanText(body.description, 280);
    if (body.description != null && !description) fail("VALIDATION");
    const clientType = body.clientType === undefined
      ? "confidential" : body.clientType;
    if (!SSO_CLIENT_TYPES.includes(clientType)) fail("VALIDATION");
    const redirectUris = cleanRedirectUris(body.redirectUris);
    const scopes = cleanScopes(body.scopes);
    if (!scopes.includes("openid")) fail("INVALID_SCOPE");
    const idem = body.idempotencyKey == null ? null
      : cleanText(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");
    if (idem) {
      const prior = [...this.clients.values()].find((c) =>
        c.tenantId === a.tenantId && c.ownerId === a.actorId
        && c.idempotencyKey === idem && c.state === "active");
      // দ্বৈত জমা: একই ক্লায়েন্ট, কিন্তু secret দ্বিতীয়বার দেখানো হয় না।
      if (prior) return { ...this.#publicClient(prior), clientSecret: null,
        secretShownOnce: true, duplicate: true };
    }
    const active = [...this.clients.values()].filter((c) =>
      c.tenantId === a.tenantId && c.ownerId === a.actorId
      && c.state === "active").length;
    if (active >= this.maxClientsPerDeveloper) fail("CLIENT_LIMIT", 409);
    const rawSecret = clientType === "confidential"
      ? "sso_secret_" + randomBytes(32).toString("base64url") : null;
    const record = { id: "sso_client_" + randomBytes(12).toString("base64url"),
      tenantId: a.tenantId, ownerId: a.actorId, name, description, clientType,
      redirectUris, scopes: Object.freeze(scopes),
      secretHash: rawSecret ? hashOf(rawSecret) : null,
      state: "active", idempotencyKey: idem,
      createdAt: new Date(this.now()).toISOString(), disabledAt: null };
    this.clients.set(record.id, record);
    this.#audit(a.tenantId, a.actorId, "client.register", record.id, "ok");
    return { ...this.#publicClient(record), clientSecret: rawSecret,
      secretShownOnce: clientType === "confidential", duplicate: false };
  }
  listClients(actor) {
    const a = this.#actor(actor);
    if (a.role !== "developer" && !a.staff) fail("FORBIDDEN", 403);
    const rows = [...this.clients.values()].filter((c) =>
      c.tenantId === a.tenantId && (a.staff || c.ownerId === a.actorId));
    return { clients: rows.map((c) => this.#publicClient(c)),
      total: rows.length, signingBound: this.signingBound };
  }
  getClient(actor, clientId) {
    return this.#publicClient(this.#ownClient(this.#actor(actor), clientId));
  }
  updateClient(actor, clientId, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const c = this.#ownClient(a, clientId, { staffMayView: false });
    if (a.role !== "developer") fail("NOT_FOUND", 404);
    if (c.state !== "active") fail("INVALID_STATE", 409);
    const name = body.name === undefined ? c.name : cleanText(body.name, 80);
    if (!name) fail("VALIDATION");
    const description = body.description === undefined ? c.description
      : body.description === null ? null : cleanText(body.description, 280);
    if (body.description != null && body.description !== undefined
      && !description) fail("VALIDATION");
    const redirectUris = body.redirectUris === undefined
      ? c.redirectUris : cleanRedirectUris(body.redirectUris);
    const scopes = body.scopes === undefined ? [...c.scopes]
      : cleanScopes(body.scopes);
    if (!scopes.includes("openid")) fail("INVALID_SCOPE");
    const securityChanged =
      JSON.stringify(redirectUris) !== JSON.stringify(c.redirectUris)
      || JSON.stringify([...scopes].sort())
        !== JSON.stringify([...c.scopes].sort());
    c.name = name; c.description = description;
    c.redirectUris = redirectUris; c.scopes = Object.freeze(scopes);
    if (securityChanged) {
      // ঠিকানা/স্কোপ বদলালে চলমান অনুরোধ ও কোড অচল; যে টোকেনের স্কোপ
      // আর নিবন্ধিত নেই, সেটিও বাতিল — পুরোনো অনুমতি টিকে থাকে না।
      this.#revokeClientArtifacts(c, { tokens: false });
      const at = new Date(this.now()).toISOString();
      for (const t of this.tokens.values())
        if (t.clientId === c.id && !t.revokedAt
          && t.scopes.some((s) => !scopes.includes(s))) t.revokedAt = at;
    }
    this.#audit(a.tenantId, a.actorId, "client.update", c.id, "ok");
    return this.#publicClient(c);
  }
  disableClient(actor, clientId) {
    // বন্ধ করা kill-switch: নতুন লেখা বন্ধ থাকলেও চলবে।
    const a = this.#actor(actor);
    const c = this.#ownClient(a, clientId);
    if (c.state !== "disabled") {
      c.state = "disabled";
      c.disabledAt = new Date(this.now()).toISOString();
      this.#revokeClientArtifacts(c);
      this.#audit(a.tenantId, a.actorId, "client.disable", c.id, "ok");
    }
    return { clientId: c.id, state: "disabled", disabled: true };
  }
  rotateClientSecret(actor, clientId) {
    const a = this.#actor(actor); this.#writable();
    // ঘূর্ণনে নতুন secret মেলে — তাই শুধু মালিক ডেভেলপার নিজে;
    // কর্মী অন্যের secret ঘোরাতে পারেন না (বন্ধ পারেন)।
    const c = this.#ownClient(a, clientId, { staffMayView: false });
    if (a.role !== "developer") fail("NOT_FOUND", 404);
    if (c.clientType !== "confidential") fail("INVALID_STATE", 409);
    if (c.state !== "active") fail("INVALID_STATE", 409);
    const rawSecret = "sso_secret_" + randomBytes(32).toString("base64url");
    c.secretHash = hashOf(rawSecret); // পুরোনো secret সঙ্গে সঙ্গে অচল
    this.#audit(a.tenantId, a.actorId, "client.secret_rotate", c.id, "ok");
    return { clientId: c.id, clientSecret: rawSecret, secretShownOnce: true };
  }

  // ---- সম্মতি প্রবাহ: অনুরোধ → পর্দা → অনুমোদন/অস্বীকার → কোড ----
  prepareAuthorization(actor, params = {}) {
    const a = this.#actor(actor); this.#body(params); this.#writable();
    if (params.responseType !== undefined && params.responseType !== "code")
      fail("VALIDATION");
    const c = this.clients.get(params.clientId);
    // অন্য ভাড়াটের/বন্ধ ক্লায়েন্ট: অস্তিত্ব ফাঁস না করে NOT_FOUND।
    if (!c || c.tenantId !== a.tenantId || c.state !== "active")
      fail("NOT_FOUND", 404);
    if (typeof params.redirectUri !== "string"
      || !c.redirectUris.includes(params.redirectUri))
      fail("INVALID_REDIRECT_URI");
    const scopes = cleanScopes(params.scopes ?? params.scope);
    if (!scopes.includes("openid")
      || scopes.some((s) => !c.scopes.includes(s))) fail("INVALID_SCOPE");
    if (a.ageBand !== "adult"
      && scopes.some((s) => !SSO_MINOR_SCOPES.includes(s)))
      fail("MINOR_SCOPE_DENIED", 403);
    if (typeof params.state !== "string" || !STATE_RE.test(params.state))
      fail("VALIDATION");
    if (typeof params.nonce !== "string" || !STATE_RE.test(params.nonce))
      fail("VALIDATION");
    if (params.codeChallengeMethod !== "S256"
      || typeof params.codeChallenge !== "string"
      || !CHALLENGE_RE.test(params.codeChallenge)) fail("VALIDATION");
    const record = { id: "sso_req_" + randomBytes(12).toString("base64url"),
      tenantId: a.tenantId, userId: a.actorId, clientId: c.id,
      redirectUri: params.redirectUri, scopes: Object.freeze(scopes),
      state: params.state, nonce: params.nonce,
      codeChallenge: params.codeChallenge, status: "pending",
      ageRestricted: a.ageBand !== "adult",
      expiresAt: new Date(this.now() + SSO_REQUEST_TTL_SEC * 1000).toISOString(),
      createdAt: new Date(this.now()).toISOString() };
    this.requests.set(record.id, record);
    this.#audit(a.tenantId, a.actorId, "authorize.prepare", c.id, "ok");
    return { requestId: record.id, client: this.#publicClient(c),
      redirectUri: record.redirectUri,
      redirectHost: new URL(record.redirectUri).hostname,
      scopes: scopes.map((s) => ({ scope: s,
        description: SSO_SCOPE_DESCRIPTIONS[s] })),
      ageRestricted: record.ageRestricted,
      signingBound: this.signingBound, expiresAt: record.expiresAt };
  }
  #pendingRequest(a, requestId) {
    const r = this.requests.get(requestId);
    if (!r || r.tenantId !== a.tenantId || r.userId !== a.actorId)
      fail("NOT_FOUND", 404);
    if (r.status !== "pending") fail("INVALID_STATE", 409);
    if (this.now() > Date.parse(r.expiresAt)) {
      r.status = "expired"; fail("INVALID_STATE", 409);
    }
    const c = this.clients.get(r.clientId);
    if (!c || c.state !== "active" || c.tenantId !== a.tenantId)
      fail("INVALID_STATE", 409);
    return { r, c };
  }
  #redirectUrl(uri, params) {
    const url = new URL(uri);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    return url.toString();
  }
  approveAuthorization(actor, requestId, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const { r, c } = this.#pendingRequest(a, requestId);
    const approved = body.approvedScopes === undefined
      ? [...r.scopes] : cleanScopes(body.approvedScopes);
    // অনুমোদিত স্কোপ চাওয়া স্কোপের অংশই হতে পারে, বেশি নয়।
    if (approved.some((s) => !r.scopes.includes(s))) fail("INVALID_SCOPE");
    if (r.ageRestricted
      && approved.some((s) => !SSO_MINOR_SCOPES.includes(s)))
      fail("MINOR_SCOPE_DENIED", 403);
    r.status = "approved";
    // সম্মতি-রেকর্ড: একই ক্লায়েন্টে আগের সক্রিয় সম্মতি বদলে নতুনটি।
    const at = new Date(this.now()).toISOString();
    for (const old of this.consents.values())
      if (old.tenantId === a.tenantId && old.userId === a.actorId
        && old.clientId === c.id && !old.revokedAt) old.revokedAt = at;
    const consent = { id: "sso_consent_" + randomBytes(12).toString("base64url"),
      tenantId: a.tenantId, userId: a.actorId, clientId: c.id,
      scopes: Object.freeze(approved), grantedAt: at, revokedAt: null };
    this.consents.set(consent.id, consent);
    const rawCode = "sso_code_" + randomBytes(32).toString("base64url");
    this.codes.set(hashOf(rawCode), { tenantId: a.tenantId, userId: a.actorId,
      clientId: c.id, consentId: consent.id, redirectUri: r.redirectUri,
      scopes: Object.freeze(approved), codeChallenge: r.codeChallenge,
      nonce: r.nonce, familyId: null,
      expiresAt: new Date(this.now() + SSO_CODE_TTL_SEC * 1000).toISOString(),
      consumedAt: null, createdAt: at });
    this.#audit(a.tenantId, a.actorId, "authorize.approve", c.id, "ok");
    return { code: rawCode, state: r.state, redirectUri: r.redirectUri,
      redirectUrl: this.#redirectUrl(r.redirectUri,
        { code: rawCode, state: r.state }),
      scopes: approved, consentId: consent.id,
      expiresInSec: SSO_CODE_TTL_SEC };
  }
  denyAuthorization(actor, requestId) {
    const a = this.#actor(actor);
    const { r, c } = this.#pendingRequest(a, requestId);
    r.status = "denied";
    this.#audit(a.tenantId, a.actorId, "authorize.deny", c.id, "access_denied");
    return { error: "access_denied", state: r.state,
      redirectUri: r.redirectUri,
      redirectUrl: this.#redirectUrl(r.redirectUri,
        { error: "access_denied", state: r.state }) };
  }

  // ---- টোকেন বদল / রিফ্রেশ / userinfo / introspect / বাতিল ----
  #authenticateClient(clientId, clientSecret) {
    const c = typeof clientId === "string" ? this.clients.get(clientId) : null;
    if (!c || c.state !== "active") fail("INVALID_CLIENT", 401);
    if (c.clientType === "public") {
      if (clientSecret != null && clientSecret !== "") fail("INVALID_CLIENT", 401);
      return c;
    }
    if (typeof clientSecret !== "string" || !clientSecret
      || !safeEqual(hashOf(clientSecret), c.secretHash))
      fail("INVALID_CLIENT", 401);
    return c;
  }
  #exchangeGuard(clientId, ip) {
    const ipHash = typeof ip === "string" && isIP(ip)
      ? hashOf(ip).slice(0, 16) : "no-ip";
    const key = `${String(clientId).slice(0, 80)}\0${ipHash}`;
    const cutoff = this.now() - this.failedExchangeWindowSec * 1000;
    const hits = (this.failedExchange.get(key) ?? []).filter((t) => t > cutoff);
    this.failedExchange.set(key, hits);
    return { key, hits };
  }
  #exchangeFailed(guard, clientId, tenantId, reason) {
    guard.hits.push(this.now());
    this.#audit(tenantId ?? "unknown", "unknown", "token.exchange",
      typeof clientId === "string" ? clientId.slice(0, 80) : null, reason);
    if (guard.hits.length > this.maxFailedExchangePerWindow)
      fail("RATE_LIMITED", 429, { retryAfterSec: this.failedExchangeWindowSec });
  }
  #mintTokens({ tenantId, userId, clientId, consentId, scopes, nonce, familyId }) {
    const at = new Date(this.now()).toISOString();
    const rawAccess = "sso_at_" + randomBytes(32).toString("base64url");
    this.tokens.set(hashOf(rawAccess), { id: "sso_tok_"
      + randomBytes(9).toString("base64url"), kind: "access",
      tenantId, userId, clientId, consentId, scopes, nonce, familyId,
      expiresAt: new Date(this.now() + SSO_ACCESS_TTL_SEC * 1000).toISOString(),
      revokedAt: null, createdAt: at, lastUsedAt: null });
    let rawRefresh = null;
    if (scopes.includes("offline_access")) {
      rawRefresh = "sso_rt_" + randomBytes(32).toString("base64url");
      this.tokens.set(hashOf(rawRefresh), { id: "sso_tok_"
        + randomBytes(9).toString("base64url"), kind: "refresh",
        tenantId, userId, clientId, consentId, scopes, nonce, familyId,
        expiresAt: new Date(this.now() + SSO_REFRESH_TTL_SEC * 1000).toISOString(),
        revokedAt: null, createdAt: at, lastUsedAt: null });
    }
    return { rawAccess, rawRefresh };
  }
  async #idToken({ tenantId, userId, clientId, scopes, nonce }) {
    if (!scopes.includes("openid")) return null;
    // signing port অসংযুক্ত: ভুয়া স্বাক্ষর নয়, সৎ null।
    if (!this.signingBound) return null;
    const claims = { iss: this.issuer, sub: userId, aud: clientId,
      iat: Math.floor(this.now() / 1000),
      exp: Math.floor(this.now() / 1000) + SSO_ACCESS_TTL_SEC, nonce };
    let signed;
    try { signed = await this.tokenSigner({ tenantId, claims }); }
    catch { fail("PORT_UNBOUND", 503); }
    if (typeof signed !== "string"
      || signed.split(".").length !== 3
      || signed.split(".").some((p) => !/^[A-Za-z0-9_-]+$/.test(p)))
      fail("PORT_UNBOUND", 503);
    return signed;
  }
  async #tokenResponse(base, minted) {
    const idToken = await this.#idToken(base);
    return { accessToken: minted.rawAccess, tokenType: "Bearer",
      expiresInSec: SSO_ACCESS_TTL_SEC, scope: base.scopes.join(" "),
      scopes: [...base.scopes], refreshToken: minted.rawRefresh,
      idToken, signingBound: this.signingBound };
  }
  async exchangeToken(body = {}, { ip = null } = {}) {
    this.#body(body); this.#writable();
    const guard = this.#exchangeGuard(body.clientId, ip);
    try {
      const c = this.#authenticateClient(body.clientId, body.clientSecret);
      if (body.grantType === "authorization_code")
        return await this.#exchangeCode(c, body);
      if (body.grantType === "refresh_token")
        return await this.#exchangeRefresh(c, body);
      fail("VALIDATION");
    } catch (e) {
      if (e.code !== "RATE_LIMITED" && e.code !== "PORT_UNBOUND")
        this.#exchangeFailed(guard, body.clientId,
          this.clients.get(body.clientId)?.tenantId, e.code ?? "error");
      throw e;
    }
  }
  async #exchangeCode(c, body) {
    const deny = (reason) => {
      this.#audit(c.tenantId, "unknown", "token.code", c.id, reason);
      fail("INVALID_GRANT", 400);
    };
    if (typeof body.code !== "string" || body.code.length > 200)
      deny("malformed");
    const record = this.codes.get(hashOf(body.code));
    if (!record) deny("mismatch");
    if (record.consumedAt) {
      // কোড পুনঃব্যবহার: তা থেকে জন্ম নেওয়া পুরো টোকেন-পরিবার বাতিল।
      if (record.familyId) {
        const at = new Date(this.now()).toISOString();
        for (const t of this.tokens.values())
          if (t.familyId === record.familyId && !t.revokedAt)
            t.revokedAt = at;
      }
      deny("code_reuse");
    }
    // যাচাইয়ের আগেই কোড খরচ: ভুল চেষ্টাতেও কোড আর চলবে না।
    record.consumedAt = new Date(this.now()).toISOString();
    if (record.clientId !== c.id || record.tenantId !== c.tenantId)
      deny("client_mismatch");
    if (body.redirectUri !== record.redirectUri) deny("redirect_mismatch");
    if (this.now() > Date.parse(record.expiresAt)) deny("expired");
    if (typeof body.codeVerifier !== "string"
      || !VERIFIER_RE.test(body.codeVerifier)
      || !safeEqual(b64urlSha256(body.codeVerifier), record.codeChallenge))
      deny("pkce_mismatch");
    const consent = this.consents.get(record.consentId);
    if (!consent || consent.revokedAt) deny("consent_revoked");
    const familyId = "sso_fam_" + randomBytes(9).toString("base64url");
    record.familyId = familyId;
    const base = { tenantId: record.tenantId, userId: record.userId,
      clientId: c.id, consentId: record.consentId,
      scopes: record.scopes, nonce: record.nonce, familyId };
    const minted = this.#mintTokens(base);
    try {
      const out = await this.#tokenResponse(base, minted);
      this.#audit(c.tenantId, record.userId, "token.code", c.id, "ok");
      return out;
    } catch (e) {
      const at = new Date(this.now()).toISOString();
      for (const t of this.tokens.values())
        if (t.familyId === familyId && !t.revokedAt) t.revokedAt = at;
      throw e;
    }
  }
  async #exchangeRefresh(c, body) {
    const deny = (reason) => {
      this.#audit(c.tenantId, "unknown", "token.refresh", c.id, reason);
      fail("INVALID_GRANT", 400);
    };
    if (typeof body.refreshToken !== "string"
      || body.refreshToken.length > 200) deny("malformed");
    const record = this.tokens.get(hashOf(body.refreshToken));
    if (!record || record.kind !== "refresh") deny("mismatch");
    if (record.revokedAt) {
      // ঘূর্ণিত রিফ্রেশ পুনঃব্যবহার: পুরো পরিবার বাতিল।
      const at = new Date(this.now()).toISOString();
      for (const t of this.tokens.values())
        if (t.familyId === record.familyId && !t.revokedAt)
          t.revokedAt = at;
      deny("refresh_reuse");
    }
    record.revokedAt = new Date(this.now()).toISOString();
    if (record.clientId !== c.id || record.tenantId !== c.tenantId)
      deny("client_mismatch");
    if (this.now() > Date.parse(record.expiresAt)) deny("expired");
    const consent = this.consents.get(record.consentId);
    if (!consent || consent.revokedAt) deny("consent_revoked");
    let scopes = [...record.scopes];
    if (body.scopes !== undefined || body.scope !== undefined) {
      scopes = cleanScopes(body.scopes ?? body.scope);
      if (scopes.some((s) => !record.scopes.includes(s)))
        fail("INVALID_SCOPE");
      if (!scopes.includes("offline_access"))
        scopes = [...scopes, "offline_access"];
    }
    const base = { tenantId: record.tenantId, userId: record.userId,
      clientId: c.id, consentId: record.consentId,
      scopes: Object.freeze(scopes), nonce: record.nonce,
      familyId: record.familyId };
    const minted = this.#mintTokens(base);
    try {
      const out = await this.#tokenResponse(base, minted);
      this.#audit(c.tenantId, record.userId, "token.refresh", c.id, "ok");
      return out;
    } catch (e) {
      const at = new Date(this.now()).toISOString();
      for (const t of this.tokens.values())
        if (t.familyId === record.familyId && !t.revokedAt
          && t.createdAt >= record.revokedAt) t.revokedAt = at;
      throw e;
    }
  }
  #accessRecord(rawToken, { tenantId = null, scope = null } = {}) {
    const deny = (reason, record = null) => {
      this.#audit(record?.tenantId ?? tenantId ?? "unknown",
        record?.userId ?? "unknown", "token.use",
        record?.clientId ?? null, reason);
      fail("INVALID_TOKEN", 401);
    };
    if (typeof rawToken !== "string" || rawToken.length > 200
      || !/^sso_at_[A-Za-z0-9_-]+$/.test(rawToken)) deny("malformed");
    const record = this.tokens.get(hashOf(rawToken));
    if (!record || record.kind !== "access") deny("mismatch");
    if (tenantId != null && record.tenantId !== tenantId)
      deny("cross_tenant", record);
    if (record.revokedAt) deny("revoked", record);
    if (this.now() > Date.parse(record.expiresAt)) deny("expired", record);
    const client = this.clients.get(record.clientId);
    if (!client || client.state !== "active") deny("client_disabled", record);
    const consent = this.consents.get(record.consentId);
    if (!consent || consent.revokedAt) deny("consent_revoked", record);
    if (scope != null) {
      if (!SSO_SCOPES.includes(scope)) fail("INVALID_SCOPE");
      if (!record.scopes.includes(scope)) {
        this.#audit(record.tenantId, record.userId, "token.use",
          record.clientId, "scope_denied");
        fail("SCOPE_DENIED", 403);
      }
    }
    record.lastUsedAt = new Date(this.now()).toISOString();
    return record;
  }
  authenticateAccessToken(rawToken, { tenantId = null, scope = null } = {}) {
    const r = this.#accessRecord(rawToken, { tenantId, scope });
    return { tenantId: r.tenantId, userId: r.userId, clientId: r.clientId,
      scopes: [...r.scopes], expiresAt: r.expiresAt };
  }
  async userinfo(rawToken) {
    const r = this.#accessRecord(rawToken);
    const out = { sub: r.userId, scope: r.scopes.join(" "),
      profileBound: this.profileBound };
    if (!this.profileBound) return out; // বানানো নাম/ইমেইল নয়, শুধু sub
    let profile;
    try {
      profile = await this.profileResolver(
        { tenantId: r.tenantId, userId: r.userId });
    } catch { fail("PORT_UNBOUND", 503); }
    if (!profile || typeof profile !== "object") return out;
    // স্কোপ অনুযায়ী অনুমতি-তালিকা: port অতিরিক্ত ক্ষেত্র দিলেও যায় না।
    const pick = (fields) => {
      for (const f of fields)
        if (profile[f] !== undefined && profile[f] !== null) out[f] = profile[f];
    };
    if (r.scopes.includes("profile"))
      pick(["name", "picture", "locale", "preferred_username"]);
    if (r.scopes.includes("email")) pick(["email", "email_verified"]);
    if (r.scopes.includes("phone"))
      pick(["phone_number", "phone_number_verified"]);
    return out;
  }
  introspect(body = {}) {
    this.#body(body);
    const c = this.#authenticateClient(body.clientId, body.clientSecret);
    if (typeof body.token !== "string" || body.token.length > 200)
      return { active: false };
    const record = this.tokens.get(hashOf(body.token));
    if (!record || record.clientId !== c.id || record.revokedAt
      || this.now() > Date.parse(record.expiresAt)) return { active: false };
    const consent = this.consents.get(record.consentId);
    if (!consent || consent.revokedAt) return { active: false };
    return { active: true, clientId: record.clientId, sub: record.userId,
      scope: record.scopes.join(" "), tokenKind: record.kind,
      exp: Math.floor(Date.parse(record.expiresAt) / 1000) };
  }
  revokeToken(body = {}, actor = null) {
    // বাতিল kill-switch: নতুন লেখা বন্ধ থাকলেও চলবে। ক্লায়েন্ট-যাচাই
    // অথবা টোকেনের মালিক ব্যবহারকারী — দুই পথেই বাতিল হয়। অজানা
    // টোকেনেও একই উত্তর (অস্তিত্ব-অনুমান নয়)।
    this.#body(body);
    let client = null;
    if (body.clientId != null)
      client = this.#authenticateClient(body.clientId, body.clientSecret);
    const a = actor ? this.#actor(actor) : null;
    if (!client && !a) fail("INVALID_CLIENT", 401);
    if (typeof body.token === "string" && body.token.length <= 200) {
      const record = this.tokens.get(hashOf(body.token));
      if (record && !record.revokedAt
        && ((client && record.clientId === client.id)
          || (a && record.tenantId === a.tenantId
            && record.userId === a.actorId))) {
        const at = new Date(this.now()).toISOString();
        record.revokedAt = at;
        // রিফ্রেশ বাতিলে একই পরিবারের access-ও বাতিল।
        if (record.kind === "refresh")
          for (const t of this.tokens.values())
            if (t.familyId === record.familyId && !t.revokedAt)
              t.revokedAt = at;
        this.#audit(record.tenantId, a?.actorId ?? record.userId,
          "token.revoke", record.clientId, "ok");
      }
    }
    return { revoked: true };
  }

  // ---- সম্মতির তালিকা / বাতিল, discovery, অডিট, পরিসংখ্যান ----
  listConsents(actor) {
    const a = this.#actor(actor);
    const rows = [...this.consents.values()].filter((x) =>
      x.tenantId === a.tenantId && x.userId === a.actorId && !x.revokedAt);
    return { consents: rows.map((x) => {
      const c = this.clients.get(x.clientId);
      return { consentId: x.id, clientId: x.clientId,
        clientName: c?.name ?? null, scopes: [...x.scopes],
        scopeDescriptions: x.scopes.map((s) => ({ scope: s,
          description: SSO_SCOPE_DESCRIPTIONS[s] })),
        grantedAt: x.grantedAt };
    }), total: rows.length };
  }
  revokeConsent(actor, consentId) {
    const a = this.#actor(actor);
    const consent = this.consents.get(consentId);
    if (!consent || consent.tenantId !== a.tenantId
      || consent.userId !== a.actorId) fail("NOT_FOUND", 404);
    if (!consent.revokedAt) {
      const at = new Date(this.now()).toISOString();
      consent.revokedAt = at;
      for (const t of this.tokens.values())
        if (t.consentId === consent.id && !t.revokedAt) t.revokedAt = at;
      for (const code of this.codes.values())
        if (code.consentId === consent.id && !code.consumedAt)
          code.consumedAt = at;
      this.#audit(a.tenantId, a.actorId, "consent.revoke",
        consent.clientId, "ok");
    }
    return { consentId: consent.id, revoked: true };
  }
  discovery() {
    return { issuer: this.issuer,
      authorization_endpoint: `${this.issuer}/oauth/authorize`,
      token_endpoint: `${this.issuer}/oauth/token`,
      userinfo_endpoint: `${this.issuer}/oauth/userinfo`,
      revocation_endpoint: `${this.issuer}/oauth/revoke`,
      introspection_endpoint: `${this.issuer}/oauth/introspect`,
      scopes_supported: [...SSO_SCOPES],
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported:
        ["client_secret_post", "client_secret_basic", "none"],
      // signing port অসংযুক্ত থাকলে সৎ ঘোষণা: id_token দেওয়া হয় না।
      id_token_signing_alg_values_supported:
        this.signingBound ? ["port-defined"] : [],
      signingBound: this.signingBound, profileBound: this.profileBound };
  }
  auditTrail(actor) {
    const a = this.#actor(actor);
    if (!a.staff) fail("FORBIDDEN", 403);
    const rows = this.audit.filter((r) => r.tenantId === a.tenantId);
    return { audit: rows, total: rows.length,
      dropped: this.auditDropped, auditChain: false };
  }
  stats(actor) {
    const a = this.#actor(actor);
    if (!a.staff) fail("FORBIDDEN", 403);
    const clients = [...this.clients.values()]
      .filter((c) => c.tenantId === a.tenantId);
    const tokens = [...this.tokens.values()]
      .filter((t) => t.tenantId === a.tenantId);
    return { tenantId: a.tenantId, totalClients: clients.length,
      activeClients: clients.filter((c) => c.state === "active").length,
      activeConsents: [...this.consents.values()].filter((x) =>
        x.tenantId === a.tenantId && !x.revokedAt).length,
      activeAccessTokens: tokens.filter((t) => t.kind === "access"
        && !t.revokedAt && this.now() <= Date.parse(t.expiresAt)).length,
      signingBound: this.signingBound, profileBound: this.profileBound,
      auditChain: false, customers: 0, revenue: 0, pilot: 0 };
  }
}
