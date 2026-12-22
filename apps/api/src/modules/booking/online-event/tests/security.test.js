import { test } from "node:test";
import assert from "node:assert/strict";
import { createOnlineEventService } from "../service.js";
import { createOnlineEventRoutes } from "../routes.js";

const T0 = Date.parse("2027-01-05T09:00:00Z");
const organizer = { tenantId: "t1", actorId: "org1", role: "organizer", ageBand: "adult" };
const otherOrganizer = { tenantId: "t1", actorId: "org2", role: "organizer", ageBand: "adult" };
const admin = { tenantId: "t1", actorId: "admin1", role: "institution_admin", ageBand: "adult" };
const learner = (id, extra = {}) => ({ tenantId: "t1", actorId: id, role: "learner", ageBand: "adult", ...extra });
function make(opts = {}) {
  let clock = T0, n = 0;
  const svc = createOnlineEventService({ now: () => clock, idGen: (p) => `${p}_${++n}`, ...opts });
  return { svc, set: (ms) => { clock = ms; } };
}
const eventInput = (extra = {}) => ({
  kind: "webinar", titleBn: "ওয়েবিনার", titleEn: "Webinar", publish: true,
  sessions: [{ id: "s1", startsAt: "2027-01-06T09:00:00Z", endsAt: "2027-01-06T10:00:00Z" }],
  capacity: 2, priceMinor: 0, currency: "BDT", ...extra,
});

test("ভাড়াটে বিচ্ছিন্নতা: অন্য ভাড়াটের ইভেন্ট, স্লাগ, নিবন্ধন, তালিকা সব NOT_FOUND", async () => {
  const { svc } = make();
  const e = svc.createEvent(organizer, eventInput());
  const r = svc.register(learner("a1"), e.id);
  const outsider = { tenantId: "t2", actorId: "a1", role: "learner", ageBand: "adult" };
  const outsiderAdmin = { tenantId: "t2", actorId: "admin9", role: "platform_admin", ageBand: "adult" };
  assert.throws(() => svc.getEventBySlug(outsider, e.slug), (x) => x.code === "NOT_FOUND");
  assert.throws(() => svc.register(outsider, e.id), (x) => x.code === "NOT_FOUND");
  assert.throws(() => svc.listRegistrations(outsiderAdmin, e.id), (x) => x.code === "NOT_FOUND");
  assert.throws(() => svc.cancelEvent(outsiderAdmin, e.id), (x) => x.code === "NOT_FOUND");
  await assert.rejects(() => svc.confirm(outsider, r.id), (x) => x.code === "NOT_FOUND");
  assert.equal(svc.listEvents(outsider).total, 0);
  assert.equal(svc.auditTrail(outsiderAdmin).total, 0);
  assert.equal(svc.stats(outsiderAdmin).events, 0);
});

test("ভূমিকা সীমানা: অন্য আয়োজক তালিকা/বাতিল/উপস্থিতি পায় না, শিক্ষার্থী ইভেন্ট বানায় না", () => {
  const { svc } = make();
  const e = svc.createEvent(organizer, eventInput());
  assert.throws(() => svc.listRegistrations(otherOrganizer, e.id), (x) => x.code === "FORBIDDEN");
  assert.throws(() => svc.cancelEvent(otherOrganizer, e.id), (x) => x.code === "FORBIDDEN");
  assert.throws(() => svc.attendanceSummary(otherOrganizer, e.id), (x) => x.code === "FORBIDDEN");
  assert.throws(() => svc.updateEvent(otherOrganizer, e.id, { capacity: 5 }), (x) => x.code === "FORBIDDEN");
  assert.throws(() => svc.createEvent(learner("a1"), eventInput({ titleEn: "Other" })), (x) => x.code === "FORBIDDEN");
  assert.throws(() => svc.register(organizer, e.id), (x) => x.code === "FORBIDDEN");
  assert.equal(svc.listRegistrations(admin, e.id).total, 0);
});

test("শরীরে পরিচয়/অর্থ/আসন ঢোকানো প্রত্যাখ্যান; যোগাযোগের তথ্য শিরোনামে নয়", () => {
  const { svc } = make();
  const e = svc.createEvent(organizer, eventInput());
  for (const body of [{ tenantId: "t2" }, { role: "platform_admin" }, { paid: true },
    { seatNo: 1 }, { ageBand: "adult" }, { guardianConsent: true }, { email: "a@b.com" },
    { joinToken: "x" }, { state: "confirmed" }])
    assert.throws(() => svc.register(learner("a1"), e.id, body), (x) => x.code === "FORBIDDEN_FIELD");
  assert.throws(() => svc.createEvent(organizer, eventInput({ titleEn: "Mail me a@b.com" })),
    (x) => x.code === "VALIDATION");
  assert.throws(() => svc.createEvent(organizer, eventInput({ descriptionEn: "see https://example.com" })),
    (x) => x.code === "VALIDATION");
});

test("শিশু নিরাপত্তা: সম্মতি ছাড়া নয়, অজানা বয়স নয়, নীতি ছাড়া শিশু-ইভেন্ট নয়, অপ্রাপ্তবয়স্ক আয়োজক নয়", async () => {
  const { svc } = make();
  const adultOnly = svc.createEvent(organizer, eventInput());
  const minor = (extra = {}) => learner("m1", { ageBand: "minor", ...extra });
  assert.throws(() => svc.register(minor({ guardianConsent: true }), adultOnly.id), (x) => x.code === "CHILD_SAFETY");
  assert.throws(() => svc.register(learner("u1", { ageBand: "unknown" }), adultOnly.id), (x) => x.code === "CHILD_SAFETY");
  assert.throws(() => svc.createEvent(organizer, eventInput({ titleEn: "Kids", allowsMinor: true })),
    (x) => x.code === "CHILD_SAFETY");
  assert.throws(() => svc.createEvent(organizer, eventInput({
    titleEn: "Kids", allowsMinor: true, guardianWelcome: true,
    safeguardingPolicy: "recorded", chatPolicy: "private_chat",
  })), (x) => x.code === "CHILD_SAFETY");
  const kids = svc.createEvent(organizer, eventInput({
    titleEn: "Kids Class", allowsMinor: true, guardianWelcome: true,
    safeguardingPolicy: "recorded_and_guardian_present", chatPolicy: "moderated_public",
  }));
  assert.throws(() => svc.register(minor(), kids.id), (x) => x.code === "CHILD_SAFETY");
  const r = svc.register(minor({ guardianConsent: true }), kids.id);
  assert.equal(r.isMinor, true);
  await svc.confirm(minor({ guardianConsent: true }), r.id);
  assert.throws(() => svc.createEvent({ ...organizer, actorId: "org9", ageBand: "minor" },
    eventInput({ titleEn: "Nope" })), (x) => x.code === "CHILD_SAFETY");
});

test("যোগদান লিংক ভাগ: টোকেন জানলেও অন্যের অধিবেশন দিয়ে চেক-ইন নয়; ঘূর্ণনে পুরোনো মরে, প্রত্যাহারে বন্ধ", async () => {
  const { svc, set } = make();
  const e = svc.createEvent(organizer, eventInput());
  const r = svc.register(learner("a1"), e.id);
  await svc.confirm(learner("a1"), r.id);
  const token = svc.getJoinLink(learner("a1"), r.id).joinToken;
  set(Date.parse("2027-01-06T09:05:00Z"));
  assert.throws(() => svc.checkIn(learner("a2"), r.id, { sessionId: "s1", joinToken: token }),
    (x) => x.code === "FORBIDDEN");
  assert.throws(() => svc.checkIn(learner("a1"), r.id, { sessionId: "s1", joinToken: "guessed" }),
    (x) => x.code === "JOIN_TOKEN_INVALID");
  svc.rotateJoinLink(learner("a1"), r.id);
  assert.throws(() => svc.checkIn(learner("a1"), r.id, { sessionId: "s1", joinToken: token }),
    (x) => x.code === "JOIN_TOKEN_INVALID");
  const fresh = svc.getJoinLink(learner("a1"), r.id).joinToken;
  assert.notEqual(fresh, token);
  svc.revokeJoinLink(organizer, r.id);
  assert.throws(() => svc.getJoinLink(learner("a1"), r.id), (x) => x.code === "JOIN_REVOKED");
  assert.throws(() => svc.checkIn(learner("a1"), r.id, { sessionId: "s1", joinToken: fresh }),
    (x) => x.code === "JOIN_REVOKED");
  // Organizer listing never carries any token.
  assert.equal(JSON.stringify(svc.listRegistrations(organizer, e.id)).includes(fresh), false);
});

test("স্থগিত আয়োজক: নিবন্ধন বন্ধ, নিশ্চিতের অধিকার থাকে; স্থগিত অ্যাকাউন্ট নতুন কাজ পারে না", async () => {
  const { svc } = make();
  const e = svc.createEvent(organizer, eventInput());
  const r = svc.register(learner("a1"), e.id);
  await svc.confirm(learner("a1"), r.id);
  assert.throws(() => svc.suspendOrganizer(organizer, e.id), (x) => x.code === "FORBIDDEN");
  const suspended = svc.suspendOrganizer(admin, e.id);
  assert.equal(suspended.state, "closed"); assert.equal(suspended.organizerSuspended, true);
  assert.throws(() => svc.register(learner("a2"), e.id), (x) => x.code === "EVENT_CLOSED");
  assert.ok(svc.getJoinLink(learner("a1"), r.id).joinToken);
  assert.throws(() => svc.createEvent({ ...organizer, actorId: "org3", accountSuspended: true },
    eventInput({ titleEn: "Nope" })), (x) => x.code === "ACCOUNT_SUSPENDED");
  const e2 = svc.createEvent(organizer, eventInput({ titleEn: "Second" }));
  assert.throws(() => svc.register(learner("a9", { accountSuspended: true }), e2.id),
    (x) => x.code === "ACCOUNT_SUSPENDED");
});

test("রুট স্তর: অধিবেশন ছাড়া নয়, ত্রুটিতে ভিতরের বিবরণ বা টোকেন ফাঁস নয়", async () => {
  const { svc } = make();
  const handle = createOnlineEventRoutes(svc);
  const anon = await handle({ method: "GET", path: "/api/online-events", actor: {} });
  assert.equal(anon.status, 403);
  const e = svc.createEvent(organizer, eventInput());
  const r = svc.register(learner("a1"), e.id);
  await svc.confirm(learner("a1"), r.id);
  const token = svc.getJoinLink(learner("a1"), r.id).joinToken;
  const stolen = await handle({ method: "GET",
    path: `/api/online-events/registrations/${r.id}/join-link`, actor: learner("a2") });
  assert.equal(stolen.status, 403);
  assert.equal(JSON.stringify(stolen.body).includes(token), false);
  const forged = await handle({ method: "POST", path: `/api/online-events/${e.id}/register`,
    actor: learner("a3"), body: { tenantId: "t2", paid: true } });
  assert.equal(forged.status, 400); assert.equal(forged.body.error.code, "FORBIDDEN_FIELD");
});

test("দ্বৈত নিবন্ধন ও ধারণ-সীমা: একই ব্যক্তি এক ইভেন্টে একবারই", () => {
  const { svc } = make({ maxActiveHoldsPerActor: 1 });
  const e1 = svc.createEvent(organizer, eventInput());
  const e2 = svc.createEvent(organizer, eventInput({ titleEn: "Second" }));
  svc.register(learner("a1"), e1.id);
  assert.throws(() => svc.register(learner("a1"), e1.id), (x) => x.code === "ALREADY_REGISTERED");
  assert.throws(() => svc.register(learner("a1"), e2.id), (x) => x.code === "HOLD_LIMIT");
});
