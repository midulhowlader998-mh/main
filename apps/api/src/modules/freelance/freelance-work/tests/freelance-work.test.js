import { test } from "node:test";
import assert from "node:assert/strict";
import { FreelanceWorkService } from "../service.js";
import { createFreelanceWorkRoutes } from "../routes.js";

const NOW = Date.parse("2027-01-01T00:00:00.000Z");
const client = { tenantId: "t1", accountId: "client1", role: "client", adultVerified: true };
const client2 = { tenantId: "t1", accountId: "client2", role: "client", adultVerified: true };
const freelancer = { tenantId: "t1", accountId: "free1", role: "freelancer", adultVerified: true };
const guest = { tenantId: "t1", role: "guest" };
const moderator = { tenantId: "t1", accountId: "mod1", role: "moderator", adultVerified: true };
const otherTenant = { tenantId: "t2", accountId: "client9", role: "client", adultVerified: true };

const paid = { verify: async () => ({ verified: true, reference: "payref-1" }) };
function svc(opts = {}) {
  return new FreelanceWorkService({ now: () => NOW, paymentVerification: paid, ...opts });
}
function jobInput(over = {}) {
  return {
    titleBn: "লোগো নকশা দরকার", titleEn: "Logo design needed",
    descriptionBn: "আমাদের ডিজিটাল দোকানের জন্য লোগো বানাতে হবে।",
    descriptionEn: "Design a logo for our digital shop.",
    deliveryCriteriaBn: "SVG ও PNG ফাইল, দুইবার সংশোধন।",
    deliveryCriteriaEn: "SVG and PNG files, two revisions.",
    category: "logo-and-branding", skills: ["logo-design", "illustrator"],
    languages: ["bn", "en"], budgetType: "fixed", budgetMinor: 500000,
    currency: "BDT",
    milestones: [
      { titleBn: "খসড়া", titleEn: "Draft", criteriaBn: "তিনটি ধারণা", criteriaEn: "Three concepts", amountMinor: 200000 },
      { titleBn: "চূড়ান্ত", titleEn: "Final", criteriaBn: "চূড়ান্ত ফাইল", criteriaEn: "Final files", amountMinor: 300000 },
    ],
    proposalDeadline: "2027-01-10T00:00:00.000Z",
    deliveryDeadline: "2027-01-20T00:00:00.000Z",
    ...over,
  };
}
async function published(s = svc(), over = {}) {
  const j = s.createJob(client, jobInput(over));
  return { s, job: await s.publishJob(client, j.id, {}) };
}
const code = (p) => assert.rejects(p, (e) => typeof e.code === "string" && e.code);
const throwsCode = (fn, c) => assert.throws(fn, (e) => e.code === c);

test("সফল পথ: খসড়া → প্রকাশ → তালিকা/বিবরণ/খোঁজে দেখা, এসক্রো সৎ অবস্থা", async () => {
  const { s, job } = await published();
  assert.equal(job.status, "published");
  assert.equal(job.acceptProposals, true);
  assert.equal(job.escrow.fundingStatus, "pending_not_connected");
  assert.equal(job.paymentVerified, true);
  const list = s.listJobs(guest, {});
  assert.equal(list.total, 1);
  assert.equal(list.items[0].clientId, undefined); // public redaction
  assert.equal(list.items[0].paymentVerified, undefined);
  assert.equal(s.getJob(freelancer, job.id).id, job.id);
  assert.equal(s.searchJobs(guest, { q: "লোগো" }).total, 1);
  assert.equal(s.searchJobs(guest, { q: "logo" }).total, 1);
  assert.equal(s.listJobs(guest, { skill: "illustrator" }).total, 1);
  assert.equal(s.listJobs(guest, { skill: "python" }).total, 0);
  assert.equal(s.listJobs(guest, { category: "logo-and-branding" }).total, 1);
});

test("খালি তালিকা সৎ: কোনো নমুনা কাজ নয়", () => {
  const s = svc();
  assert.deepEqual(s.listJobs(guest, {}).items, []);
  assert.equal(s.listJobs(guest, {}).total, 0);
});

test("পরিশোধ-যাচাই পোর্ট ছাড়া প্রকাশ 503, খসড়াতেই থাকে; অস্বীকারেও নয়", async () => {
  const s = new FreelanceWorkService({ now: () => NOW });
  const j = s.createJob(client, jobInput());
  await assert.rejects(s.publishJob(client, j.id, {}),
    (e) => e.code === "PAYMENT_VERIFICATION_NOT_CONFIGURED" && e.status === 503);
  assert.equal(s.getJob(client, j.id).status, "draft");
  const s2 = svc({ paymentVerification: { verify: async () => ({ verified: false }) } });
  const j2 = s2.createJob(client, jobInput());
  await assert.rejects(s2.publishJob(client, j2.id, {}),
    (e) => e.code === "PAYMENT_NOT_VERIFIED");
  assert.equal(s2.getJob(client, j2.id).status, "draft");
});

test("অসম্পূর্ণ খসড়া প্রকাশে বাকি ক্ষেত্রের তালিকা ফেরত", async () => {
  const s = svc();
  const j = s.createJob(client, { titleEn: "Only title" });
  const c = s.completeness(client, j.id);
  assert.equal(c.complete, false);
  assert.ok(c.missing.includes("budgetMinor"));
  await assert.rejects(s.publishJob(client, j.id, {}),
    (e) => e.code === "PUBLISH_GATE_FAILED" && e.extra.missing.includes("titleBn"));
});

test("বাজেট ছাড়া / ভগ্নাংশ বাজেট / মাইলফলক যোগফল না মিললে প্রকাশ নয়", async () => {
  const s = svc();
  throwsCode(() => s.createJob(client, jobInput({ budgetMinor: 100.5 })), "VALIDATION");
  const j = s.createJob(client, jobInput({
    milestones: [{ titleBn: "ক", titleEn: "A", criteriaBn: "ক", criteriaEn: "A", amountMinor: 1 }],
  }));
  await assert.rejects(s.publishJob(client, j.id, {}),
    (e) => e.code === "MILESTONE_SUM_MISMATCH");
});

test("hourly_cap: হার × ঘণ্টা ঊর্ধ্বসীমা, মাইলফলক তার বেশি নয়", async () => {
  const s = svc();
  const j = s.createJob(client, jobInput({
    budgetType: "hourly_cap", budgetMinor: undefined,
    hourlyRateMinor: 50000, maxHours: 10, milestones: [],
  }));
  const p = await s.publishJob(client, j.id, {});
  assert.equal(p.totalBudgetMinor, 500000);
});

test("বড় কাজে মাইলফলক কম হলে সতর্কতা-স্বীকৃতি ছাড়া প্রকাশ নয়", async () => {
  const s = svc({ largeBudgetMinor: 100000 });
  const j = s.createJob(client, jobInput({ milestones: [] }));
  await assert.rejects(s.publishJob(client, j.id, {}),
    (e) => e.code === "MILESTONE_WARNING_UNACKNOWLEDGED");
  const p = await s.publishJob(client, j.id, { acknowledgeMilestoneWarning: true });
  assert.ok(p.warnings.includes("large_job_few_milestones"));
});

test("মডারেশন: যোগাযোগ-তথ্য, বাইরে টাকা, লিংক, ফোন সংরক্ষণেই বাতিল (bn+en)", () => {
  const s = svc();
  for (const bad of [
    "Contact me on WhatsApp for details",
    "আমাকে হোয়াটসঅ্যাপে যোগাযোগ করুন",
    "Email me at someone@example.com",
    "Call 01712345678 please",
    "See https://example.com for brief",
    "Payment outside platform in cash",
    "প্ল্যাটফর্মের বাইরে টাকা দেব",
  ]) {
    throwsCode(() => s.createJob(client, jobInput({ descriptionEn: bad, descriptionBn: bad })),
      "MODERATION_BLOCKED");
  }
  assert.equal(s.myJobs(client, {}).total, 0); // nothing stored
});

test("অবৈধ কাজ ও শিশু-নিরাপত্তা বাতিল; শিশুদের জন্য নকশা বৈধ", () => {
  const s = svc();
  throwsCode(() => s.createJob(client, jobInput({
    descriptionEn: "Do my exam answers for me",
  })), "MODERATION_BLOCKED");
  throwsCode(() => s.createJob(client, jobInput({
    descriptionEn: "Looking for a teenager to work and chat on video",
  })), "CHILD_SAFETY_BLOCKED");
  const ok = s.createJob(client, jobInput({
    titleEn: "Illustrations for a children storybook app",
    descriptionEn: "Draw friendly illustrations for a children storybook app.",
  }));
  assert.equal(ok.status, "draft");
});

test("শারীরিক কাজ ও ভুয়া ক্ষেত্র ও কার্ড তথ্য বাতিল", () => {
  const s = svc();
  throwsCode(() => s.createJob(client, jobInput({ onSite: true })), "DIGITAL_ONLY");
  throwsCode(() => s.createJob(client, jobInput({ address: "Dhaka" })), "DIGITAL_ONLY");
  throwsCode(() => s.createJob(client, jobInput({ category: "plumbing" })), "VALIDATION");
  throwsCode(() => s.createJob(client, jobInput({ proposalCount: 12 })), "VALIDATION");
  throwsCode(() => s.createJob(client, jobInput({ cardNumber: "4111" })), "VALIDATION");
  throwsCode(() => s.createJob(client, jobInput({ escrowFunded: true })), "VALIDATION");
});

test("অপ্রাপ্তবয়স্ক/অযাচাইকৃত ও ফ্রিল্যান্সার ভূমিকা প্রকাশ/তৈরি পারে না", async () => {
  const s = svc();
  throwsCode(() => s.createJob(freelancer, jobInput()), "FORBIDDEN");
  const minor = { ...client, adultVerified: false };
  const j = s.createJob(minor, jobInput());
  await assert.rejects(s.publishJob(minor, j.id, {}),
    (e) => e.code === "ADULT_VERIFICATION_REQUIRED");
});

test("খসড়া অন্যের কাছে NOT_FOUND; অন্য tenant-এর প্রকাশিতও নয়", async () => {
  const s = svc();
  const j = s.createJob(client, jobInput());
  throwsCode(() => s.getJob(freelancer, j.id), "NOT_FOUND");
  throwsCode(() => s.getJob(guest, j.id), "NOT_FOUND");
  throwsCode(() => s.getJob(client2, j.id), "NOT_FOUND");
  await s.publishJob(client, j.id, {});
  throwsCode(() => s.getJob(otherTenant, j.id), "NOT_FOUND");
  assert.equal(s.listJobs(otherTenant, {}).total, 0);
});

test("অন্যের কাজ বদল/বন্ধ/বাতিল NOT_FOUND, নিজেরটা চলে", async () => {
  const { s, job } = await published();
  await assert.rejects(s.updateJob(client2, job.id, { titleEn: "Hijack" }),
    (e) => e.code === "NOT_FOUND");
  await assert.rejects(s.closeJob(client2, job.id, {}), (e) => e.code === "NOT_FOUND");
  await assert.rejects(s.cancelJob(freelancer, job.id, {}), (e) => e.code === "NOT_FOUND");
  const closed = await s.closeJob(client, job.id, {});
  assert.equal(closed.status, "proposals_closed");
  assert.equal(closed.acceptProposals, false);
  const reopened = await s.reopenJob(client, job.id, {});
  assert.equal(reopened.status, "published");
});

test("প্রকাশের পর বদল: সংস্করণ ও ইতিহাস; নিষিদ্ধ বদল বাতিল ও পুরোনো রূপ অটল", async () => {
  const { s, job } = await published();
  const edited = await s.updateJob(client, job.id, { titleEn: "Logo design needed v2" });
  assert.equal(edited.version, job.version + 1);
  const versions = s.listVersions(client, job.id).items;
  assert.ok(versions.length >= 3);
  await assert.rejects(
    s.updateJob(client, job.id, { descriptionEn: "Message me on Telegram" }),
    (e) => e.code === "MODERATION_BLOCKED");
  assert.equal(s.getJob(guest, job.id).descriptionEn,
    "Design a logo for our digital shop.");
  throwsCode(() => s.listVersions(guest, job.id), "FORBIDDEN");
});

test("প্রস্তাব থাকলে বাজেট কমানো সম্মতি ছাড়া নয়; বাড়ালে outbox জানানি", async () => {
  const stats = { stats: async () => ({ count: 2, proposerIds: ["free1", "free2"] }) };
  const { s, job } = await published(svc({ proposalStats: stats }));
  await assert.rejects(s.updateJob(client, job.id, {
    budgetMinor: 400000,
    milestones: [{ titleBn: "ক", titleEn: "A", criteriaBn: "ক", criteriaEn: "A", amountMinor: 400000 }],
  }), (e) => e.code === "CONSENT_NOT_CONFIGURED" && e.status === 503);
  assert.equal(s.getJob(client, job.id).budgetMinor, 500000);
  const raised = await s.updateJob(client, job.id, {
    budgetMinor: 600000,
    milestones: [{ titleBn: "ক", titleEn: "A", criteriaBn: "ক", criteriaEn: "A", amountMinor: 600000 }],
  });
  assert.equal(raised.budgetMinor, 600000);
  const outbox = s.listOutbox(moderator, job.id).items;
  assert.equal(outbox.length, 2);
  assert.ok(outbox.every((o) => o.status === "pending_delivery"));
});

test("সম্মতি পোর্ট সম্মতি দিলে বাজেট কমে, অস্বীকারে নয়", async () => {
  const stats = { stats: async () => ({ count: 1, proposerIds: ["free1"] }) };
  const no = svc({ proposalStats: stats, proposerConsent: { verifyConsent: async () => ({ consented: false }) } });
  const a = await published(no);
  await assert.rejects(no.updateJob(client, a.job.id, {
    budgetMinor: 400000,
    milestones: [{ titleBn: "ক", titleEn: "A", criteriaBn: "ক", criteriaEn: "A", amountMinor: 400000 }],
  }), (e) => e.code === "CONSENT_NOT_GIVEN");
  const yes = svc({ proposalStats: stats, proposerConsent: { verifyConsent: async () => ({ consented: true }) } });
  const b = await published(yes);
  const cut = await yes.updateJob(client, b.job.id, {
    budgetMinor: 400000,
    milestones: [{ titleBn: "ক", titleEn: "A", criteriaBn: "ক", criteriaEn: "A", amountMinor: 400000 }],
  });
  assert.equal(cut.budgetMinor, 400000);
});

test("প্রস্তাব থাকা অবস্থায় বন্ধ/বাতিলে প্রস্তাবকারীদের outbox জানানি", async () => {
  const stats = { stats: async () => ({ count: 1, proposerIds: ["free1"] }) };
  const { s, job } = await published(svc({ proposalStats: stats }));
  await s.cancelJob(client, job.id, {});
  const outbox = s.listOutbox(moderator, job.id).items;
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].kind, "job_cancelled");
  throwsCode(() => s.getJob(guest, job.id), "NOT_FOUND");
});

test("একই কাজ বারবার প্রকাশ স্প্যাম হিসেবে বাতিল; সক্রিয় সীমা", async () => {
  const s = svc({ maxActivePublishedPerClient: 1 });
  const j = s.createJob(client, jobInput());
  throwsCode(() => s.createJob(client, jobInput()), "DUPLICATE_JOB");
  await s.publishJob(client, j.id, {});
  const j2 = s.createJob(client, jobInput({ titleEn: "Other job", descriptionEn: "Other work." }));
  await assert.rejects(s.publishJob(client, j2.id, {}),
    (e) => e.code === "LIMIT_EXCEEDED");
});

test("মেয়াদ: sweep-এর আগেও তালিকায় নয়; sweep-এ expired ও জানানি", async () => {
  let t = NOW;
  const s = new FreelanceWorkService({ now: () => t, paymentVerification: paid });
  const j = s.createJob(client, jobInput());
  await s.publishJob(client, j.id, {});
  t = Date.parse("2027-01-11T00:00:00.000Z");
  assert.equal(s.listJobs(guest, {}).total, 0);
  throwsCode(() => s.getJob(guest, j.id), "NOT_FOUND");
  assert.equal(s.getJob(client, j.id).acceptProposals, false);
  await assert.rejects(s.expireSweep(client), (e) => e.code === "FORBIDDEN");
  assert.deepEqual(await s.expireSweep(moderator), { expired: 1 });
  assert.equal(s.getJob(client, j.id).status, "expired");
  await assert.rejects(s.reopenJob(client, j.id, {}),
    (e) => e.code === "INVALID_TRANSITION");
});

test("মডারেশন hold: প্রকাশ্য থেকে উধাও, সারি, ছাড়লে ফেরত; নিজের কাজে নয়", async () => {
  const { s, job } = await published();
  throwsCode(() => s.holdJob(client, job.id, { reasonCode: "x", reason: "y" }), "FORBIDDEN");
  throwsCode(() => s.holdJob(moderator, job.id, {}), "REASON_REQUIRED");
  const held = s.holdJob(moderator, job.id, { reasonCode: "review", reason: "Check brief" });
  assert.equal(held.status, "moderation_hold");
  throwsCode(() => s.getJob(guest, job.id), "NOT_FOUND");
  assert.equal(s.moderationQueue(moderator).total, 1);
});

test("hold ছাড় ও নিজের কাজে মডারেশন নিষেধ", async () => {
  const { s, job } = await published();
  s.holdJob(moderator, job.id, { reasonCode: "review", reason: "Check" });
  const released = s.releaseHold(moderator, job.id, {});
  assert.equal(released.status, "published");
  assert.equal(s.getJob(guest, job.id).status, "published");
  const ownMod = { ...client, role: "moderator" };
  throwsCode(() => s.holdJob(ownMod, job.id, { reasonCode: "x", reason: "y" }),
    "SELF_MODERATION_FORBIDDEN");
});

test("ভুয়া নিয়োগ নয়: এসক্রো পোর্ট ছাড়া in_progress 503; নিশ্চিত হলে চলে", async () => {
  const { s, job } = await published();
  await assert.rejects(s.markInProgress(client, job.id, {}),
    (e) => e.code === "ESCROW_NOT_CONNECTED" && e.status === 503);
  assert.equal(s.getJob(client, job.id).status, "published");

  const unfunded = svc({ escrow: { verifyFunded: async () => ({ funded: false, hireConfirmed: true }) } });
  const a = await published(unfunded);
  await assert.rejects(unfunded.markInProgress(client, a.job.id, {}),
    (e) => e.code === "ESCROW_NOT_FUNDED");

  const funded = svc({
    escrow: { verifyFunded: async () => ({ funded: true, hireConfirmed: true }) },
    completion: { verify: async () => ({ completed: true }) },
  });
  const b = await published(funded);
  const started = await funded.markInProgress(client, b.job.id, { hireRef: "hire-1" });
  assert.equal(started.status, "in_progress");
  assert.equal(started.escrow.fundingStatus, "funded_confirmed_by_host");
  throwsCode(() => funded.getJob(guest, b.job.id), "NOT_FOUND"); // not public demand
  await assert.rejects(funded.cancelJob(client, b.job.id, {}),
    (e) => e.code === "INVALID_TRANSITION");
  const done = await funded.completeJob(client, b.job.id, {});
  assert.equal(done.status, "completed");
});

test("সমাপ্তি পোর্ট ছাড়া completed নয়", async () => {
  const s = svc({ escrow: { verifyFunded: async () => ({ funded: true, hireConfirmed: true }) } });
  const { job } = await published(s);
  await s.markInProgress(client, job.id, {});
  await assert.rejects(s.completeJob(client, job.id, {}),
    (e) => e.code === "COMPLETION_NOT_CONFIGURED");
  assert.equal(s.getJob(client, job.id).status, "in_progress");
});

test("idempotency: দ্বৈত তৈরি/প্রকাশ একই ফল, ভিন্ন তথ্যে সংঘর্ষ", async () => {
  const s = svc();
  const a = s.createJob(client, jobInput({ idempotencyKey: "k1" }));
  const b = s.createJob(client, jobInput({ idempotencyKey: "k1" }));
  assert.equal(a.id, b.id);
  assert.equal(b.duplicate, true);
  throwsCode(() => s.createJob(client,
    jobInput({ idempotencyKey: "k1", titleEn: "Different" })), "IDEMPOTENCY_CONFLICT");
  const p1 = await s.publishJob(client, a.id, { idempotencyKey: "p1" });
  const p2 = await s.publishJob(client, a.id, { idempotencyKey: "p1" });
  assert.equal(p1.id, p2.id);
  assert.equal(p2.duplicate, true);
});

test("expectedVersion সংঘর্ষে বদল হয় না", async () => {
  const { s, job } = await published();
  await assert.rejects(
    s.updateJob(client, job.id, { titleEn: "New", expectedVersion: 99 }),
    (e) => e.code === "VERSION_CONFLICT");
  assert.equal(s.getJob(client, job.id).titleEn, "Logo design needed");
});

test("audit bn/en নামসহ; audit sink ব্যর্থ হলে rollback", async () => {
  const { s, job } = await published();
  const audit = s.listAudit(client, job.id).items;
  assert.ok(audit.some((x) => x.action === "job_published" && x.label.bn && x.label.en));
  const broken = new FreelanceWorkService({
    now: () => NOW, paymentVerification: paid,
    auditSink: () => { throw new Error("down"); },
  });
  throwsCode(() => broken.createJob(client, jobInput()), "AUDIT_UNAVAILABLE");
  assert.equal(broken.myJobs(client, {}).total, 0);
});

test("API factory: spec পথ, payload-এর role/tenant/status বাদ, bn/en ত্রুটি", async () => {
  const s = svc();
  const handle = createFreelanceWorkRoutes(s);
  const created = await handle({
    method: "POST", path: "/api/jobs", actor: client,
    body: { ...jobInput(), role: "moderator", tenantId: "t2", status: "published", clientId: "x" },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.status, "draft");
  const id = created.body.id;
  const pub = await handle({ method: "POST", path: `/api/jobs/${id}/publish`, actor: client, body: {} });
  assert.equal(pub.body.status, "published");
  const list = await handle({ method: "GET", path: "/api/jobs", actor: guest, query: {} });
  assert.equal(list.body.total, 1);
  const closed = await handle({ method: "POST", path: `/api/jobs/${id}/close`, actor: client, body: {} });
  assert.equal(closed.body.status, "proposals_closed");
  const missing = await handle({ method: "GET", path: "/api/jobs/job_nope", actor: guest });
  assert.equal(missing.status, 404);
  assert.ok(missing.body.error.message.bn && missing.body.error.message.en);
  const physical = await handle({
    method: "POST", path: "/api/jobs", actor: client,
    body: { ...jobInput({ titleEn: "Physical", descriptionEn: "Come here." }), onSite: true },
  });
  assert.equal(physical.status, 422);
  assert.equal(physical.body.error.code, "DIGITAL_ONLY");
});

test("পর্দা bn/en: খালি অবস্থা সৎ, বিবরণে মাইলফলক ও এসক্রো, escape", async () => {
  const s = svc();
  const handle = createFreelanceWorkRoutes(s);
  const empty = await handle({ method: "GET", path: "/api/jobs/screen", actor: guest, query: {} });
  assert.match(empty.body.html, /কোনো প্রকাশিত কাজ নেই/);
  const j = s.createJob(client, jobInput({ titleEn: "<script>x</script> logo" }));
  await s.publishJob(client, j.id, {});
  const en = await handle({
    method: "GET", path: `/api/jobs/${j.id}/screen`, actor: guest, query: { locale: "en" },
  });
  assert.match(en.body.html, /Milestones/);
  assert.match(en.body.html, /pending_not_connected/);
  assert.doesNotMatch(en.body.html, /<script>x/);
  const bn = await handle({ method: "GET", path: "/api/jobs/screen", actor: guest, query: {} });
  assert.match(bn.body.html, /ফ্রিল্যান্স কাজ/);
  const form = await handle({
    method: "GET", path: `/api/jobs/${j.id}/form-screen`, actor: client, query: {},
  });
  assert.match(form.body.html, /কাজ প্রকাশ/);
});
