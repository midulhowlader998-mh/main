/**
 * Tiny pattern router. Patterns are `/`-separated; `:name` captures one
 * segment, a trailing `/*` captures the rest (for function-style module
 * handlers such as rbac/support/sso, which dispatch internally).
 * No framework, no dependency.
 */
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

  add({ method, pattern, permission, module: moduleName, handler }) {
    const m = String(method ?? "").toUpperCase();
    if (!HTTP_METHODS.includes(m)) throw new TypeError(`unsupported method: ${method}`);
    if (typeof handler !== "function") throw new TypeError(`handler must be a function: ${m} ${pattern}`);
    // Architecture 04 rule 6: no endpoint without a declared permission.
    if (typeof permission !== "string" || permission.trim() === "") {
      throw new TypeError(`permission must be declared for ${m} ${pattern}`);
    }
    const compiled = compilePattern(pattern);
    const dupe = this.#routes.find((r) => r.method === m && r.pattern === pattern);
    if (dupe) throw new Error(`duplicate route ${m} ${pattern} (already registered by "${dupe.module}")`);
    const route = { method: m, pattern, permission, module: moduleName ?? "server", handler, compiled };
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
