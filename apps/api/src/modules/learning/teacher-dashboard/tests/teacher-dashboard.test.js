// Steps 341-344: main flow, screen/API agreement, edge states.
import test from "node:test";
import assert from "node:assert/strict";
import { TeacherDashboardService } from "../service.js";
import { createTeacherDashboardRoutes } from "../routes.js";

const teacher = { tenantId: "t1", userId: "teacher-1", role: "teacher" };

function fixture(over = {}) {
  const ports = {
    assignments: { listForTeacher: async () => [
      { classId: "c1", subjectId: "math", classTitleBn: "ষষ্ঠ শ্রেণি",
        classTitleEn: "Class Six", subjectTitleBn: "গণিত",
        subjectTitleEn: "Math" },
      { classId: "c1", subjectId: "sci", classTitleBn: "ষষ্ঠ শ্রেণি",
        classTitleEn: "Class Six", subjectTitleBn: "বিজ্ঞান",
        subjectTitleEn: "Science" },
      { classId: "c2", subjectId: "math", classTitleBn: "সপ্তম শ্রেণি",
        classTitleEn: "Class Seven", subjectTitleBn: "গণিত",
        subjectTitleEn: "Math" },
      { classId: "c9", subjectId: "math", status: "inactive" },
    ] },
    roster: { countForClass: async (_t, c) =>
      ({ learnerCount: c === "c1" ? 30 : 25 }) },
    marking: { listPending: async () => [
      { id: "sub-1", classId: "c1", subjectId: "math", kind: "homework",
        learnerId: "learner-secret", learnerName: "গোপন নাম" },
      { id: "sub-2", classId: "c1", subjectId: "math", kind: "quiz" },
      { id: "sub-3", classId: "c2", subjectId: "math", kind: "exam" },
      { id: "sub-4", classId: "other-class", kind: "exam" },
    ] },
    weakTopics: { listForClass: async () => [
      { topicId: "frac", titleBn: "ভগ্নাংশ", titleEn: "Fractions",
        affectedLearners: 12, mistakeCount: 40 },
      { topicId: "tiny", titleBn: "ছোট দল", titleEn: "Tiny",
        affectedLearners: 3, mistakeCount: 9 },
    ] },
    results: { summaryForClass: async () =>
      ({ assessedLearners: 28, averagePercent: 71.25 }) },
    upcoming: { listForTeacher: async () => [
      { id: "up-1", classId: "c1", kind: "exam",
        titleBn: "অধ্যায় পরীক্ষা", titleEn: "Chapter test" },
      { id: "up-2", classId: "other-class", kind: "exam",
        titleBn: "অন্যের", titleEn: "Not mine" },
    ] },
    ...over,
  };
  return new TeacherDashboardService(ports);
}

test("dashboard counts come from port rows; cards link to real lists", async () => {
  const v = await fixture().getDashboard(teacher);
  assert.equal(v.cards.classCount, 2);          // c1, c2 (inactive out)
  assert.equal(v.cards.assignmentCount, 3);
  assert.equal(v.cards.learnerTotal, 55);       // c1 counted once, not per subject
  assert.equal(v.cards.pendingCount, 3);        // other-class row filtered
  assert.equal(v.cards.pendingHref, "/api/dashboard/teacher/pending");
  assert.equal(v.classes[0].href, "/api/dashboard/teacher/classes/c1");
  assert.equal(v.classes[0].pendingCount, 2);
  assert.equal(v.upcoming.total, 1);
  assert.equal(v.empty, false);
  assert.ok(!JSON.stringify(v).includes("learner-secret"));
  assert.ok(!JSON.stringify(v).includes("গোপন নাম"));
});

test("class detail: weak topics and average with suppression applied", async () => {
  const v = await fixture().getClass(teacher, "c1");
  assert.equal(v.learnerCount, 30);
  assert.equal(v.pending.total, 2);
  assert.deepEqual(v.weakTopics.topics.map((t) => t.topicId), ["frac"]);
  assert.equal(v.weakTopics.suppressedAny, true);
  assert.equal(v.average.status, "ok");
  assert.equal(v.average.averagePercent, 71.3);
});

test("pending list total matches dashboard card; class filter works", async () => {
  const s = fixture();
  const all = await s.getPending(teacher);
  assert.equal(all.total, 3);
  const c1 = await s.getPending(teacher, { classId: "c1" });
  assert.equal(c1.total, 2);
  assert.deepEqual(c1.items.map((i) => i.id), ["sub-1", "sub-2"]);
});

test("teacher with no classes: honest empty, zeros from real rows", async () => {
  const s = fixture({
    assignments: { listForTeacher: async () => [] },
    marking: { listPending: async () => [] },
    upcoming: { listForTeacher: async () => [] },
  });
  const v = await s.getDashboard(teacher);
  assert.equal(v.empty, true);
  assert.equal(v.cards.classCount, 0);
  assert.equal(v.cards.learnerTotal, 0);
  assert.equal(v.cards.pendingCount, 0);
  const handle = createTeacherDashboardRoutes(s);
  const r = await handle({ method: "GET", path: "/api/dashboard/teacher",
    actor: teacher, query: { format: "screen" } });
  assert.match(r.body.html, /কোনো শ্রেণির দায়িত্ব দেওয়া হয়নি/);
});

test("all marking done: pending empty is honest, screen says so", async () => {
  const s = fixture({ marking: { listPending: async () => [] } });
  const v = await s.getPending(teacher);
  assert.equal(v.total, 0);
  assert.equal(v.empty, true);
  const handle = createTeacherDashboardRoutes(s);
  const r = await handle({ method: "GET",
    path: "/api/dashboard/teacher/pending", actor: teacher,
    query: { format: "screen", locale: "en" } });
  assert.match(r.body.html, /All marking is done/);
});

test("partial load failure: failed sections blocked, rest real", async () => {
  const s = fixture({
    marking: { listPending: async () => { throw new Error("down"); } },
    roster: { countForClass: async (_t, c) => {
      if (c === "c2") throw new Error("down");
      return { learnerCount: 30 };
    } },
    upcoming: null,
  });
  const v = await s.getDashboard(teacher);
  assert.equal(v.cards.classCount, 2);
  assert.equal(v.cards.pendingCount, null);
  assert.equal(v.cards.pendingStatus, "blocked");
  assert.equal(v.cards.learnerTotal, null); // no partial sum as total
  assert.equal(v.upcoming.status, "blocked");
  assert.equal(v.upcoming.total, null);
  await assert.rejects(() => s.getPending(teacher),
    (e) => e.code === "MARKING_UNAVAILABLE" && e.status === 503);
});

test("unbound ports: assignments 503, sections blocked, no invented numbers", async () => {
  const bare = new TeacherDashboardService();
  await assert.rejects(() => bare.getDashboard(teacher),
    (e) => e.code === "ASSIGNMENTS_UNAVAILABLE" && e.status === 503);
  const s = fixture({ roster: null, marking: null, weakTopics: null,
    results: null, upcoming: null, widgets: null });
  const v = await s.getDashboard(teacher);
  assert.equal(v.cards.learnerTotal, null);
  assert.equal(v.cards.pendingCount, null);
  assert.equal(v.widgets.source, "default");
  const c = await s.getClass(teacher, "c1");
  assert.equal(c.weakTopics.status, "blocked");
  assert.equal(c.average.status, "blocked");
  assert.equal(c.average.averagePercent, null);
});

test("small class: average and weak topics suppressed, no number leaks", async () => {
  const s = fixture({
    roster: { countForClass: async () => ({ learnerCount: 4 }) },
  });
  const c = await s.getClass(teacher, "c1");
  assert.equal(c.weakTopics.status, "suppressed");
  assert.deepEqual(c.weakTopics.topics, []);
  assert.equal(c.average.status, "suppressed");
  assert.equal(c.average.averagePercent, null);
  assert.equal(c.average.assessedLearners, null);
  const s2 = fixture({
    results: { summaryForClass: async () =>
      ({ assessedLearners: 3, averagePercent: 90 }) },
  });
  const c2 = await s2.getClass(teacher, "c1");
  assert.equal(c2.average.status, "suppressed");
  assert.ok(!JSON.stringify(c2.average).includes("90"));
});

test("many classes: page is sliced, totals stay real", async () => {
  const many = Array.from({ length: 60 }, (_, i) => ({
    classId: `c${i}`, subjectId: "math",
    classTitleBn: "শ্রেণি", classTitleEn: "Class" }));
  const s = fixture({
    assignments: { listForTeacher: async () => many },
    roster: { countForClass: async () => ({ learnerCount: 10 }) },
    marking: { listPending: async () => [] },
    upcoming: { listForTeacher: async () => [] },
  });
  const v = await s.getDashboard(teacher, { limit: 10, offset: 55 });
  assert.equal(v.classes.length, 5);
  assert.equal(v.classesTotal, 60);
  assert.equal(v.cards.classCount, 60);
  assert.equal(v.cards.learnerTotal, 600);
  await assert.rejects(() => s.getDashboard(teacher, { limit: 101 }),
    (e) => e.code === "VALIDATION");
  await assert.rejects(() => s.getDashboard(teacher, { offset: -1 }),
    (e) => e.code === "VALIDATION");
});

test("malformed port rows are dropped with degraded flag, duplicates once", async () => {
  const s = fixture({
    assignments: { listForTeacher: async () => [
      { classId: "c1", subjectId: "math" },
      { classId: "c1", subjectId: "math" },
      { classId: "bad id!" }, null, { subjectId: "math" },
    ] },
    marking: { listPending: async () => [
      { id: "sub-1", classId: "c1", kind: "weird-kind" },
      { id: "sub-1", classId: "c1", kind: "quiz" },
    ] },
    upcoming: { listForTeacher: async () => [] },
  });
  const v = await s.getDashboard(teacher);
  assert.equal(v.degraded, true);
  assert.equal(v.cards.assignmentCount, 1);
  assert.equal(v.cards.pendingCount, 1);
  assert.equal(v.pendingPreview[0].kind, "other");
});

test("routes/screen agree in bn and en; widget order honoured", async () => {
  const s = fixture({
    widgets: { listForTeacher: async () => [
      { key: "pending_marking", position: 0, visible: true },
      { key: "classes", position: 1, visible: true },
      { key: "bogus", position: 2, visible: true },
    ] },
  });
  const handle = createTeacherDashboardRoutes(s);
  const api = await handle({ method: "GET", path: "/api/dashboard/teacher",
    actor: teacher });
  assert.equal(api.status, 200);
  assert.equal(api.body.data.widgets.source, "teacher");
  assert.equal(api.body.data.widgets.order[0].key, "pending_marking");
  const bn = await handle({ method: "GET", path: "/api/dashboard/teacher",
    actor: teacher, query: { format: "screen" } });
  assert.match(bn.body.html, /শিক্ষক ড্যাশবোর্ড/);
  assert.match(bn.body.html, /<strong>3<\/strong>/);
  const en = await handle({ method: "GET",
    path: "/api/dashboard/teacher/classes/c1", actor: teacher,
    query: { format: "screen", locale: "en" } });
  assert.match(en.body.html, /Class Six/);
  assert.match(en.body.html, /Fractions/);
  assert.ok(!en.body.html.includes("Tiny")); // suppressed topic absent
});

test("audit hook records reads; hook failure fails closed", async () => {
  const rows = [];
  const s = fixture({ auditSink: (r) => rows.push(r) });
  await s.getDashboard(teacher);
  await s.getClass(teacher, "c1");
  assert.deepEqual(rows.map((r) => r.action),
    ["teacher_dashboard.view", "teacher_dashboard.class_view"]);
  const broken = fixture({ auditSink: () => { throw new Error("down"); } });
  await assert.rejects(() => broken.getDashboard(teacher),
    (e) => e.code === "AUDIT_UNAVAILABLE" && e.status === 503);
});
