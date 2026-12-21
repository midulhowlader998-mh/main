import { test } from "node:test";
import assert from "node:assert/strict";
import { FreelanceWorkService, scanModeration } from "../service.js";
import { createFreelanceWorkRoutes } from "../routes.js";

const NOW = Date.parse("2027-01-01T00:00:00.000Z");
const client = { tenantId: "t1", accountId: "client1", role: "client", adultVerified: true };
const guest = { tenantId: "t1", role: "guest" };
const moderator = { tenantId: "t1", accountId: "mod1", role: "moderator", adultVerified: true };
const paid = { verify: async () => ({ verified: true, reference: "payref-secret-1" }) };
const svc = (opts = {}) =>
  new FreelanceWorkService({ now: () => NOW, paymentVerification: paid, ...opts });
const input = (over = {}) => ({
  titleBn: "ওয়েবসাইট বানানো", titleEn: "Build a website",
  descriptionBn: "ছোট ব্যবসার ওয়েবসাইট বানাতে হবে।",
  descriptionEn: "Build a small business website.",
  deliveryCriteriaBn: "সোর্স ফাইল ও নির্দেশিকা।",
  deliveryCriteriaEn: "Source files and a guide.",
  category: "web-design", skills: ["html"], languages: ["bn", "en"],
  budgetType: "fixed", budgetMinor: 100000, currency: "BDT",
  milestones: [],
  proposalDeadline: "2027-01-10T00:00:00.000Z",
  deliveryDeadline: "2027-01-20T00:00:00.000Z",
  ...over,
});
const throwsCode = (fn, c) => assert.throws(fn, (e) => e.code === c);

test("প্রকাশ্য দৃশ্যে clientId/paymentRef/hold কারণ ফাঁস নয়", async () => {
  const s = svc();
  const j = s.createJob(client, input());
  await s.publishJob(client, j.id, {});
  const pub = JSON.stringify(s.getJob(guest, j.id));
  assert.doesNotMatch(pub, /client1|payref-secret-1/);
  const list = JSON.stringify(s.listJobs(guest, {}));
  assert.doesNotMatch(list, /client1|payref-secret-1/);
  s.holdJob(moderator, j.id, { reasonCode: "fraud-check", reason: "internal note" });
  const owner = JSON.stringify(s.getJob(client, j.id));
  assert.doesNotMatch(owner, /fraud-check|internal note/);
});

test("ত্রুটি বার্তায় সারির তথ্য নয়, bn+en দুটোই আছে", async () => {
  const s = svc();
  const handle = createFreelanceWorkRoutes(s);
  const r = await handle({
    method: "POST", path: "/api/jobs", actor: client,
    body: input({ descriptionEn: "mail secret-person@example.com" }),
  });
  assert.equal(r.body.error.code, "MODERATION_BLOCKED");
  assert.ok(r.body.error.message.bn && r.body.error.message.en);
  assert.doesNotMatch(JSON.stringify(r.body), /secret-person/);
});

test("tenant বিচ্ছিন্নতা: তালিকা/খোঁজ/audit/outbox অন্য tenant-এ নয়", async () => {
  const s = svc();
  const j = s.createJob(client, input());
  await s.publishJob(client, j.id, {});
  const other = { tenantId: "t2", accountId: "mod9", role: "moderator", adultVerified: true };
  throwsCode(() => s.getJob(other, j.id), "NOT_FOUND");
  throwsCode(() => s.listAudit(other, j.id), "NOT_FOUND");
  throwsCode(() => s.listOutbox(other, j.id), "NOT_FOUND");
  assert.equal(s.searchJobs(other, { q: "website" }).total, 0);
  assert.equal(s.moderationQueue(other).total, 0);
});

test("ভুয়া কাজ দিয়ে তথ্য হাতানো: যোগাযোগ চাওয়া সব রূপে আটকায়", () => {
  for (const t of [
    "Send your CV and phone number to apply",
    "আপনার নম্বর পাঠান, কল করব",
    "message me directly for the real brief",
    "apply via telegram channel",
  ]) {
    const codes = scanModeration([t]);
    assert.ok(codes.length > 0, t);
  }
  assert.deepEqual(scanModeration(["Design a logo, deliver SVG files"]), []);
});

test("payload দিয়ে ভূমিকা/tenant/adultVerified বাড়ানো যায় না", async () => {
  const s = svc();
  const handle = createFreelanceWorkRoutes(s);
  const minor = { ...client, adultVerified: false };
  const created = await handle({
    method: "POST", path: "/api/jobs", actor: minor,
    body: { ...input(), adultVerified: true, role: "owner" },
  });
  assert.equal(created.status, 201);
  const pub = await handle({
    method: "POST", path: `/api/jobs/${created.body.id}/publish`,
    actor: minor, body: { adultVerified: true },
  });
  assert.equal(pub.status, 403);
  assert.equal(pub.body.error.code, "ADULT_VERIFICATION_REQUIRED");
});

test("অজানা পথ 404, ভুল পদ্ধতি 405, লগইন ছাড়া তৈরি 401", async () => {
  const handle = createFreelanceWorkRoutes(svc());
  assert.equal((await handle({ method: "GET", path: "/api/nope", actor: guest })).status, 404);
  assert.equal((await handle({ method: "DELETE", path: "/api/jobs", actor: client })).status, 405);
  const r = await handle({ method: "POST", path: "/api/jobs", actor: guest, body: input() });
  assert.equal(r.status, 401);
});

test("মডারেটর অন্যের খসড়া দেখতে পান না; খোঁজে ছাঁকনি চলে", async () => {
  const s = svc();
  const j = s.createJob(client, input());
  throwsCode(() => s.getJob(moderator, j.id), "NOT_FOUND");
  await s.publishJob(client, j.id, {});
  assert.equal(s.searchJobs(guest, { q: "website", category: "web-design" }).total, 1);
  assert.equal(s.searchJobs(guest, { q: "website", category: "graphic-design" }).total, 0);
  assert.equal(s.searchJobs(guest, { q: "website", skill: "python" }).total, 0);
});

test("প্রকাশিত কাজে বাজেট বাড়ালে নতুন মোটের পরিশোধ-যাচাই আবার লাগে", async () => {
  let calls = 0;
  const s = svc({ paymentVerification: { verify: async () => {
    calls += 1;
    return calls === 1 ? { verified: true, reference: "payref-1" } : { verified: false };
  } } });
  const j = s.createJob(client, input());
  await s.publishJob(client, j.id, {});
  await assert.rejects(s.updateJob(client, j.id, { budgetMinor: 200000 }),
    (e) => e.code === "PAYMENT_NOT_VERIFIED");
  assert.equal(s.getJob(client, j.id).budgetMinor, 100000);
});
