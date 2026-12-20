/**
 * Repository layer.
 *
 * `LearningRepository` is the seam the parent app will back with PostgreSQL
 * (tables prefixed `learning_`, tenant_id + RLS on every table). The
 * in-memory implementation below is real, working storage for tests and
 * local development — it is NOT durable and must not be the production store;
 * README.md says so plainly.
 *
 * Invariants enforced here, below the service:
 * - every read is tenant-scoped; another tenant's row reads as absent;
 * - callers receive deep copies, so stored state cannot be mutated by
 *   reference from outside;
 * - optimistic concurrency: a write with a stale versionNo is a conflict.
 */

import { LearningError } from "./errors.ts";
import type {
  Certificate,
  Course,
  CourseReview,
  Enrollment,
  LearningEvent,
  LearningPath,
  Lesson,
  Quiz,
  QuizAttempt,
  SrsCard,
} from "./types.ts";

export interface IdempotencyRecord {
  fingerprint: string;
  resultJson: string;
}

export interface LearningRepository {
  courses: Map<string, Course>;
  lessons: Map<string, Lesson>;
  enrollments: Map<string, Enrollment>;
  quizzes: Map<string, Quiz>;
  attempts: Map<string, QuizAttempt>;
  certificates: Map<string, Certificate>;
  paths: Map<string, LearningPath>;
  reviews: Map<string, CourseReview>;
  srsCards: Map<string, SrsCard>;
  idempotency: Map<string, IdempotencyRecord>;
  events: LearningEvent[];
  nextEventSeq: number;
}

export function createInMemoryRepository(): LearningRepository {
  return {
    courses: new Map(),
    lessons: new Map(),
    enrollments: new Map(),
    quizzes: new Map(),
    attempts: new Map(),
    certificates: new Map(),
    paths: new Map(),
    reviews: new Map(),
    srsCards: new Map(),
    idempotency: new Map(),
    events: [],
    nextEventSeq: 1,
  };
}

export function clone<T>(value: T): T {
  return structuredClone(value);
}

/** Tenant-scoped get: returns a copy, or null if absent OR another tenant's. */
export function getTenant<T extends { tenantId: string }>(
  table: Map<string, T>,
  tenantId: string,
  id: string,
): T | null {
  const row = table.get(id);
  if (!row || row.tenantId !== tenantId) return null;
  return clone(row);
}

export function listTenant<T extends { tenantId: string }>(
  table: Map<string, T>,
  tenantId: string,
  filter?: (row: T) => boolean,
): T[] {
  const out: T[] = [];
  for (const row of table.values()) {
    if (row.tenantId !== tenantId) continue;
    if (filter && !filter(row)) continue;
    out.push(clone(row));
  }
  return out;
}

/**
 * Persist a mutated copy. `expectedVersionNo` is the version the caller read;
 * if storage has moved on, this throws CONFLICT instead of silently
 * overwriting someone else's edit. On success versionNo increments by 1.
 */
export function saveVersioned<T extends { id: string; tenantId: string; versionNo: number; updatedAt: string }>(
  table: Map<string, T>,
  row: T,
  expectedVersionNo: number,
  nowIso: string,
): T {
  const stored = table.get(row.id);
  if (!stored || stored.tenantId !== row.tenantId) {
    throw new LearningError("NOT_FOUND", "Record not found.");
  }
  if (stored.versionNo !== expectedVersionNo) {
    throw new LearningError(
      "CONFLICT",
      `Record changed since it was read (expected version ${expectedVersionNo}, found ${stored.versionNo}). Re-read and retry.`,
      "versionNo",
    );
  }
  const next = clone(row);
  next.versionNo = expectedVersionNo + 1;
  next.updatedAt = nowIso;
  table.set(row.id, next);
  return clone(next);
}

export function insert<T extends { id: string }>(table: Map<string, T>, row: T): T {
  if (table.has(row.id)) throw new LearningError("CONFLICT", "A record with this id already exists.");
  table.set(row.id, clone(row));
  return clone(row);
}
