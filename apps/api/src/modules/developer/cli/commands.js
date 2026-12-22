// ধাপ ৫৬৬ আদেশ-রেজিস্ট্রি: নির্দিষ্ট তালিকা, প্রতিটির স্কোপ ও
// ধ্বংসাত্মক কিনা ঘোষিত। তালিকার বাইরের আদেশ বা স্কোপ চলবে না।
export const CLI_VERSION = "1.0.0";
export const CLI_SCOPES = Object.freeze([
  "identity.read", "project.read", "project.write",
  "submission.create", "submission.read", "submission.withdraw",
  "session.read", "session.revoke", "config.read", "config.write",
]);
export const CLI_ROLES = Object.freeze(["developer", "reviewer", "super_admin"]);
const cmd = (name, scope, destructive, bn, en, usage) =>
  Object.freeze({ name, scope, destructive, summary: Object.freeze({ bn, en }), usage });
export const COMMANDS = Object.freeze([
  cmd("help", null, false, "আদেশের তালিকা ও সাহায্য দেখুন", "Show the command list and help", "help [command]"),
  cmd("version", null, false, "CLI সংস্করণ দেখুন", "Show the CLI version", "version"),
  cmd("whoami", "identity.read", false, "চাবির পরিচয় দেখুন", "Show the key identity", "whoami"),
  cmd("project.init", "project.write", false, "নতুন থিম/প্লাগইন প্রকল্প তৈরি করুন", "Create a new theme/plugin project", "project.init --set name=<slug> --set type=theme|plugin"),
  cmd("project.list", "project.read", false, "নিজের প্রকল্পের তালিকা", "List your projects", "project.list"),
  cmd("project.validate", "project.read", false, "ঘোষণাপত্র যাচাই করুন", "Validate a manifest", "project.validate --set manifest=<json>"),
  cmd("project.preview", "project.read", false, "প্রকল্পের পূর্বরূপ চান", "Request a project preview", "project.preview --set projectId=<id>"),
  cmd("package.build", "project.write", false, "ফাইল-তালিকা থেকে প্যাকেজ বাঁধুন", "Build a package from a file list", "package.build --set projectId=<id> --set files=<json>"),
  cmd("package.list", "project.read", false, "বাঁধা প্যাকেজের তালিকা", "List built packages", "package.list"),
  cmd("submission.create", "submission.create", false, "প্যাকেজ পর্যালোচনার জন্য জমা দিন", "Submit a package for review", "submission.create --set packageId=<id>"),
  cmd("submission.status", "submission.read", false, "জমার অবস্থা দেখুন", "Show a submission status", "submission.status --set submissionId=<id>"),
  cmd("submission.withdraw", "submission.withdraw", true, "জমা প্রত্যাহার করুন", "Withdraw a submission", "submission.withdraw --set submissionId=<id> --confirm <id>"),
  cmd("session.list", "session.read", false, "CLI চাবি/অধিবেশনের তালিকা", "List CLI keys/sessions", "session.list"),
  cmd("session.revoke", "session.revoke", true, "CLI চাবি বাতিল করুন", "Revoke a CLI key", "session.revoke --set keyId=<id> --confirm <id>"),
  cmd("profile.list", "config.read", false, "কনফিগ প্রোফাইলের তালিকা", "List config profiles", "profile.list"),
  cmd("profile.show", "config.read", false, "একটি প্রোফাইল দেখুন", "Show one profile", "profile.show --set name=<name>"),
  cmd("profile.set", "config.write", false, "প্রোফাইল তৈরি বা হালনাগাদ করুন (গোপন তথ্য নয়)", "Create or update a profile (no secrets)", "profile.set --set name=<name> --set baseUrl=<https-url>"),
  cmd("profile.delete", "config.write", true, "প্রোফাইল মুছুন", "Delete a profile", "profile.delete --set name=<name> --confirm <name>"),
]);
export const COMMAND_MAP = new Map(COMMANDS.map((c) => [c.name, c]));
export function commandHelp(name = null, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const rows = (name ? COMMANDS.filter((c) => c.name === name) : COMMANDS)
    .map((c) => ({ name: c.name, scope: c.scope, destructive: c.destructive,
      summary: c.summary[loc], summaryBn: c.summary.bn, summaryEn: c.summary.en,
      usage: c.usage }));
  return { locale: loc, version: CLI_VERSION, commands: rows, total: rows.length };
}
