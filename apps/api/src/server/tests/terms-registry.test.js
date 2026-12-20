import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TermsRegistry, createDefaultTermsRegistry, TERMS_REGISTRY_SQL,
  hashTermsContent,
} from "../terms-registry.js";

const REAL_CONTENT = "operator-approved terms text (test fixture)";
const realVersion = (version) => ({
  version, contentRef: `docs/legal/terms-${version}`,
  contentHash: hashTermsContent(REAL_CONTENT), content: REAL_CONTENT,
});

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
  registry.registerVersion(realVersion("v2"));
  assert.equal(registry.getVersion("v2").placeholder, false);
  assert.equal(registry.isAccepted("v2"), false, "draft consent is refused");
  assert.throws(
    () => registry.recordAcceptance({ accountId: "a1", version: "v2" }),
    (err) => err.code === "TERMS_VERSION_NOT_ACCEPTED");

  // SEC-36: placeholder v1 gets NO grace window once real v2 lands.
  assert.throws(
    () => registry.makeEffective("v2",
      { acceptPreviousUntil: "2027-01-20T00:00:00.000Z" }),
    (err) => err.code === "TERMS_PLACEHOLDER_GRACE_REFUSED");
  assert.equal(registry.currentVersion().version, "v1",
    "refused makeEffective changes nothing");
  registry.makeEffective("v2");
  assert.equal(registry.currentVersion().version, "v2");
  assert.equal(registry.getVersion("v1").status, "retired");
  assert.deepEqual(registry.acceptedVersions(), ["v2"],
    "placeholder consent stops the moment real terms are effective");

  // Grace still works real -> real.
  registry.registerVersion(realVersion("v3"));
  registry.makeEffective("v3", { acceptPreviousUntil: "2027-01-20T00:00:00.000Z" });
  assert.deepEqual(registry.acceptedVersions().sort(), ["v2", "v3"],
    "grace window keeps the previous real version acceptable");
  now = "2027-02-01T00:00:00.000Z";
  assert.deepEqual(registry.acceptedVersions(), ["v3"],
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
  assert.equal(first.consentKind, "placeholder-consent");
  assert.equal(first.contentHash, null);
  assert.equal(registry.hasAcceptedCurrent("a1"), true);
  assert.equal(registry.hasAcceptedCurrent("a2"), false);

  registry.registerVersion(realVersion("v2"));
  registry.makeEffective("v2");
  assert.equal(registry.hasAcceptedCurrent("a1"), false,
    "placeholder acceptance never counts toward real terms");
  const second = registry.recordAcceptance(
    { accountId: "a1", version: "v2", source: "re-consent" });
  assert.equal(second.consentKind, "terms-consent");
  assert.equal(second.contentHash, hashTermsContent(REAL_CONTENT),
    "real acceptance pins the exact text hash");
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
  assert.match(TERMS_REGISTRY_SQL,
    /CHECK \(placeholder OR \(content_ref IS NOT NULL AND content_hash IS NOT NULL\)\)/);
  assert.match(TERMS_REGISTRY_SQL, /consent_kind IN \('placeholder-consent', 'terms-consent'\)/);
  assert.equal(
    [...TERMS_REGISTRY_SQL.matchAll(/FORCE ROW LEVEL SECURITY/g)].length, 2);
  assert.doesNotMatch(TERMS_REGISTRY_SQL, /CREATE POLICY/);
});

test("SEC-36: real version needs contentRef + hash; mismatch refuses, nothing changes", () => {
  const registry = createDefaultTermsRegistry({
    now: () => "2026-12-20T00:00:00.000Z",
  });
  // Bare contentRef no longer makes a version "real".
  assert.throws(
    () => registry.registerVersion({ version: "v2", contentRef: "docs/legal/terms-v2" }),
    (err) => err.code === "TERMS_CONTENT_HASH_REQUIRED");
  assert.throws(
    () => registry.registerVersion({
      version: "v2", contentRef: "docs/legal/terms-v2", contentHash: "not-a-hash",
    }),
    (err) => err.code === "TERMS_CONTENT_HASH_REQUIRED");
  // Hash of different content: refused at registration.
  assert.throws(
    () => registry.registerVersion({
      version: "v2", contentRef: "docs/legal/terms-v2",
      contentHash: hashTermsContent("some other text"), content: REAL_CONTENT,
    }),
    (err) => err.code === "TERMS_CONTENT_HASH_MISMATCH");
  assert.equal(registry.getVersion("v2"), null, "refused version is not registered");
  // Placeholder cannot carry a hash/content.
  assert.throws(
    () => registry.registerVersion({
      version: "v2", contentHash: hashTermsContent(REAL_CONTENT),
    }),
    (err) => err.code === "TERMS_CONTENT_REF_REQUIRED");

  // Registered with hash only: cannot become effective unverified,
  // and wrong content at makeEffective refuses with v1 still live.
  registry.registerVersion({
    version: "v2", contentRef: "docs/legal/terms-v2",
    contentHash: hashTermsContent(REAL_CONTENT),
  });
  assert.equal(registry.getVersion("v2").contentVerified, false);
  assert.throws(() => registry.makeEffective("v2"),
    (err) => err.code === "TERMS_CONTENT_UNVERIFIED");
  assert.throws(
    () => registry.makeEffective("v2", { content: "tampered text" }),
    (err) => err.code === "TERMS_CONTENT_HASH_MISMATCH");
  assert.equal(registry.currentVersion().version, "v1",
    "previous version stays effective after every refusal");
  assert.equal(registry.getVersion("v2").status, "draft");
  // Correct content verifies and only then becomes effective.
  registry.makeEffective("v2", { content: REAL_CONTENT });
  assert.equal(registry.currentVersion().version, "v2");
  assert.equal(registry.currentVersion().contentVerified, true);
});

test("SEC-36: readiness fails on placeholder with reason, passes on verified real", () => {
  const registry = createDefaultTermsRegistry({
    now: () => "2026-12-20T00:00:00.000Z",
  });
  const placeholder = registry.readiness();
  assert.equal(placeholder.ok, false);
  assert.equal(placeholder.state, "placeholder");
  assert.equal(placeholder.version, "v1");
  assert.equal(placeholder.consentKind, "placeholder-consent");
  assert.match(placeholder.reason, /placeholder/);
  assert.match(placeholder.reason, /no approved legal text/);

  registry.registerVersion(realVersion("v2"));
  registry.makeEffective("v2");
  const ready = registry.readiness();
  assert.equal(ready.ok, true);
  assert.equal(ready.state, "effective");
  assert.equal(ready.consentKind, "terms-consent");
  assert.equal(ready.contentHash, hashTermsContent(REAL_CONTENT));
  assert.equal(ready.reason, null);

  const empty = new TermsRegistry().readiness();
  assert.equal(empty.ok, false);
  assert.equal(empty.state, "none_effective");
});

test("SEC-36: tampered snapshot cannot flip placeholder into real terms", () => {
  const registry = createDefaultTermsRegistry({
    now: () => "2026-12-20T00:00:00.000Z",
  });
  registry.recordAcceptance({ accountId: "a1", version: "v1" });
  const snapshot = registry.snapshot();

  const flipped = structuredClone(snapshot);
  flipped.versions[0].placeholder = false;
  assert.throws(() => new TermsRegistry().restore(flipped),
    (err) => err.code === "TERMS_SNAPSHOT_INVALID",
    "placeholder without contentRef/hash cannot restore as real");

  const relabelled = structuredClone(snapshot);
  relabelled.acceptances[0].consentKind = "terms-consent";
  relabelled.acceptances[0].placeholder = false;
  assert.throws(() => new TermsRegistry().restore(relabelled),
    (err) => err.code === "TERMS_SNAPSHOT_INVALID",
    "placeholder acceptance cannot be relabelled terms-consent");

  const withRef = structuredClone(snapshot);
  withRef.versions[0].contentRef = "docs/legal/terms-v1";
  assert.throws(() => new TermsRegistry().restore(withRef),
    (err) => err.code === "TERMS_SNAPSHOT_INVALID",
    "placeholder carrying a contentRef is inconsistent");

  // Honest snapshot still round-trips, kind preserved.
  const restored = new TermsRegistry();
  restored.restore(structuredClone(snapshot));
  assert.equal(restored.latestAcceptance("a1").consentKind, "placeholder-consent");
  assert.equal(restored.readiness().ok, false);
});
