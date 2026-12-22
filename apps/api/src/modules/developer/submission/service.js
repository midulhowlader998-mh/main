// Submission intake service (steps 571-575).
//
// Intake only: submission is the START of review, never publication.
// State machine: draft -> submitted -> in_review, with check_failed
// (automated checks stopped it; fix and resubmit the same version) and
// withdrawn (developer pulled it; review stops). Approval/rejection
// and directory listing belong to later topics and do not exist here.
//
// Honest boundaries:
// - Declarative manifests only; code/script/eval and secrets rejected.
// - Original-work attestation required; a structural fingerprint match
//   with another developer's work puts the submission on copy-suspicion
//   hold in `submitted` — it does not enter review until a reviewer
//   (never the owner) clears the hold with a reason. A fingerprint
//   match is suspicion, not proof.
// - Private submissions stay private: only the owner and review staff
//   can read them, and no public listing exists here at all. Even a
//   public-visibility submission is invisible to others until later
//   review + directory steps publish it.
// - The file/package port is injected by the coordinator. Unbound
//   means an honest 503 PACKAGE_PORT_UNBOUND and no state change —
//   never a fake "uploaded". A bound port must return a receipt whose
//   size/hash match the declaration, or nothing is attached.
// - Tenant isolation: a developer reads only own-tenant submissions;
//   cross-tenant or other-developer access answers NOT_FOUND.
// - Audit entries carry ids/states/codes only — never manifest bodies,
//   source declarations, storage references or secrets.
import { fail } from "./errors.js";
import {
  KINDS, isObj, assertDeclarative, validateManifest,
  validatePackageDescriptor, compareVersion, submissionFingerprint, hashOf,
} from "./manifest.js";

export { KINDS };
export const SUBMISSION_STATES = Object.freeze([
  "draft", "check_failed", "submitted", "in_review", "withdrawn",
]);
export const ACTIVE_STATES = Object.freeze(["draft", "check_failed", "submitted", "in_review"]);
export const ROLES = Object.freeze([
  "developer", "theme_developer", "plugin_developer", "app_developer",
  "reviewer", "security_operator", "super_admin",
]);
const DEVELOPER_ROLES = ["developer", "theme_developer", "plugin_developer", "app_developer"];
const STAFF_ROLES = ["reviewer", "security_operator", "super_admin"];
const FORBIDDEN_BODY = [
  "tenantId", "tenant_id", "actorId", "actor_id", "role", "state",
  "status", "ownerId", "developerId", "hold", "copySuspect",
  "fingerprint", "checks", "storageRef", "reviewState", "approved",
];
const ASSET_KINDS = ["screenshot", "icon"];
const CHECK_NAMES = [
  "manifest_declarative", "original_work_attestation", "slug_version",
  "package_present", "package_hash_match", "assets_present",
  "pricing_consistent", "copy_fingerprint",
];

export function createSubmissionService({
  packagePort = null, // { store({purpose,...}) -> {storageRef,sizeBytes,sha256} }
  limits = {},
  now = () => Date.now(),
  moduleEnabled = true,
} = {}) {
  const L = {
    maxPackageBytes: limits.maxPackageBytes ?? 50 * 1024 * 1024,
    maxPackageFiles: limits.maxPackageFiles ?? 500,
    maxAssets: limits.maxAssets ?? 10,
    maxActiveDrafts: limits.maxActiveDrafts ?? 10,
    windowMs: limits.windowMs ?? 60 * 60 * 1000,
    maxCreatesPerWindow: limits.maxCreatesPerWindow ?? 20,
    maxSubmitsPerWindow: limits.maxSubmitsPerWindow ?? 30,
    maxPackageAttemptsPerWindow: limits.maxPackageAttemptsPerWindow ?? 30,
    maxUpdatesPerWindow: limits.maxUpdatesPerWindow ?? 60,
  };
  for (const [k, v] of Object.entries(L))
    if (!Number.isInteger(v) || v <= 0) fail("VALIDATION", `limit ${k} must be a positive integer`);

  const submissions = new Map(); // id -> record
  const idempotentCreates = new Map(); // actorId:key -> {hash, id}
  const attempts = new Map(); // actorId:action -> [timestamps]
  const audit = [];
  let seq = 0, idSeq = 0;
  let writesEnabled = moduleEnabled !== false;

  const log = (type, actor, sub, extra = {}) => audit.push({
    seq: ++seq, type, actorId: actor.actorId, role: actor.role,
    tenantId: actor.tenantId, submissionId: sub?.id ?? null,
    slug: sub?.manifest.slug ?? null, kind: sub?.manifest.kind ?? null,
    version: sub?.manifest.version ?? null, ...extra,
  });
  const assertWrites = () => {
    if (!writesEnabled) fail("MODULE_DISABLED", "submission writes disabled", 503);
  };
  const requireActor = (actor) => {
    if (!actor?.actorId || !actor?.tenantId || !ROLES.includes(actor.role))
      fail("FORBIDDEN", "authenticated actor with tenant and known role required", 403);
  };
  const requireRole = (actor, roles) => {
    requireActor(actor);
    if (!roles.includes(actor.role)) fail("FORBIDDEN", `role ${actor.role} cannot do this`, 403);
  };
  function rejectForbidden(body) {
    if (!isObj(body)) fail("VALIDATION", "body must be an object");
    for (const f of FORBIDDEN_BODY)
      if (Object.hasOwn(body, f)) fail("FORBIDDEN_FIELD", `field must not be submitted: ${f}`);
    assertDeclarative(body);
  }
  function rateLimit(actor, action, max) {
    const key = `${actor.actorId}:${action}`;
    const t = now();
    const recent = (attempts.get(key) ?? []).filter((x) => t - x < L.windowMs);
    if (recent.length >= max) {
      attempts.set(key, recent);
      fail("RATE_LIMITED", `too many ${action} attempts`, 429);
    }
    recent.push(t);
    attempts.set(key, recent);
  }
  const isOwner = (actor, sub) =>
    sub.developerId === actor.actorId && sub.tenantId === actor.tenantId;
  // Cross-tenant / other-developer access is indistinguishable from
  // a missing submission. Staff read for review; nobody else reads.
  function getVisible(actor, id) {
    const sub = submissions.get(id);
    if (!sub || (!isOwner(actor, sub) && !STAFF_ROLES.includes(actor.role)))
      fail("NOT_FOUND", "submission not found", 404);
    return sub;
  }
  function getOwn(actor, id) {
    const sub = submissions.get(id);
    if (!sub || !isOwner(actor, sub)) fail("NOT_FOUND", "submission not found", 404);
    return sub;
  }
  const publicView = (sub, actor) => ({
    id: sub.id, tenantId: sub.tenantId, developerId: sub.developerId,
    state: sub.state, manifest: structuredClone(sub.manifest),
    visibility: sub.manifest.visibility,
    package: sub.pkg ? {
      fileName: sub.pkg.fileName, sizeBytes: sub.pkg.sizeBytes,
      sha256: sub.pkg.sha256, fileCount: sub.pkg.files.length,
      // storageRef is internal; never exposed to any caller.
    } : null,
    assets: sub.assets.map((a) => ({
      kind: a.kind, fileName: a.fileName, sizeBytes: a.sizeBytes, sha256: a.sha256,
    })),
    hold: sub.hold ? { reason: sub.hold.reason, cleared: false } : null,
    checks: sub.checks.map((c) => ({ ...c })),
    history: sub.history.map((h) => ({ ...h })),
    // Suspicion detail (whose work it matched) is staff-only.
    ...(STAFF_ROLES.includes(actor.role) && sub.copySuspectOf
      ? { copySuspectOf: sub.copySuspectOf } : {}),
  });
  const transition = (actor, sub, to, extra = {}) => {
    const from = sub.state;
    sub.state = to;
    sub.history.push({ seq: ++seq, from, to });
    log("submission.state", actor, sub, { from, to, ...extra });
  };

  async function storeViaPort(actor, sub, purpose, descriptor) {
    if (!packagePort || typeof packagePort.store !== "function")
      fail("PACKAGE_PORT_UNBOUND", "file storage port is not bound; nothing was uploaded", 503);
    let receipt;
    try {
      receipt = await packagePort.store({
        purpose, submissionId: sub.id, tenantId: sub.tenantId,
        kind: sub.manifest.kind, slug: sub.manifest.slug,
        version: sub.manifest.version, fileName: descriptor.fileName,
        sizeBytes: descriptor.sizeBytes, sha256: descriptor.sha256,
      });
    } catch {
      fail("PACKAGE_PORT_FAILED", "file storage failed; nothing was attached", 502);
    }
    if (!isObj(receipt) || typeof receipt.storageRef !== "string" || !receipt.storageRef
        || receipt.sizeBytes !== descriptor.sizeBytes || receipt.sha256 !== descriptor.sha256)
      fail("PACKAGE_MISMATCH", "storage receipt does not match the declared size/hash", 422);
    return receipt.storageRef;
  }

  return {
    limits: Object.freeze({ ...L }),
    packagePortBound: () => Boolean(packagePort && typeof packagePort.store === "function"),

    // ---- developer: draft intake (step 572) ----
    createDraft(actor, body = {}) {
      requireRole(actor, DEVELOPER_ROLES);
      assertWrites(); rejectForbidden(body);
      const manifest = validateManifest(body.manifest);
      const idemKey = body.idempotencyKey;
      if (idemKey !== undefined && (typeof idemKey !== "string" || !idemKey || idemKey.length > 128))
        fail("VALIDATION", "idempotencyKey must be a short string");
      if (idemKey) {
        const prior = idempotentCreates.get(`${actor.actorId}:${idemKey}`);
        if (prior) {
          if (prior.hash !== hashOf(manifest))
            fail("IDEMPOTENCY_CONFLICT", "idempotency key reused with a different manifest", 409);
          return publicView(submissions.get(prior.id), actor);
        }
      }
      rateLimit(actor, "create", L.maxCreatesPerWindow);
      const sameKindSlug = [...submissions.values()]
        .filter((s) => s.manifest.kind === manifest.kind && s.manifest.slug === manifest.slug);
      // Slug namespace is per kind; another developer's slug (even a
      // private submission's) cannot be taken over.
      if (sameKindSlug.some((s) => s.developerId !== actor.actorId || s.tenantId !== actor.tenantId))
        fail("DUPLICATE_SLUG", "slug already taken for this kind", 409);
      if (sameKindSlug.some((s) => ACTIVE_STATES.includes(s.state)))
        fail("ACTIVE_SUBMISSION_EXISTS", "an active submission for this slug already exists", 409);
      // Version rules: same version never resubmits once it reached
      // review; a new version must exceed every submitted version.
      // Withdrawn / check-failed work may be corrected and resubmitted.
      const submittedVersions = sameKindSlug
        .filter((s) => ["submitted", "in_review"].includes(s.state)
          || s.history.some((h) => h.to === "submitted" || h.to === "in_review"))
        .map((s) => s.manifest.version);
      if (submittedVersions.includes(manifest.version))
        fail("DUPLICATE_VERSION", "this version was already submitted", 409);
      for (const v of submittedVersions)
        if (compareVersion(manifest.version, v) <= 0)
          fail("VERSION_NOT_GREATER", `version must exceed ${v}`, 409);
      const activeDrafts = [...submissions.values()]
        .filter((s) => isOwner(actor, s) && ["draft", "check_failed"].includes(s.state)).length;
      if (activeDrafts >= L.maxActiveDrafts)
        fail("RATE_LIMITED", "too many active drafts", 429);
      const sub = {
        id: `sub_${++idSeq}`, tenantId: actor.tenantId, developerId: actor.actorId,
        state: "draft", manifest, pkg: null, assets: [], checks: [],
        hold: null, copySuspectOf: null, fingerprint: null,
        history: [{ seq: ++seq, from: null, to: "draft" }], submitKey: null,
      };
      submissions.set(sub.id, sub);
      if (idemKey) idempotentCreates.set(`${actor.actorId}:${idemKey}`,
        { hash: hashOf(manifest), id: sub.id });
      log("submission.draft_created", actor, sub, { to: "draft" });
      return publicView(sub, actor);
    },

    updateDraft(actor, id, body = {}) {
      requireRole(actor, DEVELOPER_ROLES);
      assertWrites(); rejectForbidden(body);
      const sub = getOwn(actor, id);
      if (!["draft", "check_failed"].includes(sub.state))
        fail("INVALID_STATE", `cannot edit a ${sub.state} submission`, 409);
      rateLimit(actor, "update", L.maxUpdatesPerWindow);
      const manifest = validateManifest(body.manifest);
      // Identity of a submission is fixed: kind/slug/version/visibility
      // cannot change under an existing draft (visibility in particular
      // must never flip private -> public by edit).
      for (const f of ["kind", "slug", "version", "visibility"])
        if (manifest[f] !== sub.manifest[f])
          fail("VALIDATION", `${f} cannot change on an existing submission; withdraw and create a new draft`);
      sub.manifest = manifest;
      sub.fingerprint = null;
      log("submission.draft_updated", actor, sub, {});
      return publicView(sub, actor);
    },

    async attachPackage(actor, id, body = {}) {
      requireRole(actor, DEVELOPER_ROLES);
      assertWrites(); rejectForbidden(body);
      const sub = getOwn(actor, id);
      if (!["draft", "check_failed"].includes(sub.state))
        fail("INVALID_STATE", `cannot attach a package to a ${sub.state} submission`, 409);
      rateLimit(actor, "package", L.maxPackageAttemptsPerWindow);
      const descriptor = validatePackageDescriptor(body.package, L);
      const storageRef = await storeViaPort(actor, sub, "package", descriptor);
      sub.pkg = { ...descriptor, storageRef };
      log("submission.package_attached", actor, sub,
        { sizeBytes: descriptor.sizeBytes, fileCount: descriptor.files.length });
      return publicView(sub, actor);
    },

    async attachAsset(actor, id, body = {}) {
      requireRole(actor, DEVELOPER_ROLES);
      assertWrites(); rejectForbidden(body);
      const sub = getOwn(actor, id);
      if (!["draft", "check_failed"].includes(sub.state))
        fail("INVALID_STATE", `cannot attach assets to a ${sub.state} submission`, 409);
      rateLimit(actor, "package", L.maxPackageAttemptsPerWindow);
      if (!ASSET_KINDS.includes(body.kind))
        fail("VALIDATION", "asset kind must be screenshot or icon");
      if (sub.assets.length >= L.maxAssets)
        fail("RATE_LIMITED", "asset limit reached", 429);
      // Assets are single images, not archives.
      const asset = body.asset;
      if (!isObj(asset) || typeof asset.fileName !== "string"
          || !/^[a-z0-9][a-z0-9._-]{1,120}\.(png|jpg|jpeg|webp)$/i.test(asset.fileName)
          || asset.fileName.includes("..")
          || !Number.isInteger(asset.sizeBytes) || asset.sizeBytes <= 0
          || !/^[0-9a-f]{64}$/.test(asset.sha256 ?? ""))
        fail("PACKAGE_INVALID", "an asset must be a single png/jpg/webp image with size and sha256", 422);
      if (asset.sizeBytes > L.maxPackageBytes)
        fail("PAYLOAD_TOO_LARGE", "asset exceeds the size limit", 413);
      const storageRef = await storeViaPort(actor, sub, `asset:${body.kind}`, asset);
      sub.assets.push({
        kind: body.kind, fileName: asset.fileName,
        sizeBytes: asset.sizeBytes, sha256: asset.sha256, storageRef,
      });
      log("submission.asset_attached", actor, sub, { assetKind: body.kind });
      return publicView(sub, actor);
    },

    // ---- submit: automated checks, then review queue entry ----
    submit(actor, id, body = {}) {
      requireRole(actor, DEVELOPER_ROLES);
      assertWrites(); rejectForbidden(body);
      const sub = getOwn(actor, id);
      const idemKey = body.idempotencyKey;
      if (idemKey !== undefined && (typeof idemKey !== "string" || !idemKey || idemKey.length > 128))
        fail("VALIDATION", "idempotencyKey must be a short string");
      // Idempotent replay of a completed submit: same result, no
      // duplicate checks, queue entry or audit noise.
      if (["submitted", "in_review"].includes(sub.state) && idemKey && sub.submitKey === idemKey)
        return publicView(sub, actor);
      if (!["draft", "check_failed"].includes(sub.state))
        fail("INVALID_STATE", `cannot submit a ${sub.state} submission`, 409);
      rateLimit(actor, "submit", L.maxSubmitsPerWindow);

      const fingerprint = submissionFingerprint(sub.manifest, sub.pkg);
      const copyOf = [...submissions.values()].find((s) =>
        s.id !== sub.id && s.fingerprint === fingerprint
        && (s.developerId !== sub.developerId || s.tenantId !== sub.tenantId)
        && (s.state !== "withdrawn"
          || s.history.some((h) => h.to === "submitted" || h.to === "in_review")));
      const pricingOk = sub.manifest.pricing.model === "free"
        ? sub.manifest.pricing.amountMinor === 0
        : sub.manifest.pricing.amountMinor > 0 && Boolean(sub.manifest.pricing.currency);
      const results = {
        manifest_declarative: "pass", // validated at intake; re-asserted below
        original_work_attestation: sub.manifest.originalWorkAttestation === true
          && sub.manifest.sourceDeclaration.length >= 10 ? "pass" : "fail",
        slug_version: "pass",
        package_present: sub.pkg ? "pass" : "fail",
        package_hash_match: sub.pkg ? "pass" : "fail",
        assets_present: sub.assets.some((a) => a.kind === "screenshot") ? "pass" : "fail",
        pricing_consistent: pricingOk ? "pass" : "fail",
        copy_fingerprint: copyOf ? "hold" : "pass",
      };
      try { assertDeclarative(sub.manifest); }
      catch { results.manifest_declarative = "fail"; }
      sub.checks = CHECK_NAMES.map((name) => ({ name, outcome: results[name] }));
      sub.fingerprint = fingerprint;
      sub.copySuspectOf = copyOf ? copyOf.manifest.slug : null;
      const failed = CHECK_NAMES.filter((n) => results[n] === "fail");
      log("submission.checks_run", actor, sub,
        { failedChecks: failed, hold: results.copy_fingerprint === "hold" });
      if (failed.length) {
        transition(actor, sub, "check_failed", { failedChecks: failed });
        return { ...publicView(sub, actor), error: { code: "CHECK_FAILED", failedChecks: failed } };
      }
      sub.submitKey = idemKey ?? null;
      transition(actor, sub, "submitted");
      if (copyOf) {
        // Copy-suspicion hold: stays submitted, never enters review
        // until a reviewer clears originality with a reason.
        sub.hold = { reason: "copy_suspicion" };
        log("submission.copy_hold", actor, sub, { code: "COPY_HOLD" });
        return publicView(sub, actor);
      }
      sub.hold = null;
      transition(actor, sub, "in_review");
      return publicView(sub, actor);
    },

    // Reviewer clears (or keeps) the originality hold. Never the owner,
    // never without a reason; clearing is the only path held -> review.
    clearHold(actor, id, body = {}) {
      requireRole(actor, ["reviewer", "super_admin"]);
      assertWrites(); rejectForbidden(body);
      const sub = getVisible(actor, id);
      if (sub.developerId === actor.actorId)
        fail("FORBIDDEN", "the owner cannot clear their own hold", 403);
      if (sub.state !== "submitted" || !sub.hold)
        fail("INVALID_STATE", "submission is not on hold", 409);
      if (typeof body.reason !== "string" || body.reason.trim().length < 10)
        fail("VALIDATION", "clearing a hold requires a reason");
      sub.hold = null;
      log("submission.hold_cleared", actor, sub, {});
      transition(actor, sub, "in_review");
      return publicView(sub, actor);
    },

    // Withdraw always works, even with writes disabled: pulling work
    // out of review is a safety action, not a new write.
    withdraw(actor, id, body = {}) {
      requireRole(actor, [...DEVELOPER_ROLES, "security_operator", "super_admin"]);
      rejectForbidden(body);
      const sub = STAFF_ROLES.includes(actor.role) ? getVisible(actor, id) : getOwn(actor, id);
      if (sub.state === "withdrawn") return publicView(sub, actor);
      sub.hold = null;
      transition(actor, sub, "withdrawn",
        { reason: typeof body.reason === "string" ? body.reason.slice(0, 200) : null });
      return publicView(sub, actor);
    },

    getSubmission(actor, id) {
      requireActor(actor);
      return publicView(getVisible(actor, id), actor);
    },
    listMine(actor) {
      requireRole(actor, DEVELOPER_ROLES);
      const rows = [...submissions.values()]
        .filter((s) => isOwner(actor, s))
        .map((s) => publicView(s, actor));
      return { total: rows.length, submissions: rows };
    },
    // Review queue entry view: only submitted/in_review, staff only.
    // Held submissions are visible as held, never as review-ready.
    listForReview(actor) {
      requireRole(actor, STAFF_ROLES);
      const rows = [...submissions.values()]
        .filter((s) => ["submitted", "in_review"].includes(s.state))
        .map((s) => publicView(s, actor));
      return { total: rows.length, submissions: rows };
    },
    checksOf(actor, id) {
      requireActor(actor);
      const sub = getVisible(actor, id);
      return { submissionId: sub.id, state: sub.state,
        total: sub.checks.length, checks: sub.checks.map((c) => ({ ...c })) };
    },

    setModuleWrites(actor, body = {}) {
      requireRole(actor, ["security_operator", "super_admin"]);
      rejectForbidden(body);
      if (typeof body.enabled !== "boolean") fail("VALIDATION", "enabled must be boolean");
      if (!body.enabled && !body.reason) fail("VALIDATION", "disabling writes requires a reason");
      writesEnabled = body.enabled;
      log("module.writes_set", actor, null, { enabled: writesEnabled });
      return { writesEnabled };
    },
    auditTrail(actor) {
      requireRole(actor, STAFF_ROLES);
      return { total: audit.length, entries: audit.map((a) => ({ ...a })) };
    },
    stats(actor) {
      requireRole(actor, ["security_operator", "super_admin"]);
      const all = [...submissions.values()];
      const by = (key) => Object.fromEntries([...new Set(all.map((s) => key(s)))]
        .map((v) => [v, all.filter((s) => key(s) === v).length]));
      return {
        writesEnabled,
        packagePortBound: Boolean(packagePort && typeof packagePort.store === "function"),
        submissions: all.length,
        byState: by((s) => s.state), byKind: by((s) => s.manifest.kind),
        onHold: all.filter((s) => s.hold).length,
        privateSubmissions: all.filter((s) => s.manifest.visibility === "private").length,
        customers: 0, revenue: 0, pilot: 0,
      };
    },
  };
}
