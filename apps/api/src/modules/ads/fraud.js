import { createHash } from "node:crypto";
import { fail } from "./errors.js";

/**
 * Event integrity: idempotency, dedupe windows and velocity limits.
 * Viewer/IP keys are stored only as SHA-256 hashes — raw identifiers never
 * persist and are never returned. These checks flag events as invalid;
 * flagged events are still recorded (honestly, with the reason) but are
 * never billable and never counted as valid impressions/clicks.
 */
export function hashKey(value, field) {
  if (typeof value !== "string" || value.trim().length < 8 || value.length > 256) {
    fail("VALIDATION", `${field} must be an opaque string of 8-256 characters`);
  }
  return createHash("sha256").update(value).digest("hex");
}

export const DEFAULT_FRAUD_CONFIG = Object.freeze({
  impressionDedupeMs: 30_000,       // same viewer+ad impression inside window = duplicate
  clickDedupeMs: 60_000,            // same viewer+ad click inside window = duplicate
  clickImpressionWindowMs: 30 * 60_000, // click must follow a valid impression within this
  maxClicksPerViewerPerAdvertiserPerMinute: 10,
  maxImpressionsPerViewerPerAdvertiserPerMinute: 60,
  maxClicksPerIpPerAdvertiserPerMinute: 30,
  maxImpressionsPerIpPerAdvertiserPerMinute: 300,
});

export function validateFraudConfig(input = {}) {
  const cfg = { ...DEFAULT_FRAUD_CONFIG };
  for (const [k, v] of Object.entries(input)) {
    if (!(k in DEFAULT_FRAUD_CONFIG)) fail("VALIDATION", `unknown fraud config key: ${k}`);
    if (!Number.isSafeInteger(v) || v < 1) fail("VALIDATION", `fraud config ${k} must be a positive integer`);
    cfg[k] = v;
  }
  return Object.freeze(cfg);
}

/** Count timestamps (ms) inside (nowMs-windowMs, nowMs]. */
export function countInWindow(timestampsMs, nowMs, windowMs) {
  let n = 0;
  for (const t of timestampsMs) if (t > nowMs - windowMs && t <= nowMs) n += 1;
  return n;
}
