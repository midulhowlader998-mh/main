import { test } from "node:test";
import assert from "node:assert/strict";
import { createProposalService } from "../service.js";
import { containsContactLeak } from "../contact-scan.js";

const T = "tenant-1";
const clockMs = Date.parse("2027-01-01T00:00:00Z");
const jobs = new Map();
function make(over = {}) {
  jobs.clear();
  jobs.set(`${T}|job-1`, { id: "job-1", tenantId: T, ownerId: "buyer-1", status: "published", currency: "BDT", budgetMinor: 100000 });
  jobs.set(`${T}|job-2`, { id: "job-2", tenantId: T, ownerId: "buyer-2", status: "published", currency: "BDT", budgetMinor: 100000 });
  jobs.set(`${T}|job-3`, { id: "job-3", tenantId: T, ownerId: "buyer-3", status: "published", currency: "BDT", budgetMinor: 100000 });
  jobs.set(`${T}|job-4`, { id: "job-4", tenantId: T, ownerId: "buyer-4", status: "published", currency: "BDT", budgetMinor: 100000 });
  let n = 0;
  return createProposalService({
    clock: () => clockMs, idGen: () => `id-${++n}`,
    jobPort: { getJob: async ({ tenantId, jobId }) => jobs.get(`${tenantId}|${jobId}`) ?? null },
    escrowPort: { hold: async (r) => ({ status: "held", escrowRef: "esc-1", amountMinor: r.amountMinor, currency: r.currency }) },
    ...over,
  });
}
const base = (over = {}) => ({
  tenantId: T, actorId: "free-1", jobId: "job-1", coverEn: "Careful delivery with milestones.",
  totalMinor: 60000, currency: "BDT", milestones: [{ titleEn: "All", amountMinor: 60000 }],
  deliveryDays: 10, ...over,
});
const code = async (promise, expected) => assert.rejects(promise, (e) => e.code === expected);

test("privacy: other freelancer sees no price/cover; list shows only own", async () => {
  const s = make();
  const p = await s.submitProposal(base());
  await code(s.getProposal({ tenantId: T, actorId: "free-2", proposalId: p.id }), "NOT_FOUND");
  assert.deepEqual(await s.listForJob({ tenantId: T, actorId: "free-2", jobId: "job-1" }), []);
  await code(s.compareForJob({ tenantId: T, actorId: "free-2", jobId: "job-1" }), "FORBIDDEN");
  const view = await s.getProposal({ tenantId: T, actorId: "buyer-1", proposalId: p.id });
  for (const k of ["contactEmail", "email", "phone", "coverHash"]) assert.equal(k in view, false);
});

test("tenant isolation: cross-tenant read/accept/audit/notifications are empty or NOT_FOUND", async () => {
  const s = make();
  const p = await s.submitProposal(base());
  await code(s.getProposal({ tenantId: "tenant-2", actorId: "buyer-1", proposalId: p.id }), "NOT_FOUND");
  await code(s.acceptProposal({ tenantId: "tenant-2", actorId: "buyer-1", proposalId: p.id, consent: true }), "NOT_FOUND");
  assert.throws(() => s.auditFor({ tenantId: "tenant-2", actorId: "buyer-1", proposalId: p.id }), (e) => e.code === "NOT_FOUND");
  assert.deepEqual(s.notificationsFor({ tenantId: "tenant-2", recipientId: "buyer-1" }), []);
  const audit = s.auditFor({ tenantId: T, actorId: "buyer-1", proposalId: p.id });
  assert.ok(audit[0].messages.bn && audit[0].messages.en);
  assert.equal(JSON.stringify(audit).includes("Careful delivery"), false); // no cover text in audit
});

test("contact leak scan: email, phone (en+bn digits), url, handle, messaging, obfuscation", async () => {
  const leaks = [
    "mail me a@b.com", "call 01712345678", "কল ০১৭১২৩৪৫৬৭৮", "see https://x.example",
    "visit example.com", "my @handle_name", "whatsapp please", "name [at] gmail dot com",
    "যোগাযোগ করুন বাইরে", "+880 1712 345678",
  ];
  for (const text of leaks) assert.equal(containsContactLeak(text), true, text);
  assert.equal(containsContactLeak("Facebook marketing and logo design in 3 parts"), false);
  const s = make();
  await code(s.submitProposal(base({ coverEn: "whatsapp please" })), "CONTACT_LEAK");
  await code(s.submitProposal(base({ proofRefs: ["https://example.com/work"] })), "CONTACT_LEAK");
  const p = await s.submitProposal(base({ proofRefs: ["portfolio_ref_1"] }));
  assert.equal(p.proofStatus, "unverified_no_port");
  await code(s.addDiscussionMessage({ tenantId: T, actorId: "buyer-1", proposalId: p.id, messageEn: "telegram me" }), "CONTACT_LEAK");
});

test("fake fields rejected: rating, status, escrow claims, contact fields", async () => {
  const s = make();
  for (const extra of [{ rating: 5 }, { status: "accepted" }, { escrowHeld: true }, { email: "a@b.com" }, { hireCount: 99 }]) {
    await code(s.submitProposal(base(extra)), "FORBIDDEN_FIELD");
  }
});

test("spam/rate limits: identical cover across jobs, submission cap, live cap", async () => {
  const s = make({ limits: { identicalCoverLimit: 2, submissionsPerWindow: 10 } });
  await s.submitProposal(base());
  await s.submitProposal(base({ jobId: "job-2" }));
  await code(s.submitProposal(base({ jobId: "job-3" })), "SPAM_DETECTED");
  const capped = make({ limits: { submissionsPerWindow: 1, identicalCoverLimit: 99 } });
  await capped.submitProposal(base());
  await code(capped.submitProposal(base({ jobId: "job-2", coverEn: "Different text here." })), "RATE_LIMITED");
  const live = make({ limits: { maxLivePerProposer: 1, identicalCoverLimit: 99 } });
  await live.submitProposal(base());
  await code(live.submitProposal(base({ jobId: "job-2", coverEn: "Different text here." })), "RATE_LIMITED");
});

test("concurrent double-accept: one contract, second blocked, escrow called once", async () => {
  let release; let calls = 0;
  const gate = new Promise((r) => { release = r; });
  const s = make({ escrowPort: { hold: async (req) => { calls += 1; await gate; return { status: "held", escrowRef: "e", amountMinor: req.amountMinor, currency: req.currency }; } } });
  const p1 = await s.submitProposal(base());
  const p2 = await s.submitProposal(base({ actorId: "free-2", coverEn: "Another careful offer." }));
  const first = s.acceptProposal({ tenantId: T, actorId: "buyer-1", proposalId: p1.id, consent: true });
  await code(s.acceptProposal({ tenantId: T, actorId: "buyer-1", proposalId: p2.id, consent: true }), "ACCEPT_IN_PROGRESS");
  release();
  const { contract } = await first;
  assert.ok(contract.id);
  assert.equal(calls, 1);
  await code(s.acceptProposal({ tenantId: T, actorId: "buyer-1", proposalId: p2.id, consent: true }), "INVALID_STATE");
});

test("withdraw during escrow hold wins: acceptance does not complete", async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const s = make({ escrowPort: { hold: async (req) => { await gate; return { status: "held", escrowRef: "e", amountMinor: req.amountMinor, currency: req.currency }; } } });
  const p = await s.submitProposal(base());
  const accepting = s.acceptProposal({ tenantId: T, actorId: "buyer-1", proposalId: p.id, consent: true });
  await s.withdrawProposal({ tenantId: T, actorId: "free-1", proposalId: p.id });
  release();
  await assert.rejects(accepting, (e) => e.code === "VERSION_CONFLICT" && e.details.reconciliation === "required");
  assert.equal((await s.getProposal({ tenantId: T, actorId: "free-1", proposalId: p.id })).state, "withdrawn");
});

test("contract snapshot is immutable and participant-only", async () => {
  const s = make();
  const p = await s.submitProposal(base());
  const { contract } = await s.acceptProposal({ tenantId: T, actorId: "buyer-1", proposalId: p.id, consent: true });
  contract.totalMinor = 1; // mutating the returned clone must not stick
  const again = await s.getContract({ tenantId: T, actorId: "free-1", contractId: contract.id });
  assert.equal(again.totalMinor, 60000);
  await code(s.getContract({ tenantId: T, actorId: "free-2", contractId: contract.id }), "NOT_FOUND");
  await code(s.withdrawProposal({ tenantId: T, actorId: "free-1", proposalId: p.id }), "INVALID_STATE");
});

test("portfolio proof verified only via port; unverified refs rejected by port", async () => {
  const ok = make({ portfolioPort: { verifyRefs: async () => true } });
  assert.equal((await ok.submitProposal(base({ proofRefs: ["ref_1"] }))).proofStatus, "verified_by_port");
  const bad = make({ portfolioPort: { verifyRefs: async () => false } });
  await code(bad.submitProposal(base({ proofRefs: ["ref_1"] })), "VALIDATION");
});

test("kill-switch: submissions/acceptance off, safety exits still work", async () => {
  const s = make();
  const p = await s.submitProposal(base());
  s.setEnabled({ submissions: false, acceptance: false });
  await code(s.submitProposal(base({ actorId: "free-2", coverEn: "Other offer text." })), "MODULE_DISABLED");
  await code(s.acceptProposal({ tenantId: T, actorId: "buyer-1", proposalId: p.id, consent: true }), "MODULE_DISABLED");
  assert.equal((await s.withdrawProposal({ tenantId: T, actorId: "free-1", proposalId: p.id })).state, "withdrawn");
});
