import { createHmac, timingSafeEqual } from "node:crypto";
export function signWebhook(secret, payload, timestampSec = Math.floor(Date.now() / 1000)) {
  const body = typeof payload === "string" ? payload : JSON.stringify(payload);
  const sig = createHmac("sha256", secret).update(`${timestampSec}.${body}`).digest("hex");
  return { header: `t=${timestampSec},v1=${sig}`, body };
}
export function verifyWebhook(secret, payload, header, { toleranceSec = 300, nowSec = Math.floor(Date.now() / 1000) } = {}) {
  const body = typeof payload === "string" ? payload : JSON.stringify(payload);
  const parts = Object.fromEntries(String(header ?? "").split(",").map((p) => p.split("=", 2)));
  const t = Number(parts.t);
  if (!Number.isFinite(t) || !parts.v1) return { ok: false, reason: "malformed" };
  if (Math.abs(nowSec - t) > toleranceSec) return { ok: false, reason: "stale" };
  const expected = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  const a = Buffer.from(expected), b = Buffer.from(parts.v1);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: "mismatch" };
  return { ok: true };
}
