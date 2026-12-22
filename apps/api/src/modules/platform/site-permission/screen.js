// ধাপ ৯৮৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড, সৎ খালি/অজানা অবস্থা।
// অতিথির কাছে সম্পাদনার বোতাম দেখানো হয় না; অনুমোদন-বাকি ভূমিকা
// বা সদস্যকে কার্যকর বলে দেখানো হয় না।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "সাইট অনুমতি", en: "Site permissions" },
  empty: { bn: "এখনো কোনো সাইট নেই; মালিকানা যাচাই ছাড়া সাইট বসে না।", en: "No sites yet; a site is not seated without ownership verification." },
  members: { bn: "সদস্য", en: "Members" },
  roles: { bn: "ভূমিকা ও অনুমতি", en: "Roles and permissions" },
  approvals: { bn: "অনুমোদন বাকি — দ্বিতীয় ব্যক্তির সিদ্ধান্ত ছাড়া কার্যকর নয়", en: "Awaiting approval — not in effect without a second person's decision" },
  history: { bn: "অনুমতি বদলের ইতিহাস", en: "Permission change history" },
  guestLimit: { bn: "অতিথি শুধু প্রকাশ্য সাইট দেখতে পারে; সম্পাদনা, প্রকাশ বা মোছা নয়।", en: "Guests can only view a public site; no editing, publishing or deleting." },
  portUnbound: { bn: "মালিকানা যাচাই সংযুক্ত নয়; নতুন সাইটের মালিক বসানো যাবে না।", en: "Ownership verification is not connected; no new site owner can be seated." },
  deliveryUnknown: { bn: "আমন্ত্রণ পাঠানোর ব্যবস্থা সংযুক্ত নয়; পাঠানো হয়েছে কিনা অজানা।", en: "Invitation delivery is not connected; whether it was sent is unknown." },
  frozen: { bn: "নতুন ভূমিকা, আমন্ত্রণ ও অনুমতি-দান বন্ধ; প্রত্যাহার ও আটকানো চলবে।", en: "New roles, invitations and grants are disabled; revoking and suspending still work." },
  active: { bn: "সক্রিয়", en: "Active" },
  invited: { bn: "আমন্ত্রিত — গ্রহণ বাকি", en: "Invited — acceptance pending" },
  pending_approval: { bn: "অনুমোদন বাকি — কার্যকর নয়", en: "Awaiting approval — not in effect" },
  suspended: { bn: "আটকানো", en: "Suspended" },
  removed: { bn: "সরানো", en: "Removed" },
  declined: { bn: "প্রত্যাখ্যান করা", en: "Declined" },
  expired: { bn: "মেয়াদ শেষ", en: "Expired" },
  rejected: { bn: "প্রত্যাখ্যাত", en: "Rejected" },
  public: { bn: "প্রকাশ্য সাইট", en: "Public site" },
  private: { bn: "ব্যক্তিগত সাইট", en: "Private site" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function sitePermissionScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const site = data?.site ?? null;
  const myPermissions = site?.myPermissions ?? [];
  return {
    state: site ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    emptyLabel: site ? null : pick(LABELS.empty, loc),
    siteCards: (data?.sites ?? []).map((s) => ({
      siteId: s.siteId,
      title: escapeHtml(loc === "en" ? s.nameEn : s.nameBn),
      titleBn: s.nameBn, titleEn: s.nameEn,
      visibility: s.visibility,
      visibilityLabel: pick(LABELS[s.visibility], loc),
      myRole: s.myRole, myStatus: s.myStatus,
      memberCount: s.memberCount, roleCount: s.roleCount,
      pendingApprovalCount: s.pendingApprovalCount,
      selected: site?.siteId === s.siteId,
    })),
    title: site ? escapeHtml(loc === "en" ? site.nameEn : site.nameBn)
      : null,
    visibility: site?.visibility ?? null,
    myRole: site?.myRole ?? null,
    myStatus: site?.myStatus ?? null,
    myPermissions,
    guestPermissions: site?.guestPermissions ?? [],
    guestLimitLabel: pick(LABELS.guestLimit, loc),
    membersLabel: pick(LABELS.members, loc),
    memberCards: (data?.members ?? []).map((m) => ({
      userId: m.userId, roleKey: m.roleKey, status: m.status,
      statusLabel: pick(LABELS[m.status] ?? LABELS.invited, loc),
      deliveryStatus: m.deliveryStatus,
      sessionRevocationStatus: m.sessionRevocationStatus,
      pendingRoleKey: m.pendingRoleKey,
    })),
    rolesLabel: pick(LABELS.roles, loc),
    roleCards: (data?.roles ?? []).map((r) => ({
      roleKey: r.roleKey,
      title: escapeHtml(loc === "en" ? r.nameEn : r.nameBn),
      permissions: r.permissions, permissionCount: r.permissions.length,
      status: r.status,
      statusLabel: pick(LABELS[r.status] ?? LABELS.active, loc),
      builtin: r.builtin,
    })),
    approvalsLabel: pick(LABELS.approvals, loc),
    approvalCards: (data?.approvals ?? []).map((a) => ({
      approvalId: a.approvalId, kind: a.kind, roleKey: a.roleKey,
      requestedBy: a.requestedBy, targetUserId: a.targetUserId,
      status: a.status,
    })),
    historyLabel: pick(LABELS.history, loc),
    historyCards: (data?.changes ?? []).map((c) => ({
      seq: c.seq, actorId: c.actorId, targetUserId: c.targetUserId,
      changeKind: c.changeKind, roleKey: c.roleKey,
    })),
    // বোতাম শুধু সার্ভার-দেওয়া অনুমতি থাকলেই; অতিথি/দর্শকের কাছে
    // সম্পাদনা বা সদস্য-ব্যবস্থাপনার বোতাম দেখানো হয় না।
    canManageMembers: myPermissions.includes("members.manage"),
    canManageRoles: myPermissions.includes("roles.manage"),
    canPublish: myPermissions.includes("content.publish"),
    canDelete: myPermissions.includes("content.delete"),
    ownershipPortBound: data?.ownershipPortBound ?? false,
    portLabel: data?.ownershipPortBound
      ? null : pick(LABELS.portUnbound, loc),
    deliveryPortBound: data?.deliveryPortBound ?? false,
    deliveryLabel: data?.deliveryPortBound
      ? null : pick(LABELS.deliveryUnknown, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function sitePermissionErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, siteCards: [],
    memberCards: [], roleCards: [], approvalCards: [],
    historyCards: [], languageToggle: toggle(loc),
    auditChain: false, layout: "mobile_first_cards",
    minTouchTargetPx: 44, live: false,
  };
}
