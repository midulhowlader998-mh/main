// ধাপ ৬৫৬–৬৬০ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। সম্মতি পর্দায়
// সাইটের নাম, ফেরত-ঠিকানার হোস্ট ও ঠিক কোন তথ্য যাবে তা সহজ ভাষায়;
// পাসওয়ার্ড কখনো যাবে না তা স্পষ্ট। secret/কোড/টোকেন/হ্যাশ পর্দায়
// নেই। একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, সৎ খালি অবস্থা।
import { errorMessages } from "./errors.js";
import { SSO_SCOPE_DESCRIPTIONS } from "./service.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "অন্য সাইটে লগইন", en: "Sign in to another site" },
  consentHeadline: { bn: "এই সাইটে লগইন করবেন?",
    en: "Sign in to this site?" },
  willShare: { bn: "অনুমতি দিলে সাইটটি পাবে:",
    en: "If you allow, the site will receive:" },
  noPassword: { bn: "আপনার পাসওয়ার্ড কখনো এই সাইটে যাবে না।",
    en: "Your password will never go to this site." },
  approve: { bn: "অনুমতি দিন", en: "Allow" },
  deny: { bn: "অস্বীকার করুন", en: "Deny" },
  redirectTo: { bn: "লগইনের পর ফিরে যাবেন:", en: "After login you return to:" },
  ageRestricted: { bn: "অপ্রাপ্তবয়স্ক বা বয়স-অজানা অ্যাকাউন্ট বলে শুধু সীমিত তথ্য দেওয়া যাবে।",
    en: "Only limited information can be shared for a minor or age-unverified account." },
  signingUnbound: { bn: "স্বাক্ষরিত পরিচয়-টোকেন (id_token) এখনো চালু নয়; লগইন অস্বচ্ছ টোকেনে হবে।",
    en: "Signed identity tokens (id_token) are not available yet; login uses opaque tokens." },
  noClients: { bn: "এখনো কোনো ক্লায়েন্ট নিবন্ধিত নেই।",
    en: "No clients registered yet." },
  noConsents: { bn: "কোনো সাইটকে এখনো অনুমতি দেওয়া হয়নি।",
    en: "No site has been given permission yet." },
  secretOnce: { bn: "ক্লায়েন্ট secret শুধু তৈরি বা ঘূর্ণনের উত্তরে একবার দেখানো হয়; পরে আর দেখা যাবে না।",
    en: "The client secret is shown only once, at creation or rotation; it cannot be seen again." },
  revoke: { bn: "অনুমতি ফিরিয়ে নিন", en: "Revoke permission" },
  state: {
    active: { bn: "সক্রিয়", en: "Active" },
    disabled: { bn: "বন্ধ", en: "Disabled" },
  },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
const base = (loc) => ({ locale: loc, layout: "mobile-first",
  languageToggle: { options: ["bn", "en"], selected: loc, count: 1 } });
const scopeLines = (scopes, loc) => (scopes ?? []).map((entry) => {
  const scope = typeof entry === "string" ? entry : entry.scope;
  const description = (typeof entry === "object" && entry.description)
    || SSO_SCOPE_DESCRIPTIONS[scope];
  return { scope, label: description ? pick(description, loc) : scope,
    labels: description ?? null };
});

export function ssoConsentScreen(prepared = {}, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const client = prepared.client ?? {};
  return { ...base(loc), state: "consent",
    headline: pick(L.consentHeadline, loc),
    headlines: { bn: L.consentHeadline.bn, en: L.consentHeadline.en },
    requestId: prepared.requestId ?? null,
    clientName: escapeHtml(client.name ?? ""),
    clientDescription: client.description
      ? escapeHtml(client.description) : null,
    redirectHost: prepared.redirectHost ?? null,
    redirectLabel: pick(L.redirectTo, loc),
    willShareLabel: pick(L.willShare, loc),
    scopes: scopeLines(prepared.scopes, loc),
    noPasswordNotice: pick(L.noPassword, loc),
    ageRestricted: Boolean(prepared.ageRestricted),
    ageNotice: prepared.ageRestricted ? pick(L.ageRestricted, loc) : null,
    signingBound: Boolean(prepared.signingBound),
    signingNotice: prepared.signingBound
      ? null : pick(L.signingUnbound, loc),
    approveLabel: pick(L.approve, loc), denyLabel: pick(L.deny, loc),
    canApprove: true, canDeny: true, expiresAt: prepared.expiresAt ?? null };
}
export function ssoScreen({ clients = [], consents = [], role = "member",
  signingBound = false } = {}, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return { ...base(loc), role,
    headline: pick(L.headline, loc),
    headlines: { bn: L.headline.bn, en: L.headline.en },
    secretNotice: pick(L.secretOnce, loc),
    signingBound: Boolean(signingBound),
    signingNotice: signingBound ? null : pick(L.signingUnbound, loc),
    clients: { total: clients.length,
      emptyLabel: clients.length ? null : pick(L.noClients, loc),
      cards: clients.map((c) => ({ clientId: c.clientId,
        name: escapeHtml(c.name), clientType: c.clientType,
        redirectUris: [...(c.redirectUris ?? [])],
        scopes: scopeLines(c.scopes, loc), state: c.state,
        stateLabel: pick(L.state[c.state] ?? L.state.active, loc),
        hasSecret: Boolean(c.hasSecret),
        canDisable: c.state === "active"
          && ["developer", "security_operator", "super_admin"].includes(role),
        canRotateSecret: c.state === "active"
          && c.clientType === "confidential" && role === "developer" })) },
    consents: { total: consents.length,
      emptyLabel: consents.length ? null : pick(L.noConsents, loc),
      cards: consents.map((x) => ({ consentId: x.consentId,
        clientId: x.clientId, clientName: escapeHtml(x.clientName ?? ""),
        scopes: scopeLines(x.scopeDescriptions ?? x.scopes, loc),
        grantedAt: x.grantedAt ?? null,
        revokeLabel: pick(L.revoke, loc), canRevoke: true })) },
    canRegisterClient: role === "developer" };
}
export function ssoErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { ...base(loc), state: "error", code,
    message: pick(messages, loc), messages };
}
