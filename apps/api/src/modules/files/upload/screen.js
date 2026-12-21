import { contextCatalogue, contextPolicy } from "./contexts.js";

// ধাপ 83 পর্দা↔API মিলন: পর্দার প্রতিটি অবস্থা API-র আসল উত্তরেরই
// প্রতিচ্ছবি — বাংলা/ইংরেজি একই অর্থ, মোবাইলে ছোঁয়ার জায়গা ≥44px,
// খালি/অপেক্ষা/আটকানো অবস্থায় নমুনা তথ্য নয়, সৎ বার্তা। storageKey
// বা অন্য গোপন ক্ষেত্র পর্দায় কখনো যায় না।
const MESSAGES = Object.freeze({
  ready:      { bn: "ফাইল বেছে নিন", en: "Choose a file" },
  uploading:  { bn: "আপলোড হচ্ছে…", en: "Uploading…" },
  completed_pending_verification:
              { bn: "আপলোড শেষ — যাচাই চলছে, এখনো ব্যবহার করা যাবে না",
                en: "Upload finished — verification pending, not usable yet" },
  cancelled:  { bn: "আপলোড বাতিল করা হয়েছে", en: "Upload cancelled" },
  failed:     { bn: "আপলোড ব্যর্থ হয়েছে — আবার চেষ্টা করুন", en: "Upload failed — please retry" },
  expired:    { bn: "আপলোডের সময় শেষ — নতুন করে শুরু করুন", en: "Upload expired — start again" },
  blocked:    { bn: "ফাইল সংরক্ষণের জায়গা এখনো চালু হয়নি — আপলোড আটকানো আছে",
                en: "File storage is not configured yet — uploads are blocked" },
  empty:      { bn: "এখনো কোনো আপলোড নেই", en: "No uploads yet" },
});
const ERRORS = Object.freeze({
  STORAGE_NOT_CONFIGURED: MESSAGES.blocked,
  CONTEXT_SIZE_EXCEEDED: { bn: "ফাইলটি এই কাজের জন্য বেশি বড়", en: "File is too large for this purpose" },
  SIZE_EXCEEDED: { bn: "ফাইলটি বেশি বড়", en: "File is too large" },
  CONTEXT_TYPE_NOT_ALLOWED: { bn: "এই ধরনের ফাইল এখানে চলবে না", en: "This file type is not allowed here" },
  EXTENSION_BLOCKED: { bn: "এই ধরনের ফাইল নিরাপত্তার কারণে নেওয়া হয় না", en: "This file type is not accepted for safety" },
  EXTENSION_NOT_ALLOWED: { bn: "এই ধরনের ফাইল নেওয়া হয় না", en: "This file type is not accepted" },
  SIZE_INVALID: { bn: "খালি ফাইল নেওয়া হয় না", en: "Empty files are not accepted" },
  UPLOAD_INCOMPLETE: { bn: "ফাইল পুরোটা পৌঁছায়নি — বাকি অংশ পাঠান বা বাতিল করুন",
                       en: "The file did not fully arrive — send the rest or cancel" },
  UPLOAD_EXPIRED: MESSAGES.expired,
  TOO_MANY_ACTIVE_UPLOADS: { bn: "একসঙ্গে অনেক আপলোড চলছে — একটি শেষ বা বাতিল করুন",
                              en: "Too many uploads at once — finish or cancel one" },
  QUOTA_EXCEEDED: { bn: "সংরক্ষণের জায়গা শেষ", en: "Storage quota exceeded" },
  MAGIC_MISMATCH: { bn: "ফাইলের ভিতরের ধরন ঘোষিত ধরনের সঙ্গে মেলেনি — ফাইলটি নেওয়া হয়নি",
                    en: "File contents do not match the declared type — file refused" },
  CHECKSUM_MISMATCH: { bn: "ফাইলটি পথে বদলে গেছে — আবার আপলোড করুন",
                       en: "File changed in transit — upload again" },
});
const lang = (locale) => (locale === "en" ? "en" : "bn");

export function uploadErrorMessage(code, locale = "bn") {
  const m = ERRORS[code];
  if (m) return m[lang(locale)];
  return lang(locale) === "bn"
    ? "আপলোডে সমস্যা হয়েছে — আবার চেষ্টা করুন"
    : "Something went wrong with the upload — please retry";
}

export function uploadPickerScreen({ context, locale = "bn", storageStatus = null } = {}) {
  const policy = contextPolicy(context);
  const l = lang(locale);
  const blocked = storageStatus !== null && storageStatus.configured !== true;
  return {
    context, locale: l,
    title: policy.label[l],
    accept: policy.extensions.map((e) => `.${e}`).join(","),
    extensions: [...policy.extensions], maxBytes: policy.maxBytes,
    maxSizeLabel: l === "bn"
      ? `সর্বোচ্চ ${Math.round(policy.maxBytes / (1024 * 1024))} মেগাবাইট`
      : `Up to ${Math.round(policy.maxBytes / (1024 * 1024))} MB`,
    state: blocked ? "blocked" : "ready",
    message: blocked ? MESSAGES.blocked[l] : MESSAGES.ready[l],
    canPick: !blocked,
    touchTargetMinPx: 44,
  };
}

export function uploadProgressScreen({ upload, locale = "bn" } = {}) {
  const l = lang(locale);
  if (!upload) return { state: "empty", message: MESSAGES.empty[l], progressPercent: 0,
                        canCancel: false, canRetry: false, usable: false, touchTargetMinPx: 44 };
  const { storageKey, ...safe } = upload; // defence in depth: never render it
  return {
    ...safe, locale: l,
    message: (MESSAGES[upload.state] ?? MESSAGES.failed)[l],
    canCancel: upload.state === "uploading",
    canRetry: ["failed", "expired", "cancelled"].includes(upload.state),
    errorMessage: upload.errorCode ? uploadErrorMessage(upload.errorCode, l) : null,
    touchTargetMinPx: 44,
  };
}

export function uploadContextsScreen(locale = "bn") {
  return { locale: lang(locale), contexts: contextCatalogue(locale), touchTargetMinPx: 44 };
}
