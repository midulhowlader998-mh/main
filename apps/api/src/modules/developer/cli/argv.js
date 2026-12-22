// ধাপ ৫৬৭/৫৬৯ আদেশ-লাইন বিশ্লেষণ। গোপন তথ্য আর্গুমেন্টে কখনো নয়:
// প্রক্রিয়া-তালিকা ও শেল-ইতিহাসে ফাঁস হয়। চাবি শুধু পরিবেশ-চলক থেকে।
import { fail } from "./errors.js";
import { COMMAND_MAP } from "./commands.js";

const SECRET_FLAG = /^--(api[-_]?key|token|secret|password|authorization|key)(=|$)/i;
const parseValue = (v) => {
  if (v === "true") return true;
  if (v === "false") return false;
  if (/^-?\d+$/.test(v) && Number.isSafeInteger(Number(v))) return Number(v);
  if ((v.startsWith("{") && v.endsWith("}")) || (v.startsWith("[") && v.endsWith("]"))) {
    try { return JSON.parse(v); } catch { return v; }
  }
  return v;
};
// argv: ["submission.create", "--set", "packageId=p1", "--dry-run"]
// দুই-শব্দ আকারও চলবে: ["submission", "create", ...]।
export function parseArgv(argv) {
  if (!Array.isArray(argv) || argv.some((t) => typeof t !== "string" || t.includes("\0")))
    fail("VALIDATION");
  for (const t of argv) if (SECRET_FLAG.test(t)) fail("SECRET_IN_ARGV");
  const tokens = [...argv];
  let command = null;
  if (tokens.length && !tokens[0].startsWith("-")) {
    if (COMMAND_MAP.has(tokens[0])) command = tokens.shift();
    else if (tokens.length > 1 && COMMAND_MAP.has(`${tokens[0]}.${tokens[1]}`))
      command = `${tokens.shift()}.${tokens.shift()}`;
    else command = tokens.shift(); // অজানা আদেশ: চালক সৎ ত্রুটি দেবে
  }
  const out = { command, args: {}, locale: "bn", format: "text",
    dryRun: false, confirm: null, profile: null };
  const need = (flag) => {
    const v = tokens.shift();
    if (v === undefined || v.startsWith("--")) fail("VALIDATION");
    return v;
  };
  while (tokens.length) {
    const t = tokens.shift();
    if (t === "--dry-run") out.dryRun = true;
    else if (t === "--json") out.format = "json";
    else if (t === "--locale") { const v = need(t); if (v !== "bn" && v !== "en") fail("VALIDATION"); out.locale = v; }
    else if (t === "--format") { const v = need(t); if (!["text", "json", "table"].includes(v)) fail("VALIDATION"); out.format = v; }
    else if (t === "--confirm") out.confirm = need(t);
    else if (t === "--profile") out.profile = need(t);
    else if (t === "--set") {
      const kv = need(t); const i = kv.indexOf("=");
      if (i < 1) fail("VALIDATION");
      const k = kv.slice(0, i);
      if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(k)) fail("VALIDATION");
      if (/(secret|api[-_]?key|token|password|authorization)/i.test(k)) fail("SECRET_IN_ARGV");
      out.args[k] = parseValue(kv.slice(i + 1));
    } else if (t.startsWith("--set=")) {
      tokens.unshift(t.slice("--set=".length)); tokens.unshift("--set");
    } else fail("VALIDATION");
  }
  return out;
}
// চাবি পরিবেশ-চলক থেকে; মান লগ/আউটপুটে যায় না, শুধু ফেরে।
export function keyFromEnv(env = {}, name = "MAIN_CLI_API_KEY") {
  if (!/^[A-Z][A-Z0-9_]{2,63}$/.test(name ?? "")) fail("VALIDATION");
  const v = env?.[name];
  return typeof v === "string" && v ? v : null;
}
