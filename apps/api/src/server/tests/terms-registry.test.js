import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TermsRegistry, createDefaultTermsRegistry, TERMS_REGISTRY_SQL,
} from "../terms-registry.js";

test("default registry: v1 effective and explicitly placeholder, no invented text", () => {
  const registry = createDefaultTermsRegistry({
    now: () => "2026-12-20T00:00:00.000Z",
  });
  const current = registry.currentVersion();
  assert.equal(current.version, "v1");
  assert.equal(current.status, "effective");
  assert.equal(current.placeholder, true, "placeholder is marked, not hidden");
  assert.equal(current.contentRef, null, "no legal text is invented");
  // Exact shape identity config consumes; agrees with today's
  // hardcoded acceptedTermsVersions/currentTermsVersion ("v1").
  assert.deepEqual(registry.identityTermsConfig(), {
    currentTermsVersion: "v1",
    acceptedTermsVersions: ["v1"],
  });
});

test("lifecycle: draft not accepted, effective replaces, grace window honoured", () => {
  let now = "2026-12-20T00:00:00.000Z";
  const registry = createDefaultTermsRegistry({ now: () => now });
  registry.registerVersion({ version: "v2", contentRef: "docs/legal/terms-v2" });
  assert.equal(registry.getVersion("v2").placeholder, false);
  assert.equal(registry.isAccepted("v2"), false, "draft consent is refused");
  assert.throws(
    () => registry.recordAcceptance({ accountId: "a1", version: "v2" }),
    (err) => err.code === "TERMS_VERSION_NOT_ACCEPTED");

  registry.makeEffective("v2", { acceptPreviousUntil: "2027-01-20T00:00:00.000Z" });
  assert.equal(registry.currentVersion().version, "v2");
  assert.equal(registry.getVersion("v1").status, "retired");
  assert.deepEqual(registry.acceptedVersions().sort(), ["v1", "v2"],
    "grace window keeps the previous version acceptable");
  now = "2027-02-01T00:00:00.000Z";
  assert.deepEqual(registry.acceptedVersions(), ["v2"],
    "after the grace window only the effective version is accepted");
  assert.throws(() => registry.makeEffective("v1"),
    (err) => err.code === "TERMS_VERSION_RETIRED");
});

test("acceptance records: append-only, placeholder flagged, current check", () => {
  const registry = createDefaultTermsRegistry({
    now: () => "2026-12-20T00:00:00.000Z",
  });
  const first = registry.recordAcceptance({ accountId: "a1", version: "v1" });
  assert.equal(first.placeholder, true,
    "consent to placeholder terms is recorded as such");
  assert.equal(registry.hasAcceptedCurrent("a1"), true);
  assert.equal(registry.hasAcceptedCurrent("a2"), false);

  registry.registerVersion({ version: "v2", contentRef: "docs/legal/terms-v2" });
  registry.makeEffective("v2");
  assert.equal(registry.hasAcceptedCurrent("a1"), false,
    "new effective version means old acceptance is no longer current");
  registry.recordAcceptance({ accountId: "a1", version: "v2", source: "re-consent" });
  assert.equal(registry.hasAcceptedCurrent("a1"), true);
  assert.equal(registry.acceptancesFor("a1").length, 2, "history is append-only");
  assert.equal(registry.latestAcceptance("a1").version, "v2");
});

test("loud failures: duplicate, unknown, bad shape, none effective", () => {
  const registry = new TermsRegistry();
  assert.throws(() => registry.identityTermsConfig(),
    (err) => err.code === "TERMS_NONE_EFFECTIVE");
  registry.registerVersion({ version: "v1" });
  assert.throws(() => registry.registerVersion({ version: "v1" }),
    (err) => err.code === "TERMS_VERSION_EXISTS");
  assert.throws(() => registry.registerVersion({ version: "v 2" }),
    (err) => err.code === "TERMS_VERSION_INVALID");
  assert.throws(() => registry.registerVersion({ version: "x".repeat(65) }),
    (err) => err.code === "TERMS_VERSION_INVALID");
  assert.throws(() => registry.makeEffective("nope"),
    (err) => err.code === "TERMS_VERSION_UNKNOWN");
  assert.throws(
    () => registry.recordAcceptance({ accountId: "", version: "v1" }),
    (err) => err.code === "TERMS_ACCOUNT_REQUIRED");
});

test("snapshot/restore round-trips versions and acceptances", () => {
  const registry = createDefaultTermsRegistry({
    now: () => "2026-12-20T00:00:00.000Z",
  });
  registry.recordAcceptance({ accountId: "a1", version: "v1" });
  const restored = new TermsRegistry();
  restored.restore(registry.snapshot());
  assert.deepEqual(restored.identityTermsConfig(), registry.identityTermsConfig());
  assert.equal(restored.acceptancesFor("a1").length, 1);
  assert.equal(restored.currentVersion().placeholder, true);
});

test("SQL shape: deny-all RLS, one-effective index, placeholder stored", () => {
  assert.match(TERMS_REGISTRY_SQL, /CREATE TABLE platform_terms_versions/);
  assert.match(TERMS_REGISTRY_SQL, /CREATE TABLE platform_terms_acceptances/);
  assert.match(TERMS_REGISTRY_SQL, /WHERE status = 'effective'/);
  assert.match(TERMS_REGISTRY_SQL, /CHECK \(placeholder OR content_ref IS NOT NULL\)/);
  assert.equal(
    [...TERMS_REGISTRY_SQL.matchAll(/FORCE ROW LEVEL SECURITY/g)].length, 2);
  assert.doesNotMatch(TERMS_REGISTRY_SQL, /CREATE POLICY/);
});
