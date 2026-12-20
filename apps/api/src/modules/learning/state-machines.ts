/**
 * State machines live in exactly one place (volume-02 rule). Illegal moves
 * are rejected on the server, never merely hidden in the UI.
 */

import { LearningError } from "./errors.ts";
import type { CertificateStatus, CourseStatus, EnrollmentStatus } from "./types.ts";

export const COURSE_TRANSITIONS: Record<CourseStatus, readonly CourseStatus[]> = {
  draft: ["in_review", "archived"],
  in_review: ["published", "draft", "archived"],
  published: ["archived"],
  archived: [],
};

export const ENROLLMENT_TRANSITIONS: Record<EnrollmentStatus, readonly EnrollmentStatus[]> = {
  active: ["completed", "dropped"],
  completed: [],
  dropped: ["active"], // re-enrolling after dropping reactivates the same row
};

export const CERTIFICATE_TRANSITIONS: Record<CertificateStatus, readonly CertificateStatus[]> = {
  issued: ["revoked"],
  revoked: [],
};

export const QUIZ_TRANSITIONS: Record<"draft" | "published" | "archived", readonly ("draft" | "published" | "archived")[]> = {
  draft: ["published", "archived"],
  published: ["archived"],
  archived: [],
};

export const PATH_TRANSITIONS: Record<"draft" | "published" | "archived", readonly ("draft" | "published" | "archived")[]> = {
  draft: ["published", "archived"],
  published: ["archived"],
  archived: [],
};

export function assertTransition<S extends string>(
  machine: Record<S, readonly S[]>,
  from: S,
  to: S,
  entity: string,
): void {
  if (from === to) return; // idempotent no-op, not an error
  if (!machine[from].includes(to)) {
    throw new LearningError(
      "INVALID_TRANSITION",
      `${entity} cannot move from "${from}" to "${to}".`,
      "status",
    );
  }
}
