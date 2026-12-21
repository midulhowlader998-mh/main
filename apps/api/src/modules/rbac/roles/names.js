import { fail } from "../errors.js";
import { ROLE_DEFINITIONS } from "../catalog.js";

/**
 * Display-name guard for tenant custom roles (steps 26-30).
 *
 * The code guard already existed (RESERVED_ROLE_CODES in catalog.js +
 * assertCustomRoleCode in validation.js), but the DISPLAY name was
 * unguarded: a custom role could be named "Tenant Owner", a second
 * role in the same tenant could take the identical name, and bidi /
 * zero-width characters were accepted — all proven against the live
 * service before this layer was written. A member list that shows two
 * "Tenant Owner" rows, one of them a weak custom role, is an
 * impersonation surface even when the permission engine is correct.
 */

/** Characters that must never appear in a display name: C0/C1 controls,
 *  DEL, bidi embedding/override/isolate marks, zero-width joiners and
 *  spaces, word joiner, BOM. They only serve to make a name render as
 *  something other than what it is. */
const FORBIDDEN_CHARS =
  /[\p{Default_Ignorable_Code_Point}\u0000-\u001f\u007f-\u009f\u115f\u1160\u17b4\u17b5\u2800\u3164\uffa0\ufff0-\ufffb]/u;

/** Reserved display names, normalized form. System role names in both
 *  languages plus generic authority words. A custom role may neither
 *  equal one nor start with one followed by a separator, so
 *  "Tenant Owner (real)" and "Admin — support" are refused too. */
export const RESERVED_ROLE_NAMES = Object.freeze([
  "tenant owner", "tenant admin", "tenant administrator",
  "tenant manager", "tenant member", "tenant viewer",
  "platform super admin", "platform admin", "platform ops",
  "platform support", "platform auditor",
  "super admin", "superadmin", "system admin", "system administrator",
  "owner", "admin", "administrator", "system", "root", "moderator",
  "manager", "member", "viewer",
  "support", "auditor", "official", "verified",
  "মালিক", "প্রশাসক", "মহাপ্রশাসক", "সুপার অ্যাডমিন", "ব্যবস্থাপক",
  "সদস্য", "দর্শক", "সিস্টেম", "সহায়তা", "নিরীক্ষক", "অফিসিয়াল",
]);

/**
 * Canonical form for comparison: NFKC (folds full-width and other
 * compatibility lookalikes), whitespace collapsed, case folded.
 * Bengali has no case; toLowerCase leaves it untouched.
 */
/** Cyrillic/Greek letters that render like Latin ones. A name built
 *  from them ("Аdmin" with a Cyrillic А) must compare equal to the
 *  Latin reserved word it imitates. */
const CONFUSABLES = {
  "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "х": "x", "у": "y",
  "к": "k", "м": "m", "н": "h", "т": "t", "в": "b", "ѕ": "s", "і": "i",
  "ј": "j", "һ": "h", "ԁ": "d", "ӏ": "l", "э": "e", "я": "r",
  "α": "a", "ο": "o", "ρ": "p", "τ": "t", "ν": "v", "κ": "k",
  "χ": "x", "ε": "e", "ι": "i", "μ": "u", "ω": "w", "β": "b",
  "η": "n", "ζ": "z", "υ": "u", "σ": "o", "ς": "c", "π": "n",
  "п": "n", "г": "r", "օ": "o", "ո": "n", "ա": "a", "ɑ": "a",
  "ı": "i", "Ꭺ": "a", "Ꮤ": "w",
};

export function normalizeRoleName(name) {
  return String(name).normalize("NFKC").normalize("NFD")
    // Combining marks cannot disguise a word; Bengali marks survive.
    .replace(/(?![\u0980-\u09ff])\p{Mn}/gu, "")
    .replace(/\s+/g, " ").trim().toLowerCase().normalize("NFC")
    .split("").map((ch) => CONFUSABLES[ch] ?? ch).join("")
    .replace(/[013457]/g, (d) =>
      ({ 0: "o", 1: "i", 3: "e", 4: "a", 5: "s", 7: "t" }[d]));
}

/** Authority words that may not appear as a whole word anywhere in a
 *  custom name ("Exam Owner", "Head Admin", "The Owner" impersonate
 *  just as surely as a reserved prefix). Softer words (manager,
 *  support, member…) stay prefix-only so "Exam Manager" is allowed. */
const RESERVED_NAME_TOKENS = Object.freeze([
  "owner", "admin", "administrator", "moderator", "root", "superadmin",
  "official", "verified",
  "মালিক", "প্রশাসক", "মহাপ্রশাসক",
  // Bengali transliterations of the same authority words.
  "অ্যাডমিন", "এডমিন", "ওনার", "মডারেটর", "ম্যানেজার",
]);

/** Singular/base form for token comparison: English plurals and
 *  Bengali plural/possessive suffixes cannot disguise a reserved
 *  word ("Admins", "মালিকগণ", "মালিকের দল"). */
function baseToken(token) {
  let t = token;
  if (/^[a-z]+s$/.test(t)) t = t.slice(0, -1);
  for (const suffix of ["গণ", "দের", "ের"]) {
    if (t.endsWith(suffix) && t.length > suffix.length) {
      t = t.slice(0, -suffix.length);
      break;
    }
  }
  return t;
}

/**
 * Validates a custom role display name. Returns the cleaned name
 * (trimmed, inner whitespace collapsed, original case kept).
 * Length and basic shape stay with assertRoleName in validation.js;
 * this adds the impersonation rules. Throws RbacError.
 */
export function assertCustomRoleName(name) {
  if (typeof name !== "string") {
    fail("CUSTOM_ROLE_INVALID", "custom role name must be a string");
  }
  if (FORBIDDEN_CHARS.test(name)) {
    fail("CUSTOM_ROLE_INVALID",
      "custom role name must not contain control, bidi or zero-width characters");
  }
  // Latin mixed with Cyrillic/Greek is the homoglyph impersonation
  // shape; no legitimate role name needs that mixture. Bengali+Latin
  // stays allowed.
  if (/[A-Za-z]/.test(name) &&
      /[\u0370-\u03ff\u0400-\u04ff\u0530-\u058f\u13a0-\u13ff\u0250-\u02af]/.test(name)) {
    fail("ROLE_NAME_RESERVED",
      "custom role name mixes Latin with Cyrillic/Greek lookalike letters",
      { status: 409 });
  }
  const cleaned = name.normalize("NFKC").replace(/\s+/g, " ").trim();
  if ([...cleaned].length < 2 || [...cleaned].length > 80) {
    fail("CUSTOM_ROLE_INVALID", "custom role name must be 2-80 characters");
  }
  if (!/[\p{L}\p{N}]/u.test(cleaned)) {
    fail("CUSTOM_ROLE_INVALID", "custom role name must contain a letter or digit");
  }
  const normalized = normalizeRoleName(cleaned);
  const tokens = normalized.split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean)
    .map(baseToken);
  for (const token of tokens) {
    if (RESERVED_NAME_TOKENS.includes(token)) {
      fail("ROLE_NAME_RESERVED",
        `custom role name impersonates a reserved role name: ${cleaned}`,
        { status: 409 });
    }
  }
  // Reserved phrases as a token prefix, whatever separator was used
  // ("Support.Team", "Tenant/Manager", "সহায়তা.দল").
  for (const reserved of RESERVED_ROLE_NAMES) {
    const phrase = reserved.split(" ").map(baseToken);
    if (phrase.every((word, i) => tokens[i] === word)) {
      fail("ROLE_NAME_RESERVED",
        `custom role name impersonates a reserved role name: ${cleaned}`,
        { status: 409 });
    }
  }
  // Compound/spaced-out forms ("TenantOwner", "A d m i n",
  // "OwnerTeam") still contain the authority word once separators go.
  const compact = tokens.join("");
  for (const word of ["owner", "admin", "administrator", "moderator",
    "superadmin", "মালিক", "প্রশাসক", "অ্যাডমিন", "ওনার"]) {
    if (compact.includes(word)) {
      fail("ROLE_NAME_RESERVED",
        `custom role name impersonates a reserved role name: ${cleaned}`,
        { status: 409 });
    }
  }
  // System role codes typed as a name ("tenant_owner") are the same
  // impersonation with underscores; normalize separators and re-check.
  const spaced = normalized.replace(/[_-]+/g, " ");
  for (const role of ROLE_DEFINITIONS) {
    if (spaced === role.code.replace(/_/g, " ")) {
      fail("ROLE_NAME_RESERVED",
        `custom role name impersonates a system role: ${cleaned}`,
        { status: 409 });
    }
  }
  return cleaned;
}

/**
 * Refuses a name already used by another custom role in the same
 * tenant (normalized comparison). `existing` is the tenant's custom
 * role list; `exceptCode` is the role being renamed.
 */
export function assertRoleNameAvailable(name, existing, exceptCode = null) {
  const normalized = normalizeRoleName(name);
  const clash = existing.find((r) =>
    r.code !== exceptCode && normalizeRoleName(r.name) === normalized);
  if (clash) {
    fail("ROLE_NAME_EXISTS",
      `another custom role in this tenant already uses this name: ${clash.code}`,
      { status: 409, details: { existingCode: clash.code } });
  }
}
