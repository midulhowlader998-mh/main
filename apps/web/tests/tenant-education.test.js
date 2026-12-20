/** Wave 16 Dev4: tenant picker + institution/exam/fees pages.
 * Real API shapes only (fake fetch), BN/EN, honest draft/pending/
 * pending-marking/pending-verification states, CSRF writes. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LOCALES, t } from "../src/i18n.js";
import { escapeHtml, parseRoute, renderApp } from "../src/app.js";
import { createApiClient } from "../src/api.js";
import {
  buildExamAnswers, validateFeeCollect, validateFeeInvoice, validateFeePlan,
  validateOnboard, validateTenantCreate,
} from "../src/pages.js";

const ANON = { status: "anonymous", me: null, profile: null, profileError: null, error: null };
const AUTHED = {
  status: "authenticated",
  me: { accountId: "acct-1", tenantId: "t1", authMethod: "cookie" },
  profile: { accountId: "acct-1", handle: "midul_h", displayName: "Midul",
    email: "midul@example.com", emailVerified: true, status: "active", verificationLevel: "none" },
  profileError: null, emailVerified: true, error: null,
};
const NO_TENANT = { ...AUTHED, me: { ...AUTHED.me, tenantId: null } };
const ready = (data, errors = {}, extra = {}) => ({ status: "ready", data, errors, ...extra });

test("tenants: list, current context, switch/review/create, no-context honest", () => {
  const state = ready({ tenants: [
    { id: "t1", slug: "alpha-school", kind: "school", status: "active", role: "owner",
      memberCount: 3, settings: { displayName: "Alpha <script>x</script>" } },
    { id: "t2", slug: "beta-college", kind: "college", status: "draft", role: "admin",
      memberCount: 1, settings: { displayName: "Beta" } },
  ] });
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/tenants", locale, auth: AUTHED, pageState: { tenants: state } });
    assert.ok(html.includes(escapeHtml(t(locale, "tenants.current"))), locale);
    assert.ok(!html.includes('data-action="switch-tenant" data-id="t1"'), "current not switchable");
    assert.ok(html.includes('data-action="switch-tenant" data-id="t2"'));
    assert.ok(html.includes('data-action="submit-review" data-id="t2"'), "draft can submit");
    assert.ok(!html.includes('data-action="submit-review" data-id="t1"'));
    assert.ok(html.includes('data-page-form="tenant-create"'));
    assert.doesNotMatch(html, /<script>x/);
    assert.equal((html.match(/data-action="lang"/g) ?? []).length, 1, "one toggle");
  }
  const noCtx = renderApp({ hash: "#/tenants", locale: "bn", auth: NO_TENANT,
    pageState: { tenants: ready({ tenants: [] }) } });
  assert.ok(noCtx.includes(escapeHtml(t("bn", "tenants.noContext"))));
  assert.ok(noCtx.includes(escapeHtml(t("bn", "tenants.none"))), "empty stated, not filled");
  const anon = renderApp({ hash: "#/tenants", locale: "en", auth: ANON });
  assert.ok(anon.includes(escapeHtml(t("en", "page.signIn"))));
  // Tenant-scoped pages without context link to the picker.
  const exam = renderApp({ hash: "#/exam", locale: "en", auth: NO_TENANT,
    pageState: { exam: ready({ exams: [] }) } });
  assert.ok(exam.includes('href="#/tenants"'));
  assert.deepEqual(validateTenantCreate({ slug: " Alpha-School ", displayName: " A ", kind: "school" }).values,
    { slug: "alpha-school", displayName: "A", kind: "school" });
  assert.ok(validateTenantCreate({ slug: "x", displayName: "", kind: "nope" }).errors.slug);
});

test("institution: summary/classes/subjects/terms real; onboard form only when absent", () => {
  const state = ready({
    summary: { institution: { id: "i1", type: "school", name: "Alpha School",
      nameBn: "আলফা স্কুল", eiin: "123456", academicYear: 2026, status: "active" },
      counts: { classes: 2, sections: 4, subjects: 9, classSubjects: 20, terms: 3 } },
    classes: [{ id: "c1", code: "class-6", nameEn: "Class 6", nameBn: "৬ষ্ঠ শ্রেণি",
      stage: "secondary", sections: [{ id: "s1", name: "A" }, { id: "s2", name: "B" }],
      subjects: [{ id: "l1" }, { id: "l2" }] }],
    subjects: [{ id: "sub1", code: "BAN", nameEn: "Bangla", nameBn: "বাংলা" }],
    terms: [{ id: "tm1", code: "term-1", nameEn: "Term 1", nameBn: "১ম টার্ম",
      academicYear: 2026, startsOn: "2026-01-01", endsOn: "2026-04-30" }],
  });
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/institution", locale, auth: AUTHED, pageState: { institution: state } });
    assert.ok(html.includes(locale === "bn" ? "আলফা স্কুল" : "Alpha School"), locale);
    assert.ok(html.includes("123456") && html.includes("class-6"));
    assert.ok(!html.includes('data-page-form="institution-onboard"'), "no re-onboard form");
    assert.ok(html.includes('data-page-form="institution-add-class"'));
  }
  const absent = renderApp({ hash: "#/institution", locale: "en", auth: AUTHED,
    pageState: { institution: ready({}, { summary: { message: "not found", code: "NOT_FOUND" } }) } });
  assert.ok(absent.includes('data-page-form="institution-onboard"'));
  assert.ok(absent.includes("NOT_FOUND"), "server error shown, not hidden");
  assert.ok(absent.includes('value="preview"') && absent.includes('value="onboard"'));
  const preview = renderApp({ hash: "#/institution", locale: "en", auth: AUTHED,
    pageState: { institution: ready({}, {}, { preview: { counts: { classes: 5, sections: 10, subjects: 12, terms: 3 } } }) } });
  assert.ok(preview.includes(escapeHtml(t("en", "institution.previewResult"))));
  assert.deepEqual(validateOnboard({ type: "school", name: " A ", academicYear: "2026" }).values,
    { type: "school", name: "A", academicYear: 2026 });
  assert.ok(validateOnboard({ type: "school", name: "A", academicYear: "26" }).errors.academicYear);
});

test("exam: list, answer form, pending CQ never a total, complete result honest", () => {
  const exam = { id: "e1", title: "Physics <b>1</b>", subject: "Physics", status: "published",
    totalMarks: 11, passMark: 4, resultsPublished: false,
    questions: [
      { id: "m1", type: "mcq", prompt: "2+2?", marks: 1,
        options: [{ id: "a", text: "4" }, { id: "b", text: "5" }] },
      { id: "cq1", type: "cq", prompt: "Explain", marks: 10, stimulus: "Stimulus",
        parts: [{ id: "ka", label: "ক", maxMarks: 1 }, { id: "kha", label: "খ", maxMarks: 9 }] },
    ] };
  const state = ready({ exams: [exam,
    { id: "e2", title: "Draft exam", status: "draft", totalMarks: 5, passMark: 2, questions: [] }] },
    {}, { attempt: { id: "at1", status: "in_progress" }, attemptExam: exam });
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/exam", locale, auth: AUTHED, pageState: { exam: state } });
    assert.ok(html.includes('data-action="start-attempt" data-id="e1"'), locale);
    assert.ok(html.includes('data-action="publish-exam" data-id="e2"'), "draft publish (staff)");
    assert.ok(html.includes('data-page-form="exam-submit"'));
    assert.ok(html.includes('name="mcq:m1"') && html.includes('name="cq:cq1:ka"'));
    assert.doesNotMatch(html, /<b>1<\/b>/);
    assert.ok(!html.includes("correctOptionIds"), "no answer key rendered");
  }
  const pending = renderApp({ hash: "#/exam", locale: "en", auth: AUTHED,
    pageState: { exam: ready({ exams: [] }, {}, { result: { status: "pending_marking",
      attemptId: "at1", mcqScore: 1, cqScore: null, total: null, totalMarks: 11,
      percentage: null, grade: null, passed: null, pendingCqParts: 2 } }) } });
  assert.ok(pending.includes(escapeHtml(t("en", "exam.pendingMarking"))));
  assert.doesNotMatch(pending, /1 \/ 11/, "partial sum never poses as total");
  const complete = renderApp({ hash: "#/exam", locale: "en", auth: AUTHED,
    pageState: { exam: ready({ exams: [] }, {}, { result: { status: "complete",
      attemptId: "at1", mcqScore: 1, cqScore: 9, total: 10, totalMarks: 11,
      percentage: 90.91, grade: "A+", passed: true, pendingCqParts: 0 } }) } });
  assert.ok(complete.includes("10 / 11") && complete.includes("A+"));
  assert.deepEqual(buildExamAnswers(
    [["mcq:m1", "a"], ["cq:cq1:ka", "ans"]], exam.questions),
    [{ questionId: "m1", selectedOptionIds: ["a"] },
     { questionId: "cq1", partResponses: { ka: "ans" } }]);
  assert.deepEqual(buildExamAnswers([], exam.questions),
    [{ questionId: "m1", selectedOptionIds: [] },
     { questionId: "cq1", partResponses: { ka: "", kha: "" } }], "blanks kept explicit");
});

test("fees: plans/invoices/collections honest pending vs settled, forms, receipt", () => {
  const state = ready({
    plans: [{ id: "p1", name: "Monthly", currency: "BDT", totalMinor: 50000, active: true,
      items: [{ code: "tuition", label: "Tuition", amountMinor: 50000 }] }],
    invoices: [
      { id: "inv1", invoiceNumber: "FEE-000001", periodLabel: "2026-01", status: "issued",
        effectiveStatus: "overdue", currency: "BDT", payableMinor: 50000, settledMinor: 0,
        pendingMinor: 50000, waiverMinor: 0, outstandingMinor: 50000, dueDate: "2026-01-10" },
      { id: "inv2", invoiceNumber: null, periodLabel: "2026-02", status: "draft",
        effectiveStatus: "draft", currency: "BDT", payableMinor: 50000, settledMinor: 0,
        pendingMinor: 0, waiverMinor: 0, outstandingMinor: 50000, dueDate: "2026-02-10" },
    ],
    collections: [
      { id: "col1", amountMinor: 50000, currency: "BDT", method: "cash",
        reference: "r1", status: "pending_verification", receiptNumber: null },
      { id: "col2", amountMinor: 10000, currency: "BDT", method: "cash",
        reference: "r2", status: "settled", receiptNumber: "RCPT-000001" },
    ],
    summary: { currency: "BDT", invoiceCount: 1, payableMinor: 50000, collectedMinor: 0,
      pendingVerificationMinor: 50000, outstandingMinor: 50000, waivedMinor: 0 },
  }, {}, { receipt: { receiptNumber: "RCPT-000001", invoiceNumber: "FEE-000001",
    amountMinor: 10000, currency: "BDT", method: "cash", reference: "r2" } });
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/fees", locale, auth: AUTHED, pageState: { fees: state } });
    assert.ok(html.includes("500.00 BDT") && html.includes("FEE-000001"), locale);
    assert.ok(html.includes("pending_verification"), "pending never shown settled/paid");
    assert.ok(html.includes('data-action="verify-collection" data-id="col1"'));
    assert.ok(html.includes('data-page-form="fees-reject"'));
    assert.ok(html.includes('data-action="view-receipt" data-id="col2"'));
    assert.ok(!html.includes('data-action="view-receipt" data-id="col1"'), "no receipt before settled");
    assert.ok(html.includes('data-action="issue-invoice" data-id="inv2"'));
    assert.ok(html.includes("RCPT-000001"));
    for (const form of ["fees-plan", "fees-invoice", "fees-collect"])
      assert.ok(html.includes(`data-page-form="${form}"`), form);
  }
  assert.deepEqual(validateFeePlan({ name: "M", currency: "bdt", itemCode: "t",
    itemLabel: "Tuition", amountMinor: "500" }).values,
    { name: "M", currency: "BDT", items: [{ code: "t", label: "Tuition", amountMinor: 500 }] });
  assert.ok(validateFeePlan({ name: "M", currency: "BDT", itemCode: "t",
    itemLabel: "T", amountMinor: "1.5" }).errors.amountMinor);
  assert.ok(validateFeeInvoice({ payerAccountId: "a", feePlanId: "p",
    periodLabel: "2026-01", dueDate: "10/01/2026" }).errors.dueDate);
  assert.ok(validateFeeCollect({ invoiceId: "i", method: "gateway",
    amountMinor: "100", reference: "r" }).errors.method, "gateway not offered without verifier");
});

test("api: wave16 endpoints, shapes, CSRF + idempotency, no tenantId sent", async () => {
  const calls = [];
  const ok = (data) => ({ ok: true, status: 200, json: async () => ({ data, requestId: "r" }) });
  const api = createApiClient({
    cookieReader: () => "__Host-csrf=tok123",
    fetchImpl: async (url, opts) => {
      calls.push({ url, opts });
      if (url.endsWith("/tenants")) return ok({ tenants: [] });
      if (url.includes("/institution/classes")) return ok({ classes: [] });
      if (url.endsWith("/exams")) return ok({ exams: [] });
      if (url.includes("/fees/plans")) return ok({ plans: [] });
      return ok({ id: "x" });
    },
  });
  assert.deepEqual(await api.tenants(), []);
  assert.deepEqual(await api.institutionClasses(), []);
  assert.deepEqual(await api.exams(), []);
  assert.deepEqual(await api.feesPlans(), []);
  await api.tenantSwitch("t 1");
  let last = calls.at(-1);
  assert.match(last.url, /\/api\/v1\/tenants\/context$/);
  assert.equal(last.opts.headers["x-csrf-token"], "tok123");
  assert.deepEqual(JSON.parse(last.opts.body), { tenantId: "t 1" });
  await api.institutionOnboard({ type: "school", name: "A", academicYear: 2026 }, "idem-1");
  assert.deepEqual(JSON.parse(calls.at(-1).opts.body),
    { type: "school", name: "A", academicYear: 2026, idempotencyKey: "idem-1" });
  await api.examSubmitAttempt("at1", [{ questionId: "m1", selectedOptionIds: ["a"] }], "idem-2");
  assert.match(calls.at(-1).url, /\/exams\/attempts\/at1\/submit$/);
  await api.feesRecordCollection("inv1", { method: "cash", amountMinor: 100, reference: "r" }, "idem-3");
  last = calls.at(-1);
  assert.match(last.url, /\/fees\/invoices\/inv1\/collections$/);
  assert.deepEqual(JSON.parse(last.opts.body),
    { method: "cash", amountMinor: 100, reference: "r", idempotencyKey: "idem-3" });
  for (const c of calls.filter((x) => /institution|exams|fees/.test(x.url))) {
    assert.doesNotMatch(c.opts.body ?? "", /tenantId/, "tenant comes from session only");
  }
  const bad = createApiClient({ fetchImpl: async () => ok({ nope: true }) });
  await assert.rejects(() => bad.tenants(), (e) => e.kind === "bad_response");
  await assert.rejects(() => bad.exams(), (e) => e.kind === "bad_response");
});

test("browser wiring: loads/actions/forms wired, tenant switch invalidates cache", () => {
  const main = readFileSync(new URL("../src/main.js", import.meta.url), "utf8");
  for (const needle of ["api.tenants()", "api.tenantSwitch", "api.institutionSummary()",
    "api.exams()", "api.feesInvoices()", "tenantBoundAction", "TENANT_CONTEXT_UNCONFIRMED",
    "auth.me?.tenantId", "switch-tenant", "start-attempt", "verify-collection",
    "event.submitter", "buildExamAnswers"])
    assert.ok(main.includes(needle), needle);
  assert.doesNotMatch(main, /localStorage\.setItem\([^)]*(token|password)/i);
  const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
  assert.match(css, /\.page-form \.field select,\s*\n\.page-form \.field textarea \{[^}]*min-height:\s*52px/);
  for (const name of ["tenants", "institution", "exam", "fees"])
    assert.equal(parseRoute(`#/${name}`).name, name);
});
