/**
 * Wave 12 Dev5 — site-builder + miniapps + developer + search +
 * reputation HTTP wiring.
 *
 * Permission model (only codes already in the RBAC catalog, so every
 * gate can pass/fail for a real reason; no catalog expansion needed):
 *  - public: published site/catalog/search/profile reads only. Public
 *    routes never see a session (app.js skips auth for them), so every
 *    member/owner view lives on its own authenticated route — a draft
 *    can never leak through a public route that "also checks the
 *    cookie", because there is no verified cookie there.
 *  - authenticated: personal/owner flows; the module service (or a
 *    wiring pre-check) re-checks ownership/membership. Non-members /
 *    non-owners probing a private resource get the same 404 as a
 *    missing one; a member with too low a site role gets 403.
 *  - platform.content.moderate: review decisions, site suspension,
 *    reputation system events/moderation/dispute decisions.
 *  - platform.kill_switch.toggle: every module kill-switch.
 *  - platform.audit.read: audit logs, search stats, ledger verify.
 *  - platform.system.configure: scheduled-entry publish job trigger.
 *  - tenant.integration.manage: tenant-wide mini-app installs
 *    (tenant owner/admin in the matrix; manager/member/viewer deny).
 *
 * Actor identity always comes from the verified session. Body fields
 * naming an actor/owner/publisher/reviewer/ops/viewer, a tenant, a
 * reputation value, an isMember flag or a backdated createdAt are
 * never read: handlers allowlist what they forward and force the rest
 * (search reputation is derived from the reputation service, site
 * membership-gate isMember only from a host-injected checker).
 *
 * Honest defaults: in-memory module stores (persistent: true in
 * wiring.js therefore also requires injected services for these five);
 * no DNS checker, so domain verify answers 503
 * DOMAIN_CHECKER_NOT_CONFIGURED and the domain stays pending_dns; no
 * reputation credential secret, so credential export/verify answer
 * 503 until reputationDeps.credentialSecret is injected; developer
 * API keys are issued/revoked/verified here but are NOT an auth path
 * for any route yet — nothing accepts them as a session. Search
 * document ownership is tracked in this wiring layer (the module has
 * no owner lookup): documents indexed outside HTTP must be seeded via
 * searchDeps.documentOwners or a moderator must remove them.
 */
import { randomUUID } from "node:crypto";
import { HttpError } from "./errors.js";
import { isStrongSecret } from "../shared/secret-policy.js";
import {
  SiteBuilderStore, SITE_TEMPLATES, renderPage,
} from "../modules/site-builder/index.js";
import {
  MiniAppRegistry, InstallService, SCOPES,
} from "../modules/miniapps/index.js";
import {
  DeveloperRegistry, PERMISSIONS as DEVELOPER_PERMISSIONS,
  createApiKey, verifyApiKey, revokeApiKey, revenueSplit,
} from "../modules/developer/index.js";
import { SearchService } from "../modules/search/index.js";
import {
  ReputationService, EVENT_TYPES, CONTEXTS, verifyCredential,
} from "../modules/reputation/index.js";

const STATUS_BY_CODE = {
  NOT_FOUND: 404, ACCOUNT_NOT_FOUND: 404,
  FORBIDDEN: 403, SELF_REVIEW: 403, SELF_ADJUDICATION: 403,
  LAUNCH_DENIED: 403, BRIDGE_METHOD_DENIED: 403, PERMISSION_DENIED: 403,
  DUPLICATE_SLUG: 409, DUPLICATE_DEVELOPER: 409, DUPLICATE_DISPUTE: 409,
  ALREADY_INSTALLED: 409, ALREADY_KILLED: 409, VERSION_IMMUTABLE: 409,
  DOMAIN_TAKEN: 409, DUPLICATE_EVENT: 409,
  VELOCITY_LIMIT: 429,
  INVALID_TRANSITION: 422, INVALID_STATE: 422, LIMIT_EXCEEDED: 422,
  NOT_PUBLISHED: 422, NOT_INSTALLED: 422, NO_UPDATE: 422,
  PLATFORM_TOO_OLD: 422, TYPE_IN_USE: 422, FIELD_IN_USE: 422,
  TERM_IN_USE: 422, TERM_CYCLE: 422, NOT_HIERARCHICAL: 422,
  HOMEPAGE_REQUIRED: 422, IMMUTABLE_SLUG: 422, VERSION_NOT_NEWER: 422,
  MANIFEST_MISMATCH: 422, CONSENT_REQUIRED: 422,
  DISPUTE_WINDOW_CLOSED: 422, NOT_KILLED: 422,
  MODULE_DISABLED: 503, PLATFORM_KILLED: 503, APP_KILLED: 503,
  SEARCH_DISABLED: 503, SITE_SUSPENDED: 503, CHECKER_REQUIRED: 503,
};
const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "খুঁজে পাওয়া যায়নি",
  409: "একই তথ্য আগেই আছে বা অবস্থা বদলে গেছে",
  422: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  429: "অনেক বেশি অনুরোধ হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন",
  503: "এই সেবা সাময়িকভাবে বন্ধ আছে",
};

/** Translate a module error (code only, no status) into HttpError. */
export function platformHttpError(err) {
  if (err instanceof HttpError) return err;
  if (err && typeof err.code === "string" && err.code) {
    const status = STATUS_BY_CODE[err.code] ?? 400;
    return new HttpError(status, err.code, String(err.message ?? err.code),
      BN_BY_STATUS[status] ?? BN_BY_STATUS[400], err.details);
  }
  return err;
}

const pick = (obj, keys) => {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
};
const bad = (code, en, bn = BN_BY_STATUS[400]) => new HttpError(400, code, en, bn);
const notFound = (what) => new HttpError(404, "NOT_FOUND",
  `${what} not found`, BN_BY_STATUS[404]);
const forbidden = (en) => new HttpError(403, "FORBIDDEN", en, BN_BY_STATUS[403]);

function stringArray(value, field, { max = 100 } = {}) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > max ||
      value.some((v) => typeof v !== "string" || !v)) {
    throw bad("INVALID_FIELD", `${field} must be an array of up to ${max} non-empty strings`);
  }
  return [...value];
}
function intQuery(value, field) {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n)) throw bad("INVALID_QUERY", `${field} must be an integer`);
  return n;
}

/**
 * Construct (or accept injected) services for the five modules and
 * register their routes. Returns the services for app.services.
 */
export function registerPlatformModules(app, {
  identity = null, rbac, now = null,
  siteBuilderDeps = {}, miniappsDeps = {}, developerDeps = {},
  searchDeps = {}, reputationDeps = {},
} = {}) {
  const isoNow = now ? () => now().toISOString() : undefined;
  const msNow = now ? () => now().getTime() : undefined;

  const siteBuilder = siteBuilderDeps.service ?? siteBuilderDeps.store ??
    new SiteBuilderStore({
      ...(isoNow ? { now: isoNow } : {}),
      ...(siteBuilderDeps.killSwitch ? { killSwitch: siteBuilderDeps.killSwitch } : {}),
      ...(siteBuilderDeps.limits ? { limits: siteBuilderDeps.limits } : {}),
    });
  const miniApps = miniappsDeps.registry ?? miniappsDeps.service ??
    new MiniAppRegistry({
      ...(isoNow ? { now: isoNow } : {}),
      ...(miniappsDeps.platformVersion
        ? { platformVersion: miniappsDeps.platformVersion } : {}),
    });
  const miniAppInstalls = miniappsDeps.installs ??
    new InstallService(miniApps, isoNow ? { now: isoNow } : {});
  const developer = developerDeps.registry ?? developerDeps.service ??
    new DeveloperRegistry(isoNow ? { now: isoNow } : {});
  const search = searchDeps.service ?? new SearchService({
    ...(msNow ? { now: msNow } : {}),
    ...(searchDeps.weights ? { weights: searchDeps.weights } : {}),
    ...(searchDeps.enabled !== undefined ? { enabled: searchDeps.enabled } : {}),
  });
  const reputation = reputationDeps.service ?? new ReputationService({
    ...(msNow ? { now: msNow } : {}),
    ...(reputationDeps.credentialSecret
      ? { credentialSecret: reputationDeps.credentialSecret } : {}),
    ...(reputationDeps.limits ? { limits: reputationDeps.limits } : {}),
    ...(reputationDeps.halfLifeDays
      ? { halfLifeDays: reputationDeps.halfLifeDays } : {}),
  });

  const isModerator = (ctx) => Boolean(ctx.accountId) &&
    rbac.can(ctx.accountId, "platform.content.moderate", { tenantId: null });
  const requireTenant = (ctx) => {
    if (!ctx.tenantId) {
      throw new HttpError(403, "TENANT_CONTEXT_REQUIRED",
        "switch to a tenant context first (POST /api/v1/tenants/context)",
        "আগে প্রতিষ্ঠানের প্রসঙ্গ বেছে নিতে হবে");
    }
    return ctx.tenantId;
  };
  const requireAccount = async (accountId, what = "account") => {
    if (identity && typeof accountId === "string" &&
        !(await identity.hasAccount(accountId))) {
      throw new HttpError(404, "ACCOUNT_NOT_FOUND",
        `no ${what} with that id`, BN_BY_STATUS[404]);
    }
  };

  const wrap = (status, fn) => async (ctx) => {
    try {
      return { status, body: await fn(ctx) };
    } catch (err) {
      throw platformHttpError(err);
    }
  };
  const route = (method, path, permission, status, fn) =>
    ({ method, path, permission, handler: wrap(status, fn) });
  const AUTH = "authenticated";
  const MOD = "platform.content.moderate";
  const KILL = "platform.kill_switch.toggle";
  const AUDIT = "platform.audit.read";

  // ============================ site-builder ============================
  const SITE_RANK = { viewer: 0, author: 1, editor: 2, admin: 3, owner: 4 };
  const publicSiteView = (site) => ({
    id: site.id, slug: site.slug, name: site.name,
    templateKind: site.templateKind, locale: site.locale,
    timezone: site.timezone, audienceMinAge: site.audienceMinAge,
    status: site.status, homepagePageId: site.homepagePageId,
    settings: site.settings,
    domain: site.domain?.status === "verified"
      ? { hostname: site.domain.hostname, status: "verified" } : null,
    createdAt: site.createdAt, updatedAt: site.updatedAt,
  });
  const memberSiteView = (site, accountId) => {
    const role = siteBuilder.roleOf(site, accountId);
    const view = { ...site, myRole: role };
    // The DNS TXT token is the owner's proof secret; suspension
    // internals and the member roster are staff-only.
    if (view.domain && role !== "owner") {
      const { txtValue: _txt, ...domain } = view.domain;
      view.domain = domain;
    }
    if (SITE_RANK[role] < SITE_RANK.admin) {
      delete view.suspension;
      delete view.statusBeforeSuspension;
    }
    if (SITE_RANK[role] < SITE_RANK.editor) view.members = {};
    return view;
  };
  const publishedSite = (siteId) => {
    const site = siteBuilder.getSite(siteId); // NOT_FOUND if missing
    if (site.status !== "published") throw notFound("site");
    return site;
  };
  const memberSite = (ctx, siteId) => {
    const site = siteBuilder.getSite(siteId);
    if (!siteBuilder.roleOf(site, ctx.accountId)) throw notFound("site");
    return site;
  };
  const siteIsMember = async (ctx, siteId) =>
    typeof siteBuilderDeps.isMember === "function"
      ? (await siteBuilderDeps.isMember(ctx, siteId)) === true
      : false;
  const entryQuery = (ctx, { viewerId, isMember, includeDrafts }) => {
    const q = ctx.query ?? {};
    return siteBuilder.queryEntries(ctx.params.id, {
      typeSlug: q.typeSlug ?? null, viewerId, isMember,
      taxonomy: q.taxonomy ?? null, termSlug: q.termSlug ?? null,
      search: q.search ?? null, sort: q.sort ?? "newest",
      limit: intQuery(q.limit, "limit") ?? 20,
      offset: intQuery(q.offset, "offset") ?? 0,
      includeDrafts,
    });
  };
  const visibleEntry = (ctx, entryId, { memberRoute }) => {
    const entry = siteBuilder.getEntry(entryId);
    const site = siteBuilder.getSite(entry.siteId);
    const role = memberRoute ? siteBuilder.roleOf(site, ctx.accountId) : null;
    const staff = role && SITE_RANK[role] >= SITE_RANK.editor;
    if (staff) return entry;
    if (site.status === "published" && entry.status === "published" &&
        (entry.visibility === "public" ||
         (entry.visibility === "members" && role))) return entry;
    if (memberRoute && role && entry.authorId === ctx.accountId) return entry;
    throw notFound("entry");
  };
  const entrySiteMember = (ctx, entryId) => {
    const entry = siteBuilder.getEntry(entryId);
    const site = siteBuilder.getSite(entry.siteId);
    if (!siteBuilder.roleOf(site, ctx.accountId)) throw notFound("entry");
    return entry;
  };

  const SB = "/api/v1/site-builder";
  const siteRoutes = [
    route("GET", `${SB}/templates`, "public", 200, () => ({
      templates: SITE_TEMPLATES.map((t) => ({
        kind: t.kind, label: t.label, description: t.description,
        contentTypes: t.contentTypes.map((c) => c.slug),
        taxonomies: t.taxonomies.map((x) => x.slug),
        pages: t.pages.map((p) => p.slug),
      })),
    })),
    route("POST", `${SB}/sites`, AUTH, 201, async (ctx) => memberSiteView(
      await siteBuilder.createSite({
        ...pick(ctx.body, ["slug", "name", "templateKind", "locale",
          "timezone", "audienceMinAge"]),
        ownerId: ctx.accountId,
      }), ctx.accountId)),
    route("POST", `${SB}/sites/import`, AUTH, 201, async (ctx) => memberSiteView(
      await siteBuilder.importSite(ctx.accountId,
        pick(ctx.body, ["slug", "name", "blueprint"])), ctx.accountId)),
    route("GET", `${SB}/my/sites`, AUTH, 200, (ctx) => ({
      sites: [...siteBuilder.sites.values()]
        .filter((s) => siteBuilder.roleOf(s, ctx.accountId))
        .map((s) => memberSiteView(structuredClone(s), ctx.accountId))
        .sort((a, b) => a.slug.localeCompare(b.slug)),
    })),
    route("GET", `${SB}/my/sites/:id`, AUTH, 200,
      (ctx) => memberSiteView(memberSite(ctx, ctx.params.id), ctx.accountId)),
    route("GET", `${SB}/sites/:id`, "public", 200,
      (ctx) => publicSiteView(publishedSite(ctx.params.id))),
    route("PATCH", `${SB}/sites/:id`, AUTH, 200, async (ctx) => {
      memberSite(ctx, ctx.params.id);
      return memberSiteView(await siteBuilder.updateSite(ctx.accountId, ctx.params.id,
        pick(ctx.body, ["name", "locale", "timezone", "settings", "slug"])),
        ctx.accountId);
    }),
    route("POST", `${SB}/sites/:id/members`, AUTH, 200, async (ctx) => {
      const site = memberSite(ctx, ctx.params.id);
      // Only probe account existence for an actor who may manage
      // members; everyone else gets the service's own denial.
      if (SITE_RANK[siteBuilder.roleOf(site, ctx.accountId)] >= SITE_RANK.admin) {
        await requireAccount(ctx.body?.userId, "member account");
      }
      return memberSiteView(await siteBuilder.addMember(ctx.accountId, ctx.params.id,
        pick(ctx.body, ["userId", "role"])), ctx.accountId);
    }),
    route("DELETE", `${SB}/sites/:id/members/:userId`, AUTH, 200, async (ctx) => {
      memberSite(ctx, ctx.params.id);
      return memberSiteView(await siteBuilder.removeMember(
        ctx.accountId, ctx.params.id, ctx.params.userId), ctx.accountId);
    }),
    route("POST", `${SB}/sites/:id/publish`, AUTH, 200, async (ctx) => {
      memberSite(ctx, ctx.params.id);
      return memberSiteView(
        await siteBuilder.publishSite(ctx.accountId, ctx.params.id), ctx.accountId);
    }),
    route("POST", `${SB}/sites/:id/unpublish`, AUTH, 200, async (ctx) => {
      memberSite(ctx, ctx.params.id);
      return memberSiteView(
        await siteBuilder.unpublishSite(ctx.accountId, ctx.params.id), ctx.accountId);
    }),
    route("POST", `${SB}/sites/:id/suspend`, MOD, 200, async (ctx) => {
      const site = await siteBuilder.suspendSite(ctx.params.id,
        { opsId: ctx.accountId, reason: ctx.body?.reason });
      // Moderator view: no member roster, no domain TXT token.
      return { ...publicSiteView(site), status: site.status,
        suspension: site.suspension };
    }),
    route("POST", `${SB}/sites/:id/lift-suspension`, MOD, 200, async (ctx) => {
      const site = await siteBuilder.liftSuspension(
        ctx.params.id, { opsId: ctx.accountId });
      return { ...publicSiteView(site), status: site.status };
    }),
    route("POST", `${SB}/sites/:id/domain`, AUTH, 201, (ctx) => {
      memberSite(ctx, ctx.params.id);
      return siteBuilder.attachDomain(
        ctx.accountId, ctx.params.id, ctx.body?.domain);
    }),
    route("POST", `${SB}/sites/:id/domain/verify`, AUTH, 200, async (ctx) => {
      const site = memberSite(ctx, ctx.params.id);
      if (siteBuilder.roleOf(site, ctx.accountId) !== "owner") {
        throw forbidden("only the site owner can verify its domain");
      }
      if (typeof siteBuilderDeps.domainChecker !== "function") {
        throw new HttpError(503, "DOMAIN_CHECKER_NOT_CONFIGURED",
          "no DNS checker is configured; the domain stays pending_dns",
          "ডোমেইন যাচাইয়ের ব্যবস্থা এখনো চালু হয়নি");
      }
      if (!site.domain) throw notFound("domain");
      const { hostname, txtName, txtValue } = site.domain;
      const ok = (await siteBuilderDeps.domainChecker(
        hostname, txtName, txtValue)) === true;
      return siteBuilder.verifyDomain(ctx.params.id, () => ok);
    }),
    // Public subresources (published sites only) + member mirrors.
    route("GET", `${SB}/sites/:id/content-types`, "public", 200, (ctx) => {
      publishedSite(ctx.params.id);
      return { contentTypes: siteBuilder.listContentTypes(ctx.params.id) };
    }),
    route("GET", `${SB}/my/sites/:id/content-types`, AUTH, 200, (ctx) => {
      memberSite(ctx, ctx.params.id);
      return { contentTypes: siteBuilder.listContentTypes(ctx.params.id) };
    }),
    route("POST", `${SB}/sites/:id/content-types`, AUTH, 201, (ctx) => {
      memberSite(ctx, ctx.params.id);
      return siteBuilder.createContentType(ctx.accountId, ctx.params.id,
        pick(ctx.body, ["slug", "label", "fields", "taxonomies",
          "hierarchical", "requiresDigitalDelivery", "kind"]));
    }),
    route("PATCH", `${SB}/sites/:id/content-types/:slug`, AUTH, 200, (ctx) => {
      memberSite(ctx, ctx.params.id);
      return siteBuilder.updateContentType(ctx.accountId, ctx.params.id,
        ctx.params.slug,
        pick(ctx.body, ["label", "fields", "taxonomies", "hierarchical",
          "requiresDigitalDelivery", "kind"]));
    }),
    route("DELETE", `${SB}/sites/:id/content-types/:slug`, AUTH, 200, (ctx) => {
      memberSite(ctx, ctx.params.id);
      return siteBuilder.deleteContentType(
        ctx.accountId, ctx.params.id, ctx.params.slug);
    }),
    route("GET", `${SB}/sites/:id/taxonomies`, "public", 200, (ctx) => {
      publishedSite(ctx.params.id);
      return { taxonomies: siteBuilder.listTaxonomies(ctx.params.id) };
    }),
    route("GET", `${SB}/my/sites/:id/taxonomies`, AUTH, 200, (ctx) => {
      memberSite(ctx, ctx.params.id);
      return { taxonomies: siteBuilder.listTaxonomies(ctx.params.id) };
    }),
    route("POST", `${SB}/sites/:id/taxonomies`, AUTH, 201, (ctx) => {
      memberSite(ctx, ctx.params.id);
      return siteBuilder.createTaxonomy(ctx.accountId, ctx.params.id,
        pick(ctx.body, ["slug", "label", "hierarchical"]));
    }),
    route("GET", `${SB}/sites/:id/taxonomies/:tax/terms`, "public", 200, (ctx) => {
      publishedSite(ctx.params.id);
      return { terms: siteBuilder.listTerms(ctx.params.id, ctx.params.tax) };
    }),
    route("GET", `${SB}/my/sites/:id/taxonomies/:tax/terms`, AUTH, 200, (ctx) => {
      memberSite(ctx, ctx.params.id);
      return { terms: siteBuilder.listTerms(ctx.params.id, ctx.params.tax) };
    }),
    route("POST", `${SB}/sites/:id/taxonomies/:tax/terms`, AUTH, 201, (ctx) => {
      memberSite(ctx, ctx.params.id);
      return siteBuilder.createTerm(ctx.accountId, ctx.params.id, ctx.params.tax,
        pick(ctx.body, ["name", "slug", "parentSlug", "description"]));
    }),
    route("POST", `${SB}/sites/:id/taxonomies/:tax/terms/:term/reparent`,
      AUTH, 200, (ctx) => {
        memberSite(ctx, ctx.params.id);
        return siteBuilder.reparentTerm(ctx.accountId, ctx.params.id,
          ctx.params.tax, ctx.params.term, ctx.body?.parentSlug ?? null);
      }),
    route("DELETE", `${SB}/sites/:id/taxonomies/:tax/terms/:term`,
      AUTH, 200, (ctx) => {
        memberSite(ctx, ctx.params.id);
        return siteBuilder.deleteTerm(ctx.accountId, ctx.params.id,
          ctx.params.tax, ctx.params.term);
      }),
    route("GET", `${SB}/sites/:id/entries`, "public", 200, (ctx) => {
      publishedSite(ctx.params.id);
      return entryQuery(ctx, { viewerId: null, isMember: false, includeDrafts: false });
    }),
    route("GET", `${SB}/my/sites/:id/entries`, AUTH, 200, async (ctx) => {
      memberSite(ctx, ctx.params.id);
      return entryQuery(ctx, {
        viewerId: ctx.accountId,
        isMember: await siteIsMember(ctx, ctx.params.id),
        includeDrafts: ctx.query?.includeDrafts === "true",
      });
    }),
    route("POST", `${SB}/sites/:id/entries`, AUTH, 201, (ctx) => {
      memberSite(ctx, ctx.params.id);
      return siteBuilder.createEntry(ctx.accountId, ctx.params.id,
        pick(ctx.body, ["typeSlug", "title", "slug", "fields", "terms",
          "visibility", "seo", "parentId"]));
    }),
    route("GET", `${SB}/entries/:entryId`, "public", 200,
      (ctx) => visibleEntry(ctx, ctx.params.entryId, { memberRoute: false })),
    route("GET", `${SB}/my/entries/:entryId`, AUTH, 200,
      (ctx) => visibleEntry(ctx, ctx.params.entryId, { memberRoute: true })),
    route("PATCH", `${SB}/entries/:entryId`, AUTH, 200, (ctx) => {
      entrySiteMember(ctx, ctx.params.entryId);
      return siteBuilder.updateEntry(ctx.accountId, ctx.params.entryId,
        pick(ctx.body, ["title", "fields", "terms", "seo", "visibility"]));
    }),
    route("POST", `${SB}/entries/:entryId/transition`, AUTH, 200, (ctx) => {
      entrySiteMember(ctx, ctx.params.entryId);
      return siteBuilder.transitionEntry(ctx.accountId, ctx.params.entryId,
        ctx.body?.action, { publishAt: ctx.body?.publishAt ?? null });
    }),
    route("POST", `${SB}/entries/:entryId/restore-revision`, AUTH, 200, (ctx) => {
      entrySiteMember(ctx, ctx.params.entryId);
      if (!Number.isInteger(ctx.body?.revisionIndex)) {
        throw bad("INVALID_FIELD", "revisionIndex must be an integer");
      }
      return siteBuilder.restoreRevision(
        ctx.accountId, ctx.params.entryId, ctx.body.revisionIndex);
    }),
    route("DELETE", `${SB}/entries/:entryId`, AUTH, 200, (ctx) => {
      entrySiteMember(ctx, ctx.params.entryId);
      return siteBuilder.deleteEntry(ctx.accountId, ctx.params.entryId);
    }),
    route("GET", `${SB}/sites/:id/pages`, "public", 200, (ctx) => {
      publishedSite(ctx.params.id);
      return { pages: siteBuilder.listPages(ctx.params.id)
        .filter((p) => p.status === "published") };
    }),
    route("GET", `${SB}/my/sites/:id/pages`, AUTH, 200, (ctx) => {
      memberSite(ctx, ctx.params.id);
      return { pages: siteBuilder.listPages(ctx.params.id) };
    }),
    route("POST", `${SB}/sites/:id/pages`, AUTH, 201, (ctx) => {
      memberSite(ctx, ctx.params.id);
      return siteBuilder.createPage(ctx.accountId, ctx.params.id,
        pick(ctx.body, ["slug", "title", "blocks", "seo", "homepage"]));
    }),
    route("PATCH", `${SB}/sites/:id/pages/:slug`, AUTH, 200, (ctx) => {
      memberSite(ctx, ctx.params.id);
      return siteBuilder.updatePage(ctx.accountId, ctx.params.id, ctx.params.slug,
        pick(ctx.body, ["title", "blocks", "seo", "homepage"]));
    }),
    route("POST", `${SB}/sites/:id/pages/:slug/transition`, AUTH, 200, (ctx) => {
      memberSite(ctx, ctx.params.id);
      return siteBuilder.transitionPage(
        ctx.accountId, ctx.params.id, ctx.params.slug, ctx.body?.action);
    }),
    route("DELETE", `${SB}/sites/:id/pages/:slug`, AUTH, 200, (ctx) => {
      memberSite(ctx, ctx.params.id);
      return siteBuilder.deletePage(ctx.accountId, ctx.params.id, ctx.params.slug);
    }),
    route("GET", `${SB}/sites/:id/menus`, "public", 200, (ctx) => {
      publishedSite(ctx.params.id);
      return { menus: siteBuilder.listMenus(ctx.params.id) };
    }),
    route("GET", `${SB}/my/sites/:id/menus`, AUTH, 200, (ctx) => {
      memberSite(ctx, ctx.params.id);
      return { menus: siteBuilder.listMenus(ctx.params.id) };
    }),
    route("POST", `${SB}/sites/:id/menus`, AUTH, 200, (ctx) => {
      memberSite(ctx, ctx.params.id);
      return siteBuilder.upsertMenu(ctx.accountId, ctx.params.id,
        pick(ctx.body, ["slug", "label", "items"]));
    }),
    route("GET", `${SB}/sites/:id/render/:pageSlug`, "public", 200, (ctx) => {
      publishedSite(ctx.params.id);
      return renderPage(siteBuilder, ctx.params.id, ctx.params.pageSlug,
        { viewerId: null, isMember: false });
    }),
    route("GET", `${SB}/my/sites/:id/render/:pageSlug`, AUTH, 200, async (ctx) => {
      memberSite(ctx, ctx.params.id);
      return renderPage(siteBuilder, ctx.params.id, ctx.params.pageSlug, {
        viewerId: ctx.accountId,
        isMember: await siteIsMember(ctx, ctx.params.id),
      });
    }),
    route("GET", `${SB}/sites/:id/export`, AUTH, 200, (ctx) => {
      memberSite(ctx, ctx.params.id);
      return siteBuilder.exportSite(ctx.accountId, ctx.params.id);
    }),
    route("GET", `${SB}/sites/:id/audit`, AUTH, 200, (ctx) => {
      const site = memberSite(ctx, ctx.params.id);
      if (SITE_RANK[siteBuilder.roleOf(site, ctx.accountId)] < SITE_RANK.admin) {
        throw forbidden("site audit requires admin or owner");
      }
      return { audit: siteBuilder.auditFor(ctx.params.id) };
    }),
    route("POST", `${SB}/publish-due`, "platform.system.configure", 200,
      async () => ({ published: await siteBuilder.publishDue() })),
    route("GET", `${SB}/kill-switch`, AUDIT, 200,
      () => siteBuilder.killSwitch.snapshot()),
    route("POST", `${SB}/kill-switch`, KILL, 200, (ctx) => {
      if (typeof ctx.body?.enabled !== "boolean") {
        throw bad("INVALID_FIELD", "enabled must be a boolean");
      }
      return siteBuilder.killSwitch.set(ctx.body?.flag, ctx.body.enabled,
        { by: ctx.accountId, reason: ctx.body?.reason ?? null });
    }),
  ];
  app.registry.registerModule({ name: "site-builder", routes: siteRoutes });

  // ============================== miniapps ==============================
  const MANIFEST_FIELDS = ["slug", "name", "description", "version",
    "minPlatformVersion", "entryUrl", "iconUrl", "category", "scopes",
    "optionalScopes", "privacyPolicyUrl", "supportEmail",
    // Banned capability fields pass through so module validation
    // rejects them loudly instead of the wiring silently dropping them.
    "filesystem", "fs", "network", "networkHosts", "env", "secrets",
    "shell", "nativeCode"];
  const miniManifest = (body) => pick(body, MANIFEST_FIELDS);
  const ownApp = (ctx, slug) => {
    const appView = miniApps.getApp(slug); // NOT_FOUND if missing
    if (appView.publisherId !== ctx.accountId && !isModerator(ctx)) {
      throw notFound("mini-app");
    }
    return appView;
  };
  const scopeBody = (ctx) => ({
    grantedOptionalScopes:
      stringArray(ctx.body?.grantedOptionalScopes, "grantedOptionalScopes") ?? [],
  });

  const MA = "/api/v1/miniapps";
  const miniRoutes = [
    route("GET", `${MA}/store`, "public", 200, (ctx) => ({
      apps: miniApps.listPublished({
        category: ctx.query?.category ?? null,
        query: ctx.query?.q ?? ctx.query?.query ?? null,
      }),
    })),
    route("GET", `${MA}/store/:slug`, "public", 200, (ctx) => {
      const found = miniApps.listPublished()
        .find((a) => a.slug === ctx.params.slug);
      if (!found) throw notFound("mini-app");
      return found;
    }),
    route("GET", `${MA}/scopes`, "public", 200, () => ({
      scopes: Object.entries(SCOPES).map(([name, s]) => ({ name, ...s })),
    })),
    route("POST", `${MA}/apps`, AUTH, 201, (ctx) =>
      miniApps.createApp(ctx.accountId, miniManifest(ctx.body))),
    route("GET", `${MA}/my/apps`, AUTH, 200, (ctx) => ({
      apps: [...miniApps.apps.values()]
        .filter((a) => a.publisherId === ctx.accountId)
        .map((a) => miniApps.getApp(a.slug))
        .sort((a, b) => a.slug.localeCompare(b.slug)),
    })),
    route("GET", `${MA}/my/apps/:slug`, AUTH, 200,
      (ctx) => ownApp(ctx, ctx.params.slug)),
    route("POST", `${MA}/apps/:slug/versions`, AUTH, 201, (ctx) => {
      ownApp(ctx, ctx.params.slug);
      return miniApps.submitVersion(
        ctx.accountId, ctx.params.slug, miniManifest(ctx.body));
    }),
    route("POST", `${MA}/apps/:slug/versions/:version/submit-review`,
      AUTH, 200, (ctx) => {
        ownApp(ctx, ctx.params.slug);
        return miniApps.submitForReview(
          ctx.accountId, ctx.params.slug, ctx.params.version);
      }),
    route("POST", `${MA}/apps/:slug/versions/:version/start-review`,
      MOD, 200, (ctx) => miniApps.startReview(
        ctx.params.slug, ctx.params.version, { reviewerId: ctx.accountId })),
    route("POST", `${MA}/apps/:slug/versions/:version/review`,
      MOD, 200, (ctx) => miniApps.review(ctx.params.slug, ctx.params.version, {
        reviewerId: ctx.accountId,
        decision: ctx.body?.decision,
        reason: ctx.body?.reason ?? null,
      })),
    route("POST", `${MA}/apps/:slug/versions/:version/publish`,
      AUTH, 200, (ctx) => {
        ownApp(ctx, ctx.params.slug);
        return miniApps.publish(
          ctx.accountId, ctx.params.slug, ctx.params.version);
      }),
    route("POST", `${MA}/apps/:slug/versions/:version/yank`,
      AUTH, 200, (ctx) => {
        ownApp(ctx, ctx.params.slug); // publisher or moderator, else 404
        return miniApps.yankVersion(ctx.params.slug, ctx.params.version,
          { actorId: ctx.accountId, reason: ctx.body?.reason });
      }),
    route("POST", `${MA}/apps/:slug/kill`, KILL, 200, (ctx) =>
      miniApps.killApp(ctx.params.slug,
        { actorId: ctx.accountId, reason: ctx.body?.reason })),
    route("POST", `${MA}/apps/:slug/revive`, KILL, 200, (ctx) =>
      miniApps.reviveApp(ctx.params.slug,
        { actorId: ctx.accountId, reason: ctx.body?.reason })),
    route("POST", `${MA}/platform/kill-switch`, KILL, 200, (ctx) => {
      if (typeof ctx.body?.killed !== "boolean") {
        throw bad("INVALID_FIELD", "killed must be a boolean");
      }
      return miniApps.setPlatformKillSwitch({
        actorId: ctx.accountId, reason: ctx.body?.reason,
        killed: ctx.body.killed,
      });
    }),
    route("GET", `${MA}/audit`, AUDIT, 200,
      () => ({ audit: miniApps.auditLog() })),
    // Per-user installs, in the session-bound tenant only.
    route("GET", `${MA}/installs`, AUTH, 200, (ctx) => {
      const tenantId = requireTenant(ctx);
      return {
        installs: miniAppInstalls.listInstalls(
          { tenantId, userId: ctx.accountId }),
        tenantInstalls: miniAppInstalls.listInstalls({ tenantId, userId: null }),
      };
    }),
    route("POST", `${MA}/installs/:slug`, AUTH, 201, (ctx) =>
      miniAppInstalls.installForUser({
        tenantId: requireTenant(ctx), userId: ctx.accountId,
        slug: ctx.params.slug, ...scopeBody(ctx),
      })),
    route("GET", `${MA}/installs/:slug`, AUTH, 200, (ctx) => {
      const tenantId = requireTenant(ctx);
      const install = miniAppInstalls.effectiveInstall(
        { tenantId, userId: ctx.accountId, slug: ctx.params.slug });
      if (!install) throw notFound("install");
      return install;
    }),
    route("DELETE", `${MA}/installs/:slug`, AUTH, 200, (ctx) =>
      miniAppInstalls.uninstallForUser({
        tenantId: requireTenant(ctx), userId: ctx.accountId,
        slug: ctx.params.slug,
      })),
    route("GET", `${MA}/installs/:slug/update`, AUTH, 200, (ctx) =>
      miniAppInstalls.checkUpdate({
        tenantId: requireTenant(ctx), userId: ctx.accountId,
        slug: ctx.params.slug,
      })),
    route("POST", `${MA}/installs/:slug/upgrade`, AUTH, 200, (ctx) =>
      miniAppInstalls.upgradeInstall({
        tenantId: requireTenant(ctx), userId: ctx.accountId,
        slug: ctx.params.slug,
        consentToAddedScopes: stringArray(
          ctx.body?.consentToAddedScopes, "consentToAddedScopes") ?? [],
        ...scopeBody(ctx),
      })),
    route("GET", `${MA}/installs/:slug/can-launch`, AUTH, 200, (ctx) =>
      miniAppInstalls.canLaunch({
        tenantId: requireTenant(ctx), userId: ctx.accountId,
        slug: ctx.params.slug,
      })),
    route("POST", `${MA}/installs/:slug/launch`, AUTH, 200, (ctx) =>
      miniAppInstalls.launch({
        tenantId: requireTenant(ctx), userId: ctx.accountId,
        slug: ctx.params.slug,
      })),
    // Tenant-wide installs: tenant owner/admin (integration manager).
    route("GET", `${MA}/tenant-installs`, "tenant.integration.manage", 200,
      (ctx) => ({
        installs: miniAppInstalls.listInstalls(
          { tenantId: ctx.tenantId, userId: null }),
      })),
    route("POST", `${MA}/tenant-installs/:slug`,
      "tenant.integration.manage", 201, (ctx) =>
        miniAppInstalls.installForTenant({
          tenantId: ctx.tenantId, slug: ctx.params.slug,
          installedBy: ctx.accountId, ...scopeBody(ctx),
        })),
    route("DELETE", `${MA}/tenant-installs/:slug`,
      "tenant.integration.manage", 200, (ctx) =>
        miniAppInstalls.uninstallForTenant(
          { tenantId: ctx.tenantId, slug: ctx.params.slug })),
    route("POST", `${MA}/tenant-installs/:slug/upgrade`,
      "tenant.integration.manage", 200, (ctx) =>
        miniAppInstalls.upgradeInstall({
          tenantId: ctx.tenantId, userId: null, slug: ctx.params.slug,
          consentToAddedScopes: stringArray(
            ctx.body?.consentToAddedScopes, "consentToAddedScopes") ?? [],
          ...scopeBody(ctx),
        })),
  ];
  app.registry.registerModule({ name: "miniapps", routes: miniRoutes });

  // ============================== developer =============================
  const LISTING_FIELDS = ["kind", "slug", "name", "description", "version",
    "entry", "permissions", "networkHosts", "price", "minPlatformVersion"];
  const listingManifest = (body) => pick(body, LISTING_FIELDS);
  const publicListingView = (listing) => {
    if (!listing.currentVersion) return null;
    const m = listing.versions.get(listing.currentVersion).manifest;
    return {
      slug: listing.slug, kind: listing.kind,
      currentVersion: listing.currentVersion, name: m.name,
      description: m.description ?? null,
      permissions: [...(m.permissions ?? [])],
      networkHosts: [...(m.networkHosts ?? [])],
      price: m.price ?? null,
      minPlatformVersion: m.minPlatformVersion ?? null,
      canInstall: true,
    };
  };
  const fullListingView = (listing) => ({
    slug: listing.slug, kind: listing.kind, ownerId: listing.ownerId,
    currentVersion: listing.currentVersion,
    versions: [...listing.versions.entries()].map(([version, r]) => ({
      version, status: r.status, manifest: structuredClone(r.manifest),
      review: r.review ? structuredClone(r.review) : null,
    })),
  });
  const ownListing = (ctx, slug) => {
    const listing = developer.listings.get(slug);
    if (!listing || (listing.ownerId !== ctx.accountId && !isModerator(ctx))) {
      throw notFound("listing");
    }
    return listing;
  };
  const requireDeveloper = (ctx) => {
    if (!developer.developers.has(ctx.accountId)) {
      throw new HttpError(422, "DEVELOPER_NOT_REGISTERED",
        "register as a developer first (POST /api/v1/developer/register)",
        "আগে ডেভেলপার হিসেবে নিবন্ধন করতে হবে");
    }
  };
  // API keys: records live in this wiring layer (module is pure
  // functions). Only hashes are stored; the raw key is returned once.
  const apiKeys = new Map(); // id -> { id, developerId, record }
  const API_KEY_SCOPES = Object.freeze([...new Set([
    ...DEVELOPER_PERMISSIONS, "listings.read", "listings.write",
  ])]);
  const apiKeyView = ({ id, record }) => ({
    id, prefix: record.prefix, scopes: [...record.scopes],
    createdAt: record.createdAt, expiresAt: record.expiresAt,
    revokedAt: record.revokedAt,
  });

  const DEV = "/api/v1/developer";
  const developerRoutes = [
    route("POST", `${DEV}/register`, AUTH, 201, async (ctx) => {
      // Identity is authoritative for name/email when available;
      // body id/email are never trusted.
      let name = ctx.body?.name;
      let email = ctx.body?.email;
      if (identity) {
        const profile = await identity.getPrivateProfile(ctx.accountId);
        email = profile.email;
        if (typeof name !== "string" || !name.trim()) name = profile.displayName;
      }
      return developer.registerDeveloper({ id: ctx.accountId, name, email });
    }),
    route("GET", `${DEV}/me`, AUTH, 200, (ctx) => {
      const dev = developer.developers.get(ctx.accountId);
      if (!dev) throw notFound("developer registration");
      return { ...dev };
    }),
    route("GET", `${DEV}/listings`, "public", 200, (ctx) => ({
      listings: [...developer.listings.values()]
        .map(publicListingView).filter(Boolean)
        .filter((l) => !ctx.query?.kind || l.kind === ctx.query.kind)
        .sort((a, b) => a.slug.localeCompare(b.slug)),
    })),
    route("GET", `${DEV}/listings/:slug`, "public", 200, (ctx) => {
      const listing = developer.listings.get(ctx.params.slug);
      const view = listing ? publicListingView(listing) : null;
      if (!view) throw notFound("listing");
      return view;
    }),
    route("GET", `${DEV}/my/listings`, AUTH, 200, (ctx) => ({
      listings: [...developer.listings.values()]
        .filter((l) => l.ownerId === ctx.accountId)
        .map(fullListingView)
        .sort((a, b) => a.slug.localeCompare(b.slug)),
    })),
    route("GET", `${DEV}/my/listings/:slug`, AUTH, 200,
      (ctx) => fullListingView(ownListing(ctx, ctx.params.slug))),
    route("POST", `${DEV}/listings`, AUTH, 201, async (ctx) => {
      requireDeveloper(ctx);
      await developer.createListing(ctx.accountId, listingManifest(ctx.body));
      return fullListingView(developer.listings.get(ctx.body?.slug));
    }),
    route("POST", `${DEV}/listings/:slug/versions`, AUTH, 201, async (ctx) => {
      ownListing(ctx, ctx.params.slug);
      await developer.submitVersion(
        ctx.accountId, ctx.params.slug, listingManifest(ctx.body));
      return fullListingView(developer.listings.get(ctx.params.slug));
    }),
    route("POST", `${DEV}/listings/:slug/versions/:version/review`,
      MOD, 200, async (ctx) => {
        await developer.review(ctx.params.slug, ctx.params.version, {
          reviewerId: ctx.accountId, decision: ctx.body?.decision,
          reason: ctx.body?.reason ?? null,
        });
        return fullListingView(developer.listings.get(ctx.params.slug));
      }),
    route("POST", `${DEV}/listings/:slug/versions/:version/publish`,
      AUTH, 200, async (ctx) => {
        ownListing(ctx, ctx.params.slug);
        await developer.publish(ctx.accountId, ctx.params.slug, ctx.params.version);
        return fullListingView(developer.listings.get(ctx.params.slug));
      }),
    route("POST", `${DEV}/listings/:slug/versions/:version/yank`,
      AUTH, 200, async (ctx) => {
        ownListing(ctx, ctx.params.slug); // owner or moderator, else 404
        await developer.yank(ctx.params.slug, ctx.params.version,
          { by: ctx.accountId, reason: ctx.body?.reason });
        return fullListingView(developer.listings.get(ctx.params.slug));
      }),
    route("POST", `${DEV}/listings/:slug/rollback`, AUTH, 200, async (ctx) => {
      ownListing(ctx, ctx.params.slug);
      await developer.rollback(ctx.accountId, ctx.params.slug, ctx.body?.toVersion);
      return fullListingView(developer.listings.get(ctx.params.slug));
    }),
    route("POST", `${DEV}/api-keys`, AUTH, 201, (ctx) => {
      requireDeveloper(ctx);
      // Kill switch: new keys stop; revoking (DELETE) stays available.
      developer.killSwitch.assertEnabled("apiKeys");
      const scopes = stringArray(ctx.body?.scopes, "scopes", { max: 20 }) ?? [];
      for (const s of scopes) {
        if (!API_KEY_SCOPES.includes(s)) {
          throw bad("INVALID_SCOPE",
            `unknown api-key scope: ${s} (wildcards are never granted)`);
        }
      }
      let expiresAt = null;
      if (ctx.body?.expiresAt !== undefined && ctx.body.expiresAt !== null) {
        const t = Date.parse(ctx.body.expiresAt);
        const nowMs = msNow ? msNow() : Date.now();
        if (!Number.isFinite(t) || t <= nowMs || t > nowMs + 366 * 86_400_000) {
          throw bad("INVALID_FIELD",
            "expiresAt must be a future date within one year");
        }
        expiresAt = new Date(t).toISOString();
      }
      const active = [...apiKeys.values()].filter(
        (k) => k.developerId === ctx.accountId && !k.record.revokedAt);
      if (active.length >= 20) {
        throw new HttpError(422, "LIMIT_EXCEEDED",
          "at most 20 active api keys per developer", BN_BY_STATUS[422]);
      }
      const { key, record } = createApiKey({
        scopes, expiresAt,
        ...(msNow ? { now: new Date(msNow()) } : {}),
      });
      const id = randomUUID();
      apiKeys.set(id, { id, developerId: ctx.accountId, record });
      // Raw key exactly once; only its hash is kept.
      return { ...apiKeyView({ id, record }), key };
    }),
    route("GET", `${DEV}/api-keys`, AUTH, 200, (ctx) => ({
      apiKeys: [...apiKeys.values()]
        .filter((k) => k.developerId === ctx.accountId)
        .map(apiKeyView),
      scopes: API_KEY_SCOPES,
    })),
    route("DELETE", `${DEV}/api-keys/:id`, AUTH, 200, (ctx) => {
      const found = apiKeys.get(ctx.params.id);
      if (!found || found.developerId !== ctx.accountId) {
        throw notFound("api key");
      }
      if (!found.record.revokedAt) {
        revokeApiKey(found.record, msNow ? new Date(msNow()) : new Date());
      }
      return apiKeyView(found);
    }),
    route("POST", `${DEV}/api-keys/verify`, AUTH, 200, (ctx) => {
      // Verifies against the caller's own keys only; a key is never
      // accepted as a session anywhere in this wiring.
      const scope = typeof ctx.body?.scope === "string" ? ctx.body.scope : null;
      for (const found of apiKeys.values()) {
        if (found.developerId !== ctx.accountId) continue;
        const result = verifyApiKey(ctx.body?.key, found.record, {
          scope, ...(msNow ? { now: new Date(msNow()) } : {}),
        });
        if (result.ok || result.reason !== "mismatch") {
          return { ...result, id: found.id };
        }
      }
      return { ok: false, reason: "mismatch" };
    }),
    route("POST", `${DEV}/revenue-split`, AUTH, 200, (ctx) =>
      revenueSplit(ctx.body?.amountMinor, ctx.body?.platformBps)),
    // Kill switch (Wave 22): platform toggle, same gates as every
    // other module. Write-through-wrapped registries persist the
    // flip via developer_kill_switch_history before resolving.
    route("GET", `${DEV}/kill-switch`, AUDIT, 200,
      () => developer.killSwitch.snapshot()),
    route("POST", `${DEV}/kill-switch`, KILL, 200, async (ctx) => {
      if (typeof ctx.body?.enabled !== "boolean") {
        throw bad("VALIDATION", "enabled must be a boolean");
      }
      return developer.killSwitch.set(ctx.body.flag, ctx.body.enabled, {
        by: ctx.accountId,
        reason: typeof ctx.body.reason === "string" ? ctx.body.reason : null,
      });
    }),
  ];
  app.registry.registerModule({ name: "developer", routes: developerRoutes });

  // ================================ search ==============================
  // Document ownership tracked here: the module index has no owner
  // lookup, and indexDocument overwrites by id — without this map any
  // user could replace (or delete) somebody else's document.
  const documentOwners = new Map(
    searchDeps.documentOwners instanceof Map
      ? searchDeps.documentOwners
      : Object.entries(searchDeps.documentOwners ?? {}));
  const FILTER_FIELDS = ["type", "types", "category", "language", "tenantId",
    "tag", "tags", "level", "minPriceMinor", "maxPriceMinor",
    "publishedAfter", "publishedBefore"];
  const searchArgs = (ctx, viewer) => {
    const body = ctx.body ?? {};
    const filters = pick(body.filters ?? {}, FILTER_FIELDS);
    if (filters.types !== undefined) {
      filters.types = stringArray(filters.types, "filters.types");
    }
    if (filters.tags !== undefined) {
      filters.tags = stringArray(filters.tags, "filters.tags");
    }
    return [body.query ?? body.q ?? "", {
      viewer,
      filters,
      facets: stringArray(body.facets, "facets", { max: 10 }) ?? [],
      limit: body.limit ?? 20,
      offset: body.offset ?? 0,
      mode: body.mode ?? "all",
      sort: body.sort ?? "relevance",
    }];
  };

  const SE = "/api/v1/search";
  const searchRoutes = [
    route("POST", SE, "public", 200, (ctx) =>
      search.search(...searchArgs(ctx, null))),
    route("POST", `${SE}/me`, AUTH, 200, (ctx) =>
      search.search(...searchArgs(ctx, {
        userId: ctx.accountId, tenantId: ctx.tenantId ?? null,
      }))),
    route("GET", `${SE}/suggest`, "public", 200, (ctx) => ({
      suggestions: search.suggest(ctx.query?.prefix ?? ctx.query?.q ?? "", {
        viewer: null, limit: intQuery(ctx.query?.limit, "limit") ?? 10,
      }),
    })),
    route("GET", `${SE}/me/suggest`, AUTH, 200, (ctx) => ({
      suggestions: search.suggest(ctx.query?.prefix ?? ctx.query?.q ?? "", {
        viewer: { userId: ctx.accountId, tenantId: ctx.tenantId ?? null },
        limit: intQuery(ctx.query?.limit, "limit") ?? 10,
      }),
    })),
    route("POST", `${SE}/documents`, AUTH, 201, async (ctx) => {
      const doc = pick(ctx.body, ["id", "title", "body", "type", "visibility",
        "status", "tags", "sharedWith", "category", "language", "level",
        "priceMinor", "publishedAt"]);
      if (typeof doc.id !== "string" || !doc.id || doc.id.length > 200) {
        throw bad("INVALID_DOCUMENT", "id must be a string of up to 200 chars");
      }
      const existingOwner = documentOwners.get(doc.id);
      if (existingOwner !== undefined && existingOwner !== ctx.accountId) {
        throw new HttpError(409, "DOCUMENT_ID_TAKEN",
          "a document with that id belongs to another owner",
          BN_BY_STATUS[409]);
      }
      if ((doc.visibility ?? "private") === "tenant" && !ctx.tenantId) {
        throw new HttpError(403, "TENANT_CONTEXT_REQUIRED",
          "tenant-visibility documents need a bound tenant context",
          "আগে প্রতিষ্ঠানের প্রসঙ্গ বেছে নিতে হবে");
      }
      doc.tags = stringArray(doc.tags, "tags", { max: 50 });
      doc.sharedWith = stringArray(doc.sharedWith, "sharedWith");
      // Future-dating would game the recency score; clamp to now.
      const nowMs = msNow ? msNow() : Date.now();
      if (doc.publishedAt !== undefined &&
          Date.parse(doc.publishedAt) > nowMs) {
        doc.publishedAt = new Date(nowMs).toISOString();
      }
      const result = await search.indexDocument({
        ...doc,
        ownerId: ctx.accountId,
        tenantId: ctx.tenantId ?? null,
        // Never caller-supplied: derived from the owner's real score.
        reputation: Math.min(1, Math.max(0,
          reputation.getScore(ctx.accountId).score / 1000)),
      });
      documentOwners.set(doc.id, ctx.accountId);
      return result;
    }),
    route("DELETE", `${SE}/documents/:id`, AUTH, 200, async (ctx) => {
      const owner = documentOwners.get(ctx.params.id);
      if (owner !== ctx.accountId && !isModerator(ctx)) {
        throw notFound("document");
      }
      const removed = await search.removeDocument(ctx.params.id);
      if (!removed && owner === undefined) throw notFound("document");
      documentOwners.delete(ctx.params.id);
      return { id: ctx.params.id, removed };
    }),
    route("GET", `${SE}/stats`, AUDIT, 200, () => search.stats()),
    route("POST", `${SE}/kill-switch`, KILL, 200, async (ctx) => {
      if (typeof ctx.body?.killed !== "boolean") {
        throw bad("INVALID_FIELD", "killed must be a boolean");
      }
      const tenantId = typeof ctx.body?.tenantId === "string" && ctx.body.tenantId
        ? ctx.body.tenantId : null;
      return { tenantId, enabled: await search.setKillSwitch(
        ctx.body.killed, { tenantId }) };
    }),
  ];
  app.registry.registerModule({ name: "search", routes: searchRoutes });

  // ============================= reputation =============================
  const credentialSecret = () =>
    reputation.credentialSecret ?? reputationDeps.credentialSecret ?? null;
  const requireCredentialSecret = () => {
    const secret = credentialSecret();
    if (!isStrongSecret(secret)) { // SEC-08: >=32 via secret-policy
      throw new HttpError(503, "CREDENTIAL_NOT_CONFIGURED",
        "no reputation credential secret is configured on this server",
        "এই সেবা এখনো চালু হয়নি");
    }
    return secret;
  };
  const disputeView = (d) => ({ ...d, history: [...d.history] });
  const visibleDispute = (ctx, id) => {
    const dispute = reputation.getDispute(id);
    if (!dispute || (!isModerator(ctx) &&
        ![dispute.subjectId, dispute.actorId, dispute.openedBy]
          .includes(ctx.accountId))) {
      throw notFound("dispute");
    }
    return dispute;
  };

  const RE = "/api/v1/reputation";
  const reputationRoutes = [
    route("GET", `${RE}/profiles/:subjectId`, "public", 200, (ctx) =>
      reputation.getPublicProfile(ctx.params.subjectId, { viewerId: null })),
    route("GET", `${RE}/member-profiles/:subjectId`, AUTH, 200, async (ctx) => {
      await requireAccount(ctx.params.subjectId, "subject account");
      return reputation.getPublicProfile(ctx.params.subjectId, {
        viewerId: ctx.accountId,
        viewerRole: isModerator(ctx) ? "ops" : "member",
      });
    }),
    route("POST", `${RE}/events`, AUTH, 201, async (ctx) => {
      const event = pick(ctx.body, ["subjectId", "type", "context", "rating",
        "referenceId", "targetEventId", "idempotencyKey", "metadata"]);
      const def = EVENT_TYPES[event.type];
      const moderator = isModerator(ctx);
      if (def?.system && !moderator) {
        throw forbidden(
          `${event.type} can only be recorded by a platform moderator`);
      }
      await requireAccount(event.subjectId, "subject account");
      // actorId is the session; createdAt is server time (no
      // backdating past the decay curve).
      return reputation.recordEvent(
        { ...event, actorId: ctx.accountId },
        { actorRole: moderator ? "moderator" : "member" });
    }),
    route("POST", `${RE}/events/:id/moderate`, MOD, 200, (ctx) =>
      reputation.moderateEvent(ctx.params.id, {
        by: ctx.accountId, decision: ctx.body?.decision,
        reason: ctx.body?.reason,
      })),
    route("GET", `${RE}/me/score`, AUTH, 200, (ctx) => {
      const context = ctx.query?.context;
      if (context !== undefined && !CONTEXTS.includes(context)) {
        throw bad("INVALID_QUERY", `context must be one of: ${CONTEXTS.join(", ")}`);
      }
      return reputation.getScore(ctx.accountId, { context });
    }),
    route("GET", `${RE}/me/badges`, AUTH, 200, (ctx) => ({
      badges: reputation.getBadges(ctx.accountId, {
        includeRevoked: ctx.query?.includeRevoked === "true",
      }),
    })),
    route("GET", `${RE}/me/privacy`, AUTH, 200,
      (ctx) => reputation.getPrivacy(ctx.accountId)),
    route("PATCH", `${RE}/me/privacy`, AUTH, 200, (ctx) =>
      reputation.setPrivacy(ctx.accountId,
        pick(ctx.body, ["visibility", "showBadges", "visibleContexts",
          "sharePortableCredential"]),
        { by: ctx.accountId })),
    route("POST", `${RE}/me/credential`, AUTH, 201, (ctx) => {
      requireCredentialSecret();
      let ttlMs = ctx.body?.ttlMs;
      if (ttlMs !== undefined &&
          (!Number.isInteger(ttlMs) || ttlMs <= 0 || ttlMs > 90 * 86_400_000)) {
        throw bad("INVALID_FIELD", "ttlMs must be a positive integer up to 90 days");
      }
      return {
        credential: reputation.exportCredential(ctx.accountId,
          { by: ctx.accountId, ...(ttlMs ? { ttlMs } : {}) }),
      };
    }),
    route("POST", `${RE}/credentials/verify`, "public", 200, (ctx) => {
      const secret = requireCredentialSecret();
      return verifyCredential(ctx.body?.token, secret, {
        ...(msNow ? { now: msNow() } : {}),
        expectedSubject: typeof ctx.body?.expectedSubject === "string"
          ? ctx.body.expectedSubject : null,
      });
    }),
    route("POST", `${RE}/events/:id/disputes`, AUTH, 201, async (ctx) =>
      disputeView(await reputation.openDispute(ctx.params.id, {
        openedBy: ctx.accountId, reason: ctx.body?.reason,
      }))),
    route("GET", `${RE}/me/disputes`, AUTH, 200, (ctx) => ({
      disputes: reputation.listDisputes(ctx.accountId).map(disputeView),
    })),
    route("GET", `${RE}/disputes/:id`, AUTH, 200,
      (ctx) => disputeView(visibleDispute(ctx, ctx.params.id))),
    route("POST", `${RE}/disputes/:id/transition`, AUTH, 200, async (ctx) => {
      visibleDispute(ctx, ctx.params.id);
      const to = ctx.body?.to;
      // Decisions and review handling are moderator work; withdraw /
      // appeal party rules are enforced by the module itself.
      if (["under_review", "upheld", "rejected",
           "final_upheld", "final_rejected"].includes(to) &&
          !isModerator(ctx)) {
        throw forbidden("dispute decisions require a platform moderator");
      }
      return disputeView(await reputation.transitionDispute(ctx.params.id, to, {
        by: ctx.accountId, reason: ctx.body?.reason,
      }));
    }),
    route("GET", `${RE}/status`, AUDIT, 200, () => reputation.status()),
    route("GET", `${RE}/ledger/verify`, AUDIT, 200,
      () => reputation.verifyLedger()),
    route("POST", `${RE}/kill-switch`, KILL, 200, (ctx) => {
      if (typeof ctx.body?.enabled !== "boolean") {
        throw bad("INVALID_FIELD", "enabled must be a boolean");
      }
      return reputation.setEnabled(ctx.body.enabled,
        { by: ctx.accountId, reason: ctx.body?.reason });
    }),
  ];
  app.registry.registerModule({ name: "reputation", routes: reputationRoutes });

  return {
    siteBuilder, miniApps, miniAppInstalls, developer, search, reputation,
  };
}
