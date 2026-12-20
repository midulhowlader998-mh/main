/**
 * Reserved subdomain names. A tenant slug can never be, look like, or
 * impersonate a system panel / platform function. Categories are kept so
 * ops can explain *why* a name was refused; the flat set is what checks use.
 *
 * Checks (isReservedSlug): exact match, confusable fold (adm1n, 0fficial,
 * rnain), one-edit neighbours of names >= 4 chars (admln), a reserved word
 * as a hyphen token (official-school, school-admin), and infra patterns
 * (ns1, mx2, mail3, server10, xn--* punycode, all-numeric).
 */
export const RESERVED_CATEGORIES = Object.freeze({
  // Role/system panels: every system's admin lives on its own subdomain.
  systemPanels: [
    "student", "teacher", "parent", "developer", "creator", "books", "ops",
    "theme", "plugin", "mail", "auth", "api", "ebook", "institute",
    "institution", "wallet", "learn", "learning", "course", "courses",
    "shop", "store", "market", "community", "chat", "search", "ai",
    "analytics", "automation", "billing", "miniapps", "notifications",
    "reputation", "sso", "tenant", "tenants", "domains", "domain", "site",
    "sites", "builder", "dashboard", "console", "panel", "portal",
  ],
  // Infrastructure / DNS / mail hostnames.
  infrastructure: [
    "www", "ftp", "sftp", "smtp", "pop", "pop3", "imap", "mx", "ns", "dns",
    "cdn", "static", "assets", "media", "files", "file", "upload", "uploads",
    "download", "downloads", "img", "images", "video", "stream", "ws",
    "socket", "gateway", "proxy", "vpn", "host", "server", "node", "edge",
    "origin", "cache", "backup", "db", "database", "redis", "internal",
    "private", "localhost", "webmail", "autodiscover", "autoconfig",
    "dkim", "spf", "dmarc", "verify", "verification",
  ],
  // Auth / account / security surfaces (phishing bait if tenant-owned).
  authSecurity: [
    "login", "logout", "register", "signup", "signin", "signout", "oauth",
    "account", "accounts", "password", "reset", "recover", "recovery",
    "security", "secure", "session", "token", "otp", "mfa", "passkey",
    "identity", "profile", "settings", "admin", "administrator", "superadmin",
    "root", "system", "staff", "moderator", "mod", "support", "help",
    "helpdesk", "abuse", "report", "trust", "safety", "legal", "privacy",
    "terms", "policy", "compliance",
  ],
  // Money surfaces.
  money: [
    "pay", "payment", "payments", "checkout", "invoice", "invoices",
    "pricing", "plans", "subscription", "subscriptions", "refund", "refunds",
    "payout", "payouts", "bank", "banking", "finance", "money", "cash",
  ],
  // Platform brand / authority impersonation.
  authority: [
    "main", "official", "gov", "government", "police", "court", "ministry",
    "verified", "verification-badge", "meta", "google", "facebook",
    "microsoft", "apple", "amazon", "ukeea", "learnova", "polyglotos",
    "platform", "hq", "headquarters", "news", "press", "blog", "status",
    "health", "ping", "test", "testing", "demo", "example", "sample",
    "staging", "dev", "prod", "production", "beta", "alpha", "preview",
    "sandbox", "null", "undefined", "none", "default", "anonymous", "guest",
    "everyone", "all", "public", "free", "premium", "pro", "enterprise",
    "business", "official-site",
  ],
});

export const RESERVED_SLUGS = Object.freeze(
  [...new Set(Object.values(RESERVED_CATEGORIES).flat())].sort(),
);
const RESERVED_SET = new Set(RESERVED_SLUGS);

/** Words that may not appear as a hyphen token anywhere in a slug. */
export const RESERVED_TOKENS = Object.freeze(new Set([
  "admin", "official", "support", "security", "login", "verified", "gov",
  "government", "bank", "payment", "billing", "staff", "moderator", "root",
  "system", "main", "auth", "account", "password", "helpdesk", "abuse",
]));

const INFRA_PATTERN = /^(ns|mx|mail|server|host|node|web|app|api|cdn|ftp|smtp)\d+$/;

export function foldConfusables(value) {
  return String(value)
    .toLowerCase()
    .replace(/0/g, "o").replace(/1/g, "l").replace(/3/g, "e")
    .replace(/4/g, "a").replace(/5/g, "s").replace(/7/g, "t")
    .replace(/rn/g, "m")
    .replace(/[-_]+/g, "");
}

function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 1) return 2; // only <=1 matters
  const rows = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost);
    }
  }
  return rows[a.length][b.length];
}

/**
 * @param {string} slug already shape-validated, lowercase
 * @param {Iterable<string>} [extraReserved] ops-added names (dynamic list)
 * @returns {{reserved:boolean, reason:string|null, matched:string|null}}
 */
export function checkReserved(slug, extraReserved = []) {
  if (/^\d+$/.test(slug)) return { reserved: true, reason: "all_numeric", matched: slug };
  if (slug.startsWith("xn--")) return { reserved: true, reason: "punycode_label", matched: slug };
  if (INFRA_PATTERN.test(slug)) return { reserved: true, reason: "infrastructure_pattern", matched: slug };
  const extra = new Set([...extraReserved].map((s) => String(s).toLowerCase()));
  const folded = foldConfusables(slug);
  const tokens = slug.split("-");
  for (const token of tokens) {
    if (RESERVED_TOKENS.has(token) || RESERVED_TOKENS.has(foldConfusables(token))) {
      return { reserved: true, reason: "reserved_token", matched: token };
    }
  }
  for (const candidate of [...RESERVED_SET, ...extra]) {
    const foldedCandidate = foldConfusables(candidate);
    if (slug === candidate) return { reserved: true, reason: "exact", matched: candidate };
    if (folded === foldedCandidate) return { reserved: true, reason: "confusable", matched: candidate };
    if (foldedCandidate.length >= 4 && editDistance(folded, foldedCandidate) <= 1) {
      return { reserved: true, reason: "lookalike", matched: candidate };
    }
  }
  return { reserved: false, reason: null, matched: null };
}

export const isReservedSlug = (slug, extraReserved) => checkReserved(slug, extraReserved).reserved;
