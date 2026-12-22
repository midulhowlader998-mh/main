// ধাপ ৫৬৮ আউটপুট আকার: text/json/table, বাংলা বা ইংরেজি।
// গোপন-নামের ক্ষেত্র ও কাঁচা চাবির আকার ছাঁটা; ব্যতিক্রম শুধু তৈরির
// উত্তরের rawKey, যা ব্যবহারকারীর নিজের পর্দায় একবার দেখানোর জন্যই।
const SECRET_FIELD = /(secret|api[-_]?key|authorization|token|password|keyhash|devicecode|usercode|private)/i;
export function redactForLog(value, knownSecrets = []) {
  const secrets = knownSecrets.filter((s) => typeof s === "string" && s.length >= 8);
  const walk = (v, depth) => {
    if (depth > 6) return "[ছাঁটা]";
    if (typeof v === "string") {
      let out = v;
      for (const s of secrets) out = out.split(s).join("[গোপন]");
      return out.replace(/main_cli_[A-Za-z0-9_-]+/g, "[গোপন]")
        .replace(/main_dev_[A-Za-z0-9_-]+/g, "[গোপন]");
    }
    if (Array.isArray(v)) return v.slice(0, 100).map((x) => walk(x, depth + 1));
    if (v && typeof v === "object") {
      const out = {};
      for (const [k, val] of Object.entries(v))
        out[k] = k !== "apiKeyEnv" && SECRET_FIELD.test(k) ? "[গোপন]" : walk(val, depth + 1);
      return out;
    }
    return v;
  };
  return walk(value, 0);
}
const scalar = (v) => v === null || v === undefined ? "-"
  : Array.isArray(v) ? v.join(", ") : typeof v === "object" ? JSON.stringify(redactForLog(v)) : String(v);
export function renderOutput(result, { locale = "bn", format = "text" } = {}) {
  const loc = locale === "en" ? "en" : "bn";
  if (format === "json") {
    const safe = redactForLog(result);
    // কাঁচা চাবি শুধু তৈরির উত্তরে, একবার, নিজের পর্দায়।
    if (result?.data?.rawKey && result.data.rawShownOnce) safe.data.rawKey = result.data.rawKey;
    return JSON.stringify(safe, null, 2);
  }
  const lines = [];
  const msg = result?.messages?.[loc];
  if (msg) lines.push(msg);
  const data = result?.data ?? {};
  const rows = data.commands ?? data.projects ?? data.packages ?? data.keys
    ?? data.profiles ?? data.checks ?? null;
  if (format === "table" && Array.isArray(rows)) {
    if (!rows.length) lines.push(loc === "en" ? "(empty)" : "(খালি)");
    for (const r of rows)
      lines.push(Object.entries(redactForLog(r)).map(([k, v]) => `${k}=${scalar(v)}`).join(" | "));
    return lines.join("\n");
  }
  for (const [k, v] of Object.entries(data)) {
    if (k === "rawKey") {
      if (v && data.rawShownOnce)
        lines.push(loc === "en"
          ? `rawKey (shown once, store it in an env var): ${v}`
          : `কাঁচা চাবি (একবারই দেখানো হচ্ছে, পরিবেশ-চলকে রাখুন): ${v}`);
      continue;
    }
    if (Array.isArray(v)) {
      if (!v.length) { lines.push(`${k}: ${loc === "en" ? "(empty)" : "(খালি)"}`); continue; }
      for (const item of v)
        lines.push(typeof item === "object" && item !== null
          ? `- ${Object.entries(redactForLog(item)).map(([a, b]) => `${a}=${scalar(b)}`).join(" | ")}`
          : `- ${scalar(item)}`);
    } else if (v && typeof v === "object") {
      lines.push(`${k}: ${scalar(v)}`);
    } else lines.push(`${k}: ${scalar(v)}`);
  }
  if (result && result.ok === false && result.code)
    lines.push(`code: ${result.code} exit: ${result.exitCode}`);
  return lines.join("\n");
}
