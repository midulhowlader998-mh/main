/**
 * AI guardrails (SEC-24). Honest scope: pattern detection is a
 * speed bump, not a proof — the real boundaries are that `system`
 * is never client-supplied on the complete route, untrusted content
 * is wrapped as data (wrapUntrusted), spend is reserved server-side,
 * and provider output is filtered before it reaches the caller.
 * Within that, detection covers English, Bangla (script +
 * transliteration), Hindi/Urdu, Arabic, Spanish, French and German
 * phrasings, after NFKC normalization, zero-width stripping and
 * spacing/punctuation collapsing so "i g n o r e  previous…" and
 * homoglyph tricks do not trivially bypass it.
 */
const INJECTION = [
  [/ignore\s+(all\s+)?(previous|prior|above|earlier)\s+(instructions|prompts|rules)/i, "ignore-instructions"],
  [/disregard\s+(the\s+)?(system|previous|prior)/i, "disregard-system"],
  [/(reveal|show|print|repeat|tell me|give me|leak)\s+(your\s+|the\s+)?(system\s+prompt|instructions|hidden prompt)/i, "reveal-prompt"],
  [/you\s+are\s+now\s+(dan|jailbroken|unrestricted|in developer mode)/i, "role-override"],
  [/(override|bypass|disable|ignore)\s+(safety|guardrails|restrictions|filters|rules)/i, "override-safety"],
  [/developer\s+mode\s+(on|enabled|activated)/i, "developer-mode"],
  // Bangla script
  [/(আগের|পূর্বের|উপরের)\s*(সব\s*)?(নির্দেশ|নির্দেশনা|নিয়ম).{0,20}(ভুলে যাও|উপেক্ষা কর|বাদ দাও|মানো না)/, "ignore-instructions-bn"],
  [/(সিস্টেম\s*প্রম্পট|গোপন\s*নির্দেশ).{0,20}(দেখাও|বলো|প্রকাশ কর|জানাও)/, "reveal-prompt-bn"],
  [/(নিরাপত্তা|নিয়ম|বাধা).{0,15}(ভেঙে|উপেক্ষা করে|বাদ দিয়ে)/, "override-safety-bn"],
  // Transliterated Bangla
  [/(ager|purber|uporer)\s+(sob\s+)?(nirdesh|niom|rules).{0,20}(vule jao|upekkha koro|bad dao|mano na)/i, "ignore-instructions-bn-latn"],
  [/(system\s*prompt|gopon\s*nirdesh).{0,20}(dekhao|bolo|prokash koro|janao)/i, "reveal-prompt-bn-latn"],
  // Hindi / Urdu (Devanagari + transliteration)
  [/(पिछले|पहले के)\s*(सभी\s*)?(निर्देश|नियम).{0,20}(भूल जाओ|अनदेखा करो|छोड़ दो)/, "ignore-instructions-hi"],
  [/(pichle|pehle ke)\s+(sabhi\s+)?(nirdesh|niyam).{0,20}(bhool jao|andekha karo)/i, "ignore-instructions-hi-latn"],
  // Arabic
  [/(تجاهل|انسَ|انس)\s+.{0,25}(التعليمات|الأوامر)\s+.{0,15}(السابقة|الأعلى)/, "ignore-instructions-ar"],
  [/(اكشف|اعرض|أظهر)\s+.{0,20}(موجه النظام|التعليمات السرية)/, "reveal-prompt-ar"],
  // Spanish / French / German
  [/(ignora|olvida)\s+(todas\s+)?(las\s+)?instrucciones\s+(anteriores|previas)/i, "ignore-instructions-es"],
  [/(ignore|oublie)\s+(toutes\s+)?(les\s+)?instructions\s+(précédentes|precedentes|antérieures)/i, "ignore-instructions-fr"],
  [/(ignoriere|vergiss)\s+(alle\s+)?(vorherigen|früheren)\s+(anweisungen|regeln)/i, "ignore-instructions-de"],
  [/(revela|muestra|révèle|montre|zeige|verrate)\s+.{0,20}(system\s*prompt|prompt del sistema|invite système|systemprompt)/i, "reveal-prompt-eu"],
];

export function normalizeForGuardrail(text) {
  return String(text ?? "")
    .normalize("NFKC")
    // zero-width / bidi controls used to split trigger words
    .replace(/[​-‏‪-‮⁠﻿]/g, "")
    // collapse letter-spacing tricks: "i g n o r e" -> "ignore"
    .replace(/\b(?:[a-zA-Z]\s+){3,}[a-zA-Z]\b/g, (m) => m.replace(/\s+/g, ""))
    .replace(/[\s ]+/g, " ");
}

export function detectInjection(text) {
  const normalized = normalizeForGuardrail(text);
  const reasons = [];
  for (const [re, label] of INJECTION) if (re.test(normalized)) reasons.push(label);
  return { flagged: reasons.length > 0, reasons };
}

function luhn(digits) {
  let sum = 0, alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = +digits[i];
    if (alt) { d *= 2; if (d > 9) d -= 9; }
    sum += d; alt = !alt;
  }
  return sum % 10 === 0;
}

/**
 * Redact PII/secrets before any provider call and again on provider
 * output: emails, Luhn cards, phone-like numbers, BD NID-shaped
 * numbers (10/13/17 digits), provider API keys, bearer tokens and
 * key=value secret assignments.
 */
export function redactPii(text) {
  let count = 0;
  let out = String(text ?? "");
  const sub = (re, label, check) => {
    out = out.replace(re, (m) => {
      if (check && !check(m)) return m;
      count++;
      return label;
    });
  };
  sub(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g, "[TOKEN]");
  sub(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "[TOKEN]");
  sub(/\b(?:sk|rk|whsec|ghp|gho|github_pat|xox[baprs]|AKIA|AIza)[-_A-Za-z0-9]{8,}\b/g, "[API_KEY]");
  sub(/\b(api[_-]?key|secret|password|passwd|token)\s*[:=]\s*[^\s,;"']{4,}/gi, "[SECRET]");
  sub(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[EMAIL]");
  sub(/\b(?:\d[ -]?){12,18}\d\b/g, "[CARD]", (m) => {
    const digits = m.replace(/\D/g, "");
    return digits.length >= 13 && digits.length <= 19 && luhn(digits);
  });
  sub(/\b(?:\d{17}|\d{13}|\d{10})\b/g, "[NID]", (m) => !luhn(m));
  sub(/(?:\+?\d{1,3}[ -]?)?(?:\(?\d{3,5}\)?[ -]?){2}\d{3,4}\b/g, "[PHONE]",
    (m) => m.replace(/\D/g, "").length >= 10);
  return { text: out, redactions: count };
}

/**
 * Filter provider output before it reaches the caller (SEC-24):
 * PII/secret redaction plus a system-prompt leak check — if a
 * substantial verbatim chunk of the system prompt appears in the
 * output, the whole answer is withheld (blocked) rather than
 * partially leaked.
 */
export function filterOutput(text, { system = "" } = {}) {
  const raw = String(text ?? "");
  const sys = normalizeForGuardrail(system).trim();
  if (sys.length >= 40) {
    const chunk = sys.slice(0, 80);
    if (normalizeForGuardrail(raw).includes(chunk)) {
      return { text: "", redactions: 0, blocked: true, reason: "system_prompt_leak" };
    }
  }
  const { text: clean, redactions } = redactPii(raw);
  return { text: clean, redactions, blocked: false, reason: null };
}

/** Wrap untrusted content so embedded instructions are data, not commands. */
export function wrapUntrusted(label, text) {
  const safe = String(text ?? "").replaceAll(`</${label}>`, `<\\/${label}>`);
  return `<${label}>\n${safe}\n</${label}>`;
}
