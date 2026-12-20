import { IdentityError } from "./errors.ts";
import type { IdentityService } from "./service.ts";

/**
 * Framework-agnostic route table (architecture doc 04: /api/v1 prefix,
 * declared permission on every endpoint, machine error code + bn/en
 * message + request id). The HTTP layer wires these handlers, resolves
 * the session cookie via IdentityService.authenticate, and passes the
 * authenticated accountId in ctx. Session cookie must be httpOnly and
 * host-bound; CSRF protection is enforced by the HTTP layer on writes.
 */
export interface RouteContext {
  params: Record<string, string>;
  body: Record<string, unknown>;
  /** Set by the HTTP layer after session authentication, when required. */
  accountId: string | undefined;
  requestId: string;
}

export interface RouteResult {
  status: number;
  body: unknown;
  /** When set, the HTTP layer stores this as the httpOnly session cookie. */
  setSessionToken?: string;
  clearSessionCookie?: boolean;
}

export interface IdentityRoute {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  permission: "public" | "authenticated";
  handler: (ctx: RouteContext) => Promise<RouteResult>;
}

function requireAccount(ctx: RouteContext): string {
  if (!ctx.accountId) throw new IdentityError("SESSION_REVOKED");
  return ctx.accountId;
}

export function identityRoutes(service: IdentityService): IdentityRoute[] {
  return [
    {
      method: "POST",
      path: "/api/v1/identity/accounts",
      permission: "public",
      handler: async (ctx) => ({
        status: 201,
        body: await service.register({
          email: ctx.body.email,
          phone: ctx.body.phone,
          handle: ctx.body.handle,
          displayName: ctx.body.displayName,
          password: ctx.body.password,
          dateOfBirth: ctx.body.dateOfBirth,
          locale: ctx.body.locale,
        }),
      }),
    },
    {
      method: "GET",
      path: "/api/v1/identity/handles/:handle",
      permission: "public",
      handler: async (ctx) => ({
        status: 200,
        body: await service.checkHandleAvailable(ctx.params.handle),
      }),
    },
    {
      method: "GET",
      path: "/api/v1/identity/profiles/:handle",
      permission: "public",
      handler: async (ctx) => ({
        status: 200,
        body: await service.getPublicProfile(ctx.params.handle),
      }),
    },
    {
      method: "POST",
      path: "/api/v1/auth/login",
      permission: "public",
      handler: async (ctx) => {
        const result = await service.login(
          ctx.body.email,
          ctx.body.password,
          typeof ctx.body.deviceLabel === "string" ? ctx.body.deviceLabel : "unknown",
        );
        return {
          status: 200,
          body: { accountId: result.accountId, expiresAt: result.expiresAt },
          setSessionToken: result.sessionToken,
        };
      },
    },
    {
      method: "POST",
      path: "/api/v1/auth/recovery",
      permission: "public",
      handler: async (ctx) => ({
        status: 202,
        body: await service.requestRecovery(ctx.body.email),
      }),
    },
    {
      method: "POST",
      path: "/api/v1/auth/recovery/consume",
      permission: "public",
      handler: async (ctx) => ({
        status: 200,
        body: await service.consumeRecovery(ctx.body.token, ctx.body.newPassword),
        clearSessionCookie: true,
      }),
    },
    {
      method: "GET",
      path: "/api/v1/identity/profile",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 200,
        body: await service.getPrivateProfile(requireAccount(ctx)),
      }),
    },
    {
      method: "PATCH",
      path: "/api/v1/identity/profile",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 200,
        body: await service.updateProfile(requireAccount(ctx), ctx.body),
      }),
    },
    {
      method: "POST",
      path: "/api/v1/identity/contacts",
      permission: "authenticated",
      handler: async (ctx) => {
        const kind = ctx.body.kind === "phone" ? "phone" : "email";
        const contact = await service.addContact(requireAccount(ctx), kind, ctx.body.value);
        return {
          status: 201,
          body: { id: contact.id, kind: contact.kind, value: contact.value, verified: contact.verified },
        };
      },
    },
    {
      method: "POST",
      path: "/api/v1/identity/verifications",
      permission: "authenticated",
      handler: async (ctx) => {
        const level =
          ctx.body.level === "document" || ctx.body.level === "enhanced"
            ? ctx.body.level
            : "contact";
        return {
          status: 202,
          body: await service.requestVerification(requireAccount(ctx), level, ctx.body.evidenceRef),
        };
      },
    },
    {
      method: "GET",
      path: "/api/v1/auth/sessions",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 200,
        body: { sessions: await service.listSessions(requireAccount(ctx)) },
      }),
    },
    {
      method: "DELETE",
      path: "/api/v1/auth/sessions/:id",
      permission: "authenticated",
      handler: async (ctx) => {
        await service.revokeSession(requireAccount(ctx), ctx.params.id ?? "");
        return { status: 200, body: { revoked: true } };
      },
    },
    {
      method: "POST",
      path: "/api/v1/auth/backup-codes",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 201,
        body: { codes: await service.issueBackupCodes(requireAccount(ctx), ctx.body.password) },
      }),
    },
    {
      method: "GET",
      path: "/api/v1/identity/export",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 200,
        body: await service.exportAccountData(requireAccount(ctx)),
      }),
    },
    {
      method: "POST",
      path: "/api/v1/identity/closure",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 200,
        body: await service.requestClosure(requireAccount(ctx)),
        clearSessionCookie: true,
      }),
    },
  ];
}
