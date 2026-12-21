import { NotificationError } from "./errors.js";

/**
 * Mail honest-state presentation + outbox read model (steps 76-80).
 *
 * The delivery state machine lives in service.js; this file is the
 * single place that turns a stored email delivery into words a user
 * or admin may see, so no flow can invent its own "sent" claim:
 *
 *  - Only `delivered` (provider receipt) may be worded as delivered.
 *    `sent` is worded as "the provider accepted it", nothing more.
 *  - queued / sending / no_provider / suppressed / failed /
 *    cancelled are all worded as NOT sent, each with its real reason.
 *  - A row that claims sent/delivered/bounced without the evidence
 *    (providerMessageId, and sentAt/deliveredAt) is downgraded to
 *    displayState "unknown" with inconsistent:true — the screen
 *    never repeats a claim the stored evidence does not support.
 *  - Nothing secret is presented: no subject/body/vars (OTP codes,
 *    reset links), recipient masked, providerMessageId masked to
 *    its last 4 chars, raw lastError never shown (only a safe
 *    reason class; unrecognised failures stay honestly "unknown").
 */

export const MAIL_STATUSES = Object.freeze([
  "queued", "sending", "sent", "delivered", "bounced",
  "suppressed", "no_provider", "failed", "cancelled",
]);

const LABELS = Object.freeze({
  queued: { bn: "সারিতে আছে, এখনো পাঠানো হয়নি", en: "Queued, not sent yet" },
  sending: { bn: "পাঠানোর চেষ্টা চলছে, এখনো পাঠানো হয়নি", en: "Sending in progress, not sent yet" },
  no_provider: { bn: "মেইল সরবরাহকারী যুক্ত নেই, মেইলটি পাঠানো হয়নি", en: "No mail provider is configured; this mail was NOT sent" },
  suppressed: { bn: "পছন্দ অনুযায়ী মেইল বন্ধ, পাঠানো হয়নি", en: "Suppressed by preferences; not sent" },
  failed: { bn: "মেইল পাঠানো ব্যর্থ হয়েছে", en: "Mail sending failed" },
  cancelled: { bn: "মেইল বাতিল করা হয়েছে, পাঠানো হয়নি", en: "Mail cancelled; not sent" },
  sent: { bn: "সরবরাহকারী মেইলটি গ্রহণ করেছে; পৌঁছেছে কিনা এখনো নিশ্চিত নয়", en: "The provider accepted the mail; delivery is not confirmed yet" },
  delivered: { bn: "মেইল পৌঁছেছে (সরবরাহকারীর রসিদ অনুযায়ী)", en: "Mail delivered (per provider receipt)" },
  bounced: { bn: "মেইল ফেরত এসেছে (সরবরাহকারীর রসিদ অনুযায়ী)", en: "Mail bounced (per provider receipt)" },
  unknown: { bn: "মেইলের অবস্থা নিশ্চিত করা যাচ্ছে না", en: "Mail status cannot be confirmed" },
});

const REASON_LABELS = Object.freeze({
  no_provider_configured: { bn: "সরবরাহকারী যুক্ত নেই", en: "no provider configured" },
  missing_destination: { bn: "গ্রাহকের ঠিকানা দেওয়া হয়নি", en: "recipient address missing" },
  channel_opt_out: { bn: "ইমেইল চ্যানেল বন্ধ করা", en: "email channel opted out" },
  category_opt_out: { bn: "এই ধরনের মেইল বন্ধ করা", en: "this mail category opted out" },
  quiet_hours: { bn: "নীরব সময়ের জন্য অপেক্ষমাণ", en: "waiting for quiet hours to end" },
  retry_scheduled: { bn: "ব্যর্থ চেষ্টার পর পুনঃচেষ্টা নির্ধারিত", en: "retry scheduled after a failed attempt" },
  attempts_exhausted: { bn: "সব চেষ্টা শেষ", en: "all attempts exhausted" },
  permanent_failure: { bn: "স্থায়ী ব্যর্থতা", en: "permanent failure" },
  cancelled_by_caller: { bn: "ডাকদাতা বাতিল করেছেন", en: "cancelled by caller" },
  recovered_stuck_sending: { bn: "আটকে থাকা পাঠ-চেষ্টা সারিতে ফেরানো হয়েছে", en: "stuck sending attempt returned to the queue" },
  unknown: { bn: "কারণ নথিভুক্ত হয়নি", en: "reason not recorded" },
});

/** Evidence check: may this row's stored status be repeated as-is? */
export function mailEvidenceProblems(delivery) {
  const problems = [];
  if (!delivery || typeof delivery !== "object") return ["missing_delivery"];
  if (!MAIL_STATUSES.includes(delivery.status)) problems.push("unknown_status");
  const needsProviderId = ["sent", "delivered", "bounced"].includes(delivery.status);
  if (needsProviderId && !delivery.providerMessageId)
    problems.push("missing_provider_message_id");
  if (delivery.status === "sent" && !delivery.sentAt) problems.push("missing_sent_at");
  if (delivery.status === "delivered" && !delivery.deliveredAt)
    problems.push("missing_delivered_at");
  if (["queued", "sending", "no_provider", "suppressed", "cancelled"]
      .includes(delivery.status) && delivery.deliveredAt)
    problems.push("delivered_at_before_delivery");
  if (["queued", "no_provider", "suppressed", "cancelled"]
      .includes(delivery.status) && delivery.sentAt)
    problems.push("sent_at_before_sending");
  return problems;
}

export function displayStateOf(delivery) {
  return mailEvidenceProblems(delivery).length ? "unknown" : delivery.status;
}

export function maskRecipient(destination) {
  if (typeof destination !== "string" || !destination.includes("@")) return null;
  const [local, domain] = destination.split("@");
  if (!local || !domain) return null;
  return `${local.slice(0, 1)}***@${domain}`;
}

function maskProviderMessageId(id) {
  if (typeof id !== "string" || !id) return null;
  return id.length <= 4 ? "****" : `…${id.slice(-4)}`;
}

/**
 * Safe failure class from stored reason/lastError. Raw error text is
 * never returned: a provider error can echo the recipient or other
 * internals. Unrecognised text stays honestly "unknown".
 */
export function safeErrorClass(delivery) {
  if (!delivery?.lastError && !delivery?.reason) return null;
  const text = String(delivery.lastError ?? "").toLowerCase();
  if (delivery.reason === "missing_destination" || text.includes("destination"))
    return "invalid_destination";
  if (text.includes("without a providermessageid")
      || text.includes("without a message id")) return "provider_bad_response";
  if (text.includes("no_provider") || text.includes("no email provider is configured"))
    return "no_provider";
  if (text.includes("timeout") || text.includes("timed out")) return "provider_timeout";
  if (/\b(550|551|553|554)\b/.test(text) || text.includes("rejected"))
    return "provider_rejected";
  if (text.includes("auth") || text.includes("credential")) return "provider_auth";
  if (text.includes("econn") || text.includes("enotfound")
      || text.includes("connection")) return "provider_unreachable";
  return "unknown";
}

function checkLocale(locale) {
  if (!["bn", "en"].includes(locale))
    throw new NotificationError("INVALID_LOCALE", "locale must be bn or en");
  return locale;
}

/** One email delivery -> admin-safe row. No body/subject/vars/secrets. */
export function presentMailDelivery(delivery, notification = null, { locale = "bn" } = {}) {
  checkLocale(locale);
  const problems = mailEvidenceProblems(delivery);
  const displayState = problems.length ? "unknown" : delivery.status;
  const reason = delivery.reason && REASON_LABELS[delivery.reason]
    ? delivery.reason : (delivery.reason ? "unknown" : null);
  return {
    deliveryId: delivery.id,
    notificationId: delivery.notificationId,
    tenantId: delivery.tenantId,
    templateId: notification?.templateId ?? null,
    category: notification?.category ?? null,
    recipient: maskRecipient(delivery.destination),
    status: delivery.status,
    displayState,
    inconsistent: problems.length > 0,
    evidenceProblems: problems,
    label: LABELS[displayState][locale],
    reason,
    reasonLabel: reason ? REASON_LABELS[reason][locale] : null,
    errorClass: safeErrorClass(delivery),
    attempts: delivery.attempts ?? 0,
    nextAttemptAt: delivery.nextAttemptAt ?? null,
    provider: delivery.provider ?? null,
    providerMessageIdMasked: maskProviderMessageId(delivery.providerMessageId),
    sentAt: delivery.sentAt ?? null,
    deliveredAt: delivery.deliveredAt ?? null,
    createdAt: delivery.createdAt ?? null,
    updatedAt: delivery.updatedAt ?? null,
  };
}

/**
 * Recipient-facing notice for flows like OTP / password reset.
 * This is the ONLY wording such a flow may show about mail: anything
 * short of a provider receipt says the mail has not (yet) arrived,
 * and no_provider/failed say plainly it was not sent.
 */
export function mailUserNotice(delivery, { locale = "bn" } = {}) {
  checkLocale(locale);
  const state = displayStateOf(delivery);
  return {
    state,
    sent: state === "sent" || state === "delivered",
    delivered: state === "delivered",
    message: LABELS[state][locale],
  };
}

/**
 * Provider honest state. `proof` may only be supplied from real
 * evidence (provider acceptance / SMTP verify) by the caller;
 * configured alone is never "working".
 */
export function presentProviderState({
  describe = null, providerConfigured = false, killSwitch = false, proof = null,
} = {}, { locale = "bn" } = {}) {
  checkLocale(locale);
  const t = (bn, en) => (locale === "bn" ? bn : en);
  let state;
  if (!providerConfigured && describe?.state !== "configured_unverified")
    state = "not_configured";
  else if (proof?.at && ["provider_acceptance", "smtp_verify"].includes(proof.evidence))
    state = "proven";
  else state = "configured_unverified";
  const warnings = [];
  if (state === "not_configured")
    warnings.push(t(
      "মেইল সরবরাহকারী যুক্ত নেই — কোনো মেইল পাঠানো হচ্ছে না; সারির মেইল no_provider অবস্থায় থাকবে।",
      "No mail provider is configured — no mail is being sent; queued mail stays in no_provider."));
  if (state === "configured_unverified")
    warnings.push(t(
      "মেইল সরবরাহকারী সেট করা আছে কিন্তু এখনো প্রমাণিত নয় — আসল মেইল গৃহীত না হওয়া পর্যন্ত চালু ধরা যাবে না।",
      "A mail provider is configured but not yet proven — do not treat mail as working until a real send is accepted."));
  if (killSwitch)
    warnings.push(t(
      "মেইল পাঠানো বন্ধ রাখা হয়েছে (kill-switch) — সারির মেইল পাঠানো হয়নি, অপেক্ষমাণ আছে।",
      "Mail dispatch is held (kill-switch) — queued mail has NOT been sent."));
  return {
    state,
    provider: describe?.provider ?? null,
    killSwitch: Boolean(killSwitch),
    proof: state === "proven" ? { at: proof.at, evidence: proof.evidence } : null,
    warnings,
  };
}

/**
 * Outbox summary over email deliveries in scope: zero-filled counts
 * for every status (so a missing status is visibly 0, never hidden),
 * backlog size and the age of the oldest queued mail.
 */
export function summarizeMailOutbox(deliveries, { now = new Date() } = {}) {
  const byStatus = Object.fromEntries(MAIL_STATUSES.map((s) => [s, 0]));
  let inconsistent = 0;
  let oldestQueuedAt = null;
  for (const d of deliveries) {
    if (MAIL_STATUSES.includes(d.status)) byStatus[d.status]++;
    if (mailEvidenceProblems(d).length) inconsistent++;
    if (d.status === "queued" && d.createdAt
        && (!oldestQueuedAt || d.createdAt < oldestQueuedAt))
      oldestQueuedAt = d.createdAt;
  }
  const backlog = byStatus.queued + byStatus.sending + byStatus.no_provider;
  return {
    total: deliveries.length,
    byStatus,
    backlog,
    inconsistent,
    oldestQueuedAt,
    oldestQueuedAgeSeconds: oldestQueuedAt
      ? Math.max(0, Math.floor((now - new Date(oldestQueuedAt)) / 1000)) : null,
  };
}

export function emptyOutboxMessage(locale = "bn") {
  checkLocale(locale);
  return locale === "bn"
    ? "এই পরিধিতে কোনো মেইল নেই।"
    : "There is no mail in this scope.";
}

/**
 * Recover deliveries stuck in `sending` (process died mid-attempt).
 * Without this the outbox would claim "sending" forever. Only rows
 * untouched for longer than `olderThanMs` (well past the provider
 * timeout) move back to queued; the provider idempotency key is the
 * deliveryId, so a provider that honours it will not mail twice.
 * Mutates the given delivery objects (the store's own rows).
 */
export function recoverStuckSending(deliveries, {
  olderThanMs = 15 * 60 * 1000, now = new Date(),
} = {}) {
  if (!Number.isFinite(olderThanMs) || olderThanMs < 60_000)
    throw new NotificationError("INVALID_REQUEST",
      "olderThanMs must be at least 60000 (past any provider timeout)");
  let recovered = 0;
  for (const d of deliveries) {
    if (d.channel !== "email" || d.status !== "sending") continue;
    const touched = new Date(d.updatedAt ?? d.createdAt);
    if (Number.isNaN(touched.getTime()) || now - touched < olderThanMs) continue;
    d.status = "queued";
    d.reason = "recovered_stuck_sending";
    d.nextAttemptAt = now.toISOString();
    d.updatedAt = now.toISOString();
    recovered++;
  }
  return recovered;
}
