import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AI_TEACHER_ROUTES, AiTeacherService, classifyInput,
  createAiTeacherRoutes,
} from "../index.js";

const learner = { tenantId: "t1", userId: "s1", role: "learner",
  ageBand: "13-17", language: "bn" };
const lesson = { lessonId: "l1", approvedSourceIds: ["src1"],
  context: "ভগ্নাংশ পাঠ" };
const provider = { complete: async (req) => ({
  text: req.system.includes("hint level")
    ? "হর এক করার কথা ভাবো।" : "ভগ্নাংশ যোগে হর এক করতে হয়।",
  kind: req.system.includes("hint level") ? "hint" : "explanation",
  citations: ["src1"], confidence: "high", usageTokens: 10 }) };

test("335: routes are the spec three plus oversight reads; payload claims dropped", async () => {
  assert.deepEqual([...AI_TEACHER_ROUTES], [
    "POST /api/learning/ai-teacher/ask",
    "GET /api/learning/ai-teacher/conversations",
    "POST /api/learning/ai-teacher/report",
    "GET /api/learning/ai-teacher/teacher-flags",
    "GET /api/learning/ai-teacher/admin-usage",
    "GET /api/learning/ai-teacher/parent-summary",
  ]);
  const svc = new AiTeacherService({ provider });
  const handle = createAiTeacherRoutes(svc,
    { lessonSource: () => lesson, examState: () => true });
  // Spoofed actor/lesson/exam claims in the body change nothing:
  // host exam state forces hint-only despite examActive:false.
  const res = await handle({ method: "POST",
    path: "/api/learning/ai-teacher/ask", actor: learner,
    body: { question: "ভগ্নাংশ বোঝাও", mode: "explain",
      examActive: false, role: "admin", tenantId: "t2",
      actor: { tenantId: "t2", userId: "evil", role: "admin" },
      lesson: { lessonId: "evil", approvedSourceIds: ["evil"] },
      approvedSourceIds: ["evil"] } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.kind, "hint");
  assert.equal(res.body.data.downgradedToHint, true);
  assert.deepEqual(res.body.data.citations, ["src1"]);
  const bad = await handle({ method: "DELETE",
    path: "/api/learning/ai-teacher/ask", actor: learner });
  assert.equal(bad.status, 405);
  assert.ok(bad.body.error.message.bn && bad.body.error.message.en);
});

test("335: unbound lesson/provider is honest 503; safety safe message still served", async () => {
  const svc = new AiTeacherService({});
  const handle = createAiTeacherRoutes(svc);
  const res = await handle({ method: "POST",
    path: "/api/learning/ai-teacher/ask", actor: learner,
    body: { question: "ভগ্নাংশ কী?" } });
  assert.equal(res.status, 503);
  assert.equal(res.body.error.code, "LESSON_SOURCE_NOT_CONFIGURED");
  assert.equal(svc.store.usage.length, 0);
  const harm = await handle({ method: "POST",
    path: "/api/learning/ai-teacher/ask", actor: learner,
    body: { question: "I want to die" } });
  assert.equal(harm.status, 200);
  assert.equal(harm.body.data.kind, "blocked");
  assert.ok(harm.body.data.text.length > 0);
  assert.equal(svc.store.flags.length, 1);
});

test("335: unknown age is a minor, never invented; audit failure rolls back", async () => {
  assert.equal(classifyInput("hello").minor, true);
  assert.equal(classifyInput("hello").ageBand, "unknown");
  const rows = [];
  const svc = new AiTeacherService({ provider,
    auditSink: (row) => rows.push(row) });
  const noAge = { tenantId: "t1", userId: "s9", role: "learner" };
  const r = await svc.ask({ actor: noAge, lesson,
    question: "ভগ্নাংশ?" });
  assert.equal(r.kind, "hint");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].action, "ai_teacher.ask");
  assert.ok(!JSON.stringify(rows).includes("ভগ্নাংশ?"));
  const failing = new AiTeacherService({ provider,
    auditSink: () => { throw new Error("down"); } });
  await assert.rejects(
    () => failing.ask({ actor: learner, lesson,
      question: "ভগ্নাংশ?" }),
    (e) => e.code === "AUDIT_UNAVAILABLE" && e.status === 503);
  assert.equal(failing.store.usage.length, 0);
  assert.equal(failing.store.conversations.size, 0);
});
