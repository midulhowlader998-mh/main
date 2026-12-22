// ধাপ ৬৮১–৬৮৫ নিরাপত্তা স্ক্যান: সব ত্রুটি, ফলাফল (finding) ও
// করণীয় বার্তা বাংলা ও ইংরেজি দুই ভাষায়। গোপন তথ্যের কাঁচা মান,
// নিয়মের হুবহু আকার বা অন্য ভাড়াটের অস্তিত্ব ফাঁস হয় না — শুধু
// শ্রেণি, গুরুত্ব ও করণীয় বলা হয়।
export class SecurityScanError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en ?? "Security scan request could not be completed.");
    this.name = "SecurityScanError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new SecurityScanError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া তথ্য পাওয়া যায়নি।", en: "The requested item was not found." },
  PACKAGE_TOO_LARGE: { bn: "প্যাকেজটি স্ক্যানের সীমার চেয়ে বড়; ছোট করে আবার জমা দিন।", en: "The package exceeds scan limits; reduce it and submit again." },
  RATE_LIMITED: { bn: "হার-সীমা পেরিয়ে গেছে; কিছুক্ষণ পরে আবার চেষ্টা করুন।", en: "Rate limit exceeded; please retry later." },
  IDEMPOTENCY_CONFLICT: { bn: "একই idempotency-চাবিতে ভিন্ন অনুরোধ পাঠানো যাবে না।", en: "The same idempotency key cannot be reused with a different request." },
  APPEAL_NOT_ALLOWED: { bn: "পাস করা স্ক্যানে আপিল করা যায় না।", en: "A passed scan cannot be appealed." },
  APPEAL_ALREADY_PENDING: { bn: "এই স্ক্যানে একটি আপিল ইতিমধ্যে অপেক্ষমাণ আছে।", en: "An appeal for this scan is already pending." },
  APPEAL_ALREADY_DECIDED: { bn: "এই আপিলের সিদ্ধান্ত ইতিমধ্যে দেওয়া হয়েছে।", en: "This appeal has already been decided." },
  APPEAL_NOT_OVERTURNABLE: { bn: "গোপন তথ্য বা নিষিদ্ধ অনুমতির critical ফলাফল আপিলে উল্টানো যায় না; ঠিক করে পুনঃস্ক্যান করুন।", en: "Critical secret or never-granted-permission findings cannot be overturned on appeal; fix them and rescan." },
  RESCAN_MISMATCH: { bn: "পুনঃস্ক্যান একই জমা ও একই ধরনের হতে হবে।", en: "A rescan must be for the same submission and kind." },
  MODULE_DISABLED: { bn: "নিরাপত্তা স্ক্যানের লেখা বন্ধ আছে; স্ক্যান ছাড়া প্রকাশের অনুমতি দেওয়া হয় না।", en: "Security scan writes are disabled; nothing is cleared to publish without a scan record." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "নিরাপত্তা স্ক্যান অনুরোধ সম্পন্ন করা যায়নি।", en: "Security scan request could not be completed." };

// গুরুত্বের স্তর: critical হলে প্রকাশ বন্ধ, high হলে মানুষের
// পর্যালোচনা ছাড়া প্রকাশ নয়, medium/low/info সতর্কতাসহ পাস হতে পারে।
export const SEVERITY_TEXT = Object.freeze({
  critical: { bn: "গুরুতর (critical)", en: "Critical" },
  high: { bn: "উচ্চ (high)", en: "High" },
  medium: { bn: "মাঝারি (medium)", en: "Medium" },
  low: { bn: "নিম্ন (low)", en: "Low" },
  info: { bn: "তথ্য (info)", en: "Info" },
});
export const severityMessages = (severity) =>
  SEVERITY_TEXT[severity] ?? SEVERITY_TEXT.info;

// প্রতিটি নিয়মের ফলাফল-বার্তা ও করণীয়, দুই ভাষায়। নিয়মের হুবহু
// আকার বলা হয় না, যাতে নিয়ম এড়ানোর সূত্র না মেলে।
export const FINDING_TEXT = Object.freeze({
  secret_in_file: {
    bn: "ফাইলে গোপন তথ্যের আকার পাওয়া গেছে; মানটি দেখানো হচ্ছে না।",
    en: "Secret-shaped information was found in a file; the value is not shown.",
    fixBn: "গোপন মান সরিয়ে ফেলুন, চাবিটি বদলে (rotate) নতুন নিন, তারপর পুনঃস্ক্যান করুন।",
    fixEn: "Remove the secret, rotate the credential, then rescan." },
  secret_in_manifest: {
    bn: "ম্যানিফেস্টে গোপন তথ্যের আকার পাওয়া গেছে; মানটি দেখানো হচ্ছে না।",
    en: "Secret-shaped information was found in the manifest; the value is not shown.",
    fixBn: "ম্যানিফেস্ট থেকে গোপন মান সরান ও চাবিটি বদলে নিন।",
    fixEn: "Remove the secret from the manifest and rotate the credential." },
  secret_file: {
    bn: "গোপন তথ্য রাখার ফাইল (.env/চাবি-ফাইল জাতীয়) প্যাকেজে আছে।",
    en: "A secret-bearing file (.env/key-file style) is inside the package.",
    fixBn: "ফাইলটি প্যাকেজ থেকে বাদ দিন এবং ভেতরের চাবিগুলো বদলে নিন।",
    fixEn: "Remove the file from the package and rotate any keys inside it." },
  dangerous_manifest_field: {
    bn: "ম্যানিফেস্টে বিপজ্জনক ক্ষেত্র আছে যা সুরক্ষা বাইপাস বা অনিয়ন্ত্রিত ক্ষমতা চায়।",
    en: "The manifest contains a dangerous field asking to bypass protection or for unrestricted power.",
    fixBn: "ক্ষেত্রটি সরিয়ে ফেলুন; সুরক্ষা বন্ধ করার কোনো পথ নেই।",
    fixEn: "Remove the field; there is no way to switch protection off." },
  install_script: {
    bn: "বসানোর সময় চলা স্ক্রিপ্ট (install/postinstall জাতীয়) ঘোষণা করা হয়েছে।",
    en: "An install-time script (install/postinstall style) is declared.",
    fixBn: "স্ক্রিপ্টটি সরান; বসানোর সময় কোড চলবে না।",
    fixEn: "Remove the script; code does not run at install time." },
  unknown_manifest_field: {
    bn: "ম্যানিফেস্টে অচেনা ক্ষেত্র আছে; তা উপেক্ষা করা হবে।",
    en: "The manifest contains an unrecognised field; it will be ignored.",
    fixBn: "ক্ষেত্রটি সরান অথবা সঠিক নাম ব্যবহার করুন।",
    fixEn: "Remove the field or use the correct name." },
  never_permission: {
    bn: "কখনো দেওয়া হয় না এমন অনুমতি চাওয়া হয়েছে।",
    en: "A never-granted permission was requested.",
    fixBn: "অনুমতিটি বাদ দিন; এই ক্ষমতা কোনো জমাকেই দেওয়া হয় না।",
    fixEn: "Drop the permission; this capability is never granted to any submission." },
  unknown_permission: {
    bn: "অচেনা অনুমতি চাওয়া হয়েছে; তালিকার বাইরের অনুমতি দেওয়া যায় না।",
    en: "An unknown permission was requested; permissions outside the catalogue cannot be granted.",
    fixBn: "তালিকার অনুমতি ব্যবহার করুন অথবা অনুমতিটি বাদ দিন।",
    fixEn: "Use a catalogue permission or drop the request." },
  high_risk_permission: {
    bn: "উচ্চ-ঝুঁকির অনুমতি চাওয়া হয়েছে; পর্যালোচনায় এটি আলাদা করে দেখা হবে।",
    en: "A high-risk permission was requested; review will look at it separately.",
    fixBn: "প্রয়োজন না হলে অনুমতিটি বাদ দিন; লাগলে উদ্দেশ্য স্পষ্ট লিখুন।",
    fixEn: "Drop it if not needed; if needed, state the purpose clearly." },
  permission_purpose_missing: {
    bn: "অনুমতির উদ্দেশ্য লেখা হয়নি; ব্যবহারকারীকে উদ্দেশ্য দেখাতে হয়।",
    en: "A permission has no stated purpose; the purpose is shown to users.",
    fixBn: "প্রতিটি অনুমতির উদ্দেশ্য বাংলা বা ইংরেজিতে লিখুন।",
    fixEn: "State a purpose in Bangla or English for every permission." },
  too_many_permissions: {
    bn: "অনেক বেশি অনুমতি চাওয়া হয়েছে।",
    en: "An unusually large number of permissions was requested.",
    fixBn: "শুধু সত্যিই দরকারি অনুমতিগুলো রাখুন।",
    fixEn: "Keep only the permissions that are truly needed." },
  undeclared_dependency: {
    bn: "কোডে এমন প্যাকেজ ব্যবহার হয়েছে যা নির্ভরতা হিসেবে ঘোষণা করা হয়নি।",
    en: "Code uses a package that is not declared as a dependency.",
    fixBn: "নির্ভরতাটি ঘোষণা করুন অথবা ব্যবহারটি সরান।",
    fixEn: "Declare the dependency or remove the use." },
  unpinned_dependency: {
    bn: "নির্ভরতার সংস্করণ বাঁধা নয় (latest/* জাতীয়); যা আসবে তা আগে থেকে জানা যায় না।",
    en: "A dependency version is unpinned (latest/* style); what arrives cannot be known in advance.",
    fixBn: "নির্দিষ্ট সংস্করণ বেঁধে দিন।",
    fixEn: "Pin an exact version." },
  untrusted_dependency_source: {
    bn: "নির্ভরতা বাইরের ঠিকানা/গিট/স্থানীয় পথ থেকে আসছে; উৎস যাচাই করা যায় না।",
    en: "A dependency comes from an external URL/git/local path; its source cannot be verified.",
    fixBn: "নিবন্ধিত প্যাকেজ ও বাঁধা সংস্করণ ব্যবহার করুন।",
    fixEn: "Use a registered package with a pinned version." },
  duplicate_dependency: {
    bn: "একই নির্ভরতা একাধিকবার বা ভিন্ন সংস্করণে ঘোষণা করা হয়েছে।",
    en: "The same dependency is declared more than once or at conflicting versions.",
    fixBn: "একটিমাত্র ঘোষণা ও একটি সংস্করণ রাখুন।",
    fixEn: "Keep a single declaration at one version." },
  unused_dependency: {
    bn: "ঘোষিত নির্ভরতা কোডে ব্যবহারের চিহ্ন পাওয়া যায়নি।",
    en: "A declared dependency shows no sign of use in the code.",
    fixBn: "দরকার না হলে ঘোষণাটি সরান।",
    fixEn: "Remove the declaration if it is not needed." },
  dangerous_code_pattern: {
    bn: "কোডে বিপজ্জনক আকার পাওয়া গেছে (গতিশীল কোড চালানো/সিস্টেম ডাক জাতীয়)।",
    en: "A dangerous code pattern was found (dynamic code execution / system-call style).",
    fixBn: "আকারটি সরিয়ে নিরাপদ পথ ব্যবহার করুন, অথবা ভুল-ধরা হলে আপিল করুন।",
    fixEn: "Remove the pattern and use a safe path, or appeal if it is a false positive." },
  unsafe_html_pattern: {
    bn: "কোডে অনিরাপদ HTML বসানোর আকার আছে; ব্যবহারকারীর লেখা সরাসরি পর্দায় যেতে পারে।",
    en: "An unsafe HTML-insertion pattern is present; user text could reach the page directly.",
    fixBn: "লেখা escape করে বা নিরাপদ উপাদান দিয়ে বসান।",
    fixEn: "Escape text or insert it through safe components." },
  obfuscated_content: {
    bn: "লুকানো/কোড-করা বড় অংশ পাওয়া গেছে যা পড়ে যাচাই করা যায় না।",
    en: "A large encoded/obfuscated block was found that cannot be read and verified.",
    fixBn: "আসল উৎস কোড জমা দিন; লুকানো অংশ রাখা যাবে না।",
    fixEn: "Submit readable source; hidden blocks are not accepted." },
  executable_file: {
    bn: "চালানো-যায় এমন বাইনারি/স্ক্রিপ্ট ফাইল প্যাকেজে আছে।",
    en: "An executable binary/script file is inside the package.",
    fixBn: "ফাইলটি বাদ দিন; শুধু যাচাইযোগ্য উৎস ও সম্পদ চলবে।",
    fixEn: "Remove the file; only verifiable source and assets are accepted." },
  nested_archive: {
    bn: "প্যাকেজের ভেতরে সংকুচিত ফাইল আছে; ভেতরের কোড এই স্ক্যানে দেখা যায় না।",
    en: "A compressed archive is inside the package; its contents cannot be seen by this scan.",
    fixBn: "সংকুচিত ফাইল খুলে আসল ফাইলগুলো জমা দিন।",
    fixEn: "Unpack the archive and submit the actual files." },
  dangerous_path: {
    bn: "ফাইলের পথ বিপজ্জনক (উপরে ওঠা/পরম পথ জাতীয়)।",
    en: "A file path is dangerous (traversal/absolute-path style).",
    fixBn: "প্যাকেজের ভেতরের সাধারণ আপেক্ষিক পথ ব্যবহার করুন।",
    fixEn: "Use plain relative paths inside the package." },
  duplicate_path: {
    bn: "একই পথে একাধিক ফাইল আছে; কোনটি চলবে তা অনিশ্চিত।",
    en: "Multiple files share one path; which one runs is ambiguous.",
    fixBn: "প্রতিটি পথে একটি করে ফাইল রাখুন।",
    fixEn: "Keep one file per path." },
  symlink_file: {
    bn: "লিংক-ফাইল (symlink) প্যাকেজে আছে; তা প্যাকেজের বাইরে নির্দেশ করতে পারে।",
    en: "A symlink is inside the package; it can point outside the package.",
    fixBn: "আসল ফাইলটি জমা দিন, লিংক নয়।",
    fixEn: "Submit the real file, not a link." },
  unscannable_file: {
    bn: "কোড ফাইলের বিষয়বস্তু দেওয়া হয়নি বা পড়া যায় না; যাচাই ছাড়া পাস নয়।",
    en: "A code file's content was not provided or cannot be read; no pass without inspection.",
    fixBn: "ফাইলের বিষয়বস্তুসহ আবার জমা দিন।",
    fixEn: "Resubmit including the file content." },
  vcs_directory: {
    bn: "সংস্করণ-নিয়ন্ত্রণের ফোল্ডার (.git জাতীয়) প্যাকেজে আছে।",
    en: "A version-control directory (.git style) is inside the package.",
    fixBn: "ফোল্ডারটি বাদ দিয়ে জমা দিন।",
    fixEn: "Remove the directory and resubmit." },
  vendored_code: {
    bn: "বাইরের কোডের ফোল্ডার (node_modules জাতীয়) প্যাকেজে আছে; তা আলাদা করে যাচাই হয়নি।",
    en: "A vendored-code directory (node_modules style) is inside the package; it was not separately verified.",
    fixBn: "ফোল্ডারটি বাদ দিন; নির্ভরতা ঘোষণা করলেই চলবে।",
    fixEn: "Remove the directory; declaring dependencies is enough." },
  empty_package: {
    bn: "প্যাকেজে কোনো ফাইল নেই।",
    en: "The package contains no files.",
    fixBn: "আসল ফাইলসহ জমা দিন।",
    fixEn: "Submit with the actual files." },
  scanner_unavailable: {
    bn: "যুক্ত স্ক্যানার উত্তর দেয়নি বা বিকৃত উত্তর দিয়েছে; মানুষের পর্যালোচনা ছাড়া পাস নয়।",
    en: "The connected scanner did not answer or answered malformed; no pass without human review.",
    fixBn: "কিছুক্ষণ পরে পুনঃস্ক্যান করুন অথবা আপিল করুন।",
    fixEn: "Rescan later or appeal." },
  external_scanner_finding: {
    bn: "যুক্ত স্ক্যানার একটি সমস্যা জানিয়েছে।",
    en: "The connected scanner reported a problem.",
    fixBn: "বিস্তারিত জানতে পর্যালোচকের সিদ্ধান্ত দেখুন অথবা আপিল করুন।",
    fixEn: "See the reviewer decision for detail, or appeal." },
});
export const findingMessages = (ruleId) => {
  const t = FINDING_TEXT[ruleId] ?? FINDING_TEXT.external_scanner_finding;
  return { bn: t.bn, en: t.en };
};
export const findingFixMessages = (ruleId) => {
  const t = FINDING_TEXT[ruleId] ?? FINDING_TEXT.external_scanner_finding;
  return { bn: t.fixBn, en: t.fixEn };
};

// প্রকাশ-দরজার কারণ, দুই ভাষায়।
export const GATE_TEXT = Object.freeze({
  no_scan: { bn: "এই জমার কোনো স্ক্যান নেই; স্ক্যান ছাড়া প্রকাশ নয়।", en: "This submission has no scan; no publish without a scan." },
  critical_findings: { bn: "গুরুতর (critical) ফলাফল আছে; প্রকাশ বন্ধ। ঠিক করে পুনঃস্ক্যান করুন।", en: "Critical findings exist; publish is blocked. Fix them and rescan." },
  review_required: { bn: "উচ্চ (high) ফলাফল আছে; মানুষের পর্যালোচনা বা আপিলের সিদ্ধান্ত ছাড়া প্রকাশ নয়।", en: "High findings exist; no publish without human review or an appeal decision." },
  passed: { bn: "স্ক্যান পাস করেছে; প্রকাশের দরজা খোলা।", en: "The scan passed; the publish gate is open." },
  cleared_by_appeal: { bn: "আপিলে ভুল-ধরা প্রমাণিত হয়েছে; প্রকাশের দরজা খোলা। মূল স্ক্যানের ফল রেকর্ডে অপরিবর্তিত।", en: "The appeal proved a false positive; the publish gate is open. The original scan result stays unchanged in the record." },
});
export const gateMessages = (reason) =>
  GATE_TEXT[reason] ?? GATE_TEXT.no_scan;
