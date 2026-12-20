import { LearningService } from "../service.ts";
import type { Actor, Course, LearningOptions, Lesson } from "../types.ts";

export const teacher: Actor = { accountId: "teacher-1", tenantId: "tenant-a", roles: ["teacher"] };
export const teacher2: Actor = { accountId: "teacher-2", tenantId: "tenant-a", roles: ["teacher"] };
export const learner: Actor = { accountId: "learner-1", tenantId: "tenant-a", roles: ["learner"] };
export const learner2: Actor = { accountId: "learner-2", tenantId: "tenant-a", roles: ["learner"] };
export const admin: Actor = { accountId: "admin-1", tenantId: "tenant-a", roles: ["institution_admin"] };
export const guardian: Actor = { accountId: "guardian-1", tenantId: "tenant-a", roles: ["guardian"] };
export const outsider: Actor = { accountId: "learner-9", tenantId: "tenant-b", roles: ["learner"] };
export const outsiderTeacher: Actor = { accountId: "teacher-9", tenantId: "tenant-b", roles: ["teacher"] };

export function makeService(options: LearningOptions = {}): LearningService {
  let seq = 0;
  return new LearningService(undefined, {
    now: () => new Date("2026-12-20T10:00:00.000Z"),
    idGen: () => `id-${++seq}`,
    ...options,
  });
}

export async function makePublishedCourse(
  svc: LearningService,
  overrides: Record<string, unknown> = {},
  lessonCount = 2,
): Promise<{ course: Course; lessons: Lesson[] }> {
  const course = await svc.createCourse(teacher, {
    slug: "english-speaking-basics",
    titleBn: "ইংরেজি বলার ভিত্তি",
    titleEn: "English Speaking Basics",
    ...overrides,
  });
  const lessons: Lesson[] = [];
  for (let i = 1; i <= lessonCount; i += 1) {
    lessons.push(
      await svc.addLesson(teacher, course.id, {
        slug: `lesson-${i}`,
        titleBn: `পাঠ ${i}`,
        titleEn: `Lesson ${i}`,
        kind: "video",
        freePreview: i === 1,
        contentRef: `file-${i}`,
      }),
    );
  }
  await svc.transitionCourse(teacher, course.id, "in_review");
  const published = await svc.transitionCourse(teacher, course.id, "published");
  return { course: published, lessons };
}

export async function addPublishedQuiz(svc: LearningService, courseId: string, maxAttempts = 2) {
  const quiz = await svc.createQuiz(teacher, courseId, {
    titleBn: "যাচাই পরীক্ষা",
    titleEn: "Check quiz",
    passPercent: 50,
    maxAttempts,
    questions: [
      {
        promptBn: "২+২ কত?",
        promptEn: "What is 2+2?",
        options: ["3", "4", "5"],
        correctIndex: 1,
        explanationBn: "২+২=৪।",
        explanationEn: "2+2=4.",
        source: "authored by teacher-1, arithmetic basics",
      },
      {
        promptBn: "বাংলাদেশের রাজধানী কোনটি?",
        promptEn: "Capital of Bangladesh?",
        options: ["ঢাকা", "চট্টগ্রাম"],
        correctIndex: 0,
        explanationBn: "রাজধানী ঢাকা।",
        explanationEn: "The capital is Dhaka.",
        source: "authored by teacher-1, general knowledge",
      },
    ],
  });
  return svc.transitionQuiz(teacher, quiz.id, "published");
}

/** Assert a promise rejects with a LearningError carrying `code`. */
export async function rejectsWith(promise: Promise<unknown>, code: string): Promise<void> {
  const assert: typeof import("node:assert/strict") =
    (await import("node:assert/strict")).default;
  await assert.rejects(promise, (err: unknown) => {
    assert.equal((err as { code?: string }).code, code, `expected ${code}, got ${String(err)}`);
    return true;
  });
}
