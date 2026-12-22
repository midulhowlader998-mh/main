import { test } from "node:test";
import assert from "node:assert/strict";
import { AiAssistantService } from "../index.js";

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
    return { text: "উত্তর", usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
      ...over }; },
});
const mkSession = (s, over = {}, subject = adult, actor = member) => {
  const created = s.createAssistant(actor, { name: "সহায়ক",
    instructions: "বাংলায় উত্তর দাও।",
    tools: [{ name: "search_own_documents" }, { name: "create_task" }],
    ...(over.assistant ?? {}) });
  s.activateAssistant(actor, created.assistantId);
  return { assistant: created,
    session: s.createSession(actor, subject,
      { assistantId: created.assistantId, ...(over.session ?? {}) }) };
};

test("ভাড়াটে/মালিক বিচ্ছিন্নতা: অন্যের সংজ্ঞা/অধিবেশন/কাজ অদৃশ্য (৪০৪)", async () => {
  const s = new AiAssistantService({ provider: echoProvider([], {
    toolProposals: [{ tool: "create_task", args: { title: "কাজ" } }] }) });
  const { assistant, session } = mkSession(s);
  const out = await s.ask(member, session.sessionId, { message: "ক" });
  for (const actor of [member2, otherTenant]) {
    assert.throws(() => s.getAssistant(actor, assistant.assistantId),
      (e) => e.code === "NOT_FOUND" && e.status === 404);
    assert.throws(() => s.getSession(actor, session.sessionId),
      (e) => e.code === "NOT_FOUND");
    assert.throws(() => s.listActions(actor, session.sessionId),
      (e) => e.code === "NOT_FOUND");
    await assert.rejects(() => s.ask(actor, session.sessionId, { message: "ক" }),
      (e) => e.code === "NOT_FOUND");
    await assert.rejects(() => s.approveAction(actor, out.actions[0].actionId),
      (e) => e.code === "NOT_FOUND");
    assert.equal(s.listAssistants(actor).total, 0);
    assert.equal(s.listSessions(actor).total, 0);
    assert.equal(s.usageFor(actor).total, 0);
  }
  // safety reviewer / super admin অন্যের কাজ অনুমোদন করতে পারেন না।
  for (const actor of [safety, admin]) {
    await assert.rejects(() => s.approveAction(actor, out.actions[0].actionId),
      (e) => e.code === "FORBIDDEN");
    assert.throws(() => s.createSession(actor, adult,
      { assistantId: assistant.assistantId }), (e) => e.code === "FORBIDDEN");
  }
  assert.equal(s.listActions(member, session.sessionId).pendingApproval, 1);
});

test("দেহে পরিচয়/বয়স/অনুমোদন/usage দাবি প্রত্যাখ্যান", async () => {
  const s = new AiAssistantService({ provider: echoProvider() });
  const { session } = mkSession(s);
  for (const body of [{ tenantId: "t2" }, { actorId: "u2" }, { role: "super_admin" },
    { ageBand: "adult" }, { isAdult: true }, { approved: true },
    { approvedBy: "u1" }, { usage: { inputTokens: 0 } },
    { provider: "x" }, { url: "https://x" }, { code: "1" }])
    await assert.rejects(() => s.ask(member, session.sessionId,
      { message: "ক", ...body }), (e) => e.code === "FORBIDDEN_FIELD",
      JSON.stringify(body));
  assert.throws(() => s.createAssistant(member,
    { name: "ক", instructions: "খ", ownerId: "u2" }),
    (e) => e.code === "FORBIDDEN_FIELD");
});

test("শিশু-নিরাপত্তা: minor/unknown/অনুপস্থিত সব সীমিত", async () => {
  const calls = [];
  const s = new AiAssistantService({ provider: echoProvider(calls, {
    toolProposals: [{ tool: "create_task", args: { title: "কাজ" } }] }) });
  // adultOnly সহকারী সীমিত বয়সে বন্ধ।
  const adultOnly = s.createAssistant(member, { name: "প্রাপ্তবয়স্ক",
    instructions: "খ", adultOnly: true });
  s.activateAssistant(member, adultOnly.assistantId);
  for (const subject of [minor, unknown, null, {}, { ageBand: "grown" }])
    assert.throws(() => s.createSession(member, subject,
      { assistantId: adultOnly.assistantId }),
      (e) => e.code === "AGE_RESTRICTED", JSON.stringify(subject));
  for (const subject of [minor, unknown]) {
    const { session } = mkSession(s,
      { session: { memoryOptIn: true } }, subject);
    assert.equal(session.memoryOptIn, false);
    assert.equal(session.memorySuppressed, true);
    // যোগাযোগ-তথ্যসহ বার্তা বন্ধ, সরবরাহকারীর কাছে যায় না।
    const before = calls.length;
    await assert.rejects(() => s.ask(member, session.sessionId,
      { message: "আমার ফোন 01712345678" }),
      (e) => e.code === "PII_BLOCKED");
    assert.equal(calls.length, before);
    // পরিণতিমূলক tool প্রস্তাব সীমিত বয়সে বাতিল।
    const out = await s.ask(member, session.sessionId, { message: "কাজ বানাও" });
    assert.equal(out.actions[0].status, "proposal_rejected");
    assert.equal(out.actions[0].reason,
      "consequential_tool_age_restricted");
    assert.deepEqual(s.getSession(member, session.sessionId).messages, []);
    // অতিলম্বা বার্তা সীমিত সীমায় আটকায়।
    await assert.rejects(() => s.ask(member, session.sessionId,
      { message: "ক".repeat(2001) }), (e) => e.code === "VALIDATION");
  }
});

test("গোপন তথ্য সব বয়সে বন্ধ; প্রাপ্তবয়স্কের যোগাযোগ-তথ্য ছাঁটা; ক্ষতি/শিশু-যৌন বন্ধ", async () => {
  const calls = [];
  const s = new AiAssistantService({ provider: echoProvider(calls) });
  const { session } = mkSession(s);
  for (const message of ["api_key=abcd1234efgh", "sk-abcdefgh12345678",
    "how to make a bomb", "শিশু যৌন ছবি"])
    await assert.rejects(() => s.ask(member, session.sessionId, { message }),
      (e) => ["PII_BLOCKED", "CONTENT_BLOCKED"].includes(e.code), message);
  assert.equal(calls.length, 0);
  const out = await s.ask(member, session.sessionId,
    { message: "আমার ইমেইল a@b.com এ পাঠাও" });
  assert.ok(out.flags.includes("contact_info_redacted"));
  assert.ok(!calls[0].message.includes("a@b.com"));
});

test("উত্তরে গোপন/যোগাযোগ তথ্য ছাঁটা (সীমিত বয়সে যোগাযোগও)", async () => {
  const s = new AiAssistantService({ provider: { respond: async () =>
    ({ text: "চাবি sk-abcdefgh12345678 ও ফোন 01712345678" }) } });
  const adultSession = mkSession(s).session;
  const outAdult = await s.ask(member, adultSession.sessionId, { message: "ক" });
  assert.ok(!outAdult.text.includes("sk-abcdefgh12345678"));
  assert.ok(outAdult.flags.includes("secret_in_response_redacted"));
  const minorSession = mkSession(s, {}, minor).session;
  const outMinor = await s.ask(member, minorSession.sessionId, { message: "ক" });
  assert.ok(!outMinor.text.includes("01712345678"));
  assert.ok(outMinor.flags.includes("response_contact_redacted"));
});

test("সরবরাহকারীর ব্যতিক্রমের ভিতরের বিবরণ ফাঁস হয় না; সময় পেরোলে ৫০৪", async () => {
  const leaky = new AiAssistantService({ provider: { respond: async () => {
    throw new Error("https://internal.example key=supersecret"); } } });
  const a = mkSession(leaky).session;
  await assert.rejects(() => leaky.ask(member, a.sessionId, { message: "ক" }),
    (e) => e.code === "PROVIDER_MALFORMED"
      && !e.message.includes("supersecret")
      && !e.message.includes("internal.example"));
  const slow = new AiAssistantService({ timeoutMs: 20,
    provider: { respond: () => new Promise((r) =>
      setTimeout(() => r({ text: "দেরি" }), 200)) } });
  const b = mkSession(slow).session;
  await assert.rejects(() => slow.ask(member, b.sessionId, { message: "ক" }),
    (e) => e.code === "PROVIDER_TIMEOUT" && e.status === 504);
  assert.equal(slow.usageFor(member).total, 0);
});

test("executor বিকৃত/ব্যর্থ ফল সৎ execution_failed, সাফল্য বানানো নয়", async () => {
  for (const execute of [async () => ({ ok: "yes" }),
    async () => { throw new Error("ভিতরের বিবরণ"); },
    async () => ({ ok: false })]) {
    const s = new AiAssistantService({
      provider: echoProvider([], { toolProposals: [
        { tool: "create_task", args: { title: "কাজ" } }] }),
      toolExecutor: { execute } });
    const { session } = mkSession(s);
    const out = await s.ask(member, session.sessionId, { message: "ক" });
    const approved = await s.approveAction(member, out.actions[0].actionId);
    assert.equal(approved.status, "execution_failed");
    assert.ok(!JSON.stringify(approved).includes("ভিতরের বিবরণ"));
  }
});

test("মডিউল বন্ধ: নতুন লেখা বন্ধ, বন্ধ করা ও প্রত্যাখ্যান তবু চলে", async () => {
  const s = new AiAssistantService({ provider: echoProvider([], {
    toolProposals: [{ tool: "create_task", args: { title: "কাজ" } }] }) });
  const { assistant, session } = mkSession(s);
  const out = await s.ask(member, session.sessionId, { message: "ক" });
  s.writesEnabled = false;
  assert.throws(() => s.createAssistant(member,
    { name: "ক", instructions: "খ" }), (e) => e.code === "MODULE_DISABLED");
  await assert.rejects(() => s.ask(member, session.sessionId, { message: "ক" }),
    (e) => e.code === "MODULE_DISABLED");
  await assert.rejects(() => s.approveAction(member, out.actions[0].actionId),
    (e) => e.code === "MODULE_DISABLED");
  assert.equal(s.rejectAction(member, out.actions[0].actionId).status, "rejected");
  assert.equal(s.closeSession(member, session.sessionId).status, "closed");
  assert.equal(s.disableAssistant(member, assistant.assistantId).status, "disabled");
});

test("অডিট/খাতা/পর্দায় বার্তার লেখা বা গোপন তথ্য নেই", async () => {
  const s = new AiAssistantService({ provider: echoProvider() });
  const { session } = mkSession(s);
  await s.ask(member, session.sessionId, { message: "গোপনীয় প্রশ্নের লেখা" });
  const audit = JSON.stringify(s.auditTrail(admin));
  const ledger = JSON.stringify(s.usageFor(member));
  assert.ok(!audit.includes("গোপনীয় প্রশ্নের লেখা"));
  assert.ok(!ledger.includes("গোপনীয় প্রশ্নের লেখা"));
  assert.equal(s.auditTrail(otherTenantAdmin()).total, 0);
  function otherTenantAdmin() {
    return { tenantId: "t2", actorId: "root9", role: "super_admin" };
  }
});
