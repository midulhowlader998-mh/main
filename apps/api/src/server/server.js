/**
 * HTTP server wiring (node:http, zero dependencies).
 *
 * createApp() builds the router + registry + auth stub and returns a
 * request handler plus start()/close(); nothing listens until start()
 * is called, so tests bind an ephemeral port and prove real flows
 * over real HTTP.
 *
 * Honest state at Wave 8: built-in health/auth-stub/index routes only.
 * No domain module is wired (see registry.js) and auth cannot issue
 * or verify sessions (see auth.js). /health/ready therefore answers
 * 503 until those are real — that is the truth, not a bug.
 */
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { Router } from "./router.js";
import { ModuleRegistry, discoverModules, loadModules, DEFAULT_MODULES_DIR } from "./registry.js";
import { createAuthStub, authRoutes } from "./auth.js";
import { healthRoutes } from "./health.js";
import { errorBody, httpError, okBody, toHttpError } from "./errors.js";

export const SERVICE_NAME = "main-api";
export const DEFAULT_BODY_LIMIT_BYTES = 1_000_000;

function sendJson(res, status, payload, { head = false, extraHeaders = {} } = {}) {
  const text = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "cache-control": "no-store",
    ...extraHeaders,
  });
  res.end(head ? undefined : text);
}

async function readBody(req, limitBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limitBytes) throw httpError.payloadTooLarge(limitBytes);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function createApp({
  modulesDir = DEFAULT_MODULES_DIR,
  loadModuleCode = true,
  authVerifier = null,
  corsOrigins = [],
  bodyLimitBytes = DEFAULT_BODY_LIMIT_BYTES,
  logger = null,
} = {}) {
  const startedAt = Date.now();
  const router = new Router();
  const registry = new ModuleRegistry(router);
  const auth = createAuthStub({ verifier: authVerifier });

  const discovered = await discoverModules(modulesDir);
  if (loadModuleCode) await loadModules(discovered, modulesDir);
  registry.seed(discovered);

  const builtins = [
    {
      method: "GET",
      path: "/",
      permission: "public",
      handler: async () => ({
        status: 200,
        body: {
          service: SERVICE_NAME,
          api: "/api/v1",
          health: "/health",
          readiness: "/health/ready",
          modules: "/health/modules",
          authConfigured: auth.configured,
          wiredModules: registry.summary().wired,
        },
      }),
    },
    {
      method: "GET",
      path: "/api/v1",
      permission: "public",
      handler: async () => ({
        status: 200,
        body: { routes: router.list(), pagination: { total: router.size } },
      }),
    },
    ...healthRoutes({ registry, auth, startedAt, service: SERVICE_NAME }),
    ...authRoutes(auth),
  ];
  for (const route of builtins) {
    router.add({ method: route.method, pattern: route.path, permission: route.permission, module: "server", handler: route.handler });
  }

  const corsAllow = new Set(corsOrigins);

  async function handle(req, res) {
    const requestId = randomUUID();
    const head = req.method === "HEAD";
    const corsHeaders = {};
    const origin = req.headers.origin;
    if (origin && corsAllow.has(origin)) {
      corsHeaders["access-control-allow-origin"] = origin;
      corsHeaders["vary"] = "Origin";
    }
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
      const query = Object.fromEntries(url.searchParams);

      if (req.method === "OPTIONS") {
        const match = router.match("GET", pathname) ?? router.match("POST", pathname);
        const headers = { ...corsHeaders };
        if (origin && corsAllow.has(origin)) {
          headers["access-control-allow-methods"] = "GET, POST, PUT, PATCH, DELETE, OPTIONS";
          headers["access-control-allow-headers"] = "content-type, authorization";
        }
        res.writeHead(match ? 204 : 404, { "x-content-type-options": "nosniff", ...headers });
        res.end();
        return;
      }

      const match = router.match(req.method, pathname);
      if (!match) throw httpError.notFound(pathname);
      if (match.allowedMethods) {
        const err = httpError.methodNotAllowed(req.method, match.allowedMethods);
        sendJson(res, 405, errorBody(err, requestId), {
          head,
          extraHeaders: { allow: match.allowedMethods.join(", "), "x-request-id": requestId, ...corsHeaders },
        });
        return;
      }
      const { route, params } = match;

      // Auth gate: every non-public route needs a verified session.
      // With the stub this always throws 401/501 — by design.
      let accountId;
      if (route.permission !== "public") {
        accountId = (await auth.requireAuth(req.headers)).accountId;
      }

      let body = {};
      let rawBody = "";
      if (!["GET", "HEAD", "DELETE"].includes(req.method)) {
        rawBody = await readBody(req, bodyLimitBytes);
        if (rawBody.trim() !== "") {
          const type = String(req.headers["content-type"] ?? "");
          if (!type.toLowerCase().includes("application/json")) throw httpError.unsupportedMediaType();
          try { body = JSON.parse(rawBody); } catch { throw httpError.invalidJson(); }
          if (body === null || typeof body !== "object" || Array.isArray(body)) {
            throw httpError.badRequest("request body must be a JSON object", "অনুরোধের বডি JSON অবজেক্ট হতে হবে");
          }
        }
      } else if (req.method === "DELETE") {
        rawBody = await readBody(req, bodyLimitBytes);
        if (rawBody.trim() !== "") {
          try { body = JSON.parse(rawBody); } catch { throw httpError.invalidJson(); }
        }
      }

      const result = await route.handler({
        method: req.method,
        path: pathname,
        params,
        query,
        body,
        rawBody,
        headers: req.headers,
        requestId,
        accountId,
      });
      const status = result && Number.isInteger(result.status) ? result.status : 200;
      const data = result && "body" in result ? result.body : result ?? null;
      sendJson(res, status, okBody(data, requestId), { head, extraHeaders: { "x-request-id": requestId, ...corsHeaders } });
    } catch (err) {
      const httpErr = toHttpError(err);
      if (httpErr.status >= 500 && httpErr.code === "INTERNAL" && logger) {
        logger.error?.(`[${requestId}]`, err);
      }
      if (!res.headersSent) {
        sendJson(res, httpErr.status, errorBody(httpErr, requestId), {
          head,
          extraHeaders: { "x-request-id": requestId, ...corsHeaders },
        });
      } else {
        res.end();
      }
    }
  }

  const server = createServer((req, res) => { void handle(req, res); });
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;

  return {
    server,
    router,
    registry,
    auth,
    handle,
    /** Listen; resolves with the bound address. Port 0 = ephemeral (tests). */
    start(port = 0, host = "127.0.0.1") {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
          server.removeListener("error", reject);
          resolve(server.address());
        });
      });
    },
    close() {
      return new Promise((resolve) => {
        if (!server.listening) return resolve();
        server.closeAllConnections?.();
        server.close(() => resolve());
      });
    },
  };
}

export function configFromEnv(env = process.env) {
  const port = Number.parseInt(env.PORT ?? "4000", 10);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`invalid PORT: ${env.PORT}`);
  }
  return {
    port,
    host: env.HOST ?? "127.0.0.1",
    corsOrigins: (env.CORS_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const config = configFromEnv();
  const app = await createApp({ corsOrigins: config.corsOrigins, logger: console });
  const address = await app.start(config.port, config.host);
  const summary = app.registry.summary();
  console.log(`${SERVICE_NAME} listening on http://${address.address}:${address.port}`);
  console.log(`modules: ${summary.loaded}/${summary.discovered} loaded, load-failed: [${summary.loadFailed.join(", ")}], wired: [${summary.wired.join(", ")}]`);
  console.log(`auth configured: ${app.auth.configured} (stub — /health/ready will answer 503 until auth + wiring are real)`);
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, async () => { await app.close(); process.exit(0); });
  }
}
