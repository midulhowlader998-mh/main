import assert from "node:assert/strict";
import { test } from "node:test";
import { IdentityError } from "./errors.ts";
import {
  DEFAULT_IDENTITY_RATE_LIMITS,
  identityRoutes,
  type IdentityRoute,
  type RouteContext,
} from "./routes.ts";
import type { IdentityService } from "./service.ts";

/**
 * Route tests run against a FAKE service (clearly marked): they prove the
 * route contract — paths, permissions, status codes, response shapes,
 * rate-limit declarations — not the core logic, which is Developer 1's
 * identity.test.ts. No fake success is claimed for mail/PostgreSQL here.
 */

interface FakeCalls {
  register: unknown[];
  verifyEmail: unknown[];
  resendVerification: unknown[];
  login: unknown[][];
}

function makeFakeService(overrides: Record<string, unknown> = {}) {
  const calls: FakeCalls = { register: [], verifyEmail: [], resendVerification: [], login: [] };
  const fake = {
    register: async (input: unknown) => {
      calls.register.push(input);
      // Deliberately returns extra account-shaped fields: the route must
      // strip them so new and duplicate answers are indistinguishable.
      return {
        accepted: true,
        accountId: "acct-secret",
        handle: "someone",
        emailVerified: false,
        verificationDelivery: "not_configured",
        terms: {
          version: "v1", placeholder: true,
          consentKind: "placeholder-consent", contentHash: null,
        },
      };
    },
    verifyEmail: async (token: unknown) => {
      calls.verifyEmail.push(token);
      if (token !== "good-token") {
        // Shape of Developer 1's VERIFICATION_INVALID (bn+en, one code for
        // unknown/expired/used/superseded). Constructed as a plain error
        // with the same fields so this test does not depend on core timing.
        const error = new Error("This verification link is invalid or expired.") as Error & {
          code: string; status: number; messageBn: string;
        };
        error.code = "VERIFICATION_INVALID";
        error.status = 400;
        error.messageBn = "এই যাচাই লিংক সঠিক নয় অথবা মেয়াদ শেষ।";
        throw error;
      }
      return { verified: true, accountId: "acct-secret" };
    },
    termsConsentSummary: (version: string) => ({
      version, placeholder: true,
      consentKind: "placeholder-consent", contentHash: null,
    }),
    getCurrentTerms: () => ({
      version: "v1", placeholder: true,
      consentKind: "placeholder-consent", contentRef: null,
      contentHash: null, acceptedVersions: ["v1"],
    }),
    resendVerification: async (email: unknown) => {
      calls.resendVerification.push(email);
      return { accepted: true, verificationDelivery: "not_configured" };
    },
    requestRecovery: async () => ({ accepted: true, delivery: "not_configured" }),
    login: async (...args: unknown[]) => {
      calls.login.push(args);
      return {
      accountId: "acct-1",
      emailVerified: false,
      sessionId: "sess-1",
      sessionToken: "raw-token",
      expiresAt: "2027-01-01T00:00:00.000Z",
      lockedUntil: "should-never-leave",
      };
    },
    addContact: async (_accountId: string, kind: string, value: unknown) => ({
      id: "contact-1",
      accountId: "acct-1",
      kind,
      value,
      verified: false,
      claimExpiresAt: "should-never-leave",
      claimCancelledAt: "should-never-leave",
    }),
    ...overrides,
  };
  return { calls, service: fake as unknown as IdentityService };
}

function ctx(body: Record<string, unknown> = {}): RouteContext {
  return { params: {}, body, accountId: undefined, requestId: "req-test" };
}

function findRoute(routes: IdentityRoute[], method: string, path: string): IdentityRoute {
  const route = routes.find((r) => r.method === method && r.path === path);
  assert.ok(route, `route ${method} ${path} exists`);
  return route;
}

const registerBody = {
  email: "Person@Example.com",
  handle: "person_h",
  displayName: "Person",
  password: "correct horse battery",
  dateOfBirth: "2000-01-15",
  termsAccepted: true,
  termsVersion: "v1",
};

test("route table: verify + resend exist and are public", () => {
  const { service } = makeFakeService();
  const routes = identityRoutes(service);
  assert.equal(findRoute(routes, "POST", "/api/v1/auth/verify-email").permission, "public");
  assert.equal(
    findRoute(routes, "POST", "/api/v1/auth/verify-email/resend").permission,
    "public",
  );
  assert.equal(findRoute(routes, "POST", "/api/v1/identity/accounts").permission, "public");
  assert.equal(findRoute(routes, "POST", "/api/v1/auth/register").permission, "public");
});

test("every route declares a rate-limit policy (counted)", () => {
  const { service } = makeFakeService();
  const routes = identityRoutes(service);
  assert.equal(routes.length, 36);
  let declared = 0;
  for (const route of routes) {
    assert.ok(route.rateLimit, `${route.method} ${route.path} declares rateLimit`);
    assert.equal(route.rateLimit.onLimitStatus, 429);
    assert.ok(route.rateLimit.buckets.length >= 1);
    for (const bucket of route.rateLimit.buckets) {
      assert.ok(bucket.limit > 0);
      assert.ok(bucket.windowMs > 0);
    }
    declared++;
  }
  assert.equal(declared, routes.length);
  // 36 default policies for 36 routes (SEC-30 MFA/step-up added 5+5;
  // Wave 23 added login/mfa, terms x3, kill-switch x2 = 6+6;
  // Wave 26 added terms admin x3 = 3+3; session steps 0011-0015
  // added GET /auth/session, POST /auth/session/refresh and
  // POST /auth/sessions/revoke-all = 3+3, session design
  // 2.2/2.3/2.6). Counted exactly both ways, and every live route
  // must have a default — a new route or policy without its
  // counterpart fails here.
  assert.equal(Object.keys(DEFAULT_IDENTITY_RATE_LIMITS).length, 36);
  for (const route of routes) {
    assert.ok(
      DEFAULT_IDENTITY_RATE_LIMITS[`${route.method} ${route.path}`],
      `${route.method} ${route.path} has a default policy`,
    );
  }
});

test("bucket review (P2-5): no email bucket an attacker can fill against the victim", () => {
  const { service } = makeFakeService();
  const routes = identityRoutes(service);
  // Register/resend/recovery/login: IP bucket only. An email-keyed bucket
  // could be filled from any IP to lock the mailbox owner out of their
  // own registration/resend/recovery/login (design 7.6), so none is
  // declared; mail volume is bounded by queue coalescing, login guessing
  // by the IP bucket plus core lockout.
  const ipOnly = [
    "/api/v1/identity/accounts",
    "/api/v1/auth/register",
    "/api/v1/auth/verify-email/resend",
    "/api/v1/auth/recovery",
    "/api/v1/auth/login",
  ];
  for (const path of ipOnly) {
    const keys = findRoute(routes, "POST", path).rateLimit.buckets.map((b) => b.key);
    assert.deepEqual(keys, ["ip"], `POST ${path} buckets`);
  }
  // Token routes keep ip + token (the token is a secret, not an identity
  // an attacker can spend against someone else).
  for (const path of ["/api/v1/auth/verify-email", "/api/v1/auth/recovery/consume"]) {
    const keys = findRoute(routes, "POST", path).rateLimit.buckets.map((b) => b.key);
    assert.deepEqual(keys, ["ip", "token"], `POST ${path} buckets`);
  }
  // No route anywhere declares an email bucket.
  let emailBuckets = 0;
  for (const route of routes) {
    emailBuckets += route.rateLimit.buckets.filter((b) => b.key === "email").length;
  }
  assert.equal(emailBuckets, 0);
});

test("rate-limit overrides come from config and defaults are not mutated", () => {
  const { service } = makeFakeService();
  const custom = {
    buckets: [{ key: "ip" as const, limit: 1, windowMs: 1000 }],
    onLimitStatus: 429 as const,
  };
  const routes = identityRoutes(service, {
    rateLimits: { "POST /api/v1/auth/login": custom },
  });
  assert.deepEqual(findRoute(routes, "POST", "/api/v1/auth/login").rateLimit, custom);
  assert.equal(
    DEFAULT_IDENTITY_RATE_LIMITS["POST /api/v1/auth/login"]!.buckets[0]!.limit,
    30,
  );
});

test("register: 202 acceptance shape, terms forwarded, no account fields", async () => {
  const { calls, service } = makeFakeService();
  const routes = identityRoutes(service);
  for (const path of ["/api/v1/identity/accounts", "/api/v1/auth/register"]) {
    const result = await findRoute(routes, "POST", path).handler(ctx(registerBody));
    assert.equal(result.status, 202);
    assert.deepEqual(result.body, {
      accepted: true,
      emailVerified: false,
      verificationDelivery: "not_configured",
      terms: {
      version: "v1", placeholder: true,
      consentKind: "placeholder-consent", contentHash: null,
    },
    });
  }
  assert.equal(calls.register.length, 2);
  const forwarded = calls.register[0] as Record<string, unknown>;
  assert.equal(forwarded.termsAccepted, true);
  assert.equal(forwarded.termsVersion, "v1");
  assert.equal(forwarded.email, "Person@Example.com");
});

test("register: duplicate answer is deep-equal to a new registration", async () => {
  // Fake core behaviour per design 2.5: duplicate email/phone returns the
  // same acceptance result instead of an existence-revealing error.
  const { service } = makeFakeService();
  const route = findRoute(identityRoutes(service), "POST", "/api/v1/identity/accounts");
  const first = await route.handler(ctx(registerBody));
  const duplicate = await route.handler(ctx(registerBody));
  assert.equal(duplicate.status, first.status);
  assert.deepEqual(duplicate.body, first.body);
  assert.ok(!("accountId" in (duplicate.body as Record<string, unknown>)));
  assert.ok(!("handle" in (duplicate.body as Record<string, unknown>)));
});

test("register: validation failure propagates bn+en error unchanged", async () => {
  const { service } = makeFakeService({
    register: async () => {
      throw new IdentityError("VALIDATION_ERROR", { field: "termsAccepted" });
    },
  });
  const route = findRoute(identityRoutes(service), "POST", "/api/v1/identity/accounts");
  await assert.rejects(
    () => route.handler(ctx({ ...registerBody, termsAccepted: false })),
    (error: unknown) => {
      assert.ok(error instanceof IdentityError);
      assert.equal(error.code, "VALIDATION_ERROR");
      assert.equal(error.details?.field, "termsAccepted");
      assert.ok(error.message.length > 0 && error.messageBn.length > 0);
      return true;
    },
  );
});

test("verify-email: success is exactly { verified: true }", async () => {
  const { calls, service } = makeFakeService();
  const route = findRoute(identityRoutes(service), "POST", "/api/v1/auth/verify-email");
  const result = await route.handler(ctx({ token: "good-token" }));
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { verified: true });
  assert.deepEqual(calls.verifyEmail, ["good-token"]);
});

test("verify-email: failure propagates one generic bn+en code", async () => {
  const { service } = makeFakeService();
  const route = findRoute(identityRoutes(service), "POST", "/api/v1/auth/verify-email");
  for (const token of ["unknown", "expired", "used", "superseded", undefined]) {
    await assert.rejects(
      () => route.handler(ctx({ token })),
      (error: unknown) => {
        const e = error as { code?: string; messageBn?: string; message?: string };
        assert.equal(e.code, "VERIFICATION_INVALID");
        assert.ok((e.message ?? "").length > 0);
        assert.ok((e.messageBn ?? "").length > 0);
        return true;
      },
    );
  }
});

test("resend: unknown email gets the same acceptance answer", async () => {
  const { calls, service } = makeFakeService();
  const route = findRoute(
    identityRoutes(service),
    "POST",
    "/api/v1/auth/verify-email/resend",
  );
  const known = await route.handler(ctx({ email: "person@example.com" }));
  const unknown = await route.handler(ctx({ email: "nobody@example.com" }));
  assert.equal(known.status, 202);
  assert.deepEqual(unknown, known);
  assert.deepEqual(known.body, {
    accepted: true,
    emailVerified: false,
    verificationDelivery: "not_configured",
  });
  assert.deepEqual(calls.resendVerification, [
    "person@example.com",
    "nobody@example.com",
  ]);
});

test("recovery: acceptance fields only, nothing account-shaped", async () => {
  const { service } = makeFakeService();
  const route = findRoute(identityRoutes(service), "POST", "/api/v1/auth/recovery");
  const result = await route.handler(ctx({ email: "nobody@example.com" }));
  assert.equal(result.status, 202);
  assert.deepEqual(result.body, { accepted: true, delivery: "not_configured" });
});

test("resend: 'accepted' (mailer configured) passes unchanged, known = unknown", async () => {
  // With a mailer, the core answers resend with "accepted" for known,
  // unknown, verified and closed emails alike (send outcome withheld).
  // The route allowlist must let it through, not throw a contract breach.
  const { service } = makeFakeService({
    resendVerification: async () => ({
      accepted: true,
      accountId: "acct-secret",
      verificationDelivery: "accepted",
    }),
  });
  const route = findRoute(
    identityRoutes(service),
    "POST",
    "/api/v1/auth/verify-email/resend",
  );
  const known = await route.handler(ctx({ email: "person@example.com" }));
  const unknown = await route.handler(ctx({ email: "nobody@example.com" }));
  assert.equal(known.status, 202);
  assert.deepEqual(unknown, known);
  assert.deepEqual(known.body, {
    accepted: true,
    emailVerified: false,
    verificationDelivery: "accepted",
  });
});

test("recovery: 'accepted' (mailer configured) passes unchanged, known = unknown", async () => {
  const { service } = makeFakeService({
    requestRecovery: async () => ({
      accepted: true,
      accountId: "acct-secret",
      delivery: "accepted",
    }),
  });
  const route = findRoute(identityRoutes(service), "POST", "/api/v1/auth/recovery");
  const known = await route.handler(ctx({ email: "person@example.com" }));
  const unknown = await route.handler(ctx({ email: "nobody@example.com" }));
  assert.equal(known.status, 202);
  assert.deepEqual(unknown, known);
  assert.deepEqual(known.body, { accepted: true, delivery: "accepted" });
});

test("register: core IDENTITY_DUPLICATE/CONTACT_IN_USE never leaves the route (P1-1)", async () => {
  // CONTACT_IN_USE no longer exists in the error catalog (design 7.2), so
  // that case is thrown as a plain coded error: the route must convert
  // either shape, not only IdentityError instances.
  for (const code of ["IDENTITY_DUPLICATE", "CONTACT_IN_USE"] as const) {
    const { service } = makeFakeService({
      register: async () => {
        if (code === "IDENTITY_DUPLICATE") {
          throw new IdentityError(code, { field: "email" });
        }
        throw Object.assign(new Error("contact in use"), {
          code,
          details: { field: "email" },
        });
      },
    });
    for (const path of ["/api/v1/identity/accounts", "/api/v1/auth/register"]) {
      const route = findRoute(identityRoutes(service), "POST", path);
      const result = await route.handler(ctx(registerBody));
      assert.equal(result.status, 202);
      assert.deepEqual(result.body, {
        accepted: true,
        emailVerified: false,
        verificationDelivery: "accepted",
        terms: {
        version: "v1", placeholder: true,
        consentKind: "placeholder-consent", contentHash: null,
    },
      });
      assert.ok(!JSON.stringify(result.body).includes(code));
    }
  }
});

test("login: success fields exact, emailVerified explicit, no lockedUntil", async () => {
  const { service } = makeFakeService();
  const route = findRoute(identityRoutes(service), "POST", "/api/v1/auth/login");
  const result = await route.handler(
    ctx({ email: "person@example.com", password: "correct horse battery" }),
  );
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, {
    mfaRequired: false,
    accountId: "acct-1",
    emailVerified: false,
    expiresAt: "2027-01-01T00:00:00.000Z",
  });
  assert.equal(result.setSessionToken, "raw-token");
  assert.ok(!JSON.stringify(result.body).includes("lockedUntil"));
});

test("login: AUTH_INVALID bare, lockedUntil stripped from LOCKED/CLOSED (P1-4)", async () => {
  const cases = [
    ["AUTH_INVALID", { field: "password", lockedUntil: "2027-01-01T00:00:00.000Z" }],
    ["LOGIN_LOCKED", { lockedUntil: "2027-01-01T00:00:00.000Z", attempts: 5 }],
    ["ACCOUNT_CLOSED", { lockedUntil: "2027-01-01T00:00:00.000Z", closedAt: "x" }],
  ] as const;
  for (const [code, details] of cases) {
    const { service } = makeFakeService({
      login: async () => {
        throw new IdentityError(code, { ...details });
      },
    });
    const route = findRoute(identityRoutes(service), "POST", "/api/v1/auth/login");
    await assert.rejects(
      () => route.handler(ctx({ email: "person@example.com", password: "wrong-password" })),
      (error: unknown) => {
        assert.ok(error instanceof IdentityError);
        assert.equal(error.code, code);
        assert.equal(error.details, undefined, `${code} carries no details`);
        assert.ok(!JSON.stringify(error.toBody("req-1")).includes("lockedUntil"));
        assert.ok(error.message.length > 0 && error.messageBn.length > 0);
        return true;
      },
    );
  }
});

test("contacts: strict kind, exactly four fields out (P1-1/P3)", async () => {
  const { service } = makeFakeService();
  const route = findRoute(identityRoutes(service), "POST", "/api/v1/identity/contacts");
  const authed = (body: Record<string, unknown>): RouteContext => ({
    ...ctx(body),
    accountId: "acct-1",
  });
  const ok = await route.handler(authed({ kind: "email", value: "other@example.com" }));
  assert.equal(ok.status, 201);
  assert.deepEqual(ok.body, {
    id: "contact-1",
    kind: "email",
    value: "other@example.com",
    verified: false,
  });
  for (const kind of ["sms", "EMAIL", "", undefined, null, 42]) {
    await assert.rejects(
      () => route.handler(authed({ kind, value: "other@example.com" })),
      (error: unknown) => {
        assert.ok(error instanceof IdentityError);
        assert.equal(error.code, "VALIDATION_ERROR");
        assert.equal(error.details?.field, "kind");
        return true;
      },
    );
  }
});

test("contacts: core CONTACT_IN_USE/IDENTITY_DUPLICATE becomes generic error (P1-1)", async () => {
  for (const code of ["CONTACT_IN_USE", "IDENTITY_DUPLICATE"] as const) {
    const { service } = makeFakeService({
      addContact: async () => {
        if (code === "IDENTITY_DUPLICATE") {
          throw new IdentityError(code, { kind: "email", field: "email" });
        }
        throw Object.assign(new Error("contact in use"), {
          code,
          details: { kind: "email", field: "email" },
        });
      },
    });
    const route = findRoute(identityRoutes(service), "POST", "/api/v1/identity/contacts");
    await assert.rejects(
      () =>
        route.handler({
          ...ctx({ kind: "phone", value: "+8801000000000" }),
          accountId: "acct-1",
        }),
      (error: unknown) => {
        assert.ok(error instanceof IdentityError);
        assert.equal(error.code, "VALIDATION_ERROR");
        assert.notEqual(error.code, code);
        assert.ok(!JSON.stringify(error.toBody("req-1")).includes(code));
        return true;
      },
    );
  }
});

test("verify/recovery-consume: failure details stripped, one generic code", async () => {
  const { service } = makeFakeService({
    verifyEmail: async () => {
      throw new IdentityError("VERIFICATION_INVALID", { reason: "superseded" });
    },
    consumeRecovery: async () => {
      throw new IdentityError("RECOVERY_INVALID", { reason: "used" });
    },
  });
  const routes = identityRoutes(service);
  const checks: Array<[string, Record<string, unknown>, string]> = [
    ["/api/v1/auth/verify-email", { token: "x" }, "VERIFICATION_INVALID"],
    [
      "/api/v1/auth/recovery/consume",
      { token: "x", newPassword: "correct horse battery" },
      "RECOVERY_INVALID",
    ],
  ];
  for (const [path, body, code] of checks) {
    await assert.rejects(
      () => findRoute(routes, "POST", path).handler(ctx(body)),
      (error: unknown) => {
        assert.ok(error instanceof IdentityError);
        assert.equal(error.code, code);
        assert.equal(error.details, undefined);
        return true;
      },
    );
  }
});

test("login: rememberMe forwards only literal boolean true (login design 2.3)", async () => {
  const cases: Array<[unknown, boolean]> = [
    [true, true],
    [false, false],
    ["true", false],
    ["false", false],
    [1, false],
    [0, false],
    [null, false],
    [undefined, false],
    [{}, false],
    [[true], false],
  ];
  for (const [rememberMe, expected] of cases) {
    const { calls, service } = makeFakeService();
    const route = findRoute(identityRoutes(service), "POST", "/api/v1/auth/login");
    const body: Record<string, unknown> = {
      email: "person@example.com",
      password: "correct horse battery",
    };
    if (rememberMe !== undefined) body.rememberMe = rememberMe;
    const result = await route.handler(ctx(body));
    assert.equal(result.status, 200);
    assert.equal(calls.login.length, 1);
    assert.deepEqual(
      calls.login[0]![3],
      { rememberMe: expected, trustedDeviceToken: undefined },
      `rememberMe=${JSON.stringify(rememberMe)} forwards { rememberMe: ${expected} }`,
    );
  }
});

test("login: deviceLabel passes only as a string, else unknown", async () => {
  const cases: Array<[unknown, string]> = [
    ["Pixel phone", "Pixel phone"],
    ["", ""],
    [42, "unknown"],
    [null, "unknown"],
    [undefined, "unknown"],
    [{ label: "x" }, "unknown"],
  ];
  for (const [deviceLabel, expected] of cases) {
    const { calls, service } = makeFakeService();
    const route = findRoute(identityRoutes(service), "POST", "/api/v1/auth/login");
    const body: Record<string, unknown> = {
      email: "person@example.com",
      password: "correct horse battery",
    };
    if (deviceLabel !== undefined) body.deviceLabel = deviceLabel;
    await route.handler(ctx(body));
    assert.equal(calls.login[0]![2], expected);
  }
});

test("login: cookie Max-Age matches expiresAt, token never in body (2.3)", async () => {
  // Short (not remembered) and long (remembered) lifetimes: the declared
  // Max-Age must state the same lifetime as the body's expiresAt in both.
  for (const lifetimeMs of [12 * 60 * 60 * 1000, 30 * 24 * 60 * 60 * 1000]) {
    const expiresAt = new Date(Date.now() + lifetimeMs).toISOString();
    const { service } = makeFakeService({
      login: async () => ({
        accountId: "acct-1",
        emailVerified: true,
        sessionId: "sess-1",
        sessionToken: "raw-token",
        expiresAt,
      }),
    });
    const route = findRoute(identityRoutes(service), "POST", "/api/v1/auth/login");
    const result = await route.handler(
      ctx({ email: "person@example.com", password: "correct horse battery" }),
    );
    assert.equal(result.status, 200);
    assert.deepEqual(Object.keys(result.body as object).sort(), [
      "accountId",
      "emailVerified",
      "expiresAt",
      "mfaRequired",
    ]);
    assert.equal((result.body as { expiresAt: string }).expiresAt, expiresAt);
    assert.equal(result.setSessionToken, "raw-token");
    assert.ok(!JSON.stringify(result.body).includes("raw-token"));
    const expectedSeconds = lifetimeMs / 1000;
    assert.ok(
      result.sessionCookieMaxAgeSeconds !== undefined &&
        result.sessionCookieMaxAgeSeconds <= expectedSeconds &&
        result.sessionCookieMaxAgeSeconds >= expectedSeconds - 2,
      `Max-Age ${result.sessionCookieMaxAgeSeconds} matches expiresAt lifetime ${expectedSeconds}s`,
    );
  }
});

test("login: core-reported lifetime honoured verbatim for cookie Max-Age", async () => {
  const farFuture = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
  const cases: Array<[Record<string, unknown>, number]> = [
    [{ sessionCookieMaxAgeSeconds: 12345 }, 12345],
    [{ sessionTtlMs: 7_200_000 }, 7200],
    // Unusable core values fall back to the expiresAt derivation.
    [{ sessionCookieMaxAgeSeconds: "12345" }, 365 * 24 * 60 * 60],
    [{ sessionTtlMs: -5 }, 365 * 24 * 60 * 60],
  ];
  for (const [extra, expected] of cases) {
    const { service } = makeFakeService({
      login: async () => ({
        accountId: "acct-1",
        emailVerified: false,
        sessionToken: "raw-token",
        expiresAt: farFuture,
        ...extra,
      }),
    });
    const route = findRoute(identityRoutes(service), "POST", "/api/v1/auth/login");
    const result = await route.handler(
      ctx({ email: "person@example.com", password: "correct horse battery" }),
    );
    assert.ok(
      result.sessionCookieMaxAgeSeconds !== undefined &&
        result.sessionCookieMaxAgeSeconds <= expected &&
        result.sessionCookieMaxAgeSeconds >= expected - 2,
      `${JSON.stringify(extra)} -> Max-Age ${result.sessionCookieMaxAgeSeconds}, expected ~${expected}`,
    );
  }
});

test("login: core VALIDATION_ERROR leaves as bare AUTH_INVALID (2.1)", async () => {
  // Malformed input must have the same shape as wrong credentials even if
  // the core reports it as a validation failure with a field detail.
  const { service } = makeFakeService({
    login: async () => {
      throw new IdentityError("VALIDATION_ERROR", { field: "email" });
    },
  });
  const route = findRoute(identityRoutes(service), "POST", "/api/v1/auth/login");
  await assert.rejects(
    () => route.handler(ctx({ email: "not-an-email", password: "x" })),
    (error: unknown) => {
      assert.ok(error instanceof IdentityError);
      assert.equal(error.code, "AUTH_INVALID");
      assert.equal(error.details, undefined);
      assert.ok(!JSON.stringify(error.toBody("req-1")).includes("email\""));
      assert.ok(error.message.length > 0 && error.messageBn.length > 0);
      return true;
    },
  );
});

test("login: trusted-device token reaches core only from ctx, never body (7.1)", async () => {
  const body = {
    email: "person@example.com",
    password: "correct horse battery",
    // A body-supplied token must be ignored in every case below: the
    // presented token is the one the server read from the cookie.
    trustedDeviceToken: "body-token-must-be-ignored",
  };
  const cases: Array<[string | null | undefined, string | undefined]> = [
    ["cookie-token", "cookie-token"],
    [null, undefined],
    [undefined, undefined],
    ["", ""],
  ];
  for (const [ctxToken, expected] of cases) {
    const { calls, service } = makeFakeService();
    const route = findRoute(identityRoutes(service), "POST", "/api/v1/auth/login");
    const result = await route.handler({ ...ctx(body), trustedDeviceToken: ctxToken });
    assert.equal(result.status, 200);
    assert.deepEqual(
      calls.login[0]![3],
      { rememberMe: false, trustedDeviceToken: expected },
      `ctx trustedDeviceToken=${JSON.stringify(ctxToken)} forwards ${JSON.stringify(expected)}`,
    );
    assert.ok(
      !JSON.stringify(calls.login[0]).includes("body-token-must-be-ignored"),
      "body token never reaches the core",
    );
  }
  // A non-string ctx value (a server-layer bug) forwards undefined,
  // not the raw value and not the body token.
  const { calls, service } = makeFakeService();
  const route = findRoute(identityRoutes(service), "POST", "/api/v1/auth/login");
  await route.handler({
    ...ctx(body),
    trustedDeviceToken: 42 as unknown as string,
  });
  assert.deepEqual(calls.login[0]![3], {
    rememberMe: false,
    trustedDeviceToken: undefined,
  });
});

test("login: issued trusted-device token on result only, body stays 4 fields (7.1, SEC-35)", async () => {
  const { service } = makeFakeService({
    login: async () => ({
      accountId: "acct-1",
      emailVerified: true,
      sessionToken: "raw-token",
      expiresAt: "2027-01-01T00:00:00.000Z",
      trustedDeviceToken: "fresh-device-token",
      trustedDeviceMaxAgeSeconds: 7_776_000,
    }),
  });
  const route = findRoute(identityRoutes(service), "POST", "/api/v1/auth/login");
  const result = await route.handler(
    { ...ctx({ email: "person@example.com", password: "correct horse battery" }),
      trustedDeviceToken: "old-cookie-token" },
  );
  assert.equal(result.status, 200);
  // Forwarded verbatim for the server to set as the __Host-device cookie.
  assert.equal(result.setTrustedDeviceToken, "fresh-device-token");
  assert.equal(result.trustedDeviceMaxAgeSeconds, 7_776_000);
  assert.equal(result.setSessionToken, "raw-token");
  // Body is exactly the same four fields as without a trusted device;
  // neither token ever appears in it.
  assert.deepEqual(Object.keys(result.body as object).sort(), [
    "accountId",
    "emailVerified",
    "expiresAt",
    "mfaRequired",
  ]);
  assert.ok(!JSON.stringify(result.body).includes("fresh-device-token"));
  assert.ok(!JSON.stringify(result.body).includes("raw-token"));
});

test("login: no trusted device issued, none fabricated on result (7.1)", async () => {
  const cases: Array<Record<string, unknown>> = [
    {}, // core issued none
    { trustedDeviceToken: 42, trustedDeviceMaxAgeSeconds: "7776000" },
    { trustedDeviceToken: "", trustedDeviceMaxAgeSeconds: 0 },
    { trustedDeviceToken: null, trustedDeviceMaxAgeSeconds: -5 },
    { trustedDeviceToken: "fresh-device-token", trustedDeviceMaxAgeSeconds: Number.NaN },
  ];
  for (const extra of cases) {
    const { service } = makeFakeService({
      login: async () => ({
        accountId: "acct-1",
        emailVerified: false,
        sessionToken: "raw-token",
        expiresAt: "2027-01-01T00:00:00.000Z",
        ...extra,
      }),
    });
    const route = findRoute(identityRoutes(service), "POST", "/api/v1/auth/login");
    const result = await route.handler(
      ctx({ email: "person@example.com", password: "correct horse battery" }),
    );
    assert.equal(result.status, 200);
    if (extra.trustedDeviceToken === "fresh-device-token") {
      // A usable token is forwarded even if its Max-Age is unusable;
      // the Max-Age itself is never invented.
      assert.equal(result.setTrustedDeviceToken, "fresh-device-token");
    } else {
      assert.equal(
        result.setTrustedDeviceToken,
        undefined,
        `${JSON.stringify(extra)} sets no trusted-device token`,
      );
      assert.ok(!("setTrustedDeviceToken" in result));
    }
    assert.equal(
      result.trustedDeviceMaxAgeSeconds,
      undefined,
      `${JSON.stringify(extra)} sets no trusted-device Max-Age`,
    );
    assert.ok(!("trustedDeviceMaxAgeSeconds" in result));
    assert.deepEqual(Object.keys(result.body as object).sort(), [
      "accountId",
      "emailVerified",
      "expiresAt",
      "mfaRequired",
    ]);
  }
});

test("login: declared rate limit is the IP bucket only, counted (2.2)", () => {
  const { service } = makeFakeService();
  const route = findRoute(identityRoutes(service), "POST", "/api/v1/auth/login");
  assert.deepEqual(route.rateLimit, {
    onLimitStatus: 429,
    buckets: [{ key: "ip", limit: 30, windowMs: 15 * 60_000 }],
  });
  assert.equal(
    route.rateLimit.buckets.filter((bucket) => bucket.key === "email").length,
    0,
    "no email bucket: it would punish the mailbox owner, not the attacker",
  );
});

// ---- Session routes (steps 0011-0015, design 2.2/2.3/2.6) --------
// Same fake-service discipline: these prove the route contract
// (shapes, cookie instructions, what reaches the core), not core
// rotation/revocation, which is Developer 1's identity.test.ts.

const SESSION_NOW = Date.now();
const isoAt = (offsetMs: number) => new Date(SESSION_NOW + offsetMs).toISOString();

function sessionRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: "sess-current",
    deviceLabel: "Chrome · Android",
    createdAt: isoAt(-60_000),
    expiresAt: isoAt(3_600_000),
    lastRotatedAt: isoAt(-30_000),
    revoked: false,
    // Secrets/internal fields a core mistake might attach: none may
    // ever leave a session view (design 2.3).
    token: "raw-secret-token",
    tokenHash: "a".repeat(64),
    tenantId: "tenant-secret",
    ip: "203.0.113.9",
    accountId: "acct-1",
    ...overrides,
  };
}

function authedCtx(
  body: Record<string, unknown> = {},
  extra: Partial<RouteContext> = {},
): RouteContext {
  return {
    ...ctx(body),
    accountId: "acct-1",
    sessionId: "sess-current",
    ...extra,
  };
}

async function expectBareSessionRevoked(promise: Promise<unknown>): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof IdentityError);
    assert.equal(error.code, "SESSION_REVOKED");
    assert.equal(error.details, undefined, "no detail says which failure it was");
    assert.ok(error.message.length > 0 && error.messageBn.length > 0);
    return true;
  });
}

test("session routes exist, authenticated, declared limits counted (2.2/2.3/2.6)", () => {
  const { service } = makeFakeService();
  const routes = identityRoutes(service);
  const expected: Array<[string, string, unknown]> = [
    ["GET", "/api/v1/auth/session", [
      { key: "ip", limit: 60, windowMs: 60_000 },
      { key: "account", limit: 60, windowMs: 60_000 },
    ]],
    // Refresh: ip + account buckets (design 2.2).
    ["POST", "/api/v1/auth/session/refresh", [
      { key: "ip", limit: 30, windowMs: 60_000 },
      { key: "account", limit: 30, windowMs: 60_000 },
    ]],
    ["GET", "/api/v1/auth/sessions", [
      { key: "ip", limit: 60, windowMs: 60_000 },
      { key: "account", limit: 60, windowMs: 60_000 },
    ]],
    ["POST", "/api/v1/auth/sessions/revoke-all", [
      { key: "ip", limit: 20, windowMs: 3_600_000 },
      { key: "account", limit: 10, windowMs: 3_600_000 },
    ]],
    ["DELETE", "/api/v1/auth/sessions/:id", [
      { key: "ip", limit: 60, windowMs: 60_000 },
      { key: "account", limit: 60, windowMs: 60_000 },
    ]],
  ];
  for (const [method, path, buckets] of expected) {
    const route = findRoute(routes, method, path);
    assert.equal(route.permission, "authenticated", `${method} ${path}`);
    assert.deepEqual(route.rateLimit, { onLimitStatus: 429, buckets }, `${method} ${path}`);
  }
  // Revoke-all is stricter than logout on BOTH buckets, compared as
  // allowed requests per hour (design 2.6).
  const perHour = (method: string, path: string) =>
    findRoute(routes, method, path).rateLimit.buckets.map(
      (b) => [b.key, (b.limit * 3_600_000) / b.windowMs] as const,
    );
  const logout = new Map(perHour("POST", "/api/v1/auth/logout"));
  for (const [key, rate] of perHour("POST", "/api/v1/auth/sessions/revoke-all")) {
    assert.ok(rate < logout.get(key)!, `revoke-all ${key} ${rate}/h < logout ${logout.get(key)}/h`);
  }
});

test("GET /auth/session: exact 6-field view, current true, secrets dropped (2.3)", async () => {
  const calls: unknown[][] = [];
  const { service } = makeFakeService({
    listSessions: async (...args: unknown[]) => {
      calls.push(args);
      return [
        // Core wrongly marks another device current and this one not:
        // the route recomputes from the presented session id.
        sessionRecord({ id: "sess-other", current: true }),
        sessionRecord({ current: false }),
      ];
    },
  });
  const route = findRoute(identityRoutes(service), "GET", "/api/v1/auth/session");
  const result = await route.handler(authedCtx());
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, {
    session: {
      id: "sess-current",
      deviceLabel: "Chrome · Android",
      createdAt: isoAt(-60_000),
      expiresAt: isoAt(3_600_000),
      lastRotatedAt: isoAt(-30_000),
      current: true,
    },
  });
  assert.deepEqual(calls, [[
    "acct-1",
    { currentSessionId: "sess-current", includeEnded: false },
  ]]);
  const wire = JSON.stringify(result.body);
  for (const secret of ["raw-secret-token", "a".repeat(64), "tenant-secret", "203.0.113.9"]) {
    assert.ok(!wire.includes(secret), `view must not contain ${secret}`);
  }
});

test("GET /auth/sessions: live only, current recomputed, 7 fields, no secrets (2.3)", async () => {
  const { service } = makeFakeService({
    listSessions: async () => [
      sessionRecord({ current: false }),
      sessionRecord({ id: "sess-revoked", revoked: true }),
      sessionRecord({ id: "sess-other", current: true, lastRotatedAt: undefined }),
      sessionRecord({ id: "sess-expired", expiresAt: isoAt(-1_000) }),
      sessionRecord({ id: "sess-newer", createdAt: isoAt(-1_000) }),
    ],
  });
  const route = findRoute(identityRoutes(service), "GET", "/api/v1/auth/sessions");
  const result = await route.handler(authedCtx());
  assert.equal(result.status, 200);
  const sessions = (result.body as { sessions: Array<Record<string, unknown>> }).sessions;
  // Newest first; the two same-moment records tie-break by id
  // descending (sess-other before sess-current), whatever order
  // the core returned them in.
  assert.deepEqual(
    sessions.map((s) => s.id),
    ["sess-newer", "sess-other", "sess-current"],
  );
  assert.deepEqual(sessions.map((s) => s.current), [false, false, true]);
  for (const view of sessions) {
    assert.deepEqual(Object.keys(view).sort(), [
      "createdAt", "current", "deviceLabel", "expiresAt",
      "id", "lastRotatedAt", "revoked",
    ]);
    assert.equal(view.revoked, false);
  }
  // A pre-rotation record shows createdAt as lastRotatedAt, never a
  // fabricated newer moment.
  assert.equal(sessions[1]!.lastRotatedAt, sessions[1]!.createdAt);
  const wire = JSON.stringify(result.body);
  for (const secret of ["raw-secret-token", "tokenHash", "tenantId", "203.0.113.9", "\"ip\""]) {
    assert.ok(!wire.includes(secret), `list must not contain ${secret}`);
  }
});

test("session views: dead/absent current and missing ctx are bare SESSION_REVOKED", async () => {
  let listCalls = 0;
  const { service } = makeFakeService({
    listSessions: async () => {
      listCalls++;
      return [sessionRecord({ id: "sess-other" })];
    },
  });
  const routes = identityRoutes(service);
  // Presented session not among the live ones: dead, one generic code.
  await expectBareSessionRevoked(
    findRoute(routes, "GET", "/api/v1/auth/session").handler(authedCtx()),
  );
  // No session id / no account: refused before the core is asked.
  const before = listCalls;
  await expectBareSessionRevoked(
    findRoute(routes, "GET", "/api/v1/auth/sessions").handler(
      authedCtx({}, { sessionId: null }),
    ),
  );
  await expectBareSessionRevoked(
    findRoute(routes, "GET", "/api/v1/auth/session").handler(
      authedCtx({}, { accountId: undefined }),
    ),
  );
  assert.equal(listCalls, before);
  // Core dead-session codes with details leave as bare SESSION_REVOKED;
  // an unrelated store failure propagates honestly, not disguised.
  for (const code of ["ACCOUNT_CLOSED", "ACCOUNT_NOT_FOUND", "VALIDATION_ERROR"] as const) {
    const failing = makeFakeService({
      listSessions: async () => {
        throw new IdentityError(code, { reason: "must-not-leave" });
      },
    }).service;
    await expectBareSessionRevoked(
      findRoute(identityRoutes(failing), "GET", "/api/v1/auth/sessions")
        .handler(authedCtx()),
    );
  }
  const broken = makeFakeService({
    listSessions: async () => {
      throw new Error("store unavailable");
    },
  }).service;
  await assert.rejects(
    findRoute(identityRoutes(broken), "GET", "/api/v1/auth/sessions")
      .handler(authedCtx()),
    /store unavailable/,
  );
});

test("DELETE session: current clears cookie, other device leaves it, no trusted clear (2.6)", async () => {
  const calls: unknown[][] = [];
  const { service } = makeFakeService({
    revokeSession: async (...args: unknown[]) => {
      calls.push(args);
    },
  });
  const route = findRoute(
    identityRoutes(service), "DELETE", "/api/v1/auth/sessions/:id",
  );
  const own = await route.handler(authedCtx({}, { params: { id: "sess-current" } }));
  assert.equal(own.status, 200);
  assert.deepEqual(own.body, { revoked: true, current: true });
  assert.equal(own.clearSessionCookie, true);
  assert.ok(!("clearTrustedDeviceCookie" in own));

  const other = await route.handler(authedCtx({}, { params: { id: "sess-other" } }));
  assert.deepEqual(other.body, { revoked: true, current: false });
  assert.ok(!("clearSessionCookie" in other), "cookie untouched: no instruction");
  assert.ok(!("clearTrustedDeviceCookie" in other));
  assert.deepEqual(calls, [["acct-1", "sess-current"], ["acct-1", "sess-other"]]);

  // Empty id refused without asking the core; a missing/other
  // account's id (core SESSION_REVOKED with detail) leaves bare.
  await expectBareSessionRevoked(route.handler(authedCtx({}, { params: {} })));
  assert.equal(calls.length, 2);
  const missing = makeFakeService({
    revokeSession: async () => {
      throw new IdentityError("SESSION_REVOKED", { owner: "someone-else" });
    },
  }).service;
  await expectBareSessionRevoked(
    findRoute(identityRoutes(missing), "DELETE", "/api/v1/auth/sessions/:id")
      .handler(authedCtx({}, { params: { id: "sess-foreign" } })),
  );
});

test("revoke-all: only literal true keeps current; cookie clears only when it dies (2.6)", async () => {
  const cases: Array<[unknown, boolean]> = [
    [true, true],
    [false, false],
    ["true", false],
    [1, false],
    [null, false],
    [undefined, false],
    [{}, false],
    [[true], false],
  ];
  for (const [keepCurrent, kept] of cases) {
    const calls: unknown[][] = [];
    const { service } = makeFakeService({
      revokeAllSessions: async (...args: unknown[]) => {
        calls.push(args);
        return kept ? 2 : 3;
      },
    });
    const route = findRoute(
      identityRoutes(service), "POST", "/api/v1/auth/sessions/revoke-all",
    );
    const body: Record<string, unknown> = {};
    if (keepCurrent !== undefined) body.keepCurrent = keepCurrent;
    const result = await route.handler(authedCtx(body));
    assert.equal(result.status, 200);
    assert.deepEqual(
      result.body,
      { revokedCount: kept ? 2 : 3, keptCurrent: kept },
      `keepCurrent=${JSON.stringify(keepCurrent)}`,
    );
    // The excepted id reaches the core as the second argument itself
    // (the core's signature), present only when keeping current.
    assert.deepEqual(calls, [["acct-1", kept ? "sess-current" : undefined]]);
    if (kept) {
      assert.ok(!("clearSessionCookie" in result), "kept current: cookie untouched");
    } else {
      assert.equal(result.clearSessionCookie, true, "current died: cookie clears");
    }
    assert.ok(!("clearTrustedDeviceCookie" in result));
  }
  // A wrapped { revokedCount } core answer is read the same way.
  const wrapped = makeFakeService({
    revokeAllSessions: async () => ({ revokedCount: 4 }),
  }).service;
  const result = await findRoute(
    identityRoutes(wrapped), "POST", "/api/v1/auth/sessions/revoke-all",
  ).handler(authedCtx({ keepCurrent: true }));
  assert.deepEqual(result.body, { revokedCount: 4, keptCurrent: true });
});

test("refresh: token only from ctx, body token ignored, new token cookie-only (2.2)", async () => {
  const calls: unknown[][] = [];
  const expiresAt = isoAt(3_600_000);
  const { service } = makeFakeService({
    refreshSession: async (...args: unknown[]) => {
      calls.push(args);
      return {
        sessionId: "sess-current",
        sessionToken: "fresh-rotated-token",
        expiresAt,
        lastRotatedAt: isoAt(0),
      };
    },
  });
  const route = findRoute(
    identityRoutes(service), "POST", "/api/v1/auth/session/refresh",
  );
  const result = await route.handler(authedCtx(
    { token: "body-token-must-be-ignored", sessionToken: "also-ignored" },
    { sessionToken: "cookie-token" },
  ));
  assert.equal(result.status, 200);
  assert.deepEqual(calls, [["acct-1", "sess-current", "cookie-token"]]);
  assert.ok(!JSON.stringify(calls).includes("ignored"));
  assert.deepEqual(result.body, {
    sessionId: "sess-current",
    expiresAt,
    lastRotatedAt: isoAt(0),
  });
  assert.equal(result.setSessionToken, "fresh-rotated-token");
  assert.ok(!JSON.stringify(result.body).includes("fresh-rotated-token"));
  assert.ok(!("clearSessionCookie" in result));
  assert.ok(!("setTrustedDeviceToken" in result), "refresh issues no trusted device");
  // Max-Age is the remaining lifetime floored: never above it.
  assert.ok(
    result.sessionCookieMaxAgeSeconds !== undefined &&
      result.sessionCookieMaxAgeSeconds <= 3600 &&
      result.sessionCookieMaxAgeSeconds >= 3598,
    `Max-Age ${result.sessionCookieMaxAgeSeconds} within remaining 3600s`,
  );
});

test("refresh: malformed ctx token refused unread; body token never rescues it (2.1/2.2)", async () => {
  let refreshCalls = 0;
  const { service } = makeFakeService({
    refreshSession: async () => {
      refreshCalls++;
      throw new Error("must not be called");
    },
  });
  const route = findRoute(
    identityRoutes(service), "POST", "/api/v1/auth/session/refresh",
  );
  for (const sessionToken of [null, undefined, "", "x".repeat(513), 42]) {
    await expectBareSessionRevoked(route.handler(authedCtx(
      { token: "body-token" },
      { sessionToken: sessionToken as string | null },
    )));
  }
  assert.equal(refreshCalls, 0);
});

test("refresh: failure is bare SESSION_REVOKED with no cookie instruction (2.2)", async () => {
  // Losing a parallel refresh (or any dead token) must not clear the
  // shared cookie jar: the handler throws, so no RouteResult — and
  // therefore no clearSessionCookie — exists for the server to apply.
  const { service } = makeFakeService({
    refreshSession: async () => {
      throw new IdentityError("SESSION_REVOKED", { reason: "lost-race" });
    },
  });
  const route = findRoute(
    identityRoutes(service), "POST", "/api/v1/auth/session/refresh",
  );
  await expectBareSessionRevoked(
    route.handler(authedCtx({}, { sessionToken: "cookie-token" })),
  );
  // Under one second of life left: no zero Max-Age cookie is issued.
  const dying = makeFakeService({
    refreshSession: async () => ({
      sessionId: "sess-current",
      sessionToken: "fresh-token",
      expiresAt: new Date(Date.now() + 500).toISOString(),
      lastRotatedAt: new Date().toISOString(),
    }),
  }).service;
  await expectBareSessionRevoked(
    findRoute(identityRoutes(dying), "POST", "/api/v1/auth/session/refresh")
      .handler(authedCtx({}, { sessionToken: "cookie-token" })),
  );
  // A core-reported Max-Age larger than the remaining life is capped
  // at the remaining life; a smaller one is honoured.
  for (const [reported, low, high] of [[999_999, 3598, 3600], [120, 120, 120]] as const) {
    const capped = makeFakeService({
      refreshSession: async () => ({
        sessionId: "sess-current",
        sessionToken: "fresh-token",
        expiresAt: isoAt(3_600_000),
        lastRotatedAt: isoAt(0),
        sessionCookieMaxAgeSeconds: reported,
      }),
    }).service;
    const result = await findRoute(
      identityRoutes(capped), "POST", "/api/v1/auth/session/refresh",
    ).handler(authedCtx({}, { sessionToken: "cookie-token" }));
    assert.ok(
      result.sessionCookieMaxAgeSeconds !== undefined &&
        result.sessionCookieMaxAgeSeconds >= low &&
        result.sessionCookieMaxAgeSeconds <= high,
      `reported ${reported} -> Max-Age ${result.sessionCookieMaxAgeSeconds}`,
    );
  }
  // A result naming a different session is a contract breach, not a
  // cookie to set.
  const mismatched = makeFakeService({
    refreshSession: async () => ({
      sessionId: "sess-someone-else",
      sessionToken: "fresh-token",
      expiresAt: isoAt(3_600_000),
      lastRotatedAt: isoAt(0),
    }),
  }).service;
  await assert.rejects(
    findRoute(identityRoutes(mismatched), "POST", "/api/v1/auth/session/refresh")
      .handler(authedCtx({}, { sessionToken: "cookie-token" })),
    /contract breach/,
  );
  // A core without refreshSession fails honestly as a contract
  // breach — never a fabricated rotation, never SESSION_REVOKED.
  const noCore = makeFakeService().service;
  await assert.rejects(
    findRoute(identityRoutes(noCore), "POST", "/api/v1/auth/session/refresh")
      .handler(authedCtx({}, { sessionToken: "cookie-token" })),
    /contract breach: core provides no refreshSession/,
  );
});

test("trusted-device cookie: recovery + closure clear it, logout keeps it (2.6)", async () => {
  const { service } = makeFakeService({
    consumeRecovery: async () => ({ accountId: "acct-1" }),
    requestClosure: async () => ({ closed: true }),
    revokeSession: async () => {},
  });
  const routes = identityRoutes(service);
  const recovery = await findRoute(routes, "POST", "/api/v1/auth/recovery/consume")
    .handler(ctx({ token: "recovery-token", newPassword: "correct horse battery" }));
  assert.equal(recovery.status, 200);
  assert.equal(recovery.clearSessionCookie, true);
  assert.equal(recovery.clearTrustedDeviceCookie, true);

  const closure = await findRoute(routes, "POST", "/api/v1/identity/closure")
    .handler(authedCtx());
  assert.equal(closure.status, 200);
  assert.equal(closure.clearSessionCookie, true);
  assert.equal(closure.clearTrustedDeviceCookie, true);

  const logout = await findRoute(routes, "POST", "/api/v1/auth/logout")
    .handler(authedCtx());
  assert.equal(logout.status, 200);
  assert.deepEqual(logout.body, { loggedOut: true });
  assert.equal(logout.clearSessionCookie, true);
  assert.ok(
    !("clearTrustedDeviceCookie" in logout),
    "ordinary logout keeps the lock-exemption cookie",
  );
});
