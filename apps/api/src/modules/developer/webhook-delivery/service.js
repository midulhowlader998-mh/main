// ধাপ ৬২১–৬২৫ ডেভেলপার ওয়েবহুক সেবা-স্তর। একটিমাত্র নিয়ম-জায়গা:
// পর্দা ও পথ সবাই এই চুক্তি মানে। বিদ্যমান developer/webhook.js
// (স্বাক্ষর/যাচাই) শুধু পড়ে পুনঃব্যবহার করা হয়েছে, ছোঁয়া হয়নি।
//
// নিরাপত্তা-ভিত্তি:
// - ঠিকানা শুধু https, পোর্ট শুধু ৪৪৩; ব্যক্তিগত/সংরক্ষিত IP,
//   localhost, অভ্যন্তরীণ নাম ও মেটাডেটা ঠিকানা নিবন্ধনেই প্রত্যাখ্যান
//   (SSRF)। DNS resolver পোর্ট বাঁধা থাকলে নিবন্ধন ও প্রতিটি পাঠানোর
//   আগে সব সমাধান-ঠিকানা যাচাই হয় (rebinding প্রতিরোধ)।
// - স্বাক্ষর-গোপন শুধু তৈরি/ঘূর্ণনের উত্তরে একবার; রেকর্ডে শুধু
//   SHA-256 হ্যাশ ও হ্যাশ-থেকে-উপসর্গ। কাঁচা মান হয় বাঁধা sealer
//   পোর্টের সিল-করা আকারে, নয়তো অ-গণনীয় ব্যক্তিগত ভল্টে থাকে —
//   তালিকা, পর্দা, খাতা, অডিট, ত্রুটিতে কখনো নয়, দ্বিতীয়বার নয়।
// - ঘটনা নির্দিষ্ট তালিকা থেকে হুবহু মিল; ওয়াইল্ডকার্ড কখনো নয়।
// - পেলোডে গোপন/ব্যক্তিগত ক্ষেত্র নিষিদ্ধ, আকার সীমিত (কম তথ্য)।
// - পরিবহন পোর্ট অসংযুক্ত থাকলে পাঠানো অপেক্ষমাণই থাকে, খাতায়
//   সৎভাবে "পাঠানো হয়নি" লেখা হয়; ভুয়া delivered কখনো নয়।
import { createHash, randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { fail } from "./errors.js";
import { signWebhook, verifyWebhook } from "../webhook.js";

export const WEBHOOK_EVENTS = Object.freeze([
  "app.installed", "app.uninstalled", "order.created", "order.paid",
  "order.refunded", "subscription.created", "subscription.cancelled",
  "content.published", "site.updated", "payment.failed",
]);
export const TEST_EVENT = "webhook.test";
export const WEBHOOK_ROLES = Object.freeze(["developer", "super_admin", "system"]);
// পুনঃচেষ্টা নীতি: মোট ৬ চেষ্টা; ব্যর্থ চেষ্টার পর অপেক্ষা (সেকেন্ড)।
export const RETRY_POLICY = Object.freeze({
  maxAttempts: 6,
  backoffSec: Object.freeze([60, 300, 900, 3600, 21600]),
});
export const SIGNATURE_TOLERANCE_SEC = 300;
export const MAX_PAYLOAD_BYTES = 16384;

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id", "role",
  "developerId", "secret", "secretHash", "sealedSecret", "state", "isAdmin",
  "superAdmin", "consecutiveFailures"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const hashOf = (raw) => createHash("sha256").update(raw).digest("hex");
const newId = (p) => p + randomBytes(9).toString("base64url");

// ---- SSRF পাহারা ----
const v4Parts = (ip) => ip.split(".").map(Number);
export function isPublicIp(ip) {
  const kind = isIP(ip);
  if (kind === 4) {
    const [a, b, c] = v4Parts(ip);
    if (a === 0 || a === 10 || a === 127) return false;              // this-host/private/loopback
    if (a === 100 && b >= 64 && b <= 127) return false;              // CGNAT
    if (a === 169 && b === 254) return false;                        // link-local + metadata
    if (a === 172 && b >= 16 && b <= 31) return false;               // private
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;  // IETF special / TEST-NET-1
    if (a === 192 && b === 88 && c === 99) return false;              // 6to4 relay (deprecated)
    if (a === 192 && b === 168) return false;                        // private
    if (a === 198 && (b === 18 || b === 19)) return false;           // benchmarking
    if (a === 198 && b === 51 && c === 100) return false;            // TEST-NET-2
    if (a === 203 && b === 0 && c === 113) return false;              // TEST-NET-3
    if (a >= 224) return false;                                      // multicast/reserved/broadcast
    return true;
  }
  if (kind === 6) {
    const groups = expandV6(ip);
    if (!groups) return false;
    const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
    const embeddedV4 = () => isPublicIp(
      `${g6 >> 8}.${g6 & 255}.${g7 >> 8}.${g7 & 255}`);
    if (groups.every((g) => g === 0)) return false;                  // ::
    if (groups.slice(0, 7).every((g) => g === 0) && g7 === 1) return false; // ::1
    if ((g0 & 0xfe00) === 0xfc00) return false;                      // fc00::/7 unique-local
    if ((g0 & 0xffc0) === 0xfe80) return false;                      // fe80::/10 link-local
    if ((g0 & 0xff00) === 0xff00) return false;                      // multicast
    if (g0 === 0x2001 && g1 === 0x0db8) return false;                // documentation
    if (g0 === 0x2001 && g1 === 0x0000) return false;                // Teredo (embedded v4)
    if (g0 === 0x2002) return isPublicIp(                            // 6to4 embedded v4
      `${g1 >> 8}.${g1 & 255}.${g2 >> 8}.${g2 & 255}`);
    if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0
      && g4 === 0 && g5 === 0) return embeddedV4();                  // NAT64 well-known
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0
      && (g5 === 0xffff || g5 === 0)) return embeddedV4();           // v4-mapped / compatible
    if (g0 === 0x0100 && (g1 & 0xffc0) === 0) return false;          // 100::/64 discard-ish guard
    return true;
  }
  return false;
}
function expandV6(ip) {
  let s = ip.toLowerCase().split("%")[0];                            // zone id ছাঁটা
  if (s.includes(".")) {                                             // শেষে v4 আকার
    const i = s.lastIndexOf(":");
    const v4 = v4Parts(s.slice(i + 1));
    if (v4.length !== 4 || v4.some((n) => !(n >= 0 && n <= 255))) return null;
    s = `${s.slice(0, i + 1)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const parse = (part) => part === "" ? []
    : part.split(":").map((h) => /^[0-9a-f]{1,4}$/.test(h) ? parseInt(h, 16) : NaN);
  const left = parse(halves[0]);
  const right = halves.length === 2 ? parse(halves[1]) : [];
  if ([...left, ...right].some(Number.isNaN)) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  if (left.length + right.length > 7) return null;
  return [...left, ...Array(8 - left.length - right.length).fill(0), ...right];
}
const INTERNAL_SUFFIX = [".localhost", ".local", ".internal", ".lan",
  ".home", ".corp", ".intranet", ".invalid", ".test", ".example"];
// ঠিকানা যাচাই: সফল হলে স্বাভাবিক href, ব্যর্থ হলে সৎ ত্রুটি-কোড।
export function validateEndpointUrl(raw) {
  if (typeof raw !== "string" || !raw || raw.length > 2048) fail("INVALID_URL");
  let url;
  try { url = new URL(raw); } catch { fail("INVALID_URL"); }
  if (url.protocol !== "https:") fail("INSECURE_URL");
  if (url.username || url.password || url.hash) fail("INVALID_URL");
  if (url.port && url.port !== "443") fail("SSRF_BLOCKED", 403);
  const host = url.hostname.replace(/\.$/, "").toLowerCase();
  if (!host || host.length > 253) fail("INVALID_URL");
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (isIP(bare)) {
    if (!isPublicIp(bare)) fail("SSRF_BLOCKED", 403);
  } else {
    if (host === "localhost" || host === "metadata.google.internal"
      || INTERNAL_SUFFIX.some((s) => host.endsWith(s))) fail("SSRF_BLOCKED", 403);
    if (!host.includes(".")) fail("SSRF_BLOCKED", 403);              // এক-অংশের অভ্যন্তরীণ নাম
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host))
      fail("INVALID_URL");
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) fail("SSRF_BLOCKED", 403); // পার্সার-এড়ানো v4 আকার
  }
  url.hostname = host;
  return url.href;
}

// স্বাক্ষর যাচাই (গ্রহীতার দিক): সময়-জানালা পেরোলে পুনঃপ্রচার প্রত্যাখ্যান।
export function verifyDeliverySignature(secret, body, header, opts = {}) {
  return verifyWebhook(secret, body, header,
    { toleranceSec: SIGNATURE_TOLERANCE_SEC, ...opts });
}

// পেলোড কম-তথ্য পাহারা: গোপন/ব্যক্তিগত ক্ষেত্র থাকলে পুরোটাই প্রত্যাখ্যান,
// যাতে প্রেরক ঠিক করে আবার পাঠান; নীরবে ছাঁটা হয় না।
const SECRET_WORD = /(secret|password|passwd|token|authorization|cookie|api[-_]?key|private[-_]?key|passport|email|phone|mobile)/i;
const PII_SEGMENT = new Set(["nid", "pin", "otp", "cvv", "dob", "card",
  "address", "name", "ssn", "birth"]);
const KEY_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
export function sanitizePayload(data) {
  if (!data || typeof data !== "object" || Array.isArray(data))
    fail("VALIDATION");
  const walk = (v, depth) => {
    if (depth > 4) fail("VALIDATION");
    if (v === null || typeof v === "boolean") return v;
    if (typeof v === "number") {
      if (!Number.isFinite(v)) fail("VALIDATION");
      return v;
    }
    if (typeof v === "string") {
      if (v.length > 500 || /[\u0000-\u001f]/.test(v)) fail("VALIDATION");
      if (/whsec_[A-Za-z0-9_-]{16,}|main_sdk_[A-Za-z0-9_-]{16,}/.test(v))
        fail("FORBIDDEN_PAYLOAD_FIELD", 403);
      return v;
    }
    if (Array.isArray(v)) {
      if (v.length > 50) fail("VALIDATION");
      return v.map((x) => walk(x, depth + 1));
    }
    if (v && typeof v === "object") {
      const out = {};
      for (const [k, val] of Object.entries(v)) {
        if (!KEY_RE.test(k)) fail("VALIDATION");
        const segments = k.toLowerCase().split(/[_\-.]/);
        if (SECRET_WORD.test(k) || segments.some((s) => PII_SEGMENT.has(s)))
          fail("FORBIDDEN_PAYLOAD_FIELD", 403);
        out[k] = walk(val, depth + 1);
      }
      return out;
    }
    fail("VALIDATION");
  };
  const clean = walk(data, 0);
  if (Buffer.byteLength(JSON.stringify(clean), "utf8") > MAX_PAYLOAD_BYTES)
    fail("PAYLOAD_TOO_LARGE", 413);
  return clean;
}

const cleanText = (v, max) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t && t.length <= max && !/[<>\u0000-\u001f]/.test(t) ? t : null;
};

export class WebhookDeliveryService {
  // পোর্ট: transport (পাঠানো), dnsResolver (নাম-সমাধান যাচাই),
  // secretSealer (গোপন সিল করা)। অসংযুক্ত থাকলে সৎ অবস্থা, ভুয়া নয়।
  #vault = new Map(); // endpointId -> কাঁচা গোপন (sealer না থাকলে; অ-গণনীয়)
  constructor({ now = () => Date.now(), writesEnabled = true,
    transport = null, dnsResolver = null, secretSealer = null,
    maxActiveEndpointsPerDeveloper = 20, disableAfterFailures = 5,
    maxTestPerHour = 10, maxAuditRows = 5000 } = {}) {
    this.now = now; this.writesEnabled = writesEnabled;
    this.transport = transport; this.dnsResolver = dnsResolver;
    this.secretSealer = secretSealer;
    this.maxActiveEndpointsPerDeveloper = maxActiveEndpointsPerDeveloper;
    this.disableAfterFailures = disableAfterFailures;
    this.maxTestPerHour = maxTestPerHour; this.maxAuditRows = maxAuditRows;
    this.endpoints = new Map();   // id -> record (হ্যাশসহ, কাঁচা গোপন নয়)
    this.deliveries = new Map();  // id -> delivery (attempt খাতাসহ)
    this.events = new Map();      // `${tenantId}\0${eventId}` -> event
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor, roles) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "") || !ID_RE.test(actor.actorId ?? "")
      || !WEBHOOK_ROLES.includes(actor.role) || !roles.includes(actor.role))
      fail("FORBIDDEN", 403);
    return actor;
  }
  #body(body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) fail("VALIDATION");
    for (const f of FORBIDDEN_BODY) if (f in body) fail("FORBIDDEN_FIELD", 403);
    return body;
  }
  #writable() { if (!this.writesEnabled) fail("MODULE_DISABLED", 503); }
  #audit(tenantId, actorId, action, targetId, outcome) {
    this.audit.push({ seq: ++this.seq, at: new Date(this.now()).toISOString(),
      tenantId, actorId, action, targetId, outcome });
    if (this.audit.length > this.maxAuditRows) {
      this.audit.splice(0, this.audit.length - this.maxAuditRows);
      this.auditDropped += 1;
    }
  }
  async #checkResolved(url) {
    if (!this.dnsResolver) return;
    const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
    if (isIP(host)) return;
    let addresses;
    try { addresses = await this.dnsResolver(host); }
    catch { fail("ENDPOINT_UNRESOLVABLE", 422); }
    if (!Array.isArray(addresses) || !addresses.length)
      fail("ENDPOINT_UNRESOLVABLE", 422);
    if (addresses.some((ip) => !isPublicIp(ip))) fail("SSRF_BLOCKED", 403);
  }
  #mintSecret(endpointId) {
    const secret = "whsec_" + randomBytes(32).toString("base64url");
    const secretHash = hashOf(secret);
    let sealedSecret = null;
    if (this.secretSealer) sealedSecret = this.secretSealer.seal(secret);
    else this.#vault.set(endpointId, secret);
    return { secret, secretHash, sealedSecret,
      secretPrefix: "whsec_" + secretHash.slice(0, 8) };
  }
  #secretFor(endpoint) {
    if (this.secretSealer && endpoint.sealedSecret)
      return this.secretSealer.unseal(endpoint.sealedSecret);
    return this.#vault.get(endpoint.id) ?? null;
  }

  // ---- ঠিকানা নিবন্ধন ----
  async registerEndpoint(actor, body = {}) {
    const a = this.#actor(actor, ["developer"]); this.#body(body); this.#writable();
    const name = cleanText(body.name, 80);
    if (!name) fail("VALIDATION");
    const url = validateEndpointUrl(body.url);
    const events = body.events;
    if (!Array.isArray(events) || !events.length
      || new Set(events).size !== events.length
      || events.some((e) => !WEBHOOK_EVENTS.includes(e))) fail("INVALID_EVENT");
    const idem = body.idempotencyKey == null ? null : cleanText(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");
    if (idem) {
      const prior = [...this.endpoints.values()].find((e) => e.tenantId === a.tenantId
        && e.developerId === a.actorId && e.idempotencyKey === idem);
      // দ্বৈত জমা: একই ঠিকানা, গোপন দ্বিতীয়বার দেখানো হয় না।
      if (prior) return { ...this.#publicEndpoint(prior),
        signingSecret: null, secretShownOnce: true, duplicate: true };
    }
    const mine = [...this.endpoints.values()].filter((e) => e.tenantId === a.tenantId
      && e.developerId === a.actorId);
    if (mine.some((e) => e.state === "active" && e.url === url
      && e.events.length === events.length
      && e.events.every((x) => events.includes(x))))
      fail("DUPLICATE_ENDPOINT", 409);
    if (mine.filter((e) => e.state === "active").length
      >= this.maxActiveEndpointsPerDeveloper) fail("ENDPOINT_LIMIT", 409);
    await this.#checkResolved(url);
    const id = newId("whep_");
    const minted = this.#mintSecret(id);
    const record = { id, tenantId: a.tenantId, developerId: a.actorId, name, url,
      events: Object.freeze([...events]), state: "active",
      consecutiveFailures: 0, disabledReason: null,
      secretHash: minted.secretHash, sealedSecret: minted.sealedSecret,
      secretPrefix: minted.secretPrefix, idempotencyKey: idem,
      testHits: [], createdAt: new Date(this.now()).toISOString(),
      lastDeliveredAt: null, lastFailedAt: null };
    this.endpoints.set(id, record);
    this.#audit(a.tenantId, a.actorId, "endpoint.register", id, "ok");
    return { ...this.#publicEndpoint(record), signingSecret: minted.secret,
      secretShownOnce: true, duplicate: false };
  }
  #publicEndpoint(e) {
    return { endpointId: e.id, name: e.name, url: e.url, events: [...e.events],
      state: e.state, secretPrefix: e.secretPrefix,
      consecutiveFailures: e.consecutiveFailures,
      disabledReason: e.disabledReason, createdAt: e.createdAt,
      lastDeliveredAt: e.lastDeliveredAt, lastFailedAt: e.lastFailedAt };
  }
  #owned(actor, endpointId, { adminView = false } = {}) {
    const e = this.endpoints.get(endpointId);
    // অন্য ভাড়াটে/অন্য ডেভেলপারের ঠিকানা: অস্তিত্ব ফাঁস না করে NOT_FOUND।
    if (!e || e.tenantId !== actor.tenantId
      || (!(adminView && actor.role === "super_admin")
        && e.developerId !== actor.actorId)) fail("NOT_FOUND", 404);
    return e;
  }
  listEndpoints(actor) {
    const a = this.#actor(actor, ["developer", "super_admin"]);
    const rows = [...this.endpoints.values()].filter((e) => e.tenantId === a.tenantId
      && (a.role === "super_admin" || e.developerId === a.actorId));
    return { endpoints: rows.map((e) => this.#publicEndpoint(e)), total: rows.length };
  }
  getEndpoint(actor, endpointId) {
    const a = this.#actor(actor, ["developer", "super_admin"]);
    return this.#publicEndpoint(this.#owned(a, endpointId, { adminView: true }));
  }
  disableEndpoint(actor, endpointId, reason = "manual") {
    const a = this.#actor(actor, ["developer", "super_admin"]);
    const e = this.#owned(a, endpointId, { adminView: true });
    if (e.state !== "disabled") {
      e.state = "disabled";
      e.disabledReason = ["manual", "auto_failures", "gone_410", "ssrf_blocked"]
        .includes(reason) ? reason : "manual";
      this.#audit(a.tenantId, a.actorId, "endpoint.disable", e.id, e.disabledReason);
    }
    return this.#publicEndpoint(e);
  }
  enableEndpoint(actor, endpointId) {
    const a = this.#actor(actor, ["developer"]); this.#writable();
    const e = this.#owned(a, endpointId);
    if (e.state === "disabled") {
      e.state = "active"; e.disabledReason = null; e.consecutiveFailures = 0;
      this.#audit(a.tenantId, a.actorId, "endpoint.enable", e.id, "ok");
    }
    return this.#publicEndpoint(e);
  }
  rotateSecret(actor, endpointId) {
    const a = this.#actor(actor, ["developer"]); this.#writable();
    const e = this.#owned(a, endpointId);
    const minted = this.#mintSecret(e.id);
    e.secretHash = minted.secretHash; e.sealedSecret = minted.sealedSecret;
    e.secretPrefix = minted.secretPrefix;
    this.#audit(a.tenantId, a.actorId, "endpoint.rotate_secret", e.id, "ok");
    return { endpointId: e.id, secretPrefix: e.secretPrefix,
      signingSecret: minted.secret, secretShownOnce: true };
  }

  // ---- ঘটনা ছাড়া ও পাঠানোর খাতা ----
  #createDelivery(endpoint, event) {
    const id = newId("whd_");
    const payload = { id: event.eventId, type: event.type,
      createdAt: event.createdAt, test: event.test, data: event.data };
    const body = JSON.stringify(payload);
    const delivery = { id, tenantId: endpoint.tenantId,
      endpointId: endpoint.id, developerId: endpoint.developerId,
      eventId: event.eventId, eventType: event.type, test: event.test,
      state: "pending", body, payloadHash: hashOf(body),
      attemptCount: 0, attempts: [], nextAttemptAt: new Date(this.now()).toISOString(),
      lastStatusCode: null, lastErrorCode: null, deliveredAt: null,
      createdAt: new Date(this.now()).toISOString() };
    this.deliveries.set(id, delivery);
    return delivery;
  }
  emitEvent(actor, body = {}) {
    const a = this.#actor(actor, ["system", "super_admin"]);
    this.#body(body); this.#writable();
    if (!WEBHOOK_EVENTS.includes(body.type)) fail("INVALID_EVENT");
    const data = sanitizePayload(body.data ?? {});
    const eventId = body.eventId == null ? newId("evt_") : cleanText(body.eventId, 128);
    if (!eventId || !ID_RE.test(eventId)) fail("VALIDATION");
    const key = `${a.tenantId}\0${eventId}`;
    if (this.events.has(key)) {
      const prior = this.events.get(key);
      // একই ঘটনা দুবার: আগের পাঠানোই ফেরে, দ্বৈত তৈরি হয় না।
      return { eventId, type: prior.type, duplicate: true,
        deliveriesCreated: prior.deliveryIds.length,
        deliveryIds: [...prior.deliveryIds], skippedDisabled: prior.skippedDisabled };
    }
    const event = { eventId, tenantId: a.tenantId, type: body.type, data,
      test: false, createdAt: new Date(this.now()).toISOString(),
      deliveryIds: [], skippedDisabled: 0 };
    for (const e of this.endpoints.values()) {
      if (e.tenantId !== a.tenantId || !e.events.includes(body.type)) continue;
      if (e.state !== "active") { event.skippedDisabled += 1; continue; }
      event.deliveryIds.push(this.#createDelivery(e, event).id);
    }
    this.events.set(key, event);
    this.#audit(a.tenantId, a.actorId, "event.emit", eventId,
      `deliveries:${event.deliveryIds.length}`);
    return { eventId, type: body.type, duplicate: false,
      deliveriesCreated: event.deliveryIds.length,
      deliveryIds: [...event.deliveryIds], skippedDisabled: event.skippedDisabled };
  }
  async sendTestEvent(actor, endpointId) {
    const a = this.#actor(actor, ["developer"]); this.#writable();
    const e = this.#owned(a, endpointId);
    if (e.state !== "active") fail("ENDPOINT_DISABLED", 409);
    const cutoff = this.now() - 3600_000;
    e.testHits = e.testHits.filter((t) => t > cutoff);
    if (e.testHits.length >= this.maxTestPerHour) fail("RATE_LIMITED", 429);
    e.testHits.push(this.now());
    const event = { eventId: newId("evt_"), tenantId: a.tenantId, type: TEST_EVENT,
      data: { message: "webhook test" }, test: true,
      createdAt: new Date(this.now()).toISOString() };
    const delivery = this.#createDelivery(e, event);
    this.#audit(a.tenantId, a.actorId, "endpoint.test", e.id, "created");
    const result = await this.#attempt(delivery, { force: true });
    return { deliveryId: delivery.id, eventId: event.eventId, test: true,
      state: delivery.state, sent: result.sent, code: result.code ?? null,
      attemptCount: delivery.attemptCount };
  }
  #publicDelivery(d) {
    // ইতিহাসে পেলোডের মান নয়, শুধু হ্যাশ ও চেষ্টার খাতা।
    return { deliveryId: d.id, endpointId: d.endpointId, eventId: d.eventId,
      eventType: d.eventType, test: d.test, state: d.state,
      payloadHash: d.payloadHash, attemptCount: d.attemptCount,
      maxAttempts: RETRY_POLICY.maxAttempts,
      retryBackoffSec: [...RETRY_POLICY.backoffSec],
      nextAttemptAt: d.state === "pending" ? d.nextAttemptAt : null,
      lastStatusCode: d.lastStatusCode, lastErrorCode: d.lastErrorCode,
      deliveredAt: d.deliveredAt, createdAt: d.createdAt,
      attempts: d.attempts.map((x) => ({ ...x })) };
  }
  listDeliveries(actor, endpointId, { limit = 50 } = {}) {
    const a = this.#actor(actor, ["developer", "super_admin"]);
    const e = this.#owned(a, endpointId, { adminView: true });
    const cap = Number.isSafeInteger(limit) && limit >= 1 && limit <= 200 ? limit : 50;
    const rows = [...this.deliveries.values()]
      .filter((d) => d.endpointId === e.id && d.tenantId === a.tenantId)
      .sort((x, y) => y.createdAt.localeCompare(x.createdAt) || y.id.localeCompare(x.id));
    return { deliveries: rows.slice(0, cap).map((d) => this.#publicDelivery(d)),
      total: rows.length };
  }

  // একবার পাঠানোর চেষ্টা। পরিবহন অসংযুক্ত/গোপন অনুপস্থিত থাকলে
  // অপেক্ষমাণই থাকে ও চেষ্টা-সংখ্যা বাড়ে না — পাঠানো হয়নি বলে সৎ।
  async #attempt(delivery, { force = false } = {}) {
    const endpoint = this.endpoints.get(delivery.endpointId);
    if (!endpoint || delivery.state !== "pending")
      return { sent: false, code: "INVALID_STATE" };
    if (endpoint.state !== "active") return { sent: false, code: "ENDPOINT_DISABLED" };
    if (!force && Date.parse(delivery.nextAttemptAt) > this.now())
      return { sent: false, code: "NOT_DUE" };
    const record = (outcome, extra = {}) => {
      delivery.attempts.push({ attempt: delivery.attemptCount,
        at: new Date(this.now()).toISOString(), outcome, ...extra });
    };
    if (!this.transport) {
      delivery.lastErrorCode = "TRANSPORT_UNBOUND";
      record("not_sent_transport_unbound", { statusCode: null,
        errorCode: "TRANSPORT_UNBOUND", nextRetryAt: delivery.nextAttemptAt });
      return { sent: false, code: "TRANSPORT_UNBOUND" };
    }
    const secret = this.#secretFor(endpoint);
    if (!secret) {
      delivery.lastErrorCode = "SECRET_UNAVAILABLE";
      record("not_sent_secret_unavailable", { statusCode: null,
        errorCode: "SECRET_UNAVAILABLE", nextRetryAt: delivery.nextAttemptAt });
      return { sent: false, code: "SECRET_UNAVAILABLE" };
    }
    try {
      validateEndpointUrl(endpoint.url);
      await this.#checkResolved(endpoint.url);
    } catch (err) {
      // ঠিকানা এখন অভ্যন্তরীণে সমাধান হচ্ছে: পাঠানো বন্ধ, ঠিকানা নিষ্ক্রিয়।
      delivery.attemptCount += 1;
      delivery.state = "failed"; delivery.lastErrorCode = err.code ?? "SSRF_BLOCKED";
      record("ssrf_blocked", { statusCode: null,
        errorCode: delivery.lastErrorCode, nextRetryAt: null });
      this.#noteFailure(endpoint, "ssrf_blocked", true);
      return { sent: false, code: delivery.lastErrorCode };
    }
    const timestampSec = Math.floor(this.now() / 1000);
    const { header, body } = signWebhook(secret, delivery.body, timestampSec);
    delivery.attemptCount += 1;
    const started = this.now();
    let statusCode = null, errorCode = null;
    try {
      const res = await this.transport({
        url: endpoint.url, method: "POST", body, timeoutMs: 10000,
        endpointId: endpoint.id, deliveryId: delivery.id,
        headers: { "content-type": "application/json",
          "x-webhook-id": delivery.id, "x-webhook-event": delivery.eventType,
          "x-webhook-timestamp": String(timestampSec),
          "x-webhook-signature": header, "user-agent": "main-webhooks/1.0" },
      });
      if (res && Number.isSafeInteger(res.statusCode)
        && res.statusCode >= 100 && res.statusCode <= 599) statusCode = res.statusCode;
      else errorCode = "MALFORMED_RESPONSE";
    } catch (err) {
      // পরিবহনের ভুল-বার্তা খাতায় নয়, শুধু সাধারণ কোড।
      errorCode = err?.code === "ETIMEDOUT" || err?.name === "TimeoutError"
        ? "TIMEOUT" : "NETWORK_ERROR";
    }
    const durationMs = Math.max(0, this.now() - started);
    delivery.lastStatusCode = statusCode;
    if (statusCode !== null && statusCode >= 200 && statusCode < 300) {
      delivery.state = "delivered"; delivery.lastErrorCode = null;
      delivery.deliveredAt = new Date(this.now()).toISOString();
      endpoint.consecutiveFailures = 0;
      endpoint.lastDeliveredAt = delivery.deliveredAt;
      record("delivered", { statusCode, errorCode: null, durationMs,
        signatureTimestamp: timestampSec, nextRetryAt: null });
      return { sent: true, code: null };
    }
    // 3xx-ও ব্যর্থ: redirect অনুসরণ হয় না (SSRF পথ বন্ধ)।
    delivery.lastErrorCode = errorCode ?? `HTTP_${statusCode}`;
    endpoint.lastFailedAt = new Date(this.now()).toISOString();
    if (statusCode === 410) {
      delivery.state = "failed";
      record("failed", { statusCode, errorCode: delivery.lastErrorCode,
        durationMs, signatureTimestamp: timestampSec, nextRetryAt: null });
      this.#noteFailure(endpoint, "gone_410", true);
      return { sent: true, code: delivery.lastErrorCode };
    }
    if (delivery.attemptCount >= RETRY_POLICY.maxAttempts) {
      delivery.state = "failed";
      record("failed", { statusCode, errorCode: delivery.lastErrorCode,
        durationMs, signatureTimestamp: timestampSec, nextRetryAt: null });
      this.#noteFailure(endpoint, "auto_failures");
    } else {
      const waitSec = RETRY_POLICY.backoffSec[delivery.attemptCount - 1];
      delivery.nextAttemptAt = new Date(this.now() + waitSec * 1000).toISOString();
      record("failed", { statusCode, errorCode: delivery.lastErrorCode,
        durationMs, signatureTimestamp: timestampSec,
        nextRetryAt: delivery.nextAttemptAt });
    }
    return { sent: true, code: delivery.lastErrorCode };
  }
  #noteFailure(endpoint, reason, immediate = false) {
    endpoint.consecutiveFailures += 1;
    if (immediate || endpoint.consecutiveFailures >= this.disableAfterFailures) {
      endpoint.state = "disabled"; endpoint.disabledReason = reason;
      this.#audit(endpoint.tenantId, "system", "endpoint.auto_disable",
        endpoint.id, reason);
    }
  }
  // কর্মী-পথ: সময়-হওয়া অপেক্ষমাণ পাঠানো চালায়। হাতে আবার চেষ্টা
  // মালিক ডেভেলপারও করতে পারেন (force)।
  async attemptDelivery(actor, deliveryId, { force = false } = {}) {
    const a = this.#actor(actor, ["developer", "super_admin", "system"]);
    const d = this.deliveries.get(deliveryId);
    if (!d || d.tenantId !== a.tenantId
      || (a.role === "developer" && d.developerId !== a.actorId))
      fail("NOT_FOUND", 404);
    if (d.state !== "pending") fail("INVALID_STATE", 409);
    const endpoint = this.endpoints.get(d.endpointId);
    if (endpoint?.state !== "active") fail("ENDPOINT_DISABLED", 409);
    const result = await this.#attempt(d, { force });
    return { deliveryId: d.id, state: d.state, sent: result.sent,
      code: result.code ?? null, attemptCount: d.attemptCount,
      nextAttemptAt: d.state === "pending" ? d.nextAttemptAt : null };
  }
  async processDueDeliveries(actor, { limit = 50 } = {}) {
    const a = this.#actor(actor, ["system", "super_admin"]);
    const cap = Number.isSafeInteger(limit) && limit >= 1 && limit <= 500 ? limit : 50;
    const due = [...this.deliveries.values()]
      .filter((d) => d.tenantId === a.tenantId && d.state === "pending"
        && Date.parse(d.nextAttemptAt) <= this.now())
      .slice(0, cap);
    const counts = { considered: due.length, delivered: 0, failed: 0,
      stillPending: 0, notSent: 0 };
    for (const d of due) {
      const before = d.state;
      const result = await this.#attempt(d);
      if (!result.sent) counts.notSent += 1;
      if (d.state === "delivered") counts.delivered += 1;
      else if (d.state === "failed" && before === "pending") counts.failed += 1;
      else if (d.state === "pending") counts.stillPending += 1;
    }
    return counts;
  }

  auditTrail(actor) {
    const a = this.#actor(actor, ["super_admin"]);
    const rows = this.audit.filter((r) => r.tenantId === a.tenantId);
    return { audit: rows, total: rows.length, dropped: this.auditDropped,
      auditChain: false };
  }
  stats(actor) {
    const a = this.#actor(actor, ["super_admin"]);
    const eps = [...this.endpoints.values()].filter((e) => e.tenantId === a.tenantId);
    const dels = [...this.deliveries.values()].filter((d) => d.tenantId === a.tenantId);
    return { tenantId: a.tenantId,
      activeEndpoints: eps.filter((e) => e.state === "active").length,
      disabledEndpoints: eps.filter((e) => e.state === "disabled").length,
      pendingDeliveries: dels.filter((d) => d.state === "pending").length,
      deliveredDeliveries: dels.filter((d) => d.state === "delivered").length,
      failedDeliveries: dels.filter((d) => d.state === "failed").length,
      transportBound: Boolean(this.transport),
      customers: 0, revenue: 0, pilot: 0 };
  }
}
