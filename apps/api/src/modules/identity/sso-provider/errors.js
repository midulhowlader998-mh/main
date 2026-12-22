// ধাপ ৬৫৬–৬৬০ অন্য সাইটে লগইন (SSO): সব ত্রুটি-বার্তা বাংলা ও
// ইংরেজি দুই ভাষায়। ভুল/বাতিল/মেয়াদোত্তীর্ণ/অন্য ভাড়াটের কোড বা
// টোকেন — বাইরে একই সাধারণ INVALID_GRANT/INVALID_TOKEN; আসল কারণ
// শুধু অডিটে, বার্তায় ফাঁস নয়।
export class SsoProviderError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en ?? "SSO request could not be completed.");
    this.name = "SsoProviderError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new SsoProviderError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া তথ্য পাওয়া যায়নি।", en: "The requested item was not found." },
  INVALID_REDIRECT_URI: { bn: "ফেরত-ঠিকানা (redirect URI) গ্রহণযোগ্য নয়; শুধু নিবন্ধিত https ঠিকানা হুবহু চলবে।",
    en: "The redirect URI is not acceptable; only an exact registered https URI is allowed." },
  INVALID_SCOPE: { bn: "স্কোপ ঠিক নয়; তালিকার বাইরের, ওয়াইল্ডকার্ড বা ক্লায়েন্টে না-থাকা স্কোপ দেওয়া যায় না।",
    en: "Invalid scope; unknown, wildcard, or unregistered scopes are never granted." },
  MINOR_SCOPE_DENIED: { bn: "অপ্রাপ্তবয়স্ক বা বয়স-অজানা অ্যাকাউন্টে এই তথ্য অন্য সাইটে দেওয়া যায় না।",
    en: "This information cannot be shared with another site for a minor or age-unverified account." },
  INVALID_CLIENT: { bn: "ক্লায়েন্ট যাচাই করা যায়নি।", en: "Client authentication failed." },
  INVALID_GRANT: { bn: "অনুমোদন-কোড বা রিফ্রেশ টোকেন গ্রহণ করা যায়নি।",
    en: "The authorization code or refresh token was not accepted." },
  INVALID_TOKEN: { bn: "টোকেন গ্রহণ করা যায়নি।", en: "The token was not accepted." },
  SCOPE_DENIED: { bn: "এই টোকেনের এই কাজের অনুমতি (স্কোপ) নেই।",
    en: "This token does not have the scope for this operation." },
  ACCESS_DENIED: { bn: "ব্যবহারকারী সম্মতি দেননি; লগইন হয়নি।",
    en: "The user did not consent; login did not happen." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।",
    en: "This cannot be done in the current state." },
  CLIENT_LIMIT: { bn: "সক্রিয় ক্লায়েন্টের সীমা পূর্ণ; আগে একটি বন্ধ করুন।",
    en: "Active client limit reached; disable one first." },
  RATE_LIMITED: { bn: "হার-সীমা পেরিয়ে গেছে; কিছুক্ষণ পরে আবার চেষ্টা করুন।",
    en: "Rate limit exceeded; please retry later." },
  PORT_UNBOUND: { bn: "স্বাক্ষরিত পরিচয়-টোকেনের (id_token) সেবা এখনো যুক্ত নয়, তাই ভুয়া স্বাক্ষরিত টোকেন দেওয়া হয়নি। অস্বচ্ছ (opaque) টোকেন চলবে।",
    en: "Signed identity token (id_token) service is not connected yet, so no fake signed token was issued. Opaque tokens still work." },
  MODULE_DISABLED: { bn: "অন্য সাইটে লগইনের নতুন লেখা বন্ধ আছে; টোকেন ও সম্মতি বাতিল তবু চলবে।",
    en: "New SSO writes are disabled; token and consent revocation still works." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "অন্য সাইটে লগইনের অনুরোধ সম্পন্ন করা যায়নি।",
    en: "SSO request could not be completed." };
