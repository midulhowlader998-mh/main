/**
 * Wave 19 Dev3 — tenant-scoped persistence for the 11 modules whose
 * PostgreSQL adapter hydrates one tenant at a time (audit, billing,
 * chat, exam, files, institution, language, learning, notifications,
 * support, wallet).
 *
 * Design (chosen over per-tenant service instances):
 *  - The wired service stays ONE multi-tenant instance, exactly as
 *    the in-memory default already is; every module's service
 *    enforces tenant isolation on each call (cross-tenant reads are
 *    NOT_FOUND), so merging tenants into one store changes no
 *    authorization semantics and no route shape.
 *  - At boot, postgres-wiring enumerates tenants from tenant_tenants
 *    (service/BYPASSRLS connection — the same connection every
 *    snapshot hydrate already requires) and hydrates each tenant
 *    into the SAME store: every adapter's hydrate(tenantId, store)
 *    already merges into a supplied store. A tenant created after
 *    boot starts empty and its first mutation writes through, so it
 *    needs no hydrate. Orphan rows for a deleted tenant are not
 *    loaded: no membership can reach them through the routes.
 *  - Runtime mutations write through with the Wave 18 engine
 *    (snapshot-write-through.js): explicit mutating-method allowlist
 *    per module, serialized diff, persist before success, rollback
 *    + PERSISTENCE_FAILED (503) on DB failure, never fake success.
 *    Reads stay synchronous. Each record is persisted through the
 *    module adapter's own tenant-scoped write (db.withTenant + SQL
 *    tenant_id filter), so RLS still binds every write.
 *  - Idempotency claims persist AFTER their entity rows (a crash
 *    never leaves a claim pointing at a missing entity); entity
 *    inserts that need the caller's key read it back from the
 *    service's own SEC-17 scope index — never invented here.
 *  - Derived indexes (idempotency/dedupe maps hydrate rebuilds from
 *    rows) are captured for rollback but never written directly.
 *  - Kill switches persist through each adapter's own mechanism
 *    (history append for audit/exam/support, flag upsert for
 *    chat/files/institution/language, scope upsert for
 *    notifications). Host toggles via service.killSwitch.set(...)
 *    route through the same queue (engine support).
 *
 * Honest limits (same as Wave 18): a multi-record mutation issues
 * several statements, not one transaction — a mid-sequence failure
 * can leave earlier rows in PostgreSQL that rolled-back memory no
 * longer shows until restart; writes are parents-before-children
 * and upserts/idempotent inserts, so a caller retry converges.
 * External side effects (a notification provider send, a billing
 * gateway webhook already verified) cannot be rolled back and are
 * reconciled through the modules' idempotency keys. Boot hydrate
 * loads every tenant's rows into memory — the same scale limit the
 * 26 snapshot modules already have; per-tenant lazy loading is a
 * later, separate design.
 */
import {
  attachWriteThrough, killSwitchCollection, mustUpdate,
} from "./snapshot-write-through.js";

import { isDeepStrictEqual } from "node:util";

export const TENANT_WRITE_THROUGH_MODULES = Object.freeze([
  "audit", "billing", "chat", "exam", "files", "institution",
  "language", "learning", "notifications", "support", "wallet",
]);

const clone = (v) => structuredClone(v);
// Deep equality that sees inside Map/Set (JSON.stringify maps
// both to "{}" and would silently skip real changes).
const eq = isDeepStrictEqual;

/** Map collection on service.store.<field> (or a custom getter). */
function storeMap(field, handlers = {}, get = null) {
  return {
    name: field, kind: "map",
    get: get ?? ((s) => s.store[field]),
    set: (s, v) => { (get ? get(s) : s.store)[field] = v; },
    ...handlers,
  };
}
const derivedStoreMap = (field, get = null) =>
  storeMap(field, { derived: true }, get);

/** Append-only array collection; records may lack a unique id. */
function appendArray(name, get, append, key = null) {
  return {
    name, kind: "array", appendOnly: true, get,
    set: (s, v) => { get(s).length = 0; get(s).push(...v); },
    key: key ?? ((r) => r.id ?? JSON.stringify(r)),
    added: (record, ctx) => append(record, ctx),
  };
}

const insertUpdate = (insert, update, what) => ({
  added: (r, ctx) => insert(r, ctx),
  changed: (r) => mustUpdate(update(r), `${what} ${r.id}`),
});

/** Parse a SEC-17 scope-JSON idempotency key. */
function scopeParts(scopeKey) {
  const [tenantId, principal, operation, key] = JSON.parse(scopeKey);
  return { tenantId, principal, operation, key };
}
/** The claim that created `recordId`, from the service's own index. */
function claimFor(index, recordId) {
  for (const [scope, claim] of index) {
    if (claim.recordId === recordId) {
      return { ...scopeParts(scope), payloadHash: claim.payloadHash };
    }
  }
  throw new Error(
    `no idempotency claim found for record ${recordId}; refusing to invent one`);
}
/** operationIndex collection: claims persist after entity rows. */
function operationIndexCollection(pg, get) {
  return {
    name: "operationIndex", kind: "map", get,
    set: (s, v) => { get(s).clear(); for (const [k, val] of v) get(s).set(k, val); },
    persistDiff: async (diff) => {
      for (const { key, record } of diff.added) {
        await pg.insertOperationKey({
          ...scopeParts(key), payloadHash: record.payloadHash,
          recordId: record.recordId,
        });
      }
      if (diff.changed.length || diff.deleted.length) {
        throw new Error("operation idempotency claims are immutable");
      }
    },
  };
}

// ------------------------------------------------------------------ wallet
export function attachWalletWriteThrough(service, pg) {
  const keyed = (insert, update, what) => ({
    added: (r, ctx) => insert(r,
      claimFor(ctx.service.store.operationIndex, r.id).key),
    changed: (r) => mustUpdate(update(r), `${what} ${r.id}`),
  });
  return attachWriteThrough(service, {
    module: "wallet",
    mutating: [
      "openWallet", "activateWallet", "freezeWallet", "unfreezeWallet",
      "setLimits", "createTopup", "confirmTopup", "transfer",
      "createEscrow", "releaseEscrow", "refundEscrow", "disputeEscrow",
      "resolveEscrow", "requestPayout", "executePayout", "rejectPayout",
      "addPayoutDestination", "verifyPayoutDestination",
      "rejectPayoutDestination", "disablePayoutDestination",
      "earnPoints", "spendPoints",
    ],
    collections: [
      storeMap("wallets", insertUpdate(
        (r) => pg.insertWallet(r), (r) => pg.updateWallet(r), "wallet")),
      // Ledger first among money movements: a topup/escrow/payout row
      // referencing a ledger transaction must never land before it.
      appendArray("transactions", (s) => s.store.transactions,
        (tx, ctx) => {
          for (const [scope, txId] of ctx.service.store.idempotencyIndex) {
            if (txId === tx.id) {
              const { principal, operation } = scopeParts(scope);
              return pg.insertLedgerTransaction(tx, { principal, operation });
            }
          }
          throw new Error(
            `no ledger idempotency scope for transaction ${tx.id}`);
        }),
      storeMap("topups", keyed(
        (r, k) => pg.insertTopup(r, k), (r) => pg.updateTopup(r), "topup")),
      storeMap("escrows", keyed(
        (r, k) => pg.insertEscrow(r, k), (r) => pg.updateEscrow(r), "escrow")),
      storeMap("payouts", keyed(
        (r, k) => pg.insertPayout(r, k), (r) => pg.updatePayout(r), "payout")),
      storeMap("payoutDestinations", insertUpdate(
        (r) => pg.insertPayoutDestination(r),
        (r) => pg.updatePayoutDestination(r), "payout destination")),
      // Ledger scopes ride on the transaction row itself (above);
      // this index is rebuilt from it on hydrate.
      derivedStoreMap("idempotencyIndex"),
      operationIndexCollection(pg, (s) => s.store.operationIndex),
    ],
  });
}

// ----------------------------------------------------------------- billing
export function attachBillingWriteThrough(service, pg) {
  const keyed = (insert, update, what) => ({
    added: (r, ctx) => insert(r,
      claimFor(ctx.service.store.operationIndex, r.id).key),
    changed: (r) => mustUpdate(update(r), `${what} ${r.id}`),
  });
  return attachWriteThrough(service, {
    module: "billing",
    mutating: [
      "createPrice", "deactivatePrice", "createCheckout",
      "createPaymentIntent", "handleWebhook", "createSubscription",
      "cancelSubscription", "renewSubscription", "voidInvoice",
      "reissueInvoice", "createRefund", "recordSplit",
    ],
    collections: [
      storeMap("prices", insertUpdate(
        (r) => pg.insertPrice(r), (r) => pg.updatePrice(r), "billing price")),
      storeMap("checkouts", keyed(
        (r, k) => pg.insertCheckout(r, k),
        (r) => pg.updateCheckout(r), "checkout")),
      storeMap("paymentIntents", keyed(
        (r, k) => pg.insertPaymentIntent(r, k),
        (r) => pg.updatePaymentIntent(r), "payment intent")),
      storeMap("subscriptions", keyed(
        (r, k) => pg.insertSubscription(r, k),
        (r) => pg.updateSubscription(r), "subscription")),
      storeMap("invoices", insertUpdate(
        (r) => pg.insertInvoice(r), (r) => pg.updateInvoice(r), "invoice")),
      storeMap("refunds", keyed(
        (r, k) => pg.insertRefund(r, k),
        (r) => pg.updateRefund(r), "billing refund")),
      // Splits are keyed by orderRef in the store map.
      storeMap("splits", {
        added: (r, ctx) => pg.insertSplit(r,
          claimFor(ctx.service.store.operationIndex, r.id).key),
      }),
      appendArray("webhookEvents", (s) => s.store.webhookEvents,
        (e) => pg.insertWebhookEvent(e)),
      // Derived from stored invoice numbers on hydrate.
      derivedStoreMap("invoiceSequences"),
      operationIndexCollection(pg, (s) => s.store.operationIndex),
    ],
  });
}

// ---------------------------------------------------------------- learning
export function attachLearningWriteThrough(service, pg) {
  const entity = (field, insert, save) => ({
    name: field, kind: "map",
    get: (s) => s.repo[field],
    set: (s, v) => { s.repo[field] = v; },
    added: (r) => insert(r),
    // Memory already applied saveVersioned (versionNo = expected+1,
    // updatedAt set); pg.save rebuilds exactly that row from the
    // pre-mutation version, conditional on it in SQL.
    changed: (r, before) => save(r, before.versionNo, r.updatedAt),
  });
  return attachWriteThrough(service, {
    module: "learning",
    mutating: [
      "createCourse", "updateCourse", "transitionCourse", "addLesson",
      "archiveLesson", "enroll", "dropEnrollment", "completeLesson",
      "createQuiz", "transitionQuiz", "submitAttempt", "issueCertificate",
      "revokeCertificate", "createPath", "transitionPath", "reviewCourse",
      "createSrsCard", "gradeSrsCard", "drainEvents",
    ],
    collections: [
      entity("courses", (r) => pg.insertCourse(r),
        (r, e, at) => pg.saveCourse(r, e, at)),
      entity("lessons", (r) => pg.insertLesson(r),
        (r, e, at) => pg.saveLesson(r, e, at)),
      entity("enrollments", (r) => pg.insertEnrollment(r),
        (r, e, at) => pg.saveEnrollment(r, e, at)),
      entity("quizzes", (r) => pg.insertQuiz(r),
        (r, e, at) => pg.saveQuiz(r, e, at)),
      { name: "attempts", kind: "map",
        get: (s) => s.repo.attempts, set: (s, v) => { s.repo.attempts = v; },
        added: (r) => pg.insertAttempt(r) },
      entity("certificates", (r) => pg.insertCertificate(r),
        (r, e, at) => pg.saveCertificate(r, e, at)),
      entity("paths", (r) => pg.insertPath(r),
        (r, e, at) => pg.savePath(r, e, at)),
      entity("reviews", (r) => pg.insertReview(r),
        (r, e, at) => pg.saveReview(r, e, at)),
      entity("srsCards", (r) => pg.insertSrsCard(r),
        (r, e, at) => pg.saveSrsCard(r, e, at)),
      {
        // Store key is tenant:actor:operation:key (key may itself
        // contain colons; the first three fields may not).
        name: "idempotency", kind: "map",
        get: (s) => s.repo.idempotency,
        set: (s, v) => { s.repo.idempotency = v; },
        persistDiff: async (diff) => {
          for (const { key, record } of diff.added) {
            const [tenantId, actorId, operation, ...rest] = key.split(":");
            await pg.putIdempotency(
              tenantId, actorId, operation, rest.join(":"), record);
          }
          if (diff.changed.length || diff.deleted.length) {
            throw new Error("learning idempotency records are immutable");
          }
        },
      },
      {
        // Outbox: added events append (DB assigns seq; the live
        // record adopts it so a later drain marks the right row),
        // drained events mark relayed per tenant.
        name: "events", kind: "array", appendOnly: true,
        get: (s) => s.repo.events,
        set: (s, v) => { s.repo.events = v; },
        key: (e) => `${e.tenantId}:${e.seq}:${e.entityId}:${e.action}`,
        persistDiff: async (diff, ctx) => {
          for (const { record } of diff.added) {
            const saved = await pg.appendEvent(record);
            const live = ctx.service.repo.events.find((e) =>
              e.tenantId === record.tenantId && e.seq === record.seq &&
              e.entityId === record.entityId && e.action === record.action);
            if (live && saved?.seq !== undefined) live.seq = saved.seq;
          }
          const byTenant = new Map();
          for (const { record } of diff.deleted) {
            const list = byTenant.get(record.tenantId) ?? [];
            list.push(record.seq);
            byTenant.set(record.tenantId, list);
          }
          for (const [tenantId, seqs] of byTenant) {
            await pg.markEventsRelayed(
              tenantId, Math.max(...seqs), new Date().toISOString());
          }
          if (diff.changed.length) {
            throw new Error("learning events are immutable");
          }
        },
      },
      { name: "nextEventSeq", kind: "value", derived: true,
        get: (s) => s.repo.nextEventSeq,
        set: (s, v) => { s.repo.nextEventSeq = v; } },
    ],
  });
}

// -------------------------------------------------------------------- chat
export function attachChatWriteThrough(service, pg) {
  return attachWriteThrough(service, {
    module: "chat",
    mutating: [
      "openDirect", "createGroup", "addMember", "removeMember",
      "leaveGroup", "transferOwnership", "setMemberRole", "renameGroup",
      "setArchived", "setMuted", "sendMessage", "editMessage",
      "deleteMessage", "toggleReaction", "markRead", "blockUser",
      "unblockUser", "reportMessage", "approveMessage", "rejectMessage",
      "holdMessage", "resolveReport", "setSenderHold",
    ],
    collections: [
      storeMap("conversations", {
        // Participants insert with the conversation atomically; the
        // participants collection below then upserts them again
        // (idempotent) — or alone, for addMember/rejoin.
        added: (conv, ctx) => pg.insertConversation(conv,
          [...ctx.service.store.participants.values()]
            .filter((p) => p.conversationId === conv.id)),
        changed: (conv) => pg.saveConversation(conv),
      }),
      storeMap("participants", {
        added: (p) => pg.saveParticipant(p),
        changed: (p) => pg.saveParticipant(p),
      }),
      storeMap("messages", {
        added: (m) => pg.insertMessage(m),
        changed: (m) => pg.saveMessage(m),
      }),
      storeMap("reactions", {
        added: (r) => pg.setReaction(r),
        deleted: (r) => pg.deleteReaction(
          r.tenantId, r.messageId, r.userId, r.emoji),
      }),
      {
        name: "receipts", kind: "map",
        get: (s) => s.store.receipts,
        set: (s, v) => { s.store.receipts = v; },
        persistDiff: async (diff, ctx) => {
          const byTenant = new Map();
          for (const { record } of diff.added) {
            // Receipts carry no tenantId in memory; the message does.
            const tenantId =
              ctx.service.store.messages.get(record.messageId)?.tenantId;
            if (!tenantId) {
              throw new Error(
                `receipt for unknown message ${record.messageId}`);
            }
            const list = byTenant.get(tenantId) ?? [];
            list.push(record);
            byTenant.set(tenantId, list);
          }
          for (const [tenantId, receipts] of byTenant) {
            await pg.insertReceipts(tenantId, receipts);
          }
          if (diff.changed.length || diff.deleted.length) {
            throw new Error("chat receipts are immutable");
          }
        },
      },
      storeMap("blocks", {
        added: (b) => pg.setBlock(
          b.tenantId, b.blockerId, b.blockedId, true, b.createdAt),
        deleted: (b) => pg.setBlock(
          b.tenantId, b.blockerId, b.blockedId, false),
      }),
      storeMap("reports", {
        added: (r) => pg.insertReport(r),
        changed: (r) => pg.saveReport(r),
      }),
      {
        name: "senderHolds", kind: "value",
        get: (s) => [...s.store.senderHolds].sort(),
        set: (s, v) => { s.store.senderHolds = new Set(v); },
        persistDiff: async (diff, ctx) => {
          const before = new Set(diff.changed[0]?.before ?? []);
          const after = new Set(diff.changed[0]?.record ?? []);
          // setSenderHold(actor, tenantId, userId, on, { reason })
          const [actor, , , , opts] = ctx.args ?? [];
          for (const key of after) {
            if (before.has(key)) continue;
            const [tenantId, userId] = splitFirst(key);
            await pg.setSenderHold(tenantId, userId, {
              on: true, reason: opts?.reason ?? null,
              createdBy: actor?.userId,
            });
          }
          for (const key of before) {
            if (after.has(key)) continue;
            const [tenantId, userId] = splitFirst(key);
            await pg.setSenderHold(tenantId, userId, {
              on: false, createdBy: actor?.userId,
            });
          }
        },
      },
      appendArray("audit", (s) => s.store.audit,
        (e) => pg.appendAudit(e)),
      killSwitchCollection((rec) => pg.setKillSwitch(
        rec.flag, rec.value, { by: rec.by, reason: rec.reason, at: rec.at })),
    ],
  });
}

function splitFirst(key) {
  const i = key.indexOf(":");
  return [key.slice(0, i), key.slice(i + 1)];
}

// ----------------------------------------------------------------- support
export function attachSupportWriteThrough(service, pg) {
  return attachWriteThrough(service, {
    module: "support",
    mutating: [
      "setKillSwitch", "setSlaPolicies", "createTicket", "changeStatus",
      "reply", "addNote", "assign", "setPriority", "setTags", "escalate",
      "createMacro", "updateMacro", "deleteMacro", "applyMacro",
      "submitCsat", "sweep",
    ],
    collections: [
      {
        // Whole-store snapshot value: buckets are private, and a
        // ticket's messages/events/csat nest inside the ticket.
        name: "store", kind: "value",
        get: (s) => s.store.snapshot(),
        set: (s, v) => s.store.restoreSnapshot(v),
        persistDiff: async (diff, ctx) => {
          const before = diff.changed[0]?.before ?? {};
          const after = diff.changed[0]?.record ?? {};
          for (const tenantId of new Set([
            ...Object.keys(before), ...Object.keys(after)])) {
            const b = before[tenantId] ??
              { tickets: [], macros: [], slaPolicies: null, auditLog: [] };
            const a = after[tenantId] ??
              { tickets: [], macros: [], slaPolicies: null, auditLog: [] };
            const beforeTickets = new Map(b.tickets.map((t) => [t.id, t]));
            for (const ticket of a.tickets) {
              const prior = beforeTickets.get(ticket.id);
              if (!prior) {
                await pg.insertTicket(ticket);
                continue;
              }
              if (eq(prior, ticket)) continue;
              // Children first (append-only), then the ticket row
              // with its pre-mutation version; saveTicket also syncs
              // CSAT current/history in the same transaction.
              const priorMessages = new Set(prior.messages.map((m) => m.id));
              for (const m of ticket.messages) {
                if (!priorMessages.has(m.id)) {
                  await pg.appendMessage(tenantId, ticket.id, m);
                }
              }
              for (const e of appendedSuffix(prior.events, ticket.events)) {
                await pg.appendEvent(tenantId, ticket.id, e);
              }
              await pg.saveTicket(ticket, { expectedVersion: prior.version });
            }
            const beforeMacros = new Map(b.macros.map((m) => [m.id, m]));
            for (const macro of a.macros) {
              const prior = beforeMacros.get(macro.id);
              if (!prior || !eq(prior, macro)) await pg.saveMacro(macro);
            }
            if (!eq(b.slaPolicies, a.slaPolicies)) {
              // setSlaPolicies(tenantId, actor, policies)
              await pg.setSlaPolicies(tenantId, a.slaPolicies, {
                updatedBy: ctx.args?.[1]?.id ?? "system",
              });
            }
            for (const e of appendedSuffix(b.auditLog, a.auditLog)) {
              await pg.appendAudit(e);
            }
          }
        },
      },
      appendArray("globalAudit", (s) => s.globalAudit,
        (e) => pg.appendAudit(e),
        (e) => JSON.stringify(e)),
      killSwitchCollection((rec) => pg.appendKillSwitchHistory(rec)),
    ],
  });
}

/** Items appended to an append-only array (prefix must be intact). */
function appendedSuffix(before, after) {
  if (after.length < before.length ||
      !eq(after.slice(0, before.length), before)) {
    throw new Error("append-only log was rewritten; refusing to persist");
  }
  return after.slice(before.length);
}

// ------------------------------------------------------------ notifications
export function attachNotificationsWriteThrough(service, pg) {
  return attachWriteThrough(service, {
    module: "notifications",
    mutating: [
      "setKillSwitch", "setPreferences", "enqueue", "processQueue",
      "requeueNoProvider", "cancel", "recordReceipt", "markRead",
      // Wave 27: own-invite inbox read must persist like markRead.
      "markOwnRead",
      // Steps 71-75: read-all/open mark read too; same persistence.
      "markAllOwnRead", "openOwnNotification",
    ],
    collections: [
      storeMap("preferences", {
        // setPreferences(tenantId, userId, input) is the only writer.
        added: (prefs, ctx) => pg.upsertPreferences(
          ctx.args[0], ctx.args[1], prefs),
        changed: (prefs, before, ctx) => pg.upsertPreferences(
          ctx.args[0], ctx.args[1], prefs),
      }),
      storeMap("notifications", {
        // Deliveries insert with the notification atomically; the
        // deliveries collection skips ones whose parent is new.
        added: (n, ctx) => {
          ctx.newNotifications ??= new Set();
          ctx.newNotifications.add(n.id);
          let payloadHash = null;
          for (const claim of ctx.service.store.idempotency.values()) {
            if (claim.notificationId === n.id) payloadHash = claim.payloadHash;
          }
          return pg.insertNotification(n,
            ctx.service.store.deliveriesOf(n.id), { payloadHash });
        },
      }),
      storeMap("deliveries", {
        added: (d, ctx) => {
          if (ctx.newNotifications?.has(d.notificationId)) return;
          return pg.saveDelivery(d);
        },
        changed: (d) => pg.saveDelivery(d),
      }),
      appendArray("attempts", (s) => s.store.attempts,
        (attempt, ctx) => {
          const tenantId =
            ctx.service.store.deliveries.get(attempt.deliveryId)?.tenantId;
          if (!tenantId) {
            throw new Error(
              `attempt for unknown delivery ${attempt.deliveryId}`);
          }
          return pg.appendAttempt(tenantId, attempt);
        },
        (a) => `${a.deliveryId}:${a.attempt}:${a.at}`),
      derivedStoreMap("idempotency"),
      derivedStoreMap("dedupe"),
      {
        // Plain-object kill switch { global, channels }.
        name: "killSwitchState", kind: "value",
        get: (s) => clone(s.killSwitch),
        set: (s, v) => { s.killSwitch = clone(v); },
        persistDiff: async (diff) => {
          const before = diff.changed[0]?.before;
          const after = diff.changed[0]?.record;
          if (!before || !after) return;
          if (before.global !== after.global) {
            await pg.setKillSwitch({ channel: null, enabled: after.global });
          }
          for (const channel of Object.keys(after.channels)) {
            if (before.channels[channel] !== after.channels[channel]) {
              await pg.setKillSwitch(
                { channel, enabled: after.channels[channel] });
            }
          }
        },
      },
    ],
  });
}

// -------------------------------------------------------------------- exam
export function attachExamWriteThrough(service, pg) {
  return attachWriteThrough(service, {
    module: "exam",
    mutating: [
      "setKillSwitch", "createExam", "publishExam", "closeExam",
      "startAttempt", "submitAttempt", "markCq", "publishResults",
    ],
    collections: [
      {
        // store.tenants: tenantId -> { exams: Map, attempts: Map }
        name: "tenants", kind: "value",
        get: (s) => clone(s.store.tenants),
        set: (s, v) => { s.store.tenants = clone(v); },
        persistDiff: async (diff) => {
          const before = diff.changed[0]?.before ?? new Map();
          const after = diff.changed[0]?.record ?? new Map();
          for (const tenantId of new Set([...before.keys(), ...after.keys()])) {
            const b = before.get(tenantId) ??
              { exams: new Map(), attempts: new Map() };
            const a = after.get(tenantId) ??
              { exams: new Map(), attempts: new Map() };
            for (const exam of a.exams.values()) {
              const prior = b.exams.get(exam.id);
              if (!prior) await pg.insertExam(exam);
              else if (!eq(prior, exam)) await pg.saveExam(exam);
            }
            for (const attempt of a.attempts.values()) {
              const prior = b.attempts.get(attempt.id);
              if (!prior) {
                await pg.insertAttempt(attempt);
                continue;
              }
              if (eq(prior, attempt)) continue;
              if (prior.status === "in_progress" &&
                  attempt.status === "submitted") {
                await pg.submitAttempt(attempt);
                continue;
              }
              const newMarks = appendedSuffix(
                prior.markingHistory, attempt.markingHistory);
              if (!newMarks.length) {
                throw new Error(
                  `exam attempt ${attempt.id} changed outside ` +
                  "submit/markCq; refusing to guess a write");
              }
              const exam = a.exams.get(attempt.examId);
              const entries = newMarks.map((m) => {
                const part = exam?.questions
                  .find((q) => q.id === m.questionId)?.parts
                  .find((p) => p.id === m.partId);
                if (!part) {
                  throw new Error(
                    `marking entry for unknown part ${m.questionId}/${m.partId}`);
                }
                return { ...m, maxMarks: part.maxMarks };
              });
              await pg.appendCqMarking({
                tenantId, attemptId: attempt.id,
                expectedVersion: prior.version, entries,
              });
            }
          }
        },
      },
      { name: "examSeq", kind: "value", derived: true,
        get: (s) => s.store.seq,
        set: (s, v) => { s.store.seq = v; } },
      killSwitchCollection((rec) => pg.appendKillSwitchHistory(rec)),
    ],
  });
}

// ------------------------------------------------------------- institution
export function attachInstitutionWriteThrough(service, pg) {
  // Onboarding inserts the whole bundle atomically; the per-entity
  // collections then skip that tenant's new rows (ctx flag).
  const skipOnboarded = (tenantId, ctx) =>
    ctx.onboardedTenants?.has(tenantId);
  const entity = (field, upsert) => ({
    name: field, kind: "map",
    get: (s) => s[field], set: (s, v) => { s[field] = v; },
    added: (r, ctx) => { if (!skipOnboarded(r.tenantId, ctx)) return upsert(r); },
    changed: (r) => upsert(r),
  });
  return attachWriteThrough(service, {
    module: "institution",
    mutating: [
      "onboard", "addClass", "addSection", "addSubjectToClass",
      "archiveClass", "addTerm",
    ],
    collections: [
      {
        name: "institutions", kind: "map",
        get: (s) => s.institutions, set: (s, v) => { s.institutions = v; },
        added: (institution, ctx) => {
          ctx.onboardedTenants ??= new Set();
          ctx.onboardedTenants.add(institution.tenantId);
          const tenantRows = (map) => [...map.values()]
            .filter((r) => r.tenantId === institution.tenantId &&
              !ctx.before.get("institutions")?.has(institution.tenantId) &&
              isNewRow(ctx, map, r));
          return pg.insertOnboarding({
            institution,
            classes: tenantRows(ctx.service.classes),
            sections: tenantRows(ctx.service.sections),
            subjects: tenantRows(ctx.service.subjects),
            classSubjects: tenantRows(ctx.service.classSubjects),
            terms: tenantRows(ctx.service.terms),
            audit: ctx.service.audit.filter((e) =>
              e.tenantId === institution.tenantId &&
              !(ctx.before.get("audit") ?? new Map()).has(e.id)),
          });
        },
      },
      entity("classes", (r) => pg.upsertClass(r)),
      entity("sections", (r) => pg.upsertSection(r)),
      entity("subjects", (r) => pg.upsertSubject(r)),
      {
        name: "classSubjects", kind: "map",
        get: (s) => s.classSubjects, set: (s, v) => { s.classSubjects = v; },
        added: (r, ctx) => {
          if (!skipOnboarded(r.tenantId, ctx)) return pg.insertClassSubject(r);
        },
      },
      entity("terms", (r) => pg.upsertTerm(r)),
      appendArray("audit", (s) => s.audit,
        (e, ctx) => {
          if (!skipOnboarded(e.tenantId, ctx)) return pg.appendAudit(e);
        }),
      killSwitchCollection((rec) => pg.setKillSwitch(
        rec.flag, rec.value, { by: rec.by, reason: rec.reason, at: rec.at })),
    ],
  });
}

/** Was this row absent from the pre-mutation capture of its map? */
function isNewRow(ctx, liveMap, row) {
  for (const [name, captured] of ctx.before) {
    if (captured instanceof Map && captured.has(row.id)) return false;
    void name;
  }
  void liveMap;
  return true;
}

// ---------------------------------------------------------------- language
export function attachLanguageWriteThrough(service, pg) {
  const upsert = (field, fn) => storeMap(field, {
    added: (r) => fn(r), changed: (r) => fn(r),
  });
  return attachWriteThrough(service, {
    module: "language",
    mutating: [
      "setKillSwitch", "drainEvents", "enroll",
      "updateEnrollmentSettings", "createVocab", "createFrame",
      "publishVocab", "archiveVocab", "publishFrame", "archiveFrame",
      "importPack", "addCard", "addNextCards", "reviewCard", "resetCard",
      "startDrill", "submitDrill",
    ],
    collections: [
      upsert("enrollments", (r) => pg.upsertEnrollment(r)),
      upsert("vocab", (r) => pg.upsertVocab(r)),
      upsert("frames", (r) => pg.upsertFrame(r)),
      upsert("cards", (r) => pg.upsertCard(r)),
      upsert("drills", (r) => pg.upsertDrill(r)),
      storeMap("attempts", { added: (r) => pg.insertAttempt(r) }),
      {
        name: "events", kind: "array", appendOnly: true,
        get: (s) => s.store.events,
        set: (s, v) => { s.store.events.length = 0; s.store.events.push(...v); },
        key: (e) => e.id,
        persistDiff: async (diff) => {
          for (const { record } of diff.added) await pg.insertEvent(record);
          const byTenant = new Map();
          for (const { record } of diff.deleted) {
            const list = byTenant.get(record.tenantId) ?? [];
            list.push(record.id);
            byTenant.set(record.tenantId, list);
          }
          for (const [tenantId, ids] of byTenant) {
            await pg.markEventsRelayed(tenantId, ids);
          }
          if (diff.changed.length) {
            throw new Error("language events are immutable");
          }
        },
      },
      killSwitchCollection((rec) => pg.setKillSwitchFlag(
        rec.flag, rec.value, { by: rec.by, reason: rec.reason, at: rec.at })),
    ],
  });
}

// ------------------------------------------------------------------- audit
export function attachAuditWriteThrough(service, pg) {
  return attachWriteThrough(service, {
    module: "audit",
    mutating: ["append", "setLegalHold", "releaseLegalHold", "applyRetention"],
    collections: [
      {
        name: "store", kind: "value",
        get: (s) => s.store.snapshot(),
        set: (s, v) => s.store.restoreSnapshot(v),
        persistDiff: async (diff) => {
          const before = diff.changed[0]?.before ?? {};
          const after = diff.changed[0]?.record ?? {};
          for (const tenantId of new Set([
            ...Object.keys(before), ...Object.keys(after)])) {
            const b = before[tenantId] ??
              { entries: [], anchor: null, legalHold: null };
            const a = after[tenantId] ??
              { entries: [], anchor: null, legalHold: null };
            const beforeSeqs = new Set(b.entries.map((e) => e.seq));
            for (const entry of a.entries) {
              if (!beforeSeqs.has(entry.seq)) await pg.appendEntry(entry);
            }
            const purged = b.entries.filter(
              (e) => !a.entries.some((x) => x.seq === e.seq));
            if (purged.length) {
              if (!a.anchor) {
                throw new Error(
                  "audit entries vanished without an anchor; refusing");
              }
              const { throughSeq, throughHash, purgedCount, ...meta } =
                a.anchor;
              void throughHash; void purgedCount;
              await pg.purgePrefix(tenantId, throughSeq, meta);
            }
            if (!eq(b.legalHold, a.legalHold)) {
              await pg.setLegalHold(tenantId, a.legalHold);
            }
          }
        },
      },
      { name: "lastRecordedMs", kind: "value", derived: true,
        get: (s) => clone(s.lastRecordedMs),
        set: (s, v) => { s.lastRecordedMs = clone(v); } },
      killSwitchCollection((rec) => pg.appendKillSwitchHistory(rec)),
    ],
  });
}

// ------------------------------------------------------------------- files
export function attachFilesWriteThrough(service, pg) {
  return attachWriteThrough(service, {
    module: "files",
    mutating: [
      "initiateUpload", "completeUpload", "abortUpload",
      "sweepExpiredUploads", "recordScanResult", "issueSignedLink",
      "redeemSignedLink", "revokeSignedLink", "deleteFile",
      "setQuotaLimits",
    ],
    collections: [
      storeMap("files", {
        added: (file, ctx) => {
          let idempotencyKey = null;
          for (const [scope, fileId] of ctx.service.store.idempotency) {
            if (fileId === file.id) idempotencyKey = scopeParts(scope).key;
          }
          return pg.insertFile(file, { idempotencyKey });
        },
        changed: (file) => pg.saveFile(file),
      }),
      derivedStoreMap("idempotency"),
      {
        // Quota counters + limit overrides, per tenant.
        name: "quota", kind: "value",
        get: (s) => clone({ usage: s.quota.usage, overrides: s.quota.overrides }),
        set: (s, v) => {
          s.quota.usage = clone(v.usage);
          s.quota.overrides = clone(v.overrides);
        },
        persistDiff: async (diff) => {
          const before = diff.changed[0]?.before;
          const after = diff.changed[0]?.record;
          if (!before || !after) return;
          const tenants = new Set([
            ...before.usage.keys(), ...after.usage.keys(),
            ...before.overrides.keys(), ...after.overrides.keys()]);
          for (const tenantId of tenants) {
            const bUsage = before.usage.get(tenantId);
            const aUsage = after.usage.get(tenantId);
            const bLimits = before.overrides.get(tenantId);
            const aLimits = after.overrides.get(tenantId);
            if (eq(bUsage, aUsage) && eq(bLimits, aLimits)) continue;
            await pg.saveQuotaUsage(tenantId,
              aUsage ?? { reservedBytes: 0, storedBytes: 0,
                fileCount: 0, pendingCount: 0 },
              aLimits ?? {});
          }
        },
      },
      {
        // Signed-link state: issued (byFile), revoked, redemptions.
        // Issue metadata (purpose/expiry/cap) comes from the
        // mutation's own result; redemption caps were already
        // enforced in memory before this persist runs.
        name: "links", kind: "value",
        get: (s) => clone({
          revoked: s.links.revoked, redemptions: s.links.redemptions,
          byFile: s.links.byFile,
        }),
        set: (s, v) => {
          s.links.revoked = clone(v.revoked);
          s.links.redemptions = clone(v.redemptions);
          s.links.byFile = clone(v.byFile);
        },
        persistDiff: async (diff, ctx) => {
          const before = diff.changed[0]?.before;
          const after = diff.changed[0]?.record;
          if (!before || !after) return;
          const fileOf = (jti) => {
            for (const [fileId, jtis] of after.byFile) {
              if (jtis.has(jti)) return fileId;
            }
            for (const [fileId, jtis] of before.byFile) {
              if (jtis.has(jti)) return fileId;
            }
            return null;
          };
          const tenantOf = (fileId) =>
            ctx.service.store.files.get(fileId)?.tenantId ?? null;
          for (const [fileId, jtis] of after.byFile) {
            for (const jti of jtis) {
              if (before.byFile.get(fileId)?.has(jti)) continue;
              const result = ctx.result ?? {};
              if (result.jti !== jti) {
                throw new Error(
                  `signed link ${jti} issued without result metadata`);
              }
              await pg.recordIssuedLink({
                jti, tenantId: tenantOf(fileId), fileId,
                purpose: result.purpose, maxDownloads: result.maxDownloads,
                expiresAt: result.expiresAt,
              });
            }
          }
          for (const jti of after.revoked.keys()) {
            if (before.revoked.has(jti)) continue;
            const fileId = fileOf(jti);
            const tenantId = fileId ? tenantOf(fileId) : null;
            if (!tenantId) {
              throw new Error(`revoked link ${jti} has no known tenant`);
            }
            await pg.revokeLink(tenantId, {
              jti, fileId, revokedBy: ctx.args?.[0]?.actorId ?? null,
            });
          }
          for (const [jti, count] of after.redemptions) {
            if (before.redemptions.get(jti) === count) continue;
            const fileId = fileOf(jti);
            const tenantId = fileId ? tenantOf(fileId) : null;
            if (!tenantId) {
              throw new Error(`redeemed link ${jti} has no known tenant`);
            }
            const consumed = await pg.consumeLink(tenantId, { jti, fileId });
            if (!consumed) {
              throw new Error(
                `signed link ${jti} redemption refused by PostgreSQL ` +
                "(revoked or cap reached there)");
            }
          }
        },
      },
      appendArray("audit", (s) => s.store.audit,
        (e) => pg.appendAudit(e), (e) => JSON.stringify(e)),
      killSwitchCollection((rec) => pg.setKillSwitch(
        rec.flag, rec.value, { by: rec.by, reason: rec.reason, at: rec.at })),
    ],
  });
}
