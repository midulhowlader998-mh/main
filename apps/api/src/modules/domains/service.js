import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { fail } from "./errors.js";
import { KillSwitch } from "./kill-switch.js";
import { RESERVED_SLUGS, checkReserved } from "./reserved.js";
import { normalizeSlug, normalizeSlugShape, parseHostLabel, slugShapeError } from "./slug.js";
import { normalizeDomain, verificationRecordName, verificationRecordValue } from "./domain.js";
import { DomainsStore } from "./store.js";

const DAY_MS = 86_400_000;
const sha256 = (v) => createHash("sha256").update(v).digest("hex");

/**
 * Domains service: platform subdomains (slugs) + tenant custom domains.
 *
 * Honest-state rules (the point of this module):
 * - A custom domain is `pending_dns` until a real DNS TXT lookup through
 *   the injected `dnsResolver` returns the exact issued token. No resolver
 *   configured => it stays pending with reason
 *   `dns_resolver_not_configured`; it is never marked verified on trust,
 *   on a timer, or because the tenant clicked a button.
 * - SSL is `not_started` -> `pending` after verification, and only becomes
 *   `active` when the injected `sslProvider` returns an active certificate
 *   with a future expiry and an issuer. No provider => `pending` with
 *   reason `ssl_provider_not_configured`, forever, until one is wired.
 * - Verified + SSL-active is still not servable until routing (CNAME/A
 *   pointing at the platform) is confirmed with recorded evidence via
 *   `markRoutingConfirmed`. `resolveHost` reports the exact blocking
 *   reason instead of pretending the domain works.
 * - Released slugs/domains are tombstoned: resolution answers `gone`,
 *   never a redirect to a new owner, and a different tenant cannot claim
 *   the name during the reuse ban (slug 365d, verified domain 30d).
 */
export class DomainsService {
  constructor({
    rootDomain = null,
    dnsResolver = null, // async (hostname) => string[] | string[][] (node resolveTxt shape)
    sslProvider = null, // async ({domain}) => {status, expiresAt?, issuer?, reason?}
    killSwitch = new KillSwitch(),
    store = new DomainsStore(),
    now = () => new Date(),
    tokenGen = () => randomBytes(32).toString("base64url"),
    slugReuseBanDays = 365,
    domainReuseBanDays = 30,
    verificationTtlDays = 7,
    maxCustomDomainsPerTenant = 5,
    verifyCooldownMs = 30_000,
  } = {}) {
    this.rootDomain = rootDomain ? String(rootDomain).trim().toLowerCase().replace(/\.$/, "") : null;
    this.dnsResolver = dnsResolver;
    this.sslProvider = sslProvider;
    this.killSwitch = killSwitch;
    this.store = store;
    this.nowFn = now;
    this.tokenGen = tokenGen;
    this.slugReuseBanDays = slugReuseBanDays;
    this.domainReuseBanDays = domainReuseBanDays;
    this.verificationTtlDays = verificationTtlDays;
    this.maxCustomDomainsPerTenant = maxCustomDomainsPerTenant;
    this.verifyCooldownMs = verifyCooldownMs;
    this.seq = 0;
  }

  now() { return new Date(this.nowFn()); }
  #iso(d = this.now()) { return d.toISOString(); }
  #audit(actorId, tenantId, action, entity, entityId, detail = {}) {
    this.store.audit.push({
      id: `aud_${++this.seq}`, at: this.#iso(), actorId: actorId ?? null,
      tenantId: tenantId ?? null, action, entity, entityId, detail,
    });
  }
  auditLog() { return structuredClone(this.store.audit); }

  #requireTenant(tenantId) {
    if (typeof tenantId !== "string" || !tenantId.trim()) {
      fail("VALIDATION_ERROR", "tenantId is required", { field: "tenantId" });
    }
    return tenantId.trim();
  }
  #dynamicReserved() { return [...this.store.dynamicReserved.keys()]; }

  // ---------- slugs ----------

  /** Availability without leaking who owns a taken name. */
  checkSlug(raw, { tenantId = null } = {}) {
    const shapeErr = slugShapeError(raw);
    if (shapeErr) {
      return { slug: typeof raw === "string" ? raw.trim().toLowerCase() : null,
        status: "invalid", reason: shapeErr, reuseBanUntil: null };
    }
    const slug = normalizeSlugShape(raw);
    const r = checkReserved(slug, this.#dynamicReserved());
    if (r.reserved) {
      return { slug, status: "reserved", reason: r.reason, matched: r.matched, reuseBanUntil: null };
    }
    const rec = this.store.slugs.get(slug);
    if (!rec) return { slug, status: "available", reason: null, reuseBanUntil: null };
    if (rec.status === "active") {
      return tenantId && rec.tenantId === tenantId
        ? { slug, status: "yours", reason: null, reuseBanUntil: null }
        : { slug, status: "taken", reason: null, reuseBanUntil: null };
    }
    if (rec.status === "banned") {
      return { slug, status: "reserved", reason: "banned", reuseBanUntil: null };
    }
    // released tombstone
    const banUntil = rec.reuseBanUntil ? new Date(rec.reuseBanUntil) : null;
    if (banUntil && banUntil > this.now() && rec.tenantId !== tenantId) {
      return { slug, status: "reuse_banned", reason: "slug_reuse_ban",
        reuseBanUntil: rec.reuseBanUntil };
    }
    return { slug, status: "available", reason: null, reuseBanUntil: null };
  }

  #slugView(rec) {
    return {
      slug: rec.slug, tenantId: rec.tenantId, status: rec.status,
      fqdn: this.rootDomain ? `${rec.slug}.${this.rootDomain}` : null,
      claimedAt: rec.claimedAt, releasedAt: rec.releasedAt,
      reuseBanUntil: rec.reuseBanUntil,
    };
  }
  #activeSlugOf(tenantId) {
    for (const rec of this.store.slugs.values()) {
      if (rec.status === "active" && rec.tenantId === tenantId) return rec;
    }
    return null;
  }
  getTenantSlug(tenantId) {
    const rec = this.#activeSlugOf(this.#requireTenant(tenantId));
    return rec ? this.#slugView(rec) : null;
  }

  claimSlug({ tenantId, slug: raw, actorId = null } = {}) {
    this.killSwitch.assertEnabled("slugClaim");
    tenantId = this.#requireTenant(tenantId);
    const slug = normalizeSlug(raw, this.#dynamicReserved());
    const check = this.checkSlug(slug, { tenantId });
    if (check.status === "yours") {
      return { ...this.#slugView(this.store.slugs.get(slug)), duplicate: true };
    }
    if (check.status === "taken") fail("SLUG_TAKEN", `slug "${slug}" is already claimed`, { slug });
    if (check.status === "reuse_banned") {
      fail("SLUG_REUSE_BANNED",
        `slug "${slug}" was released and cannot be claimed by another tenant until ${check.reuseBanUntil}`,
        { slug, reuseBanUntil: check.reuseBanUntil });
    }
    if (check.status !== "available") {
      fail("NAME_RESERVED", `slug "${slug}" is reserved`, { slug, reason: check.reason });
    }
    const existing = this.#activeSlugOf(tenantId);
    if (existing) {
      fail("TENANT_HAS_SLUG",
        `tenant already has active slug "${existing.slug}"; use renameSlug`,
        { slug: existing.slug });
    }
    const rec = {
      slug, tenantId, status: "active", claimedAt: this.#iso(),
      releasedAt: null, reuseBanUntil: null,
    };
    this.store.slugs.set(slug, rec);
    this.#audit(actorId, tenantId, "slug.claimed", "slug", slug);
    return { ...this.#slugView(rec), duplicate: false };
  }

  /** Never kill-switch gated: a tenant can always give a name up. */
  releaseSlug({ tenantId, slug: raw, actorId = null, reason = null } = {}) {
    tenantId = this.#requireTenant(tenantId);
    const slug = normalizeSlugShape(raw);
    const rec = this.store.slugs.get(slug);
    if (!rec || rec.status !== "active" || rec.tenantId !== tenantId) {
      fail("SLUG_NOT_YOURS", `slug "${slug}" is not an active slug of this tenant`, { slug });
    }
    rec.status = "released";
    rec.releasedAt = this.#iso();
    rec.reuseBanUntil = this.#iso(new Date(this.now().getTime() + this.slugReuseBanDays * DAY_MS));
    this.#audit(actorId, tenantId, "slug.released", "slug", slug, { reason });
    return this.#slugView(rec);
  }

  renameSlug({ tenantId, newSlug, actorId = null } = {}) {
    this.killSwitch.assertEnabled("slugClaim");
    tenantId = this.#requireTenant(tenantId);
    const current = this.#activeSlugOf(tenantId);
    if (!current) fail("SLUG_NOT_YOURS", "tenant has no active slug to rename");
    // Validate the new name fully before touching the old one.
    const slug = normalizeSlug(newSlug, this.#dynamicReserved());
    if (slug === current.slug) return { ...this.#slugView(current), duplicate: true };
    const check = this.checkSlug(slug, { tenantId });
    if (check.status === "taken") fail("SLUG_TAKEN", `slug "${slug}" is already claimed`, { slug });
    if (check.status === "reuse_banned") {
      fail("SLUG_REUSE_BANNED", `slug "${slug}" is under a reuse ban until ${check.reuseBanUntil}`,
        { slug, reuseBanUntil: check.reuseBanUntil });
    }
    if (check.status !== "available") {
      fail("NAME_RESERVED", `slug "${slug}" is reserved`, { slug, reason: check.reason });
    }
    const oldSlug = current.slug;
    this.releaseSlug({ tenantId, slug: oldSlug, actorId, reason: "renamed" });
    const claimed = this.claimSlug({ tenantId, slug, actorId });
    return { ...claimed, previousSlug: oldSlug };
  }

  suggestSlugs(base, { tenantId = null, limit = 5 } = {}) {
    if (typeof base !== "string") return [];
    const stem = base.trim().toLowerCase()
      .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").replace(/-{2,}/g, "-")
      .slice(0, 32).replace(/-+$/, "");
    if (stem.length < 3) return [];
    const candidates = [stem, `${stem}-school`, `${stem}-online`, `${stem}-bd`,
      ...Array.from({ length: 20 }, (_, i) => `${stem}-${i + 2}`)];
    const out = [];
    for (const c of candidates) {
      if (out.length >= limit) break;
      if (this.checkSlug(c, { tenantId }).status === "available") out.push(c);
    }
    return out;
  }

  // ---------- ops: reserved list + bans ----------

  listReserved() {
    const names = [...new Set([...RESERVED_SLUGS, ...this.#dynamicReserved()])].sort();
    return { names, count: names.length };
  }

  /**
   * Add a reserved name. Existing active slugs that now match are reported
   * as conflicts for ops review — never silently revoked.
   */
  addReservedName({ name, by, reason } = {}) {
    if (!by) fail("ACTOR_REQUIRED", "adding a reserved name requires an actor (by)");
    if (!reason) fail("REASON_REQUIRED", "adding a reserved name requires a reason");
    const slug = normalizeSlugShape(name);
    if (!this.store.dynamicReserved.has(slug)) {
      this.store.dynamicReserved.set(slug, { name: slug, addedBy: by, reason, addedAt: this.#iso() });
      this.#audit(by, null, "reserved.added", "reserved_name", slug, { reason });
    }
    const conflicts = [...this.store.slugs.values()]
      .filter((r) => r.status === "active" && checkReserved(r.slug, [slug]).reserved)
      .map((r) => r.slug);
    return { name: slug, conflicts };
  }

  /** Ops ban (abuse/impersonation): active claim ends, name never reusable. */
  banSlug({ slug: raw, by, reason } = {}) {
    if (!by) fail("ACTOR_REQUIRED", "banning a slug requires an actor (by)");
    if (!reason) fail("REASON_REQUIRED", "banning a slug requires a reason");
    const slug = normalizeSlugShape(raw);
    const rec = this.store.slugs.get(slug) ?? {
      slug, tenantId: null, status: "released", claimedAt: null,
      releasedAt: null, reuseBanUntil: null,
    };
    const previousTenantId = rec.status === "active" ? rec.tenantId : null;
    rec.status = "banned";
    rec.releasedAt = rec.releasedAt ?? this.#iso();
    rec.reuseBanUntil = null; // permanent
    this.store.slugs.set(slug, rec);
    this.#audit(by, previousTenantId, "slug.banned", "slug", slug, { reason });
    return { ...this.#slugView(rec), previousTenantId };
  }

  liftSlugBan({ slug: raw, by, reason } = {}) {
    if (!by) fail("ACTOR_REQUIRED", "lifting a slug ban requires an actor (by)");
    if (!reason) fail("REASON_REQUIRED", "lifting a slug ban requires a reason");
    const slug = normalizeSlugShape(raw);
    const rec = this.store.slugs.get(slug);
    if (!rec || rec.status !== "banned") fail("SLUG_NOT_BANNED", `slug "${slug}" is not banned`, { slug });
    rec.status = "released";
    rec.releasedAt = this.#iso();
    // Even after a lift, the reuse ban runs: old links must not land on a
    // new owner immediately.
    rec.reuseBanUntil = this.#iso(new Date(this.now().getTime() + this.slugReuseBanDays * DAY_MS));
    this.#audit(by, rec.tenantId, "slug.ban_lifted", "slug", slug, { reason });
    return this.#slugView(rec);
  }

  // ---------- custom domains ----------

  #liveDomain(domain) {
    let found = null;
    for (const rec of this.store.customDomains.values()) {
      if (rec.domain === domain && rec.status !== "removed") found = rec;
    }
    return found;
  }
  #latestDomain(domain) {
    let found = null;
    for (const rec of this.store.customDomains.values()) {
      if (rec.domain === domain) found = rec;
    }
    return found;
  }
  #expireStalePending(rec) {
    if (rec.status === "pending_dns" && rec.tokenExpiresAt &&
        new Date(rec.tokenExpiresAt) <= this.now()) {
      rec.status = "verification_expired";
      rec.lastCheckOutcome = "token_expired";
      rec.updatedAt = this.#iso();
      this.#audit(null, rec.tenantId, "domain.verification_expired", "custom_domain", rec.id);
      return true;
    }
    return false;
  }
  /** Sweep: free pending claims whose verification window has closed. */
  expireStalePending() {
    let count = 0;
    for (const rec of this.store.customDomains.values()) {
      if (this.#expireStalePending(rec)) count++;
    }
    return { expired: count };
  }
  #refreshSslExpiry(rec) {
    if (rec.sslStatus === "active" && rec.sslExpiresAt &&
        new Date(rec.sslExpiresAt) <= this.now()) {
      rec.sslStatus = "expired";
      rec.sslReason = "certificate_expired";
      rec.updatedAt = this.#iso();
    }
  }
  #servable(rec) {
    this.#refreshSslExpiry(rec);
    if (rec.status !== "verified") return { servable: false, reason: rec.status };
    if (rec.sslStatus !== "active") {
      return { servable: false, reason: `ssl_${rec.sslStatus}` };
    }
    if (rec.routingStatus !== "confirmed") {
      return { servable: false, reason: "routing_not_confirmed" };
    }
    return { servable: true, reason: null };
  }
  #domainView(rec) {
    const { servable, reason } = this.#servable(rec);
    return {
      id: rec.id, tenantId: rec.tenantId, domain: rec.domain, status: rec.status,
      txtRecordName: verificationRecordName(rec.domain),
      // The token value is shown once at issuance; only its hash is stored.
      txtRecordValue: null,
      tokenExpiresAt: rec.tokenExpiresAt, verifiedAt: rec.verifiedAt,
      lastCheckedAt: rec.lastCheckedAt, lastCheckOutcome: rec.lastCheckOutcome,
      attempts: rec.attempts,
      sslStatus: rec.sslStatus, sslReason: rec.sslReason,
      sslExpiresAt: rec.sslExpiresAt, sslIssuer: rec.sslIssuer,
      routingStatus: rec.routingStatus,
      servable, notServableReason: reason,
      createdAt: rec.createdAt, updatedAt: rec.updatedAt,
      removedAt: rec.removedAt, reuseBanUntil: rec.reuseBanUntil,
    };
  }
  #ownDomain(tenantId, domainRaw) {
    const domain = normalizeDomain(domainRaw, { rootDomain: this.rootDomain });
    const rec = this.#liveDomain(domain);
    if (!rec || rec.tenantId !== tenantId) {
      fail("DOMAIN_NOT_YOURS", `domain "${domain}" is not a live custom domain of this tenant`, { domain });
    }
    return rec;
  }
  getCustomDomain({ tenantId, domain } = {}) {
    tenantId = this.#requireTenant(tenantId);
    const rec = this.#ownDomain(tenantId, domain);
    this.#expireStalePending(rec);
    return this.#domainView(rec);
  }
  listCustomDomains(tenantId) {
    tenantId = this.#requireTenant(tenantId);
    return [...this.store.customDomains.values()]
      .filter((r) => r.tenantId === tenantId && r.status !== "removed")
      .map((r) => { this.#expireStalePending(r); return this.#domainView(r); });
  }

  #issueToken(rec) {
    const token = this.tokenGen();
    rec.tokenHash = sha256(token);
    rec.tokenExpiresAt = this.#iso(
      new Date(this.now().getTime() + this.verificationTtlDays * DAY_MS));
    return {
      name: verificationRecordName(rec.domain), type: "TXT",
      value: verificationRecordValue(token),
    };
  }

  addCustomDomain({ tenantId, domain: raw, actorId = null } = {}) {
    this.killSwitch.assertEnabled("customDomain");
    tenantId = this.#requireTenant(tenantId);
    const domain = normalizeDomain(raw, { rootDomain: this.rootDomain });
    const live = this.#liveDomain(domain);
    if (live) this.#expireStalePending(live);
    if (live && live.status !== "verification_expired") {
      if (live.tenantId === tenantId) {
        fail("DOMAIN_ALREADY_ADDED",
          `domain "${domain}" is already added (status ${live.status}); reissue verification if the TXT value was lost`,
          { domain, status: live.status });
      }
      // Pending or verified by someone else: no takeover, no owner leak.
      // A pending claim frees itself when its verification window closes.
      fail("DOMAIN_TAKEN", `domain "${domain}" is already claimed`, { domain });
    }
    if (live && live.status === "verification_expired" && live.tenantId !== tenantId) {
      // Expired pending claim by another tenant: retire it, domain is free.
      live.status = "removed";
      live.removedAt = this.#iso();
      live.reuseBanUntil = null; // never verified => no reuse ban
      this.#audit(actorId, live.tenantId, "domain.pending_claim_expired", "custom_domain", live.id);
    }
    if (live && live.status === "verification_expired" && live.tenantId === tenantId) {
      fail("DOMAIN_ALREADY_ADDED",
        `domain "${domain}" is already added but its verification expired; reissue verification`,
        { domain, status: live.status });
    }
    const latest = this.#latestDomain(domain);
    if (latest && latest.status === "removed" && latest.reuseBanUntil &&
        new Date(latest.reuseBanUntil) > this.now() && latest.tenantId !== tenantId) {
      fail("DOMAIN_REUSE_BANNED",
        `domain "${domain}" was removed by its previous owner and cannot be claimed by another tenant until ${latest.reuseBanUntil}`,
        { domain, reuseBanUntil: latest.reuseBanUntil });
    }
    const liveCount = [...this.store.customDomains.values()]
      .filter((r) => r.tenantId === tenantId && r.status !== "removed").length;
    if (liveCount >= this.maxCustomDomainsPerTenant) {
      fail("DOMAIN_LIMIT", `tenant already has ${liveCount} custom domains (max ${this.maxCustomDomainsPerTenant})`);
    }
    const rec = {
      id: `dom_${++this.seq}`, tenantId, domain, status: "pending_dns",
      tokenHash: null, tokenExpiresAt: null, verifiedAt: null, verifiedEver: false,
      lastCheckedAt: null, lastCheckOutcome: null, attempts: 0,
      sslStatus: "not_started", sslReason: "awaiting_dns_verification",
      sslExpiresAt: null, sslIssuer: null, sslCheckedAt: null,
      routingStatus: "not_checked", routingEvidence: null,
      createdAt: this.#iso(), updatedAt: this.#iso(),
      removedAt: null, reuseBanUntil: null,
    };
    const txtRecord = this.#issueToken(rec);
    this.store.customDomains.set(rec.id, rec);
    this.#audit(actorId, tenantId, "domain.added", "custom_domain", rec.id, { domain });
    return { ...this.#domainView(rec), txtRecord };
  }

  reissueVerification({ tenantId, domain, actorId = null } = {}) {
    this.killSwitch.assertEnabled("customDomain");
    tenantId = this.#requireTenant(tenantId);
    const rec = this.#ownDomain(tenantId, domain);
    if (rec.status === "verified") {
      fail("DOMAIN_ALREADY_VERIFIED", `domain "${rec.domain}" is already verified`, { domain: rec.domain });
    }
    const txtRecord = this.#issueToken(rec); // old token stops working now
    rec.status = "pending_dns";
    rec.attempts = 0;
    rec.lastCheckedAt = null;
    rec.lastCheckOutcome = null;
    rec.updatedAt = this.#iso();
    this.#audit(actorId, tenantId, "domain.verification_reissued", "custom_domain", rec.id);
    return { ...this.#domainView(rec), txtRecord };
  }

  /**
   * Real DNS TXT check through the injected resolver. Also the periodic
   * re-check for verified domains: if the TXT record disappears, the
   * domain drops to `verification_lost` and stops being servable
   * (dangling-domain takeover defence). A transient resolver failure
   * never degrades a verified domain and never verifies a pending one.
   */
  async verifyCustomDomain({ tenantId, domain, actorId = null } = {}) {
    this.killSwitch.assertEnabled("dnsVerification");
    tenantId = this.#requireTenant(tenantId);
    const rec = this.#ownDomain(tenantId, domain);
    const wasVerified = rec.status === "verified";
    if (!wasVerified && this.#expireStalePending(rec)) {
      return { domain: this.#domainView(rec), outcome: "token_expired", checkedAt: this.#iso() };
    }
    if (rec.status === "verification_expired" ||
        (rec.status === "verification_lost" && rec.tokenExpiresAt &&
         new Date(rec.tokenExpiresAt) <= this.now())) {
      // A lost domain whose token has also expired must reissue: an old
      // leaked TXT value must not resurrect it.
      rec.status = "verification_expired";
      rec.lastCheckOutcome = "token_expired";
      rec.updatedAt = this.#iso();
      return { domain: this.#domainView(rec), outcome: "token_expired", checkedAt: this.#iso() };
    }
    if (rec.lastCheckedAt && this.verifyCooldownMs > 0) {
      const elapsed = this.now().getTime() - new Date(rec.lastCheckedAt).getTime();
      if (elapsed < this.verifyCooldownMs) {
        fail("VERIFY_TOO_SOON", "DNS verification was checked too recently; wait before retrying",
          { retryAfterSeconds: Math.ceil((this.verifyCooldownMs - elapsed) / 1000) });
      }
    }
    rec.attempts += 1;
    rec.lastCheckedAt = this.#iso();
    rec.updatedAt = this.#iso();

    if (!this.dnsResolver) {
      rec.lastCheckOutcome = "dns_resolver_not_configured";
      this.#audit(actorId, tenantId, "domain.verify_no_resolver", "custom_domain", rec.id);
      return { domain: this.#domainView(rec), outcome: rec.lastCheckOutcome, checkedAt: rec.lastCheckedAt };
    }

    let records;
    try {
      records = await this.dnsResolver(verificationRecordName(rec.domain));
    } catch (err) {
      const code = typeof err?.code === "string" && /^[A-Z0-9_]+$/.test(err.code)
        ? err.code : "resolver_error";
      if (code === "ENOTFOUND" || code === "ENODATA") {
        return this.#txtAbsent(rec, actorId, "txt_not_found");
      }
      rec.lastCheckOutcome = "dns_lookup_failed";
      this.#audit(actorId, tenantId, "domain.verify_lookup_failed", "custom_domain", rec.id, { code });
      return { domain: this.#domainView(rec), outcome: "dns_lookup_failed",
        detail: code, checkedAt: rec.lastCheckedAt };
    }

    const values = (Array.isArray(records) ? records : [])
      .map((r) => (Array.isArray(r) ? r.join("") : String(r)).trim());
    const expected = Buffer.from(rec.tokenHash, "hex");
    const matched = values.some((v) => {
      if (!v.startsWith("main-verify=")) return false;
      const got = Buffer.from(sha256(v.slice("main-verify=".length)), "hex");
      return got.length === expected.length && timingSafeEqual(got, expected);
    });

    if (matched) {
      rec.status = "verified";
      rec.verifiedEver = true;
      rec.verifiedAt = rec.verifiedAt ?? this.#iso();
      rec.lastCheckOutcome = "txt_matched";
      if (rec.sslStatus === "not_started") {
        rec.sslStatus = "pending";
        rec.sslReason = this.sslProvider
          ? "awaiting_ssl_provisioning" : "ssl_provider_not_configured";
      }
      rec.updatedAt = this.#iso();
      this.#audit(actorId, tenantId, "domain.verified", "custom_domain", rec.id);
      return { domain: this.#domainView(rec), outcome: "txt_matched", checkedAt: rec.lastCheckedAt };
    }
    return this.#txtAbsent(rec, actorId,
      values.length ? "txt_mismatch" : "txt_not_found");
  }

  #txtAbsent(rec, actorId, outcome) {
    rec.lastCheckOutcome = outcome;
    if (rec.status === "verified") {
      rec.status = "verification_lost";
      rec.updatedAt = this.#iso();
      this.#audit(actorId, rec.tenantId, "domain.verification_lost", "custom_domain", rec.id, { outcome });
    } else {
      this.#audit(actorId, rec.tenantId, "domain.verify_pending", "custom_domain", rec.id, { outcome });
    }
    return { domain: this.#domainView(rec), outcome, checkedAt: rec.lastCheckedAt };
  }

  /**
   * Ask the SSL provider for a certificate. Without a provider the domain
   * stays honestly `pending`/`ssl_provider_not_configured`. A provider
   * claiming `active` without a future expiry + issuer is not believed.
   */
  async requestSsl({ tenantId, domain, actorId = null } = {}) {
    this.killSwitch.assertEnabled("sslProvisioning");
    tenantId = this.#requireTenant(tenantId);
    const rec = this.#ownDomain(tenantId, domain);
    this.#expireStalePending(rec);
    if (rec.status !== "verified") {
      fail("SSL_NOT_ELIGIBLE",
        `SSL requires a verified domain; "${rec.domain}" is ${rec.status}`,
        { domain: rec.domain, status: rec.status });
    }
    this.#refreshSslExpiry(rec);
    if (rec.sslStatus === "active") return this.#domainView(rec);
    rec.sslCheckedAt = this.#iso();
    if (!this.sslProvider) {
      rec.sslStatus = "pending";
      rec.sslReason = "ssl_provider_not_configured";
      rec.updatedAt = this.#iso();
      this.#audit(actorId, tenantId, "domain.ssl_no_provider", "custom_domain", rec.id);
      return this.#domainView(rec);
    }
    let result;
    try {
      result = await this.sslProvider({ domain: rec.domain, tenantId });
    } catch (err) {
      rec.sslStatus = "pending";
      rec.sslReason = "ssl_provider_error";
      rec.updatedAt = this.#iso();
      const code = typeof err?.code === "string" && /^[A-Z0-9_]+$/.test(err.code)
        ? err.code : "provider_error";
      this.#audit(actorId, tenantId, "domain.ssl_provider_error", "custom_domain", rec.id, { code });
      return this.#domainView(rec);
    }
    if (result?.status === "active") {
      const expires = result.expiresAt ? new Date(result.expiresAt) : null;
      if (!expires || Number.isNaN(expires.getTime()) || expires <= this.now() ||
          typeof result.issuer !== "string" || !result.issuer.trim()) {
        rec.sslStatus = "failed";
        rec.sslReason = "invalid_provider_response";
      } else {
        rec.sslStatus = "active";
        rec.sslReason = null;
        rec.sslExpiresAt = expires.toISOString();
        rec.sslIssuer = result.issuer.trim().slice(0, 200);
      }
    } else if (result?.status === "pending") {
      rec.sslStatus = "pending";
      rec.sslReason = "provider_pending";
    } else if (result?.status === "failed") {
      rec.sslStatus = "failed";
      rec.sslReason = typeof result.reason === "string" && result.reason.trim()
        ? result.reason.trim().slice(0, 200) : "provider_failed";
    } else {
      rec.sslStatus = "failed";
      rec.sslReason = "invalid_provider_response";
    }
    rec.updatedAt = this.#iso();
    this.#audit(actorId, tenantId, `domain.ssl_${rec.sslStatus}`, "custom_domain", rec.id,
      { reason: rec.sslReason });
    return this.#domainView(rec);
  }
  refreshSsl(args) { return this.requestSsl(args); }

  /** Routing proof is the parent app's observation, recorded with evidence. */
  markRoutingConfirmed({ domain: raw, by, evidence } = {}) {
    if (!by) fail("ACTOR_REQUIRED", "confirming routing requires an actor (by)");
    if (!evidence || typeof evidence !== "string" || !evidence.trim()) {
      fail("EVIDENCE_REQUIRED", "confirming routing requires recorded evidence (e.g. observed CNAME target)");
    }
    const domain = normalizeDomain(raw, { rootDomain: this.rootDomain });
    const rec = this.#liveDomain(domain);
    if (!rec) fail("DOMAIN_NOT_FOUND", `domain "${domain}" is not claimed`, { domain });
    if (rec.status !== "verified") {
      fail("ROUTING_NOT_ELIGIBLE",
        `routing can only be confirmed for a verified domain; "${domain}" is ${rec.status}`,
        { domain, status: rec.status });
    }
    rec.routingStatus = "confirmed";
    rec.routingEvidence = evidence.trim().slice(0, 500);
    rec.updatedAt = this.#iso();
    this.#audit(by, rec.tenantId, "domain.routing_confirmed", "custom_domain", rec.id);
    return this.#domainView(rec);
  }

  markRoutingLost({ domain: raw, by, reason } = {}) {
    if (!by) fail("ACTOR_REQUIRED", "marking routing lost requires an actor (by)");
    if (!reason) fail("REASON_REQUIRED", "marking routing lost requires a reason");
    const domain = normalizeDomain(raw, { rootDomain: this.rootDomain });
    const rec = this.#liveDomain(domain);
    if (!rec) fail("DOMAIN_NOT_FOUND", `domain "${domain}" is not claimed`, { domain });
    rec.routingStatus = "not_checked";
    rec.routingEvidence = null;
    rec.updatedAt = this.#iso();
    this.#audit(by, rec.tenantId, "domain.routing_lost", "custom_domain", rec.id, { reason });
    return this.#domainView(rec);
  }

  /** Never kill-switch gated. Verified domains leave a reuse-ban tombstone. */
  removeCustomDomain({ tenantId, domain, actorId = null, reason = null } = {}) {
    tenantId = this.#requireTenant(tenantId);
    const rec = this.#ownDomain(tenantId, domain);
    rec.status = "removed";
    rec.removedAt = this.#iso();
    rec.reuseBanUntil = rec.verifiedEver
      ? this.#iso(new Date(this.now().getTime() + this.domainReuseBanDays * DAY_MS))
      : null;
    rec.sslStatus = "not_started";
    rec.sslReason = "domain_removed";
    rec.sslExpiresAt = null;
    rec.sslIssuer = null;
    rec.routingStatus = "not_checked";
    rec.routingEvidence = null;
    rec.updatedAt = this.#iso();
    this.#audit(actorId, tenantId, "domain.removed", "custom_domain", rec.id, { reason });
    return this.#domainView(rec);
  }

  // ---------- resolution ----------

  /**
   * Resolve an inbound Host header. Only an exact active slug or a fully
   * verified + SSL-active + routing-confirmed custom domain is servable.
   * Everything else says why not; unknown hosts get no tenant data.
   */
  resolveHost(hostRaw, { rootDomain = this.rootDomain } = {}) {
    if (!this.killSwitch.isEnabled("resolution")) {
      return { kind: "disabled", servable: false, reason: "module_disabled" };
    }
    if (typeof hostRaw !== "string" || !hostRaw.trim()) {
      return { kind: "invalid_host", servable: false, reason: "missing_host" };
    }
    let host = hostRaw.trim().toLowerCase();
    if (/[\s/@_\\]/.test(host) || host.startsWith("[")) {
      return { kind: "invalid_host", servable: false, reason: "malformed_host" };
    }
    host = host.split(":")[0].replace(/\.$/, "");
    const root = rootDomain ? String(rootDomain).trim().toLowerCase().replace(/\.$/, "") : null;

    if (root && host === root) return { kind: "platform_root", servable: true, reason: null };

    const label = root ? parseHostLabel(host, root) : null;
    if (label) {
      if (checkReserved(label, this.#dynamicReserved()).reserved) {
        return { kind: "system", servable: true, slug: label, reason: null };
      }
      const rec = this.store.slugs.get(label);
      if (!rec) return { kind: "not_found", servable: false, slug: label, reason: "unknown_slug" };
      if (rec.status === "active") {
        return { kind: "tenant", servable: true, slug: label, tenantId: rec.tenantId, reason: null };
      }
      // Released/banned: gone, never redirected to any new owner.
      return { kind: "gone", servable: false, slug: label,
        reason: rec.status === "banned" ? "slug_banned" : "slug_released" };
    }
    if (root && host.endsWith(`.${root}`)) {
      // Nested or malformed label under our root: never tenant data.
      return { kind: "invalid_host", servable: false, reason: "malformed_subdomain" };
    }

    const rec = this.#liveDomain(host);
    if (!rec) return { kind: "not_found", servable: false, reason: "unknown_host" };
    this.#expireStalePending(rec);
    const { servable, reason } = this.#servable(rec);
    return {
      kind: "custom_domain", servable, domain: rec.domain, reason,
      // Tenant identity is only exposed once the domain is proven + servable.
      ...(servable ? { tenantId: rec.tenantId } : {}),
    };
  }
}
