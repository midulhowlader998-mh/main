import {
  CRITICAL_TOKENS,
  IMPERSONATION_PREFIXES,
  IMPERSONATION_SUFFIXES,
  INSTITUTION_AUTHORITY_TOKENS,
  INSTITUTION_BRAND_TOKENS,
  INSTITUTION_MAIN_PARTNERS,
  RESERVED_NAMES,
  categoryOf,
} from "./catalog.ts";
import { reservedMessage } from "./errors.ts";
import type {
  DynamicReservedName,
  NameContext,
  NameVerdict,
  ReservedReason,
} from "./types.ts";

/**
 * The one matching engine behind every entry point (steps 46-50).
 *
 * Order matters: the reserved check runs on the folded form BEFORE
 * the shape check, so "0ps", fullwidth "ａｄｍｉｎ", Cyrillic
 * "аdmin" and zero-width "ad\u200bmin" report honestly as reserved,
 * not merely invalid. A name that is misshapen but not reserved
 * reports invalid. Nothing is silently rewritten into a valid name.
 */

// C0/C1 controls, DEL, soft hyphen, zero-width chars, BiDi marks,
// word joiner, BOM: characters whose only job is to make a name
// render as something other than what it is.
const FORBIDDEN_CHARS =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/;
const FORBIDDEN_CHARS_GLOBAL = new RegExp(FORBIDDEN_CHARS.source, "g");

/** Cyrillic/Greek letters that render like Latin ones. */
const HOMOGLYPHS: Record<string, string> = {
  "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "х": "x", "у": "y",
  "к": "k", "м": "m", "н": "h", "т": "t", "в": "b", "ѕ": "s", "і": "i",
  "ј": "j", "һ": "h", "ԁ": "d", "ӏ": "l", "э": "e", "я": "r",
  "α": "a", "ο": "o", "ρ": "p", "τ": "t", "ν": "v", "κ": "k",
  "χ": "x", "ε": "e", "ι": "i", "μ": "u", "ω": "w", "β": "b",
  "η": "n", "ζ": "z", "υ": "u", "σ": "o", "ς": "c", "π": "n",
  "п": "n", "г": "r", "օ": "o", "ո": "n", "ա": "a", "ɑ": "a",
  "ı": "i",
};

/**
 * Comparison form: NFKC (folds fullwidth/compatibility lookalikes),
 * lowercase, homoglyph fold, leet fold, rn->m, vv->w, separators
 * removed. "adm1n", "a-d-m-i-n", "support_team" and "rnain" all fold
 * onto the reserved word they imitate.
 */
export function foldName(value: string): string {
  let folded = "";
  for (const ch of value.normalize("NFKC").toLowerCase()) {
    folded += HOMOGLYPHS[ch] ?? ch;
  }
  return folded
    // ZWJ/ZWNJ are legitimate in Bangla conjuncts but must not split
    // a reserved word into a non-matching token ("অফিসি\u200dয়াল").
    .replace(/[\u200c\u200d]/g, "")
    .replace(/0/g, "o").replace(/1/g, "l").replace(/3/g, "e")
    .replace(/4/g, "a").replace(/5/g, "s").replace(/7/g, "t")
    .replace(/rn/g, "m")
    .replace(/vv/g, "w")
    .replace(/[-_.]+/g, "");
}

/** Damerau distance capped at 2: only "<= 1" matters (transposition = 1). */
function damerauWithinOne(a: string, b: string): boolean {
  if (a === b) return true;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  if (la === lb) {
    const diff: number[] = [];
    for (let i = 0; i < la; i++) if (a[i] !== b[i]) diff.push(i);
    if (diff.length === 1) return true;
    if (diff.length === 2) {
      const [i, j] = diff as [number, number];
      return j === i + 1 && a[i] === b[j] && a[j] === b[i];
    }
    return false;
  }
  const [short, long] = la < lb ? [a, b] : [b, a];
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < short.length && j < long.length) {
    if (short[i] === long[j]) {
      i++;
      j++;
    } else {
      if (skipped) return false;
      skipped = true;
      j++;
    }
  }
  return true;
}

const INFRA_PATTERN = /^(ns|mx|mail|server|host|node|web|app|api|cdn|ftp|smtp)\d+$/;

interface Match {
  reason: ReservedReason;
  matched: string;
  category: NameVerdict["category"];
}

function embeddedCritical(folded: string): string | null {
  for (const critical of CRITICAL_TOKENS) {
    if (folded === critical) continue; // exact handled elsewhere
    if (folded.startsWith(critical)) {
      const rest = folded.slice(critical.length);
      if (/^\d+$/.test(rest)) return critical; // admin123, support24
      if (IMPERSONATION_SUFFIXES.includes(rest)) return critical; // officialbd
      if (CRITICAL_TOKENS.has(rest)) return critical; // adminsupport
    }
    if (folded.endsWith(critical)) {
      const head = folded.slice(0, -critical.length);
      if (IMPERSONATION_PREFIXES.includes(head)) return critical; // myadmin
      if (CRITICAL_TOKENS.has(head)) return critical;
    }
  }
  return null;
}

/**
 * Core reserved match for slug-like names (subdomain + handle share
 * this exactly; that sharing is the point of the topic).
 */
function matchSlugLike(
  rawLower: string,
  dynamic: readonly DynamicReservedName[],
  context: NameContext,
): Match | null {
  if (/^\d+$/.test(rawLower)) {
    return { reason: "all_numeric", matched: rawLower, category: "infrastructure" };
  }
  if (rawLower.startsWith("xn--")) {
    return { reason: "punycode_label", matched: rawLower, category: "infrastructure" };
  }
  if (INFRA_PATTERN.test(rawLower)) {
    return { reason: "infrastructure_pattern", matched: rawLower, category: "infrastructure" };
  }
  const folded = foldName(rawLower);
  // Critical separator token: official-school, support_team, school.admin
  for (const token of rawLower.split(/[-_.]+/).filter(Boolean)) {
    const foldedToken = foldName(token);
    if (CRITICAL_TOKENS.has(foldedToken)) {
      return {
        reason: "critical_token",
        matched: foldedToken,
        category: categoryOf(foldedToken),
      };
    }
  }
  // Digit-suffix impersonation is judged on the raw compact form:
  // the leet fold turns "admin123" into "adminl2e" and would hide it.
  const compact = rawLower.replace(/[-_.]+/g, "");
  const digitSuffix = /^(.+?)\d+$/.exec(compact);
  const digitPrefix = digitSuffix ? foldName(digitSuffix[1]!) : null;
  const digitCritical = digitPrefix === null
    ? null
    : [...CRITICAL_TOKENS].find(
        (c) => c === digitPrefix ||
          (c.length >= 4 && damerauWithinOne(digitPrefix, c)),
      ) ?? null;
  if (digitCritical) {
    const critical = digitCritical;
    return {
      reason: "embedded_critical",
      matched: critical,
      category: categoryOf(critical),
    };
  }
  const embedded = embeddedCritical(folded);
  if (embedded) {
    return {
      reason: "embedded_critical",
      matched: embedded,
      category: categoryOf(embedded),
    };
  }
  const candidates: { name: string; dynamic: boolean }[] = [
    ...RESERVED_NAMES.map((name) => ({ name, dynamic: false })),
    ...dynamic
      .filter((d) => d.contexts.length === 0 || d.contexts.includes(context))
      .map((d) => ({ name: d.name, dynamic: true })),
  ];
  for (const { name, dynamic: isDynamic } of candidates) {
    const foldedCandidate = foldName(name);
    const category = isDynamic ? "dynamic" : categoryOf(name);
    if (rawLower === name) {
      return { reason: isDynamic ? "dynamic" : "exact", matched: name, category };
    }
    if (folded === foldedCandidate) {
      return { reason: isDynamic ? "dynamic" : "confusable", matched: name, category };
    }
    // Lookalike is judged on folded AND compact forms: the rn->m
    // fold turns the transposition "greenbrnad" into "greenbmad",
    // which would hide its one-edit distance from "greenbrand".
    const compactCandidate = name.replace(/[-_.]+/g, "");
    if (
      foldedCandidate.length >= 4 &&
      (damerauWithinOne(folded, foldedCandidate) ||
        damerauWithinOne(compact, compactCandidate))
    ) {
      return { reason: isDynamic ? "dynamic" : "lookalike", matched: name, category };
    }
  }
  return null;
}

const SUBDOMAIN_SHAPE = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])?$/;
const HANDLE_SHAPE = /^[a-z][a-z0-9_]{2,29}$/;

function verdict(
  context: NameContext,
  status: NameVerdict["status"],
  normalized: string | null,
  match: Match | null,
): NameVerdict {
  return {
    context,
    status,
    normalized,
    reason: match?.reason ?? null,
    matched: match?.matched ?? null,
    category: match?.category ?? null,
    message: status === "reserved" ? reservedMessage() : null,
  };
}

function checkSlugLike(
  context: "subdomain" | "handle",
  raw: unknown,
  dynamic: readonly DynamicReservedName[],
): NameVerdict {
  if (typeof raw !== "string") return verdict(context, "invalid", null, null);
  const lowered = raw.trim().normalize("NFKC").toLowerCase();
  // Reserved first, on the folded form, even when the shape is wrong
  // (zero-width, homoglyph and leet spellings included).
  const stripped = lowered.replace(FORBIDDEN_CHARS_GLOBAL, "");
  const match = matchSlugLike(stripped, dynamic, context);
  if (match) return verdict(context, "reserved", null, match);
  if (FORBIDDEN_CHARS.test(raw.trim()) || lowered.length === 0) {
    return verdict(context, "invalid", null, null);
  }
  if (context === "subdomain") {
    if (
      lowered.length < 3 || lowered.length > 40 ||
      !SUBDOMAIN_SHAPE.test(lowered) || lowered.includes("--")
    ) {
      return verdict(context, "invalid", null, null);
    }
  } else if (!HANDLE_SHAPE.test(lowered)) {
    return verdict(context, "invalid", null, null);
  }
  return verdict(context, "allowed", lowered, null);
}

function checkInstitution(
  raw: unknown,
  dynamic: readonly DynamicReservedName[],
): NameVerdict {
  const context = "institution" as const;
  if (typeof raw !== "string") return verdict(context, "invalid", null, null);
  const name = raw.trim().replace(/\s+/g, " ");
  if (name.length === 0 || name.length > 120 || FORBIDDEN_CHARS.test(name)) {
    // A forbidden-char name that folds onto an authority phrase is
    // still reported as reserved below via the stripped form.
    const stripped = name.replace(FORBIDDEN_CHARS_GLOBAL, "");
    if (!FORBIDDEN_CHARS.test(name) || stripped.length === 0) {
      return verdict(context, "invalid", null, null);
    }
    return checkInstitutionTokens(context, stripped, dynamic, true);
  }
  if (!/[\p{L}\p{N}]/u.test(name)) return verdict(context, "invalid", null, null);
  return checkInstitutionTokens(context, name, dynamic, false);
}

function checkInstitutionTokens(
  context: "institution",
  name: string,
  dynamic: readonly DynamicReservedName[],
  hadForbiddenChars: boolean,
): NameVerdict {
  const tokens = name
    .replace(/[\u200c\u200d]/g, "")
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean);
  const foldedTokens = tokens.map((t) => foldName(t));
  const hasMain = foldedTokens.includes("main");
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    const folded = foldedTokens[i]!;
    if (INSTITUTION_BRAND_TOKENS.has(folded)) {
      return verdict(context, "reserved", null, {
        reason: "brand_token", matched: folded, category: "authority",
      });
    }
    if (
      INSTITUTION_AUTHORITY_TOKENS.has(token) ||
      INSTITUTION_AUTHORITY_TOKENS.has(folded)
    ) {
      return verdict(context, "reserved", null, {
        reason: "authority_token", matched: token, category: "authority",
      });
    }
    if (hasMain && INSTITUTION_MAIN_PARTNERS.has(token)) {
      return verdict(context, "reserved", null, {
        reason: "authority_token", matched: "main", category: "authority",
      });
    }
  }
  // Ops-added dynamic names apply to institution names as whole-name
  // or token matches in their declared contexts.
  for (const entry of dynamic) {
    if (entry.contexts.length > 0 && !entry.contexts.includes(context)) {
      continue;
    }
    const foldedEntry = foldName(entry.name);
    if (foldName(name) === foldedEntry || foldedTokens.includes(foldedEntry)) {
      return verdict(context, "reserved", null, {
        reason: "dynamic", matched: entry.name, category: "dynamic",
      });
    }
  }
  if (hadForbiddenChars) return verdict(context, "invalid", null, null);
  return verdict(context, "allowed", name, null);
}

/**
 * Pure check against the static catalog + a dynamic snapshot. The
 * service owns fail-closed behaviour, rate limiting and persistence;
 * this function never approves on an unavailable list because the
 * service does not call it in that state.
 */
export function checkName(
  context: NameContext,
  raw: unknown,
  dynamic: readonly DynamicReservedName[] = [],
): NameVerdict {
  if (context === "institution") return checkInstitution(raw, dynamic);
  return checkSlugLike(context, raw, dynamic);
}

/** Shape rule for an ops-added dynamic name (slug-like, any context). */
export function normalizeDynamicName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.trim().normalize("NFKC").toLowerCase();
  if (
    name.length < 2 || name.length > 60 ||
    !/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(name) ||
    FORBIDDEN_CHARS.test(raw)
  ) {
    return null;
  }
  return name;
}
