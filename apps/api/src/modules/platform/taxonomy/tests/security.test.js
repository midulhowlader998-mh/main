import test from "node:test";
import assert from "node:assert/strict";
import { TaxonomyService } from "../service.js";
import { createTaxonomyRoutes } from "../routes.js";
import { errorMessages, ERROR_TEXT } from "../errors.js";

const admin = { tenantId: "school-1", actorId: "admin-1",
  role: "tenant_admin" };
const editor = { tenantId: "school-1", actorId: "editor-1",
  role: "editor" };
const author = { tenantId: "school-1", actorId: "author-1",
  role: "author" };
const viewer = { tenantId: "school-1", actorId: "viewer-1",
  role: "viewer" };
const otherAdmin = { tenantId: "school-2", actorId: "admin-2",
  role: "tenant_admin" };
const staff = { tenantId: "school-1", actorId: "staff-1",
  role: "super_admin", staffGrant: true };
const contentPort = async ({ tenantId, entryRef }) =>
  ({ exists: true, tenantId, entryRef,
    visibility: entryRef === "entry-draft" ? "draft" : "published" });

const throws = (fn, code) => assert.throws(fn,
  (e) => e.code === code, code);
const rejects = async (fn, code) => assert.rejects(fn,
  (e) => e.code === code, code);

function seeded() {
  const svc = new TaxonomyService({ contentPort });
  svc.createTaxonomy(admin, { key: "subjects", kind: "hierarchical",
    nameBn: "বিষয়", nameEn: "Subjects" });
  svc.createTerm(editor, "subjects", { slug: "science",
    nameBn: "বিজ্ঞান", nameEn: "Science" });
  return svc;
}

test("দেহে ভূমিকা, অবস্থা, গণনা বা confirmed দাবি ঢোকে না", async () => {
  const svc = seeded();
  for (const field of ["tenantId", "actorId", "role", "staffGrant",
    "status", "depth", "entryCount", "confirmed", "indexed",
    "visibility", "mergedInto", "auditChain", "killSwitch"]) {
    throws(() => svc.createTaxonomy(admin, { key: "tags",
      kind: "flat", nameBn: "ট্যাগ", nameEn: "Tags",
      [field]: "x" }), "FORBIDDEN_FIELD");
    throws(() => svc.createTerm(editor, "subjects",
      { slug: "chem", nameBn: "রসায়ন", nameEn: "Chemistry",
        [field]: "x" }), "FORBIDDEN_FIELD");
    await rejects(() => svc.assignEntry(author, "subjects",
      "science", { entryRef: "entry-pub", [field]: "x" }),
      "FORBIDDEN_FIELD");
  }
});

test("grant ছাড়া কর্মী denied; সদস্যের grant-এ কর্মী ক্ষমতা নয়", () => {
  const svc = seeded();
  for (const actor of [
    { tenantId: "school-1", actorId: "s-1", role: "super_admin" },
    { tenantId: "school-1", actorId: "s-2", role: "super_admin",
      staffGrant: "true" },
    { tenantId: "school-1", actorId: "s-3", role: "super_admin",
      staffGrant: 1 },
  ]) {
    throws(() => svc.auditTrail(actor), "FORBIDDEN");
    throws(() => svc.stats(actor), "FORBIDDEN");
    throws(() => svc.withdrawTaxonomy(actor, "subjects",
      { reason: "জরুরি" }), "FORBIDDEN");
    throws(() => svc.listTaxonomies(actor), "FORBIDDEN");
  }
  throws(() => svc.auditTrail({ ...admin, staffGrant: true }),
    "FORBIDDEN");
  // grant থাকলেও কর্মী শ্রেণি বানান/পড়েন না — শুধু অডিট,
  // পরিসংখ্যান ও প্রত্যাহার।
  throws(() => svc.createTaxonomy(staff, { key: "tags", kind: "flat",
    nameBn: "ট্যাগ", nameEn: "Tags" }), "FORBIDDEN");
  throws(() => svc.listTaxonomies(staff), "FORBIDDEN");
  assert.equal(svc.stats(staff).taxonomies, 1);
  throws(() => svc.getTaxonomy({ tenantId: "school-1",
    actorId: "x-1", role: "owner" }, "subjects"), "FORBIDDEN");
});

test("ভূমিকার সীমা: সম্পাদক শ্রেণি নয়, লেখক পদ নয়, দর্শক বাঁধা নয়", async () => {
  const svc = seeded();
  throws(() => svc.createTaxonomy(editor, { key: "tags",
    kind: "flat", nameBn: "ট্যাগ", nameEn: "Tags" }), "FORBIDDEN");
  throws(() => svc.mergeTerm(editor, "subjects", "science",
    { targetSlug: "science" }), "FORBIDDEN");
  throws(() => svc.withdrawTerm(editor, "subjects", "science",
    { reason: "কারণ" }), "FORBIDDEN");
  throws(() => svc.createTerm(author, "subjects", { slug: "chem",
    nameBn: "রসায়ন", nameEn: "Chemistry" }), "FORBIDDEN");
  await rejects(() => svc.assignEntry(viewer, "subjects", "science",
    { entryRef: "entry-pub" }), "FORBIDDEN");
  throws(() => svc.unassignEntry(viewer, "subjects", "science",
    { entryRef: "entry-pub" }), "FORBIDDEN");
});

test("অন্য ভাড়াটের শ্রেণি সব পথে NOT_FOUND, ধার করা যায় না", async () => {
  const svc = seeded();
  await svc.assignEntry(author, "subjects", "science",
    { entryRef: "entry-pub" });
  throws(() => svc.getTaxonomy(otherAdmin, "subjects"), "NOT_FOUND");
  throws(() => svc.listTerms(otherAdmin, "subjects"), "NOT_FOUND");
  throws(() => svc.getTerm(otherAdmin, "subjects", "science"),
    "NOT_FOUND");
  throws(() => svc.listEntries(otherAdmin, "subjects", "science"),
    "NOT_FOUND");
  throws(() => svc.createTerm(otherAdmin, "subjects",
    { slug: "chem", nameBn: "রসায়ন", nameEn: "Chemistry" }),
    "NOT_FOUND");
  await rejects(() => svc.assignEntry(
    { ...author, tenantId: "school-2" }, "subjects", "science",
    { entryRef: "entry-pub" }), "NOT_FOUND");
  throws(() => svc.mergeTerm(otherAdmin, "subjects", "science",
    { targetSlug: "science" }), "NOT_FOUND");
  throws(() => svc.withdrawTaxonomy(otherAdmin, "subjects",
    { reason: "অন্যের" }), "NOT_FOUND");
  throws(() => svc.screenData(otherAdmin, "subjects"), "NOT_FOUND");
  assert.equal(svc.listTaxonomies(otherAdmin).taxonomies.length, 0);
  // কর্মী grant থাকলেও অন্য ভাড়াটের অডিট/পরিসংখ্যানে এই রেকর্ড নয়।
  const otherStaff = { ...staff, tenantId: "school-2" };
  assert.equal(svc.stats(otherStaff).taxonomies, 0);
  assert.equal(svc.auditTrail(otherStaff).audit.length, 0);
});

test("খসড়া, অজানা ও প্রত্যাহার করা দর্শকের কাছে ফাঁস নয়", async () => {
  const svc = seeded();
  await svc.assignEntry(author, "subjects", "science",
    { entryRef: "entry-draft" });
  const seen = svc.listEntries(viewer, "subjects", "science");
  assert.equal(seen.entries.length, 0);
  assert.equal(seen.entryCount, 0);
  assert.equal(seen.unknownEntryCount, null);
  assert.equal(svc.getTerm(viewer, "subjects", "science")
    .confirmedEntryCount, 0);
  svc.withdrawTerm(admin, "subjects", "science",
    { reason: "লুকানো" });
  throws(() => svc.getTerm(viewer, "subjects", "science"),
    "NOT_FOUND");
  assert.equal(svc.listTerms(viewer, "subjects").terms.length, 0);
  svc.withdrawTaxonomy(admin, "subjects", { reason: "বন্ধ" });
  throws(() => svc.getTaxonomy(viewer, "subjects"), "NOT_FOUND");
  assert.equal(svc.listTaxonomies(viewer).taxonomies.length, 0);
});

test("নামে স্ক্রিপ্ট/HTML/লিংক নয়; ভাঙা সূত্র নয়", () => {
  const svc = seeded();
  for (const nameEn of ["<script>x</script>", "see https://evil.example",
    "a javascript:alert(1)"]) {
    throws(() => svc.createTerm(editor, "subjects",
      { slug: "chem", nameBn: "রসায়ন", nameEn }), "PLAIN_TEXT_ONLY");
  }
  throws(() => svc.createTerm(editor, "subjects",
    { slug: "Bad Slug!", nameBn: "রসায়ন", nameEn: "Chemistry" }),
    "VALIDATION");
});

test("অন্য শ্রেণির পদ পিতা/লক্ষ্য নয়; উপনাম ছিনতাই নয়", () => {
  const svc = seeded();
  svc.createTaxonomy(admin, { key: "levels", kind: "hierarchical",
    nameBn: "স্তর", nameEn: "Levels" });
  svc.createTerm(editor, "levels", { slug: "primary",
    nameBn: "প্রাথমিক", nameEn: "Primary" });
  throws(() => svc.createTerm(editor, "subjects", { slug: "chem",
    nameBn: "রসায়ন", nameEn: "Chemistry", parentSlug: "primary" }),
    "NOT_FOUND");
  throws(() => svc.mergeTerm(admin, "subjects", "science",
    { targetSlug: "primary" }), "NOT_FOUND");
  svc.addAlias(editor, "subjects", "science", { alias: "biggan" });
  throws(() => svc.addAlias(editor, "subjects", "science",
    { alias: "biggan-2" }) && svc.createTerm(editor, "subjects",
    { slug: "biggan-2", nameBn: "অন্য", nameEn: "Other" }),
    "ALIAS_EXISTS");
});

test("পথ-স্তরে দেহ থেকে ভাড়াটে/ভূমিকা বদলানো যায় না", async () => {
  const svc = seeded();
  const handle = createTaxonomyRoutes(svc);
  const res = await handle({ method: "GET",
    path: "/api/platform/taxonomy/taxonomies/subjects",
    actor: otherAdmin,
    body: { tenantId: "school-1", role: "tenant_admin" } });
  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, "NOT_FOUND");
  const staffRes = await handle({ method: "GET",
    path: "/api/admin/platform/taxonomy/stats",
    actor: { tenantId: "school-1", actorId: "s-1",
      role: "super_admin" } });
  assert.equal(staffRes.status, 403);
});

test("ত্রুটি-বার্তায় ফাঁস নেই; সব বার্তা বাংলা ও ইংরেজিতে", () => {
  const svc = seeded();
  try {
    svc.getTaxonomy(otherAdmin, "subjects");
    assert.fail("should throw");
  } catch (e) {
    const messages = errorMessages(e.code);
    assert.ok(!messages.bn.includes("school-1"));
    assert.ok(!messages.en.includes("subjects"));
  }
  for (const [code, messages] of Object.entries(ERROR_TEXT)) {
    assert.ok(messages.bn.length > 0, code);
    assert.ok(messages.en.length > 0, code);
  }
});

test("ফেরত কপি বদলালে মূল রেকর্ড অক্ষত", async () => {
  const svc = seeded();
  await svc.assignEntry(author, "subjects", "science",
    { entryRef: "entry-pub" });
  const view = svc.getTaxonomy(admin, "subjects");
  view.terms[0].status = "withdrawn";
  view.terms[0].aliases.push("hijack");
  view.termCount = 999;
  const again = svc.getTaxonomy(admin, "subjects");
  assert.equal(again.termCount, 1);
  assert.equal(again.terms[0].status, "active");
  assert.deepEqual(again.terms[0].aliases, []);
  const audit = svc.auditTrail(staff);
  audit.audit.length = 0;
  assert.ok(svc.auditTrail(staff).audit.length > 0);
});
