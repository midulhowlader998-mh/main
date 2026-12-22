// ধাপ ৫৬৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশন থেকে; চাবি-পথে ভাড়াটে
// হোস্টের দেওয়া প্রসঙ্গ থেকে, দেহ থেকে কখনো নয়।
import { errorMessages } from "./errors.js";
import { commandHelp } from "./commands.js";
import { cliScreen, cliErrorScreen } from "./screen.js";
export const CLI_ROUTES = Object.freeze([
  "GET /api/developer/cli/commands",
  "POST /api/developer/cli/auth/device",
  "POST /api/developer/cli/auth/device/approve",
  "POST /api/developer/cli/auth/device/deny",
  "POST /api/developer/cli/auth/device/poll",
  "GET /api/developer/cli/whoami",
  "POST /api/developer/cli/run",
  "POST /api/developer/cli/keys",
  "GET /api/developer/cli/keys",
  "POST /api/developer/cli/keys/:id/revoke",
  "POST /api/developer/cli/profiles",
  "GET /api/developer/cli/profiles",
  "POST /api/developer/cli/profiles/:name/delete",
  "GET /api/developer/cli/projects",
  "GET /api/developer/cli/packages",
  "POST /api/developer/cli/submissions",
  "GET /api/developer/cli/submissions/:id",
  "POST /api/developer/cli/submissions/:id/withdraw",
  "GET /api/developer/cli/screen",
  "GET /api/developer/cli/usage",
  "GET /api/admin/developer/cli/audit",
  "GET /api/admin/developer/cli/stats",
]);
export function createCliRoutes(service) {
  return async function handle({ method, path, actor = {}, headers = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null, actorId: actor.actorId ?? null,
      role: actor.role ?? "developer" };
    const bearer = /^Bearer\s+(.+)$/i.exec(headers.authorization ?? headers.Authorization ?? "");
    const rawKey = bearer ? bearer[1].trim() : null;
    const authFor = (scope, command) =>
      service.authenticate(rawKey, { tenantId: a.tenantId, scope, command });
    try {
      if (method === "GET" && clean === "/api/developer/cli/commands")
        return { status: 200, body: commandHelp(query.command ?? null, locale) };
      if (method === "POST" && clean === "/api/developer/cli/auth/device")
        return { status: 201, body: service.startDeviceAuth(a.tenantId, body) };
      if (method === "POST" && clean === "/api/developer/cli/auth/device/approve")
        return { status: 200, body: service.approveDevice(a, body?.userCode) };
      if (method === "POST" && clean === "/api/developer/cli/auth/device/deny")
        return { status: 200, body: service.denyDevice(a, body?.userCode) };
      if (method === "POST" && clean === "/api/developer/cli/auth/device/poll")
        return { status: 200, body: service.pollDevice(a.tenantId, body?.deviceCode) };
      if (method === "GET" && clean === "/api/developer/cli/whoami")
        return { status: 200, body: service.whoami(rawKey, a.tenantId) };
      if (method === "POST" && clean === "/api/developer/cli/run") {
        const result = await service.runCommand(rawKey, a.tenantId,
          { command: body?.command, args: body?.args ?? {},
            locale: body?.locale ?? locale, format: body?.format ?? "text",
            dryRun: body?.dryRun === true, confirm: body?.confirm ?? null });
        const status = result.ok ? 200
          : result.exitCode === 3 ? 403 : result.exitCode === 4 ? 404
          : result.exitCode === 5 ? 409 : result.exitCode === 6 ? 429
          : result.exitCode === 7 ? 503 : 400;
        return { status, body: result };
      }
      if (method === "POST" && clean === "/api/developer/cli/keys")
        return { status: 201, body: service.createKey(a, body) };
      if (method === "GET" && clean === "/api/developer/cli/keys")
        return { status: 200, body: service.listKeys(a) };
      if (method === "POST" && clean === "/api/developer/cli/profiles")
        return { status: 201, body: service.setProfile(authFor("config.write", "profile.set"), body) };
      if (method === "GET" && clean === "/api/developer/cli/profiles")
        return { status: 200, body: service.listProfiles(authFor("config.read", "profile.list")) };
      if (method === "GET" && clean === "/api/developer/cli/projects")
        return { status: 200, body: service.listProjects(authFor("project.read", "project.list")) };
      if (method === "GET" && clean === "/api/developer/cli/packages")
        return { status: 200, body: service.listPackages(authFor("project.read", "package.list")) };
      if (method === "POST" && clean === "/api/developer/cli/submissions")
        return { status: 201, body: await service.createSubmission(
          authFor("submission.create", "submission.create"), body) };
      if (method === "GET" && clean === "/api/developer/cli/screen") {
        const mine = a.role === "developer" || a.role === "super_admin";
        const auth = mine ? { tenantId: a.tenantId, developerId: a.actorId } : null;
        return { status: 200, body: { screen: cliScreen({
          keys: mine ? service.listKeys(a).keys : [],
          projects: a.role === "developer" ? service.listProjects(auth).projects : [],
          packages: a.role === "developer" ? service.listPackages(auth).packages : [],
          profiles: a.role === "developer" ? service.listProfiles(auth).profiles : [],
          role: a.role,
          submissionPortBound: Boolean(service.submissionPort),
          previewPortBound: Boolean(service.previewProvider) }, locale) } };
      }
      if (method === "GET" && clean === "/api/developer/cli/usage")
        return { status: 200, body: service.usageFor(a) };
      if (method === "GET" && clean === "/api/admin/developer/cli/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/developer/cli/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(/^\/api\/developer\/cli\/keys\/([^/]+)\/revoke$/);
      if (method === "POST" && m)
        return { status: 200, body: service.revokeKey(a, decodeURIComponent(m[1]),
          { confirm: body?.confirm ?? null, dryRun: body?.dryRun === true }) };
      m = clean.match(/^\/api\/developer\/cli\/profiles\/([^/]+)\/delete$/);
      if (method === "POST" && m)
        return { status: 200, body: service.deleteProfile(
          authFor("config.write", "profile.delete"), decodeURIComponent(m[1]),
          { confirm: body?.confirm ?? null, dryRun: body?.dryRun === true }) };
      m = clean.match(/^\/api\/developer\/cli\/submissions\/([^/]+)\/withdraw$/);
      if (method === "POST" && m)
        return { status: 200, body: await service.withdrawSubmission(
          authFor("submission.withdraw", "submission.withdraw"), decodeURIComponent(m[1]),
          { confirm: body?.confirm ?? null, dryRun: body?.dryRun === true }) };
      m = clean.match(/^\/api\/developer\/cli\/submissions\/([^/]+)$/);
      if (method === "GET" && m)
        return { status: 200, body: await service.submissionStatus(
          authFor("submission.read", "submission.status"), decodeURIComponent(m[1])) };
      const known = clean.startsWith("/api/developer/cli") || clean.startsWith("/api/admin/developer/cli");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) }, screen: cliErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: cliErrorScreen(code, locale) } };
    }
  };
}
