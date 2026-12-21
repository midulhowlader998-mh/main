import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AuditService, AuditStore, KillSwitch, verifyChain, redact, genesisHash,
} from "../index.js";

const DAY = 86_400_000;
let clock = Date.UTC(2026, 0, 15, 12);
const svc = (over = {}) => new AuditService({ now: () => clock, ...over });
const ev = (over = {}) => ({
  tenantId: "tenant-a", actorId: "user-1", action: "user.role_changed",
  resourceType: "user", resourceId: "user-2", ...over,
});
const seed = (s, n, over = {}) => Array.from({ length: n }, (_, i) =>
  s.append(ev({ metadata: { i }, ...over })).entry);

// ---- append + chain -------------------------------------------------------

test("append: seq, genesis prevHash, hash chain links, frozen entry", () => {
  const s = svc();
  const [a, b] = seed(s, 2);
  assert.equal(a.seq, 1); assert.equal(a.id, "tenant-a/1");
  assert.equal(a.prevHash, genesisHash("tenant-a"));
  assert.equal(b.seq, 2); assert.equal(b.prevHash, a.hash);
  assert.match(a.hash, /^[0-9a-f]{64}$/);
  assert.ok(Object.isFrozen(a) && Object.isFrozen(a.metadata));
  assert.deepEqual(s.verify("tenant-a"), {
    valid: true, tenantId: "tenant-a", checked: 2, headSeq: 2, headHash: b.hash,
    anchor: null, truncationChecked: false, keyed: false, errors: [],
  });
});

test("append: validation rejects bad action/actor/outcome/unknown field/PII id", () => {
  const s = svc();
  assert.throws(() => s.append(ev({ action: "RoleChanged" })), /dot-namespaced/);
  assert.throws(() => s.append(ev({ action: "single" })), /dot-namespaced/);
  assert.throws(() => s.append(ev({ actorId: "a@b.com" })), /pseudonymous/);
  assert.throws(() => s.append(ev({ actorId: "+8801712345678" })), /pseudonymous/);
  assert.throws(() => s.append(ev({ outcome: "ok" })), /outcome/);
  assert.throws(() => s.append(ev({ extra: 1 })), /unknown audit field/);
  assert.throws(() => s.append(ev({ tenantId: "a b" })), /tenantId/);
  assert.throws(() => s.append(ev({ metadata: { deep: { a: { b: { c: { d: { e: { f: 1 } } } } } } } })), /nested deeper/);
  assert.throws(() => s.append(ev({ context: { userAgent: "Mozilla" } })), /not allowed/);
  assert.equal(s.count("tenant-a"), 0);
});

test("append: occurredAt future/backfill bounds", () => {
  const s = svc();
  assert.throws(() => s.append(ev({ occurredAt: new Date(clock + 3_600_000).toISOString() })), /future/);
  assert.throws(() => s.append(ev({ occurredAt: new Date(clock - 200 * DAY).toISOString() })), /backfill/);
  assert.equal(s.append(ev({ occurredAt: new Date(clock - DAY).toISOString() })).status, "appended");
});

test("append: idempotency duplicate returns prior, different payload conflicts", () => {
  const s = svc();
  const first = s.append(ev({ idempotencyKey: "req-12345678" }));
  const again = s.append(ev({ idempotencyKey: "req-12345678" }));
  assert.equal(again.status, "duplicate");
  assert.equal(again.entry.hash, first.entry.hash);
  assert.equal(s.count("tenant-a"), 1);
  assert.throws(() => s.append(ev({ idempotencyKey: "req-12345678", action: "user.deleted" })),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
  // Same key in another tenant is unrelated.
  assert.equal(s.append(ev({ tenantId: "tenant-b", idempotencyKey: "req-12345678" })).status, "appended");
});

test("tenant isolation: separate chains, no cross-tenant reads", () => {
  const s = svc();
  seed(s, 2); seed(s, 1, { tenantId: "tenant-b" });
  assert.equal(s.count("tenant-a"), 2); assert.equal(s.count("tenant-b"), 1);
  assert.equal(s.head("tenant-b").seq, 1);
  assert.notEqual(s.head("tenant-a").hash, s.head("tenant-b").hash);
  assert.equal(s.query("tenant-b").entries[0].tenantId, "tenant-b");
  assert.equal(s.get("tenant-b", 2), null);
});

test("store is append-only: no update/delete API, returned entries cannot mutate history", () => {
  const s = svc();
  const [a] = seed(s, 1);
  assert.equal(typeof s.store.update, "undefined");
  assert.equal(typeof s.store.delete, "undefined");
  assert.throws(() => { a.action = "user.deleted"; }, TypeError);
  assert.equal(s.get("tenant-a", 1).action, "user.role_changed");
  assert.equal(s.verify("tenant-a").valid, true);
});

test("store rejects forked append (wrong seq / prevHash)", () => {
  const store = new AuditStore();
  const s = new AuditService({ store, now: () => clock });
  const [a] = seed(s, 1);
  assert.throws(() => store.append({ ...a, seq: 5 }), (e) => e.code === "CHAIN_FORK");
  assert.throws(() => store.append({ ...a, seq: 2, prevHash: genesisHash("tenant-a") }), (e) => e.code === "CHAIN_FORK");
});

// ---- redaction ------------------------------------------------------------

test("redaction: PII/secret keys redacted deep, paths recorded, raw never stored", () => {
  const s = svc();
  const { entry, redactions } = s.append(ev({
    metadata: { email: "a@b.com", nested: { accessToken: "sekret", keep: 1 }, list: [{ phone_number: "01712345678" }] },
    changes: { password: { before: "old", after: "new" }, role: { before: "member", after: "admin" } },
  }));
  assert.equal(entry.metadata.email, "[REDACTED]");
  assert.equal(entry.metadata.nested.accessToken, "[REDACTED]");
  assert.equal(entry.metadata.nested.keep, 1);
  assert.equal(entry.metadata.list[0].phone_number, "[REDACTED]");
  assert.equal(entry.changes.password, "[REDACTED]");
  assert.equal(entry.changes.role.after, "admin");
  assert.ok(entry.redactedPaths.includes("metadata.email"));
  assert.ok(entry.redactedPaths.includes("changes.password"));
  assert.ok(redactions.length >= 4);
  const stored = JSON.stringify(s.export("tenant-a").content);
  for (const raw of ["a@b.com", "sekret", "01712345678"]) assert.ok(!stored.includes(raw), raw);
  assert.equal(s.verify("tenant-a").valid, true); // redaction is inside the hash
});

test("redaction: PII-shaped values under innocent keys replaced in place", () => {
  const { value, redactions } = redact({
    note: "paid by a@b.com via 01712345678",
    ref: "4242 4242 4242 4242",
    auth: "Bearer abcdefgh12345678",
    jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signaturepart",
    innocent: "order 12345 for course-9",
  });
  assert.equal(value.note, "paid by [REDACTED:email] via [REDACTED:phone]");
  assert.equal(value.ref, "[REDACTED:card]");
  assert.equal(value.auth, "[REDACTED]"); // steps 66-70: auth key itself is PII
  assert.equal(value.jwt, "[REDACTED:jwt]");
  assert.equal(value.innocent, "order 12345 for course-9");
  assert.equal(redactions.length, 5);
});

test("redaction: non-Luhn digit strings and normal numbers survive", () => {
  const { value } = redact({ ref: "4242 4242 4242 4241", amount: 1500, year: 2026 });
  assert.equal(value.ref, "4242 4242 4242 4241");
  assert.equal(value.amount, 1500);
});

test("context.ip is fingerprinted, never stored raw; requestId kept", () => {
  const s = svc();
  const { entry } = s.append(ev({ context: { ip: "203.0.113.7", requestId: "req-1" } }));
  assert.match(entry.context.ipHash, /^[0-9a-f]{64}$/);
  assert.equal(entry.context.requestId, "req-1");
  assert.ok(!JSON.stringify(entry).includes("203.0.113.7"));
  const keyed = svc({ ipHashKey: "test-only-ip-hash-key-0123456789abcdef" });
  assert.notEqual(keyed.append(ev({ context: { ip: "203.0.113.7" } })).entry.context.ipHash, entry.context.ipHash);
});

// ---- query ----------------------------------------------------------------

test("query: filters, honest totalMatching, cursor pagination both orders", () => {
  const s = svc();
  seed(s, 3);
  s.append(ev({ actorId: "admin-1", actorType: "admin", action: "billing.invoice_paid", resourceType: "invoice", outcome: "failure" }));
  assert.equal(s.query("tenant-a", { actorId: "user-1" }).totalMatching, 3);
  assert.equal(s.query("tenant-a", { actionPrefix: "billing." }).totalMatching, 1);
  assert.equal(s.query("tenant-a", { outcome: "failure" }).entries[0].actorId, "admin-1");
  const p1 = s.query("tenant-a", { limit: 2 });
  assert.deepEqual(p1.entries.map((e) => e.seq), [1, 2]);
  assert.equal(p1.hasMore, true); assert.equal(p1.totalMatching, 4);
  const p2 = s.query("tenant-a", { limit: 2, cursor: p1.nextCursor });
  assert.deepEqual(p2.entries.map((e) => e.seq), [3, 4]);
  assert.equal(p2.nextCursor, null);
  const desc = s.query("tenant-a", { limit: 2, order: "desc" });
  assert.deepEqual(desc.entries.map((e) => e.seq), [4, 3]);
  assert.throws(() => s.query("tenant-a", { bogus: 1 }), /unknown query filter/);
  assert.throws(() => s.query("tenant-a", { limit: 0 }), /limit/);
});

test("query: occurredAt range is [from, to)", () => {
  const s = svc();
  s.append(ev({ occurredAt: new Date(clock - 2 * DAY).toISOString() }));
  s.append(ev({ occurredAt: new Date(clock - DAY).toISOString() }));
  const r = s.query("tenant-a", {
    from: new Date(clock - 2 * DAY).toISOString(), to: new Date(clock - DAY).toISOString(),
  });
  assert.equal(r.totalMatching, 1);
});

// ---- tamper detection -----------------------------------------------------

test("verify: modified, deleted, reordered, inserted entries all detected", () => {
  const s = svc();
  seed(s, 4);
  const entries = structuredClone(s.query("tenant-a", { limit: 10 }).entries);

  const modified = structuredClone(entries); modified[1].actorId = "attacker";
  let r = verifyChain(modified, { tenantId: "tenant-a" });
  assert.equal(r.valid, false);
  assert.ok(r.errors.some((e) => e.code === "HASH_MISMATCH" && e.seq === 2));

  const deleted = entries.filter((e) => e.seq !== 2);
  r = verifyChain(deleted, { tenantId: "tenant-a" });
  assert.equal(r.valid, false);
  assert.ok(r.errors.some((e) => e.code === "SEQ_GAP"));
  assert.ok(r.errors.some((e) => e.code === "PREV_HASH_MISMATCH"));

  const reordered = [entries[0], entries[2], entries[1], entries[3]];
  assert.equal(verifyChain(reordered, { tenantId: "tenant-a" }).valid, false);

  const inserted = [...entries.slice(0, 2), { ...entries[1], seq: 99 }, ...entries.slice(2)];
  assert.equal(verifyChain(inserted, { tenantId: "tenant-a" }).valid, false);

  const wrongTenant = verifyChain(entries, { tenantId: "tenant-b" });
  assert.equal(wrongTenant.valid, false);
});

test("verify: tail truncation needs an anchored checkpoint, and says so", () => {
  const s = svc();
  seed(s, 3);
  const head = s.head("tenant-a");
  const truncated = structuredClone(s.query("tenant-a").entries).slice(0, 2);
  const blind = verifyChain(truncated, { tenantId: "tenant-a" });
  assert.equal(blind.valid, true); assert.equal(blind.truncationChecked, false);
  const anchored = verifyChain(truncated, { tenantId: "tenant-a", expectedHeadHash: head.hash, expectedCount: 3 });
  assert.equal(anchored.valid, false);
  assert.ok(anchored.errors.some((e) => e.code === "HEAD_MISMATCH"));
  assert.ok(anchored.errors.some((e) => e.code === "COUNT_MISMATCH"));
  assert.equal(s.verify("tenant-a", { expectedHeadHash: head.hash }).valid, true);
});

test("restore: load into empty tenant, verify catches tampered source", () => {
  const s = svc(); seed(s, 3);
  const rows = structuredClone(s.query("tenant-a").entries);
  rows[0].metadata.i = 999;
  const restored = svc();
  restored.store.load("tenant-a", rows);
  assert.equal(restored.verify("tenant-a").valid, false);
  assert.throws(() => restored.store.load("tenant-a", rows), /already has/);
});

// ---- export ---------------------------------------------------------------

test("export: json envelope verifies offline; truncated/filtered are honest", () => {
  const s = svc(); seed(s, 3);
  const out = s.export("tenant-a");
  assert.equal(out.count, 3); assert.equal(out.totalMatching, 3);
  assert.equal(out.truncated, false); assert.equal(out.chainVerifiable, true);
  const parsed = JSON.parse(out.content);
  assert.equal(verifyChain(parsed.entries, {
    tenantId: "tenant-a", anchor: parsed.anchor, expectedHeadHash: parsed.headHash,
  }).valid, true);

  const capped = s.export("tenant-a", { limit: 2 });
  assert.equal(capped.truncated, true); assert.equal(capped.totalMatching, 3);
  assert.equal(capped.chainVerifiable, false);
  const filtered = s.export("tenant-a", { actorId: "nobody" });
  assert.equal(filtered.count, 0); assert.equal(filtered.chainVerifiable, false);
  assert.throws(() => s.export("tenant-a", { format: "xml" }), /format/);
});

test("export: jsonl rows and csv escaping + formula-injection guard", () => {
  const s = svc();
  s.append(ev({ resourceId: "=SUM(A1)", metadata: { note: 'a, "quoted"' } }));
  const jsonl = s.export("tenant-a", { format: "jsonl" });
  assert.equal(JSON.parse(jsonl.content.trim()).seq, 1);
  const csv = s.export("tenant-a", { format: "csv" }).content;
  assert.ok(csv.startsWith("seq,id,tenantId,"));
  assert.ok(csv.includes("'=SUM(A1)")); // leading = neutralised
  assert.ok(csv.includes('\\""quoted\\""')); // JSON-escaped quotes, CSV-doubled
});

// ---- retention & legal hold -----------------------------------------------

test("retention: prefix-only purge, anchor keeps remaining chain verifiable, seq continues", () => {
  clock = Date.UTC(2026, 0, 1, 12);
  const s = svc({ retentionDays: 30 });
  seed(s, 2);                                    // recorded Jan 1
  clock = Date.UTC(2026, 1, 15, 12);             // 45 days later
  seed(s, 1);                                    // recorded Feb 15
  const dry = s.applyRetention("tenant-a", { by: "ops-1", reason: "policy", dryRun: true });
  assert.equal(dry.eligible, 2); assert.equal(dry.purged, 0); assert.equal(s.count("tenant-a"), 3);

  const r = s.applyRetention("tenant-a", { by: "ops-1", reason: "policy" });
  assert.equal(r.purged, 2);
  assert.equal(r.anchor.throughSeq, 2);
  assert.equal(s.count("tenant-a"), 1);
  assert.equal(s.verify("tenant-a").valid, true); // anchored verification
  const next = s.append(ev()).entry;
  assert.equal(next.seq, 4);                       // seq never reused
  assert.equal(s.verify("tenant-a").valid, true);
  clock = Date.UTC(2026, 0, 15, 12);
});

test("retention: floor, actor/reason required, nothing eligible = honest zero", () => {
  const s = svc();
  seed(s, 1);
  assert.throws(() => s.applyRetention("tenant-a", { by: "ops", reason: "x", retentionDays: 7 }), /at least 30/);
  assert.throws(() => s.applyRetention("tenant-a", { reason: "x" }), /actor/);
  assert.throws(() => s.applyRetention("tenant-a", { by: "ops" }), /reason/);
  const r = s.applyRetention("tenant-a", { by: "ops", reason: "policy" });
  assert.equal(r.purged, 0); assert.equal(r.eligible, 0);
});

test("legal hold blocks purge absolutely until released with reason", () => {
  clock = Date.UTC(2026, 0, 1, 12);
  const s = svc({ retentionDays: 30 });
  seed(s, 1);
  s.setLegalHold("tenant-a", { by: "legal-1", reason: "case 42" });
  clock = Date.UTC(2026, 2, 1, 12);
  assert.throws(() => s.applyRetention("tenant-a", { by: "ops", reason: "policy" }),
    (e) => e.code === "LEGAL_HOLD");
  assert.equal(s.count("tenant-a"), 1);
  assert.throws(() => s.releaseLegalHold("tenant-a", { by: "legal-1" }), /reason/);
  s.releaseLegalHold("tenant-a", { by: "legal-1", reason: "case closed" });
  assert.equal(s.applyRetention("tenant-a", { by: "ops", reason: "policy" }).purged, 1);
  assert.equal(s.head("tenant-a").seq, 1); // anchor preserves head after full purge
  assert.equal(s.verify("tenant-a").valid, true);
  clock = Date.UTC(2026, 0, 15, 12);
});

// ---- kill-switch: reads stay ----------------------------------------------

test("kill-switch: append/export stop, query/get/head/verify reads stay", () => {
  const ks = new KillSwitch();
  const s = svc({ killSwitch: ks });
  seed(s, 2);
  ks.set("module", false, { by: "ops-1", reason: "incident" });
  assert.throws(() => s.append(ev()), (e) => e.code === "MODULE_DISABLED");
  assert.throws(() => s.export("tenant-a"), (e) => e.code === "MODULE_DISABLED");
  assert.throws(() => s.applyRetention("tenant-a", { by: "ops", reason: "x" }), /disabled/);
  // Reads stay:
  assert.equal(s.query("tenant-a").totalMatching, 2);
  assert.equal(s.get("tenant-a", 1).seq, 1);
  assert.equal(s.head("tenant-a").seq, 2);
  assert.equal(s.verify("tenant-a").valid, true);
  // Protective legal hold can still be set while disabled:
  s.setLegalHold("tenant-a", { by: "legal-1", reason: "incident" });
  ks.set("module", true, { by: "ops-1" });
  assert.equal(s.append(ev()).status, "appended");
});

test("kill-switch: append flag alone stops writes, export flag alone stops export", () => {
  const ks = new KillSwitch({ flags: { append: false } });
  const s = svc({ killSwitch: ks });
  assert.throws(() => s.append(ev()), /disabled \(append\)/);
  assert.equal(s.export("tenant-a").count, 0);
  ks.set("append", true, { by: "ops" });
  ks.set("export", false, { by: "ops", reason: "leak review" });
  assert.equal(s.append(ev()).status, "appended");
  assert.throws(() => s.export("tenant-a"), /disabled \(export\)/);
  assert.equal(s.query("tenant-a").totalMatching, 1); // reads stay
  assert.throws(() => ks.set("append", false, { by: "ops" }), /reason/);
  assert.throws(() => ks.set("nope", true, { by: "ops" }), /unknown/);
});
