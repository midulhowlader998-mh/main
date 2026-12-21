import { test } from "node:test";
import { createHmac } from "node:crypto";
import assert from "node:assert/strict";
import { ReputationService, ReputationLedger, verifyChain, computeScore,
  decayFactor, verifyCredential } from "../index.js";

const DAY = 86_400_000;
let seq = 0;
const key = () => `idem-${++seq}-abcdefgh`;
const review = (actorId, subjectId, rating = 5, over = {}) => ({
  actorId, subjectId, type: "review", context: "commerce", rating,
  referenceId: `order-${++seq}`, idempotencyKey: key(), ...over });
const svc = (over = {}) => new ReputationService({ credentialSecret: "test-secret-0123456789abcdef0123456789", ...over });

test("ledger: hash chain verifies; tamper, deletion, reorder are detected", () => {
  const l = new ReputationLedger();
  l.append(review("a1", "s1")); l.append(review("a2", "s1", 4)); l.append(review("a3", "s2", 1));
  assert.equal(verifyChain(l.all()).ok, true);
  const tampered = l.all().map((e, i) => i === 1 ? { ...e, rating: 5 } : e);
  assert.equal(verifyChain(tampered).reason, "hash_mismatch");
  assert.equal(verifyChain(l.all().slice(1)).ok, false);
  assert.equal(verifyChain([l.all()[1], l.all()[0], l.all()[2]]).ok, false);
  assert.ok(Object.isFrozen(l.all()[0]));
});

test("ledger: idempotent retry returns same entry; conflicting reuse throws", () => {
  const s = svc(); const ev = review("a1", "s1");
  const first = s.recordEvent(ev);
  const retry = s.recordEvent(ev);
  assert.equal(retry.duplicate, true); assert.equal(retry.entry.id, first.entry.id);
  assert.equal(s.ledger.size, 1);
  assert.throws(() => s.recordEvent({ ...ev, rating: 1 }), /different event/);
});

test("validation: bad rating, missing reference, PII metadata, future date fail", () => {
  const s = svc();
  assert.throws(() => s.recordEvent(review("a", "b", 6)), /rating/);
  assert.throws(() => s.recordEvent(review("a", "b", 5, { referenceId: undefined })), /referenceId/);
  assert.throws(() => s.recordEvent(review("a", "b", 5, { metadata: { email: "x@y.z" } })), /PII/);
  assert.throws(() => s.recordEvent(review("a", "b", 5,
    { createdAt: new Date(Date.now() + DAY).toISOString() })), /future/);
  assert.throws(() => s.recordEvent(review("a", "b", 5, { context: "nope" })), /context/);
});

test("anti-gaming: self-review and duplicate reference are rejected", () => {
  const s = svc();
  assert.throws(() => s.recordEvent(review("s1", "s1")), /itself/);
  const ev = review("a1", "s1"); s.recordEvent(ev);
  assert.throws(() => s.recordEvent({ ...ev, idempotencyKey: key() }), /already recorded/);
});

test("anti-gaming: velocity limits per actor and per actor->subject", () => {
  const s = svc({ limits: { actorPerDay: 4, actorToSubjectPerDay: 2 } });
  s.recordEvent(review("a1", "s1")); s.recordEvent(review("a1", "s1"));
  assert.throws(() => s.recordEvent(review("a1", "s1")), /one subject/);
  s.recordEvent(review("a1", "s2")); s.recordEvent(review("a1", "s3"));
  assert.throws(() => s.recordEvent(review("a1", "s4")), /per day/);
});

test("anti-gaming: reciprocal praise is flagged, excluded, then clearable by moderator", () => {
  const s = svc();
  s.recordEvent(review("a", "b"));
  const flagged = s.recordEvent(review("b", "a"));
  assert.equal(flagged.flagged, true);
  assert.ok(flagged.entry.flags.includes("reciprocal_positive"));
  assert.equal(s.getScore("a").events, 0); // flagged does not count yet
  assert.throws(() => s.moderateEvent(flagged.entry.id, { by: "a", decision: "clear" }), /party/);
  s.moderateEvent(flagged.entry.id, { by: "mod1", decision: "clear" });
  assert.equal(s.getScore("a").events, 1);
  assert.equal(s.verifyLedger().ok, true);
});

test("anti-gaming: 3-cycle and positive burst are flagged", () => {
  const s = svc({ limits: { subjectPositivePerHour: 2, actorToSubjectPerDay: 9, actorPerDay: 99 } });
  s.recordEvent(review("a", "b")); s.recordEvent(review("b", "c"));
  const cyc = s.recordEvent(review("c", "a"));
  assert.ok(cyc.entry.flags.includes("positive_cycle_3"));
  s.recordEvent(review("x1", "hot")); s.recordEvent(review("x2", "hot"));
  const burst = s.recordEvent(review("x3", "hot"));
  assert.ok(burst.entry.flags.includes("positive_burst"));
});

test("score: neutral start, positives raise, negatives lower, confidence grows", () => {
  const s = svc();
  const fresh = s.getScore("new-user");
  assert.equal(fresh.score, 500); assert.equal(fresh.tier, "new"); assert.equal(fresh.confidence, 0);
  for (let i = 0; i < 10; i++) s.recordEvent(review(`fan${i}`, "star"));
  const star = s.getScore("star");
  assert.ok(star.score > 700); assert.equal(star.distinctActors, 10);
  assert.ok(star.confidence > 0.6);
  for (let i = 0; i < 5; i++) s.recordEvent(review(`critic${i}`, "bad", 1));
  assert.ok(s.getScore("bad").score < 400);
  assert.equal(s.getScore("bad").tier, "at_risk");
});

test("score: decay halves weight at half-life; old events matter less", () => {
  assert.equal(decayFactor(180 * DAY, 180), 0.5);
  const now = Date.now();
  const mk = (ageDays) => { const l = new ReputationLedger();
    for (let i = 0; i < 5; i++) l.append(review(`a${i}`, "s", 5,
      { createdAt: new Date(now - ageDays * DAY).toISOString() }));
    return computeScore(l.forSubject("s"), { now }).score; };
  assert.ok(mk(0) > mk(360));
});

test("score: repeat actor diminishes; verification counts once; context filter works", () => {
  const s = svc({ limits: { actorToSubjectPerDay: 99, actorPerDay: 99 } });
  for (let i = 0; i < 9; i++) s.recordEvent(review("one-fan", "s1"));
  const solo = s.getScore("s1");
  const s2 = svc();
  for (let i = 0; i < 9; i++) s2.recordEvent(review(`fan${i}`, "s1"));
  assert.ok(s2.getScore("s1").score > solo.score);
  assert.equal(s.getScore("s1", { context: "learning" }).events, 0);
  assert.equal(s.getScore("s1", { context: "commerce" }).events, 9);
});

test("system events need a system role; sanction caps score until lifted", () => {
  const s = svc();
  for (let i = 0; i < 10; i++) s.recordEvent(review(`fan${i}`, "s1"));
  const sanction = { subjectId: "s1", actorId: "ops1", type: "sanction",
    context: "general", idempotencyKey: key() };
  assert.throws(() => s.recordEvent(sanction), /system\/ops\/moderator/);
  const { entry } = s.recordEvent(sanction, { actorRole: "ops" });
  assert.ok(s.getScore("s1").score <= 299); assert.equal(s.getScore("s1").sanctionActive, true);
  s.recordEvent({ subjectId: "s1", actorId: "ops1", type: "sanction_lifted",
    targetEventId: entry.id, idempotencyKey: key() }, { actorRole: "ops" });
  assert.ok(s.getScore("s1").score > 700);
  assert.equal(s.verifyLedger().ok, true); // history intact, nothing edited
});

test("dispute: suspends event, upheld excludes it, no self-adjudication", () => {
  const s = svc();
  const { entry } = s.recordEvent(review("a1", "s1", 1));
  assert.ok(s.getScore("s1").score < 500);
  assert.throws(() => s.openDispute(entry.id, { openedBy: "a1", reason: "x" }), /only the subject/);
  const d = s.openDispute(entry.id, { openedBy: "s1", reason: "never delivered to this buyer" });
  assert.equal(s.getScore("s1").events, 0); // suspended while open
  assert.throws(() => s.openDispute(entry.id, { openedBy: "s1", reason: "again" }), /already exists/);
  s.transitionDispute(d.id, "under_review", { by: "mod1" });
  assert.throws(() => s.transitionDispute(d.id, "upheld", { by: "s1", reason: "me" }), /party/);
  assert.throws(() => s.transitionDispute(d.id, "upheld", { by: "mod1" }), /reason/);
  s.transitionDispute(d.id, "upheld", { by: "mod1", reason: "no order record" });
  assert.equal(s.getScore("s1").events, 0);
  assert.equal(s.verifyLedger().ok, true);
});

test("dispute: rejected restores event; loser appeals once; final decision sticks", () => {
  const s = svc();
  const { entry } = s.recordEvent(review("a1", "s1", 1));
  const d = s.openDispute(entry.id, { openedBy: "s1", reason: "this review is unfair" });
  s.transitionDispute(d.id, "under_review", { by: "mod1" });
  s.transitionDispute(d.id, "rejected", { by: "mod1", reason: "order verified" });
  assert.equal(s.getScore("s1").events, 1); // restored
  assert.throws(() => s.transitionDispute(d.id, "appealed", { by: "a1", reason: "x" }), /lost/);
  s.transitionDispute(d.id, "appealed", { by: "s1", reason: "new evidence" });
  assert.equal(s.getScore("s1").events, 0); // suspended again on appeal
  s.transitionDispute(d.id, "final_rejected", { by: "mod2", reason: "evidence insufficient" });
  assert.equal(s.getScore("s1").events, 1);
  assert.throws(() => s.transitionDispute(d.id, "appealed", { by: "s1", reason: "x" }), /cannot move/);
});

test("dispute: withdraw by opener only; old events cannot be disputed", () => {
  let now = Date.now();
  const s = svc({ now: () => now });
  const { entry } = s.recordEvent(review("a1", "s1", 2));
  const d = s.openDispute(entry.id, { openedBy: "s1", reason: "this review is wrong" });
  assert.throws(() => s.transitionDispute(d.id, "withdrawn", { by: "mod1" }), /opener/);
  s.transitionDispute(d.id, "withdrawn", { by: "s1" });
  assert.equal(s.getScore("s1").events, 1);
  // Withdrawing is final: the suspend/restore cycle cannot repeat.
  assert.throws(() => s.openDispute(entry.id,
    { openedBy: "s1", reason: "trying again here" }), /already exists/);
  const late = s.recordEvent(review("a2", "s1", 2)).entry;
  now += 91 * DAY;
  assert.throws(() => s.openDispute(late.id, { openedBy: "s1", reason: "too late now" }), /90 days/);
});

test("badges: derived, awarded once, non-permanent revoked when criteria break", () => {
  const s = svc({ limits: { subjectPositivePerHour: 100 } }); // spread-out history, not a burst
  s.recordEvent({ subjectId: "s1", actorId: "sys", type: "verification_completed",
    idempotencyKey: key() }, { actorRole: "system" });
  for (let i = 0; i < 25; i++)
    s.recordEvent({ subjectId: "s1", actorId: `buyer${i}`, type: "transaction_completed",
      context: "commerce", referenceId: `ord-${i}`, idempotencyKey: key() });
  const ids = s.getBadges("s1").map((b) => b.badgeId);
  assert.ok(ids.includes("verified_identity") && ids.includes("first_transaction")
    && ids.includes("reliable_commerce") && ids.includes("trusted_member"));
  const { entry } = s.recordEvent({ subjectId: "s1", actorId: "ops1", type: "sanction",
    idempotencyKey: key() }, { actorRole: "ops" });
  const after = s.getBadges("s1").map((b) => b.badgeId);
  assert.ok(!after.includes("trusted_member") && after.includes("verified_identity"));
  assert.ok(s.getBadges("s1", { includeRevoked: true })
    .some((b) => b.badgeId === "trusted_member" && b.revokedAt));
  void entry;
});

test("privacy: visibility, context filter, badge hiding, owner-only changes", () => {
  const s = svc();
  s.recordEvent(review("a1", "s1"));
  assert.throws(() => s.getPublicProfile("s1", {}), /not visible/); // members-only default
  assert.equal(s.getPublicProfile("s1", { viewerId: "someone" }).subjectId, "s1");
  assert.throws(() => s.setPrivacy("s1", { visibility: "public" }, { by: "a1" }), /only the subject/);
  s.setPrivacy("s1", { visibility: "private", showBadges: false,
    visibleContexts: ["learning"] }, { by: "s1" });
  assert.throws(() => s.getPublicProfile("s1", { viewerId: "someone" }), /not visible/);
  const own = s.getPublicProfile("s1", { viewerId: "s1" });
  assert.deepEqual(Object.keys(own.byContext), ["learning"]);
  assert.deepEqual(own.badges, []);
  assert.ok(!JSON.stringify(own).includes("a1")); // actor ids never exposed
});

test("portable credential: opt-in required, signed, tamper/expiry detected", () => {
  const s = svc();
  s.recordEvent(review("a1", "s1"));
  assert.throws(() => s.exportCredential("s1", { by: "s1" }), /sharePortableCredential/);
  s.setPrivacy("s1", { sharePortableCredential: true }, { by: "s1" });
  assert.throws(() => s.exportCredential("s1", { by: "a1" }), /only the subject/);
  const token = s.exportCredential("s1", { by: "s1" });
  const ok = verifyCredential(token, "test-secret-0123456789abcdef0123456789");
  assert.equal(ok.ok, true); assert.equal(ok.payload.sub, "s1");
  assert.equal(verifyCredential(token, "wrong-test-secret-0123456789abcdef").reason, "bad_signature");
  assert.equal(verifyCredential(token + "x", "test-secret-0123456789abcdef0123456789").ok, false);
  assert.equal(verifyCredential(token, "test-secret-0123456789abcdef0123456789",
    { now: Date.now() + 31 * DAY }).reason, "expired");
});

test("kill-switch: writes and credential issuance stop, reads keep working", () => {
  const s = svc();
  s.recordEvent(review("a1", "s1"));
  assert.throws(() => s.setEnabled(false, { by: "ops" }), /reason/);
  s.setEnabled(false, { by: "ops", reason: "incident" });
  assert.equal(s.status().enabled, false);
  assert.throws(() => s.recordEvent(review("a2", "s1")), /kill-switch/);
  assert.throws(() => s.setPrivacy("s1", { visibility: "public" }, { by: "s1" }), /kill-switch/);
  assert.equal(s.getScore("s1").events, 1); // read path unaffected
  s.setEnabled(true, { by: "ops" });
  s.recordEvent(review("a2", "s1"));
  assert.equal(s.getScore("s1").events, 2);
});

test("credential verify fails closed: empty/short secret, no exp, extra parts (SEC-08)", () => {
  const secret = "test-secret-0123456789abcdef0123456789";
  const now = Date.now();
  const claims = { v: 1, iss: "main-reputation", aud: "main-portable-credential",
    sub: "s1", score: 999, iat: now, exp: now + DAY };
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  // Forged with the empty key an unconfigured verifier used to accept.
  const forged = `${body}.${createHmac("sha256", "").update(body).digest("base64url")}`;
  assert.equal(verifyCredential(forged, "").ok, false);
  assert.equal(verifyCredential(forged, "").reason, "secret_not_configured");
  assert.equal(verifyCredential(forged, undefined).reason, "secret_not_configured");
  assert.equal(verifyCredential(forged, "short").reason, "secret_not_configured");
  assert.equal(verifyCredential(forged, secret).reason, "bad_signature");
  const good = `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
  assert.equal(verifyCredential(good, secret).ok, true);
  assert.equal(verifyCredential(`${good}.extra`, secret).reason, "malformed");
  assert.equal(verifyCredential(good, secret, { expectedSubject: "other" }).reason,
    "subject_mismatch");
  // No exp = never expires = refused, even correctly signed.
  const noExpBody = Buffer.from(JSON.stringify(
    { ...claims, exp: undefined })).toString("base64url");
  const noExp = `${noExpBody}.${createHmac("sha256", secret).update(noExpBody).digest("base64url")}`;
  assert.equal(verifyCredential(noExp, secret).reason, "missing_exp");
});

test("SEC-08 limits: weak secret, missing iss/aud/sub/iat, decade ttl all refused", () => {
  const secret = "test-secret-0123456789abcdef0123456789";
  const now = Date.now();
  const base = { v: 1, iss: "main-reputation", aud: "main-portable-credential",
    sub: "s1", iat: now, exp: now + DAY };
  const sign = (payload, key = secret) => {
    const b = Buffer.from(JSON.stringify(payload)).toString("base64url");
    return `${b}.${createHmac("sha256", key).update(b).digest("base64url")}`;
  };
  assert.equal(verifyCredential(sign(base), secret).ok, true);
  // 16-char secret: correctly signed, still refused (audit probe shape).
  const weak = "0123456789abcdef";
  assert.equal(verifyCredential(sign(base, weak), weak).reason, "secret_not_configured");
  assert.equal(verifyCredential(sign({ ...base, exp: now + 10 * 365 * DAY }), secret).reason,
    "ttl_exceeded", "10-year credential must not verify");
  for (const [drop, reason] of [["iss", "missing_iss"], ["aud", "missing_aud"],
      ["sub", "missing_sub"], ["iat", "missing_iat"]]) {
    const payload = { ...base }; delete payload[drop];
    assert.equal(verifyCredential(sign(payload), secret).reason, reason, drop);
  }
  assert.equal(verifyCredential(sign({ ...base, iss: "other" }), secret).reason, "issuer_mismatch");
  assert.equal(verifyCredential(sign({ ...base, aud: "other" }), secret).reason, "audience_mismatch");
  // Issuance side refuses the same shapes instead of minting them.
  const s = svc();
  s.setPrivacy("s1", { sharePortableCredential: true }, { by: "s1" });
  assert.throws(() => s.exportCredential("s1", { by: "s1", ttlMs: 10 * 365 * DAY }), /90 days/);
  const weakSvc = new ReputationService({ credentialSecret: weak });
  weakSvc.setPrivacy("s1", { sharePortableCredential: true }, { by: "s1" });
  assert.throws(() => weakSvc.exportCredential("s1", { by: "s1" }), /not configured strongly/);
});
