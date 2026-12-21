import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TaxService, createTaxRoutes, taxForLine, taxRuleListScreen,
         taxPreviewScreen, invoiceTaxLinesScreen } from "../index.js";

const owner = { tenantId: "t1", accountId: "owner1", role: "tenant_owner" };
const owner2 = { tenantId: "t2", accountId: "owner2", role: "tenant_owner" };
const accountant = { tenantId: "t1", accountId: "acc1", role: "accountant" };
const admin = { tenantId: "platform", accountId: "admin1", role: "platform_admin" };
const system = { tenantId: "platform", accountId: "system", role: "system" };
const member = { tenantId: "t1", accountId: "m1", role: "member" };
const code = async (p) => { try { await p; return null; } catch (e) { return e.code; } };

function harness(over = {}) {
  let clock = Date.parse("2026-12-21T00:00:00Z"); let seq = 0;
  const s = new TaxService({ now: () => clock, idGen: () => `tax-${++seq}`,
    tenantProfile: { resolve: async ({ tenantId }) => ({
      t1: { country: "BD", region: "BAR" },
      t2: { country: "BD", region: "DHA" } }[tenantId] ?? null) },
    ...over });
  return { s, advance: (ms) => { clock += ms; } };
}
let keySeq = 0;
const rule = (over = {}) => ({ serviceType: "saas_plan", country: "BD",
  rateBps: 1500, sourceRef: "nbr-order-test-fixture",
  effectiveFrom: "2026-01-01T00:00:00Z",
  idempotencyKey: `rule-${++keySeq}`, ...over });
const lines = (over = {}) => [{ lineRef: "l1", serviceType: "saas_plan",
  taxableAmountMinor: 49_900, ...over }];

test("happy path: admin rule -> preview breakdown -> persisted invoice calculation", async () => {
  const { s } = harness();
  const { rule: r } = await s.createRule(admin, rule());
  assert.equal(r.version, 1); assert.equal(r.activeNow, true);
  const prev = await s.preview(owner, { currency: "BDT", lines: lines() });
  assert.equal(prev.previewOnly, true);
  assert.equal(prev.taxMinor, 7_485); // 49900 * 15%
  assert.equal(prev.totalMinor, 57_385);
  assert.equal(prev.lines[0].ruleVersion, 1);
  assert.equal(s.calculations.size, 0); // preview persists nothing
  const { calculation } = await s.calculateForInvoice(system,
    { tenantId: "t1", invoiceId: "inv1", currency: "BDT",
      lines: lines(), idempotencyKey: "calc-1" });
  assert.equal(calculation.taxMinor, 7_485);
  assert.equal(calculation.country, "BD"); assert.equal(calculation.region, "BAR");
  const got = s.getCalculation(owner, calculation.id).calculation;
  assert.equal(got.lines[0].sourceRef, "nbr-order-test-fixture");
  assert.equal(got.roundingRule, "half_up_per_line_total_is_line_sum");
});

test("no rule blocks honestly; explicit sourced 0% is the only zero", async () => {
  const { s } = harness();
  assert.equal(await code(s.preview(owner, { currency: "BDT", lines: lines() })),
    "TAX_RULE_NOT_FOUND");
  assert.equal(await code(s.calculateForInvoice(system,
    { tenantId: "t1", invoiceId: "inv1", currency: "BDT", lines: lines(),
      idempotencyKey: "c1" })), "TAX_RULE_NOT_FOUND");
  assert.equal(s.calculations.size, 0);
  await s.createRule(admin, rule({ rateBps: 0 }));
  const prev = await s.preview(owner, { currency: "BDT", lines: lines() });
  assert.equal(prev.taxMinor, 0); assert.equal(prev.lines[0].rateBps, 0);
});

test("rule without documented source is refused; invalid rates refused", async () => {
  const { s } = harness();
  assert.equal(await code(s.createRule(admin, rule({ sourceRef: "" }))),
    "TAX_SOURCE_REQUIRED");
  assert.equal(await code(s.createRule(admin, rule({ sourceRef: undefined }))),
    "TAX_SOURCE_REQUIRED");
  assert.equal(await code(s.createRule(admin, rule({ rateBps: -1 }))), "VALIDATION_FAILED");
  assert.equal(await code(s.createRule(admin, rule({ rateBps: 10_001 }))), "VALIDATION_FAILED");
  assert.equal(await code(s.createRule(admin, rule({ rateBps: 15.5 }))), "VALIDATION_FAILED");
  assert.equal(s.rules.size, 0);
});

test("specificity: region beats country, exact service beats wildcard", async () => {
  const { s } = harness();
  await s.createRule(admin, rule({ rateBps: 1500 }));                    // BD
  await s.createRule(admin, rule({ region: "BAR", rateBps: 1000 }));    // BD-BAR
  await s.createRule(admin, rule({ serviceType: "*", rateBps: 500 }));  // any svc BD
  const p1 = await s.preview(owner, { currency: "BDT", lines: lines() });
  assert.equal(p1.lines[0].rateBps, 1000); // t1 is BAR
  const p2 = await s.preview(owner2, { currency: "BDT", lines: lines() });
  assert.equal(p2.lines[0].rateBps, 1500); // t2 is DHA -> country rule
  const p3 = await s.preview(owner2, { currency: "BDT",
    lines: lines({ serviceType: "course" }) });
  assert.equal(p3.lines[0].rateBps, 500); // wildcard service
});

test("equal-specificity match blocks as ambiguous, never picks one silently", async () => {
  const { s } = harness();
  await s.createRule(admin, rule({ serviceType: "*", country: "BD", rateBps: 500 }));
  await s.createRule(admin, rule({ serviceType: "saas_plan", country: "*", rateBps: 700 }));
  // wildcard-svc+BD (2) vs exact-svc+any-country (8) -> exact wins
  const p = await s.preview(owner, { currency: "BDT", lines: lines() });
  assert.equal(p.lines[0].rateBps, 700);
  const h2 = harness();
  await h2.s.createRule(admin, rule({ serviceType: "*", region: "BAR", rateBps: 500 }));
  await h2.s.createRule(admin, rule({ serviceType: "saas_plan", country: "*", rateBps: 700 }));
  // wildcard+region+BD (4+2=6) vs exact+anywhere (8): exact wins
  assert.equal((await h2.s.preview(owner, { currency: "BDT", lines: lines() }))
    .lines[0].rateBps, 700);
  const h3 = harness();
  await h3.s.createRule(admin, rule({ serviceType: "*", country: "*", rateBps: 500 }));
  await h3.s.createRule(admin, rule({ serviceType: "*", country: "BD",
    currency: "USD", rateBps: 700 }));
  await h3.s.createRule(admin, rule({ serviceType: "*", country: "BD",
    currency: "BDT", rateBps: 900 }));
  assert.equal((await h3.s.preview(owner, { currency: "BDT",
    lines: lines({ serviceType: "x" }) })).lines[0].rateBps, 900);
  // true tie: same specificity, different scopes both matching
  const h4 = harness();
  await h4.s.createRule(admin, rule({ serviceType: "saas_plan", country: "BD", rateBps: 500 }));
  // inject a tampered/legacy equal-scope rule directly into the store
  const orig = [...h4.s.rules.values()][0];
  h4.s.rules.set("tampered", { ...orig, id: "tampered", scope: "other|BD|",
    rateBps: 1, version: 1 });
  assert.equal(await code(h4.s.preview(owner, { currency: "BDT", lines: lines() })),
    "TAX_RULE_AMBIGUOUS");
});

test("rounding: half-up per line, total is line sum (no paisa drift)", async () => {
  assert.equal(taxForLine(1_001, 1500), 150);   // 150.15 -> 150
  assert.equal(taxForLine(10, 1500), 2);        // 1.5 -> 2 half-up
  assert.equal(taxForLine(30, 1500), 5);        // 4.5 -> 5
  assert.equal(taxForLine(-10, 1500), -2);      // credit mirrors debit
  const { s } = harness();
  await s.createRule(admin, rule());
  // three 10-paisa lines: per-line 2+2+2=6, while tax on total 30 would be 5;
  // documented rule says total = line sum, so 6 and lines agree with total.
  const p = await s.preview(owner, { currency: "BDT", lines: [1, 2, 3].map((i) =>
    ({ lineRef: `l${i}`, serviceType: "saas_plan", taxableAmountMinor: 10 })) });
  assert.equal(p.taxMinor, 6);
  assert.equal(p.lines.reduce((a, l) => a + l.taxMinor, 0), p.taxMinor);
  assert.equal(p.netMinor + p.taxMinor, p.totalMinor);
});

test("negative credit line: symmetric tax, totals still reconcile", async () => {
  const { s } = harness();
  await s.createRule(admin, rule());
  const { calculation } = await s.calculateForInvoice(system,
    { tenantId: "t1", invoiceId: "cn1", currency: "BDT", idempotencyKey: "cn-1",
      lines: [{ lineRef: "l1", serviceType: "saas_plan", taxableAmountMinor: -49_900 }] });
  assert.equal(calculation.taxMinor, -7_485);
  assert.equal(calculation.totalMinor, -57_385);
  assert.equal(calculation.netMinor + calculation.taxMinor, calculation.totalMinor);
});

test("tax-inclusive rule extracts tax from gross", async () => {
  const { s } = harness();
  await s.createRule(admin, rule({ taxInclusive: true }));
  const p = await s.preview(owner, { currency: "BDT",
    lines: lines({ taxableAmountMinor: 11_500 }) });
  assert.equal(p.taxMinor, 1_500); assert.equal(p.netMinor, 10_000);
  assert.equal(p.totalMinor, 11_500);
});

test("new rule version never rewrites an old calculation; asOf picks its era", async () => {
  const { s, advance } = harness();
  await s.createRule(admin, rule({ rateBps: 1500 }));
  const { calculation } = await s.calculateForInvoice(system,
    { tenantId: "t1", invoiceId: "inv1", currency: "BDT",
      lines: lines(), idempotencyKey: "c1" });
  await s.createRule(admin, rule({ rateBps: 2000,
    effectiveFrom: "2026-12-21T00:00:00Z" })); // version 2 from today
  const old = s.getCalculation(owner, calculation.id).calculation;
  assert.equal(old.taxMinor, 7_485); assert.equal(old.lines[0].ruleVersion, 1);
  const p = await s.preview(owner, { currency: "BDT", lines: lines() });
  assert.equal(p.lines[0].rateBps, 2000); assert.equal(p.lines[0].ruleVersion, 2);
  // historical asOf (invoice issued before v2) still uses v1
  const { calculation: hist } = await s.calculateForInvoice(system,
    { tenantId: "t1", invoiceId: "inv-old", currency: "BDT", lines: lines(),
      asOf: "2026-06-01T00:00:00Z", idempotencyKey: "c2" });
  assert.equal(hist.lines[0].ruleVersion, 1);
  // future asOf refused; same effective date for same scope refused
  assert.equal(await code(s.calculateForInvoice(system,
    { tenantId: "t1", invoiceId: "inv-f", currency: "BDT", lines: lines(),
      asOf: "2027-01-01T00:00:00Z", idempotencyKey: "c3" })), "VALIDATION_FAILED");
  assert.equal(await code(s.createRule(admin,
    rule({ effectiveFrom: "2026-12-21T00:00:00Z" }))), "TAX_RULE_VERSION_CONFLICT");
  advance(1000);
});

test("retired / not-yet-effective / expired rules do not match", async () => {
  const { s } = harness();
  await s.createRule(admin, rule({ effectiveFrom: "2027-01-01T00:00:00Z" }));
  assert.equal(await code(s.preview(owner, { currency: "BDT", lines: lines() })),
    "TAX_RULE_NOT_FOUND");
  const h2 = harness();
  await h2.s.createRule(admin, rule({ effectiveTo: "2026-06-01T00:00:00Z" }));
  assert.equal(await code(h2.s.preview(owner, { currency: "BDT", lines: lines() })),
    "TAX_RULE_NOT_FOUND");
  const h3 = harness();
  await h3.s.createRule(admin, rule());
  await h3.s.createRule(admin, rule({ retired: true,
    effectiveFrom: "2026-12-01T00:00:00Z" }));
  assert.equal(await code(h3.s.preview(owner, { currency: "BDT", lines: lines() })),
    "TAX_RULE_NOT_FOUND");
});

test("region shopping and client tax amounts are rejected", async () => {
  const { s } = harness();
  await s.createRule(admin, rule({ region: "BAR", rateBps: 1500 }));
  await s.createRule(admin, rule({ region: "DHA", rateBps: 100 }));
  assert.equal(await code(s.preview(owner,
    { currency: "BDT", region: "DHA", lines: lines() })), "REGION_MISMATCH");
  assert.equal(await code(s.preview(owner,
    { currency: "BDT", country: "US", lines: lines() })), "REGION_MISMATCH");
  const honest = await s.preview(owner, { currency: "BDT", lines: lines() });
  assert.equal(honest.lines[0].rateBps, 1500); // server region BAR, not DHA 1%
  assert.equal(await code(s.preview(owner, { currency: "BDT",
    lines: lines({ taxMinor: 1 }) })), "CLIENT_TAX_REJECTED");
  assert.equal(await code(s.preview(owner, { currency: "BDT", taxMinor: 1,
    lines: lines() })), "CLIENT_TAX_REJECTED");
  assert.equal(await code(s.calculateForInvoice(system,
    { tenantId: "t1", invoiceId: "i1", currency: "BDT", idempotencyKey: "x1",
      lines: lines({ rateBps: 1 }) })), "CLIENT_TAX_REJECTED");
  assert.ok(s.auditLog.some((a) => a.action === "tax_region_mismatch_rejected"));
});

test("roles: only admin writes rules, only owner previews, only system persists", async () => {
  const { s } = harness();
  for (const actor of [owner, accountant, member, system])
    assert.equal(await code(s.createRule(actor, rule())), "FORBIDDEN");
  await s.createRule(admin, rule());
  for (const actor of [admin, accountant, member, system])
    assert.equal(await code(s.preview(actor, { currency: "BDT", lines: lines() })),
      "FORBIDDEN");
  for (const actor of [admin, owner, member])
    assert.equal(await code(s.calculateForInvoice(actor,
      { tenantId: "t1", invoiceId: "i1", currency: "BDT", lines: lines(),
        idempotencyKey: `k-${actor.role}` })), "FORBIDDEN");
  assert.equal(await code(Promise.resolve().then(() => s.listRules(owner, {}))), "FORBIDDEN");
  const { calculation } = await s.calculateForInvoice(system,
    { tenantId: "t1", invoiceId: "i1", currency: "BDT", lines: lines(),
      idempotencyKey: "calc-i1" });
  assert.ok(s.getCalculation(accountant, calculation.id)); // read-only oversight
  assert.ok(s.getCalculation(admin, calculation.id));
  assert.equal(await code(Promise.resolve().then(() =>
    s.getCalculation(owner2, calculation.id))), "CALCULATION_NOT_FOUND");
  assert.equal(await code(Promise.resolve().then(() =>
    s.getCalculation(member, calculation.id))), "CALCULATION_NOT_FOUND");
});

test("idempotency: replay dedupes, conflict and second breakdown refused", async () => {
  const { s } = harness();
  const r1 = await s.createRule(admin, rule({ idempotencyKey: "same" }));
  const r2 = await s.createRule(admin, rule({ idempotencyKey: "same" }));
  assert.equal(r2.deduplicated, true); assert.equal(r2.rule.id, r1.rule.id);
  assert.equal(s.rules.size, 1);
  assert.equal(await code(s.createRule(admin,
    rule({ idempotencyKey: "same", rateBps: 1 }))), "IDEMPOTENCY_CONFLICT");
  const input = { tenantId: "t1", invoiceId: "inv1", currency: "BDT",
    lines: lines(), idempotencyKey: "calc-1" };
  const c1 = await s.calculateForInvoice(system, input);
  const c2 = await s.calculateForInvoice(system, input);
  assert.equal(c2.deduplicated, true);
  assert.equal(c2.calculation.id, c1.calculation.id);
  const c3 = await s.calculateForInvoice(system, { ...input, idempotencyKey: "calc-2" });
  assert.equal(c3.deduplicated, true); // one breakdown per invoice
  assert.equal(await code(s.calculateForInvoice(system,
    { ...input, idempotencyKey: "calc-3",
      lines: lines({ taxableAmountMinor: 100 }) })), "IDEMPOTENCY_CONFLICT");
  assert.equal(s.calculations.size, 1);
  // concurrent calculates: still one record
  const h2 = harness(); await h2.s.createRule(admin, rule());
  const both = await Promise.all([1, 2].map((i) => h2.s.calculateForInvoice(system,
    { tenantId: "t1", invoiceId: "invX", currency: "BDT", lines: lines(),
      idempotencyKey: `cc-${i}` })));
  assert.equal(both[0].calculation.id, both[1].calculation.id);
  assert.equal(h2.s.calculations.size, 1);
});

test("missing tenant profile fails closed, never guesses a region", async () => {
  const { s } = harness({ tenantProfile: null });
  await s.createRule(admin, rule());
  assert.equal(await code(s.preview(owner, { currency: "BDT", lines: lines() })),
    "DEPENDENCY_UNAVAILABLE");
  const h2 = harness({ tenantProfile: { resolve: async () => { throw new Error("down"); } } });
  await h2.s.createRule(admin, rule());
  assert.equal(await code(h2.s.preview(owner, { currency: "BDT", lines: lines() })),
    "DEPENDENCY_UNAVAILABLE");
  const h3 = harness(); // unknown tenant
  await h3.s.createRule(admin, rule());
  assert.equal(await code(h3.s.calculateForInvoice(system,
    { tenantId: "ghost", invoiceId: "i1", currency: "BDT", lines: lines(),
      idempotencyKey: "g1" })), "DEPENDENCY_UNAVAILABLE");
});

test("preview abuse brake and tampered storage integrity", async () => {
  const { s } = harness({ attemptLimit: 3 });
  await s.createRule(admin, rule());
  for (let i = 0; i < 3; i++) await s.preview(owner, { currency: "BDT", lines: lines() });
  assert.equal(await code(s.preview(owner, { currency: "BDT", lines: lines() })),
    "RATE_LIMITED");
  const h2 = harness(); await h2.s.createRule(admin, rule());
  const { calculation } = await h2.s.calculateForInvoice(system,
    { tenantId: "t1", invoiceId: "i1", currency: "BDT", lines: lines(),
      idempotencyKey: "t1c" });
  h2.s.calculations.get(calculation.id).taxMinor = 1; // tamper
  assert.equal(await code(Promise.resolve().then(() =>
    h2.s.getCalculation(owner, calculation.id))), "INTEGRITY_MISMATCH");
});

test("rateBps adapter for invoice port: real rate or throw, never invented", async () => {
  const { s } = harness();
  assert.equal(await code(s.rateBps({ tenantId: "t1", ref: "saas_plan" })),
    "TAX_RULE_NOT_FOUND");
  await s.createRule(admin, rule());
  assert.equal(await s.rateBps({ tenantId: "t1", ref: "saas_plan", currency: "BDT" }), 1500);
});

test("routes: exactly the three spec paths, body actor ignored", async () => {
  const { s } = harness();
  const handle = createTaxRoutes(s);
  const created = await handle({ method: "POST", path: "/api/admin/tax/rules",
    actor: admin, headers: { "idempotency-key": "rk1" },
    body: { ...rule(), idempotencyKey: undefined, role: "tenant_owner" } });
  assert.equal(created.status, 201);
  const listed = await handle({ method: "GET", path: "/api/admin/tax/rules",
    actor: admin, query: {} });
  assert.equal(listed.status, 200); assert.equal(listed.body.rules.length, 1);
  const asOwner = await handle({ method: "GET", path: "/api/admin/tax/rules",
    actor: owner, query: {} });
  assert.equal(asOwner.status, 403);
  const prev = await handle({ method: "POST", path: "/api/billing/tax/preview",
    actor: owner, body: { currency: "BDT", lines: lines(),
      actor: { role: "platform_admin" }, tenantId: "t2" } });
  assert.equal(prev.status, 200); assert.equal(prev.body.region, "BAR");
  const noRule = await handle({ method: "POST", path: "/api/billing/tax/preview",
    actor: owner, body: { currency: "BDT",
      lines: lines({ serviceType: "unknown_svc" }) } });
  assert.equal(noRule.status, 422);
  assert.equal(noRule.body.error.code, "TAX_RULE_NOT_FOUND");
  assert.ok(noRule.body.error.message.bn.length > 0);
  assert.equal((await handle({ method: "DELETE", path: "/api/admin/tax/rules",
    actor: admin })).status, 405);
  assert.equal((await handle({ method: "GET", path: "/api/tax/secret",
    actor: admin })).status, 404);
  assert.equal((await handle({ method: "GET", path: "/api/admin/tax/rules" })).status, 401);
});

test("screens bn/en: rule list, preview, invoice tax line, blocked not zero", async () => {
  const { s } = harness();
  assert.equal(taxRuleListScreen({ kind: "ready", items: [] }).kind, "empty");
  assert.equal(taxRuleListScreen({ kind: "loading" }, "en").kind, "loading");
  assert.equal(taxRuleListScreen({ kind: "error" }).canRetry, true);
  const { rule: r } = await s.createRule(admin, rule());
  const list = taxRuleListScreen({ kind: "ready", items: [r] }, "bn");
  assert.equal(list.rows[0].rateLabel, "15%");
  assert.match(list.rows[0].sourceLabel, /nbr-order/);
  const prev = await s.preview(owner, { currency: "BDT", lines: lines() });
  const screen = taxPreviewScreen({ kind: "ready", result: prev }, "en");
  assert.equal(screen.previewOnly, true);
  assert.equal(screen.totals[1].value, "BDT 74.85");
  const blocked = taxPreviewScreen({ kind: "blocked" }, "bn");
  assert.equal(blocked.kind, "blocked"); assert.equal(blocked.rows.length, 0);
  const { calculation } = await s.calculateForInvoice(system,
    { tenantId: "t1", invoiceId: "i1", currency: "BDT", lines: lines(),
      idempotencyKey: "sc1" });
  const invLines = invoiceTaxLinesScreen(calculation, "bn");
  assert.equal(invLines.totalTaxLabel, "BDT 74.85");
  assert.match(invLines.rows[0].ruleLabel, /1/);
  assert.equal(invoiceTaxLinesScreen(null).kind, "blocked");
});

test("migration: source required, immutable, RLS, unique version (static read)", () => {
  const sql = readFileSync(new URL("../migrations/0001_tax.sql", import.meta.url), "utf8");
  for (const needle of ["billing_tax_rules", "billing_tax_calculations",
      "billing_tax_invoice_lines", "source_ref", "UNIQUE (scope, version)",
      "UNIQUE (tenant_id, invoice_id)", "FORCE ROW LEVEL SECURITY",
      "billing_tax_immutable", "net_minor + tax_minor = total_minor"])
    assert.ok(sql.includes(needle), needle);
  const down = readFileSync(new URL("../migrations/0001_tax.down.sql", import.meta.url), "utf8");
  assert.ok(down.includes("DROP TABLE IF EXISTS billing_tax_rules"));
});

test("currency-specific rule beats generic; duplicate lineRef refused", async () => {
  const { s } = harness();
  await s.createRule(admin, rule({ rateBps: 1500 }));
  await s.createRule(admin, rule({ rateBps: 1200, currency: "BDT" }));
  const p = await s.preview(owner, { currency: "BDT", lines: lines() });
  assert.equal(p.lines[0].rateBps, 1200);
  assert.equal(await code(s.preview(owner, { currency: "BDT",
    lines: [...lines(), ...lines()] })), "VALIDATION_FAILED");
  assert.equal(await code(s.preview(owner, { currency: "BDT",
    lines: lines({ serviceType: "*" }) })), "VALIDATION_FAILED");
});
