// Steps 161-164: catalog completeness, core flow, screen/API, edges.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CORE_ERROR_CATALOG, validateCatalog, validateCatalogEntry,
  createErrorService, createErrorRoutes,
  screenForError, screenForEmpty, displayText,
} from "../index.js";

const admin = { accountId: "a1", role: "platform_admin" };
const member = { accountId: "u1", role: "member" };

// --- 161/162: catalog + core flow ---
test("catalog: every code has bn+en title/message/guidance, no gaps", () => {
  const v = validateCatalog(CORE_ERROR_CATALOG);
  assert.equal(v.ok, true, v.problems.join(","));
  assert.equal(v.count, 26);
  for (const entry of CORE_ERROR_CATALOG) {
    assert.match(entry.messages.bn.message, /[\u0980-\u09FF]/, entry.code);
    assert.doesNotMatch(entry.messages.en.message, /[\u0980-\u09FF]/, entry.code);
    assert.ok(entry.messages.bn.guidance.length > 0, entry.code);
    assert.ok(entry.messages.en.guidance.length > 0, entry.code);
  }
});

test("core flow: server failure code -> bn and en envelope with guidance", () => {
  const svc = createErrorService();
  const { status, body } = svc.envelope({ code: "RATE_LIMITED",
    params: { seconds: 30 }, retryAfterSeconds: 30, requestId: "req-12345678" });
  assert.equal(status, 429);
  assert.equal(body.error.code, "RATE_LIMITED");
  assert.match(body.error.guidance.bn, /30/);
  assert.match(body.error.guidance.en, /30/);
  assert.equal(body.error.retryable, true);
  assert.equal(body.error.retryAfterSeconds, 30);
  assert.equal(body.requestId, "req-12345678");
  assert.equal("ok" in body || "success" in body.error, false);
});

test("field errors sit beside fields; user fixes and resubmits", () => {
  const svc = createErrorService();
  const { status, body } = svc.envelope({ code: "VALIDATION_FAILED",
    fields: [
      { field: "email", code: "FIELD_INVALID" },
      { field: "name", code: "FIELD_REQUIRED" },
      { field: "password", code: "FIELD_TOO_SHORT", params: { min: 8 } },
    ] });
  assert.equal(status, 400);
  assert.equal(body.error.fields.length, 3);
  assert.match(body.error.fields[2].message.en, /8/);
  assert.match(body.error.fields[2].message.bn, /8/);
  for (const f of body.error.fields) {
    assert.ok(f.message.bn && f.message.en, f.field);
  }
  // Fixed input: no fields, no error invented.
  const clean = svc.fieldErrors([]);
  assert.deepEqual(clean, []);
});

test("unknown code -> generic honest message + requestId, code not echoed", () => {
  const svc = createErrorService();
  const { status, body } = svc.envelope({ code: "SECRET_INTERNAL_THING" });
  assert.equal(status, 500);
  assert.equal(body.error.code, "UNKNOWN_ERROR");
  assert.ok(body.error.message.bn && body.error.message.en);
  assert.match(body.requestId, /^[A-Za-z0-9_-]{8,64}$/);
  assert.equal(JSON.stringify(body).includes("SECRET_INTERNAL_THING"), false);
});

test("register: complete new code works; duplicate rejected", () => {
  const svc = createErrorService();
  svc.register({ code: "COURSE_FULL", httpStatus: 409, category: "conflict",
    retryable: false, messages: {
      bn: { title: "আসন শেষ", message: "এই কোর্সের সব আসন পূর্ণ হয়ে গেছে।",
        guidance: "অন্য ব্যাচ বেছে নিন।" },
      en: { title: "Course full", message: "All seats in this course are taken.",
        guidance: "Choose another batch." } } });
  assert.equal(svc.lookup("COURSE_FULL").httpStatus, 409);
  assert.throws(() => svc.register({ code: "COURSE_FULL", httpStatus: 409,
    category: "conflict", retryable: false, messages: {
      bn: { title: "আসন শেষ", message: "আসন পূর্ণ।", guidance: "অন্য ব্যাচ নিন।" },
      en: { title: "Full", message: "Seats are taken.", guidance: "Pick another." } } }),
    (e) => e.code === "DUPLICATE");
});

// --- 163: screen + API ---
test("admin catalog route: admin reads all, member 403, no actor 401", async () => {
  const handle = createErrorRoutes(createErrorService());
  const ok = await handle({ method: "GET",
    path: "/api/admin/errors/catalog", actor: admin });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.count, 26);
  assert.equal(ok.body.data.complete, true);
  assert.deepEqual(ok.body.data.problems, []);
  for (const entry of ok.body.data.entries) {
    assert.ok(entry.message.bn && entry.message.en, entry.code);
    assert.ok(entry.guidance.bn && entry.guidance.en, entry.code);
  }
  const denied = await handle({ method: "GET",
    path: "/api/admin/errors/catalog", actor: member,
    query: { role: "platform_admin" } }); // query role ignored
  assert.equal(denied.status, 403);
  assert.ok(denied.body.error.message.bn);
  const anon = await handle({ method: "GET",
    path: "/api/admin/errors/catalog" });
  assert.equal(anon.status, 401);
});

test("route edges: unknown path 404, wrong method 405, bn/en screen", async () => {
  const handle = createErrorRoutes(createErrorService());
  const nf = await handle({ method: "GET", path: "/api/nope", actor: admin });
  assert.equal(nf.status, 404);
  assert.equal(nf.body.screen.state, "error");
  assert.match(nf.body.screen.label, /[\u0980-\u09FF]/);
  const mm = await handle({ method: "POST",
    path: "/api/admin/errors/catalog", actor: admin,
    query: { locale: "en" } });
  assert.equal(mm.status, 405);
  assert.doesNotMatch(mm.body.screen.label, /[\u0980-\u09FF]/);
  assert.equal(mm.body.screen.minTouchTargetPx, 44);
  assert.equal(mm.body.screen.role, "alert");
});

test("screen: retry only when retryable; fields + summary; requestId shown", () => {
  const svc = createErrorService();
  const retryable = screenForError(
    svc.envelope({ code: "SERVICE_UNAVAILABLE" }).body, "bn");
  assert.ok(retryable.retry);
  assert.match(retryable.retry.label, /[\u0980-\u09FF]/);
  const notRetryable = screenForError(
    svc.envelope({ code: "PERMISSION_DENIED" }).body, "en");
  assert.equal(notRetryable.retry, null);
  const form = screenForError(svc.envelope({ code: "VALIDATION_FAILED",
    fields: [{ field: "email", code: "FIELD_INVALID" },
             { field: "name", code: "FIELD_REQUIRED" }] }).body, "bn");
  assert.equal(form.summary.count, 2);
  assert.equal(form.fields[0].placement, "beside_field");
  assert.equal(form.fields[0].ariaInvalid, true);
  assert.ok(form.requestId);
  assert.ok(form.fixFieldsLabel);
});

test("empty state is honest, offline state distinct, both languages", () => {
  const emptyBn = screenForEmpty("bn");
  assert.equal(emptyBn.state, "empty");
  assert.match(emptyBn.label, /[\u0980-\u09FF]/);
  assert.match(screenForEmpty("en").label, /Nothing/);
  const svc = createErrorService();
  const offline = screenForError(
    svc.envelope({ code: "NETWORK_UNREACHABLE" }).body, "en");
  assert.equal(offline.state, "offline");
  assert.ok(offline.retry);
  assert.match(offline.labels.bn, /[\u0980-\u09FF]/);
});

// --- 164: edge cases ---
test("edge: new code missing one language is rejected at registration", () => {
  const svc = createErrorService();
  const bnOnly = { code: "ONLY_BANGLA", httpStatus: 400,
    category: "validation", retryable: false, messages: {
      bn: { title: "শিরোনাম", message: "বার্তা এখানে।", guidance: "নির্দেশনা।" } } };
  assert.ok(validateCatalogEntry(bnOnly).includes("missing_en"));
  assert.throws(() => svc.register(bnOnly),
    (e) => e.code === "VALIDATION_FAILED");
  // Bangla copied into English slot is also a missing translation.
  const copied = { ...bnOnly, code: "COPIED_LANG", messages: {
    bn: bnOnly.messages.bn, en: bnOnly.messages.bn } };
  assert.ok(validateCatalogEntry(copied).includes("en_contains_bangla"));
});

test("edge: legacy one-language entry falls back honestly, never blank", () => {
  const svc = createErrorService({ legacyEntries: [{
    code: "LEGACY_THING", httpStatus: 400, category: "validation",
    retryable: false, messages: {
      en: { title: "Old problem", message: "An old problem happened.",
        guidance: "Try again." } } }] });
  const { body } = svc.envelope({ code: "LEGACY_THING" });
  assert.equal(body.error.localeFallback, true);
  assert.ok(body.error.message.bn.length > 0);
  assert.equal(body.error.message.bn, body.error.message.en);
  const screen = screenForError(body, "bn");
  assert.equal(screen.localeFallback, true);
  assert.ok(screen.label.length > 0);
});

test("edge: very long message capped at registration, display wraps/truncates", () => {
  const long = { code: "TOO_WORDY", httpStatus: 400, category: "validation",
    retryable: false, messages: {
      bn: { title: "লম্বা", message: "ক".repeat(281), guidance: "ঠিক করুন।" },
      en: { title: "Long", message: "x".repeat(281), guidance: "Fix it." } } };
  const problems = validateCatalogEntry(long);
  assert.ok(problems.includes("too_long_bn_message"));
  assert.ok(problems.includes("too_long_en_message"));
  const shown = displayText("ক".repeat(400));
  assert.equal(shown.truncated, true);
  assert.ok(shown.text.length <= 160);
  const svc = createErrorService();
  const screen = screenForError(
    svc.envelope({ code: "INTERNAL" }).body, "bn");
  assert.equal(screen.wrap, "anywhere");
});

test("edge: many field errors deduped and capped at 20", () => {
  const svc = createErrorService();
  const fields = [];
  for (let i = 0; i < 30; i++)
    fields.push({ field: `field${i}`, code: "FIELD_INVALID" });
  fields.push({ field: "field0", code: "FIELD_INVALID" }); // duplicate
  fields.push({ field: "bad field!", code: "NOPE_CODE" }); // sanitised
  const out = svc.fieldErrors(fields);
  assert.equal(out.length, 20);
  assert.equal(new Set(out.map((f) => f.field)).size, 20);
  const one = svc.fieldErrors([{ field: "bad field!", code: "NOPE_CODE" }]);
  assert.equal(one[0].field, "_form");
  assert.equal(one[0].code, "FIELD_INVALID");
});

test("edge: server no-response/timeout never claims success", () => {
  const svc = createErrorService();
  for (const code of ["NETWORK_UNREACHABLE", "TIMEOUT"]) {
    const { body } = svc.envelope({ code });
    assert.equal(body.error.retryable, true, code);
    assert.equal("ok" in body, false);
    assert.doesNotMatch(body.error.message.en, /success/i);
  }
  // Timeout honestly says completion is uncertain.
  assert.match(svc.lookup("TIMEOUT").message.en, /not certain/);
  assert.match(svc.lookup("TIMEOUT").message.bn, /নিশ্চিত নয়/);
});

test("edge: params are numeric-only; user strings never echoed", () => {
  const svc = createErrorService();
  const { body } = svc.envelope({ code: "FIELD_TOO_SHORT",
    params: { min: "8; DROP TABLE users" } });
  assert.equal(JSON.stringify(body).includes("DROP"), false);
  const ok = svc.envelope({ code: "FIELD_TOO_SHORT", params: { min: 8.9 } });
  assert.match(ok.body.error.message.en, /8/);
  const badId = svc.envelope({ code: "INTERNAL",
    requestId: "../../etc/passwd" });
  assert.doesNotMatch(badId.body.requestId, /\//);
});

test("thrown known-code error uses catalog text, not its own message", () => {
  const svc = createErrorService();
  const err = new Error("users table exploded at /home/x");
  err.code = "VALIDATION_FAILED";
  err.fields = [{ field: "email", code: "FIELD_INVALID" }];
  const { status, body } = svc.envelopeFromError(err);
  assert.equal(status, 400);
  assert.equal(body.error.fields.length, 1);
  assert.equal(JSON.stringify(body).includes("exploded"), false);
});
