# API server (Wave 8, Dev1)

Zero-dependency `node:http` wiring layer for `apps/api/src/modules/*`.
Run: `node server.js` (env: `PORT` default 4000, `HOST` default
127.0.0.1, `CORS_ORIGINS` comma-separated allowlist). Test: `npm test`.

## Honest state — read before trusting anything

- **No domain module is wired.** The registry discovers all 39 modules
  and attempts to import each one: 37 load, **identity and tenant fail**
  (their `.ts` files import `./errors.js` specifiers Node cannot
  resolve to `.ts`). Loading code is not wiring — no service instance
  is constructed and no module route is mounted yet.
- **Auth is a stub that authenticates nobody.** No credentials → 401;
  credentials presented → 501 `AUTH_NOT_CONFIGURED` (they cannot be
  verified); login/register/logout → 501, no cookie/token/account.
  Spoofable headers (`x-user-id`, …) are ignored.
- Therefore **`GET /health/ready` answers 503** with the exact failing
  checks. It turns 200 only when a real `authVerifier` is injected,
  every module loads, and ≥1 module is wired (proven in tests).

## Routes (built-in only)

| Route | Permission | Notes |
|---|---|---|
| `GET /` | public | service info + honest wiring state |
| `GET /api/v1` | public | route index with declared permissions |
| `GET /health` | public | liveness only |
| `GET /health/ready` | public | 200/503 readiness with checks |
| `GET /health/modules?limit&offset` | public | paginated module state |
| `POST /api/v1/auth/login\|register\|logout` | public | 501 stub |
| `GET /api/v1/auth/me`, `GET /api/v1/me` | authenticated | 401/501 until real auth |

Envelope (architecture 04): `{ data, requestId }` on success;
`{ error: { code, message: { en, bn }, details? }, requestId }` on
error. JSON bodies only, 1 MB cap, security headers, CORS allowlist
only (no wildcard), 404/405(+`Allow`) handled, handler 5xx internals
never leaked.

## Wiring a module (next waves)

```js
import { createApp } from "./index.js";
const app = await createApp({ authVerifier }); // real session verifier
// Route-table modules (identity/tenant/billing/community shape):
app.registry.registerModule({ name: "billing", routes: billingRoutes(service) });
// Function-style modules (rbac/sso/support shape):
app.registry.registerHandlerModule({
  name: "rbac", prefix: "/api/v1/rbac", permission: "authenticated",
  handle: createRbacRoutes(service),
});
await app.start(4000, "127.0.0.1");
```

Registration enforces `/api/v1/` paths, a declared permission on every
route, and no duplicate `method + path`; it is atomic. Non-public
routes pass the auth gate before the handler runs; handlers receive
`{ method, path, params, query, body, rawBody, headers, requestId,
accountId }` and return `{ status, body }`.

Not done / not claimed: service construction + DB for any module,
session issuance/verification, CSRF, rate limiting, TLS, idempotency
keys, graceful drain beyond `close()`. Those belong to the waves that
wire identity/tenant and the first domain modules.
