import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AiAssistantService, TOOL_NAMES, TOOL_CATALOG, validateToolArgs,
  aiAssistantScreen, aiAssistantErrorScreen, createAiAssistantRoutes,
  AI_ASSISTANT_ROUTES, errorMessages, ERROR_TEXT } from "../index.js";

const member = { tenantId: "t1", actorId: "u1", role: "member" };
const member2 = { tenantId: "t1", actorId: "u2", role: "member" };
const otherTenant = { tenantId: "t2", actorId: "u9", role: "member" };
const safety = { tenantId: "t1", actorId: "safe1", role: "safety_reviewer" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const adult = { ageBand: "adult" };
const minor = { ageBand: "minor" };
const unknown = { ageBand: "unknown" };
const echoProvider = (calls = [], over = {}) => ({
  respond: async (p) => { calls.push(p);
    return { text: "উত্তর", usage: { inputTokens: 11, outputTokens: 7, totalTokens: 18 },
      ...over }; },
});
const mkAssistant = (s, over = {}) => {
  const created = s.createAssistant(member, { name: "সহায়ক",
    instructions: "বাংলায় উত্তর দাও।",
    tools: [{ name: "search_own_documents" }, { name: "create_task" }],
    ...over });
  s.activateAssistant(member, created.assistantId);
  return created;
};
const mkSession = (s, over = {}, subject = adult) => {
  const a = mkAssistant(s, over.assistant ?? {});
  return { assistant: a,
    session: s.createSession(member, subject,
      { assistantId: a.assistantId, ...(over.session ?? {}) }) };
};

test("সংজ্ঞা: draft→active, হালনাগাদে সংস্করণ বাড়ে, disabled থেকে ফেরা নয়", () => {
  const s = new AiAssistantService();
  const created = s.createAssistant(member, { name: "সহায়ক",
    instructions: "বাংলায় উত্তর দাও।", tools: [{ name: "create_task" }] });
  assert.equal(created.status, "draft");
  assert.equal(created.version, 1);
  assert.throws(() => s.createSession(member, adult,
    { assistantId: created.assistantId }),
    (e) => e.code === "ASSISTANT_NOT_ACTIVE");
  const updated = s.updateAssistant(member, created.assistantId,
    { name: "নতুন নাম" });
  assert.equal(updated.version, 2);
  assert.equal(s.activateAssistant(member, created.assistantId).status, "active");
  assert.equal(s.disableAssistant(member, created.assistantId).status, "disabled");
  assert.throws(() => s.activateAssistant(member, created.assistantId),
    (e) => e.code === "ASSISTANT_NOT_ACTIVE");
  const dup = s.createAssistant(member, { name: "ক", instructions: "খ",
    idempotencyKey: "k1" });
  const dup2 = s.createAssistant(member, { name: "ক", instructions: "খ",
    idempotencyKey: "k1" });
  assert.equal(dup2.assistantId, dup.assistantId);
  assert.equal(dup2.duplicate, true);
});

test("tool allowlist ঘোষণামূলক মাত্র: handler/url/code/অজানা tool প্রত্যাখ্যান", () => {
  const s = new AiAssistantService();
  for (const tools of [[{ name: "run_code" }], [{ name: "*" }],
    [{ name: "create_task", handler: "x" }],
    [{ name: "create_task", url: "https://example.com" }],
    [{ name: "create_task", code: "1+1" }],
    [{ name: "create_task" }, { name: "create_task" }],
    ["create_task"], "create_task"])
    assert.throws(() => s.createAssistant(member,
      { name: "ক", instructions: "খ", tools }),
      (e) => e.code === "INVALID_TOOL", JSON.stringify(tools));
  assert.deepEqual([...TOOL_NAMES].sort(),
    ["create_draft", "create_task", "export_data", "schedule_reminder",
     "search_own_documents", "send_message", "summarize_text"]);
  assert.equal(TOOL_CATALOG.send_message.consequential, true);
  assert.equal(TOOL_CATALOG.search_own_documents.consequential, false);
});

test("tool যুক্তির বন্ধ schema: বিপজ্জনক/অজানা চাবি ও গোপন তথ্য বাতিল", () => {
  assert.deepEqual(validateToolArgs("create_task", { title: "কাজ" }),
    { title: "কাজ" });
  for (const args of [{ title: "ক", url: "https://x" },
    { title: "ক", sql: "DROP" }, { title: "ক", extra: 1 },
    { note: "শিরোনাম নেই" }, { title: "api_key=abcd1234" },
    { title: "<b>ক</b>" }])
    assert.equal(validateToolArgs("create_task", args), null,
      JSON.stringify(args));
  assert.equal(validateToolArgs("schedule_reminder",
    { title: "ক", afterMinutes: 0 }), null);
  assert.equal(validateToolArgs("schedule_reminder",
    { title: "ক", afterMinutes: 30 }).afterMinutes, 30);
});

test("মূল প্রবাহ: উত্তর ও খাতা সরবরাহকারীর echo থেকে হুবহু, উৎস মিললে", async () => {
  const calls = [];
  const s = new AiAssistantService({ provider: {
    respond: async (p) => { calls.push(p);
      return { text: "নথি অনুযায়ী উত্তর।",
        citations: [{ sourceId: "doc1" }],
        usage: { inputTokens: 11, outputTokens: 7, totalTokens: 18 } }; },
  } });
  const { session } = mkSession(s);
  const out = await s.ask(member, session.sessionId,
    { message: "আমার নথিতে কী আছে?",
      contextRefs: [{ id: "doc1", label: "আমার নথি" }] });
  assert.equal(out.text, "নথি অনুযায়ী উত্তর।");
  assert.deepEqual(out.citations, [{ sourceId: "doc1", label: "আমার নথি" }]);
  assert.deepEqual(out.usage,
    { inputTokens: 11, outputTokens: 7, totalTokens: 18 });
  const usage = s.usageFor(member);
  assert.equal(usage.total, 1);
  assert.equal(usage.totals.totalTokens, 18);
  assert.deepEqual(calls[0].history, []);
  assert.deepEqual(calls[0].tools.map((t) => t.name),
    ["search_own_documents", "create_task"]);
});

test("সরবরাহকারী অসংযুক্ত: সৎ ৫০৩, বানানো উত্তর নেই, খাতা খালি", async () => {
  const s = new AiAssistantService();
  const { session } = mkSession(s);
  await assert.rejects(() => s.ask(member, session.sessionId,
    { message: "হ্যালো" }),
    (e) => e.code === "PROVIDER_UNBOUND" && e.status === 503);
  assert.equal(s.usageFor(member).total, 0);
  assert.equal(s.getSession(member, session.sessionId).messageCount, 0);
  assert.equal(s.stats(admin).providerBound, false);
});

test("echo না থাকলে usage null ও খাতা নেই; বিকৃত echo/উৎস ৫০২", async () => {
  const noEcho = new AiAssistantService({ provider: {
    respond: async () => ({ text: "উত্তর" }) } });
  const a = mkSession(noEcho);
  const out = await noEcho.ask(member, a.session.sessionId, { message: "ক" });
  assert.equal(out.usage, null);
  assert.equal(noEcho.usageFor(member).total, 0);
  const badEcho = new AiAssistantService({ provider: {
    respond: async () => ({ text: "উত্তর",
      usage: { inputTokens: "x", outputTokens: 1 } }) } });
  const b = mkSession(badEcho);
  await assert.rejects(() => badEcho.ask(member, b.session.sessionId,
    { message: "ক" }), (e) => e.code === "PROVIDER_MALFORMED" && e.status === 502);
  const fakeSource = new AiAssistantService({ provider: {
    respond: async () => ({ text: "উত্তর",
      citations: [{ sourceId: "অন্যের-নথি" }] }) } });
  const c = mkSession(fakeSource);
  await assert.rejects(() => fakeSource.ask(member, c.session.sessionId,
    { message: "ক", contextRefs: [{ id: "doc1", label: "আমার" }] }),
    (e) => e.code === "PROVIDER_MALFORMED");
});

test("পরিণতিমূলক প্রস্তাব: অনুমোদন ছাড়া চলে না, executor অসংযুক্তে সৎ অপেক্ষমাণ", async () => {
  const executed = [];
  const s = new AiAssistantService({ provider: echoProvider([], {
    toolProposals: [{ tool: "create_task", args: { title: "কাজ" } }] }) });
  const { session } = mkSession(s);
  const out = await s.ask(member, session.sessionId, { message: "কাজ বানাও" });
  assert.equal(out.actions.length, 1);
  assert.equal(out.actions[0].status, "pending_approval");
  assert.equal(executed.length, 0);
  const approved = await s.approveAction(member, out.actions[0].actionId);
  assert.equal(approved.status, "approved_pending_execution");
  const again = await s.approveAction(member, out.actions[0].actionId);
  assert.equal(again.status, "approved_pending_execution");
});

test("executor বাঁধা: অনুমোদনের পর একবারই চলে, দ্বৈত অনুমোদনে আবার নয়", async () => {
  const calls = [];
  const s = new AiAssistantService({
    provider: echoProvider([], {
      toolProposals: [{ tool: "create_task", args: { title: "কাজ" } }] }),
    toolExecutor: { execute: async (p) => { calls.push(p);
      return { ok: true, summary: "তৈরি হয়েছে" }; } } });
  const { session } = mkSession(s);
  const out = await s.ask(member, session.sessionId, { message: "কাজ বানাও" });
  assert.equal(calls.length, 0);
  const approved = await s.approveAction(member, out.actions[0].actionId);
  assert.equal(approved.status, "executed");
  assert.equal(approved.summary, "তৈরি হয়েছে");
  assert.deepEqual(calls[0].args, { title: "কাজ" });
  await s.approveAction(member, out.actions[0].actionId);
  assert.equal(calls.length, 1);
});

test("প্রত্যাখ্যান ও মেয়াদ: প্রত্যাখ্যাত/মেয়াদোত্তীর্ণ কাজ কখনো চলে না", async () => {
  let now = 1_000_000;
  const calls = [];
  const s = new AiAssistantService({ now: () => now, approvalTtlMs: 1000,
    provider: echoProvider([], {
      toolProposals: [{ tool: "create_task", args: { title: "কাজ" } }] }),
    toolExecutor: { execute: async (p) => { calls.push(p); return { ok: true }; } } });
  const { session } = mkSession(s);
  const first = await s.ask(member, session.sessionId, { message: "ক" });
  assert.equal(s.rejectAction(member, first.actions[0].actionId).status, "rejected");
  await assert.rejects(() => s.approveAction(member, first.actions[0].actionId),
    (e) => e.code === "ACTION_NOT_PENDING");
  const second = await s.ask(member, session.sessionId, { message: "খ" });
  now += 2000;
  await assert.rejects(() => s.approveAction(member, second.actions[0].actionId),
    (e) => e.code === "ACTION_EXPIRED");
  assert.equal(calls.length, 0);
});

test("allowlist-বাইরের/ভুল-যুক্তির প্রস্তাব বাতিল লেখা হয়, চলে না", async () => {
  const calls = [];
  const s = new AiAssistantService({
    provider: echoProvider([], { toolProposals: [
      { tool: "send_message", args: { recipientRef: "u2", body: "হাই" } },
      { tool: "create_task", args: { title: "ক", url: "https://x" } },
      { tool: "run_code", args: { code: "1" } }] }),
    toolExecutor: { execute: async (p) => { calls.push(p); return { ok: true }; } } });
  const { session } = mkSession(s);
  const out = await s.ask(member, session.sessionId, { message: "ক" });
  assert.deepEqual(out.actions.map((x) => x.status),
    ["proposal_rejected", "proposal_rejected", "proposal_rejected"]);
  assert.deepEqual(out.actions.map((x) => x.reason),
    ["tool_not_allowlisted", "tool_args_invalid", "tool_not_allowlisted"]);
  assert.equal(calls.length, 0);
});

test("পাঠ-শুধু tool: executor বাঁধা থাকলে চলে, নইলে সৎ pending_execution", async () => {
  const bound = new AiAssistantService({
    provider: echoProvider([], { toolProposals: [
      { tool: "search_own_documents", args: { query: "নথি" } }] }),
    toolExecutor: { execute: async () => ({ ok: true, summary: "২টি নথি" }) } });
  const a = mkSession(bound);
  const outA = await bound.ask(member, a.session.sessionId, { message: "খোঁজো" });
  assert.equal(outA.actions[0].status, "executed");
  const unbound = new AiAssistantService({
    provider: echoProvider([], { toolProposals: [
      { tool: "search_own_documents", args: { query: "নথি" } }] }) });
  const b = mkSession(unbound);
  const outB = await unbound.ask(member, b.session.sessionId, { message: "খোঁজো" });
  assert.equal(outB.actions[0].status, "pending_execution");
});

test("স্মৃতি opt-in: প্রাপ্তবয়স্কে ছাঁটা ইতিহাস যায়, বন্ধ থাকলে যায় না, মোছা যায়", async () => {
  const calls = [];
  const s = new AiAssistantService({ provider: echoProvider(calls) });
  const { session } = mkSession(s, { session: { memoryOptIn: true } });
  await s.ask(member, session.sessionId,
    { message: "আমার ইমেইল a@b.com মনে রেখো" });
  await s.ask(member, session.sessionId, { message: "আগে কী বললাম?" });
  assert.equal(calls[1].history.length, 2);
  assert.ok(!JSON.stringify(calls[1].history).includes("a@b.com"));
  const view = s.getSession(member, session.sessionId);
  assert.equal(view.messages.length, 4);
  assert.ok(!JSON.stringify(view.messages).includes("a@b.com"));
  assert.equal(s.clearMemory(member, session.sessionId).messages.length, 0);
  const noMem = mkSession(s);
  await s.ask(member, noMem.session.sessionId, { message: "হ্যালো" });
  assert.deepEqual(calls.at(-1).history, []);
  assert.deepEqual(s.getSession(member, noMem.session.sessionId).messages, []);
});

test("দ্বৈত জমা: এক ডাক এক খাতা; ভিন্ন দেহে একই চাবি ৪০৯; ব্যর্থতায় আবার চলে", async () => {
  const calls = [];
  const s = new AiAssistantService({ provider: echoProvider(calls) });
  const { session } = mkSession(s);
  const first = await s.ask(member, session.sessionId,
    { message: "ক", idempotencyKey: "i1" });
  const dup = await s.ask(member, session.sessionId,
    { message: "ক", idempotencyKey: "i1" });
  assert.equal(dup.turnId, first.turnId);
  assert.equal(dup.duplicate, true);
  assert.equal(calls.length, 1);
  assert.equal(s.usageFor(member).total, 1);
  await assert.rejects(() => s.ask(member, session.sessionId,
    { message: "খ", idempotencyKey: "i1" }),
    (e) => e.code === "IDEMPOTENCY_CONFLICT" && e.status === 409);
  const unbound = new AiAssistantService();
  const b = mkSession(unbound);
  await assert.rejects(() => unbound.ask(member, b.session.sessionId,
    { message: "ক", idempotencyKey: "i1" }),
    (e) => e.code === "PROVIDER_UNBOUND");
  unbound.provider = echoProvider();
  const retry = await unbound.ask(member, b.session.sessionId,
    { message: "ক", idempotencyKey: "i1" });
  assert.equal(retry.text, "উত্তর");
});

test("অধিবেশন বন্ধ ও সহকারী বন্ধ হলে জিজ্ঞাসা বন্ধ; সীমা", async () => {
  const s = new AiAssistantService({ provider: echoProvider(),
    maxActiveSessionsPerUser: 1 });
  const { assistant, session } = mkSession(s);
  assert.throws(() => s.createSession(member, adult,
    { assistantId: assistant.assistantId }),
    (e) => e.code === "LIMIT_REACHED");
  s.closeSession(member, session.sessionId);
  await assert.rejects(() => s.ask(member, session.sessionId, { message: "ক" }),
    (e) => e.code === "SESSION_CLOSED");
  const second = s.createSession(member, adult,
    { assistantId: assistant.assistantId });
  s.disableAssistant(member, assistant.assistantId);
  await assert.rejects(() => s.ask(member, second.sessionId, { message: "ক" }),
    (e) => e.code === "ASSISTANT_NOT_ACTIVE");
});

test("পর্দা: মোবাইল-প্রথম, একটিমাত্র বদল, সৎ খালি ও অসংযুক্ত অবস্থা, বাংলা/ইংরেজি", () => {
  const empty = aiAssistantScreen({}, "bn");
  assert.equal(empty.layout, "mobile-first");
  assert.equal(empty.languageToggle.count, 1);
  assert.equal(empty.provider.bound, false);
  assert.ok(empty.assistants.emptyLabel);
  assert.ok(empty.sessions.emptyLabel);
  assert.ok(empty.pendingApprovals.emptyLabel);
  assert.ok(empty.usage.emptyLabel);
  const en = aiAssistantScreen({ providerBound: true,
    assistants: [{ assistantId: "a1", name: "<b>ক</b>", status: "active",
      tools: [{ name: "create_task" }] }],
    pendingApprovals: 2,
    usage: { total: 1, totals: { totalTokens: 18 } } }, "en");
  assert.equal(en.headline, "AI assistant");
  assert.equal(en.assistants.cards[0].name, "&lt;b&gt;ক&lt;/b&gt;");
  assert.equal(en.pendingApprovals.total, 2);
  assert.equal(en.usage.totalTokens.value, 18);
  const err = aiAssistantErrorScreen("PROVIDER_UNBOUND", "bn");
  assert.equal(err.languageToggle.count, 1);
  assert.ok(err.message.includes("যুক্ত নয়"));
});

test("পথ: ১৮টি, মূল প্রবাহ ও ত্রুটি-আকার, অজানা পথ ৪০৪, ভুল পদ্ধতি ৪০৫", async () => {
  assert.equal(AI_ASSISTANT_ROUTES.length, 18);
  assert.equal(new Set(AI_ASSISTANT_ROUTES).size, 18);
  const s = new AiAssistantService({ provider: echoProvider() });
  const handle = createAiAssistantRoutes(s);
  const created = await handle({ method: "POST",
    path: "/api/developer/ai-assistant/assistants", actor: member,
    body: { name: "সহায়ক", instructions: "বাংলায় উত্তর দাও।",
      tools: [{ name: "create_task" }] } });
  assert.equal(created.status, 201);
  const id = created.body.assistantId;
  await handle({ method: "POST",
    path: `/api/developer/ai-assistant/assistants/${id}/activate`,
    actor: member });
  const sess = await handle({ method: "POST",
    path: "/api/developer/ai-assistant/sessions", actor: member,
    subject: adult, body: { assistantId: id } });
  assert.equal(sess.status, 201);
  const asked = await handle({ method: "POST",
    path: `/api/developer/ai-assistant/sessions/${sess.body.sessionId}/ask`,
    actor: member, body: { message: "হ্যালো" } });
  assert.equal(asked.status, 200);
  assert.equal(asked.body.text, "উত্তর");
  const screen = await handle({ method: "GET",
    path: "/api/developer/ai-assistant/screen", actor: member,
    query: { locale: "en" } });
  assert.equal(screen.body.screen.languageToggle.count, 1);
  assert.equal((await handle({ method: "GET", path: "/nope",
    actor: member })).status, 404);
  assert.equal((await handle({ method: "DELETE",
    path: "/api/developer/ai-assistant/assistants",
    actor: member })).status, 405);
});

test("ত্রুটি দুই ভাষায়; মাইগ্রেশনে RLS+down, যথেচ্ছ কোডের স্তম্ভ নেই", () => {
  for (const [code, text] of Object.entries(ERROR_TEXT)) {
    assert.ok(text.bn && text.en, code);
    assert.deepEqual(errorMessages(code), text);
  }
  const sql = readFileSync(new URL(
    "../migrations/0001_ai_assistant.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_ai_assistant.down.sql", import.meta.url), "utf8");
  assert.equal((sql.match(/FORCE ROW LEVEL SECURITY/g) ?? []).length, 7);
  assert.equal((sql.match(/CREATE POLICY/g) ?? []).length, 7);
  assert.ok(sql.includes("NOT applied to any live database"));
  assert.ok(!/handler|endpoint|script|command/.test(
    sql.replace(/--[^\n]*/g, "")));
  for (const table of ["ai_assistant_definitions", "ai_assistant_sessions",
    "ai_assistant_messages", "ai_assistant_turns", "ai_assistant_actions",
    "ai_assistant_usage_ledger", "ai_assistant_audit"])
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${table}`), table);
});

test("পরিসংখ্যান: ০/০/০, auditChain false, অডিট শুধু reviewer/admin", async () => {
  const s = new AiAssistantService({ provider: echoProvider() });
  const { session } = mkSession(s);
  await s.ask(member, session.sessionId, { message: "ক" });
  const stats = s.stats(admin);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.auditChain, false);
  assert.equal(stats.completedTurns, 1);
  assert.ok(s.auditTrail(safety).total > 0);
  assert.throws(() => s.auditTrail(member), (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.stats(safety), (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.createAssistant(admin,
    { name: "ক", instructions: "খ" }), (e) => e.code === "FORBIDDEN");
});
