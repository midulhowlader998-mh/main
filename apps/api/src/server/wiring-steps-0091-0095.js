/**
 * Steps 91-95 — wallet ledger (ওয়ালেট খতিয়ান) shared-wiring follow-up.
 *
 * The wallet module passed QA/Security at module level
 * (docs/qa/steps-0091-0095-qa.md,
 * docs/security/steps-0091-0095-security.md; design
 * docs/architecture/steps-0091-0095-wallet-ledger-design.md).
 * What remained was mounting its two ledger routes. This module is
 * that wiring as a drop-in route table; it does not edit
 * money-wiring.js / wiring.js / OpenAPI / PROGRESS itself — the
 * coordinator mounts it there (exact instructions below).
 *
 * COORDINATOR INSTRUCTIONS (mandatory, in order):
 *  1. Construct with the SAME wallet service instance money-wiring
 *     mounted (registerMoneyModules returns it as `.wallet`) and
 *     the same rbac money-wiring received:
 *       const money = registerMoneyModules(app, { rbac, ... });
 *       const walletLedger91 = createWalletLedgerWiring({
 *         service: money.wallet,  // shared instance, never a second
 *                                 // WalletService over another store,
 *                                 // or history/reversal would see a
 *                                 // different ledger than topup/
 *                                 // transfer wrote to
 *         rbac,                   // effectivePermissions(accountId,
 *                                 // { scope, tenantId }) — the same
 *                                 // re-read money-wiring performs
 *       });
 *     Both deps are required: a missing/malformed service or rbac
 *     throws TypeError at construction (boot), never a silently
 *     ungated or empty-ledger mount.
 *  2. Mount `walletLedger91.routes` (registry registerModule, e.g.
 *     name "wallet-ledger") and add the two method+path ->
 *     permission entries to the shared permission table exactly as
 *     exported in WALLET_LEDGER_ROUTE_PERMISSIONS:
 *       GET  /api/v1/wallet/ledger-history      tenant.wallet.read
 *       POST /api/v1/wallet/ledger/:id/reverse  platform.wallet.operate
 *     Do not rename paths and do not fold these into
 *     WALLET_ROUTE_PERMISSIONS without the same gates: history is
 *     owner self-service, reversal is platform-ops only, so a
 *     tenant owner/admin can never reverse their own transaction.
 *     The handlers re-check the same dotted gate from rbac, so a
 *     registry that mounts them ungated still cannot serve a
 *     member a reversal.
 *  3. Tenant context: wallet records are tenant-scoped (ops
 *     included, exactly as money-wiring), so both routes require
 *     the session's bound tenant; a platform operator must also be
 *     bound to that tenant's context to reverse its transactions.
 *     Cross-tenant history/reversal answers the same 404 as a
 *     missing wallet/transaction (module-enforced; this layer
 *     never pre-checks existence in a way that leaks).
 *  4. Remaining coordinator work, not claimed here: OpenAPI
 *     entries, PROGRESS-BANGLA.md, wallet screen history section
 *     (bn/en labels already come from the API; mobile readability
 *     still needs a browser check), migration wallet 0005 in
 *     sequence + live PostgreSQL proof, and a real licensed
 *     provider. Until a provider exists wallets stay
 *     pending_provider and no balance/history is fabricated.
 *
 * The table is built by delegating to the module's own
 * walletLedgerRoutes handlers, so history/reversal semantics
 * (reason + idempotency key, once-only reversal, spent-money
 * refusal, strict pagination) stay the module's; this layer only
 * binds the session actor, the dotted permission gate and
 * HttpError translation, mirroring money-wiring's wallet gate
 * pattern (dotted RBAC codes -> module colon permissions).
 *
 * Actor identity is the verified session only (ctx.accountId +
 * ctx.tenantId); permissions are derived per request from rbac
 * effective permissions, never from the request. Only an
 * allowlist is forwarded to the module: query walletId/limit/
 * cursor, body reason/idempotencyKey, header idempotency-key.
 * Body/query fields naming an actor, tenant, owner, role or
 * permissions are dropped here and never reach the module, so a
 * member cannot dress up as ops. wallet:provider-callback is
 * never granted to a session (same rule as money-wiring).
 *
 * Honest limits: no provider is configured by this file and no
 * money moves through it beyond the module's own ledger rules.
 * Customers 0, revenue 0, pilot 0.
 */
import { HttpError } from "./errors.js";
import { walletLedgerRoutes } from "../modules/wallet/index.ts";

/** Every ledger route and its dotted gate; the coordinator mounts
 *  exactly these, so route-table drift is visible in one place. */
export const WALLET_LEDGER_ROUTE_PERMISSIONS = Object.freeze({
  "GET /api/v1/wallet/ledger-history": "tenant.wallet.read",
  "POST /api/v1/wallet/ledger/:id/reverse": "platform.wallet.operate",
});

/** Dotted RBAC code -> module colon permission, identical to
 *  money-wiring's WALLET_COLON so both mounts derive the same
 *  actor for the same session. */
const WALLET_COLON = {
  "tenant.wallet.read": "wallet:read",
  "tenant.wallet.write": "wallet:write",
  "platform.wallet.operate": "wallet:ops",
  "platform.wallet.points": "wallet:points",
};

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "খুঁজে পাওয়া যায়নি",
  409: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
};

/** Translate a wallet module error (code + status + messageBn)
 *  into the server HttpError. Details are allowlisted to
 *  field/reason/ids the caller already supplied: idempotency
 *  keys, payload hashes and provider refs never leave. */
export function walletLedgerWiringHttpError(err) {
  if (err instanceof HttpError) return err;
  if (err && typeof err.code === "string" && err.code &&
      Number.isInteger(err.status ?? err.statusCode)) {
    const status = err.status ?? err.statusCode;
    const details = {};
    if (err.details && typeof err.details === "object") {
      for (const key of ["field", "reason", "transactionId",
        "reversalTransactionId", "walletId"]) {
        if (typeof err.details[key] === "string")
          details[key] = err.details[key];
      }
    }
    return new HttpError(status, err.code,
      String(err.message ?? err.code),
      err.messageBn ?? BN_BY_STATUS[status] ?? BN_BY_STATUS[400],
      Object.keys(details).length ? details : undefined);
  }
  return err;
}

/** Defensive strip for response bodies: history rows are already
 *  clean and the reversal row is ops-only, but payload hashes,
 *  idempotency keys and provider refs must not ride out even if
 *  a future module view grows them. */
const STRIP_KEYS = new Set(["payloadHash", "idempotencyKey",
  "externalRef", "providerRef"]);
export function sanitizeWalletLedgerBody(value) {
  if (Array.isArray(value)) return value.map(sanitizeWalletLedgerBody);
  if (!value || typeof value !== "object") return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (STRIP_KEYS.has(k)) continue;
    out[k] = sanitizeWalletLedgerBody(v);
  }
  return out;
}

/**
 * Build the steps 91-95 wallet ledger wiring.
 * deps: { service|wallet, rbac } — both required (see header).
 * `service` must be the shared WalletService money-wiring
 * mounted; `rbac.effectivePermissions(accountId, {scope,
 * tenantId})` is re-read per request exactly as money-wiring
 * does. Returns { routes, service }.
 */
export function createWalletLedgerWiring(deps = {}) {
  const service = deps.service ?? deps.wallet ?? null;
  if (!service ||
      typeof service.getLedgerHistory !== "function" ||
      typeof service.reverseTransaction !== "function") {
    throw new TypeError(
      "createWalletLedgerWiring needs the shared wallet service " +
      "(deps.service from registerMoneyModules(...).wallet)");
  }
  const rbac = deps.rbac ?? null;
  if (!rbac || typeof rbac.effectivePermissions !== "function") {
    throw new TypeError(
      "createWalletLedgerWiring needs deps.rbac with " +
      "effectivePermissions(accountId, { scope, tenantId })");
  }

  const requireSession = (ctx) => {
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", BN_BY_STATUS[401]);
    if (!ctx.tenantId)
      throw new HttpError(403, "TENANT_CONTEXT_REQUIRED",
        "switch to a tenant context first (POST /api/v1/tenants/context)",
        "আগে প্রতিষ্ঠানের প্রসঙ্গ বেছে নিতে হবে");
  };

  // Session actor + dotted gate, mirroring money-wiring: colon
  // permissions derive from RBAC effective permissions only.
  const actorFor = async (ctx, gate) => {
    requireSession(ctx);
    const dotted = [
      ...(await rbac.effectivePermissions(ctx.accountId,
        { scope: "tenant", tenantId: ctx.tenantId }) ?? []),
      ...(await rbac.effectivePermissions(ctx.accountId,
        { scope: "platform" }) ?? []),
    ];
    if (!dotted.includes(gate))
      throw new HttpError(403, "PERMISSION_DENIED",
        `permission denied: ${gate}`, BN_BY_STATUS[403],
        { permission: gate });
    return {
      accountId: ctx.accountId,
      tenantId: ctx.tenantId,
      permissions: Object.entries(WALLET_COLON)
        .filter(([code]) => dotted.includes(code))
        .map(([, colon]) => colon),
      requestId: typeof ctx.requestId === "string"
        ? ctx.requestId : "wallet-ledger",
    };
  };

  // Delegate to the module route handler with the session actor
  // and an allowlisted request; its { status, data } becomes
  // { status, body } and its errors become HttpErrors, matching
  // every other server wiring.
  const delegate = async (route, gate, ctx) => {
    const actor = await actorFor(ctx, gate);
    const query = {};
    for (const key of ["walletId", "limit", "cursor"]) {
      const v = ctx.query?.[key];
      if (typeof v === "string" || typeof v === "number") query[key] = v;
    }
    const body = {};
    for (const key of ["reason", "idempotencyKey"]) {
      if (typeof ctx.body?.[key] === "string") body[key] = ctx.body[key];
    }
    const headers = {};
    const idem = ctx.headers?.["idempotency-key"] ??
      ctx.headers?.["Idempotency-Key"];
    if (typeof idem === "string") headers["idempotency-key"] = idem;
    try {
      const { status, data } = await route.handler(service, {
        method: route.method,
        path: typeof ctx.path === "string" ? ctx.path : route.pattern,
        actor, body, query, headers,
      }, ctx.params ?? {});
      return { status, body: sanitizeWalletLedgerBody(data) };
    } catch (err) {
      throw walletLedgerWiringHttpError(err);
    }
  };

  const routes = walletLedgerRoutes.map((route) => {
    const gate =
      WALLET_LEDGER_ROUTE_PERMISSIONS[`${route.method} ${route.pattern}`];
    if (!gate)
      throw new TypeError(
        `wiring-steps-0091-0095: no gate declared for ` +
        `${route.method} ${route.pattern}`);
    return {
      method: route.method,
      path: route.pattern,
      permission: gate,
      handler: (ctx) => delegate(route, gate, ctx),
    };
  });
  if (routes.length !==
      Object.keys(WALLET_LEDGER_ROUTE_PERMISSIONS).length)
    throw new TypeError(
      "wiring-steps-0091-0095: gate map and walletLedgerRoutes drifted");

  return { routes, service };
}
