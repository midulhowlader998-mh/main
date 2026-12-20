import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createLearningDispatcher, LEARNING_ROUTES } from "../routes.ts";
import { LEARNING_PERMISSIONS } from "../service.ts";
import { learner, makePublishedCourse, makeService, teacher } from "./helpers.ts";

describe("route table contract", () => {
  test("every route declares a known permission or is explicitly public", () => {
    for (const route of LEARNING_ROUTES) {
      assert.ok(route.pattern.startsWith("/api/v1/learning/"), route.pattern);
      if (route.permission !== null) {
        assert.ok(route.permission in LEARNING_PERMISSIONS, `${route.pattern} -> ${route.permission}`);
      }
    }
    const publicRoutes = LEARNING_ROUTES.filter((r) => r.permission === null).map((r) => r.pattern);
    assert.deepEqual(publicRoutes.sort(), [
      "/api/v1/learning/certificates/verify",
      "/api/v1/learning/health",
    ]);
  });
});

describe("dispatcher", () => {
  test("end-to-end flow through HTTP shapes with envelope + requestId", async () => {
    const svc = makeService();
    const dispatch = createLearningDispatcher(svc);

    const created = await dispatch({
      method: "POST",
      path: "/api/v1/learning/courses",
      actor: teacher,
      headers: { "x-request-id": "req-123" },
      body: { slug: "spoken-english", titleBn: "কথা বলা ইংরেজি", titleEn: "Spoken English" },
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.requestId, "req-123");
    const courseId = (created.body.data as { id: string }).id;

    await dispatch({
      method: "POST", path: `/api/v1/learning/courses/${courseId}/lessons`, actor: teacher,
      body: { slug: "intro", titleBn: "শুরু", titleEn: "Intro", freePreview: true },
    });
    await dispatch({
      method: "POST", path: `/api/v1/learning/courses/${courseId}/transition`, actor: teacher,
      body: { to: "in_review" },
    });
    const published = await dispatch({
      method: "POST", path: `/api/v1/learning/courses/${courseId}/transition`, actor: teacher,
      body: { to: "published" },
    });
    assert.equal((published.body.data as { status: string }).status, "published");

    const enrolled = await dispatch({
      method: "POST", path: `/api/v1/learning/courses/${courseId}/enroll`, actor: learner,
      headers: { "idempotency-key": "http-enroll-001" },
    });
    assert.equal(enrolled.status, 201);
    const replay = await dispatch({
      method: "POST", path: `/api/v1/learning/courses/${courseId}/enroll`, actor: learner,
      headers: { "idempotency-key": "http-enroll-001" },
    });
    assert.equal(
      (replay.body.data as { id: string }).id,
      (enrolled.body.data as { id: string }).id,
    );
  });

  test("permission is enforced at the route before the service runs", async () => {
    const dispatch = createLearningDispatcher(makeService());
    const res = await dispatch({
      method: "POST", path: "/api/v1/learning/courses", actor: learner,
      body: { slug: "learner-course", titleBn: "ক", titleEn: "C" },
    });
    assert.equal(res.status, 403);
    const err = res.body.error as { code: string; messageBn: string; messageEn: string };
    assert.equal(err.code, "FORBIDDEN");
    assert.ok(err.messageBn.length > 0 && err.messageEn.length > 0);
  });

  test("unknown route 404, wrong method 405, validation error carries field", async () => {
    const dispatch = createLearningDispatcher(makeService());
    const missing = await dispatch({ method: "GET", path: "/api/v1/learning/nope", actor: learner });
    assert.equal(missing.status, 404);
    const wrongMethod = await dispatch({ method: "DELETE", path: "/api/v1/learning/courses", actor: teacher });
    assert.equal(wrongMethod.status, 405);
    const invalid = await dispatch({
      method: "POST", path: "/api/v1/learning/courses", actor: teacher,
      body: { slug: "BAD SLUG!", titleBn: "ক", titleEn: "C" },
    });
    assert.equal(invalid.status, 400);
    assert.equal((invalid.body.error as { field: string }).field, "slug");
  });

  test("certificate verification is public and honest about bad codes", async () => {
    const svc = makeService();
    const { course, lessons } = await makePublishedCourse(svc);
    const enrollment = await svc.enroll(learner, course.id);
    for (const lesson of lessons) {
      await svc.completeLesson(learner, enrollment.id, lesson.id, { activityDate: "2026-12-20" });
    }
    const issued = await svc.issueCertificate(learner, enrollment.id);
    const dispatch = createLearningDispatcher(svc);
    const anon = { accountId: "", tenantId: "", roles: [] } as never;
    const ok = await dispatch({
      method: "POST", path: "/api/v1/learning/certificates/verify", actor: anon,
      body: { serial: issued.certificate.serial, verifyCode: issued.verifyCode },
    });
    assert.equal(ok.status, 200);
    assert.equal((ok.body.data as { valid: boolean }).valid, true);
    const bad = await dispatch({
      method: "POST", path: "/api/v1/learning/certificates/verify", actor: anon,
      body: { serial: issued.certificate.serial, verifyCode: "wrong" },
    });
    assert.equal((bad.body.data as { valid: boolean }).valid, false);
  });
});
