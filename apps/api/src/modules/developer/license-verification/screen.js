// ধাপ ৬৮৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। অপেক্ষমাণ
// ঘোষণা অপেক্ষমাণই দেখায়, যাচাইকৃত বলে দেখানো হয় না।
// প্রমাণ-রেফারেন্স পর্দায় আসে না; শুধু প্রমাণের ধরন ও সংখ্যা।
// একটিমাত্র বাংলা|EN ভাষা-বদল, মোবাইল-প্রথম, সৎ খালি অবস্থা।
import { errorMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;")
  .replaceAll("'", "&#39;");
const L = {
  headline: { bn: "লাইসেন্স যাচাই", en: "License verification" },
  empty: { bn: "এখনো কোনো লাইসেন্স ঘোষণা নেই। অধিকারের ঘোষণা ছাড়া প্রকাশ বা বিক্রি হবে না।",
    en: "No license declarations yet. Nothing can be published or sold without a rights declaration." },
  note: { bn: "ঘোষণা মানেই যাচাই নয়; যাচাই সেবার সিদ্ধান্ত ছাড়া প্রকাশের দরজা খুলবে না। প্রমাণের বিষয়বস্তু এখানে দেখানো হয় না।",
    en: "A declaration is not verification; the publish gate stays closed without a verification decision. Evidence contents are never shown here." },
  portUnbound: { bn: "যাচাই সেবা যুক্ত নয়, তাই ঘোষণা অপেক্ষমাণ আছে; যাচাইকৃত বলে ধরা হয়নি।",
    en: "The verification service is not connected, so declarations stay pending and are not treated as verified." },
  frozen: { bn: "নতুন লেখা বন্ধ আছে; প্রত্যাহার ও বাতিল তবু চলবে, প্রকাশের দরজা বন্ধ থাকবে।",
    en: "New writes are disabled; withdraw and revoke still work, and the publish gate stays closed." },
  types: {
    original: { bn: "মৌলিক কাজ", en: "Original work" },
    licensed: { bn: "লাইসেন্সকৃত", en: "Licensed" },
    public_domain: { bn: "সর্বজনীন ক্ষেত্র", en: "Public domain" },
  },
  states: {
    pending_verification: { bn: "যাচাই অপেক্ষমাণ — প্রকাশ আটকানো",
      en: "Verification pending — publishing blocked" },
    verified: { bn: "যাচাই হয়েছে", en: "Verified" },
    rejected: { bn: "যাচাইয়ে বাতিল — প্রকাশ আটকানো",
      en: "Rejected in verification — publishing blocked" },
    expired: { bn: "মেয়াদ পেরিয়েছে — নবায়ন ছাড়া প্রকাশ নয়",
      en: "Expired — no publishing without renewal" },
    revoked: { bn: "প্রত্যাহার করা হয়েছে — প্রকাশ আটকানো",
      en: "Revoked — publishing blocked" },
    withdrawn: { bn: "নিজে তুলে নেওয়া হয়েছে",
      en: "Withdrawn by the declarant" },
    conflict_hold: { bn: "দাবির বিরোধ চলছে — মীমাংসা ছাড়া প্রকাশ নয়",
      en: "Claim conflict — no publishing until resolved" },
  },
  uses: {
    publish: { bn: "প্রকাশ", en: "Publish" },
    sell: { bn: "বিক্রি", en: "Sell" },
    modify: { bn: "পরিবর্তন", en: "Modify" },
    redistribute: { bn: "পুনর্বিতরণ", en: "Redistribute" },
  },
  evidence: { bn: "প্রমাণ", en: "evidence" },
  hasExpiry: { bn: "মেয়াদ আছে", en: "Has an expiry" },
  noExpiry: { bn: "মেয়াদ নেই", en: "No expiry" },
  verify: { bn: "যাচাই চান", en: "Request verification" },
  withdraw: { bn: "তুলে নিন", en: "Withdraw" },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
export function licenseVerificationScreen(
  { declarations = [], role = "developer", writesFrozen = false,
    verificationPortBound = false } = {}, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    locale: loc, role, layout: "mobile-first",
    minTouchTargetPx: 44,
    languageToggle: { options: ["bn", "en"], selected: loc,
      count: 1 },
    headline: pick(L.headline, loc),
    headlines: { bn: L.headline.bn, en: L.headline.en },
    note: pick(L.note, loc),
    notes: { bn: L.note.bn, en: L.note.en },
    emptyLabel: declarations.length ? null : pick(L.empty, loc),
    portUnboundLabel: verificationPortBound
      ? null : pick(L.portUnbound, loc),
    frozenLabel: writesFrozen ? pick(L.frozen, loc) : null,
    total: declarations.length,
    cards: declarations.map((d) => ({
      declarationId: d.declarationId,
      declarationType: d.declarationType,
      typeLabel: pick(L.types[d.declarationType]
        ?? L.types.original, loc),
      subjectKind: d.subjectKind,
      subjectId: escapeHtml(d.subjectId),
      subjectVersion: d.subjectVersion,
      state: d.state,
      stateLabel: pick(L.states[d.state]
        ?? L.states.pending_verification, loc),
      verified: d.state === "verified",
      publishBlocked: d.state !== "verified",
      scope: [...(d.scope ?? [])],
      scopeLabels: (d.scope ?? []).map((u) =>
        pick(L.uses[u] ?? { bn: u, en: u }, loc)),
      // প্রমাণের শুধু ধরন ও সংখ্যা; রেফারেন্স বা বিষয়বস্তু নয়।
      evidenceKinds: (d.evidence ?? []).map((e) => e.kind),
      evidenceCount: d.evidenceCount
        ?? (d.evidence ?? []).length,
      evidenceLabel: `${d.evidenceCount
        ?? (d.evidence ?? []).length} ${pick(L.evidence, loc)}`,
      expiryLabel: d.hasExpiry
        ? pick(L.hasExpiry, loc) : pick(L.noExpiry, loc),
      licensorName: d.licensorName
        ? escapeHtml(d.licensorName) : null,
      // যাচাই বোতাম শুধু তখনই, যখন পোর্ট সত্যিই যুক্ত আছে।
      canVerify: Boolean(verificationPortBound) && !writesFrozen
        && d.state === "pending_verification"
        && role === "developer",
      verifyLabel: verificationPortBound
        && d.state === "pending_verification"
        ? pick(L.verify, loc) : null,
      canWithdraw: !["withdrawn", "revoked"].includes(d.state)
        && role === "developer",
      withdrawLabel: !["withdrawn", "revoked"].includes(d.state)
        ? pick(L.withdraw, loc) : null,
    })),
  };
}
export function licenseVerificationErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    minTouchTargetPx: 44,
    languageToggle: { options: ["bn", "en"], selected: loc,
      count: 1 },
    state: "error", code, total: 0, cards: [],
    message: pick(messages, loc), messages };
}
