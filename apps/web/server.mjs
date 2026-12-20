/** Tiny preview server (no dependencies). SEC-18 hardened:
 *  - binds 127.0.0.1 by default (HOST env overrides explicitly; the
 *    /api proxy rewrites Origin, which is only safe on loopback)
 *  - serves dist/ ONLY — never the source tree. No dist build means
 *    an honest 503 telling you to build, not a silent source leak
 *    (`npm start` builds first)
 *  - realpath containment: a symlink inside dist/ pointing outside
 *    is refused, dotfiles are refused, path traversal is refused
 *  - GET/HEAD only for static files; security headers on everything
 *  - proxies /api/* and /health/* to the API server so auth/dashboard
 *    screens work same-origin in development (session + CSRF cookies
 *    stay first-party). API unreachable -> honest 502 envelope.
 * Env: PORT (4173), HOST (127.0.0.1), API_ORIGIN
 * (http://127.0.0.1:4000; "off" disables the proxy). Production
 * should serve web and API same-origin behind one host, or set the
 * main-api-base meta tag and allowlist the web origin in CORS_ORIGINS. */
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, extname, join, normalize, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml" };
// Hop-by-hop headers must not be forwarded either way.
const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "host", "content-length"]);

export const SECURITY_HEADERS = Object.freeze({
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data: https:; font-src 'self' data:; connect-src 'self' https:; " +
    "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  // SEC-32: honored only over https (ignored on http/localhost), so a
  // TLS-terminating deployment gets HSTS without extra config.
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "cache-control": "no-store",
});

export function proxyApi(req, res, apiOrigin) {
  let target;
  try {
    target = new URL(req.url, apiOrigin);
  } catch {
    return sendProxyError(res);
  }
  const headers = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (!HOP_BY_HOP.has(name.toLowerCase())) headers[name] = value;
  }
  // The API's CSRF/Origin check compares Origin with its own Host; through
  // this same-origin proxy the browser's Origin is the web origin, so
  // present the API origin — the request really is first-party here.
  if (headers.origin) headers.origin = new URL(apiOrigin).origin;
  const send = target.protocol === "https:" ? httpsRequest : httpRequest;
  const upstream = send(target, { method: req.method, headers }, (up) => {
    const outHeaders = { ...SECURITY_HEADERS };
    for (const [name, value] of Object.entries(up.headers)) {
      if (!HOP_BY_HOP.has(name.toLowerCase())) outHeaders[name] = value;
    }
    res.writeHead(up.statusCode ?? 502, outHeaders);
    up.pipe(res);
  });
  upstream.on("error", () => sendProxyError(res));
  req.pipe(upstream);
}

function sendProxyError(res) {
  if (res.headersSent) { res.end(); return; }
  res.writeHead(502, { "content-type": "application/json; charset=utf-8", ...SECURITY_HEADERS }).end(JSON.stringify({
    error: {
      code: "API_UNREACHABLE",
      message: {
        en: "The API server cannot be reached from the web server. Start the API and try again.",
        bn: "ওয়েব সার্ভার থেকে API সার্ভারে পৌঁছানো যাচ্ছে না। API চালু করে আবার চেষ্টা করুন।",
      },
    },
    requestId: null,
  }));
}

function sendText(req, res, status, text, extra = {}) {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8", ...SECURITY_HEADERS, ...extra })
    .end(req.method === "HEAD" ? undefined : text);
}

export async function createWebServer({
  apiOrigin = process.env.API_ORIGIN ?? "http://127.0.0.1:4000",
  rootDir = root,
} = {}) {
  const dist = join(rootDir, "dist");
  // dist only (SEC-18): resolve its real path once; absence is a 503
  // at request time, never a fallback to serving the source tree.
  const distReal = await realpath(dist).catch(() => null);
  const built = distReal !== null &&
    await stat(join(distReal, "index.html")).then((s) => s.isFile(), () => false);
  let proxyEnabled = apiOrigin !== "off" && apiOrigin !== "";
  if (proxyEnabled) {
    try {
      const u = new URL(apiOrigin);
      if (!["http:", "https:"].includes(u.protocol) || u.username || u.password) proxyEnabled = false;
    } catch { proxyEnabled = false; }
  }
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      if (proxyEnabled && (url.pathname === "/api" || url.pathname.startsWith("/api/")
          || url.pathname === "/health" || url.pathname.startsWith("/health/"))) {
        proxyApi(req, res, apiOrigin);
        return;
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        sendText(req, res, 405, "method not allowed", { allow: "GET, HEAD" });
        return;
      }
      if (!built) {
        sendText(req, res, 503, "web build missing: run `npm run build` (dist/ is served, never the source tree)");
        return;
      }
      let pathname;
      try { pathname = decodeURIComponent(url.pathname); } catch { sendText(req, res, 400, "bad path"); return; }
      const rel = normalize(pathname).replace(/^(\\.\\.[/\\\\])+/, "");
      const segments = rel.split(sep).filter((s) => s !== "" && s !== ".");
      if (segments.some((s) => s.startsWith("."))) { sendText(req, res, 404, "not found"); return; }
      const candidate = segments.length === 0 ? join(distReal, "index.html") : join(distReal, ...segments);
      // Realpath containment: symlinks escaping dist/ are refused even
      // though the lexical path is inside it.
      const file = await realpath(candidate).catch(() => null);
      if (file === null || (file !== distReal && !file.startsWith(distReal + sep))) {
        sendText(req, res, 404, "not found");
        return;
      }
      const info = await stat(file).catch(() => null);
      if (!info?.isFile()) { sendText(req, res, 404, "not found"); return; }
      const body = req.method === "HEAD" ? null : await readFile(file);
      res.writeHead(200, {
        "content-type": MIME[extname(file)] ?? "application/octet-stream",
        "content-length": info.size,
        ...SECURITY_HEADERS,
      }).end(body ?? undefined);
    } catch { sendText(req, res, 404, "not found"); }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 4173);
  const host = process.env.HOST ?? "127.0.0.1";
  const server = await createWebServer();
  server.listen(port, host, () => console.log(
    `web preview: http://${host}:${port} (/api proxied to ${process.env.API_ORIGIN ?? "http://127.0.0.1:4000"})`));
}
