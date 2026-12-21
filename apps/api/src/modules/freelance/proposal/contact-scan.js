import { fail } from "./errors.js";

/**
 * Pre-hire contact-leak scan (schedule steps 436-440: no outside contact in
 * a proposal). This module never stores contact details at all; the scan
 * stops them being smuggled through cover letters, milestone text,
 * discussion messages and counter-offers. It is a guardrail, not proof of
 * intent: borderline skill mentions ("Facebook marketing") pass, while
 * addresses, numbers, handles, links and messaging-app routes are rejected.
 */
const PATTERNS = [
  // email, incl. simple obfuscation: name [at] gmail dot com
  /[a-z0-9._%+-]+\s*(?:@|\[at\]|\(at\)|\bat\b)\s*[a-z0-9.-]+\s*(?:\.|\[dot\]|\(dot\)|\bdot\b)\s*(?:com|net|org|io|co|bd|info|me)\b/i,
  // urls and bare domains
  /\b(?:https?:\/\/|www\.)\S+/i,
  /\b[a-z0-9-]+\.(?:com|net|org|io|co|bd|info|me|xyz|site|online)\b/i,
  // social / messaging handles
  /(?:^|\s)@[a-z0-9_.]{3,}\b/i,
  // messaging apps named as a contact route (rarely a legitimate skill word)
  /\b(?:whats\s*app|telegram|signal|viber|imo|messenger|skype|discord)\b/i,
  // "message/call/contact me" style diversion, bn + en
  /\b(?:message|call|text|contact|reach)\s+me\b/i,
  /(?:মেসেজ|কল|যোগাযোগ)\s*(?:করুন|করো|দিন|দিও)/,
  // phone-like digit runs: +880..., 01..., or 7+ digits with separators.
  // Bangla digits are normalised before this check.
  /(?:\+?\d[\s().-]?){7,}\d/,
];

const BN_DIGITS = "০১২৩৪৫৬৭৮৯";
export function normaliseDigits(text) {
  return text.replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)));
}

/** Returns true when the text carries an outside-contact route. */
export function containsContactLeak(text) {
  if (typeof text !== "string") return false;
  const t = normaliseDigits(text);
  return PATTERNS.some((p) => p.test(t));
}

/** Throws CONTACT_LEAK naming the field, never echoing the leaked value. */
export function assertNoContactLeak(text, field) {
  if (containsContactLeak(text)) {
    fail("CONTACT_LEAK", `${field} must not contain outside contact details or links before hiring`, 422, { field });
  }
}
