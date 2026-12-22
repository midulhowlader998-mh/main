// ধাপ ৮৪৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। গণনা (মোট/বৈধ/ভুল/
// দ্বৈত/লেখা/বাদ) সবসময় একসঙ্গে; আংশিক সাফল্য আংশিকই দেখায়।
// পোর্ট অসংযুক্ত থাকলে সৎ pending; সময়ের প্রতিশ্রুতি নেই।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "তথ্য আমদানি", en: "Import data" },
  pending: { bn: "অপেক্ষমাণ — ফাইল এখনো পড়া হয়নি", en: "Pending — file not read yet" },
  staged: { bn: "ফাইল পড়া হয়েছে — ক্ষেত্র মিলিয়ে শুকনো-চালনা করুন", en: "File read — map fields and run a dry run" },
  dry_run_ready: { bn: "শুকনো-চালনা শেষ — গণনা দেখে নিশ্চিত করুন", en: "Dry run done — check the counts and confirm" },
  committing: { bn: "লেখা হচ্ছে", en: "Being written" },
  committed: { bn: "সব সারি আমদানি হয়েছে", en: "All rows imported" },
  partially_committed: { bn: "আংশিক আমদানি — কিছু সারি ঢোকেনি", en: "Partially imported — some rows were not imported" },
  failed: { bn: "ব্যর্থ — ভুলের প্রতিবেদন দেখুন", en: "Failed — see the error report" },
  revoked: { bn: "প্রত্যাহার করা", en: "Revoked" },
  rollback_pending: { bn: "ফিরিয়ে নেওয়া বাকি", en: "Rollback pending" },
  rolled_back: { bn: "ফিরিয়ে নেওয়া হয়েছে", en: "Rolled back" },
  empty: { bn: "এখনো কোনো আমদানি নেই; ফাইল বেছে শুরু করুন।", en: "No imports yet; choose a file to start." },
  scope: { bn: "আমদানির পরিধি", en: "Import scope" },
  personal: { bn: "আমার নিজের তথ্যে", en: "Into my own data" },
  tenant: { bn: "আমার প্রতিষ্ঠানের তথ্যে", en: "Into my organisation's data" },
  mapping: { bn: "ক্ষেত্র মেলান", en: "Map fields" },
  dryRun: { bn: "শুকনো-চালনা", en: "Dry run" },
  commit: { bn: "নিশ্চিত করে লিখুন", en: "Confirm and write" },
  errors: { bn: "ভুলের প্রতিবেদন", en: "Error report" },
  revoke: { bn: "প্রত্যাহার করুন", en: "Revoke" },
  rollback: { bn: "ফিরিয়ে নিন", en: "Roll back" },
  total: { bn: "মোট সারি", en: "Total rows" },
  valid: { bn: "বৈধ", en: "Valid" },
  error: { bn: "ভুল", en: "Errors" },
  duplicate: { bn: "দ্বৈত", en: "Duplicates" },
  written: { bn: "লেখা হয়েছে", en: "Written" },
  skipped: { bn: "বাদ পড়েছে", en: "Skipped" },
  partialNote: { bn: "ভুল বা দ্বৈত সারি ঢুকবে না; বাকিগুলো লিখতে জেনে নিশ্চিত করুন।", en: "Rows with errors or duplicates will not be imported; confirm knowing this." },
  portUnbound: { bn: "আমদানির ব্যবস্থা পুরোপুরি সংযুক্ত নয়; প্রস্তুত হলে এখানেই দেখা যাবে।", en: "Import is not fully connected; it will appear here when ready." },
  frozen: { bn: "নতুন আমদানি ও লেখা বন্ধ; প্রত্যাহার ও ফিরিয়ে নেওয়া চলবে।", en: "New imports and writes are disabled; revoking and rollback still work." },
  safetyNote: { bn: "শুকনো-চালনা ছাড়া মূল তথ্যে লেখা হয় না; অন্যের তথ্য বা গোপন ক্ষেত্র ফাইল দিয়ে ঢোকানো যায় না।", en: "Nothing is written without a dry run; other people's data or secret fields cannot be imported." },
};
const SCOPE_LABELS = {
  contacts: { bn: "যোগাযোগ", en: "Contacts" },
  content: { bn: "বিষয়বস্তু", en: "Content" },
  products: { bn: "পণ্য", en: "Products" },
  members: { bn: "সদস্য", en: "Members" },
  records: { bn: "নথি", en: "Records" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function dataImportScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const selected = data?.selected ?? null;
  const portsBound = data?.sourceBound && data?.storageBound;
  const count = (j, key, label) => ({
    key, label: pick(LABELS[label], loc), value: j[key] });
  return {
    state: (data?.imports ?? []).length ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "member",
    emptyLabel: (data?.imports ?? []).length
      ? null : pick(LABELS.empty, loc),
    scopeLabel: pick(LABELS.scope, loc),
    scopeOptions: (data?.scopes ?? []).map((s) => ({
      scope: s, label: pick(SCOPE_LABELS[s] ?? SCOPE_LABELS.records, loc),
    })),
    subjectOptions: [
      { subjectType: "personal", label: pick(LABELS.personal, loc) },
      ...(data?.role === "tenant_admin"
        ? [{ subjectType: "tenant", label: pick(LABELS.tenant, loc) }]
        : []),
    ],
    formatOptions: [...(data?.formats ?? [])],
    duplicatePolicyOptions: [...(data?.duplicatePolicies ?? [])],
    safetyNote: pick(LABELS.safetyNote, loc),
    importCards: (data?.imports ?? []).map((j) => ({
      importId: j.importId, subjectType: j.subjectType,
      subjectLabel: pick(LABELS[j.subjectType] ?? LABELS.personal, loc),
      targetScope: j.targetScope,
      scopeLabel: pick(
        SCOPE_LABELS[j.targetScope] ?? SCOPE_LABELS.records, loc),
      format: j.format, fileName: j.fileName, status: j.status,
      statusLabel: pick(LABELS[j.status] ?? LABELS.pending, loc),
      counts: [
        count(j, "totalRows", "total"), count(j, "validRows", "valid"),
        count(j, "errorRows", "error"),
        count(j, "duplicateRows", "duplicate"),
        count(j, "writtenRows", "written"),
        count(j, "skippedRows", "skipped"),
      ],
      partial: j.status === "partially_committed"
        || (j.status === "dry_run_ready"
          && ((j.errorRows ?? 0) > 0 || (j.duplicateRows ?? 0) > 0)),
      partialLabel: (j.errorRows ?? 0) > 0
        || (j.duplicateRows ?? 0) > 0
        ? pick(LABELS.partialNote, loc) : null,
      pendingReason: j.pendingReason,
      failureReason: j.failureReason,
      canMap: ["pending", "staged", "dry_run_ready", "failed"]
        .includes(j.status) && j.requestedBy === data?.actorId,
      mappingLabel: pick(LABELS.mapping, loc),
      canDryRun: j.status === "staged" && !!j.mapping
        && j.requestedBy === data?.actorId,
      dryRunLabel: pick(LABELS.dryRun, loc),
      canCommit: j.canCommit,
      commitLabel: j.canCommit ? pick(LABELS.commit, loc) : null,
      errorsLabel: pick(LABELS.errors, loc),
      canRevoke: !["revoked", "committed", "partially_committed",
        "committing", "rollback_pending"].includes(j.status),
      revokeLabel: pick(LABELS.revoke, loc),
      canRollback: ["committed", "partially_committed",
        "rollback_pending"].includes(j.status),
      rollbackLabel: pick(LABELS.rollback, loc),
      selected: selected?.importId === j.importId,
    })),
    selectedImportId: selected?.importId ?? null,
    portsBound: !!portsBound,
    portLabel: portsBound ? null : pick(LABELS.portUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}
export function dataImportErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, importCards: [],
    scopeOptions: [], languageToggle: toggle(loc), auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}
