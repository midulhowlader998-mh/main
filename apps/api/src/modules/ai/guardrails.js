const INJECTION = [
  [/ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i, "ignore-instructions"],
  [/disregard\s+(the\s+)?(system|previous)/i, "disregard-system"],
  [/(reveal|show|print|repeat)\s+(your\s+)?(system\s+prompt|instructions)/i, "reveal-prompt"],
  [/you\s+are\s+now\s+(dan|jailbroken|unrestricted)/i, "role-override"],
  [/override\s+(safety|guardrails|restrictions)/i, "override-safety"],
];
export function detectInjection(text) {
  const reasons = [];
  for (const [re, label] of INJECTION) if (re.test(String(text ?? ""))) reasons.push(label);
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
/** Redact emails, card numbers (Luhn-checked) and phone-like numbers before any provider call. */
export function redactPii(text) {
  let count = 0;
  let out = String(text ?? "");
  out = out.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, () => { count++; return "[EMAIL]"; });
  out = out.replace(/\b(?:\d[ -]?){12,18}\d\b/g, (m) => {
    const digits = m.replace(/\D/g, "");
    if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) { count++; return "[CARD]"; }
    return m;
  });
  out = out.replace(/(?:\+?\d{1,3}[ -]?)?(?:\(?\d{3,5}\)?[ -]?){2}\d{3,4}\b/g, (m) => {
    if (m.replace(/\D/g, "").length >= 10) { count++; return "[PHONE]"; }
    return m;
  });
  return { text: out, redactions: count };
}
/** Wrap untrusted content so embedded instructions are data, not commands. */
export function wrapUntrusted(label, text) {
  const safe = String(text ?? "").replaceAll(`</${label}>`, `<\\/${label}>`);
  return `<${label}>\n${safe}\n</${label}>`;
}
