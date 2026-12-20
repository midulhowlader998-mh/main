/**
 * Learning module public surface. Other modules import from here only;
 * reaching into service/repository internals across module boundaries is
 * forbidden by the dependency rules in docs/architecture/02-modules.md.
 */

export { LearningError, type LearningErrorCode } from "./errors.ts";
export {
  LEARNING_PERMISSIONS,
  LearningService,
  XP_PER_LESSON,
  XP_PER_QUIZ_PASS,
  type LessonView,
  type ProgressView,
} from "./service.ts";
export {
  createLearningDispatcher,
  LEARNING_ROUTES,
  type LearningRequest,
  type LearningResponse,
} from "./routes.ts";
export {
  createInMemoryRepository,
  type LearningRepository,
} from "./repository.ts";
export {
  createPostgresLearningStore,
  PostgresLearningStore,
  type PostgresDbPort,
} from "./postgres-store.ts";
export { gradeSrsCard, nextStreak, rankLearners, SRS_INITIAL, type SrsState } from "./srs.ts";
export {
  CERTIFICATE_TRANSITIONS,
  COURSE_TRANSITIONS,
  ENROLLMENT_TRANSITIONS,
  PATH_TRANSITIONS,
  QUIZ_TRANSITIONS,
} from "./state-machines.ts";
export { RESERVED_SLUGS } from "./validation.ts";
export type {
  Actor,
  Certificate,
  Course,
  CourseLevel,
  CourseReview,
  CourseStatus,
  Enrollment,
  EnrollmentStatus,
  EntitlementPort,
  LearningEvent,
  LearningOptions,
  LearningPath,
  Lesson,
  LessonKind,
  Page,
  PublicQuiz,
  Quiz,
  QuizAttempt,
  QuizQuestion,
  Role,
  SrsCard,
} from "./types.ts";
