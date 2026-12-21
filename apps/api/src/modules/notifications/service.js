import { createHash, randomUUID } from "node:crypto";
import { NotificationError } from "./errors.js";
import { createDefaultTemplates, CRITICAL_CATEGORIES } from "./templates.js";
import {
  CHANNELS, defaultPreferences, validatePreferences,
  isQuietTime, quietHoursEnd,
} from "./preferences.js";
import { validateDestination } from "./providers.js";
import {
  requireId, optionalKey, validateVars, validateDestinations,
  validatePriority, validateAction, validateLimit,
  encodeCursor, decodeCursor, maskDestination, redactVars,
} from "./validation.js";
import { createRetryPolicy } from "./retry.js";
import { MemoryStore } from "./store.js";

/**
 * Notification / mail queue.
 *
 * Delivery state machine (per channel):
 *   queued -> sending -> sent -> delivered | bounced   (receipt only)
 *   queued -> suppressed     (preference opt-out, recorded honestly)
 *   queued -> no_provider    (no adapter configured; NOT sent, requeueable)
 *   queued -> failed         (permanent error / missing destination)
 *   sending -> queued        (retryable error, backoff via nextAttemptAt)
 *   sending -> failed        (attempts exhausted = dead letter)
 *   queued|no_provider -> cancelled
 *   in_app: queued -> delivered, only after the inbox write succeeds
 *           (the inbox store is the system of record, so that IS delivery).
 *
 * "delivered" for email/sms/push is set ONLY by recordReceipt() with a
 * matching providerMessageId. Provider acceptance is "sent", nothing more.
 *
 * Idempotency and dedupe keys are scoped tenant+principal+operation
 * (SEC-17, Wave 15). Principal is the sending account when the caller
 * names one (`senderId`, forced from the session by the HTTP layer),
 * otherwise the recipient account (system enqueues: OTP, receipts —
 * a retry of the same system message to the same user dedupes).
 * Another sender/recipient reusing a key gets neither a replay of
 * someone else's notification nor a conflict oracle, and a dedupe
 * key can no longer suppress a different user's notification.
 */
export const DELIVERY_STATUSES = Object.freeze([
  "queued", "sending", "sent", "delivered", "bounced",
  "suppressed", "no_provider", "failed", "cancelled",
]);
const TERMINAL = new Set(["delivered", "bounced", "suppressed", "failed", "cancelled"]);

function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  return `{${Object.keys(value).sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
}
const payloadHash = (v) => createHash("sha256").update(stableStringify(v)).digest("hex");

export class NotificationService {
  constructor({
    store = new MemoryStore(),
    templates = createDefaultTemplates(),
    providers = {},               // { email, sms, push } adapters; absent = no provider
    retryPolicy = createRetryPolicy(),
    dedupeWindowMs = 10 * 60 * 1000,
    providerTimeoutMs = 15000,
    clock = () => new Date(),
    random = Math.random,
    idGen = randomUUID,
  } = {}) {
    this.store = store;
    this.templates = templates;
    this.providers = { ...providers };
    this.retryPolicy = retryPolicy;
    this.dedupeWindowMs = dedupeWindowMs;
    this.providerTimeoutMs = providerTimeoutMs;
    this.clock = clock;
    this.random = random;
    this.idGen = idGen;
    this.killSwitch = { global: false, channels: Object.fromEntries(CHANNELS.map((c) => [c, false])) };
  }

  // ---- kill-switch ------------------------------------------------------
  /** Stop dispatch (globally or per channel). Queued work is kept, not
   *  dropped and not fake-sent; it resumes when the switch is released. */
  setKillSwitch({ channel = null, enabled }) {
    if (typeof enabled !== "boolean")
      throw new NotificationError("INVALID_REQUEST", "enabled must be boolean");
    if (channel === null) this.killSwitch.global = enabled;
    else if (CHANNELS.includes(channel)) this.killSwitch.channels[channel] = enabled;
    else throw new NotificationError("INVALID_REQUEST", `unknown channel: ${channel}`);
    return structuredClone(this.killSwitch);
  }
  isKilled(channel) {
    return this.killSwitch.global || this.killSwitch.channels[channel] === true;
  }
  /** Configure/replace a provider adapter at runtime (e.g. after ops
   *  adds credentials). Pair with requeueNoProvider(). */
  setProvider(channel, adapter) {
    if (!["email", "sms", "push"].includes(channel))
      throw new NotificationError("INVALID_REQUEST", `no external provider for channel: ${channel}`);
    if (adapter !== null && typeof adapter?.send !== "function")
      throw new NotificationError("INVALID_REQUEST", "adapter must expose send()");
    if (adapter === null) delete this.providers[channel];
    else this.providers[channel] = adapter;
  }

  // ---- preferences ------------------------------------------------------
  // JSON scope, never `${tenantId}:${userId}`: separator characters
  // in an id must not forge another tenant/user preference row.
  #prefsKey(tenantId, userId) { return JSON.stringify([tenantId, userId]); }
  getPreferences(tenantId, userId) {
    requireId(tenantId, "tenantId"); requireId(userId, "userId");
    return structuredClone(
      this.store.preferences.get(this.#prefsKey(tenantId, userId)) ?? defaultPreferences());
  }
  setPreferences(tenantId, userId, input) {
    requireId(tenantId, "tenantId"); requireId(userId, "userId");
    const next = validatePreferences(input, this.getPreferences(tenantId, userId));
    this.store.preferences.set(this.#prefsKey(tenantId, userId), next);
    return structuredClone(next);
  }

  // ---- enqueue ----------------------------------------------------------
  enqueue({
    tenantId, userId, senderId = null, templateId, vars = {}, channels = ["in_app"],
    locale = null, category = null, destinations = {},
    idempotencyKey = null, dedupeKey = null,
    priority = 0, scheduledFor = null, action = null,
  } = {}) {
    requireId(tenantId, "tenantId"); requireId(userId, "userId");
    requireId(templateId, "templateId");
    if (senderId !== null) requireId(senderId, "senderId");
    vars = validateVars(vars);
    destinations = validateDestinations(destinations);
    idempotencyKey = optionalKey(idempotencyKey, "idempotencyKey");
    dedupeKey = optionalKey(dedupeKey, "dedupeKey");
    const safeAction = validateAction(action);
    if (!Array.isArray(channels) || channels.length === 0)
      throw new NotificationError("INVALID_REQUEST", "channels must be a non-empty array");
    const uniqueChannels = [...new Set(channels)];
    for (const c of uniqueChannels)
      if (!CHANNELS.includes(c))
        throw new NotificationError("INVALID_REQUEST", `unknown channel: ${c}`);
    validatePriority(priority);

    const prefs = this.getPreferences(tenantId, userId);
    const effectiveLocale = locale ?? prefs.locale;
    const rendered = this.templates.render(templateId, effectiveLocale, vars);
    // Category is the template's, never the caller's: relabelling a
    // learning/marketing message "security" would bypass opt-out
    // and quiet hours. A mismatched caller value is a loud error.
    const effectiveCategory = rendered.category;
    if (category !== null && category !== effectiveCategory)
      throw new NotificationError("INVALID_REQUEST",
        `category is fixed by the template (${effectiveCategory}), not the caller`);
    const critical = CRITICAL_CATEGORIES.includes(effectiveCategory);

    const now = this.clock();
    let dueAt = scheduledFor ? new Date(scheduledFor) : now;
    if (Number.isNaN(dueAt.getTime()))
      throw new NotificationError("INVALID_REQUEST", "scheduledFor must be a valid date");
    if (dueAt.getTime() > now.getTime() + 366 * 86400000)
      throw new NotificationError("INVALID_REQUEST",
        "scheduledFor may be at most 366 days ahead");
    const hash = payloadHash({ tenantId, userId, senderId, templateId, vars, channels: uniqueChannels,
      locale: effectiveLocale, category: effectiveCategory, destinations,
      action: safeAction });
    // SEC-17 scope key, JSON-encoded so no component can forge
    // another scope with separator characters.
    const principal = `account:${senderId ?? userId}`;
    const scopeKey = (op, key) => JSON.stringify([tenantId, principal, op, key]);

    // Idempotency: same scope + same key + same payload replays the
    // original; same scope + key + different payload is a caller bug,
    // surfaced loudly. A different principal never sees either.
    if (idempotencyKey) {
      const prior = this.store.idempotency.get(scopeKey("notification.enqueue", idempotencyKey));
      if (prior) {
        if (prior.payloadHash !== hash)
          throw new NotificationError("IDEMPOTENCY_CONFLICT",
            "idempotencyKey was already used with a different payload");
        return { ...this.#view(prior.notificationId), duplicate: true };
      }
    }
    // Dedupe: same dedupeKey inside the window suppresses a repeat
    // (e.g. double-tapped "resend" with fresh idempotency keys).
    if (dedupeKey) {
      const prior = this.store.dedupe.get(scopeKey("notification.dedupe", dedupeKey));
      if (prior && now.getTime() - prior.at < this.dedupeWindowMs)
        return { ...this.#view(prior.notificationId), deduped: true };
    }

    const notification = {
      id: this.idGen(), tenantId, userId, senderId, templateId,
      category: effectiveCategory, locale: effectiveLocale,
      vars: structuredClone(vars), rendered,
      ...(safeAction ? { action: safeAction } : {}),
      idempotencyKey, dedupeKey, priority, createdAt: now.toISOString(),
    };
    this.store.notifications.set(notification.id, notification);
    if (idempotencyKey)
      this.store.idempotency.set(scopeKey("notification.enqueue", idempotencyKey),
        { notificationId: notification.id, payloadHash: hash });
    if (dedupeKey)
      this.store.dedupe.set(scopeKey("notification.dedupe", dedupeKey),
        { notificationId: notification.id, at: now.getTime() });

    const deferredByQuiet = !critical && isQuietTime(prefs.quietHours, dueAt);
    if (deferredByQuiet) dueAt = quietHoursEnd(prefs.quietHours, dueAt);

    for (const channel of uniqueChannels) {
      const delivery = {
        id: this.idGen(), notificationId: notification.id, tenantId, userId,
        channel, status: "queued", reason: null,
        destination: channel === "in_app" ? userId : (destinations[channel] ?? null),
        attempts: 0, nextAttemptAt: dueAt.toISOString(),
        provider: null, providerMessageId: null,
        sentAt: null, deliveredAt: null, readAt: null, lastError: null,
        createdAt: now.toISOString(), updatedAt: now.toISOString(),
      };
      if (!critical && (prefs.channels[channel] === false
          || prefs.categories[effectiveCategory] === false)) {
        delivery.status = "suppressed";
        delivery.reason = prefs.channels[channel] === false
          ? "channel_opt_out" : "category_opt_out";
      } else if (channel !== "in_app" && !delivery.destination) {
        delivery.status = "failed";
        delivery.reason = "missing_destination";
        delivery.lastError = `no ${channel} destination supplied`;
      } else if (deferredByQuiet) {
        delivery.reason = "quiet_hours";
      }
      this.store.deliveries.set(delivery.id, delivery);
    }
    return { ...this.#view(notification.id), duplicate: false, deduped: false };
  }

  #view(notificationId) {
    const notification = this.store.notifications.get(notificationId);
    if (!notification)
      throw new NotificationError("NOT_FOUND", `unknown notification: ${notificationId}`);
    // Views leave the service (sender/moderator screens): secret
    // template vars (OTP code, reset link) and raw destinations
    // (email/phone/push token) are redacted/masked here. The
    // stored record is untouched; dispatch uses it directly.
    const view = structuredClone(notification);
    view.vars = redactVars(view.vars);
    if (view.rendered && notification.category === "security") {
      // Rendered security text embeds the secret itself.
      view.rendered = { ...view.rendered, subject: view.rendered.subject,
        body: "[redacted]", bodyHtml: "[redacted]", sms: "[redacted]",
        pushBody: "[redacted]" };
    }
    return {
      notification: view,
      deliveries: this.store.deliveriesOf(notificationId).map((d) => {
        const copy = structuredClone(d);
        copy.destination = maskDestination(copy.channel, copy.destination);
        return copy;
      }),
    };
  }
  getNotification(id) { return this.#view(id); }

  // ---- dispatch ---------------------------------------------------------
  async processQueue({ limit = 100 } = {}) {
    limit = validateLimit(limit, { def: 100, max: 1000 });
    const now = this.clock();
    const due = [...this.store.deliveries.values()]
      .filter((d) => d.status === "queued" && new Date(d.nextAttemptAt) <= now)
      .sort((a, b) => {
        const pa = this.store.notifications.get(a.notificationId).priority;
        const pb = this.store.notifications.get(b.notificationId).priority;
        return pb - pa || a.createdAt.localeCompare(b.createdAt);
      })
      .slice(0, limit);
    const summary = { considered: due.length, sent: 0, delivered: 0, failed: 0,
      retried: 0, noProvider: 0, skippedKillSwitch: 0, deferredQuietHours: 0,
      suppressed: 0 };
    for (const delivery of due) {
      if (delivery.status !== "queued") continue; // claimed by a parallel run
      if (this.isKilled(delivery.channel)) { summary.skippedKillSwitch++; continue; }
      const notification = this.store.notifications.get(delivery.notificationId);
      const critical = CRITICAL_CATEGORIES.includes(notification.category);
      const prefs = this.getPreferences(delivery.tenantId, delivery.userId);
      // Preferences are re-checked at dispatch, not only enqueue:
      // opting out while a message is queued/scheduled/quiet-held
      // must stop it. Critical (security) still bypasses opt-out.
      if (!critical && (prefs.channels[delivery.channel] === false
          || prefs.categories[notification.category] === false)) {
        delivery.status = "suppressed";
        delivery.reason = prefs.channels[delivery.channel] === false
          ? "channel_opt_out" : "category_opt_out";
        delivery.updatedAt = now.toISOString();
        summary.suppressed++;
        continue; // also counted in stats().byStatus.suppressed
      }
      if (!critical && isQuietTime(prefs.quietHours, now)) {
        delivery.nextAttemptAt = quietHoursEnd(prefs.quietHours, now).toISOString();
        delivery.reason = "quiet_hours";
        delivery.updatedAt = now.toISOString();
        summary.deferredQuietHours++;
        continue;
      }
      delivery.status = "sending"; // synchronous claim before any await
      delivery.updatedAt = now.toISOString();
      try {
        if (delivery.channel === "in_app") {
          // Inbox write IS the delivery; only now may we say delivered.
          delivery.status = "delivered";
          delivery.deliveredAt = now.toISOString();
          delivery.reason = null;
          summary.delivered++;
        } else {
          const adapter = this.providers[delivery.channel];
          if (!adapter) throw new NotificationError("NO_PROVIDER",
            `no ${delivery.channel} provider is configured; message was NOT sent`);
          validateDestination(delivery.channel, delivery.destination);
          const result = await this.#withTimeout(adapter.send({
            deliveryId: delivery.id, notificationId: notification.id,
            destination: delivery.destination, rendered: notification.rendered,
          }));
          delivery.status = "sent"; // accepted by provider, NOT delivered
          delivery.provider = result.provider;
          delivery.providerMessageId = result.providerMessageId;
          delivery.sentAt = this.clock().toISOString();
          delivery.reason = null;
          summary.sent++;
        }
        delivery.attempts++;
        this.#logAttempt(delivery, "ok", null);
      } catch (err) {
        delivery.attempts++;
        delivery.lastError = String(err?.message ?? err);
        this.#logAttempt(delivery, "error", err);
        if (err?.code === "NO_PROVIDER") {
          delivery.status = "no_provider";
          delivery.reason = "no_provider_configured";
          summary.noProvider++;
        } else if (this.retryPolicy.isRetryable(err)
            && delivery.attempts < this.retryPolicy.maxAttempts) {
          delivery.status = "queued";
          delivery.reason = "retry_scheduled";
          delivery.nextAttemptAt = new Date(this.clock().getTime()
            + this.retryPolicy.delayFor(delivery.attempts, this.random)).toISOString();
          summary.retried++;
        } else {
          delivery.status = "failed";
          delivery.reason = delivery.attempts >= this.retryPolicy.maxAttempts
            && this.retryPolicy.isRetryable(err) ? "attempts_exhausted" : "permanent_failure";
          summary.failed++;
        }
      }
      delivery.updatedAt = this.clock().toISOString();
    }
    return summary;
  }

  async #withTimeout(promise) {
    let timer;
    try {
      return await Promise.race([promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new NotificationError("PROVIDER_TIMEOUT",
          `provider exceeded ${this.providerTimeoutMs}ms`, { retryable: true })),
          this.providerTimeoutMs);
      })]);
    } finally { clearTimeout(timer); }
  }

  #logAttempt(delivery, outcome, err) {
    this.store.attempts.push({
      deliveryId: delivery.id, attempt: delivery.attempts, outcome,
      errorCode: err?.code ?? null,
      error: err ? String(err.message ?? err) : null,
      at: this.clock().toISOString(),
    });
  }

  /** Move no_provider deliveries back to queued once a provider exists. */
  requeueNoProvider({ channel = null } = {}) {
    let count = 0;
    for (const d of this.store.deliveries.values()) {
      if (d.status !== "no_provider") continue;
      if (channel && d.channel !== channel) continue;
      if (!this.providers[d.channel]) continue; // still nothing to send with
      d.status = "queued";
      d.reason = null;
      d.attempts = 0;
      d.nextAttemptAt = this.clock().toISOString();
      d.updatedAt = d.nextAttemptAt;
      count++;
    }
    return count;
  }

  cancel(notificationId) {
    const view = this.#view(notificationId);
    let cancelled = 0;
    for (const d of this.store.deliveriesOf(notificationId)) {
      if (d.status === "queued" || d.status === "no_provider") {
        d.status = "cancelled";
        d.reason = "cancelled_by_caller";
        d.updatedAt = this.clock().toISOString();
        cancelled++;
      }
    }
    if (cancelled === 0)
      throw new NotificationError("NOT_CANCELLABLE",
        `no queued delivery to cancel (statuses: ${view.deliveries.map((d) => d.status).join(",")})`);
    return { ...this.#view(notificationId), cancelled };
  }

  // ---- provider receipts: the ONLY path to delivered/bounced ------------
  recordReceipt({ deliveryId, providerMessageId, status, at = null }) {
    if (!["delivered", "bounced", "failed"].includes(status))
      throw new NotificationError("INVALID_RECEIPT", `bad receipt status: ${status}`);
    const delivery = this.store.deliveries.get(deliveryId);
    if (!delivery)
      throw new NotificationError("NOT_FOUND", `unknown delivery: ${deliveryId}`);
    if (delivery.channel === "in_app")
      throw new NotificationError("INVALID_RECEIPT", "in_app deliveries take no provider receipt");
    if (!delivery.providerMessageId || delivery.providerMessageId !== providerMessageId)
      throw new NotificationError("RECEIPT_MISMATCH",
        "receipt providerMessageId does not match the sent message");
    if (delivery.status === status) return { delivery: structuredClone(delivery), duplicate: true };
    if (delivery.status !== "sent")
      throw new NotificationError("INVALID_RECEIPT",
        `cannot apply "${status}" receipt to a delivery in status "${delivery.status}"`);
    delivery.status = status;
    const when = at ? new Date(at) : this.clock();
    if (status === "delivered") delivery.deliveredAt = when.toISOString();
    delivery.updatedAt = this.clock().toISOString();
    return { delivery: structuredClone(delivery), duplicate: false };
  }

  // ---- in-app inbox -----------------------------------------------------
  // One sorted source for list, page and unread count, so the bell
  // number and the list can never disagree. Newest first; insertion
  // order breaks same-millisecond ties (ids are random).
  #inboxRows(predicate) {
    const insertion = new Map(
      [...this.store.deliveries.keys()].map((id, i) => [id, i]));
    return [...this.store.deliveries.values()]
      .filter(predicate)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)
        || insertion.get(b.id) - insertion.get(a.id));
  }
  #inboxItem(d) {
    const n = this.store.notifications.get(d.notificationId);
    return { deliveryId: d.id, notificationId: n.id, templateId: n.templateId,
      category: n.category, subject: n.rendered.subject, body: n.rendered.body,
      action: n.action ?? null,
      createdAt: d.createdAt, deliveredAt: d.deliveredAt, readAt: d.readAt };
  }
  #page(rows, { unreadOnly = false, limit = 50, cursor = null } = {}) {
    const capped = validateLimit(limit);
    const after = decodeCursor(cursor);
    const unreadCount = rows.filter((d) => !d.readAt).length;
    let visible = unreadOnly ? rows.filter((d) => !d.readAt) : rows;
    const total = visible.length;
    if (after) {
      const idx = visible.findIndex((d) => d.id === after.deliveryId
        && d.createdAt === after.createdAt);
      if (idx === -1)
        throw new NotificationError("INVALID_CURSOR",
          "inbox cursor does not match this inbox");
      visible = visible.slice(idx + 1);
    }
    const slice = visible.slice(0, capped);
    const items = slice.map((d) => this.#inboxItem(d));
    return {
      items,
      // total always means the whole (unread-filtered) inbox, on
      // every page; remaining is what is left after the cursor.
      // The two must never be conflated or the count jumps mid-scroll.
      total,
      remaining: visible.length,
      unreadCount,
      nextCursor: visible.length > capped
        ? encodeCursor(items[items.length - 1]) : null,
    };
  }
  listInboxPage(tenantId, userId, options = {}) {
    requireId(tenantId, "tenantId"); requireId(userId, "userId");
    return this.#page(this.#inboxRows((d) => d.channel === "in_app"
      && d.tenantId === tenantId && d.userId === userId
      && d.status === "delivered"), options);
  }
  listInbox(tenantId, userId, options = {}) {
    return this.listInboxPage(tenantId, userId, options).items;
  }
  unreadCount(tenantId, userId) {
    requireId(tenantId, "tenantId"); requireId(userId, "userId");
    return this.#inboxRows((d) => d.channel === "in_app"
      && d.tenantId === tenantId && d.userId === userId
      && d.status === "delivered" && !d.readAt).length;
  }
  markRead(tenantId, userId, notificationId) {
    requireId(tenantId, "tenantId"); requireId(userId, "userId");
    requireId(notificationId, "notificationId");
    const delivery = this.store.deliveriesOf(notificationId)
      .find((d) => d.channel === "in_app" && d.tenantId === tenantId && d.userId === userId);
    if (!delivery || delivery.status !== "delivered")
      throw new NotificationError("NOT_FOUND", "no delivered in-app notification for this user");
    if (!delivery.readAt) delivery.readAt = this.clock().toISOString();
    return structuredClone(delivery);
  }
  /** Mark every unread inbox item read. Idempotent: a double tap
   *  marks 0 the second time and the count stays 0. */
  markAllRead(tenantId, userId) {
    requireId(tenantId, "tenantId"); requireId(userId, "userId");
    const marked = this.#markAll((d) => d.channel === "in_app"
      && d.tenantId === tenantId && d.userId === userId
      && d.status === "delivered");
    return { marked, unreadCount: this.unreadCount(tenantId, userId) };
  }
  #markAll(predicate) {
    const now = this.clock().toISOString();
    let marked = 0;
    for (const d of this.store.deliveries.values()) {
      if (!predicate(d) || d.readAt) continue;
      d.readAt = now;
      d.updatedAt = now;
      marked++;
    }
    return marked;
  }

  // ---- own inbox incl. tenant invites (Wave 27) -------------------------
  // A tenant-invite notification is stored under the INVITING tenant
  // (correct tenant context for RLS/hydrate), but the invitee is not
  // a member of that tenant yet, so the tenant-bound inbox above can
  // never show it before acceptance — exactly when it matters. The
  // narrow exception: a delivered in_app notification addressed to
  // the caller with templateId "tenant_invite" is readable by that
  // caller from any (or no) tenant context. Nothing else crosses:
  // other templates stay bound-tenant-only, and another user's
  // invite notification is indistinguishable from missing. The
  // template is system-only (HTTP enqueue refuses it), so a tenant
  // manager cannot forge a cross-tenant invite notification.
  #ownVisible(delivery, userId, tenantId) {
    if (delivery.channel !== "in_app" || delivery.userId !== userId
        || delivery.status !== "delivered") return false;
    if (tenantId && delivery.tenantId === tenantId) return true;
    return this.store.notifications.get(delivery.notificationId)
      ?.templateId === "tenant_invite";
  }
  listOwnInboxPage(userId, { tenantId = null, ...options } = {}) {
    requireId(userId, "userId");
    if (tenantId !== null) requireId(tenantId, "tenantId");
    return this.#page(
      this.#inboxRows((d) => this.#ownVisible(d, userId, tenantId)), options);
  }
  listOwnInbox(userId, options = {}) {
    return this.listOwnInboxPage(userId, options).items;
  }
  unreadOwnCount(userId, { tenantId = null } = {}) {
    requireId(userId, "userId");
    if (tenantId !== null) requireId(tenantId, "tenantId");
    return this.#inboxRows((d) => this.#ownVisible(d, userId, tenantId)
      && !d.readAt).length;
  }
  markOwnRead(userId, notificationId, { tenantId = null } = {}) {
    requireId(userId, "userId"); requireId(notificationId, "notificationId");
    if (tenantId !== null) requireId(tenantId, "tenantId");
    const delivery = this.store.deliveriesOf(notificationId)
      .find((d) => this.#ownVisible(d, userId, tenantId));
    if (!delivery)
      throw new NotificationError("NOT_FOUND", "no delivered in-app notification for this user");
    if (!delivery.readAt) delivery.readAt = this.clock().toISOString();
    return structuredClone(delivery);
  }
  markAllOwnRead(userId, { tenantId = null } = {}) {
    requireId(userId, "userId");
    if (tenantId !== null) requireId(tenantId, "tenantId");
    const marked = this.#markAll((d) => this.#ownVisible(d, userId, tenantId));
    return { marked, unreadCount: this.unreadOwnCount(userId, { tenantId }) };
  }
  /**
   * Open one own notification: marks it read and resolves its
   * action target. `targetExists(action)` is the host's existence
   * check; a deleted subject yields action:null +
   * targetMissing:true (honest screen state), never a dead link
   * and never an error that hides the notification itself.
   * Another user's / another tenant's id is NOT_FOUND.
   */
  openOwnNotification(userId, notificationId,
      { tenantId = null, targetExists = null } = {}) {
    const delivery = this.markOwnRead(userId, notificationId, { tenantId });
    const item = this.#inboxItem(
      this.store.deliveries.get(delivery.id));
    const missing = Boolean(item.action)
      && typeof targetExists === "function"
      && targetExists(item.action) === false;
    return {
      item: { ...item, action: missing ? null : item.action },
      targetMissing: missing,
      unreadCount: this.unreadOwnCount(userId, { tenantId }),
    };
  }

  stats() { return this.store.stats(); }
  isTerminal(status) { return TERMINAL.has(status); }
}
