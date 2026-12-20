import { fail } from "./errors.js";

/**
 * Authoritative membership directory — the anti-stranger boundary.
 *
 * Chat never trusts client-supplied membership. The host populates this
 * directory server-side from the identity / tenant / community modules
 * (who belongs to which tenant/institution, and which community groups
 * they share), or injects its own object with the same three methods:
 *
 *   isTenantMember(tenantId, userId)        -> boolean
 *   sharedGroups(tenantId, userA, userB)    -> string[] of group ids both share
 *   groupsOf(tenantId, userId)              -> string[]
 *
 * "Group" here means a community/institution group (class, cohort, club)
 * owned by the community module — not a chat conversation. A chat group
 * conversation is created inside a tenant from tenant members only.
 */
export class MembershipDirectory {
  constructor() {
    this.tenants = new Map(); // tenantId -> Set<userId>
    this.groups = new Map(); // `${tenantId}:${groupId}` -> Set<userId>
  }

  addTenantMember(tenantId, userId) {
    requireId(tenantId, "tenantId"); requireId(userId, "userId");
    if (!this.tenants.has(tenantId)) this.tenants.set(tenantId, new Set());
    this.tenants.get(tenantId).add(userId);
    return this;
  }

  removeTenantMember(tenantId, userId) {
    this.tenants.get(tenantId)?.delete(userId);
    for (const [key, members] of this.groups) {
      if (key.startsWith(`${tenantId}:`)) members.delete(userId);
    }
    return this;
  }

  /** Register/replace a community group's members (host-side only). */
  setGroupMembers(tenantId, groupId, userIds) {
    requireId(tenantId, "tenantId"); requireId(groupId, "groupId");
    if (!Array.isArray(userIds)) fail("INVALID_MEMBERS", "userIds must be an array");
    const members = new Set();
    for (const userId of userIds) {
      requireId(userId, "userId");
      // A group member who is not in the tenant is a data error, not a
      // back door: refuse to register them.
      if (!this.isTenantMember(tenantId, userId)) {
        fail("NOT_TENANT_MEMBER", `user ${userId} is not a member of tenant ${tenantId}`);
      }
      members.add(userId);
    }
    this.groups.set(`${tenantId}:${groupId}`, members);
    return this;
  }

  isTenantMember(tenantId, userId) {
    return this.tenants.get(tenantId)?.has(userId) ?? false;
  }

  groupsOf(tenantId, userId) {
    const out = [];
    for (const [key, members] of this.groups) {
      if (key.startsWith(`${tenantId}:`) && members.has(userId)) {
        out.push(key.slice(tenantId.length + 1));
      }
    }
    return out.sort();
  }

  sharedGroups(tenantId, userA, userB) {
    const b = new Set(this.groupsOf(tenantId, userB));
    return this.groupsOf(tenantId, userA).filter((g) => b.has(g));
  }
}

export function requireId(value, field) {
  if (typeof value !== "string" || value.trim() === "" || value.length > 200) {
    fail("INVALID_ID", `${field} must be a non-empty string`);
  }
  return value;
}
