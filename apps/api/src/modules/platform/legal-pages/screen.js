// ধাপ ৭৮৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড, সৎ অপ্রকাশিত অবস্থা।
// খসড়া শুধু কর্মীদের পর্দায়, তাও "খসড়া — প্রকাশিত নয়" লেবেলসহ;
// আইনি পরামর্শ নয় সতর্কবার্তা সবসময় থাকে।
import { DISCLAIMER } from "./content.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "আইনি পৃষ্ঠা", en: "Legal pages" },
  notPublished: { bn: "এখনো প্রকাশিত হয়নি; খসড়া থাকলেও তা প্রকাশিত নয়।", en: "Not published yet; a draft, if any, is not published." },
  published: { bn: "প্রকাশিত", en: "Published" },
  draft: { bn: "খসড়া — প্রকাশিত নয়", en: "Draft — not published" },
  in_review: { bn: "পর্যালোচনায় — প্রকাশিত নয়", en: "In review — not published" },
  approved: { bn: "অনুমোদিত — এখনো প্রকাশিত নয়", en: "Approved — not yet published" },
  rejected: { bn: "প্রত্যাখ্যাত", en: "Rejected" },
  superseded: { bn: "আগের সংস্করণ", en: "Previous version" },
  withdrawn: { bn: "প্রত্যাহার করা", en: "Withdrawn" },
  gateOk: { bn: "দ্বিভাষিক গেট পাস", en: "Bilingual gate passed" },
  gateFail: { bn: "দ্বিভাষিক গেট অপূর্ণ; প্রকাশ হবে না", en: "Bilingual gate incomplete; cannot publish" },
  accept: { bn: "পড়েছি ও সম্মত", en: "I have read and accept" },
  accepted: { bn: "চলতি সংস্করণে সম্মতি নথিভুক্ত", en: "Acceptance of the current version is recorded" },
  needsAcceptance: { bn: "চলতি সংস্করণে সম্মতি বাকি", en: "Acceptance of the current version is outstanding" },
  declined: { bn: "সম্মতি দেওয়া হয়নি বলে নথিভুক্ত", en: "Recorded as not accepted" },
  frozen: { bn: "নতুন লেখা বন্ধ আছে; প্রত্যাহার ও চলতি সংস্করণে সম্মতি চলবে।", en: "New writes are disabled; withdrawal and accepting the current version still work." },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function legalPagesScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const page = data?.page ?? null;
  const role = data?.role ?? "member";
  const staff = role === "super_admin" || role === "reviewer";
  const acceptance = page?.acceptance ?? null;
  return {
    state: page ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    disclaimer: pick(DISCLAIMER, loc),
    disclaimers: { ...DISCLAIMER },
    legalAdvice: false, lawyerReviewProven: false,
    role, slug: data?.slug ?? "terms",
    emptyLabel: page ? null : pick(LABELS.notPublished, loc),
    pageCards: (data?.pages ?? []).map((p) => ({
      slug: p.slug,
      name: escapeHtml(loc === "en" ? p.nameEn : p.nameBn),
      nameBn: p.nameBn, nameEn: p.nameEn,
      status: p.status,
      statusLabel: pick(p.status === "published"
        ? LABELS.published : LABELS.notPublished, loc),
      currentVersion: p.currentVersion,
      acceptanceRequired: p.acceptanceRequired,
      needsAcceptance: p.acceptance?.needsAcceptance ?? false,
      selected: p.slug === (data?.slug ?? "terms"),
    })),
    title: page ? escapeHtml(loc === "en"
      ? page.content.titleEn : page.content.titleBn) : null,
    summary: page ? escapeHtml(loc === "en"
      ? page.content.summaryEn : page.content.summaryBn) : null,
    version: page?.version ?? null,
    contentHash: page?.contentHash ?? null,
    sectionCards: page ? page.content.sections.map((s, i) => ({
      index: i,
      heading: escapeHtml(loc === "en" ? s.headingEn : s.headingBn),
      body: escapeHtml(loc === "en" ? s.bodyEn : s.bodyBn),
    })) : [],
    acceptanceState: acceptance?.state ?? null,
    acceptanceLabel: !acceptance ? null
      : acceptance.state === "accepted_current"
        ? pick(LABELS.accepted, loc)
        : acceptance.state.startsWith("declined")
          ? pick(LABELS.declined, loc)
          : acceptance.needsAcceptance
            ? pick(LABELS.needsAcceptance, loc) : null,
    canAccept: Boolean(page)
      && acceptance?.state !== "accepted_current",
    acceptLabel: pick(LABELS.accept, loc),
    versionCards: staff ? (data?.versions ?? []).map((v) => ({
      version: v.version, status: v.status,
      statusLabel: pick(LABELS[v.status] ?? LABELS.draft, loc),
      gateOk: v.gate.ok,
      gateLabel: pick(v.gate.ok ? LABELS.gateOk : LABELS.gateFail, loc),
      gateFailures: v.gate.failures.length,
      canPatch: role === "super_admin" && v.status === "draft"
        && !data?.writesFrozen,
      canSubmit: role === "super_admin" && v.status === "draft"
        && v.gate.ok && !data?.writesFrozen,
      canReview: v.status === "in_review" && !data?.writesFrozen
        && v.createdBy !== data?.actorId
        && v.submittedBy !== data?.actorId,
      canPublish: role === "super_admin" && v.status === "approved"
        && v.gate.ok && !data?.writesFrozen,
      canWithdraw: v.status === "published"
        && v.version === data?.currentPublished,
    })) : [],
    historyCards: (data?.versions ?? [])
      .filter((v) => ["published", "superseded", "withdrawn"]
        .includes(v.status))
      .map((v) => ({ version: v.version, status: v.status,
        statusLabel: pick(LABELS[v.status], loc) })),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function legalPagesErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, pageCards: [],
    sectionCards: [], versionCards: [],
    disclaimer: pick(DISCLAIMER, loc),
    languageToggle: toggle(loc),
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}
