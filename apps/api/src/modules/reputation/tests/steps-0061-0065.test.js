import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ReputationService, presentExplanation,
  createReputationRoutes } from "../index.js";

const DAY = 86_400_000;
let seq = 0;
const key = () => `idem61-${++seq}-abcdefgh`;
const review = (actorId, subjectId, rating = 5, over = {}) => ({
  actorId, subjectId, type: "review", context: "commerce", rating,
  referenceId: `order-${++seq}`, idempotencyKey: key(), ...over });
const svc = (over = {}) => new ReputationService({
  credentialSecret: "test-secret-0123456789abcdef0123456789", ...over });

// --- explanation: the subject can see every reason -------------------

test("explanation: rows sum to raw, statuses and appeal info are honest", () => {
  const s = svc();
  s.recordEvent(review("fan1", "s1", 5));
  const bad = s.recordEvent(review("critic1", "s1", 1)).entry;
  s.recordEvent(review("fan1", "s1", 4)); // repeat actor diminishes
  const ex = s.getExplanation("s1", { viewerId: "s1" });
  assert.equal(ex.totals.matches, true);
  assert.ok(Math.abs(ex.totals.rowsRaw - ex.raw) <= 0.01);
  assert.equal(ex.rows.length, 3);
  assert.ok(ex.rows.every((r) => r.status === "counted"));
  assert.ok(ex.rows.every((r) => r.label.bn && r.label.en));
  const badRow = ex.rows.find((r) => r.eventId === bad.id);
  assert.ok(badRow.contribution < 0);
  assert.equal(badRow.appeal.disputable, true);
  assert.ok(Date.parse(badRow.appeal.disputeWindowEndsAt) > Date.now());
  // Privacy: no actor id / reference / metadata for the subject.
  const json = JSON.stringify(ex);
  assert.ok(!json.includes("critic1") && !json.includes("order-"));
  assert.ok(badRow.actorRef.startsWith("actor-"));
  // Ops sees the actor for adjudication.
  const opsEx = s.getExplanation("s1", { viewerId: "ops1", viewerRole: "ops" });
  assert.ok(JSON.stringify(opsEx).includes("critic1"));
});

test("explanation: another member cannot read someone else's reasons", () => {
  const s = svc();
  s.recordEvent(review("a1", "s1", 1));
  assert.throws(() => s.getExplanation("s1", { viewerId: "a1" }), /only the subject/);
  assert.throws(() => s.getExplanation("s1", {}), /only the subject/);
  assert.throws(() => s.getExplanation("s1",
    { viewerId: "x", viewerRole: "member" }), /only the subject/);
});

test("explanation: empty ledger says 500 is a neutral start, bn+en", () => {
  const s = svc();
  const ex = s.getExplanation("new-user", { viewerId: "new-user" });
  assert.equal(ex.isEmpty, true);
  assert.equal(ex.score, 500);
  assert.equal(ex.rows.length, 0);
  assert.ok(ex.emptyNote.bn.includes("নিরপেক্ষ"));
  assert.ok(ex.emptyNote.en.includes("neutral"));
  const bn = presentExplanation(ex, { locale: "bn" });
  const en = presentExplanation(ex, { locale: "en" });
  assert.ok(bn.emptyMessage && en.emptyMessage);
  assert.throws(() => presentExplanation(ex, { locale: "fr" }), /locale/);
});

test("explanation: flagged/disputed/rejected rows explain themselves", () => {
  const s = svc();
  s.recordEvent(review("a", "b", 5));
  const flagged = s.recordEvent(review("b", "a", 5)).entry; // reciprocal
  let ex = s.getExplanation("a", { viewerId: "a" });
  assert.equal(ex.rows.find((r) => r.eventId === flagged.id).status,
    "flagged_pending");
  assert.equal(ex.rows.find((r) => r.eventId === flagged.id).contribution, 0);
  s.moderateEvent(flagged.id, { by: "mod1", decision: "reject",
    reason: "reciprocal praise ring", actorRole: "moderator" });
  ex = s.getExplanation("a", { viewerId: "a" });
  assert.equal(ex.rows.find((r) => r.eventId === flagged.id).status, "rejected");
  assert.equal(ex.totals.matches, true);

  const bad = s.recordEvent(review("critic", "victim", 1)).entry;
  const d = s.openDispute(bad.id, { openedBy: "victim",
    reason: "this order never happened" });
  ex = s.getExplanation("victim", { viewerId: "victim" });
  assert.equal(ex.rows.find((r) => r.eventId === bad.id).status,
    "dispute_suspended");
  assert.equal(ex.rows.find((r) => r.eventId === bad.id).appeal.disputable,
    false);
  s.transitionDispute(d.id, "under_review", { by: "mod1", actorRole: "moderator" });
  s.transitionDispute(d.id, "upheld", { by: "mod1",
    reason: "no such order exists", actorRole: "moderator" });
  ex = s.getExplanation("victim", { viewerId: "victim" });
  assert.equal(ex.rows.find((r) => r.eventId === bad.id).status,
    "dispute_upheld");
  assert.equal(s.verifyLedger().ok, true); // nothing was edited
});

test("explanation: sanction cap and missing reason are stated, not hidden", () => {
  const s = svc();
  for (let i = 0; i < 10; i++) s.recordEvent(review(`fan${i}`, "s1", 5));
  s.recordEvent({ subjectId: "s1", actorId: "ops1", type: "sanction",
    idempotencyKey: key() }, { actorRole: "ops" });
  const ex = s.getExplanation("s1", { viewerId: "s1" });
  assert.equal(ex.sanctionCapApplied, true);
  assert.ok(ex.uncappedScore > 299 && ex.score <= 299);
  const row = ex.rows.find((r) => r.type === "sanction");
  assert.equal(row.reasonMissing, true);
  const presented = presentExplanation(ex, { locale: "bn" });
  assert.ok(presented.sanctionLine);
  assert.ok(presented.rows.some((r) => r.reasonMissingText));
});

// --- defamation / appeal safeguards ----------------------------------

test("dispute: one per event ever — no suspend/withdraw/reopen cycle", () => {
  const s = svc();
  const { entry } = s.recordEvent(review("a1", "s1", 1));
  const d = s.openDispute(entry.id, { openedBy: "s1",
    reason: "this claim is false" });
  assert.equal(s.getScore("s1").events, 0);
  s.transitionDispute(d.id, "withdrawn", { by: "s1" });
  assert.equal(s.getScore("s1").events, 1);
  assert.throws(() => s.openDispute(entry.id, { openedBy: "s1",
    reason: "opening it once more" }), /already exists/);
  assert.equal(s.getScore("s1").events, 1); // stays counted
});

test("dispute: final decision cannot be re-disputed; reasons must mean something", () => {
  const s = svc();
  const { entry } = s.recordEvent(review("a1", "s1", 1));
  assert.throws(() => s.openDispute(entry.id,
    { openedBy: "s1", reason: "x" }), /10-1000/);
  const d = s.openDispute(entry.id, { openedBy: "s1",
    reason: "this claim is false" });
  s.transitionDispute(d.id, "under_review", { by: "mod1", actorRole: "moderator" });
  s.transitionDispute(d.id, "rejected", { by: "mod1",
    reason: "order record verified", actorRole: "moderator" });
  s.transitionDispute(d.id, "appealed", { by: "s1",
    reason: "new delivery evidence" });
  s.transitionDispute(d.id, "final_rejected", { by: "mod2",
    reason: "evidence is insufficient", actorRole: "moderator" });
  assert.throws(() => s.openDispute(entry.id, { openedBy: "s1",
    reason: "starting over again" }), /already exists/);
});

test("appeal: 30-day window and a different final adjudicator", () => {
  let now = Date.now();
  const s = svc({ now: () => now });
  const { entry } = s.recordEvent(review("a1", "s1", 1));
  const d = s.openDispute(entry.id, { openedBy: "s1",
    reason: "this claim is false" });
  s.transitionDispute(d.id, "under_review", { by: "mod1", actorRole: "moderator" });
  s.transitionDispute(d.id, "rejected", { by: "mod1",
    reason: "order record verified", actorRole: "moderator" });
  now += 31 * DAY;
  assert.throws(() => s.transitionDispute(d.id, "appealed",
    { by: "s1", reason: "late appeal attempt" }), /30 days/);
  now -= 31 * DAY;
  s.transitionDispute(d.id, "appealed", { by: "s1",
    reason: "new delivery evidence" });
  assert.throws(() => s.transitionDispute(d.id, "final_rejected",
    { by: "mod1", reason: "same person deciding", actorRole: "moderator" }),
    /different adjudicator/);
  s.transitionDispute(d.id, "final_rejected", { by: "mod2",
    reason: "evidence is insufficient", actorRole: "moderator" });
  assert.equal(s.getDispute(d.id).state, "final_rejected");
});

test("roles: member role cannot moderate, decide disputes, or kill the module", () => {
  const s = svc();
  s.recordEvent(review("a", "b", 5));
  const flagged = s.recordEvent(review("b", "a", 5)).entry;
  assert.throws(() => s.moderateEvent(flagged.id,
    { by: "random", decision: "clear", actorRole: "member" }), /role/);
  const bad = s.recordEvent(review("critic", "victim", 1)).entry;
  const d = s.openDispute(bad.id, { openedBy: "victim",
    reason: "this order never happened" });
  assert.throws(() => s.transitionDispute(d.id, "under_review",
    { by: "random", actorRole: "member" }), /role/);
  assert.throws(() => s.setEnabled(false,
    { by: "random", reason: "incident", actorRole: "member" }), /role/);
  assert.throws(() => s.setEnabled(false,
    { by: "mod1", reason: "incident", actorRole: "moderator" }), /role/);
  assert.equal(s.status().enabled, true);
});

test("moderation: only flagged, only once; bookkeeping cannot be forged", () => {
  const s = svc();
  const accepted = s.recordEvent(review("a1", "s1", 5)).entry;
  assert.throws(() => s.moderateEvent(accepted.id,
    { by: "mod1", decision: "reject", reason: "do not like it",
      actorRole: "moderator" }), /only a flagged/);
  for (const type of ["event_cleared", "event_rejected",
      "dispute_opened", "dispute_resolved"])
    assert.throws(() => s.recordEvent({ subjectId: "s1", actorId: "ops1",
      type, targetEventId: accepted.id, idempotencyKey: key() },
      { actorRole: "ops" }), /only by the moderation/);
  s.recordEvent(review("x", "y", 5));
  const flagged = s.recordEvent(review("y", "x", 5)).entry;
  s.moderateEvent(flagged.id, { by: "mod1", decision: "clear",
    actorRole: "moderator" });
  assert.throws(() => s.moderateEvent(flagged.id,
    { by: "mod2", decision: "reject", reason: "changed my mind now",
      actorRole: "moderator" }), /already moderated/);
});

test("targets: subject must match; sanction_lifted only lifts a sanction", () => {
  const s = svc();
  const sanction = s.recordEvent({ subjectId: "victim", actorId: "ops1",
    type: "sanction", idempotencyKey: key() }, { actorRole: "ops" }).entry;
  assert.throws(() => s.recordEvent({ subjectId: "other", actorId: "ops1",
    type: "sanction_lifted", targetEventId: sanction.id,
    idempotencyKey: key() }, { actorRole: "ops" }), /different subject/);
  const good = s.recordEvent(review("fan", "victim", 5)).entry;
  assert.throws(() => s.recordEvent({ subjectId: "victim", actorId: "ops1",
    type: "sanction_lifted", targetEventId: good.id,
    idempotencyKey: key() }, { actorRole: "ops" }), /must target a sanction/);
  assert.equal(s.getScore("victim").events, 2); // review still counts
  s.recordEvent({ subjectId: "victim", actorId: "ops1",
    type: "sanction_lifted", targetEventId: sanction.id,
    idempotencyKey: key() }, { actorRole: "ops" });
  assert.equal(s.getScore("victim").sanctionActive, false);
});

test("backdating is refused; historical import is system-only and explicit", () => {
  const s = svc();
  const old = new Date(Date.now() - 200 * DAY).toISOString();
  assert.throws(() => s.recordEvent(review("a1", "s1", 1,
    { createdAt: old })), /backdating/);
  assert.throws(() => s.recordEvent(review("a1", "s1", 1,
    { createdAt: old }), { actorRole: "member", historicalImport: true }),
    /historical import/);
  const { entry } = s.recordEvent(review("a1", "s1", 1, { createdAt: old }),
    { actorRole: "ops", historicalImport: true });
  assert.equal(entry.createdAt, old);
});

test("metadata: nested PII, PII-shaped keys and free-text dumps are refused", () => {
  const s = svc();
  for (const metadata of [
    { contact: { email: "x@y.z" } },
    { phoneNumber: "01700000000" },
    { note: "x".repeat(201) },
    { note: "bad\u202etext here" },
    Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${i}`, i])),
  ]) assert.throws(() => s.recordEvent(review("a1", "s1", 1, { metadata })),
    /metadata/);
  const ok = s.recordEvent(review("a1", "s1", 5,
    { metadata: { channel: "shop", verified: true } }));
  assert.equal(ok.entry.metadata.channel, "shop");
});

test("brigading: negative burst flags instead of zeroing the score at once", () => {
  const s = svc();
  let flagged = 0;
  for (let i = 0; i < 30; i++) {
    const r = s.recordEvent(review(`brig${i}`, "target", 1));
    if (r.flagged) flagged++;
  }
  assert.equal(flagged, 20); // first 10 count, the rest await review
  const score = s.getScore("target");
  assert.equal(score.events, 10);
  assert.ok(score.score > 0);
  const ex = s.getExplanation("target", { viewerId: "target" });
  assert.equal(ex.rows.filter((r) => r.status === "flagged_pending").length, 20);
  assert.ok(ex.rows.some((r) => r.flags.includes("negative_burst")));
});

test("retaliation: answering a 1-star with a 1-star is flagged", () => {
  const s = svc();
  s.recordEvent(review("a", "b", 1));
  const revenge = s.recordEvent(review("b", "a", 1));
  assert.equal(revenge.flagged, true);
  assert.ok(revenge.entry.flags.includes("retaliatory_negative"));
  assert.equal(s.getScore("a").events, 0); // not counted until cleared
});

test("concurrent duplicate submissions append exactly one entry", async () => {
  const s = svc();
  const ev = review("a1", "s1", 5);
  const results = await Promise.all([
    Promise.resolve().then(() => s.recordEvent(ev)),
    Promise.resolve().then(() => s.recordEvent(ev)),
    Promise.resolve().then(() => s.recordEvent(ev)),
  ]);
  assert.equal(s.ledger.size, 1);
  assert.equal(results.filter((r) => r.duplicate).length, 2);
  assert.equal(s.verifyLedger().ok, true);
});

test("negative floor: score never goes below zero", () => {
  const s = svc({ limits: { subjectNegativePerHour: 1000 } });
  for (let i = 0; i < 40; i++) s.recordEvent(review(`critic${i}`, "bad", 1));
  const score = s.getScore("bad");
  assert.ok(score.score >= 0);
  assert.equal(score.tier, "at_risk");
});

// --- routes (reputation-owned table; not yet mounted by wiring) ------

test("routes: explanation is session-bound, bn/en, actor never from body", async () => {
  const s = svc();
  const routes = createReputationRoutes(s, {
    can: (id, code) => id === "mod1" && code === "platform.content.moderate",
  });
  const find = (method, path) =>
    routes.find((r) => r.method === method && r.path === path);
  const post = find("POST", "/api/v1/reputation/events");
  const created = await post.handler({ accountId: "reviewer1", body: {
    subjectId: "seller1", actorId: "seller1", type: "review",
    context: "commerce", rating: 1, referenceId: "order-99",
    idempotencyKey: "route-key-0001", createdAt: "2020-01-01T00:00:00Z",
  } });
  assert.equal(created.status, 201);
  assert.equal(created.body.entry.actorId, "reviewer1"); // session wins
  assert.ok(Date.parse(created.body.entry.createdAt) > Date.parse("2025-01-01"));

  const explain = find("GET", "/api/v1/reputation/me/explanation");
  const mine = await explain.handler({ accountId: "seller1",
    query: { locale: "en" } });
  assert.equal(mine.body.presentation.locale, "en");
  assert.equal(mine.body.explanation.rows.length, 1);
  assert.ok(!JSON.stringify(mine.body).includes("reviewer1"));
  const bn = await explain.handler({ accountId: "seller1", query: {} });
  assert.equal(bn.body.presentation.locale, "bn");
  await assert.rejects(() => explain.handler({ accountId: null, query: {} }),
    (e) => e.status === 401);

  // A member calling the moderate handler is refused by the service
  // role check even if the host forgot the permission gate.
  s.recordEvent(review("p", "q", 5));
  const flagged = s.recordEvent(review("q", "p", 5)).entry;
  const moderate = find("POST", "/api/v1/reputation/events/:id/moderate");
  await assert.rejects(() => moderate.handler({ accountId: "random",
    params: { id: flagged.id }, body: { decision: "clear" } }),
    (e) => e.status === 403);
  const cleared = await moderate.handler({ accountId: "mod1",
    params: { id: flagged.id }, body: { decision: "clear" } });
  assert.equal(cleared.status, 200);
});

// --- migration shape (static; no live PostgreSQL exercised) ----------

test("migration 0002: deny-all RLS, one dispute per event, reason check", () => {
  const sql = readFileSync(new URL(
    "../migrations/0002_reputation_ledger_safeguards.sql", import.meta.url),
    "utf8");
  for (const table of ["reputation_events", "reputation_disputes",
      "reputation_badges", "reputation_privacy", "reputation_module_state"]) {
    assert.ok(sql.includes(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`), table);
    assert.ok(sql.includes(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`), table);
  }
  assert.ok(!/CREATE POLICY/.test(sql), "deny-all means no policy");
  assert.ok(sql.includes("reputation_disputes_one_per_event"));
  assert.ok(sql.includes("reputation_disputes_reason_meaningful"));
  const down = readFileSync(new URL(
    "../migrations/0002_reputation_ledger_safeguards.down.sql",
    import.meta.url), "utf8");
  assert.ok(down.includes("DISABLE ROW LEVEL SECURITY"));
});

test("appeal semantics: final_* is the dispute outcome, both directions", () => {
  // Upheld (event excluded) -> actor appeals -> final_rejected
  // reverses the first decision: the event counts again.
  const s = svc();
  const { entry } = s.recordEvent(review("a1", "s1", 1));
  const d = s.openDispute(entry.id, { openedBy: "s1",
    reason: "this claim is false" });
  s.transitionDispute(d.id, "under_review", { by: "mod1", actorRole: "moderator" });
  s.transitionDispute(d.id, "upheld", { by: "mod1",
    reason: "no order record found", actorRole: "moderator" });
  assert.equal(s.getScore("s1").events, 0);
  s.transitionDispute(d.id, "appealed", { by: "a1",
    reason: "order record attached" });
  s.transitionDispute(d.id, "final_rejected", { by: "mod2",
    reason: "record matches the order", actorRole: "moderator" });
  assert.equal(s.getScore("s1").events, 1);
  const ex = s.getExplanation("s1", { viewerId: "s1" });
  assert.equal(ex.rows.find((r) => r.eventId === entry.id).status, "counted");
});
