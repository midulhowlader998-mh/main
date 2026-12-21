import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Wave-14 RLS coverage gate (SEC-13). Static parse of every module
 * migration in version order -- this does NOT prove a real PostgreSQL
 * accepts the SQL or that policies behave (no server in this workspace;
 * docs/db/migration-apply-proof-plan.md is that proof). It proves the
 * classification cannot silently regress: every table in a tenant module
 * is ENABLE+FORCE row-level security, except the named user-scoped
 * exemptions, and every table carrying a tenant column has a policy.
 * A new tenant table without RLS fails here until it is classified.
 */

const modulesDir = join(dirname(fileURLToPath(import.meta.url)),
  "..", "..", "..", "apps", "api", "src", "modules");

// Modules whose rows belong to a tenant (directly, through a parent row,
// or as tenant audit). Platform/user-scoped modules (identity, ai,
// community, earning, developer, ads, booking, courses, creator,
// freelance, jobs, portfolio, reputation, shop, site-builder,
// sso) deliberately have no tenant_id in the domain; see their 0001
// headers. Adding a module here is a classification decision.
// payments joined in Wave 16: Wave 14 classified it platform-scoped,
// but SEC-17 (payments 0002) added tenant_id to payments/refunds and
// routes force the session tenant, so 0003_rls_tenant_isolation
// classifies all six payments tables (see that migration header).
const TENANT_MODULES = [
  "admission", "analytics", "attendance", "audit", "automation",
  "billing", "books", "chat", "domains", "exam", "fees", "files",
  "institution", "language", "learning", "miniapps", "notifications",
  "payments", "rbac", "search", "support", "tenant", "wallet",
];

// User-scoped, not tenant tables: no tenant policy by design (future
// app.account_id policy is separate work). Exact set: a new exemption
// must be added here consciously, with its reason in the migration.
const EXEMPT = new Set([
  "books/book_entitlements", "books/book_progress",
  "books/book_bookmarks", "books/book_library_saves",
]);

// ENABLE+FORCE with deliberately NO policy: deny-all for the app role,
// service role (BYPASSRLS) only. Exact set for the same reason.
const DENY_ALL = new Set([
  "admission/admission_kill_switch_history",
  "analytics/analytics_kill_switch_history",
  "attendance/attendance_kill_switch_history",
  "audit/audit_kill_switch_history",
  "billing/billing_webhook_events",
  "exam/exam_kill_switch_history",
  "fees/fees_kill_switch_history",
  "payments/payments_audit_log",
  "payments/payments_kill_switch_history",
  "payments/payments_webhook_events",
  "support/support_kill_switch_history",
  "tenant/tenant_kill_switch_history", // Wave 22
  // Steps 36-40 (tenant 0006): tenant creation is pre-context -- no
  // tenant exists yet, so no app.tenant_id can authorise these
  // account-scoped rows. Service role (BYPASSRLS) only, like the
  // webhook/audit deny-all tables above; a tenant policy on
  // tenant_creation_requests would leak the creator's account_id,
  // fingerprint, slug and failure record (see the tenant-column
  // test), and app-readable attempts would be a rate-limit oracle.
  "tenant/tenant_creation_attempts",
  "tenant/tenant_creation_requests",
]);

const TENANT_COLUMNS = ["tenant_id", "institution_id", "scope_id",
  "author_tenant_id"];

let inventoryCache;
function inventory() {
  inventoryCache ??= loadInventory();
  return inventoryCache;
}
async function loadInventory() {
  const tables = new Map(); // "module/table" -> record
  const rlsMigrations = []; // { module, id, up, down }
  for (const mod of (await readdir(modulesDir)).sort()) {
    let files;
    try { files = (await readdir(join(modulesDir, mod, "migrations"))).sort(); }
    catch { continue; }
    const ups = files.filter((f) => f.endsWith(".sql") && !f.endsWith(".down.sql"));
    for (const file of ups) {
      const raw = await readFile(join(modulesDir, mod, "migrations", file), "utf8");
      const sql = raw.replace(/--.*$/gm, "");
      if (file.includes("_rls_tenant_isolation")) {
        const downFile = file.replace(/\.sql$/, ".down.sql");
        assert.ok(files.includes(downFile), `${mod}/${file} has no down file`);
        rlsMigrations.push({ module: mod, id: file, up: raw,
          down: await readFile(join(modulesDir, mod, "migrations", downFile), "utf8") });
      }
      for (const m of sql.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z_]\w*)\s*\(/gi)) {
        let depth = 0, i = m.index + m[0].length - 1;
        const start = i;
        for (; i < sql.length; i++) {
          if (sql[i] === "(") depth++;
          else if (sql[i] === ")" && --depth === 0) break;
        }
        const body = sql.slice(start + 1, i);
        const cols = [...body.matchAll(/^\s{2}([a-z_][a-z0-9_]*)\s+(?:text|uuid|varchar)/gim)]
          .map((c) => c[1].toLowerCase());
        tables.set(`${mod}/${m[1]}`, { module: mod, table: m[1], cols,
          enable: false, force: false, policies: new Set() });
      }
      const rec = (t) => tables.get(`${mod}/${t}`);
      for (const m of sql.matchAll(/ALTER\s+TABLE\s+([a-z_]\w*)\s+ADD\s+COLUMN\s+tenant_id/gi))
        rec(m[1])?.cols.push("tenant_id");
      for (const m of sql.matchAll(/ALTER\s+TABLE\s+([a-z_]\w*)\s+ENABLE\s+ROW/gi))
        if (rec(m[1])) rec(m[1]).enable = true;
      for (const m of sql.matchAll(/ALTER\s+TABLE\s+([a-z_]\w*)\s+FORCE\s+ROW/gi))
        if (rec(m[1])) rec(m[1]).force = true;
      if (/FOREACH/.test(sql)) { // DO-loop RLS (institution, learning 0001)
        const arr = /ARRAY\[(.*?)\]/s.exec(sql);
        for (const t of arr ? [...arr[1].matchAll(/'([a-z_]\w*)'/g)].map((x) => x[1]) : []) {
          if (!rec(t)) continue;
          if (/ENABLE ROW LEVEL/.test(sql)) rec(t).enable = true;
          if (/FORCE ROW LEVEL/.test(sql)) rec(t).force = true;
          if (/CREATE POLICY/.test(sql)) rec(t).policies.add("<loop>");
        }
      }
      for (const m of sql.matchAll(/CREATE\s+POLICY\s+([a-z_]\w*)\s+ON\s+([a-z_]\w*)/gi))
        rec(m[2])?.policies.add(m[1]);
      for (const m of sql.matchAll(/DROP\s+POLICY\s+([a-z_]\w*)\s+ON\s+([a-z_]\w*)/gi))
        rec(m[2])?.policies.delete(m[1]);
    }
  }
  return { tables, rlsMigrations };
}

test("RLS: every tenant-module table is ENABLE+FORCE except named exemptions", async () => {
  const { tables } = await inventory();
  const missing = [], denyAll = [], exemptSeen = [];
  for (const [key, r] of tables) {
    if (!TENANT_MODULES.includes(r.module)) continue;
    if (EXEMPT.has(key)) { exemptSeen.push(key); continue; }
    if (!(r.enable && r.force)) missing.push(key);
    else if (r.policies.size === 0) denyAll.push(key);
  }
  assert.deepEqual(missing, [],
    `tenant tables without ENABLE+FORCE RLS: ${missing.join(", ")}`);
  assert.deepEqual(denyAll.sort(), [...DENY_ALL].sort(),
    "deny-all (no policy) set changed; classify consciously");
  assert.deepEqual(exemptSeen.sort(), [...EXEMPT].sort(),
    "exempt table vanished or was renamed; reclassify");
});

test("RLS: every kill-switch history table is classified (Wave 19)", async () => {
  const { tables } = await inventory();
  // History rows carry actor_id + reason for platform/ops flips, so
  // they are never app-readable. That is the opposite of kill-switch
  // *current-state* tables, which are app-read-only (SELECT policy,
  // no write policy) so a tenant connection can check state.
  // admission/attendance/fees 0003 shipped the current-state pattern
  // on history (SELECT USING (true)); their 0004 drops it. Exact
  // inventory: a new *_kill_switch_history table fails here until
  // it is classified below.
  const denyAll = [ // tenant modules: ENABLE+FORCE, no policy
    "admission/admission_kill_switch_history",
    "analytics/analytics_kill_switch_history",
    "attendance/attendance_kill_switch_history",
    "audit/audit_kill_switch_history",
    "exam/exam_kill_switch_history",
    "fees/fees_kill_switch_history",
    "payments/payments_kill_switch_history",
    "support/support_kill_switch_history",
    "tenant/tenant_kill_switch_history", // Wave 22
  ];
  const platform = [ // platform modules: no tenant RLS module-wide,
    // service connection only (see their 0001/0002 headers)
    "ai/ai_kill_switch_history", // Wave 22
    "community/community_kill_switch_history", // Wave 22
    "courses/courses_kill_switch_history",
    "developer/developer_kill_switch_history", // Wave 22
    "earning/earning_kill_switch_history", // Wave 22
    "shop/shop_kill_switch_history",
    "site-builder/sb_kill_switch_history",
    "sso/sso_kill_switch_history",
  ];
  const platformDenyAll = [ // platform module, but history is
    // deny-all anyway (Wave 23: identity, last module to gain a
    // kill switch; actor/reason are ops data, service role only)
    "identity/identity_kill_switch_history",
  ];
  const found = [...tables.keys()]
    .filter((k) => k.endsWith("kill_switch_history")).sort();
  assert.deepEqual(found, [...denyAll, ...platform, ...platformDenyAll].sort(),
    "kill-switch history inventory changed; classify consciously");
  for (const key of platformDenyAll) {
    const r = tables.get(key);
    assert.ok(!TENANT_MODULES.includes(r.module), key);
    assert.ok(r.enable && r.force, `${key} must be ENABLE+FORCE`);
    assert.deepEqual([...r.policies], [],
      `${key} history must be deny-all, not app-readable`);
  }
  for (const key of denyAll) {
    const r = tables.get(key);
    assert.ok(TENANT_MODULES.includes(r.module), key);
    assert.ok(r.enable && r.force, `${key} must be ENABLE+FORCE`);
    assert.deepEqual([...r.policies], [],
      `${key} history must be deny-all, not app-readable`);
    assert.ok(DENY_ALL.has(key), `${key} missing from DENY_ALL`);
  }
  for (const key of platform) {
    const r = tables.get(key);
    assert.ok(!TENANT_MODULES.includes(r.module), key);
    assert.ok(!r.enable && !r.force && r.policies.size === 0,
      `${key}: platform history gains RLS only with its module`);
  }
});

test("RLS: every table carrying a tenant column has a policy", async () => {
  const { tables } = await inventory();
  // Exact conscious-exemption set: a tenant column that is NOT row
  // ownership. Never a pattern/wildcard -- a new exemption is added
  // here by name, with its reason.
  // - identity_sessions.tenant_id (identity 0003) is the session's
  //   bound tenant CONTEXT, not row ownership: sessions are
  //   account-scoped and must resolve before any tenant context
  //   exists (login/authenticate), so an app.tenant_id policy would
  //   break auth itself.
  // - tenant_creation_requests.tenant_id (tenant 0006, steps 36-40)
  //   is a nullable OUTCOME reference, not row ownership: set only
  //   on status = 'completed', it names the tenant the creation
  //   produced; ownership is account_id (PK (account_id,
  //   idempotency_key)). A tenant_isolation policy would never match
  //   failed/orphaned rows and would let any tenant-context
  //   connection read the creator's account_id, fingerprint, slug
  //   and failure record -- a leak, not a protection. The table is
  //   deny-all (in DENY_ALL); account-scoped policy is separate work.
  const notRowOwnership = new Set([
    "identity/identity_sessions",
    "tenant/tenant_creation_requests",
  ]);
  const bad = [];
  for (const [key, r] of tables)
    if (!notRowOwnership.has(key) &&
        r.cols.some((c) => TENANT_COLUMNS.includes(c)) && r.policies.size === 0)
      bad.push(key);
  assert.deepEqual(bad, [], `tenant-column tables with no policy: ${bad.join(", ")}`);
});

test("RLS: split policies where read is broader than write (no row-stealing)", async () => {
  const { tables } = await inventory();
  // An all-command policy USING (public-or-own) WITH CHECK (own) lets
  // another tenant UPDATE a public row and reassign it to itself.
  for (const key of ["admission/admission_cycles", "automation/automation_templates",
                     "books/books", "search/search_documents", "rbac/rbac_roles"]) {
    const r = tables.get(key);
    assert.ok(r, `${key} missing`);
    assert.ok([...r.policies].some((p) => p.endsWith("_tenant_select")), key);
    assert.ok([...r.policies].some((p) => p.endsWith("_tenant_update")), key);
    assert.ok(![...r.policies].some((p) => p.endsWith("_tenant_isolation")),
      `${key} must not have an all-command isolation policy`);
  }
});

test("RLS: learning policy is NULLIF-guarded with explicit WITH CHECK", async () => {
  const { rlsMigrations } = await inventory();
  const learning = rlsMigrations.find((m) => m.module === "learning");
  assert.ok(learning, "learning RLS migration missing");
  assert.match(learning.up, /NULLIF\(current_setting\('app\.tenant_id', true\), ''\)/);
  assert.match(learning.up, /WITH CHECK/);
  assert.doesNotMatch(learning.up,
    /current_setting\('app\.tenant_id', true\)::uuid/,
    "bare cast raises on unset/non-uuid setting instead of matching no rows");
});

test("RLS: payments is a tenant module with every table classified (Wave 16)", async () => {
  const { tables, rlsMigrations } = await inventory();
  // SEC-17 gave payments_payments/refunds a tenant_id; the module may
  // not drift back to platform-scoped while those columns exist.
  assert.ok(TENANT_MODULES.includes("payments"));
  const payments = rlsMigrations.find((m) => m.module === "payments");
  assert.ok(payments, "payments RLS migration missing");
  assert.match(payments.id, /^0003_rls_tenant_isolation\.sql$/,
    "0002 is SEC-17, so payments RLS must be 0003 (0001/0002 unedited)");
  const expected = {
    // Direct tenant policy; NULL tenant_id = platform row, app-invisible.
    "payments/payments_payments": ["payments_payments_tenant_isolation"],
    "payments/payments_refunds": ["payments_refunds_tenant_isolation"],
    // Child row: tenant inherited through the parent payment.
    "payments/payments_settlements": ["payments_settlements_tenant_isolation"],
    // Platform catalog: read-only for the app role, no write policy.
    "payments/payments_providers": ["payments_providers_tenant_read"],
    // Gateway dedupe + tenant-less audit + kill-switch history
    // (0004, Wave 18): deny-all (also in DENY_ALL).
    "payments/payments_webhook_events": [],
    "payments/payments_audit_log": [],
    "payments/payments_kill_switch_history": [],
  };
  for (const [key, policies] of Object.entries(expected)) {
    const r = tables.get(key);
    assert.ok(r, `${key} missing`);
    assert.ok(r.enable && r.force, `${key} must be ENABLE+FORCE`);
    assert.deepEqual([...r.policies].sort(), policies, key);
  }
  // No eighth payments table may appear unclassified.
  assert.deepEqual(
    [...tables.keys()].filter((k) => k.startsWith("payments/")).sort(),
    Object.keys(expected).sort());
  // NULLIF guard + explicit WITH CHECK, and the settlement policy must
  // go through the parent payment's tenant, not a bare payment_id.
  assert.match(payments.up, /NULLIF\(current_setting\('app\.tenant_id', true\), ''\)/);
  assert.match(payments.up, /WITH CHECK/);
  assert.match(payments.up,
    /FROM payments_payments p WHERE p\.id = payment_id AND p\.tenant_id = NULLIF/);
  assert.match(payments.up,
    /CREATE POLICY payments_providers_tenant_read ON payments_providers FOR SELECT/);
});

test("RLS: tenant creation (0006, steps 36-40) tables classified exactly", async () => {
  const { tables } = await inventory();
  // Creation is pre-context: tenant_settings and the audit outbox are
  // genuinely tenant-scoped and carry policies; the requests and
  // attempts tables are account-scoped, service-role only, and stay
  // deny-all (also in DENY_ALL). No policy may be added to them to
  // satisfy the tenant-column gate -- see that test for why.
  const expected = {
    // Split select/update: read broader than write is not the case
    // here, but writes must not reassign a row to another tenant.
    "tenant/tenant_settings":
      ["tenant_isolation_select", "tenant_isolation_update"],
    // Append-only for the app role: select only, no write policy.
    "tenant/tenant_creation_audit_outbox": ["tenant_isolation_select"],
    // Pre-context account-scoped: deny-all, service role only.
    "tenant/tenant_creation_requests": [],
    "tenant/tenant_creation_attempts": [],
  };
  for (const [key, policies] of Object.entries(expected)) {
    const r = tables.get(key);
    assert.ok(r, `${key} missing`);
    assert.ok(r.enable && r.force, `${key} must be ENABLE+FORCE`);
    assert.deepEqual([...r.policies].sort(), policies, key);
  }
  for (const key of ["tenant/tenant_creation_requests",
                     "tenant/tenant_creation_attempts"])
    assert.ok(DENY_ALL.has(key), `${key} missing from DENY_ALL`);
  // No further tenant_creation_* table may appear unclassified.
  assert.deepEqual(
    [...tables.keys()].filter((k) => k.startsWith("tenant/tenant_creation_")).sort(),
    ["tenant/tenant_creation_attempts",
     "tenant/tenant_creation_audit_outbox",
     "tenant/tenant_creation_requests"]);
});

test("RLS: every RLS migration down drops the policies its up created", async () => {
  const { rlsMigrations } = await inventory();
  assert.ok(rlsMigrations.length >= 20,
    `expected the tenant-module fleet, found ${rlsMigrations.length}`);
  for (const m of rlsMigrations) {
    const created = [...m.up.matchAll(/CREATE\s+POLICY\s+([a-z_]\w*)\s+ON\s+([a-z_]\w*)/gi)]
      .map((x) => `${x[1]} ON ${x[2]}`);
    for (const c of created)
      assert.ok(m.down.includes(`DROP POLICY ${c}`),
        `${m.module}/${m.id}: down does not drop ${c}`);
    // Balanced parentheses outside comments: a cheap syntax tripwire.
    for (const [label, sql] of [["up", m.up], ["down", m.down]]) {
      const code = sql.replace(/--.*$/gm, "").replace(/'[^']*'/g, "''");
      let depth = 0;
      for (const ch of code) {
        if (ch === "(") depth++;
        else if (ch === ")") depth--;
        assert.ok(depth >= 0, `${m.module}/${m.id} ${label}: unbalanced )`);
      }
      assert.equal(depth, 0, `${m.module}/${m.id} ${label}: unbalanced (`);
    }
  }
});
