/**
 * Canonical reserved-names catalog (steps 46-50).
 *
 * One list for every entry point. Before this layer there were three
 * divergent lists (domains 212 names, tenant slug 36, identity handle
 * 36) plus smaller private sets in learning/developer/miniapps/
 * site-builder/portfolio/creator, so a name refused at one gate
 * (wallet, smtp, ns1) was accepted at another. This catalog is the
 * full union of the domains list plus: "app" (tenant/identity had
 * it, domains did not), module panels domains missed, generic
 * institution words, role words, and system paths.
 *
 * The static list lives in code, versioned; the database stores only
 * ops-added dynamic names (no seeded copy to drift). Coordinators
 * wiring the other entry points must delete their private lists and
 * call ReservedNamesService instead -- see the design doc.
 */

export const CATALOG_VERSION = 1;

export type ReservedCategory =
  | "systemPanels"
  | "infrastructure"
  | "authSecurity"
  | "money"
  | "authority"
  | "roles"
  | "systemPaths";

export const RESERVED_CATEGORIES: Readonly<
  Record<ReservedCategory, readonly string[]>
> = Object.freeze({
  // Role/system panels: every system's admin lives on its own subdomain.
  systemPanels: Object.freeze([
    "student", "teacher", "parent", "developer", "creator", "books", "ops",
    "theme", "plugin", "mail", "auth", "api", "ebook", "institute",
    "institution", "wallet", "learn", "learning", "course", "courses",
    "shop", "store", "market", "community", "chat", "search", "ai",
    "analytics", "automation", "billing", "miniapps", "notifications",
    "reputation", "sso", "tenant", "tenants", "domains", "domain", "site",
    "sites", "builder", "dashboard", "console", "panel", "portal",
    // Module panels the domains list missed.
    "admission", "attendance", "audit", "earning", "exam", "fees",
    "freelance", "jobs", "language", "portfolio",
    // Generic institution words: "school.<root>" impersonates every school.
    "school", "college", "university", "madrasa", "coaching", "academy",
  ]),
  // Infrastructure / DNS / mail hostnames.
  infrastructure: Object.freeze([
    "www", "ftp", "sftp", "smtp", "pop", "pop3", "imap", "mx", "ns", "dns",
    "cdn", "static", "assets", "media", "files", "file", "upload", "uploads",
    "download", "downloads", "img", "images", "video", "stream", "ws",
    "socket", "gateway", "proxy", "vpn", "host", "server", "node", "edge",
    "origin", "cache", "backup", "db", "database", "redis", "internal",
    "private", "localhost", "webmail", "autodiscover", "autoconfig",
    "dkim", "spf", "dmarc", "verify", "verification",
  ]),
  // Auth / account / security surfaces (phishing bait if tenant-owned).
  authSecurity: Object.freeze([
    "login", "logout", "register", "signup", "signin", "signout", "oauth",
    "account", "accounts", "password", "reset", "recover", "recovery",
    "security", "secure", "session", "token", "otp", "mfa", "passkey",
    "identity", "profile", "settings", "admin", "administrator", "superadmin",
    "root", "system", "staff", "moderator", "mod", "support", "help",
    "helpdesk", "abuse", "report", "trust", "safety", "legal", "privacy",
    "terms", "policy", "compliance",
  ]),
  // Money surfaces.
  money: Object.freeze([
    "pay", "payment", "payments", "checkout", "invoice", "invoices",
    "pricing", "plans", "subscription", "subscriptions", "refund", "refunds",
    "payout", "payouts", "bank", "banking", "finance", "money", "cash",
  ]),
  // Platform brand / authority impersonation.
  authority: Object.freeze([
    "main", "official", "gov", "government", "police", "court", "ministry",
    "verified", "verification-badge", "meta", "google", "facebook",
    "microsoft", "apple", "amazon", "ukeea", "learnova", "polyglotos",
    "platform", "hq", "headquarters", "news", "press", "blog", "status",
    "health", "ping", "test", "testing", "demo", "example", "sample",
    "staging", "dev", "prod", "production", "beta", "alpha", "preview",
    "sandbox", "null", "undefined", "none", "default", "anonymous", "guest",
    "everyone", "all", "public", "free", "premium", "pro", "enterprise",
    "business", "official-site",
  ]),
  // Role words: a handle/slug named "owner" or "auditor" impersonates a role.
  roles: Object.freeze([
    "owner", "member", "viewer", "manager", "auditor", "user", "users",
  ]),
  // System paths that must never collide with a tenant/user name.
  systemPaths: Object.freeze([
    "app", "web", "mobile", "desktop", "graphql", "rest", "rpc",
    "webhook", "webhooks", "callback", "callbacks", "sitemap", "robots",
    "favicon", "manifest", "serviceworker", "openapi", "swagger",
    "healthz", "readyz", "metrics", "cron", "worker", "queue", "well-known",
  ]),
});

export const RESERVED_NAMES: readonly string[] = Object.freeze(
  [...new Set(Object.values(RESERVED_CATEGORIES).flat())].sort(),
);

const CATEGORY_OF = new Map<string, ReservedCategory>();
for (const [category, names] of Object.entries(RESERVED_CATEGORIES) as
  [ReservedCategory, readonly string[]][]) {
  for (const name of names) {
    if (!CATEGORY_OF.has(name)) CATEGORY_OF.set(name, category);
  }
}

export function categoryOf(name: string): ReservedCategory | null {
  return CATEGORY_OF.get(name) ?? null;
}

/**
 * Words that may not appear as a separator token anywhere in a slug or
 * handle ("official-school", "support_team"), nor embedded with an
 * impersonation affix ("admin123", "officialbd"). Deliberately NOT
 * every reserved word: "student-school" is a plausible institution,
 * while "school-admin" impersonates the platform.
 */
export const CRITICAL_TOKENS: ReadonlySet<string> = new Set([
  "admin", "official", "support", "security", "login", "verified", "gov",
  "government", "bank", "payment", "billing", "staff", "moderator", "root",
  "system", "main", "auth", "account", "password", "helpdesk", "abuse",
  "superadmin", "ops",
]);

/** Suffixes that turn a critical word into an impersonation name. */
export const IMPERSONATION_SUFFIXES: readonly string[] = Object.freeze([
  "bd", "team", "desk", "hub", "online", "center", "centre", "zone",
  "care", "help", "official", "verified",
]);

/** Prefixes that turn a critical word into an impersonation name. */
export const IMPERSONATION_PREFIXES: readonly string[] = Object.freeze([
  "my", "the", "get", "go", "real", "true",
]);

/**
 * Institution display-name policy (design doc): only authority
 * impersonation is refused, because display names are descriptive
 * ("Main Street School" and "Supportive Learning Centre" are legit).
 * Tokens are compared after folding, in English and Bangla.
 */
export const INSTITUTION_AUTHORITY_TOKENS: ReadonlySet<string> = new Set([
  "official", "verified", "gov", "government", "ministry", "police",
  "court", "superadmin",
  "অফিসিয়াল", "সরকারি", "মন্ত্রণালয়", "পুলিশ", "আদালত", "প্রশাসক",
  "সহায়তা",
]);

/** Platform brand tokens refused anywhere in an institution name. */
export const INSTITUTION_BRAND_TOKENS: ReadonlySet<string> = new Set([
  "ukeea", "learnova", "polyglotos",
]);

/** "main" in an institution name is refused only with one of these. */
export const INSTITUTION_MAIN_PARTNERS: ReadonlySet<string> = new Set([
  "official", "support", "admin", "verified", "অফিসিয়াল", "সহায়তা",
]);

/**
 * Fail-closed integrity gate: an empty or truncated list must never
 * release every name. The service checks this at construction; if it
 * fails, every verdict is "unavailable", never "allowed".
 */
export const CATALOG_SENTINELS: readonly string[] = Object.freeze([
  "admin", "ops", "support", "www", "api", "official", "login", "main",
]);
export const CATALOG_MINIMUM_SIZE = 200;

export function catalogIntegrityOk(
  names: readonly string[] = RESERVED_NAMES,
): boolean {
  if (names.length < CATALOG_MINIMUM_SIZE) return false;
  const set = new Set(names);
  return CATALOG_SENTINELS.every((name) => set.has(name));
}
