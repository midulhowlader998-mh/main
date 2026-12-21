/**
 * Module registry — discovery and wiring, reported honestly.
 *
 * Three different states, never conflated:
 *  - discovered : a directory exists under ../modules with an index file
 *  - loaded     : its index module actually imports without error
 *                 (failures keep the real error code/message)
 *  - wired      : routes were explicitly registered here with a real
 *                 service instance behind them (registerModule /
 *                 registerHandlerModule). Loading code is NOT wiring:
 *                 no service is constructed and no route is mounted
 *                 just because a module imports cleanly.
 *
 * As of Wave 8 nothing is wired yet and identity/tenant fail to load
 * (their .ts files import "./errors.js" specifiers Node cannot resolve
 * to .ts). /health/modules and /health/ready say exactly that.
 */
import { readdir, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const DEFAULT_MODULES_DIR = fileURLToPath(new URL("../modules/", import.meta.url));

const NAME_RE = /^[a-z][a-z0-9-]*$/;

async function isDirectory(p) {
  try { return (await stat(p)).isDirectory(); } catch { return false; }
}

/** Scan the modules directory. Pure filesystem facts, no importing. */
export async function discoverModules(modulesDir = DEFAULT_MODULES_DIR) {
  let entries;
  try {
    entries = await readdir(modulesDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const found = [];
  for (const entry of entries.filter((e) => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    const dir = path.join(modulesDir, entry.name);
    const indexJs = path.join(dir, "index.js");
    const indexTs = path.join(dir, "index.ts");
    const entryFile = existsSync(indexJs) ? indexJs : existsSync(indexTs) ? indexTs : null;
    found.push({
      name: entry.name,
      language: entryFile ? path.extname(entryFile).slice(1) : null,
      entry: entryFile ? path.basename(entryFile) : null,
      hasRoutesFile: existsSync(path.join(dir, "routes.js")) || existsSync(path.join(dir, "routes.ts")),
      hasMigrations: await isDirectory(path.join(dir, "migrations")),
      status: entryFile ? "discovered" : "no-entry",
      exports: null,
      loadError: null,
      wired: false,
      routes: 0,
    });
  }
  return found;
}

/**
 * Attempt to import every discovered module and record the outcome.
 * A module that throws on import is reported as "load-failed" with the
 * real error — never silently dropped, never marked healthy.
 */
export async function loadModules(modules, modulesDir = DEFAULT_MODULES_DIR) {
  for (const mod of modules) {
    if (!mod.entry) continue;
    try {
      const ns = await import(pathToFileURL(path.join(modulesDir, mod.name, mod.entry)).href);
      mod.status = "loaded";
      mod.exports = Object.keys(ns).length;
      mod.loadError = null;
    } catch (err) {
      mod.status = "load-failed";
      mod.exports = null;
      mod.loadError = {
        code: typeof err?.code === "string" ? err.code : "LOAD_ERROR",
        message: String(err?.message ?? err).slice(0, 300),
      };
    }
  }
  return modules;
}

export class ModuleRegistry {
  #modules = new Map(); // name -> record (discovered/loaded/wired state)
  #router;

  constructor(router) {
    this.#router = router;
  }

  /** Seed the registry with discovery (+ optional load) results. */
  seed(records) {
    for (const record of records) this.#modules.set(record.name, { ...record });
    return this;
  }

  #recordFor(name) {
    if (typeof name !== "string" || !NAME_RE.test(name)) {
      throw new TypeError(`module name must be a lowercase slug: ${name}`);
    }
    let record = this.#modules.get(name);
    if (!record) {
      record = {
        name, language: null, entry: null, hasRoutesFile: false, hasMigrations: false,
        status: "registered-only", exports: null, loadError: null, wired: false, routes: 0,
      };
      this.#modules.set(name, record);
    }
    return record;
  }

  /**
   * Wire a route-table module (identity/tenant/billing/community shape):
   * routes = [{ method, path, permission, handler(ctx) -> {status, body} }]
   * Paths must live under /api/v1/ (architecture 04 rule 1) and every
   * route must declare a permission (rule 6). Registration is atomic:
   * if any route is invalid or duplicated, none are mounted.
   */
  registerModule({ name, routes } = {}) {
    const record = this.#recordFor(name);
    if (!Array.isArray(routes) || routes.length === 0) {
      throw new TypeError(`module "${name}" must provide a non-empty routes array`);
    }
    const staged = routes.map((r) => {
      const pattern = r?.path ?? r?.pattern;
      if (typeof pattern !== "string" || !pattern.startsWith("/api/v1/")) {
        throw new TypeError(`module "${name}" route path must start with /api/v1/: ${pattern}`);
      }
      return { method: r.method, pattern, permission: r.permission, module: name, handler: r.handler, bodyLimitBytes: r.bodyLimitBytes ?? null, rawBody: r.rawBody === true };
    });
    // Validate EVERYTHING (method, permission grammar, pattern,
    // duplicates) before mounting any — truly atomic (SEC-20): a bad
    // permission on the last route leaves nothing mounted.
    const seen = new Set(this.#router.list().map((r) => `${r.method} ${r.path}`));
    for (const r of staged) {
      this.#router.validate(r);
      const key = `${String(r.method).toUpperCase()} ${r.pattern}`;
      if (seen.has(key)) throw new Error(`duplicate route ${key} (module "${name}")`);
      seen.add(key);
    }
    for (const r of staged) this.#router.add(r);
    record.wired = true;
    record.routes += staged.length;
    // Wiring proves the code loaded (the caller imported it); a
    // merely-discovered module stays "discovered" (SEC-20).
    if (record.status === "registered-only" || record.status === "discovered") {
      record.status = "loaded";
    }
    return record;
  }

  /**
   * Wire a function-style module (rbac/sso/support shape):
   * handle({ method, path, actorId, tenantId, permissions, actor, body,
   *          query, headers, requestId }) -> { status, body }
   * Mounted under `prefix` (e.g. /api/v1/rbac/*); the module receives
   * the path with the /api/v1 prefix stripped, matching how those
   * handlers already parse segments. actorId/tenantId/permissions come
   * only from the verified session (null/[] on public routes).
   *
   * `permission` is one permission for every method, or a per-method
   * map { GET: "tenant.rbac.read", POST: "tenant.rbac.assign",
   * default: "authenticated" } — a read permission must not silently
   * cover DELETE. Every method must resolve to a valid permission.
   * Registration is atomic, same as registerModule.
   */
  registerHandlerModule({ name, prefix, permission, handle } = {}) {
    const record = this.#recordFor(name);
    if (typeof prefix !== "string" || !prefix.startsWith("/api/v1/") || prefix.endsWith("/")) {
      throw new TypeError(`handler module "${name}" prefix must look like /api/v1/<name>: ${prefix}`);
    }
    if (typeof handle !== "function") throw new TypeError(`handler module "${name}" needs a handle function`);
    const handler = async (ctx) => {
      const sub = ctx.params["*"] ? `/${ctx.params["*"]}` : "";
      const result = await handle({
        method: ctx.method,
        path: `${prefix.replace(/^\/api\/v1/, "")}${sub}`,
        actorId: ctx.accountId ?? null,
        tenantId: ctx.tenantId ?? null,
        permissions: ctx.permissions ?? [],
        actor: ctx.actor ?? null,
        body: ctx.body ?? {},
        query: ctx.query ?? {},
        headers: ctx.headers ?? {},
        requestId: ctx.requestId,
      });
      if (!result || !Number.isInteger(result.status)) {
        throw new Error(`handler module "${name}" returned no status`);
      }
      // Pass session-cookie directives through: identity-shaped
      // handlers set/clear the cookie via these fields (SEC-04).
      const out = { status: result.status, body: result.body ?? null };
      if (result.setSessionToken !== undefined) out.setSessionToken = result.setSessionToken;
      if (result.sessionCookieMaxAgeSeconds !== undefined) out.sessionCookieMaxAgeSeconds = result.sessionCookieMaxAgeSeconds;
      if (result.clearSessionCookie !== undefined) out.clearSessionCookie = result.clearSessionCookie;
      if (result.setCsrfToken !== undefined) out.setCsrfToken = result.setCsrfToken;
      if (result.csrfCookieMaxAgeSeconds !== undefined) out.csrfCookieMaxAgeSeconds = result.csrfCookieMaxAgeSeconds;
      return out;
    };
    const methods = ["GET", "POST", "PUT", "PATCH", "DELETE"];
    const staged = methods.map((method) => ({
      method,
      pattern: `${prefix}/*`,
      permission: typeof permission === "string" ? permission : permission?.[method] ?? permission?.default,
      module: name,
      handler,
    }));
    const seen = new Set(this.#router.list().map((r) => `${r.method} ${r.path}`));
    for (const r of staged) {
      this.#router.validate(r);
      const key = `${r.method} ${r.pattern}`;
      if (seen.has(key)) throw new Error(`duplicate route ${key} (module "${name}")`);
      seen.add(key);
    }
    for (const r of staged) this.#router.add(r);
    record.wired = true;
    record.routes += 1;
    if (record.status === "registered-only" || record.status === "discovered") {
      record.status = "loaded";
    }
    return record;
  }

  get(name) { return this.#modules.get(name) ?? null; }

  list() {
    return [...this.#modules.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  summary() {
    const all = this.list();
    return {
      discovered: all.length,
      loaded: all.filter((m) => m.status === "loaded").length,
      // SEC-20: discovered-but-never-imported is its own honest state,
      // not silently counted as loaded or failed.
      notLoaded: all.filter((m) => m.status === "discovered").length,
      loadFailed: all.filter((m) => m.status === "load-failed").map((m) => m.name),
      noEntry: all.filter((m) => m.status === "no-entry").map((m) => m.name),
      wired: all.filter((m) => m.wired).map((m) => m.name),
      wiredRoutes: this.#router.size,
    };
  }
}
