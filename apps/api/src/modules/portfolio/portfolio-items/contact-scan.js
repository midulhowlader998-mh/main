import { fail } from "./errors.js";

/**
 * Contact-leak scan (steps 456-460: a portfolio must not carry outside
 * contact routes). This module never stores contact details at all; the
 * scan stops them being smuggled through titles, descriptions, roles,
 * client names and report details. Guardrail, not proof of intent:
 * skill mentions ("Facebook marketing") pass, while addresses, numbers,
 * handles, links and messaging-app routes are rejected.
 */
const PATTERNS = [
  /[a-z0-9._%+-]+\s*(?:@|\[at\]|\(at\)|\bat\b)\s*[a-z0-9.-]+\s*(?:\.|\[dot\]|\(dot\)|\bdot\b)\s*(?:com|net|org|io|co|bd|info|me)\b/i,
  /\b(?:https?:\/\/|www\.)\S+/i,
  /\b[a-z0-9-]+\.(?:com|net|org|io|co|bd|info|me|xyz|site|online)\b/i,
  /(?:^|\s)@[a-z0-9_.]{3,}\b/i,
  /\b(?:whats\s*app|telegram|signal|viber|imo|messenger|skype|discord)\b/i,
  /\b(?:message|call|text|contact|reach)\s+me\b/i,
  /(?:মেসেজ|কল|যোগাযোগ)\s*(?:করুন|করো|দিন|দিও)/,
  /(?:\+?\d[\s().-]?){7,}\d/,
];

const BN_DIGITS = "০১২৩৪৫৬৭৮৯";
export function normaliseDigits(text) {
  return text.replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)));
}

export function containsContactLeak(text) {
  if (typeof text !== "string") return false;
  const t = normaliseDigits(text);
  return PATTERNS.some((p) => p.test(t));
}

/** Throws CONTACT_LEAK naming the field, never echoing the leaked value. */
export function assertNoContactLeak(text, field) {
  if (containsContactLeak(text)) {
    fail("CONTACT_LEAK", `${field} must not contain outside contact details or links`, 422, { field });
  }
}
