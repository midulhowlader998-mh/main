// ধাপ ৯৮৭–৯৯০ সাইট অনুমতি মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির নিয়মই
// চুক্তি। অনুমতি শুধু পর্দায় লুকানো নয় — প্রতিটি কাজে সার্ভারেই
// সদস্যপদ থেকে ভূমিকা বের করে যাচাই হয়; দেহ বা দাবি করা ভূমিকা
// থেকে অনুমতি আসে না, কর্মী-ভূমিকা (staff/super_admin/qa/verifier)
// থাকলেই denied — প্ল্যাটফর্ম-কর্মীর কোনো সাইট-বাইপাস নেই।
// মালিকানা যাচাই-পোর্ট অসংযুক্ত/ব্যর্থ/অমিল হলে মালিকানা unknown ও
// fail-closed: কেউ নিজের দাবিতে নিজের সাইটের মালিক বসতে পারে না।
// সংবেদনশীল অনুমতির ভূমিকা এবং মালিক-দান four-eyes:
// অনুরোধকারী বা প্রাপক নিজে অনুমোদন করতে পারে না, দ্বিতীয়
// যোগ্য সদস্যের অনুমোদন ছাড়া তা কার্যকর হয় না। শেষ মালিক
// সুরক্ষিত; নিজের ভূমিকা নিজে বদলানো যায় না; নিজের অনুমতির
// বাইরে দান হয় না। অন্য ভাড়াটের সাইট NOT_FOUND; ব্যক্তিগত
// সাইটের অস্তিত্ব অসদস্যের কাছে ফাঁস হয় না। আমন্ত্রণ পাঠানোর
// পোর্ট অসংযুক্ত হলে delivery unknown — পাঠানো হয়েছে বলা হয় না;
// সরানো সদস্যের অধিবেশন-প্রত্যাহার পোর্ট অসংযুক্ত হলেও unknown,
// কিন্তু অনুমতি-যাচাই সঙ্গে সঙ্গে fail-closed হয়।
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { fail } from "./errors.js";

export const PERMISSIONS = Object.freeze([
  "site.view", "content.view", "content.create", "content.edit",
  "content.publish", "content.delete", "members.view",
  "members.manage", "roles.view", "roles.manage",
  "site.settings", "site.delete",
]);
// প্রকাশ/মোছা/সদস্য/ভূমিকা/সেটিংস/সাইট-মোছা সংবেদনশীল: কাস্টম
// ভূমিকায় এগুলো থাকলে four-eyes অনুমোদন লাগে; site.delete শুধু
// অন্তর্নির্মিত মালিক-ভূমিকায়, কাস্টম ভূমিকায় কখনো নয়।
export const SENSITIVE_PERMISSIONS = Object.freeze([
  "content.publish", "content.delete", "members.manage",
  "roles.manage", "site.settings", "site.delete",
]);
export const GUEST_PERMISSIONS = Object.freeze(
  ["site.view", "content.view"]);
export const BUILTIN_ROLES = Object.freeze({
  owner: Object.freeze({ nameBn: "মালিক", nameEn: "Owner",
    permissions: PERMISSIONS }),
  admin: Object.freeze({ nameBn: "প্রশাসক", nameEn: "Admin",
    permissions: Object.freeze(PERMISSIONS.filter(
      (p) => p !== "site.delete")) }),
  editor: Object.freeze({ nameBn: "সম্পাদক", nameEn: "Editor",
    permissions: Object.freeze(["site.view", "content.view",
      "content.create", "content.edit", "content.publish",
      "roles.view"]) }),
  viewer: Object.freeze({ nameBn: "দর্শক", nameEn: "Viewer",
    permissions: Object.freeze(
      ["site.view", "content.view", "members.view",
      "roles.view"]) }),
  guest: Object.freeze({ nameBn: "অতিথি", nameEn: "Guest",
    permissions: GUEST_PERMISSIONS }),
});
export const MEMBER_STATES = Object.freeze([
  "pending_approval", "invited", "active", "suspended",
  "removed", "declined", "expired",
]);
export const STAFF_ROLES = Object.freeze(
  ["staff", "super_admin", "qa", "verifier", "support"]);
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "permissions", "permissionKeysGranted", "approved", "approvedBy",
  "invitedBy", "ownerId", "ownershipVerified", "verificationRef",
  "deliveryStatus", "delivered", "sessionRevoked", "auditChain",
  "writesEnabled", "killSwitch", "tokenHash", "inviteTokenHash"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const KEY_RE = /^[a-z][a-z0-9-]{2,63}$/;
const MARKUP_RE = /<[^>]*>|javascript:|on\w+\s*=|https?:\/\/|www\./i;
const SECRET_RE = /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const hash = (v) => createHash("sha256").update(String(v)).digest("hex");

export class SitePermissionService {
  // siteOwnershipPort: async ({tenantId, siteId, actorId}) =>
  //   {verified:true, ownerId, verificationRef} — মালিক বসানোর
  //   একমাত্র পথ। অসংযুক্ত হলে bootstrap fail-closed।
  // invitationDeliveryPort: async ({tenantId, siteId, userId,
  //   roleKey, inviteToken}) => {delivered:true, deliveryRef};
  //   অসংযুক্ত/ব্যর্থ হলে deliveryStatus "unknown"।
  // sessionRevocationPort: async ({tenantId, siteId, userId}) =>
  //   {revoked:true, revocationRef}; অসংযুক্ত হলে "unknown"।
  constructor({ writesEnabled = true, killSwitch = null,
    siteOwnershipPort = null, invitationDeliveryPort = null,
    sessionRevocationPort = null, portTimeoutMs = 5000,
    maxSitesPerTenant = 1000, maxMembersPerSite = 5000,
    maxRolesPerSite = 200, maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.siteOwnershipPort = siteOwnershipPort;
    this.invitationDeliveryPort = invitationDeliveryPort;
    this.sessionRevocationPort = sessionRevocationPort;
    this.portTimeoutMs = portTimeoutMs;
    this.maxSitesPerTenant = maxSitesPerTenant;
    this.maxMembersPerSite = maxMembersPerSite;
    this.maxRolesPerSite = maxRolesPerSite;
    this.maxAuditRows = maxAuditRows;
    this.sites = new Map(); // `${tenantId}\0${siteId}` -> record
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")) fail("FORBIDDEN", 403);
    // কর্মী-ভূমিকার দাবি থাকলেই denied; সাইটের ভূমিকা শুধু
    // সদস্যপদ থেকে আসে, হোস্টের দাবি করা ভূমিকা থেকে নয়।
    if (STAFF_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
  }
  #body(body, allowed) {
    if (!body || typeof body !== "object" || Array.isArray(body))
      fail("VALIDATION");
    for (const f of Object.keys(body))
      if (FORBIDDEN_BODY.includes(f) || !allowed.includes(f))
        fail("FORBIDDEN_FIELD");
    return body;
  }
  #frozen() {
    if (!this.writesEnabled) return true;
    if (this.killSwitch) {
      try {
        return this.killSwitch.isEnabled("site_permission") === false;
      } catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  ownershipPortBound() {
    return typeof this.siteOwnershipPort === "function";
  }
  deliveryPortBound() {
    return typeof this.invitationDeliveryPort === "function";
  }
  #audit(actor, action, targetId, outcome = "ok") {
    this.audit.push({ seq: ++this.seq, tenantId: actor.tenantId,
      actorId: actor.actorId, action, targetId, outcome });
    if (this.audit.length > this.maxAuditRows) {
      const removed = this.audit.length - this.maxAuditRows;
      this.audit.splice(0, removed); this.auditDropped += removed;
    }
  }
  #history(site, actor, kind, targetUserId, roleKey = null) {
    site.history.push({ seq: ++site.seq, actorId: actor.actorId,
      targetUserId, changeKind: kind, roleKey });
  }
  #plain(value, min, max) {
    if (!isText(value, min, max)) fail("VALIDATION");
    if (MARKUP_RE.test(value)) fail("PLAIN_TEXT_ONLY", 422);
    if (SECRET_RE.test(value)) fail("SECRET_IN_TEXT", 422);
    return value.trim();
  }
  #site(actor, siteId) {
    const rec = typeof siteId === "string"
      ? this.sites.get(`${actor.tenantId}\0${siteId}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #member(site, userId) { return site.members.get(userId) ?? null; }
  #roleOf(site, member) {
    return member ? site.roles.get(member.roleKey) ?? null : null;
  }
  #permissionsOf(site, member) {
    if (!member || member.status !== "active") return [];
    const role = this.#roleOf(site, member);
    if (!role || role.status !== "active") return [];
    return [...role.permissions];
  }
  // ব্যক্তিগত সাইট অসদস্যের কাছে নেই বলেই উত্তর; প্রকাশ্য সাইটের
  // অস্তিত্ব জানা, তাই সেখানে অনুমতির অভাব FORBIDDEN হতে পারে।
  #visibleSite(actor, siteId) {
    const site = this.#site(actor, siteId);
    const member = this.#member(site, actor.actorId);
    if (site.visibility !== "public"
      && (!member || member.status === "removed"
        || member.status === "declined" || member.status === "expired"))
      fail("NOT_FOUND", 404);
    return { site, member };
  }
  #require(actor, siteId, permission) {
    const { site, member } = this.#visibleSite(actor, siteId);
    if (!this.#permissionsOf(site, member).includes(permission))
      fail("FORBIDDEN", 403);
    return { site, member };
  }
  async #callPort(port, payload) {
    let timer;
    try {
      return await Promise.race([
        Promise.resolve().then(() => port(payload)),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")),
            this.portTimeoutMs);
        }),
      ]);
    } catch { return null; } finally { clearTimeout(timer); }
  }
  #roleView(role) {
    return { roleKey: role.roleKey, nameBn: role.nameBn,
      nameEn: role.nameEn, permissions: [...role.permissions],
      status: role.status, builtin: role.builtin,
      createdBy: role.createdBy, approvedBy: role.approvedBy,
      revision: role.revision };
  }
  #memberView(m) {
    return { userId: m.userId, roleKey: m.roleKey, status: m.status,
      invitedBy: m.invitedBy, deliveryStatus: m.deliveryStatus,
      sessionRevocationStatus: m.sessionRevocationStatus,
      pendingRoleKey: m.pendingRoleKey, revision: m.revision };
  }
  #approvalView(a) {
    return { approvalId: a.approvalId, kind: a.kind,
      requestedBy: a.requestedBy, targetUserId: a.targetUserId,
      roleKey: a.roleKey, status: a.status,
      approvedBy: a.approvedBy, revision: a.revision };
  }
  #siteView(actor, site) {
    const member = this.#member(site, actor.actorId);
    const members = [...site.members.values()];
    return { siteId: site.siteId, nameBn: site.nameBn,
      nameEn: site.nameEn, visibility: site.visibility,
      ownerId: site.ownerId, revision: site.revision,
      myRole: member?.status === "active" ? member.roleKey : null,
      myStatus: member?.status ?? "guest",
      myPermissions: this.#permissionsOf(site, member),
      guestPermissions: site.visibility === "public"
        ? [...GUEST_PERMISSIONS] : [],
      roleCount: site.roles.size,
      permissionCount: PERMISSIONS.length,
      memberCount: members.filter((m) => m.status === "active").length,
      pendingApprovalCount: [...site.approvals.values()]
        .filter((a) => a.status === "pending").length,
      historyCount: site.history.length,
      ownershipPortBound: this.ownershipPortBound(),
      deliveryPortBound: this.deliveryPortBound(),
      writesFrozen: this.#frozen(), auditChain: false, live: false };
  }
  #newApproval(site, actor, kind, targetUserId, roleKey) {
    const approval = { approvalId: `appr-${++site.seq}`,
      kind, requestedBy: actor.actorId, targetUserId, roleKey,
      status: "pending", approvedBy: null, revision: 1 };
    site.approvals.set(approval.approvalId, approval);
    return approval;
  }
  #ownerCount(site) {
    return [...site.members.values()].filter(
      (m) => m.roleKey === "owner" && m.status === "active").length;
  }
  #assertNotLastOwner(site, member) {
    if (member.roleKey === "owner" && member.status === "active"
      && this.#ownerCount(site) <= 1) fail("LAST_OWNER", 409);
  }
  #assertGrantable(actor, site, member, role) {
    // নিজের অনুমতির বাইরে দান নয়; মালিকের সব অনুমতি আছে।
    const mine = this.#permissionsOf(site, member);
    if (role.permissions.some((p) => !mine.includes(p)))
      fail("PERMISSION_ESCALATION", 403);
  }

  async bootstrapSite(actor, body = {}) {
    this.#actor(actor); this.#writable();
    this.#body(body, ["siteId", "nameBn", "nameEn", "visibility"]);
    if (!ID_RE.test(body.siteId ?? "")) fail("VALIDATION");
    const nameBn = this.#plain(body.nameBn, 3, 200);
    const nameEn = this.#plain(body.nameEn, 3, 200);
    const visibility = body.visibility ?? "private";
    if (!["public", "private"].includes(visibility)) fail("VALIDATION");
    const key = `${actor.tenantId}\0${body.siteId}`;
    const existing = this.sites.get(key);
    if (existing) {
      const me = this.#member(existing, actor.actorId);
      if (me?.roleKey === "owner" && me.status === "active") {
        if (existing.nameBn === nameBn && existing.nameEn === nameEn
          && existing.visibility === visibility)
          return this.#siteView(actor, existing);
        fail("SITE_EXISTS", 409);
      }
      // সহ-মালিকও নিজের দাবিতে বসে না: যাচাই-পোর্ট তাকে মালিক
      // নিশ্চিত করলেই আসন মেলে — এটাই মালিক-দানের four-eyes
      // অচলাবস্থা ভাঙার সৎ পথ, নিজে অনুমোদন নয়।
      if (this.ownershipPortBound()) {
        const verdict = await this.#callPort(this.siteOwnershipPort,
          { tenantId: actor.tenantId, siteId: body.siteId,
            actorId: actor.actorId });
        if (verdict?.verified === true
          && verdict.ownerId === actor.actorId
          && isText(verdict.verificationRef, 3, 255)) {
          existing.members.set(actor.actorId,
            { userId: actor.actorId, roleKey: "owner",
              status: "active", invitedBy: null,
              inviteTokenHash: null,
              deliveryStatus: "not_applicable",
              sessionRevocationStatus: "not_applicable",
              pendingRoleKey: null,
              revision: (me?.revision ?? 0) + 1 });
          this.#history(existing, actor, "co_owner_seated",
            actor.actorId, "owner");
          this.#audit(actor, "co_owner_seated", body.siteId);
          return this.#siteView(actor, existing);
        }
      }
      if (existing.nameBn !== nameBn || existing.nameEn !== nameEn
        || existing.visibility !== visibility)
        fail("SITE_EXISTS", 409);
      fail("OWNERSHIP_UNKNOWN", 503);
    }
    const mine = [...this.sites.values()]
      .filter((s) => s.tenantId === actor.tenantId).length;
    if (mine >= this.maxSitesPerTenant) fail("LIMIT_REACHED", 409);
    // মালিকানা নিজের দাবিতে নয়: যাচাই-পোর্ট আসল ব্যবস্থায়
    // মালিকানা নিশ্চিত করে সূত্র দিলে তবেই মালিক বসে; অসংযুক্ত,
    // অস্বীকার, ব্যর্থতা বা অমিলে unknown ও fail-closed।
    if (!this.ownershipPortBound()) fail("OWNERSHIP_UNKNOWN", 503);
    const verdict = await this.#callPort(this.siteOwnershipPort,
      { tenantId: actor.tenantId, siteId: body.siteId,
        actorId: actor.actorId });
    if (!verdict || verdict.verified !== true
      || verdict.ownerId !== actor.actorId
      || !isText(verdict.verificationRef, 3, 255))
      fail("OWNERSHIP_UNKNOWN", 503);
    const site = { tenantId: actor.tenantId, siteId: body.siteId,
      nameBn, nameEn, visibility, ownerId: actor.actorId,
      ownershipVerificationRef: verdict.verificationRef,
      revision: 1, seq: 0, roles: new Map(), members: new Map(),
      approvals: new Map(), history: [] };
    for (const [roleKey, def] of Object.entries(BUILTIN_ROLES))
      site.roles.set(roleKey, { roleKey, nameBn: def.nameBn,
        nameEn: def.nameEn, permissions: [...def.permissions],
        status: "active", builtin: true, createdBy: actor.actorId,
        approvedBy: null, revision: 1 });
    site.members.set(actor.actorId, { userId: actor.actorId,
      roleKey: "owner", status: "active", invitedBy: null,
      inviteTokenHash: null, deliveryStatus: "not_applicable",
      sessionRevocationStatus: "not_applicable",
      pendingRoleKey: null, revision: 1 });
    this.sites.set(key, site);
    this.#history(site, actor, "site_bootstrapped", actor.actorId,
      "owner");
    this.#audit(actor, "site_bootstrapped", body.siteId);
    return this.#siteView(actor, site);
  }
  listSites(actor) {
    this.#actor(actor);
    return { sites: [...this.sites.values()]
      .filter((s) => s.tenantId === actor.tenantId
        && (s.visibility === "public"
          || (this.#member(s, actor.actorId)
            && !["removed", "declined", "expired"].includes(
              this.#member(s, actor.actorId).status))))
      .map((s) => this.#siteView(actor, s)),
      auditChain: false, live: false };
  }
  getSite(actor, siteId) {
    this.#actor(actor);
    const { site } = this.#visibleSite(actor, siteId);
    return this.#siteView(actor, site);
  }
  listRoles(actor, siteId) {
    this.#actor(actor);
    const { site, member } = this.#visibleSite(actor, siteId);
    if (!this.#permissionsOf(site, member).includes("roles.view")
      && site.visibility !== "public") fail("FORBIDDEN", 403);
    const canSeeAll = this.#permissionsOf(site, member)
      .includes("roles.view");
    return { siteId, roles: [...site.roles.values()]
      .filter((r) => canSeeAll || r.roleKey === "guest")
      .map((r) => this.#roleView(r)),
      permissionCatalog: [...PERMISSIONS],
      sensitivePermissions: [...SENSITIVE_PERMISSIONS],
      auditChain: false, live: false };
  }
  createRole(actor, siteId, body = {}) {
    this.#actor(actor); this.#writable();
    this.#body(body, ["roleKey", "nameBn", "nameEn", "permissionKeys"]);
    const { site, member } = this.#require(actor, siteId, "roles.manage");
    if (!KEY_RE.test(body.roleKey ?? "")) fail("VALIDATION");
    const nameBn = this.#plain(body.nameBn, 3, 200);
    const nameEn = this.#plain(body.nameEn, 3, 200);
    const perms = body.permissionKeys;
    if (!Array.isArray(perms) || perms.length === 0
      || perms.length > PERMISSIONS.length
      || new Set(perms).size !== perms.length
      || perms.some((p) => !PERMISSIONS.includes(p)))
      fail("VALIDATION");
    if (perms.includes("site.delete"))
      fail("PERMISSION_ESCALATION", 403);
    const existing = site.roles.get(body.roleKey);
    if (existing) {
      if (existing.nameBn === nameBn && existing.nameEn === nameEn
        && JSON.stringify([...existing.permissions].sort())
          === JSON.stringify([...perms].sort()))
        return { ...this.#roleView(existing), siteId };
      fail("ROLE_EXISTS", 409);
    }
    if (site.roles.size >= this.maxRolesPerSite)
      fail("LIMIT_REACHED", 409);
    this.#assertGrantable(actor, site, member, { permissions: perms });
    const sensitive = perms.some(
      (p) => SENSITIVE_PERMISSIONS.includes(p));
    const role = { roleKey: body.roleKey, nameBn, nameEn,
      permissions: [...perms],
      status: sensitive ? "pending_approval" : "active",
      builtin: false, createdBy: actor.actorId, approvedBy: null,
      revision: 1 };
    site.roles.set(role.roleKey, role);
    let approval = null;
    if (sensitive) {
      approval = this.#newApproval(site, actor, "role_activation",
        null, role.roleKey);
      this.#history(site, actor, "role_pending_approval", null,
        role.roleKey);
    } else {
      this.#history(site, actor, "role_created", null, role.roleKey);
    }
    this.#audit(actor, "role_created", `${siteId}:${role.roleKey}`,
      sensitive ? "pending_approval" : "ok");
    return { ...this.#roleView(role), siteId,
      approval: approval ? this.#approvalView(approval) : null,
      approvalRequired: sensitive };
  }
  listMembers(actor, siteId) {
    this.#actor(actor);
    const { site } = this.#require(actor, siteId, "members.view");
    return { siteId, members: [...site.members.values()]
      .map((m) => this.#memberView(m)),
      auditChain: false, live: false };
  }
  async inviteMember(actor, siteId, body = {}) {
    this.#actor(actor); this.#writable();
    this.#body(body, ["userId", "roleKey"]);
    const { site, member } = this.#require(
      actor, siteId, "members.manage");
    if (!ID_RE.test(body.userId ?? "")) fail("VALIDATION");
    if (body.userId === actor.actorId) fail("VALIDATION");
    const role = site.roles.get(body.roleKey);
    if (!role || role.roleKey === "guest") fail("NOT_FOUND", 404);
    if (role.status !== "active") fail("APPROVAL_REQUIRED", 409);
    this.#assertGrantable(actor, site, member, role);
    const existing = this.#member(site, body.userId);
    if (existing && ["active", "suspended"].includes(existing.status))
      fail("MEMBER_EXISTS", 409);
    if (existing && ["invited", "pending_approval"]
      .includes(existing.status)) {
      if (existing.roleKey === body.roleKey)
        return { ...this.#memberView(existing), siteId,
          inviteTokenOnce: null, alreadyInvited: true };
      fail("MEMBER_EXISTS", 409);
    }
    if (site.members.size >= this.maxMembersPerSite && !existing)
      fail("LIMIT_REACHED", 409);
    const privileged = role.roleKey === "owner";
    const token = randomBytes(24).toString("hex");
    const record = { userId: body.userId, roleKey: role.roleKey,
      status: privileged ? "pending_approval" : "invited",
      invitedBy: actor.actorId, inviteTokenHash: hash(token),
      deliveryStatus: "unknown",
      sessionRevocationStatus: "not_applicable",
      pendingRoleKey: null,
      revision: (existing?.revision ?? 0) + 1 };
    site.members.set(body.userId, record);
    let approval = null;
    if (privileged) {
      approval = this.#newApproval(site, actor, "membership_grant",
        body.userId, role.roleKey);
      this.#history(site, actor, "member_grant_pending_approval",
        body.userId, role.roleKey);
    } else {
      this.#history(site, actor, "member_invited", body.userId,
        role.roleKey);
    }
    // আমন্ত্রণ পাঠানো হয়েছে বলে দাবি শুধু পোর্ট নিশ্চিত করলে;
    // অসংযুক্ত/ব্যর্থ হলে delivery unknown ও টোকেন একবারের জন্য
    // আমন্ত্রণকারীকে ফেরত — আমন্ত্রণকারী নিজে গ্রহণ করতে পারে না,
    // গ্রহণ শুধু আমন্ত্রিত ব্যক্তির নিজের পরিচয়ে।
    let inviteTokenOnce = token;
    if (!privileged && this.deliveryPortBound()) {
      const verdict = await this.#callPort(
        this.invitationDeliveryPort,
        { tenantId: actor.tenantId, siteId, userId: body.userId,
          roleKey: role.roleKey, inviteToken: token });
      if (verdict?.delivered === true
        && isText(verdict.deliveryRef, 3, 255)) {
        record.deliveryStatus = "delivered";
        inviteTokenOnce = null;
      }
    }
    this.#audit(actor, "member_invited", `${siteId}:${body.userId}`,
      privileged ? "pending_approval" : record.deliveryStatus);
    return { ...this.#memberView(record), siteId, inviteTokenOnce,
      approval: approval ? this.#approvalView(approval) : null,
      approvalRequired: privileged };
  }
  #invitee(actor, siteId, body) {
    this.#body(body, ["token"]);
    const site = this.#site(actor, siteId);
    const member = this.#member(site, actor.actorId);
    if (!member || member.status !== "invited"
      || typeof body.token !== "string" || !member.inviteTokenHash)
      fail("INVITE_INVALID", 403);
    const given = Buffer.from(hash(body.token));
    const stored = Buffer.from(member.inviteTokenHash);
    if (given.length !== stored.length
      || !timingSafeEqual(given, stored)) fail("INVITE_INVALID", 403);
    return { site, member };
  }
  acceptInvitation(actor, siteId, body = {}) {
    this.#actor(actor); this.#writable();
    const { site, member } = this.#invitee(actor, siteId, body);
    member.status = "active"; member.inviteTokenHash = null;
    member.revision += 1;
    this.#history(site, actor, "invitation_accepted", actor.actorId,
      member.roleKey);
    this.#audit(actor, "invitation_accepted", siteId);
    return { ...this.#memberView(member), siteId,
      permissions: this.#permissionsOf(site, member) };
  }
  declineInvitation(actor, siteId, body = {}) {
    // প্রত্যাখ্যান প্রত্যাহার-শ্রেণির: কিল-সুইচেও চলে।
    this.#actor(actor);
    const { site, member } = this.#invitee(actor, siteId, body);
    member.status = "declined"; member.inviteTokenHash = null;
    member.revision += 1;
    this.#history(site, actor, "invitation_declined", actor.actorId,
      member.roleKey);
    this.#audit(actor, "invitation_declined", siteId);
    return { ...this.#memberView(member), siteId };
  }
  expireInvitation(actor, siteId, userId, body = {}) {
    this.#actor(actor); this.#body(body, ["reason"]);
    const { site } = this.#require(actor, siteId, "members.manage");
    const member = this.#member(site, userId);
    if (!member) fail("NOT_FOUND", 404);
    if (!["invited", "pending_approval"].includes(member.status))
      fail("INVALID_STATE", 409);
    member.status = "expired"; member.inviteTokenHash = null;
    member.revision += 1;
    for (const a of site.approvals.values())
      if (a.status === "pending" && a.targetUserId === userId)
        { a.status = "rejected"; a.revision += 1; }
    this.#history(site, actor, "invitation_expired", userId,
      member.roleKey);
    this.#audit(actor, "invitation_expired", `${siteId}:${userId}`);
    return { ...this.#memberView(member), siteId };
  }
  changeRole(actor, siteId, userId, body = {}) {
    this.#actor(actor); this.#writable();
    this.#body(body, ["roleKey", "expectedRevision"]);
    const { site, member: me } = this.#require(
      actor, siteId, "members.manage");
    if (userId === actor.actorId) fail("SELF_ROLE_CHANGE", 403);
    const member = this.#member(site, userId);
    if (!member) fail("NOT_FOUND", 404);
    if (member.status !== "active") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== member.revision)
      fail("REVISION_CONFLICT", 409);
    const role = site.roles.get(body.roleKey);
    if (!role || role.roleKey === "guest") fail("NOT_FOUND", 404);
    if (role.status !== "active") fail("APPROVAL_REQUIRED", 409);
    if (member.roleKey === "owner" && me.roleKey !== "owner")
      fail("FORBIDDEN", 403);
    if (role.roleKey !== "owner") this.#assertNotLastOwner(site, member);
    this.#assertGrantable(actor, site, me, role);
    if (member.roleKey === role.roleKey)
      return { ...this.#memberView(member), siteId,
        approvalRequired: false };
    if (role.roleKey === "owner") {
      member.pendingRoleKey = role.roleKey;
      const approval = this.#newApproval(site, actor, "role_change",
        userId, role.roleKey);
      this.#history(site, actor, "role_change_pending_approval",
        userId, role.roleKey);
      this.#audit(actor, "role_change_requested",
        `${siteId}:${userId}`, "pending_approval");
      return { ...this.#memberView(member), siteId,
        approval: this.#approvalView(approval),
        approvalRequired: true };
    }
    member.roleKey = role.roleKey; member.pendingRoleKey = null;
    member.revision += 1;
    this.#history(site, actor, "role_changed", userId, role.roleKey);
    this.#audit(actor, "role_changed", `${siteId}:${userId}`);
    return { ...this.#memberView(member), siteId,
      approvalRequired: false,
      permissions: this.#permissionsOf(site, member) };
  }
  async #revokeSessions(actor, siteId, member) {
    if (typeof this.sessionRevocationPort !== "function") {
      member.sessionRevocationStatus = "unknown";
      return;
    }
    const verdict = await this.#callPort(this.sessionRevocationPort,
      { tenantId: actor.tenantId, siteId, userId: member.userId });
    member.sessionRevocationStatus =
      verdict?.revoked === true
        && isText(verdict.revocationRef, 3, 255)
        ? "revoked" : "unknown";
  }
  async removeMember(actor, siteId, userId, body = {}) {
    // প্রত্যাহার কিল-সুইচেও চলে; নিজে ছাড়তে পারা যায়, শেষ
    // মালিক ছাড়া। সরানোর সঙ্গে সঙ্গে অনুমতি-যাচাই বন্ধ।
    this.#actor(actor); this.#body(body, ["reason", "expectedRevision"]);
    const { site, member: me } = this.#visibleSite(actor, siteId);
    const member = this.#member(site, userId);
    if (!member) fail("NOT_FOUND", 404);
    const selfLeave = userId === actor.actorId
      && member.status === "active";
    if (!selfLeave
      && !this.#permissionsOf(site, me).includes("members.manage"))
      fail("FORBIDDEN", 403);
    if (member.status === "removed") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== member.revision)
      fail("REVISION_CONFLICT", 409);
    if (member.roleKey === "owner" && me?.roleKey !== "owner"
      && !selfLeave) fail("FORBIDDEN", 403);
    this.#assertNotLastOwner(site, member);
    member.status = "removed"; member.inviteTokenHash = null;
    member.pendingRoleKey = null; member.revision += 1;
    for (const a of site.approvals.values())
      if (a.status === "pending" && a.targetUserId === userId)
        { a.status = "rejected"; a.revision += 1; }
    await this.#revokeSessions(actor, siteId, member);
    this.#history(site, actor, "member_removed", userId,
      member.roleKey);
    this.#audit(actor, "member_removed", `${siteId}:${userId}`,
      member.sessionRevocationStatus);
    return { ...this.#memberView(member), siteId,
      permissions: [] };
  }
  async suspendMember(actor, siteId, userId, body = {}) {
    this.#actor(actor); this.#body(body, ["reason"]);
    const { site, member: me } = this.#require(
      actor, siteId, "members.manage");
    if (userId === actor.actorId) fail("SELF_ROLE_CHANGE", 403);
    const member = this.#member(site, userId);
    if (!member) fail("NOT_FOUND", 404);
    if (member.status !== "active") fail("INVALID_STATE", 409);
    if (member.roleKey === "owner" && me.roleKey !== "owner")
      fail("FORBIDDEN", 403);
    this.#assertNotLastOwner(site, member);
    member.status = "suspended"; member.revision += 1;
    await this.#revokeSessions(actor, siteId, member);
    this.#history(site, actor, "member_suspended", userId,
      member.roleKey);
    this.#audit(actor, "member_suspended", `${siteId}:${userId}`,
      member.sessionRevocationStatus);
    return { ...this.#memberView(member), siteId, permissions: [] };
  }
  reactivateMember(actor, siteId, userId, body = {}) {
    this.#actor(actor); this.#writable(); this.#body(body, ["reason"]);
    const { site } = this.#require(actor, siteId, "members.manage");
    const member = this.#member(site, userId);
    if (!member) fail("NOT_FOUND", 404);
    if (member.status !== "suspended") fail("INVALID_STATE", 409);
    member.status = "active"; member.revision += 1;
    this.#history(site, actor, "member_reactivated", userId,
      member.roleKey);
    this.#audit(actor, "member_reactivated", `${siteId}:${userId}`);
    return { ...this.#memberView(member), siteId,
      permissions: this.#permissionsOf(site, member) };
  }
  listApprovals(actor, siteId) {
    this.#actor(actor);
    const { site } = this.#require(actor, siteId, "roles.manage");
    return { siteId, approvals: [...site.approvals.values()]
      .map((a) => this.#approvalView(a)),
      auditChain: false, live: false };
  }
  #approval(actor, siteId, approvalId) {
    const { site, member: me } = this.#visibleSite(actor, siteId);
    const approval = site.approvals.get(approvalId);
    if (!approval) fail("NOT_FOUND", 404);
    if (approval.status !== "pending") fail("INVALID_STATE", 409);
    // four-eyes: অনুরোধকারী বা প্রাপক নিজে অনুমোদন/প্রত্যাখ্যান
    // করতে পারে না; অনুমোদনকারীকে যোগ্য সক্রিয় সদস্য হতে হবে।
    if (actor.actorId === approval.requestedBy
      || actor.actorId === approval.targetUserId)
      fail("SELF_APPROVAL", 403);
    const mine = this.#permissionsOf(site, me);
    const ownerGrant = approval.roleKey === "owner";
    if (ownerGrant ? me?.roleKey !== "owner" || me.status !== "active"
      : !mine.includes("roles.manage")
        && !mine.includes("members.manage"))
      fail("FORBIDDEN", 403);
    return { site, me, approval };
  }
  approveChange(actor, siteId, approvalId, body = {}) {
    this.#actor(actor); this.#writable(); this.#body(body, ["reason"]);
    const { site, approval } = this.#approval(
      actor, siteId, approvalId);
    if (approval.kind === "role_activation") {
      const role = site.roles.get(approval.roleKey);
      if (!role || role.status !== "pending_approval")
        fail("INVALID_STATE", 409);
      role.status = "active"; role.approvedBy = actor.actorId;
      role.revision += 1;
    } else if (approval.kind === "membership_grant") {
      const member = this.#member(site, approval.targetUserId);
      if (!member || member.status !== "pending_approval")
        fail("INVALID_STATE", 409);
      member.status = "invited"; member.revision += 1;
    } else if (approval.kind === "role_change") {
      const member = this.#member(site, approval.targetUserId);
      if (!member || member.status !== "active"
        || member.pendingRoleKey !== approval.roleKey)
        fail("INVALID_STATE", 409);
      member.roleKey = approval.roleKey;
      member.pendingRoleKey = null; member.revision += 1;
    } else fail("INVALID_STATE", 409);
    approval.status = "approved";
    approval.approvedBy = actor.actorId; approval.revision += 1;
    this.#history(site, actor, "change_approved",
      approval.targetUserId, approval.roleKey);
    this.#audit(actor, "change_approved",
      `${siteId}:${approvalId}`);
    return { ...this.#approvalView(approval), siteId };
  }
  rejectChange(actor, siteId, approvalId, body = {}) {
    // প্রত্যাখ্যান আটকানো-শ্রেণির: কিল-সুইচেও চলে।
    this.#actor(actor); this.#body(body, ["reason"]);
    const { site, approval } = this.#approval(
      actor, siteId, approvalId);
    if (approval.kind === "role_activation") {
      const role = site.roles.get(approval.roleKey);
      if (role?.status === "pending_approval")
        { role.status = "rejected"; role.revision += 1; }
    } else if (approval.kind === "membership_grant") {
      const member = this.#member(site, approval.targetUserId);
      if (member?.status === "pending_approval") {
        member.status = "expired"; member.inviteTokenHash = null;
        member.revision += 1;
      }
    } else if (approval.kind === "role_change") {
      const member = this.#member(site, approval.targetUserId);
      if (member) member.pendingRoleKey = null;
    }
    approval.status = "rejected";
    approval.approvedBy = actor.actorId; approval.revision += 1;
    this.#history(site, actor, "change_rejected",
      approval.targetUserId, approval.roleKey);
    this.#audit(actor, "change_rejected", `${siteId}:${approvalId}`);
    return { ...this.#approvalView(approval), siteId };
  }
  checkPermission(actor, siteId, permissionKey) {
    this.#actor(actor);
    if (!PERMISSIONS.includes(permissionKey)) fail("VALIDATION");
    const site = this.#site(actor, siteId);
    const member = this.#member(site, actor.actorId);
    if (member && !["removed", "declined", "expired"]
      .includes(member.status)) {
      const allowed = this.#permissionsOf(site, member)
        .includes(permissionKey);
      return { siteId, permissionKey, allowed,
        roleKey: member.status === "active" ? member.roleKey : null,
        memberStatus: member.status,
        reason: allowed ? "member_permission"
          : member.status !== "active" ? "membership_not_active"
            : "permission_not_granted",
        auditChain: false, live: false };
    }
    if (site.visibility !== "public") fail("NOT_FOUND", 404);
    const allowed = GUEST_PERMISSIONS.includes(permissionKey);
    return { siteId, permissionKey, allowed, roleKey: "guest",
      memberStatus: "guest",
      reason: allowed ? "guest_permission" : "guest_limit",
      auditChain: false, live: false };
  }
  myPermissions(actor, siteId) {
    this.#actor(actor);
    const site = this.#site(actor, siteId);
    const member = this.#member(site, actor.actorId);
    if (member && !["removed", "declined", "expired"]
      .includes(member.status))
      return { siteId, roleKey: member.roleKey,
        memberStatus: member.status,
        permissions: this.#permissionsOf(site, member),
        auditChain: false, live: false };
    if (site.visibility !== "public") fail("NOT_FOUND", 404);
    return { siteId, roleKey: "guest", memberStatus: "guest",
      permissions: [...GUEST_PERMISSIONS],
      auditChain: false, live: false };
  }
  history(actor, siteId) {
    this.#actor(actor);
    const { site, member } = this.#visibleSite(actor, siteId);
    const mine = this.#permissionsOf(site, member);
    if (!mine.includes("members.manage")
      && !mine.includes("roles.manage")) fail("FORBIDDEN", 403);
    return { siteId, changes: structuredClone(site.history),
      auditChain: false, live: false };
  }
  stats(actor, siteId) {
    this.#actor(actor);
    const { site } = this.#require(actor, siteId, "members.view");
    const members = [...site.members.values()];
    const byStatus = {};
    for (const m of members)
      byStatus[m.status] = (byStatus[m.status] ?? 0) + 1;
    return { siteId, roleCount: site.roles.size,
      permissionCount: PERMISSIONS.length,
      sensitivePermissionCount: SENSITIVE_PERMISSIONS.length,
      memberCount: members.length, membersByStatus: byStatus,
      pendingApprovalCount: [...site.approvals.values()]
        .filter((a) => a.status === "pending").length,
      historyCount: site.history.length,
      customers: 0, revenue: 0, pilot: 0,
      auditChain: false, live: false };
  }
  screenData(actor, siteId = null) {
    this.#actor(actor);
    const base = { ownershipPortBound: this.ownershipPortBound(),
      deliveryPortBound: this.deliveryPortBound(),
      writesFrozen: this.#frozen(), auditChain: false, live: false };
    if (!siteId)
      return { ...base, site: null, sites: this.listSites(actor).sites,
        members: [], roles: [], approvals: [], changes: [] };
    const { site, member } = this.#visibleSite(actor, siteId);
    const mine = this.#permissionsOf(site, member);
    return { ...base, site: this.#siteView(actor, site),
      sites: [this.#siteView(actor, site)],
      members: mine.includes("members.view")
        ? [...site.members.values()].map((m) => this.#memberView(m))
        : [],
      roles: mine.includes("roles.view")
        ? [...site.roles.values()].map((r) => this.#roleView(r))
        : [...site.roles.values()].filter((r) => r.roleKey === "guest")
          .map((r) => this.#roleView(r)),
      approvals: mine.includes("roles.manage")
        ? [...site.approvals.values()]
          .filter((a) => a.status === "pending")
          .map((a) => this.#approvalView(a)) : [],
      changes: mine.includes("members.manage")
        || mine.includes("roles.manage")
        ? structuredClone(site.history) : [] };
  }
}
