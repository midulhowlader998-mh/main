/**
 * Framework-agnostic HTTP adapter for the learning module.
 *
 * The parent app owns the server, auth session and JSON parsing; it hands
 * this dispatcher an already-authenticated `actor` (from the identity
 * module) and renders `{ status, body }`. Every route declares its
 * permission here — a route without a declaration cannot be registered
 * (architecture rule) — and the service re-checks ownership/tenant anyway.
 *
 * Envelope: success `{ requestId, data }`,
 * error   `{ requestId, error: { code, messageBn, messageEn, field } }`.
 */

import { randomUUID } from "node:crypto";

import { LearningError } from "./errors.ts";
import { LEARNING_PERMISSIONS, LearningService } from "./service.ts";
import type { Actor, CourseStatus, LearningPath, Quiz } from "./types.ts";

export interface LearningRequest {
  method: string;
  /** Path only, e.g. /api/v1/learning/courses — no query string. */
  path: string;
  query?: Record<string, unknown>;
  body?: Record<string, unknown>;
  actor: Actor;
  headers?: Record<string, string | undefined>;
}

export interface LearningResponse {
  status: number;
  body: { requestId: string; data?: unknown; error?: unknown };
}

interface Route {
  method: string;
  pattern: string; // segments; ":name" captures one segment
  permission: string | null; // null = public (certificate verification only)
  status: number;
  handler: (svc: LearningService, req: LearningRequest, params: Record<string, string>) => Promise<unknown>;
}

const body = (req: LearningRequest): Record<string, unknown> => req.body ?? {};
const query = (req: LearningRequest): Record<string, unknown> => req.query ?? {};
const idem = (req: LearningRequest): string | undefined =>
  (body(req).idempotencyKey as string | undefined) ?? req.headers?.["idempotency-key"];

export const LEARNING_ROUTES: Route[] = [
  { method: "GET", pattern: "/api/v1/learning/health", permission: null, status: 200,
    handler: async (svc) => svc.health() },

  { method: "POST", pattern: "/api/v1/learning/courses", permission: "learning.course.create", status: 201,
    handler: (svc, req) => svc.createCourse(req.actor, body(req)) },
  { method: "GET", pattern: "/api/v1/learning/courses", permission: "learning.course.read", status: 200,
    handler: (svc, req) => svc.listCourses(req.actor, query(req)) },
  { method: "GET", pattern: "/api/v1/learning/courses/:id", permission: "learning.course.read", status: 200,
    handler: (svc, req, p) => svc.getCourse(req.actor, p.id) },
  { method: "PATCH", pattern: "/api/v1/learning/courses/:id", permission: "learning.course.update", status: 200,
    handler: (svc, req, p) => svc.updateCourse(req.actor, p.id, body(req)) },
  { method: "POST", pattern: "/api/v1/learning/courses/:id/transition", permission: "learning.course.transition", status: 200,
    handler: (svc, req, p) => svc.transitionCourse(req.actor, p.id, body(req).to as CourseStatus) },

  { method: "POST", pattern: "/api/v1/learning/courses/:id/lessons", permission: "learning.lesson.write", status: 201,
    handler: (svc, req, p) => svc.addLesson(req.actor, p.id, body(req)) },
  { method: "GET", pattern: "/api/v1/learning/courses/:id/lessons", permission: "learning.course.read", status: 200,
    handler: (svc, req, p) => svc.listLessons(req.actor, p.id) },
  { method: "POST", pattern: "/api/v1/learning/lessons/:id/archive", permission: "learning.lesson.write", status: 200,
    handler: (svc, req, p) => svc.archiveLesson(req.actor, p.id) },

  { method: "POST", pattern: "/api/v1/learning/courses/:id/enroll", permission: "learning.enroll", status: 201,
    handler: (svc, req, p) => svc.enroll(req.actor, p.id, { idempotencyKey: idem(req) }) },
  { method: "GET", pattern: "/api/v1/learning/my-enrollments", permission: "learning.course.read", status: 200,
    handler: (svc, req) => svc.myEnrollments(req.actor, query(req)) },
  { method: "POST", pattern: "/api/v1/learning/enrollments/:id/drop", permission: "learning.enroll", status: 200,
    handler: (svc, req, p) => svc.dropEnrollment(req.actor, p.id) },
  { method: "GET", pattern: "/api/v1/learning/enrollments/:id/progress", permission: "learning.course.read", status: 200,
    handler: (svc, req, p) => svc.getProgress(req.actor, p.id) },
  { method: "POST", pattern: "/api/v1/learning/enrollments/:id/lessons/:lessonId/complete", permission: "learning.progress.write", status: 200,
    handler: (svc, req, p) =>
      svc.completeLesson(req.actor, p.id, p.lessonId, { activityDate: body(req).activityDate as string | undefined }) },

  { method: "POST", pattern: "/api/v1/learning/courses/:id/quizzes", permission: "learning.quiz.write", status: 201,
    handler: (svc, req, p) => svc.createQuiz(req.actor, p.id, body(req)) },
  { method: "GET", pattern: "/api/v1/learning/quizzes/:id", permission: "learning.course.read", status: 200,
    handler: (svc, req, p) => svc.getQuiz(req.actor, p.id) },
  { method: "POST", pattern: "/api/v1/learning/quizzes/:id/transition", permission: "learning.quiz.write", status: 200,
    handler: (svc, req, p) => svc.transitionQuiz(req.actor, p.id, body(req).to as Quiz["status"]) },
  { method: "POST", pattern: "/api/v1/learning/quizzes/:id/attempts", permission: "learning.quiz.attempt", status: 201,
    handler: (svc, req, p) =>
      svc.submitAttempt(req.actor, p.id, { answers: body(req).answers, idempotencyKey: idem(req) }) },

  { method: "POST", pattern: "/api/v1/learning/enrollments/:id/certificate", permission: "learning.certificate.issue", status: 201,
    handler: (svc, req, p) => svc.issueCertificate(req.actor, p.id, { idempotencyKey: idem(req) }) },
  { method: "POST", pattern: "/api/v1/learning/certificates/verify", permission: null, status: 200,
    handler: (svc, req) =>
      svc.verifyCertificate(String(body(req).serial ?? ""), String(body(req).verifyCode ?? "")) },
  { method: "POST", pattern: "/api/v1/learning/certificates/:id/revoke", permission: "learning.certificate.revoke", status: 200,
    handler: (svc, req, p) => svc.revokeCertificate(req.actor, p.id, String(body(req).reason ?? "")) },

  { method: "POST", pattern: "/api/v1/learning/paths", permission: "learning.path.write", status: 201,
    handler: (svc, req) => svc.createPath(req.actor, body(req)) },
  { method: "GET", pattern: "/api/v1/learning/paths", permission: "learning.course.read", status: 200,
    handler: (svc, req) => svc.listPaths(req.actor, query(req)) },
  { method: "POST", pattern: "/api/v1/learning/paths/:id/transition", permission: "learning.path.write", status: 200,
    handler: (svc, req, p) => svc.transitionPath(req.actor, p.id, body(req).to as LearningPath["status"]) },
  { method: "GET", pattern: "/api/v1/learning/paths/:id/progress", permission: "learning.course.read", status: 200,
    handler: (svc, req, p) => svc.pathProgress(req.actor, p.id) },

  { method: "POST", pattern: "/api/v1/learning/courses/:id/reviews", permission: "learning.review.write", status: 201,
    handler: (svc, req, p) => svc.reviewCourse(req.actor, p.id, body(req)) },
  { method: "GET", pattern: "/api/v1/learning/courses/:id/reviews", permission: "learning.course.read", status: 200,
    handler: (svc, req, p) => svc.listReviews(req.actor, p.id, query(req)) },
  { method: "GET", pattern: "/api/v1/learning/courses/:id/leaderboard", permission: "learning.leaderboard.read", status: 200,
    handler: (svc, req, p) => svc.leaderboard(req.actor, p.id, query(req)) },

  { method: "POST", pattern: "/api/v1/learning/srs-cards", permission: "learning.srs.write", status: 201,
    handler: (svc, req) => svc.createSrsCard(req.actor, body(req)) },
  { method: "GET", pattern: "/api/v1/learning/srs-cards/due", permission: "learning.srs.write", status: 200,
    handler: (svc, req) => svc.dueSrsCards(req.actor, query(req)) },
  { method: "POST", pattern: "/api/v1/learning/srs-cards/:id/grade", permission: "learning.srs.write", status: 200,
    handler: (svc, req, p) =>
      svc.gradeSrsCard(req.actor, p.id, { grade: body(req).grade, today: body(req).today as string | undefined }) },
];

function match(pattern: string, path: string): Record<string, string> | null {
  const want = pattern.split("/").filter(Boolean);
  const got = path.split("/").filter(Boolean);
  if (want.length !== got.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < want.length; i += 1) {
    if (want[i].startsWith(":")) params[want[i].slice(1)] = decodeURIComponent(got[i]);
    else if (want[i] !== got[i]) return null;
  }
  return params;
}

export function createLearningDispatcher(service: LearningService) {
  return async function dispatch(req: LearningRequest): Promise<LearningResponse> {
    const requestId = req.headers?.["x-request-id"] ?? randomUUID();
    try {
      const path = req.path.length > 1 ? req.path.replace(/\/+$/, "") : req.path;
      let pathMatched = false;
      for (const route of LEARNING_ROUTES) {
        const params = match(route.pattern, path);
        if (!params) continue;
        pathMatched = true;
        if (route.method !== req.method.toUpperCase()) continue;
        if (route.permission !== null) {
          const allowed = LEARNING_PERMISSIONS[route.permission] ?? [];
          if (!req.actor || !Array.isArray(req.actor.roles) || !req.actor.roles.some((r) => allowed.includes(r))) {
            throw new LearningError("FORBIDDEN");
          }
        }
        const data = await route.handler(service, req, params);
        return { status: route.status, body: { requestId, data } };
      }
      if (pathMatched) throw new LearningError("METHOD_NOT_ALLOWED");
      throw new LearningError("NOT_FOUND", "Route not found.");
    } catch (err) {
      if (err instanceof LearningError) {
        return { status: err.status, body: { requestId, error: err.toJSON() } };
      }
      // Never leak internals; the parent app logs the original error.
      return {
        status: 500,
        body: {
          requestId,
          error: {
            code: "INTERNAL",
            messageBn: "সার্ভারে সমস্যা হয়েছে। আবার চেষ্টা করুন।",
            messageEn: "Internal server error.",
            field: null,
          },
        },
      };
    }
  };
}
