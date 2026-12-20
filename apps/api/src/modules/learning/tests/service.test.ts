import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  addPublishedQuiz,
  admin,
  guardian,
  learner,
  learner2,
  makePublishedCourse,
  makeService,
  outsider,
  outsiderTeacher,
  rejectsWith,
  teacher,
  teacher2,
} from "./helpers.ts";

describe("courses: creation, gates, visibility", () => {
  test("learner cannot create a course; teacher can", async () => {
    const svc = makeService();
    await rejectsWith(
      svc.createCourse(learner, { slug: "some-course", titleBn: "ক", titleEn: "C" }),
      "FORBIDDEN",
    );
    const course = await svc.createCourse(teacher, { slug: "some-course", titleBn: "কোর্স", titleEn: "Course" });
    assert.equal(course.status, "draft");
    assert.equal(course.priceMinor, 0);
    assert.equal(course.versionNo, 1);
  });

  test("reserved and duplicate slugs are rejected; float money is rejected", async () => {
    const svc = makeService();
    await rejectsWith(svc.createCourse(teacher, { slug: "admin", titleBn: "ক", titleEn: "C" }), "VALIDATION");
    await svc.createCourse(teacher, { slug: "real-course", titleBn: "ক", titleEn: "C" });
    await rejectsWith(svc.createCourse(teacher, { slug: "real-course", titleBn: "ক", titleEn: "C" }), "CONFLICT");
    await rejectsWith(
      svc.createCourse(teacher, { slug: "paid-course", titleBn: "ক", titleEn: "C", priceMinor: 10.5 }),
      "VALIDATION",
    );
  });

  test("draft cannot jump straight to published, and publish needs a lesson", async () => {
    const svc = makeService();
    const course = await svc.createCourse(teacher, { slug: "empty-course", titleBn: "ক", titleEn: "C" });
    await rejectsWith(svc.transitionCourse(teacher, course.id, "published"), "INVALID_TRANSITION");
    await svc.transitionCourse(teacher, course.id, "in_review");
    await rejectsWith(svc.transitionCourse(teacher, course.id, "published"), "VALIDATION");
  });

  test("unpublished course is invisible to learners and other teachers", async () => {
    const svc = makeService();
    const course = await svc.createCourse(teacher, { slug: "secret-course", titleBn: "ক", titleEn: "C" });
    await rejectsWith(svc.getCourse(learner, course.id), "NOT_FOUND");
    await rejectsWith(svc.getCourse(teacher2, course.id), "NOT_FOUND");
    assert.equal((await svc.getCourse(admin, course.id)).id, course.id);
    const listed = await svc.listCourses(learner, {});
    assert.equal(listed.total, 0);
  });

  test("another tenant cannot see or touch the course at all", async () => {
    const svc = makeService();
    const { course } = await makePublishedCourse(svc);
    await rejectsWith(svc.getCourse(outsider, course.id), "NOT_FOUND");
    await rejectsWith(svc.enroll(outsider, course.id), "NOT_FOUND");
    await rejectsWith(svc.updateCourse(outsiderTeacher, course.id, { expectedVersionNo: 3, titleEn: "Hacked" }), "NOT_FOUND");
    assert.equal((await svc.listCourses(outsider, {})).total, 0);
  });

  test("only the owner teacher (or admin) can edit; stale version conflicts", async () => {
    const svc = makeService();
    const { course } = await makePublishedCourse(svc);
    await rejectsWith(
      svc.updateCourse(teacher2, course.id, { expectedVersionNo: course.versionNo, titleEn: "Nope" }),
      "FORBIDDEN",
    );
    const updated = await svc.updateCourse(teacher, course.id, {
      expectedVersionNo: course.versionNo,
      titleEn: "English Speaking Basics v2",
    });
    assert.equal(updated.versionNo, course.versionNo + 1);
    await rejectsWith(
      svc.updateCourse(teacher, course.id, { expectedVersionNo: course.versionNo, titleEn: "Stale write" }),
      "CONFLICT",
    );
  });

  test("catalog search + pagination are bounded and stable", async () => {
    const svc = makeService();
    await makePublishedCourse(svc);
    await makePublishedCourse(svc, { slug: "math-basics", titleEn: "Math Basics", titleBn: "গণিত" });
    const page = await svc.listCourses(learner, { q: "math", limit: 1, offset: 0 });
    assert.equal(page.total, 1);
    assert.equal(page.items[0].slug, "math-basics");
    await rejectsWith(svc.listCourses(learner, { limit: 500 }), "VALIDATION");
  });
});

describe("lessons and access", () => {
  test("locked lesson content is stripped for non-enrolled learners", async () => {
    const svc = makeService();
    const { course } = await makePublishedCourse(svc);
    const lessons = await svc.listLessons(learner, course.id);
    assert.equal(lessons[0].locked, false); // free preview
    assert.equal(lessons[0].contentRef, "file-1");
    assert.equal(lessons[1].locked, true);
    assert.equal(lessons[1].contentRef, null);
    await svc.enroll(learner, course.id);
    const after = await svc.listLessons(learner, course.id);
    assert.equal(after[1].locked, false);
    assert.equal(after[1].contentRef, "file-2");
  });

  test("duplicate lesson slug/position conflict", async () => {
    const svc = makeService();
    const { course } = await makePublishedCourse(svc);
    await rejectsWith(
      svc.addLesson(teacher, course.id, { slug: "lesson-1", titleBn: "ক", titleEn: "C" }),
      "CONFLICT",
    );
    await rejectsWith(
      svc.addLesson(teacher, course.id, { slug: "lesson-x", titleBn: "ক", titleEn: "C", position: 1 }),
      "CONFLICT",
    );
  });
});

describe("enrollment, progress, streaks", () => {
  test("sequential gate, idempotent completion, XP and streak", async () => {
    const svc = makeService();
    const { course, lessons } = await makePublishedCourse(svc);
    const enrollment = await svc.enroll(learner, course.id, { idempotencyKey: "enroll-key-0001" });
    const replay = await svc.enroll(learner, course.id, { idempotencyKey: "enroll-key-0001" });
    assert.equal(replay.id, enrollment.id);
    await rejectsWith(
      svc.completeLesson(learner, enrollment.id, lessons[1].id, { activityDate: "2026-12-18" }),
      "PREREQUISITE_NOT_MET",
    );
    let progress = await svc.completeLesson(learner, enrollment.id, lessons[0].id, { activityDate: "2026-12-18" });
    assert.equal(progress.percent, 50);
    assert.equal(progress.xp, 10);
    assert.equal(progress.streakDays, 1);
    progress = await svc.completeLesson(learner, enrollment.id, lessons[0].id, { activityDate: "2026-12-19" });
    assert.equal(progress.xp, 10, "re-completing must not farm XP");
    progress = await svc.completeLesson(learner, enrollment.id, lessons[1].id, { activityDate: "2026-12-19" });
    assert.equal(progress.percent, 100);
    assert.equal(progress.streakDays, 2);
    assert.equal(progress.status, "completed"); // no quiz on this course
  });

  test("idempotency key reuse with a different request conflicts", async () => {
    const svc = makeService();
    const a = await makePublishedCourse(svc);
    const b = await makePublishedCourse(svc, { slug: "second-course" });
    await svc.enroll(learner, a.course.id, { idempotencyKey: "shared-key-123" });
    await rejectsWith(svc.enroll(learner, b.course.id, { idempotencyKey: "shared-key-123" }), "CONFLICT");
  });

  test("priced course needs a verified entitlement — never fake-paid", async () => {
    const denied = makeService();
    const { course } = await makePublishedCourse(denied, { priceMinor: 50000, currency: "BDT" });
    await rejectsWith(denied.enroll(learner, course.id), "PAYMENT_REQUIRED");

    const granted = makeService({
      entitlements: { hasAccess: async (_t, learnerId) => learnerId === learner.accountId },
    });
    const paid = await makePublishedCourse(granted, { priceMinor: 50000, currency: "BDT" });
    const enrollment = await granted.enroll(learner, paid.course.id);
    assert.equal(enrollment.status, "active");
    await rejectsWith(granted.enroll(learner2, paid.course.id), "PAYMENT_REQUIRED");
  });

  test("prerequisite course must be completed first", async () => {
    const svc = makeService();
    const base = await makePublishedCourse(svc);
    const advanced = await makePublishedCourse(svc, {
      slug: "advanced-course",
      prerequisiteCourseIds: [base.course.id],
    });
    await rejectsWith(svc.enroll(learner, advanced.course.id), "PREREQUISITE_NOT_MET");
    const enrollment = await svc.enroll(learner, base.course.id);
    for (const lesson of base.lessons) {
      await svc.completeLesson(learner, enrollment.id, lesson.id, { activityDate: "2026-12-20" });
    }
    assert.equal((await svc.enroll(learner, advanced.course.id)).status, "active");
  });

  test("drop then re-enroll reactivates the same record with progress kept", async () => {
    const svc = makeService();
    const { course, lessons } = await makePublishedCourse(svc);
    const enrollment = await svc.enroll(learner, course.id);
    await svc.completeLesson(learner, enrollment.id, lessons[0].id, { activityDate: "2026-12-20" });
    await svc.dropEnrollment(learner, enrollment.id);
    await rejectsWith(
      svc.completeLesson(learner, enrollment.id, lessons[1].id, { activityDate: "2026-12-20" }),
      "INVALID_TRANSITION",
    );
    const again = await svc.enroll(learner, course.id);
    assert.equal(again.id, enrollment.id);
    assert.equal(again.status, "active");
    assert.deepEqual(again.completedLessonIds, [lessons[0].id]);
  });

  test("another learner cannot read or write someone else's progress", async () => {
    const svc = makeService();
    const { course, lessons } = await makePublishedCourse(svc);
    const enrollment = await svc.enroll(learner, course.id);
    await rejectsWith(svc.getProgress(learner2, enrollment.id), "NOT_FOUND");
    await rejectsWith(
      svc.completeLesson(learner2, enrollment.id, lessons[0].id, { activityDate: "2026-12-20" }),
      "NOT_FOUND",
    );
  });

  test("future activity dates are rejected", async () => {
    const svc = makeService();
    const { course, lessons } = await makePublishedCourse(svc);
    const enrollment = await svc.enroll(learner, course.id);
    await rejectsWith(
      svc.completeLesson(learner, enrollment.id, lessons[0].id, { activityDate: "2027-01-01" }),
      "VALIDATION",
    );
  });
});

describe("quizzes", () => {
  test("answers are stripped before an attempt; source is mandatory", async () => {
    const svc = makeService();
    const { course } = await makePublishedCourse(svc);
    const quiz = await addPublishedQuiz(svc, course.id);
    const pub = await svc.getQuiz(learner, quiz.id);
    assert.equal("correctIndex" in pub.questions[0], false);
    assert.equal("explanationEn" in pub.questions[0], false);
    await rejectsWith(
      svc.createQuiz(teacher, course.id, {
        titleBn: "ক",
        titleEn: "Q",
        questions: [{
          promptBn: "ক", promptEn: "Q", options: ["a", "b"], correctIndex: 0,
          explanationBn: "ক", explanationEn: "E", source: "",
        }],
      }),
      "VALIDATION",
    );
  });

  test("scoring, pass gate for completion, attempt limit, XP once", async () => {
    const svc = makeService();
    const { course, lessons } = await makePublishedCourse(svc);
    const quiz = await addPublishedQuiz(svc, course.id, 2);
    const enrollment = await svc.enroll(learner, course.id);
    for (const lesson of lessons) {
      await svc.completeLesson(learner, enrollment.id, lesson.id, { activityDate: "2026-12-20" });
    }
    let progress = await svc.getProgress(learner, enrollment.id);
    assert.equal(progress.percent, 100);
    assert.equal(progress.status, "active", "lessons done but quiz not passed yet");

    const fail = await svc.submitAttempt(learner, quiz.id, { answers: [0, 1] });
    assert.equal(fail.attempt.scorePercent, 0);
    assert.equal(fail.attempt.passed, false);
    assert.equal(fail.explanations[0].correctIndex, 1);

    const pass = await svc.submitAttempt(learner, quiz.id, { answers: [1, 0] });
    assert.equal(pass.attempt.scorePercent, 100);
    assert.equal(pass.progress.status, "completed");
    assert.equal(pass.progress.xp, 20 + 50);

    await rejectsWith(svc.submitAttempt(learner, quiz.id, { answers: [1, 0] }), "ATTEMPT_LIMIT");
  });

  test("non-enrolled learner cannot attempt; wrong answer count is invalid", async () => {
    const svc = makeService();
    const { course } = await makePublishedCourse(svc);
    const quiz = await addPublishedQuiz(svc, course.id);
    await rejectsWith(svc.submitAttempt(learner, quiz.id, { answers: [1, 0] }), "FORBIDDEN");
    await svc.enroll(learner, course.id);
    await rejectsWith(svc.submitAttempt(learner, quiz.id, { answers: [1] }), "VALIDATION");
    await rejectsWith(svc.submitAttempt(learner, quiz.id, { answers: [1, 9] }), "VALIDATION");
  });
});

describe("certificates", () => {
  async function completedEnrollment(svc: ReturnType<typeof makeService>) {
    const { course, lessons } = await makePublishedCourse(svc);
    const enrollment = await svc.enroll(learner, course.id);
    for (const lesson of lessons) {
      await svc.completeLesson(learner, enrollment.id, lesson.id, { activityDate: "2026-12-20" });
    }
    return { course, enrollment };
  }

  test("no certificate before real completion; issue + verify + revoke", async () => {
    const svc = makeService();
    const { course, lessons } = await makePublishedCourse(svc);
    const enrollment = await svc.enroll(learner, course.id);
    await rejectsWith(svc.issueCertificate(learner, enrollment.id), "PREREQUISITE_NOT_MET");
    for (const lesson of lessons) {
      await svc.completeLesson(learner, enrollment.id, lesson.id, { activityDate: "2026-12-20" });
    }
    const issued = await svc.issueCertificate(learner, enrollment.id, { idempotencyKey: "cert-key-00001" });
    assert.equal(issued.alreadyIssued, false);
    assert.ok(issued.verifyCode);
    const replay = await svc.issueCertificate(learner, enrollment.id, { idempotencyKey: "cert-key-00001" });
    assert.equal(replay.certificate.serial, issued.certificate.serial);
    const second = await svc.issueCertificate(learner, enrollment.id);
    assert.equal(second.alreadyIssued, true);
    assert.equal(second.verifyCode, null);

    const ok = await svc.verifyCertificate(issued.certificate.serial, issued.verifyCode!);
    assert.equal(ok.valid, true);
    assert.equal(ok.learnerId, learner.accountId);
    const wrong = await svc.verifyCertificate(issued.certificate.serial, "deadbeef");
    assert.equal(wrong.valid, false);
    const unknown = await svc.verifyCertificate("CERT-XXXXXX", issued.verifyCode!);
    assert.deepEqual(unknown, wrong, "unknown serial and wrong code must look identical");

    await rejectsWith(svc.revokeCertificate(learner, issued.certificate.id, "fraud"), "FORBIDDEN");
    await svc.revokeCertificate(admin, issued.certificate.id, "issued in error");
    const after = await svc.verifyCertificate(issued.certificate.serial, issued.verifyCode!);
    assert.equal(after.valid, false);
    assert.equal(after.status, "revoked");
  });

  test("guardian cannot enroll or issue certificates", async () => {
    const svc = makeService();
    const { enrollment } = await completedEnrollment(svc);
    await rejectsWith(svc.issueCertificate(guardian, enrollment.id), "FORBIDDEN");
  });
});

describe("paths, reviews, leaderboard, SRS", () => {
  test("path publish gate and per-learner progress", async () => {
    const svc = makeService();
    const a = await makePublishedCourse(svc);
    const draft = await svc.createCourse(teacher, { slug: "draft-course", titleBn: "ক", titleEn: "D" });
    const path = await svc.createPath(teacher, {
      slug: "starter-path", titleBn: "পথ", titleEn: "Path", courseIds: [a.course.id, draft.id],
    });
    await rejectsWith(svc.transitionPath(teacher, path.id, "published"), "VALIDATION");
    const path2 = await svc.createPath(teacher, {
      slug: "ready-path", titleBn: "পথ", titleEn: "Path", courseIds: [a.course.id],
    });
    await svc.transitionPath(teacher, path2.id, "published");
    const enrollment = await svc.enroll(learner, a.course.id);
    await svc.completeLesson(learner, enrollment.id, a.lessons[0].id, { activityDate: "2026-12-20" });
    const progress = await svc.pathProgress(learner, path2.id);
    assert.equal(progress.percent, 50);
    assert.equal(progress.courses[0].status, "active");
  });

  test("reviews require real participation; one per learner; average is honest", async () => {
    const svc = makeService();
    const { course, lessons } = await makePublishedCourse(svc);
    await rejectsWith(svc.reviewCourse(learner, course.id, { rating: 5, body: "great" }), "FORBIDDEN");
    const enrollment = await svc.enroll(learner, course.id);
    await svc.completeLesson(learner, enrollment.id, lessons[0].id, { activityDate: "2026-12-20" });
    await svc.reviewCourse(learner, course.id, { rating: 4, body: "ভালো" });
    await svc.reviewCourse(learner, course.id, { rating: 5, body: "খুব ভালো" });
    const list = await svc.listReviews(learner2, course.id, {});
    assert.equal(list.ratingCount, 1);
    assert.equal(list.averageRating, 5);
    await rejectsWith(svc.reviewCourse(learner, course.id, { rating: 6 }), "VALIDATION");
  });

  test("leaderboard ranks with ties and hides non-enrolled viewers", async () => {
    const svc = makeService();
    const { course, lessons } = await makePublishedCourse(svc);
    await rejectsWith(svc.leaderboard(learner, course.id), "FORBIDDEN");
    const e1 = await svc.enroll(learner, course.id);
    const e2 = await svc.enroll(learner2, course.id);
    await svc.completeLesson(learner, e1.id, lessons[0].id, { activityDate: "2026-12-20" });
    await svc.completeLesson(learner2, e2.id, lessons[0].id, { activityDate: "2026-12-20" });
    const board = await svc.leaderboard(learner, course.id);
    assert.equal(board.totalLearners, 2);
    assert.equal(board.top[0].rank, 1);
    assert.equal(board.top[1].rank, 1, "equal XP shares the rank");
    assert.equal(board.myRank?.learnerId, learner.accountId);
  });

  test("SRS cards: due list, grading reschedules, other learner's card is invisible", async () => {
    const svc = makeService();
    const card = await svc.createSrsCard(learner, { front: "apple", back: "আপেল", today: "2026-12-20" });
    assert.equal((await svc.dueSrsCards(learner, { today: "2026-12-20" })).total, 1);
    const graded = await svc.gradeSrsCard(learner, card.id, { grade: 5, today: "2026-12-20" });
    assert.equal(graded.dueDate, "2026-12-21");
    assert.equal((await svc.dueSrsCards(learner, { today: "2026-12-20" })).total, 0);
    await rejectsWith(svc.gradeSrsCard(learner2, card.id, { grade: 5, today: "2026-12-21" }), "NOT_FOUND");
  });
});

describe("module behaviour", () => {
  test("kill-switch disables everything except health", async () => {
    const svc = makeService({ enabled: false });
    assert.deepEqual(svc.health(), { module: "learning", enabled: false });
    await rejectsWith(svc.listCourses(learner, {}), "MODULE_DISABLED");
  });

  test("every write appends an audit event; drain clears the queue", async () => {
    const svc = makeService();
    const { course } = await makePublishedCourse(svc);
    await svc.enroll(learner, course.id);
    const events = svc.drainEvents();
    const actions = events.map((e) => e.action);
    assert.ok(actions.includes("course.created"));
    assert.ok(actions.includes("course.published"));
    assert.ok(actions.includes("enrollment.created"));
    assert.equal(events[0].seq, 1);
    assert.equal(svc.drainEvents().length, 0);
  });

  test("stored state cannot be mutated through returned objects", async () => {
    const svc = makeService();
    const { course } = await makePublishedCourse(svc);
    const fetched = await svc.getCourse(learner, course.id);
    fetched.titleEn = "MUTATED";
    fetched.status = "archived";
    const again = await svc.getCourse(learner, course.id);
    assert.equal(again.titleEn, "English Speaking Basics");
    assert.equal(again.status, "published");
  });
});
