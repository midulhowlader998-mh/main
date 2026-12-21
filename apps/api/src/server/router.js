/**
 * Tiny pattern router. Patterns are `/`-separated; `:name` captures one
 * segment, a trailing `/*` captures the rest (for function-style module
 * handlers such as rbac/support/sso, which dispatch internally).
 * No framework, no dependency. Permissions are validated against the
 * grammar in permissions.js at registration (SEC-01).
 */
import { assertValidPermission } from "./permissions.js";

export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

export function compilePattern(pattern) {
  if (typeof pattern !== "string" || !pattern.startsWith("/")) {
    throw new TypeError(`route pattern must start with "/": ${pattern}`);
  }
  const segments = pattern.split("/").filter(Boolean);
  const wildcard = segments[segments.length - 1] === "*";
  if (segments.slice(0, -1).includes("*")) {
    throw new TypeError(`"*" is only allowed as the last segment: ${pattern}`);
  }
  const paramNames = [];
  for (const seg of segments) {
    if (seg.startsWith(":")) {
      const name = seg.slice(1);
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new TypeError(`bad param name in ${pattern}`);
      if (paramNames.includes(name)) throw new TypeError(`duplicate param :${name} in ${pattern}`);
      paramNames.push(name);
    }
  }
  return { pattern, segments, wildcard, paramNames };
}

function matchSegments(compiled, pathSegments) {
  const { segments, wildcard } = compiled;
  const fixed = wildcard ? segments.slice(0, -1) : segments;
  if (wildcard ? pathSegments.length < fixed.length : pathSegments.length !== fixed.length) return null;
  const params = {};
  for (let i = 0; i < fixed.length; i++) {
    const seg = fixed[i];
    if (seg.startsWith(":")) params[seg.slice(1)] = safeDecode(pathSegments[i]);
    else if (seg !== pathSegments[i]) return null;
  }
  if (wildcard) params["*"] = pathSegments.slice(fixed.length).map(safeDecode).join("/");
  return params;
}

function safeDecode(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

export class Router {
  #routes = [];

  /**
   * Validate a route without mounting it, so multi-route registration
   * (registry.js) can check every route before mounting any — a bad
   * permission on route 5 must not leave routes 1-4 live.
   */
  validate({ method, pattern, permission, handler }) {
    const m = String(method ?? "").toUpperCase();
    if (!HTTP_METHODS.includes(m)) throw new TypeError(`unsupported method: ${method}`);
    if (typeof handler !== "function") throw new TypeError(`handler must be a function: ${m} ${pattern}`);
    // Architecture 04 rule 6 + SEC-01: permission declared AND in the
    // known grammar (public / public:signature-verified /
    // authenticated / dotted code). "admin", "public:whatever", "*"
    // and friends are refused here, at startup.
    assertValidPermission(permission, `${m} ${pattern}`);
    compilePattern(pattern);
    return m;
  }

  add({ method, pattern, permission, module: moduleName, handler, opsDetail = false, bodyLimitBytes = null, rawBody = false }) {
    const m = this.validate({ method, pattern, permission, handler });
    if (typeof opsDetail !== "boolean") throw new TypeError(`opsDetail must be boolean: ${m} ${pattern}`);
    // opsDetail only ever widens a PUBLIC route's answer for a verified
    // ops caller (SEC-19 health detail); on a gated route it is a bug.
    if (opsDetail && permission !== "public") {
      throw new TypeError(`opsDetail is only allowed on public routes: ${m} ${pattern}`);
    }
    if (bodyLimitBytes !== null &&
        (!Number.isInteger(bodyLimitBytes) || bodyLimitBytes < 1 ||
         bodyLimitBytes > 16 * 1024 * 1024)) {
      throw new TypeError(`bodyLimitBytes must be an integer 1..16MiB: ${method} ${pattern}`);
    }
    const compiled = compilePattern(pattern);
    const dupe = this.#routes.find((r) => r.method === m && r.pattern === pattern);
    if (dupe) throw new Error(`duplicate route ${m} ${pattern} (already registered by "${dupe.module}")`);
    // rawBody routes (steps 116-120 signed webhooks): app.js must hand
    // the handler the exact bytes received and never JSON-parse first —
    // signature proof is over the raw body, parse happens after verify.
    // Only signature-verified routes may declare it: a session route
    // skipping JSON validation would be a parsing-differential hole.
    if (typeof rawBody !== "boolean") {
      throw new TypeError(`rawBody must be boolean: ${m} ${pattern}`);
    }
    if (rawBody && permission !== "public:signature-verified") {
      throw new TypeError(
        `rawBody is only allowed on public:signature-verified routes: ${m} ${pattern}`);
    }
    const route = { method: m, pattern, permission, module: moduleName ?? "server", handler, compiled, opsDetail, bodyLimitBytes, rawBody };
    this.#routes.push(route);
    return route;
  }

  /**
   * Returns { route, params } on a match, { allowedMethods } when the
   * path exists under other methods (405), or null (404).
   * HEAD falls back to the GET handler; the server strips the body.
   */
  match(method, pathname) {
    const pathSegments = String(pathname).split("/").filter(Boolean);
    const wanted = method === "HEAD" ? ["HEAD", "GET"] : [method];
    const allowed = new Set();
    for (const route of this.#routes) {
      const params = matchSegments(route.compiled, pathSegments);
      if (!params) continue;
      if (wanted.includes(route.method)) return { route, params };
      allowed.add(route.method);
    }
    if (allowed.size > 0) {
      if (allowed.has("GET")) allowed.add("HEAD");
      return { allowedMethods: [...allowed].sort() };
    }
    return null;
  }

  list() {
    return this.#routes.map(({ method, pattern, permission, module }) => ({ method, path: pattern, permission, module }));
  }

  get size() { return this.#routes.length; }
}
