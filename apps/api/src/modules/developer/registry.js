import { DeveloperError } from "./errors.js";
import { validateManifest } from "./manifest.js";
import { compareSemver } from "./semver.js";
import { KillSwitch } from "./kill-switch.js";
const fail = (c, m) => { throw new DeveloperError(c, m); };
/**
 * In-memory reference registry. Production swaps the Maps for DB tables;
 * the state machine and ownership rules here are the contract:
 * submitted -> approved|rejected -> published -> yanked; versions immutable.
 */
export class DeveloperRegistry {
  constructor({ now = () => new Date().toISOString(), killSwitch = null } = {}) {
    this.now = now; this.developers = new Map(); this.listings = new Map();
    this.killSwitch = killSwitch ?? new KillSwitch({ now });
  }
  registerDeveloper({ id, name, email }) {
    this.killSwitch.assertEnabled("registration");
    if (!id || !name) fail("INVALID_DEVELOPER", "id and name are required");
    if (typeof email !== "string" || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail("INVALID_EMAIL", "valid email required");
    if (this.developers.has(id)) fail("DUPLICATE_DEVELOPER", `developer exists: ${id}`);
    const dev = { id, name, email, createdAt: this.now() };
    this.developers.set(id, dev); return { ...dev };
  }
  #listing(slug) { const l = this.listings.get(slug); if (!l) fail("NOT_FOUND", `no listing: ${slug}`); return l; }
  #owned(devId, slug) { const l = this.#listing(slug); if (l.ownerId !== devId) fail("FORBIDDEN", "not the listing owner"); return l; }
  createListing(devId, manifest) {
    this.killSwitch.assertEnabled("publishing");
    if (!this.developers.has(devId)) fail("NOT_FOUND", `no developer: ${devId}`);
    const v = validateManifest(manifest);
    if (!v.ok) fail("INVALID_MANIFEST", v.errors.join("; "));
    if (this.listings.has(manifest.slug)) fail("DUPLICATE_SLUG", `slug taken: ${manifest.slug}`);
    const listing = { slug: manifest.slug, kind: manifest.kind, ownerId: devId, currentVersion: null, publishedHistory: [], versions: new Map() };
    this.listings.set(manifest.slug, listing);
    this.#addVersion(listing, manifest);
    return this.getListing(manifest.slug);
  }
  #addVersion(listing, manifest) {
    if (listing.versions.has(manifest.version)) fail("VERSION_IMMUTABLE", `version already exists: ${manifest.version}`);
    for (const existing of listing.versions.keys())
      if (compareSemver(manifest.version, existing) <= 0) fail("VERSION_NOT_NEWER", `version ${manifest.version} must exceed ${existing}`);
    listing.versions.set(manifest.version, { manifest: structuredClone(manifest), status: "submitted", submittedAt: this.now(), review: null });
  }
  submitVersion(devId, slug, manifest) {
    this.killSwitch.assertEnabled("publishing");
    const listing = this.#owned(devId, slug);
    const v = validateManifest(manifest);
    if (!v.ok) fail("INVALID_MANIFEST", v.errors.join("; "));
    if (manifest.slug !== slug || manifest.kind !== listing.kind) fail("MANIFEST_MISMATCH", "slug/kind must match the listing");
    this.#addVersion(listing, manifest);
    return this.getListing(slug);
  }
  review(slug, version, { reviewerId, decision, reason = null }) {
    this.killSwitch.assertEnabled("publishing");
    const listing = this.#listing(slug);
    if (reviewerId === listing.ownerId) fail("SELF_REVIEW", "owner cannot review own submission");
    const rec = listing.versions.get(version);
    if (!rec) fail("NOT_FOUND", `no version ${version}`);
    if (rec.status !== "submitted") fail("INVALID_TRANSITION", `cannot review from status ${rec.status}`);
    if (!["approved", "rejected"].includes(decision)) fail("INVALID_DECISION", "decision must be approved or rejected");
    if (decision === "rejected" && !reason) fail("REASON_REQUIRED", "rejection requires a reason");
    rec.status = decision; rec.review = { reviewerId, decision, reason, at: this.now() };
    return this.getListing(slug);
  }
  publish(devId, slug, version) {
    this.killSwitch.assertEnabled("publishing");
    const listing = this.#owned(devId, slug);
    const rec = listing.versions.get(version);
    if (!rec) fail("NOT_FOUND", `no version ${version}`);
    if (rec.status !== "approved") fail("INVALID_TRANSITION", `only approved versions publish (now ${rec.status})`);
    rec.status = "published"; listing.currentVersion = version; listing.publishedHistory.push(version);
    return this.getListing(slug);
  }
  yank(slug, version, { by, reason }) {
    this.killSwitch.assertEnabled("module");
    const listing = this.#listing(slug);
    const rec = listing.versions.get(version);
    if (!rec || rec.status !== "published") fail("INVALID_TRANSITION", "only a published version can be yanked");
    if (!reason) fail("REASON_REQUIRED", "yank requires a reason");
    rec.status = "yanked"; rec.yank = { by, reason, at: this.now() };
    if (listing.currentVersion === version) {
      const fallback = [...listing.publishedHistory].reverse().find((v) => listing.versions.get(v).status === "published");
      listing.currentVersion = fallback ?? null;
    }
    return this.getListing(slug);
  }
  rollback(devId, slug, toVersion) {
    this.killSwitch.assertEnabled("publishing");
    const listing = this.#owned(devId, slug);
    const rec = listing.versions.get(toVersion);
    if (!rec || rec.status !== "published") fail("INVALID_TRANSITION", "rollback target must be a published (not yanked) version");
    listing.currentVersion = toVersion; listing.publishedHistory.push(toVersion);
    return this.getListing(slug);
  }
  canInstall(slug) { const l = this.listings.get(slug); return !!l && l.currentVersion !== null; }
  getListing(slug) {
    const l = this.#listing(slug);
    return { slug: l.slug, kind: l.kind, ownerId: l.ownerId, currentVersion: l.currentVersion,
      versions: [...l.versions.entries()].map(([version, r]) => ({ version, status: r.status, review: r.review })) };
  }
}
/** Exact integer split; platform share rounded, developer keeps the remainder. */
export function revenueSplit(amountMinor, platformBps) {
  if (!Number.isInteger(amountMinor) || amountMinor < 0) fail("INVALID_AMOUNT", "amountMinor must be a non-negative integer");
  if (!Number.isInteger(platformBps) || platformBps < 0 || platformBps > 10000) fail("INVALID_BPS", "platformBps must be 0-10000");
  const platformMinor = Math.round((amountMinor * platformBps) / 10000);
  return { platformMinor, developerMinor: amountMinor - platformMinor };
}
