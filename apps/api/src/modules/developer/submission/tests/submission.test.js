import { test } from "node:test";
import assert from "node:assert/strict";
import { createSubmissionService } from "../service.js";
import { createSubmissionRoutes, SUBMISSION_ROUTES } from "../routes.js";
import { submissionScreen } from "../screen.js";
import { ERROR_TEXT } from "../errors.js";

const dev = { actorId: "dev1", role: "developer", tenantId: "t1" };
const dev2 = { actorId: "dev2", role: "plugin_developer", tenantId: "t2" };
const reviewer = { actorId: "rev1", role: "reviewer", tenantId: "staff" };
const security = { actorId: "sec1", role: "security_operator", tenantId: "staff" };
const H = (c) => c.repeat(64);
const manifest = (over = {}) => ({
  kind: "plugin", slug: "hello-block", version: "1.0.0",
  nameBn: "হ্যালো ব্লক", nameEn: "Hello block",
  descriptionBn: "পৃষ্ঠায় একটি সহজ ব্লক দেখানোর প্লাগইন।",
  category: "utility", visibility: "public",
  pricing: { model: "free" },
  originalWorkAttestation: true,
  sourceDeclaration: "নিজের লেখা ঘোষণামূলক প্লাগইন, অন্যের কাজ নয়।",
  capabilities: ["ui.block.render"],
  entryPoints: [{ name: "hello.render", surface: "block" }],
  tags: ["block"],
  ...over,
});
const pkg = (over = {}) => ({
  fileName: "hello-block.zip", sizeBytes: 2048, sha256: H("a"),
  files: [
    { path: "manifest.json", sizeBytes: 512, sha256: H("b") },
    { path: "assets/preview.png", sizeBytes: 1024, sha256: H("c") },
  ],
  ...over,
});
const shot = { fileName: "shot.png", sizeBytes: 1024, sha256: H("d") };
function boundPort() {
  const stored = [];
  return {
    stored,
    store: async (req) => {
      stored.push(req);
      return { storageRef: `private/${req.purpose}/${req.sha256}`, sizeBytes: req.sizeBytes, sha256: req.sha256 };
    },
  };
}
async function readyDraft(svc, actor = dev, m = manifest()) {
  const draft = svc.createDraft(actor, { manifest: m });
  await svc.attachPackage(actor, draft.id, { package: pkg() });
  await svc.attachAsset(actor, draft.id, { kind: "screenshot", asset: shot });
  return draft;
}

test("মূল প্রবাহ: খসড়া → প্যাকেজ+ছবি → জমা → পর্যালোচনায়, যাচাই ও ইতিহাসসহ", async () => {
  const port = boundPort();
  const svc = createSubmissionService({ packagePort: port });
  const draft = await readyDraft(svc);
  assert.equal(draft.state, "draft");
  const submitted = svc.submit(dev, draft.id, { idempotencyKey: "s1" });
  assert.equal(submitted.state, "in_review");
  assert.deepEqual(submitted.history.map((h) => h.to), ["draft", "submitted", "in_review"]);
  assert.equal(submitted.checks.length, 8);
  assert.ok(submitted.checks.every((c) => c.outcome === "pass"));
  assert.equal(port.stored.length, 2);
  // storageRef কখনো বাইরে যায় না
  assert.ok(!JSON.stringify(submitted).includes("private/"));
  const queue = svc.listForReview(reviewer);
  assert.equal(queue.total, 1);
  // দ্বৈত জমা একই চাবিতে একই ফল, নতুন যাচাই নয়
  const replay = svc.submit(dev, draft.id, { idempotencyKey: "s1" });
  assert.equal(replay.state, "in_review");
  assert.equal(replay.history.length, 3);
  assert.throws(() => svc.submit(dev, draft.id, {}), (e) => e.code === "INVALID_STATE");
});

test("থিম ও অ্যাপও একই দরজা দিয়ে যায়; ধরন-ভুল ক্ষেত্র বাতিল", async () => {
  const svc = createSubmissionService({ packagePort: boundPort() });
  const theme = manifest({ kind: "theme", slug: "shundor-theme", capabilities: undefined,
    siteTypes: ["institution", "course"], entryPoints: [{ name: "home.layout", surface: "page" }] });
  const t = await readyDraft(svc, dev, theme);
  assert.equal(svc.submit(dev, t.id, {}).state, "in_review");
  const app = manifest({ kind: "app", slug: "porar-app", platforms: ["web", "android"],
    capabilities: ["content.read"], entryPoints: [{ name: "reader.open", surface: "page" }] });
  const a = await readyDraft(svc, dev, app);
  assert.equal(svc.submit(dev, a.id, {}).state, "in_review");
  assert.throws(() => svc.createDraft(dev, { manifest: manifest({ slug: "x-theme", kind: "theme", capabilities: ["site.read"] }) }),
    (e) => e.code === "VALIDATION");
  assert.throws(() => svc.createDraft(dev, { manifest: manifest({ slug: "y-plugin", siteTypes: ["shop"] }) }),
    (e) => e.code === "VALIDATION");
});

test("প্যাকেজ বা ছবি ছাড়া জমা যাচাইয়ে আটকায়; সংশোধন করে একই সংস্করণ আবার যায়", async () => {
  const svc = createSubmissionService({ packagePort: boundPort() });
  const draft = svc.createDraft(dev, { manifest: manifest() });
  const failed = svc.submit(dev, draft.id, {});
  assert.equal(failed.state, "check_failed");
  assert.equal(failed.error.code, "CHECK_FAILED");
  assert.deepEqual(failed.error.failedChecks.sort(), ["assets_present", "package_hash_match", "package_present"]);
  assert.equal(svc.listForReview(reviewer).total, 0); // সারিতে যায়নি
  await svc.attachPackage(dev, draft.id, { package: pkg() });
  await svc.attachAsset(dev, draft.id, { kind: "screenshot", asset: shot });
  assert.equal(svc.submit(dev, draft.id, {}).state, "in_review");
});

test("ফাইল-পোর্ট অযুক্ত থাকলে সৎ ৫০৩, আপলোডের ভুয়া দাবি নয়, অবস্থা অক্ষত", async () => {
  const svc = createSubmissionService(); // পোর্ট নেই
  assert.equal(svc.packagePortBound(), false);
  const draft = svc.createDraft(dev, { manifest: manifest() });
  await assert.rejects(svc.attachPackage(dev, draft.id, { package: pkg() }),
    (e) => e.code === "PACKAGE_PORT_UNBOUND" && e.status === 503);
  await assert.rejects(svc.attachAsset(dev, draft.id, { kind: "screenshot", asset: shot }),
    (e) => e.code === "PACKAGE_PORT_UNBOUND");
  const after = svc.getSubmission(dev, draft.id);
  assert.equal(after.state, "draft");
  assert.equal(after.package, null);
  assert.equal(after.assets.length, 0);
});

test("পোর্টের রসিদ মিল না হলে বা পোর্ট ব্যর্থ হলে কিছুই যুক্ত হয় না", async () => {
  const lying = { store: async (r) => ({ storageRef: "x", sizeBytes: r.sizeBytes, sha256: H("f") }) };
  const svc = createSubmissionService({ packagePort: lying });
  const draft = svc.createDraft(dev, { manifest: manifest() });
  await assert.rejects(svc.attachPackage(dev, draft.id, { package: pkg() }),
    (e) => e.code === "PACKAGE_MISMATCH");
  assert.equal(svc.getSubmission(dev, draft.id).package, null);
  const broken = { store: async () => { throw new Error("disk gone"); } };
  const svc2 = createSubmissionService({ packagePort: broken });
  const d2 = svc2.createDraft(dev, { manifest: manifest() });
  await assert.rejects(svc2.attachPackage(dev, d2.id, { package: pkg() }),
    (e) => e.code === "PACKAGE_PORT_FAILED" && e.status === 502);
  assert.equal(svc2.getSubmission(dev, d2.id).package, null);
});

test("মৌলিক কাজের ঘোষণা ছাড়া খসড়াই হয় না", () => {
  const svc = createSubmissionService({ packagePort: boundPort() });
  assert.throws(() => svc.createDraft(dev, { manifest: manifest({ originalWorkAttestation: false }) }),
    (e) => e.code === "ATTESTATION_REQUIRED");
  assert.throws(() => svc.createDraft(dev, { manifest: manifest({ sourceDeclaration: "নিজের" }) }),
    (e) => e.code === "ATTESTATION_REQUIRED");
});

test("নকল-সন্দেহে জমা আটকে থাকে; পর্যালোচক কারণসহ ছাড়লে তবেই পর্যালোচনায়", async () => {
  const svc = createSubmissionService({ packagePort: boundPort() });
  const mine = await readyDraft(svc, dev, manifest());
  svc.submit(dev, mine.id, {});
  // অন্য ডেভেলপার, অন্য নাম — কিন্তু একই কাঠামো ও একই ফাইল-হ্যাশ
  const copy = await readyDraft(svc, dev2, manifest({
    slug: "hello-block-copy", nameBn: "নকল ব্লক", nameEn: "Copy block",
    pricing: { model: "paid", amountMinor: 50000, currency: "BDT" },
  }));
  const held = svc.submit(dev2, copy.id, {});
  assert.equal(held.state, "submitted");
  assert.equal(held.hold.reason, "copy_suspicion");
  assert.equal(held.copySuspectOf, undefined); // মালিকের কাছে কার কাজ তা ফাঁস নয়
  assert.equal(svc.getSubmission(reviewer, copy.id).copySuspectOf, "hello-block");
  assert.throws(() => svc.clearHold(dev2, copy.id, { reason: "আমার নিজের কাজ, বিশ্বাস করুন" }),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.clearHold(reviewer, copy.id, { reason: "ঠিক আছে" }),
    (e) => e.code === "VALIDATION");
  const cleared = svc.clearHold(reviewer, copy.id,
    { reason: "উৎস ও ইতিহাস যাচাই করে মৌলিক বলে নিশ্চিত হয়েছি" });
  assert.equal(cleared.state, "in_review");
  assert.equal(cleared.hold, null);
});

test("ব্যক্তিগত জমা ব্যক্তিগতই থাকে; অন্য ডেভেলপার/ভাড়াটে দেখতেই পায় না", async () => {
  const svc = createSubmissionService({ packagePort: boundPort() });
  const draft = await readyDraft(svc, dev, manifest({ visibility: "private" }));
  svc.submit(dev, draft.id, {});
  assert.throws(() => svc.getSubmission(dev2, draft.id), (e) => e.code === "NOT_FOUND");
  assert.throws(() => svc.getSubmission({ ...dev, tenantId: "t9" }, draft.id),
    (e) => e.code === "NOT_FOUND");
  assert.equal(svc.listMine(dev2).total, 0);
  // প্রকাশ্য হলেও পর্যালোচনা+ডিরেক্টরির আগে অন্যের কাছে অদৃশ্য
  const pub = await readyDraft(svc, dev, manifest({ slug: "public-one" }));
  assert.throws(() => svc.getSubmission(dev2, pub.id), (e) => e.code === "NOT_FOUND");
  // দৃশ্যমানতা সম্পাদনায় বদলায় না (private -> public নয়)
  const d2 = svc.createDraft(dev, { manifest: manifest({ slug: "flip-test", visibility: "private" }) });
  assert.throws(() => svc.updateDraft(dev, d2.id, { manifest: manifest({ slug: "flip-test", visibility: "public" }) }),
    (e) => e.code === "VALIDATION");
});

test("সংস্করণের নিয়ম: একই সংস্করণ পুনর্জমা নয়, ছোট সংস্করণ নয়, সক্রিয় থাকলে নতুন নয়", async () => {
  const svc = createSubmissionService({ packagePort: boundPort() });
  const first = await readyDraft(svc, dev, manifest());
  svc.submit(dev, first.id, {});
  assert.throws(() => svc.createDraft(dev, { manifest: manifest({ version: "1.1.0" }) }),
    (e) => e.code === "ACTIVE_SUBMISSION_EXISTS");
  svc.withdraw(dev, first.id, {});
  assert.throws(() => svc.createDraft(dev, { manifest: manifest({ version: "1.0.0" }) }),
    (e) => e.code === "DUPLICATE_VERSION");
  assert.throws(() => svc.createDraft(dev, { manifest: manifest({ version: "0.9.0" }) }),
    (e) => e.code === "VERSION_NOT_GREATER");
  const next = svc.createDraft(dev, { manifest: manifest({ version: "1.1.0" }) });
  assert.equal(next.state, "draft");
  // অন্যের slug নেওয়া যায় না, ব্যক্তিগত হলেও নয়
  assert.throws(() => svc.createDraft(dev2, { manifest: manifest({ version: "2.0.0" }) }),
    (e) => e.code === "DUPLICATE_SLUG");
});

test("প্রত্যাহারে পর্যালোচনা থামে; লেখা বন্ধ থাকলেও প্রত্যাহার চলে", async () => {
  const svc = createSubmissionService({ packagePort: boundPort() });
  const draft = await readyDraft(svc);
  svc.submit(dev, draft.id, {});
  svc.setModuleWrites(security, { enabled: false, reason: "রক্ষণাবেক্ষণ" });
  assert.throws(() => svc.createDraft(dev, { manifest: manifest({ slug: "another-one" }) }),
    (e) => e.code === "MODULE_DISABLED");
  const withdrawn = svc.withdraw(dev, draft.id, {});
  assert.equal(withdrawn.state, "withdrawn");
  assert.equal(svc.listForReview(reviewer).total, 0);
  assert.equal(svc.withdraw(dev, draft.id, {}).state, "withdrawn"); // পুনরাবৃত্তি নিরাপদ
});

test("মূল্য ঘোষণা: বিনামূল্যে অর্থ নয়, মূল্যসহ হলে পরিমাণ ও মুদ্রা বাধ্যতামূলক", () => {
  const svc = createSubmissionService({ packagePort: boundPort() });
  assert.throws(() => svc.createDraft(dev, { manifest: manifest({ pricing: { model: "free", amountMinor: 100 } }) }),
    (e) => e.code === "VALIDATION");
  assert.throws(() => svc.createDraft(dev, { manifest: manifest({ pricing: { model: "paid", amountMinor: 0, currency: "BDT" } }) }),
    (e) => e.code === "VALIDATION");
  assert.throws(() => svc.createDraft(dev, { manifest: manifest({ pricing: { model: "paid", amountMinor: 100, currency: "EUR" } }) }),
    (e) => e.code === "VALIDATION");
  const ok = svc.createDraft(dev, { manifest: manifest({ pricing: { model: "paid", amountMinor: 9900, currency: "BDT" } }) });
  assert.equal(ok.manifest.pricing.amountMinor, 9900);
});

test("দ্বৈত খসড়া-তৈরি একই চাবিতে একটাই হয়; ভিন্ন তথ্যে সংঘাত", () => {
  const svc = createSubmissionService({ packagePort: boundPort() });
  const a = svc.createDraft(dev, { manifest: manifest(), idempotencyKey: "k1" });
  const b = svc.createDraft(dev, { manifest: manifest(), idempotencyKey: "k1" });
  assert.equal(a.id, b.id);
  assert.throws(() => svc.createDraft(dev, { manifest: manifest({ slug: "other-slug" }), idempotencyKey: "k1" }),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
});

test("হার-সীমা: খসড়া ও জমার চেষ্টা সীমা পেরোলে ৪২৯", async () => {
  let t = 1_000_000;
  const svc = createSubmissionService({
    packagePort: boundPort(), now: () => t,
    limits: { maxCreatesPerWindow: 2, maxSubmitsPerWindow: 1, windowMs: 60000 },
  });
  svc.createDraft(dev, { manifest: manifest({ slug: "one-item" }) });
  svc.createDraft(dev, { manifest: manifest({ slug: "two-item" }) });
  assert.throws(() => svc.createDraft(dev, { manifest: manifest({ slug: "three-item" }) }),
    (e) => e.code === "RATE_LIMITED" && e.status === 429);
  t += 61000; // জানালা পেরোলে আবার চলে
  assert.equal(svc.createDraft(dev, { manifest: manifest({ slug: "three-item" }) }).state, "draft");
});

test("পর্দা: সৎ খালি অবস্থা, একটিমাত্র বাংলা|EN, ব্যক্তিগত/আটকানো অবস্থা স্পষ্ট", async () => {
  const svc = createSubmissionService({ packagePort: boundPort() });
  const empty = submissionScreen(svc.listMine(dev), "bn");
  assert.equal(empty.state, "empty");
  assert.ok(empty.emptyLabel.includes("কোনো জমা নেই"));
  assert.equal(empty.languageToggle.count, 1);
  const draft = await readyDraft(svc, dev, manifest({ visibility: "private", nameBn: "<b>হ্যালো</b>" }));
  const screen = submissionScreen(svc.listMine(dev), "en");
  assert.equal(screen.cards[0].visibilityLabel, "Private");
  assert.equal(screen.cards[0].canSubmit, true);
  assert.ok(!screen.cards[0].name.includes("<b>")); // escape করা
  assert.equal(draft.state, "draft");
});

test("প্রান্তবিন্দু: chunk-এর পাঁচটিসহ ১৫টি, ভুল পথে বাংলা+ইংরেজি ত্রুটি", async () => {
  assert.equal(SUBMISSION_ROUTES.length, 15);
  for (const r of ["POST /developer/submissions", "POST /developer/submissions/:id/package",
    "POST /developer/submissions/:id/submit", "GET /developer/submissions",
    "POST /developer/submissions/:id/withdraw"])
    assert.ok(SUBMISSION_ROUTES.includes(r), r);
  const svc = createSubmissionService({ packagePort: boundPort() });
  const handle = createSubmissionRoutes(svc);
  const created = await handle({ method: "POST", path: "/developer/submissions", actor: dev, body: { manifest: manifest() } });
  assert.equal(created.status, 201);
  const id = created.body.id;
  const failedSubmit = await handle({ method: "POST", path: `/developer/submissions/${id}/submit`, actor: dev, body: {} });
  assert.equal(failedSubmit.status, 422);
  assert.ok(failedSubmit.body.error.messages.bn && failedSubmit.body.error.messages.en);
  const screen = await handle({ method: "GET", path: "/developer/submissions/screen", actor: dev, query: { locale: "en" } });
  assert.equal(screen.body.screen.languageToggle.count, 1);
  const missing = await handle({ method: "GET", path: "/developer/submissions/sub_999", actor: dev });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, "NOT_FOUND");
  const wrong = await handle({ method: "DELETE", path: "/developer/submissions", actor: dev });
  assert.equal(wrong.status, 405);
});

test("সব ত্রুটি-কোডে বাংলা ও ইংরেজি দুটোই আছে", () => {
  const codes = Object.keys(ERROR_TEXT);
  assert.ok(codes.length >= 20);
  for (const c of codes) {
    assert.ok(ERROR_TEXT[c].bn.length > 3, c);
    assert.ok(ERROR_TEXT[c].en.length > 3, c);
  }
});
