// ধাপ ৭৪৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। কর্তৃপক্ষ পোর্ট
// অসংযুক্ত হলে সৎ অবস্থা দেখায়, সক্রিয় অনুমতির ভান নয়। একটিমাত্র
// ভাষা-বদল, মোবাইল-প্রথম, সৎ খালি অবস্থা। গণনা আসল রেকর্ড থেকে।
import { errorMessages, statusMessages, grantRoleMessages,
  scopeMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "ভূমিকা যাচাই", en: "Role verification" },
  noAuthority: { bn: "অনুমোদনের কর্তৃপক্ষ যাচাইয়ের পোর্ট যুক্ত নেই; কোনো আবেদনে সিদ্ধান্ত হয় না এবং কোনো অনুমতিই সক্রিয় ধরা হয় না।",
    en: "The approving-authority port is not connected; no request can be decided and no grant counts as active." },
  authorityBound: { bn: "কর্তৃপক্ষ যাচাইয়ের পোর্ট যুক্ত আছে; সিদ্ধান্ত শুধু যাচাই হওয়া সুপার অ্যাডমিনের হাতে, চার-চোখ নিয়মে।",
    en: "The authority port is connected; only a verified super admin can decide, under the four-eyes rule." },
  grants: { bn: "অনুমতির আবেদন ও অনুমতি", en: "Grant requests and grants" },
  noGrants: { bn: "এখনো কোনো আবেদন নেই। আবেদন ও অনুমোদন ছাড়া কর্মী-ভূমিকা নয়।", en: "No requests yet. No staff role without a request and approval." },
  pending: { bn: "অপেক্ষমাণ", en: "Pending" },
  active: { bn: "সক্রিয়", en: "Active" },
  expired: { bn: "মেয়াদ শেষ", en: "Expired" },
  revoked: { bn: "প্রত্যাহৃত", en: "Revoked" },
  rejected: { bn: "প্রত্যাখ্যাত", en: "Rejected" },
  expiresAt: { bn: "মেয়াদ শেষ হবে", en: "Expires at" },
  evidenceUnverified: { bn: "প্রমাণ-তথ্য যাচাই হয়নি (যাচাইয়ের পোর্ট নেই)", en: "Evidence not verified (no verification port)" },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
export function roleVerificationScreen({ grants = [], authorityBound = false,
  role = "member" } = {}, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const count = (s) => grants.filter((g) => g.status === s).length;
  return {
    locale: loc, role, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.headline, loc),
    headlines: { bn: L.headline.bn, en: L.headline.en },
    authority: { bound: Boolean(authorityBound),
      mode: authorityBound ? "authority_bound" : "no_authority",
      stateLabel: pick(authorityBound ? L.authorityBound : L.noAuthority, loc) },
    summary: ["pending", "active", "expired", "revoked", "rejected"]
      .map((s) => ({ status: s, label: pick(L[s], loc), value: count(s) })),
    grants: { label: pick(L.grants, loc), total: grants.length,
      emptyLabel: grants.length ? null : pick(L.noGrants, loc),
      cards: grants.map((g) => ({ grantId: g.grantId,
        subjectId: g.subjectId, grantRole: g.grantRole,
        grantRoleLabel: pick(grantRoleMessages(g.grantRole), loc),
        scope: g.scope, scopeLabel: pick(scopeMessages(g.scope), loc),
        status: g.status,
        statusLabel: pick(statusMessages(g.status), loc),
        justification: escapeHtml(g.justification),
        evidenceRef: g.evidenceRef, evidenceVerified: false,
        evidenceLabel: g.evidenceRef ? pick(L.evidenceUnverified, loc) : null,
        validityDays: g.validityDays,
        expiresAt: g.expiresAt,
        expiresAtLabel: g.expiresAt ? pick(L.expiresAt, loc) : null,
        decisionReason: g.decisionReason == null
          ? null : escapeHtml(g.decisionReason),
        revokeReason: g.revokeReason == null
          ? null : escapeHtml(g.revokeReason) })) },
  };
}
export function roleVerificationErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}
