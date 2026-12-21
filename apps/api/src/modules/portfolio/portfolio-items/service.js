import { createHash, randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import { assertNoContactLeak } from "./contact-scan.js";

/**
 * Portfolio-items submodule (steps 456-460). Standalone beside the
 * portfolio core: imports nothing from existing modules, owns no shared
 * state. The host injects ports — filePort (media inspection/access)
 * and verifiedWorkPort (completed-work truth). Honesty rules:
 *  - a verified-work badge comes only from verifiedWorkPort; without
 *    the port a platform-completed claim fails 503, never faked;
 *  - media is accepted only through filePort; unbound means 503;
 *  - every item carries a rights declaration; client names need
 *    client consent; contact details are never stored.
 *
 * States: draft -> published <-> hidden; moderation_hidden (moderator
 * only, owner cannot reopen); archived. Public list shows only
 * published + public + unflagged items, in the owner's order.
 */
export const ITEM_STATES = Object.freeze([
  "draft", "published", "hidden", "moderation_hidden", "archived",
]);
export const RIGHTS_BASES = Object.freeze([
  "own_work", "licensed", "client_work_with_permission", "collaborative",
]);
const CATEGORIES = new Set(["design", "writing", "code", "video", "audio", "marketing", "data", "other"]);
const SOURCES = new Set(["personal", "external", "platform_completed"]);
const REPORT_REASONS = new Set(["not_own_work", "fake_client", "confidential", "inappropriate", "other"]);
const MEDIA_KINDS = {
  image: new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]),
  video: new Set(["video/mp4", "video/webm"]),
  audio: new Set(["audio/mpeg", "audio/ogg", "audio/wav"]),
  document: new Set(["application/pdf", "text/plain"]),
};
const FORBIDDEN_INPUT = new Set([
  "contactEmail", "contactPhone", "email", "phone", "whatsapp", "telegram",
  "badge", "verified", "isVerified", "verifiedBadge", "rating", "reviews",
  "earnings", "revenue", "sales", "income", "status", "state", "ownerId",
  "moderationHidden", "rightsFlag",
]);

const clone = (v) => structuredClone(v);
const hash = (s) => createHash("sha256").update(s).digest("hex");

function reqId(v, field) {
  if (typeof v !== "string" || !v.trim() || v.trim().length > 128) fail("VALIDATION", `${field} is required`);
  return v.trim();
}
function optText(v, field, max, { scan = true } = {}) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || !v.trim() || v.trim().length > max) {
    fail("VALIDATION", `${field} must be 1-${max} characters`);
  }
  const s = v.trim();
  if (scan) assertNoContactLeak(s, field);
  return s;
}
function rejectUnknown(input, allowed) {
  for (const k of Object.keys(input ?? {})) {
    if (FORBIDDEN_INPUT.has(k)) fail("FORBIDDEN_FIELD", `${k} must not be submitted`, 422, { field: k });
    if (!allowed.has(k)) fail("VALIDATION", `unknown field: ${k}`, 422, { field: k });
  }
}
function skillList(v) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 20) fail("VALIDATION", "skills must be an array of at most 20");
  const out = [];
  for (const raw of v) {
    const s = typeof raw === "string" ? raw.trim().toLowerCase().replace(/\s+/g, "-") : "";
    if (!/^[a-z0-9][a-z0-9+#.-]{0,39}$/.test(s)) fail("VALIDATION", `skills entry is invalid: ${raw}`);
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

const AUDIT_TEXT = {
  created: { bn: "নমুনা যোগ হয়েছে।", en: "Portfolio item added." },
  updated: { bn: "নমুনা সংশোধিত হয়েছে।", en: "Portfolio item updated." },
  published: { bn: "নমুনা প্রকাশিত হয়েছে।", en: "Portfolio item published." },
  hidden: { bn: "নমুনা লুকানো হয়েছে।", en: "Portfolio item hidden." },
  archived: { bn: "নমুনা সংরক্ষিত হয়েছে।", en: "Portfolio item archived." },
  reordered: { bn: "নমুনার ক্রম বদলেছে।", en: "Portfolio order changed." },
  media_added: { bn: "মাধ্যম যোগ হয়েছে।", en: "Media added." },
  media_removed: { bn: "মাধ্যম সরানো হয়েছে।", en: "Media removed." },
  reported: { bn: "অভিযোগ জমা হয়েছে।", en: "Report submitted." },
  report_withdrawn: { bn: "অভিযোগ প্রত্যাহার করা হয়েছে।", en: "Report withdrawn." },
  report_dismissed: { bn: "অভিযোগ খারিজ হয়েছে।", en: "Report dismissed." },
  moderation_hidden: { bn: "মডারেশন নমুনা লুকিয়েছে।", en: "Moderation hid the item." },
  moderation_restored: { bn: "মডারেশন নমুনা ফিরিয়েছে।", en: "Moderation restored the item." },
  rights_cleared: { bn: "অধিকার পর্যালোচনা ছাড় পেয়েছে।", en: "Rights review cleared." },
};

export function createPortfolioItemService({
  filePort = null, verifiedWorkPort = null,
  clock = () => Date.now(), idGen = () => randomUUID(),
  limits = {}, enabled = {},
} = {}) {
  const L = {
    maxItemsPerOwner: 50, maxMediaPerItem: 10,
    maxMediaBytes: 25 * 1024 * 1024,
    createsPerWindow: 30, windowMs: 60 * 60 * 1000, ...limits,
  };
  const flags = { items: true, publishing: true, media: true, reports: true, ...enabled };

  const items = new Map();       // id -> record (tenantId inside, checked on every access)
  const reports = new Map();     // id -> report with evidence snapshot hashes
  const audit = [];              // append-only, bn/en, never carries item text
  const outbox = [];             // notifications pending host delivery, never "sent"
  const idempotency = new Map(); // tenant|actor|key -> itemId
  const createLog = [];          // {tenantId, actorId, at}
  let seq = 0;

  const now = () => clock();
  function logAudit(item, action, actorId) {
    audit.push({
      seq: ++seq, tenantId: item.tenantId, itemId: item.id, ownerId: item.ownerId,
      action, actorId, at: new Date(now()).toISOString(),
      messages: { ...AUDIT_TEXT[action] },
    });
  }
  function notify(item, recipientId, kind) {
    outbox.push({
      id: idGen(), tenantId: item.tenantId, itemId: item.id, recipientId, kind,
      status: "pending_host_delivery", at: new Date(now()).toISOString(),
    });
  }
  function getInTenant(tenantId, itemId) {
    const item = items.get(itemId);
    if (!item || item.tenantId !== tenantId) fail("NOT_FOUND", "portfolio item not found", 404);
    return item;
  }
  function getOwned(tenantId, actorId, itemId) {
    const item = getInTenant(tenantId, itemId);
    if (item.ownerId !== actorId) fail("NOT_FOUND", "portfolio item not found", 404);
    return item;
  }
  function checkVersion(item, expectedVersion) {
    if (expectedVersion !== undefined && expectedVersion !== item.version) {
      fail("VERSION_CONFLICT", "item changed; review again", 409);
    }
  }
  function touch(item) { item.version += 1; item.updatedAt = new Date(now()).toISOString(); }
  function openReportFor(itemId) {
    for (const r of reports.values()) if (r.itemId === itemId && r.status === "open") return r;
    return null;
  }
  const isPubliclyVisible = (item) =>
    item.status === "published" && item.visibility === "public" && !item.rightsFlag;

  function contentHashOf(f) {
    return hash(JSON.stringify([
      f.titleBn, f.titleEn, f.descriptionBn, f.descriptionEn,
      f.category, f.source, [...f.skills].sort(),
    ]));
  }
  function validateRights(input) {
    const r = input.rightsDeclaration;
    if (!r || typeof r !== "object" || r.declarationAccepted !== true || !RIGHTS_BASES.includes(r.basis)) {
      fail("RIGHTS_DECLARATION_REQUIRED", "rights declaration with consent is required", 422);
    }
    rejectUnknown(r, new Set(["basis", "declarationAccepted", "permissionNote", "collaboratorRole"]));
    const permissionNote = optText(r.permissionNote, "permissionNote", 1000, { scan: false });
    if (r.basis !== "own_work" && !permissionNote) {
      fail("RIGHTS_DECLARATION_REQUIRED", "permissionNote is required when the work is not solely your own", 422);
    }
    return {
      basis: r.basis,
      permissionNote,
      collaboratorRole: optText(r.collaboratorRole, "collaboratorRole", 200),
      declarationHash: hash(JSON.stringify([r.basis, permissionNote ?? ""])),
    };
  }
  function validateFields(input, base = null) {
    const f = {
      titleBn: optText(input.titleBn, "titleBn", 160) ?? base?.titleBn ?? null,
      titleEn: optText(input.titleEn, "titleEn", 160) ?? base?.titleEn ?? null,
      descriptionBn: optText(input.descriptionBn, "descriptionBn", 4000) ?? base?.descriptionBn ?? null,
      descriptionEn: optText(input.descriptionEn, "descriptionEn", 4000) ?? base?.descriptionEn ?? null,
      roleBn: optText(input.roleBn, "roleBn", 200) ?? base?.roleBn ?? null,
      roleEn: optText(input.roleEn, "roleEn", 200) ?? base?.roleEn ?? null,
      category: input.category ?? base?.category ?? null,
      skills: input.skills !== undefined ? skillList(input.skills) : [...(base?.skills ?? [])],
      visibility: input.visibility ?? base?.visibility ?? "public",
    };
    if (!f.titleBn && !f.titleEn) fail("VALIDATION", "titleBn or titleEn is required");
    if (!f.descriptionBn && !f.descriptionEn) fail("VALIDATION", "descriptionBn or descriptionEn is required");
    if (!CATEGORIES.has(f.category)) fail("VALIDATION", `category must be one of: ${[...CATEGORIES].join(", ")}`);
    if (!["public", "private"].includes(f.visibility)) fail("VALIDATION", "visibility must be public or private");
    return f;
  }
  function validateClient(input, base = null) {
    const consent = input.clientNameConsent ?? base?.clientNameConsent ?? false;
    if (typeof consent !== "boolean") fail("VALIDATION", "clientNameConsent must be a boolean");
    const name = optText(input.clientDisplayName, "clientDisplayName", 160)
      ?? (input.clientDisplayName === null ? null : base?.clientDisplayName ?? null);
    if (name && !consent) {
      fail("CLIENT_CONSENT_REQUIRED", "client name needs client consent", 422);
    }
    return { clientDisplayName: consent ? name : null, clientNameConsent: consent };
  }

  function mediaView(item, m, { owner = false } = {}) {
    return {
      mediaId: m.id, kind: m.kind, mime: m.mime, sizeBytes: m.sizeBytes,
      altBn: m.altBn, altEn: m.altEn,
      // No raw file ref or direct link ever leaves the module; access is
      // re-checked per request through the access path.
      accessPath: `/api/portfolio-items/${item.id}/media/${m.id}/access`,
      ...(owner ? { contentHash: m.contentHash } : {}),
    };
  }
  function publicView(item) {
    return {
      itemId: item.id, creatorSlug: item.creatorSlug,
      titleBn: item.titleBn, titleEn: item.titleEn,
      descriptionBn: item.descriptionBn, descriptionEn: item.descriptionEn,
      roleBn: item.roleBn, roleEn: item.roleEn,
      category: item.category, skills: [...item.skills], source: item.source,
      badge: item.badge, // "verified_platform_work" only from the port, else null
      rightsBasis: item.rights.basis,
      clientDisplayName: item.clientNameConsent ? item.clientDisplayName : null,
      media: item.media.map((m) => mediaView(item, m)),
      sortOrder: item.sortOrder,
    };
  }
  function ownerView(item) {
    return {
      ...publicView(item),
      status: item.status, visibility: item.visibility, version: item.version,
      rights: clone(item.rights), rightsFlag: item.rightsFlag,
      clientNameConsent: item.clientNameConsent,
      completedWorkRef: item.completedWorkRef,
      clientConfidential: item.clientConfidential,
      clientConsentForPublish: item.clientConsentForPublish,
      media: item.media.map((m) => mediaView(item, m, { owner: true })),
      hasOpenReport: Boolean(openReportFor(item.id)),
      createdAt: item.createdAt, updatedAt: item.updatedAt,
    };
  }

  async function createItem(input = {}) {
    rejectUnknown(input, new Set([
      "tenantId", "actorId", "creatorSlug", "titleBn", "titleEn",
      "descriptionBn", "descriptionEn", "roleBn", "roleEn", "category",
      "skills", "visibility", "source", "completedWorkRef",
      "rightsDeclaration", "clientDisplayName", "clientNameConsent",
      "idempotencyKey",
    ]));
    const tenantId = reqId(input.tenantId, "tenantId");
    const actorId = reqId(input.actorId, "actorId");
    if (!flags.items) fail("MODULE_DISABLED", "portfolio items are disabled", 503);
    if (input.idempotencyKey) {
      const prior = idempotency.get(`${tenantId}|${actorId}|${input.idempotencyKey}`);
      if (prior && items.has(prior)) return { item: ownerView(items.get(prior)), idempotentReplay: true };
    }
    const recent = createLog.filter(
      (e) => e.tenantId === tenantId && e.actorId === actorId && now() - e.at < L.windowMs,
    ).length;
    if (recent >= L.createsPerWindow) fail("RATE_LIMITED", "too many portfolio items created", 429);

    const fields = validateFields(input);
    const rights = validateRights(input);
    const client = validateClient(input);
    const source = input.source ?? "personal";
    if (!SOURCES.has(source)) fail("VALIDATION", `source must be one of: ${[...SOURCES].join(", ")}`);
    const creatorSlug = reqId(input.creatorSlug, "creatorSlug");
    if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(creatorSlug)) fail("VALIDATION", "creatorSlug is invalid");

    // Verified badge: only the port can grant it. An unbound port fails
    // the claim honestly instead of creating an unverified "verified" item.
    let badge = null, completedWorkRef = null;
    let clientConfidential = false, clientConsentForPublish = false;
    if (source === "platform_completed") {
      completedWorkRef = reqId(input.completedWorkRef, "completedWorkRef");
      if (!verifiedWorkPort?.verifyCompletedWork) {
        fail("VERIFIED_WORK_UNAVAILABLE", "completed-work verification is not connected", 503);
      }
      const verdict = await verifiedWorkPort.verifyCompletedWork({
        tenantId, ownerId: actorId, workRef: completedWorkRef,
      });
      if (!verdict || verdict.verified !== true || verdict.tenantId !== tenantId
        || verdict.ownerId !== actorId || verdict.workRef !== completedWorkRef) {
        fail("VERIFIED_WORK_MISMATCH", "completed work could not be verified as yours", 422);
      }
      badge = "verified_platform_work";
      clientConfidential = verdict.clientConfidential === true;
      clientConsentForPublish = verdict.clientConsent === true;
    } else if (input.completedWorkRef !== undefined && input.completedWorkRef !== null) {
      fail("VALIDATION", "completedWorkRef is only for platform_completed source");
    }

    const mine = [...items.values()].filter(
      (i) => i.tenantId === tenantId && i.ownerId === actorId && i.status !== "archived",
    );
    const contentHash = contentHashOf({ ...fields, source });
    const duplicate = mine.find((i) => i.contentHash === contentHash);
    if (duplicate) {
      fail("DUPLICATE_ITEM", "this sample has already been added", 409, { existingItemId: duplicate.id });
    }
    if (mine.length >= L.maxItemsPerOwner) fail("ITEM_LIMIT", "portfolio item limit reached", 422);

    const item = {
      id: idGen(), tenantId, ownerId: actorId, creatorSlug,
      ...fields, source, badge, completedWorkRef,
      clientConfidential, clientConsentForPublish,
      rights, rightsFlag: null, ...client,
      status: "draft", media: [], contentHash,
      sortOrder: mine.length, version: 1,
      createdAt: new Date(now()).toISOString(), updatedAt: new Date(now()).toISOString(),
    };
    items.set(item.id, item);
    createLog.push({ tenantId, actorId, at: now() });
    if (input.idempotencyKey) idempotency.set(`${tenantId}|${actorId}|${input.idempotencyKey}`, item.id);
    logAudit(item, "created", actorId);
    return { item: ownerView(item) };
  }

  function updateItem(input = {}) {
    rejectUnknown(input, new Set([
      "tenantId", "actorId", "itemId", "titleBn", "titleEn", "descriptionBn",
      "descriptionEn", "roleBn", "roleEn", "category", "skills", "visibility",
      "rightsDeclaration", "clientDisplayName", "clientNameConsent",
      "expectedVersion",
    ]));
    const item = getOwned(reqId(input.tenantId, "tenantId"), reqId(input.actorId, "actorId"), reqId(input.itemId, "itemId"));
    if (item.status === "archived" || item.status === "moderation_hidden") {
      fail("INVALID_STATE", "item cannot be edited in its current state", 409);
    }
    if (openReportFor(item.id)) fail("REPORT_OPEN", "editing is paused while a report is open", 409);
    checkVersion(item, input.expectedVersion);
    const fields = validateFields(input, item);
    const client = validateClient(input, item);
    const rights = input.rightsDeclaration !== undefined ? validateRights(input) : item.rights;
    const contentHash = contentHashOf({ ...fields, source: item.source });
    const duplicate = [...items.values()].find(
      (i) => i.id !== item.id && i.tenantId === item.tenantId && i.ownerId === item.ownerId
        && i.status !== "archived" && i.contentHash === contentHash,
    );
    if (duplicate) fail("DUPLICATE_ITEM", "this sample has already been added", 409, { existingItemId: duplicate.id });
    Object.assign(item, fields, client, { rights, contentHash });
    touch(item);
    logAudit(item, "updated", input.actorId);
    return { item: ownerView(item) };
  }

  function publishItem({ tenantId, actorId, itemId, expectedVersion } = {}) {
    const item = getOwned(reqId(tenantId, "tenantId"), reqId(actorId, "actorId"), reqId(itemId, "itemId"));
    if (!flags.publishing) fail("MODULE_DISABLED", "publishing is disabled", 503);
    checkVersion(item, expectedVersion);
    if (!["draft", "hidden"].includes(item.status)) {
      fail("INVALID_STATE", "only a draft or hidden item can be published", 409);
    }
    if (item.rightsFlag) fail("RIGHTS_REVIEW_REQUIRED", "rights review must clear before publishing", 422);
    if (item.clientConfidential && !item.clientConsentForPublish) {
      fail("CLIENT_CONSENT_REQUIRED", "confidential client work needs client consent to publish", 422);
    }
    item.status = "published";
    touch(item);
    logAudit(item, "published", actorId);
    return { item: ownerView(item) };
  }

  // Safety exits (hide/archive) stay available even when publishing or
  // items are switched off, so nobody is trapped with a public sample.
  function hideItem({ tenantId, actorId, itemId, expectedVersion } = {}) {
    const item = getOwned(reqId(tenantId, "tenantId"), reqId(actorId, "actorId"), reqId(itemId, "itemId"));
    checkVersion(item, expectedVersion);
    if (item.status !== "published") fail("INVALID_STATE", "only a published item can be hidden", 409);
    item.status = "hidden";
    touch(item);
    logAudit(item, "hidden", actorId);
    return { item: ownerView(item) };
  }
  function archiveItem({ tenantId, actorId, itemId, expectedVersion } = {}) {
    const item = getOwned(reqId(tenantId, "tenantId"), reqId(actorId, "actorId"), reqId(itemId, "itemId"));
    checkVersion(item, expectedVersion);
    if (item.status === "archived" || item.status === "moderation_hidden") {
      fail("INVALID_STATE", "item cannot be archived in its current state", 409);
    }
    item.status = "archived";
    touch(item);
    logAudit(item, "archived", actorId);
    return { item: ownerView(item) };
  }

  function reorderItems({ tenantId, actorId, itemIds } = {}) {
    reqId(tenantId, "tenantId"); reqId(actorId, "actorId");
    if (!Array.isArray(itemIds)) fail("VALIDATION", "itemIds must be an array");
    const mine = [...items.values()].filter(
      (i) => i.tenantId === tenantId && i.ownerId === actorId && i.status !== "archived",
    );
    const mineIds = new Set(mine.map((i) => i.id));
    if (itemIds.length !== mineIds.size || new Set(itemIds).size !== itemIds.length
      || itemIds.some((id) => !mineIds.has(id))) {
      fail("VALIDATION", "itemIds must be exactly your active items, each once");
    }
    itemIds.forEach((id, idx) => { items.get(id).sortOrder = idx; });
    if (mine[0]) logAudit(mine[0], "reordered", actorId);
    return { items: listMine({ tenantId, actorId }).items };
  }

  function listMine({ tenantId, actorId } = {}) {
    reqId(tenantId, "tenantId"); reqId(actorId, "actorId");
    const mine = [...items.values()]
      .filter((i) => i.tenantId === tenantId && i.ownerId === actorId)
      .sort((a, b) => a.sortOrder - b.sortOrder);
    return { items: mine.map(ownerView), empty: mine.length === 0 };
  }

  function listPublic({ tenantId, creatorSlug } = {}) {
    reqId(tenantId, "tenantId"); reqId(creatorSlug, "creatorSlug");
    const visible = [...items.values()]
      .filter((i) => i.tenantId === tenantId && i.creatorSlug === creatorSlug && isPubliclyVisible(i))
      .sort((a, b) => a.sortOrder - b.sortOrder);
    return { items: visible.map(publicView), empty: visible.length === 0 };
  }

  function getItem({ tenantId, actorId = null, isModerator = false, itemId } = {}) {
    const item = getInTenant(reqId(tenantId, "tenantId"), reqId(itemId, "itemId"));
    if (actorId && (item.ownerId === actorId || isModerator)) return { item: ownerView(item) };
    if (isPubliclyVisible(item)) return { item: publicView(item) };
    fail("NOT_FOUND", "portfolio item not found", 404);
  }

  async function addMedia(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "itemId", "fileRef", "altBn", "altEn"]));
    const item = getOwned(reqId(input.tenantId, "tenantId"), reqId(input.actorId, "actorId"), reqId(input.itemId, "itemId"));
    if (!flags.media) fail("MODULE_DISABLED", "media is disabled", 503);
    if (item.status === "archived" || item.status === "moderation_hidden") {
      fail("INVALID_STATE", "media cannot be added in the item's current state", 409);
    }
    if (openReportFor(item.id)) fail("REPORT_OPEN", "editing is paused while a report is open", 409);
    if (item.media.length >= L.maxMediaPerItem) fail("MEDIA_LIMIT", "media limit reached", 422);
    const fileRef = reqId(input.fileRef, "fileRef");
    const altBn = optText(input.altBn, "altBn", 300);
    const altEn = optText(input.altEn, "altEn", 300);
    if (!altBn && !altEn) fail("VALIDATION", "altBn or altEn is required for media");
    // Unbound file port: honest 503, the file is not accepted or stored.
    if (!filePort?.inspectFile) fail("FILE_PORT_UNAVAILABLE", "file service is not connected", 503);
    const info = await filePort.inspectFile({ tenantId: item.tenantId, ownerId: item.ownerId, fileRef });
    const kindOk = info && MEDIA_KINDS[info.kind]?.has(info.mime);
    if (!info || info.fileRef !== fileRef || !kindOk
      || !Number.isSafeInteger(info.sizeBytes) || info.sizeBytes < 1 || info.sizeBytes > L.maxMediaBytes
      || info.scanStatus !== "clean" || info.metadataStripped !== true
      || typeof info.contentHash !== "string" || !info.contentHash) {
      fail("FILE_REJECTED", "file type, size, scan or metadata check failed", 422);
    }
    if (item.media.some((m) => m.contentHash === info.contentHash)) {
      fail("DUPLICATE_ITEM", "this media is already on the item", 409);
    }
    const media = {
      id: idGen(), fileRef, kind: info.kind, mime: info.mime,
      sizeBytes: info.sizeBytes, contentHash: info.contentHash, altBn, altEn,
    };
    item.media.push(media);
    // Same media under another owner in this tenant: flag for rights
    // review without revealing who else holds it; publish is blocked
    // (and a published item is pulled back to hidden) until cleared.
    const clash = [...items.values()].some(
      (i) => i.id !== item.id && i.tenantId === item.tenantId && i.ownerId !== item.ownerId
        && i.status !== "archived" && i.media.some((m) => m.contentHash === info.contentHash),
    );
    if (clash && !item.rightsFlag) {
      item.rightsFlag = "duplicate_media_other_owner";
      if (item.status === "published") item.status = "hidden";
    }
    touch(item);
    logAudit(item, "media_added", input.actorId);
    return { item: ownerView(item), media: mediaView(item, media, { owner: true }) };
  }

  function removeMedia({ tenantId, actorId, itemId, mediaId } = {}) {
    const item = getOwned(reqId(tenantId, "tenantId"), reqId(actorId, "actorId"), reqId(itemId, "itemId"));
    if (openReportFor(item.id)) fail("REPORT_OPEN", "editing is paused while a report is open", 409);
    const idx = item.media.findIndex((m) => m.id === mediaId);
    if (idx === -1) fail("NOT_FOUND", "media not found", 404);
    item.media.splice(idx, 1);
    touch(item);
    logAudit(item, "media_removed", actorId);
    return { item: ownerView(item) };
  }

  async function getMediaAccess({ tenantId, actorId = null, isModerator = false, itemId, mediaId } = {}) {
    const item = getInTenant(reqId(tenantId, "tenantId"), reqId(itemId, "itemId"));
    const media = item.media.find((m) => m.id === mediaId);
    const allowed = media && (isPubliclyVisible(item)
      || (actorId && (item.ownerId === actorId || isModerator)));
    // Hidden/draft/private/moderation-hidden media does not resolve by
    // direct path either; existence is not leaked.
    if (!allowed) fail("NOT_FOUND", "media not found", 404);
    if (!filePort?.issueAccess) fail("FILE_PORT_UNAVAILABLE", "file service is not connected", 503);
    const access = await filePort.issueAccess({
      tenantId: item.tenantId, ownerId: item.ownerId, fileRef: media.fileRef,
    });
    if (!access || typeof access.url !== "string" || !access.url.startsWith("https://")) {
      fail("FILE_PORT_UNAVAILABLE", "file access could not be issued", 503);
    }
    return { url: access.url, kind: media.kind, mime: media.mime };
  }

  function reportItem(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "itemId", "reason", "details"]));
    const tenantId = reqId(input.tenantId, "tenantId");
    const actorId = reqId(input.actorId, "actorId");
    const item = getInTenant(tenantId, reqId(input.itemId, "itemId"));
    if (!flags.reports) fail("MODULE_DISABLED", "reports are disabled", 503);
    if (item.ownerId === actorId) fail("FORBIDDEN", "you cannot report your own item", 403);
    if (!REPORT_REASONS.has(input.reason)) {
      fail("VALIDATION", `reason must be one of: ${[...REPORT_REASONS].join(", ")}`);
    }
    const details = optText(input.details, "details", 1000);
    for (const r of reports.values()) {
      if (r.itemId === item.id && r.reporterId === actorId && r.status === "open") {
        fail("DUPLICATE_REPORT", "you already have an open report on this item", 409);
      }
    }
    const report = {
      id: idGen(), tenantId, itemId: item.id, reporterId: actorId,
      reason: input.reason, details, status: "open",
      // Evidence snapshot: hashes at report time survive later edits.
      evidence: {
        contentHash: item.contentHash,
        mediaHashes: item.media.map((m) => m.contentHash),
        rightsBasis: item.rights.basis, badge: item.badge, source: item.source,
      },
      createdAt: new Date(now()).toISOString(), resolution: null,
    };
    reports.set(report.id, report);
    logAudit(item, "reported", actorId);
    notify(item, item.ownerId, "portfolio_report_opened");
    return { report: clone(report) };
  }

  function withdrawReport({ tenantId, actorId, reportId } = {}) {
    const report = reports.get(reportId);
    if (!report || report.tenantId !== reqId(tenantId, "tenantId") || report.reporterId !== actorId) {
      fail("NOT_FOUND", "report not found", 404);
    }
    if (report.status !== "open") fail("INVALID_STATE", "only an open report can be withdrawn", 409);
    report.status = "withdrawn";
    const item = items.get(report.itemId);
    if (item) logAudit(item, "report_withdrawn", actorId);
    return { report: clone(report) };
  }

  function requireModerator(isModerator) {
    if (isModerator !== true) fail("FORBIDDEN", "moderator role is required", 403);
  }
  function resolveReport({ tenantId, actorId, isModerator = false, reportId, action } = {}) {
    requireModerator(isModerator);
    reqId(actorId, "actorId");
    const report = reports.get(reportId);
    if (!report || report.tenantId !== reqId(tenantId, "tenantId")) fail("NOT_FOUND", "report not found", 404);
    const item = getInTenant(tenantId, report.itemId);
    if (item.ownerId === actorId) fail("FORBIDDEN", "the owner cannot resolve a report on their own item", 403);
    if (report.status !== "open") fail("INVALID_STATE", "report is not open", 409);
    if (!["dismiss", "hide"].includes(action)) fail("VALIDATION", "action must be dismiss or hide");
    report.status = action === "dismiss" ? "dismissed" : "upheld";
    report.resolution = { action, by: actorId, at: new Date(now()).toISOString() };
    if (action === "hide") {
      item.status = "moderation_hidden";
      touch(item);
      logAudit(item, "moderation_hidden", actorId);
    } else {
      logAudit(item, "report_dismissed", actorId);
    }
    notify(item, item.ownerId, "portfolio_report_resolved");
    notify(item, report.reporterId, "portfolio_report_resolved");
    return { report: clone(report), item: ownerView(item) };
  }

  function moderationRestore({ tenantId, actorId, isModerator = false, itemId } = {}) {
    requireModerator(isModerator);
    const item = getInTenant(reqId(tenantId, "tenantId"), reqId(itemId, "itemId"));
    if (item.ownerId === actorId) fail("FORBIDDEN", "the owner cannot restore their own item", 403);
    if (item.status !== "moderation_hidden") fail("INVALID_STATE", "item is not moderation-hidden", 409);
    item.status = "hidden"; // never silently back to published
    touch(item);
    logAudit(item, "moderation_restored", actorId);
    notify(item, item.ownerId, "portfolio_moderation_restored");
    return { item: ownerView(item) };
  }

  function clearRightsFlag({ tenantId, actorId, isModerator = false, itemId, reason } = {}) {
    requireModerator(isModerator);
    const item = getInTenant(reqId(tenantId, "tenantId"), reqId(itemId, "itemId"));
    if (item.ownerId === actorId) fail("FORBIDDEN", "the owner cannot clear their own rights flag", 403);
    if (!item.rightsFlag) fail("INVALID_STATE", "item has no rights flag", 409);
    optText(reason, "reason", 500, { scan: false }) ?? fail("VALIDATION", "reason is required");
    item.rightsFlag = null;
    touch(item);
    logAudit(item, "rights_cleared", actorId);
    notify(item, item.ownerId, "portfolio_rights_cleared");
    return { item: ownerView(item) };
  }

  function listReports({ tenantId, actorId, isModerator = false, status = null } = {}) {
    reqId(tenantId, "tenantId"); reqId(actorId, "actorId");
    const all = [...reports.values()].filter((r) => r.tenantId === tenantId);
    const visible = isModerator
      ? all.filter((r) => items.get(r.itemId)?.ownerId !== actorId || r.reporterId === actorId)
      : all.filter((r) => r.reporterId === actorId);
    return {
      reports: visible.filter((r) => !status || r.status === status).map(clone),
    };
  }

  function listAudit({ tenantId, actorId, isModerator = false, itemId = null } = {}) {
    reqId(tenantId, "tenantId"); reqId(actorId, "actorId");
    return {
      entries: audit
        .filter((e) => e.tenantId === tenantId && (!itemId || e.itemId === itemId))
        .filter((e) => isModerator || e.ownerId === actorId)
        .map(clone),
    };
  }

  function setFlag({ actorId, isModerator = false, flag, enabled: value } = {}) {
    requireModerator(isModerator);
    reqId(actorId, "actorId");
    if (!(flag in flags) || typeof value !== "boolean") fail("VALIDATION", "unknown flag or value");
    flags[flag] = value;
    return { flags: { ...flags } };
  }

  return {
    createItem, updateItem, publishItem, hideItem, archiveItem, reorderItems,
    listMine, listPublic, getItem, addMedia, removeMedia, getMediaAccess,
    reportItem, withdrawReport, resolveReport, moderationRestore,
    clearRightsFlag, listReports, listAudit, setFlag,
    _outbox: () => clone(outbox),
  };
}
