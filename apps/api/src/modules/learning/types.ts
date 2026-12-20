/**
 * Learning module — domain types.
 *
 * Conventions from docs/architecture + developer-docs volume 02:
 * - every row: id, tenantId, status, versionNo (optimistic concurrency),
 *   createdAt/updatedAt, createdBy; soft-delete via status, never hard delete.
 * - money is an integer in the smallest unit (priceMinor); no floats.
 * - titles exist in Bangla and English.
 * - table names in the future PostgreSQL schema are prefixed `learning_`.
 */

export type Role = "learner" | "teacher" | "institution_admin" | "ops" | "guardian";

export interface Actor {
  accountId: string;
  tenantId: string;
  roles: Role[];
}

export type CourseStatus = "draft" | "in_review" | "published" | "archived";
export type LessonKind = "video" | "text" | "audio" | "exercise" | "live_recording";
export type CourseLevel = "beginner" | "intermediate" | "advanced" | "all";
export type EnrollmentStatus = "active" | "completed" | "dropped";
export type CertificateStatus = "issued" | "revoked";

export interface BaseEntity {
  id: string;
  tenantId: string;
  versionNo: number;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
}

export interface Course extends BaseEntity {
  status: CourseStatus;
  slug: string;
  titleBn: string;
  titleEn: string;
  descriptionBn: string;
  descriptionEn: string;
  level: CourseLevel;
  /** Integer smallest currency unit (e.g. poisha/cents). 0 = free. */
  priceMinor: number;
  currency: string;
  sequential: boolean;
  /** Percent (0–100) a quiz must reach for the course to count as passed. */
  passPercent: number;
  prerequisiteCourseIds: string[];
  ownerId: string;
}

export interface Lesson extends BaseEntity {
  status: "active" | "archived";
  courseId: string;
  slug: string;
  titleBn: string;
  titleEn: string;
  kind: LessonKind;
  position: number;
  durationSec: number;
  freePreview: boolean;
  /** Reference into the files module; learning never stores file bytes. */
  contentRef: string | null;
}

export interface Enrollment extends BaseEntity {
  status: EnrollmentStatus;
  courseId: string;
  learnerId: string;
  completedLessonIds: string[];
  xp: number;
  streakDays: number;
  /** Learner-local calendar date, YYYY-MM-DD, supplied by the client. */
  lastActivityDate: string | null;
  bestQuizPercent: number | null;
  quizPassed: boolean;
  completedAt: string | null;
}

export interface QuizQuestion {
  id: string;
  promptBn: string;
  promptEn: string;
  options: string[];
  correctIndex: number;
  explanationBn: string;
  explanationEn: string;
  /** Provenance is mandatory: answers are never invented or un-sourced. */
  source: string;
}

export interface Quiz extends BaseEntity {
  status: "draft" | "published" | "archived";
  courseId: string;
  titleBn: string;
  titleEn: string;
  passPercent: number;
  maxAttempts: number;
  questions: QuizQuestion[];
}

/** Quiz shape safe to send to a learner before an attempt: no answers. */
export interface PublicQuiz extends Omit<Quiz, "questions"> {
  questions: Array<Omit<QuizQuestion, "correctIndex" | "explanationBn" | "explanationEn">>;
}

export interface QuizAttempt extends BaseEntity {
  status: "scored";
  quizId: string;
  courseId: string;
  enrollmentId: string;
  learnerId: string;
  answers: number[];
  correctCount: number;
  scorePercent: number;
  passed: boolean;
}

export interface Certificate extends BaseEntity {
  status: CertificateStatus;
  enrollmentId: string;
  courseId: string;
  learnerId: string;
  serial: string;
  /** SHA-256 hex of the verification code; the code itself is never stored. */
  verifyCodeHash: string;
  issuedAt: string;
  revokedAt: string | null;
  revokeReason: string | null;
}

export interface LearningPath extends BaseEntity {
  status: "draft" | "published" | "archived";
  slug: string;
  titleBn: string;
  titleEn: string;
  /** Ordered course ids; order is the recommended sequence. */
  courseIds: string[];
}

export interface CourseReview extends BaseEntity {
  status: "visible" | "hidden";
  courseId: string;
  learnerId: string;
  rating: number; // 1–5 integer
  body: string;
}

/** Spaced-repetition card (language/vocab drills), SM-2 scheduling fields. */
export interface SrsCard extends BaseEntity {
  status: "active" | "archived";
  learnerId: string;
  front: string;
  back: string;
  repetitions: number;
  easeFactor: number;
  intervalDays: number;
  dueDate: string; // YYYY-MM-DD
}

/** Append-only audit/outbox event. Drain it into the audit module. */
export interface LearningEvent {
  seq: number;
  tenantId: string;
  actorId: string;
  action: string;
  entity: string;
  entityId: string;
  summary: string;
  at: string;
}

export interface Page<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

/**
 * Payment seam. The learning module never marks anything paid by itself:
 * a priced course can only be entered when the billing/payments side
 * confirms an entitlement through this interface.
 */
export interface EntitlementPort {
  hasAccess(tenantId: string, learnerId: string, courseId: string): Promise<boolean> | boolean;
}

export interface LearningOptions {
  /** Kill-switch (module rule: every module can be switched off alone). */
  enabled?: boolean;
  entitlements?: EntitlementPort;
  now?: () => Date;
  idGen?: () => string;
}
