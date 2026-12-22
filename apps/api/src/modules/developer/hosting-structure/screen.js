// ধাপ ৬৬৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। অপেক্ষমাণ
// ডোমেইন/SSL অপেক্ষমাণই দেখায়, লাইভ বলে দেখানো হয় না।
// একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, সৎ খালি অবস্থা।
import { errorMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "হোস্টিং কাঠামো", en: "Hosting structure" },
  noPlans: { bn: "এখনো কোনো হোস্টিং পরিকল্পনা নেই।",
    en: "No hosting plans yet." },
  notLive: { bn: "কাঠামো তৈরি, এখনো লাইভ নয়।",
    en: "Structure ready, not live yet." },
  domainPending: { bn: "ডোমেইন যাচাই অপেক্ষমাণ।",
    en: "Domain verification pending." },
  domainVerified: { bn: "ডোমেইন যাচাই হয়েছে।",
    en: "Domain verified." },
  sslPending: { bn: "SSL সনদ অপেক্ষমাণ।",
    en: "SSL certificate pending." },
  sslIssued: { bn: "SSL সনদ দেওয়া হয়েছে।",
    en: "SSL certificate issued." },
  portUnbound: { bn: "যাচাই/SSL সেবা যুক্ত নয়, তাই অপেক্ষমাণ আছে।",
    en: "Verification/SSL service is not connected, so it stays pending." },
  frozenNote: { bn: "নতুন লেখা বন্ধ থাকলেও স্থগিত, বাঁধন খোলা ও SSL প্রত্যাহার চলবে।",
    en: "Suspend, unbind and SSL revoke still work while new writes are disabled." },
  usageUnavailable: { bn: "চলমান ব্যবহারের হিসাব এখন পাওয়া যাচ্ছে না।",
    en: "Runtime usage is not available yet." },
  states: {
    draft: { bn: "খসড়া", en: "Draft" },
    ready: { bn: "কাঠামো তৈরি", en: "Structure ready" },
    suspended: { bn: "স্থগিত", en: "Suspended" },
  },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
export function hostingStructureScreen(
  { plans = [], domains = [], usage = null, role = "developer",
    writesFrozen = false, verificationPortBound = false,
    sslPortBound = false } = {}, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    locale: loc, role, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.headline, loc),
    headlines: { bn: L.headline.bn, en: L.headline.en },
    emptyLabel: plans.length ? null : pick(L.noPlans, loc),
    notLiveLabel: pick(L.notLive, loc),
    portUnboundLabel: verificationPortBound && sslPortBound
      ? null : pick(L.portUnbound, loc),
    frozenLabel: writesFrozen ? pick(L.frozenNote, loc) : null,
    plans: { total: plans.length,
      cards: plans.map((p) => ({ planId: p.planId, kind: p.kind,
        runtime: p.runtime, name: escapeHtml(p.name), state: p.state,
        stateLabel: pick(L.states[p.state] ?? L.states.draft, loc),
        live: false, revision: p.revision,
        quotas: { ...p.quotas } })) },
    domains: { total: domains.length,
      cards: domains.map((b) => ({ hostname: b.hostname,
        planId: b.planId, state: b.state, live: false,
        domainLabel: b.state === "verified"
          ? pick(L.domainVerified, loc) : pick(L.domainPending, loc),
        sslState: b.sslState,
        sslLabel: b.sslState === "issued" ? pick(L.sslIssued, loc)
          : b.sslState === "pending" ? pick(L.sslPending, loc) : null })) },
    usage: usage ? { counts: { ...usage.counts },
      runtimeUsageLabel: pick(L.usageUnavailable, loc) } : null,
    // বোতাম শুধু তখনই, যখন সার্ভার সত্যিই কাজটি করতে পারবে।
    canVerifyDomain: Boolean(verificationPortBound)
      && (role === "developer" || role === "site_owner"
        || role === "super_admin"),
    canIssueSsl: Boolean(sslPortBound)
      && (role === "developer" || role === "site_owner"
        || role === "super_admin"),
    canSuspend: role === "developer" || role === "site_owner"
      || role === "super_admin",
  };
}
export function hostingStructureErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}
