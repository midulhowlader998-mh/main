/**
 * Steps 841-865 — data import / document merge /
 * document reconciliation / content type / field
 * builder / taxonomy shared wiring (coordinator
 * merge; six modules, not five: the document topic
 * was first built as template+data merge
 * (platform/document-merge) from a misread
 * instruction, then the actual chunk scope —
 * code/screen/document reconciliation
 * (platform/document-reconciliation) — was built
 * as a correction. Both merge; document-merge is
 * the extra, document-reconciliation is the chunk
 * scope. Module tests 29+31+18+27+30+25 = 160/160
 * counted by the coordinator, no collision in
 * their own files).
 *
 * Spec paths translate to /api/v1: data import 14,
 * document merge 14, document reconciliation 18,
 * content type 19, field builder 12, taxonomy 21
 * — 98 operations, each exactly once; catalog
 * stays 49 (platform already discovered, no
 * phantom module name), router 3153 -> 3251.
 * Exact, parameter-pattern and literal/parameter
 * overlap collisions against the live surface were
 * counted and are zero, so no family needed a
 * prefix and the old surface is untouched. Inside
 * the new surface exact, pattern and
 * literal/parameter overlap collisions are also
 * zero (screen/audit/stats sit beside, not under,
 * the parameter families); literal-first mounting
 * is kept anyway. Exactly two DELETEs exist in
 * this cycle (data-import and document-merge job
 * revocation); document reconciliation has none —
 * history is never deleted.
 *
 * Content type physical correction (Midul,
 * 2026-12-21): the module's DIGITAL_ONLY barrier
 * was removed before this merge — physical_product,
 * inventory, warehouse, restaurant_order,
 * travel_booking and marketplace_listing types are
 * allowed for platform sellers (the owner sells no
 * physical goods himself; e-commerce is physical +
 * digital). A type definition enables no checkout
 * or fulfilment. Social-feed posts stay out of
 * current scope (PURPOSE_NOT_IN_SCOPE), which is
 * not a digital-only rule. Child-safety and other
 * safety rules are unchanged for physical types.
 *
 * Gates (existing catalog codes only, no new RBAC
 * code; gate necessary not sufficient, each module
 * re-checks its own table per request): all six
 * tenant surfaces use tenant.resource.read. Staff
 * grant is never bound here and never minted from
 * a self-registered/self-claimed identity, so staff
 * work is denied: no tenant user is an
 * ops_observer, super_admin, doc_keeper or qa by
 * claim — import/merge audit and stats,
 * reconciliation verify/reconcile/block/revoke and
 * audit/stats, field-builder and taxonomy
 * audit/stats all refuse tenant users, and content
 * type refuses staff roles outright. Nothing
 * self-verifies or self-publishes past a gate
 * (content-type self-publish and reconciliation
 * four-eyes stay in the modules).
 *
 * Actor role derives from the session-bound tenant
 * membership, re-read per request (wiring.js):
 * owner/admin act as tenant_admin on all six
 * surfaces, everyone else is member — except
 * taxonomy, whose read role is viewer. Age band and
 * age class come from the child-safety store per
 * request (adult/minor/unknown and
 * child/teen/adult/unknown); unknown age is never
 * proven adult. Content-type audience class is
 * bound in the type definition itself, and
 * adult_only/entitled reading stays behind the
 * entitlement port. No imported, merged, verified,
 * reconciled, published, entitled, indexed or staff
 * claim in body or query reaches a module as
 * authority (each route factory overwrites
 * tenant/actor from the host context, and the
 * modules reject claim fields).
 *
 * Ports: none of the six modules exposes an audit
 * sink port (each keeps an internal append-only
 * audit), so auditChain is false everywhere,
 * honestly declared.
 *
 * Honestly unbound by default (blocked, never fake
 * success): the data-import source/storage ports
 * (jobs stay pending, no row written, commit
 * honest 503); the document-merge data/render/
 * storage ports (jobs stay pending, download
 * honest 503, no document or link); the
 * document-reconciliation truthPort (claims stay
 * unknown/unverified, nothing reconciles); the
 * content-type publish/entitlement ports (entries
 * stay publish_pending, restricted values stay
 * withheld); the field-builder owner-registry/
 * file-validation ports (fields stay draft,
 * publish honest 503, file values refused); the
 * taxonomy content/index ports (assignments and
 * index state stay unknown, never confirmed).
 * Every JSON answer from this file carries
 * portsBound.
 */
import { HttpError } from "./errors.js";
import {
  DataImportService, createDataImportRoutes,
  DATA_IMPORT_ROUTES,
} from "../modules/platform/data-import/index.js";
import {
  DocumentMergeService, createDocumentMergeRoutes,
  DOCUMENT_MERGE_ROUTES,
} from "../modules/platform/document-merge/index.js";
import {
  DocumentReconciliationService,
  createDocumentReconciliationRoutes,
  DOCUMENT_RECONCILIATION_ROUTES,
} from "../modules/platform/document-reconciliation/index.js";
import {
  ContentTypeService, createContentTypeRoutes,
  CONTENT_TYPE_ROUTES,
} from "../modules/platform/content-type/index.js";
import {
  FieldBuilderService, createFieldBuilderRoutes,
  FIELD_BUILDER_ROUTES,
} from "../modules/platform/field-builder/index.js";
import {
  TaxonomyService, createTaxonomyRoutes,
  TAXONOMY_ROUTES,
} from "../modules/platform/taxonomy/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

export { DATA_IMPORT_ROUTES, DOCUMENT_MERGE_ROUTES,
  DOCUMENT_RECONCILIATION_ROUTES, CONTENT_TYPE_ROUTES,
  FIELD_BUILDER_ROUTES, TAXONOMY_ROUTES };

function translate(spec) {
  const [method, specPath] = spec.split(" ");
  let livePath = specPath.startsWith("/api/")
    ? specPath.replace(/^\/api\//, "/api/v1/")
    : `/api/v1${specPath}`;
  livePath = livePath
    .replace(/\{([A-Za-z]+)\}/g, ":$1")
    .replace(/:([A-Za-z]+)/g, ":$1");
  return { method, specPath, livePath };
}

function permissionsFor(specs) {
  return Object.freeze(Object.fromEntries(specs.map((spec) => {
    const { method, livePath } = translate(spec);
    return [`${method} ${livePath}`, "tenant.resource.read"];
  })));
}

export const DATA_IMPORT_ROUTE_PERMISSIONS =
  permissionsFor(DATA_IMPORT_ROUTES);
export const DOCUMENT_MERGE_ROUTE_PERMISSIONS =
  permissionsFor(DOCUMENT_MERGE_ROUTES);
export const DOCUMENT_RECONCILIATION_ROUTE_PERMISSIONS =
  permissionsFor(DOCUMENT_RECONCILIATION_ROUTES);
export const CONTENT_TYPE_ROUTE_PERMISSIONS =
  permissionsFor(CONTENT_TYPE_ROUTES);
export const FIELD_BUILDER_ROUTE_PERMISSIONS =
  permissionsFor(FIELD_BUILDER_ROUTES);
export const TAXONOMY_ROUTE_PERMISSIONS =
  permissionsFor(TAXONOMY_ROUTES);

function buildWiring({ deps, createService, createRoutes,
  specs, permissions, portsBound }) {
  const service = deps.service ?? createService(deps);
  const handle = createRoutes(service);
  const delegate = async (ctx, method, specPath) => {
    const path = specPath
      .replace(/\{([A-Za-z]+)\}/g,
        (_m, name) => encodeURIComponent(ctx.params?.[name] ?? ""))
      .replace(/:([A-Za-z]+)/g,
        (_m, name) => encodeURIComponent(ctx.params?.[name] ?? ""));
    const { role: _r, tenantId: _t, ownerId: _o, accountId: _a,
      actorId: _ai, adultVerified: _av, ageBand: _ab,
      ageClass: _ac, audience: _au, isBot: _ib, scopeId: _sc,
      guardianConsent: _gc, isPlatformAdmin: _ipa,
      isAdmin: _ia, isOps: _io, isReviewer: _ir,
      isAdult: _iad, isMinor: _im, ageRestricted: _ar,
      staffGrant: _sg, developerSlug: _ds,
      adultAttested: _aa, membership: _mem,
      childAccount: _ca, isChild: _ic,
      imported: _imp, merged: _mer, rendered: _ren,
      verified: _ver, reconciled: _rec, matched: _mat,
      published: _pub, entitled: _ent, indexed: _idx,
      confirmed: _con, sourceBound: _sb, storageBound: _stb,
      truthPortBound: _tpb, publishPortBound: _ppb,
      entitlementPortBound: _epb, ownerPortBound: _opb,
      filePortBound: _fpb, contentPortBound: _cpb,
      indexPortBound: _ipb, auditChain: _ach,
      opsObserver: _oo, docKeeper: _dk, qa: _qa,
      superAdmin: _sa,
      ...query } = ctx.query ?? {};
    const cleanQuery = { ...query,
      locale: ctx.query?.locale === "en" ? "en" : "bn" };
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", "প্রথমে লগইন করতে হবে");
    const actor = typeof deps.resolveActor === "function"
      ? await deps.resolveActor(ctx)
      : { accountId: ctx.accountId, tenantId: ctx.tenantId ?? null,
          role: "member", ageBand: "unknown", ageClass: "unknown",
          audience: "unknown", guardianConsent: false };
    if (!actor?.tenantId)
      throw new HttpError(403, "TENANT_REQUIRED",
        "bind a tenant context before using this section",
        "এই অংশ ব্যবহারের আগে প্রতিষ্ঠানের প্রসঙ্গ বেছে নিন",
        { reason: "tenant_required" });
    // Idempotency only via its header, client IP only
    // host-resolved; no other header reaches a module.
    const idempotencyKey = ctx.headers?.["idempotency-key"] ??
      ctx.headers?.["Idempotency-Key"];
    const ageBand = ["adult", "minor", "unknown"]
      .includes(actor.ageBand) ? actor.ageBand : "unknown";
    const ageClass = ["child", "teen", "adult", "unknown"]
      .includes(actor.ageClass) ? actor.ageClass : "unknown";
    const role = actor.role ?? "member";
    const res = await handle({ method, path,
      body: { ...(ctx.body ?? {}) }, query: cleanQuery,
      headers: {
        ...(typeof idempotencyKey === "string"
          ? { "idempotency-key": idempotencyKey } : {}),
      },
      ip: typeof ctx.ip === "string" && ctx.ip ? ctx.ip : null,
      subject: { subjectId: ctx.accountId, ageBand },
      actor: { tenantId: actor.tenantId,
        accountId: ctx.accountId, actorId: ctx.accountId,
        role,
        // Staff grant is never bound here and never
        // minted from a self-claimed identity:
        // ops-observer/super-admin/doc-keeper/qa power
        // cannot be claimed by a tenant user, so staff
        // work stays denied.
        staffGrant: false,
        // Adult proof only from the child-safety
        // store band; unknown age is not adult.
        adultAttested: ageBand === "adult",
        membership: { tenantId: actor.tenantId,
          actorId: ctx.accountId, role, status: "active",
          ageBand: ageClass === "child" ? "under_13"
            : ageClass === "teen" ? "13_17" : ageBand,
          childAccount: ageClass !== "adult" },
        audience: actor.audience === "adult" ? "adult" : "unknown",
        ageBand,
        ageClass,
        guardianConsent: actor.guardianConsent === true,
        accountSuspended: actor.accountSuspended === true,
        ...(typeof actor.developerSlug === "string" &&
            actor.developerSlug
          ? { developerSlug: actor.developerSlug } : {}),
        ...(typeof actor.scopeId === "string" && actor.scopeId
          ? { scopeId: actor.scopeId } : {}) } });
    if (res.status >= 400 && res.body?.error && !res.body?.data) {
      const err = res.body.error;
      if (err && typeof err === "object") {
        if (err.messages && !err.message)
          err.message = { ...err.messages };
        if (err.detail !== undefined && err.details === undefined)
          err.details = err.detail;
      }
      throw migrationHttpError(res);
    }
    const headers = res.headers ? { ...res.headers } : undefined;
    if (res.body && typeof res.body === "object" &&
        !("html" in res.body)) {
      const wrapped = "data" in res.body ? res.body
        : { data: res.body };
      return { status: res.status, headers,
        body: { ...wrapped, portsBound } };
    }
    return { status: res.status, headers, body: res.body };
  };
  // Static segments before :id segments, segment by
  // segment, stable within each class, so literals
  // (screen, audit, stats) are never captured as ids.
  const literalFirst = (a, b) => {
    const A = translate(a).livePath.split("/");
    const B = translate(b).livePath.split("/");
    for (let i = 0; i < Math.min(A.length, B.length); i++) {
      const pa = A[i].startsWith(":");
      const pb = B[i].startsWith(":");
      if (pa !== pb) return pa ? 1 : -1;
    }
    return 0;
  };
  const ordered = [...specs].sort(literalFirst);
  const routes = ordered.map((spec) => {
    const { method, specPath, livePath } = translate(spec);
    return { method, path: livePath,
      permission: permissions[`${method} ${livePath}`],
      handler: (ctx) => delegate(ctx, method, specPath) };
  });
  return { routes, service, portsBound };
}

const optsOf = (deps) => {
  const { service: _s, resolveActor: _r, ...opts } = deps;
  return opts;
};

export function createDataImportWiring(deps = {}) {
  const source = deps.sourcePort ?? deps.service?.sourcePort;
  const storage = deps.storagePort ?? deps.service?.storagePort;
  return buildWiring({ deps,
    createService: (d) => new DataImportService(optsOf(d)),
    createRoutes: createDataImportRoutes,
    specs: DATA_IMPORT_ROUTES,
    permissions: DATA_IMPORT_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      sourcePort: typeof source === "function",
      storagePort: Boolean(storage)
        && typeof storage.applyRows === "function"
        && typeof storage.rollbackRows === "function"
        && typeof storage.deleteSource === "function",
      // Ops-observer/super-admin grant absent =
      // denied; audit/stats refuse tenant users,
      // jobs stay pending and nothing is written.
      opsObserver: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createDocumentMergeWiring(deps = {}) {
  const data = deps.dataPort ?? deps.service?.dataPort;
  const render = deps.renderPort ?? deps.service?.renderPort;
  const storage = deps.storagePort ?? deps.service?.storagePort;
  return buildWiring({ deps,
    createService: (d) => new DocumentMergeService(optsOf(d)),
    createRoutes: createDocumentMergeRoutes,
    specs: DOCUMENT_MERGE_ROUTES,
    permissions: DOCUMENT_MERGE_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      dataPort: typeof data === "function",
      renderPort: typeof render === "function",
      storagePort: Boolean(storage)
        && typeof storage.put === "function"
        && typeof storage.get === "function"
        && typeof storage.delete === "function",
      // Ops-observer/super-admin grant absent =
      // denied; audit/stats refuse tenant users,
      // jobs stay pending, download honest 503.
      opsObserver: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createDocumentReconciliationWiring(deps = {}) {
  const truth = deps.truthPort ?? deps.service?.truthPort;
  return buildWiring({ deps,
    createService: (d) =>
      new DocumentReconciliationService(optsOf(d)),
    createRoutes: createDocumentReconciliationRoutes,
    specs: DOCUMENT_RECONCILIATION_ROUTES,
    permissions: DOCUMENT_RECONCILIATION_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      truthPort: typeof truth === "function",
      // Doc-keeper/qa/super-admin grant absent =
      // denied; verify/reconcile/block/revoke and
      // audit/stats refuse tenant users, claims stay
      // unknown/unverified, nothing reconciles.
      docKeeper: false,
      qa: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createContentTypeWiring(deps = {}) {
  const publish = deps.publishPort ?? deps.service?.publishPort;
  const entitlement = deps.entitlementPort
    ?? deps.service?.entitlementPort;
  return buildWiring({ deps,
    createService: (d) => new ContentTypeService(optsOf(d)),
    createRoutes: createContentTypeRoutes,
    specs: CONTENT_TYPE_ROUTES,
    permissions: CONTENT_TYPE_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      publishPort: typeof publish === "function",
      entitlementPort: typeof entitlement === "function",
      // Staff roles are refused by the module itself;
      // entries stay publish_pending and restricted
      // values stay withheld while ports are unbound.
      // Physical types are allowed (2026-12-21
      // correction); child-safety rules unchanged.
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createFieldBuilderWiring(deps = {}) {
  const owner = deps.ownerRegistryPort
    ?? deps.service?.ownerRegistryPort;
  const file = deps.fileValidationPort
    ?? deps.service?.fileValidationPort;
  return buildWiring({ deps,
    createService: (d) => new FieldBuilderService(optsOf(d)),
    createRoutes: createFieldBuilderRoutes,
    specs: FIELD_BUILDER_ROUTES,
    permissions: FIELD_BUILDER_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      ownerRegistryPort: typeof owner === "function",
      fileValidationPort: typeof file === "function",
      // Super-admin grant absent = denied; audit/stats
      // refuse tenant users, fields stay draft and
      // publish is honest 503 while owner port unbound.
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createTaxonomyWiring(deps = {}) {
  const content = deps.contentPort ?? deps.service?.contentPort;
  const index = deps.indexPort ?? deps.service?.indexPort;
  return buildWiring({ deps,
    createService: (d) => new TaxonomyService(optsOf(d)),
    createRoutes: createTaxonomyRoutes,
    specs: TAXONOMY_ROUTES,
    permissions: TAXONOMY_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      contentPort: typeof content === "function",
      indexPort: typeof index === "function",
      // Super-admin grant absent = denied; audit/stats
      // refuse tenant users, assignments and index
      // state stay unknown, never confirmed.
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}
