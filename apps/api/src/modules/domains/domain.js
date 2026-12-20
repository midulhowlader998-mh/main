import { fail } from "./errors.js";

/**
 * Custom-domain name rules. A custom domain is a registrable hostname the
 * tenant controls (school.edu.bd, shop.example.com, learn.school.edu.bd).
 * Rejected, never rewritten: schemes/ports/paths/userinfo, wildcards, IPs,
 * localhost and special-use TLDs, underscores, empty/overlong labels,
 * numeric TLDs, and the platform root domain itself or anything under it
 * (those are platform subdomains, claimed through the slug flow instead).
 * Unicode names must arrive already punycoded (xn--…); we do not guess an
 * IDNA encoding for the tenant.
 */
const LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const SPECIAL_TLDS = new Set([
  "local", "localhost", "internal", "intranet", "home", "corp", "lan",
  "test", "example", "invalid", "onion", "alt",
]);

export function domainShapeError(raw, { rootDomain = null } = {}) {
  if (typeof raw !== "string") return "domain must be a string";
  let domain = raw.trim().toLowerCase();
  if (domain.endsWith(".")) domain = domain.slice(0, -1);
  if (!domain) return "domain is required";
  if (/[\s/:@?#[\]\\_*]/.test(domain)) {
    return "domain must be a bare hostname (no scheme, port, path, wildcard or underscore)";
  }
  if (domain.length > 253) return "domain must be at most 253 characters";
  if (/[^\x00-\x7F]/.test(domain)) return "domain must be punycoded (xn--…) if it contains non-ASCII characters";
  const labels = domain.split(".");
  if (labels.length < 2) return "domain must contain at least two labels (e.g. example.com)";
  for (const label of labels) {
    if (!label || label.length > 63 || !LABEL_PATTERN.test(label)) {
      return `invalid domain label: "${label}"`;
    }
    if (label.includes("--") && !label.startsWith("xn--")) {
      return `invalid domain label: "${label}"`;
    }
  }
  const tld = labels[labels.length - 1];
  if (!/^[a-z]{2,}$/.test(tld) && !tld.startsWith("xn--")) {
    return "domain must end in a valid top-level domain";
  }
  if (SPECIAL_TLDS.has(tld)) return `".${tld}" is a special-use domain and cannot be verified`;
  if (labels.every((l) => /^\d+$/.test(l))) return "an IP address cannot be a custom domain";
  if (domain === "localhost" || domain.endsWith(".localhost")) {
    return "localhost cannot be a custom domain";
  }
  if (rootDomain) {
    const root = String(rootDomain).trim().toLowerCase().replace(/\.$/, "");
    if (root && (domain === root || domain.endsWith(`.${root}`))) {
      return "platform subdomains are claimed as slugs, not custom domains";
    }
  }
  return null;
}

export function normalizeDomain(raw, opts = {}) {
  const err = domainShapeError(raw, opts);
  if (err) fail("VALIDATION_ERROR", err, { field: "domain" });
  let domain = raw.trim().toLowerCase();
  if (domain.endsWith(".")) domain = domain.slice(0, -1);
  return domain;
}

/** TXT record the tenant must publish to prove control of the domain. */
export const verificationRecordName = (domain) => `_main-verify.${domain}`;
export const verificationRecordValue = (token) => `main-verify=${token}`;
