// ধাপ ৫৬২–৫৬৪: SDK ক্লায়েন্ট আবরণ। চাবি শুধু Authorization শিরোনামে
// যায়; লগ/ত্রুটিতে কখনো নয়। পুনঃচেষ্টা শুধু পাঠ-অনুরোধে (GET),
// লেখার অনুরোধ নিজে থেকে আবার পাঠানো হয় না।
import { createHmac, timingSafeEqual } from "node:crypto";
import { SdkError, errorMessages } from "./errors.js";
import { SDK_VERSION, checkCompatibility, redactForLog } from "./service.js";

export function assertBaseUrl(baseUrl) {
  let u;
  try { u = new URL(baseUrl); } catch { throw new SdkError("INSECURE_BASE_URL"); }
  const local = ["localhost", "127.0.0.1", "::1"].includes(u.hostname);
  if (u.protocol !== "https:" && !(local && u.protocol === "http:"))
    throw new SdkError("INSECURE_BASE_URL");
  if (u.username || u.password) throw new SdkError("INSECURE_BASE_URL");
  return u.toString().replace(/\/$/, "");
}

// স্থানীয় পরীক্ষার অনুকরণ: আসল নেটওয়ার্ক ছাড়াই চুক্তি যাচাই।
// অনুকরণের ফল কখনো আসল সাফল্য বলে দাবি করা হয় না (mock: true)।
export function createMockTransport(routes = {}) {
  const calls = [];
  const transport = async ({ method, path, headers, body }) => {
    calls.push({ method, path, hasAuth: Boolean(headers?.Authorization), body: body ?? null });
    const handler = routes[`${method} ${path}`];
    if (!handler) return { status: 404, headers: {},
      json: { error: { code: "NOT_FOUND", messages: errorMessages("NOT_FOUND") } } };
    const out = typeof handler === "function" ? await handler({ headers, body }) : handler;
    return { status: out.status ?? 200, headers: out.headers ?? {}, json: out.json ?? out };
  };
  transport.calls = calls; transport.mock = true;
  return transport;
}

export function createSdkClient({ baseUrl, apiKey, tenantId, locale = "bn",
  transport = null, maxRetries = 2, sleep = () => Promise.resolve() } = {}) {
  const base = assertBaseUrl(baseUrl);
  if (typeof apiKey !== "string" || !apiKey.startsWith("main_sdk_") || apiKey.length > 200)
    throw new SdkError("INVALID_KEY", 401);
  if (typeof tenantId !== "string" || !tenantId) throw new SdkError("VALIDATION");
  if (!Number.isSafeInteger(maxRetries) || maxRetries < 0 || maxRetries > 3)
    throw new SdkError("VALIDATION");
  const send = transport ?? (async ({ method, path, headers, body }) => {
    let res;
    try {
      res = await fetch(base + path, { method, headers,
        body: body == null ? undefined : JSON.stringify(body) });
    } catch { throw new SdkError("NETWORK", 502); }
    let json = null;
    try { json = await res.json(); } catch { /* অর্ধেক উত্তর নিচে ধরা পড়ে */ }
    return { status: res.status,
      headers: Object.fromEntries(res.headers.entries()), json };
  });

  async function request(method, path, body = null, { idempotencyKey = null } = {}) {
    const headers = { Authorization: `Bearer ${apiKey}`, "X-Tenant-Id": tenantId,
      "X-SDK-Version": SDK_VERSION, "Accept-Language": locale === "en" ? "en" : "bn",
      "Content-Type": "application/json" };
    if (idempotencyKey) headers["Idempotency-Key"] = String(idempotencyKey).slice(0, 128);
    const attempts = method === "GET" ? maxRetries + 1 : 1;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      let out;
      try { out = await send({ method, path, headers, body }); }
      catch (e) {
        if (attempt < attempts) { await sleep(0); continue; }
        throw e instanceof SdkError ? e : new SdkError("NETWORK", 502);
      }
      const serverVersion = out.headers?.["x-sdk-version"] ?? out.headers?.["X-SDK-Version"];
      if (serverVersion && !checkCompatibility(SDK_VERSION, serverVersion).ok)
        throw new SdkError("VERSION_INCOMPATIBLE", 409);
      if ((out.status === 429 || out.status >= 500) && attempt < attempts) {
        await sleep(0); continue;
      }
      if (out.json == null || typeof out.json !== "object")
        throw new SdkError("MALFORMED_RESPONSE", 502);
      if (out.status >= 200 && out.status < 300) return redactForLog(out.json, [apiKey]);
      const code = typeof out.json.error?.code === "string" ? out.json.error.code : "VALIDATION";
      const err = new SdkError(/^[A-Z][A-Z0-9_]{1,60}$/.test(code) ? code : "VALIDATION", out.status);
      err.messages = errorMessages(err.code);
      err.details = redactForLog(out.json.error?.details ?? null, [apiKey]);
      throw err;
    }
    throw new SdkError("NETWORK", 502);
  }
  return Object.freeze({
    version: SDK_VERSION,
    whoami: () => request("GET", "/api/developer/sdk/whoami"),
    siteInfo: () => request("GET", "/api/developer/sdk/site"),
    readContent: (contentId) => {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(contentId ?? ""))
        return Promise.reject(new SdkError("VALIDATION"));
      return request("GET", `/api/developer/sdk/content/${encodeURIComponent(contentId)}`);
    },
    invokeCapability: (name, payload = {}, opts = {}) => {
      if (!/^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)+$/.test(name ?? ""))
        return Promise.reject(new SdkError("VALIDATION"));
      return request("POST", `/api/developer/sdk/capabilities/${encodeURIComponent(name)}`,
        payload, opts);
    },
  });
}

// ওয়েবহুক যাচাই: দুর্বল গোপন তথ্য, পুরোনো বার্তা (পুনঃপ্রেরণ) ও
// বদলানো দেহ — তিনটিই প্রত্যাখ্যান। গোপন তথ্য লগে যায় না।
export const MIN_WEBHOOK_SECRET = 32;
export function verifySdkWebhook(secret, body, header, { nowSec, toleranceSec = 300 } = {}) {
  if (typeof secret !== "string" || secret.length < MIN_WEBHOOK_SECRET
    || /^(.)\1+$/.test(secret)) return { ok: false, reason: "weak_secret" };
  if (!Number.isSafeInteger(nowSec) || !Number.isFinite(toleranceSec)
    || toleranceSec < 0 || toleranceSec > 900) return { ok: false, reason: "bad_input" };
  const parts = {};
  for (const p of String(header ?? "").split(",")) {
    const i = p.indexOf("=");
    if (i <= 0) return { ok: false, reason: "malformed" };
    const k = p.slice(0, i).trim();
    if (k in parts) return { ok: false, reason: "malformed" };
    parts[k] = p.slice(i + 1).trim();
  }
  if (!/^\d+$/.test(parts.t ?? "") || !/^[0-9a-f]{64}$/i.test(parts.v1 ?? ""))
    return { ok: false, reason: "malformed" };
  const t = Number(parts.t);
  if (!Number.isSafeInteger(t) || Math.abs(nowSec - t) > toleranceSec)
    return { ok: false, reason: "stale" };
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const expected = createHmac("sha256", secret).update(`${t}.${raw}`).digest();
  const given = Buffer.from(parts.v1, "hex");
  if (given.length !== expected.length || !timingSafeEqual(given, expected))
    return { ok: false, reason: "mismatch" };
  return { ok: true };
}
export function signSdkWebhook(secret, body, timestampSec) {
  if (typeof secret !== "string" || secret.length < MIN_WEBHOOK_SECRET
    || /^(.)\1+$/.test(secret)) throw new SdkError("WEAK_SECRET");
  if (!Number.isSafeInteger(timestampSec) || timestampSec <= 0)
    throw new SdkError("VALIDATION");
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const sig = createHmac("sha256", secret).update(`${timestampSec}.${raw}`).digest("hex");
  return { header: `t=${timestampSec},v1=${sig}`, body: raw };
}
