/** Wave 28 Dev5: SEC-37 invite-list shape (anonymized/withheld
 * identifier invites) + ops summary model (readiness/module state
 * behind the platform gate). Fake fetch/api here; real-server
 * proof in real-api-e2e.test.js. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError, createMobileApiClient } from "../src/api-client.js";
import {
  MEMBERS_UNKNOWN, membersReducer,
} from "../src/tenant-members.js";
import {
  OPS_SUMMARY_UNKNOWN, canReadOpsSummary, loadOpsSummary,
  opsSummaryCounts,
} from "../src/ops-summary.js";
import {
  opsSummaryScreen, profileScreen, screenForRoute,
  tenantMembersScreen,
} from "../src/screens.js";
import { guardRoute, parseDeepLink } from "../src/navigation.js";
import { MODULE_SLUGS } from "../src/modules.js";
import { DICT } from "../src/i18n.js";

const signedIn = { status: "signedIn", accountId: "a1",
  emailVerified: true, tenantId: "t1", error: null };
const signedOut = { status: "signedOut", accountId: null,
  emailVerified: null, error: null };
const inviteRow = (id, over = {}) => ({
  id, tenantId: "t1", role: "member", status: "pending",
  expiresAt: "2026-12-27T00:00:00Z",
  createdAt: "2026-12-20T00:00:00Z", ...over,
});

/** Queue fake fetch; health answers ride the { data } envelope,
 * including the 503 readiness body (server okBody shape). */
function fakeFetch(responses) {
  const calls = [];
  const queue = [...responses];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, method: opts.method ?? "GET" });
    const next = queue.shift();
    if (!next) throw new Error(`unexpected fetch ${url}`);
    return { ok: next.status < 400, status: next.status,
      json: async () => next.error
        ? { error: { code: next.error,
            message: { en: "no", bn: "না" } } }
        : { data: next.data } };
  };
  return { calls, fetchImpl };
}
const client = (fetchImpl) => createMobileApiClient({
  base: "http://127.0.0.1:9", dev: true, fetchImpl });

test("client SEC-37: anonymized/withheld invite rows parse, identity never guessed", async () => {
  const { fetchImpl } = fakeFetch([
    // Mixed list, real SEC-37 shape: account-addressed row with
    // accountId, identifier rows with only the typed identifier
    // (blind and deliverable look identical), pre-SEC-37 row with
    // identifier null.
    { status: 200, data: { invites: [
      inviteRow("i1", { source: "account", accountId: "a2" }),
      inviteRow("i2", { source: "identifier",
        identifier: "ghost@example.com" }),
      inviteRow("i3", { source: "identifier", identifier: null }),
    ] } },
    // Withheld entirely: identifier invite absent from the list.
    { status: 200, data: { invites: [] } },
  ]);
  const api = client(fetchImpl);
  const mixed = await api.tenantInvites("t1");
  assert.equal(mixed.invites.length, 3);
  assert.deepEqual(mixed.invites.map(
    (i) => [i.id, i.source, i.accountId, i.identifier, i.anonymized]),
    [["i1", "account", "a2", null, false],
     ["i2", "identifier", null, "ghost@example.com", true],
     ["i3", "identifier", null, null, true]]);
  assert.equal(mixed.anonymizedCount, 2);
  assert.deepEqual(await api.tenantInvites("t1"),
    { invites: [], anonymizedCount: 0 });

  // Malformed stays malformed: wrong-typed accountId, duplicate
  // ids, missing revoke handle, unknown status.
  for (const invites of [
    [inviteRow("i1", { accountId: 42 })],
    // Leaking answer: identifier row carrying a real accountId.
    [inviteRow("i1", { source: "identifier",
      identifier: "x@example.com", accountId: "a2" })],
    [inviteRow("i1", { source: "account" })], // account without id
    [inviteRow("i1", { source: "carrier-pigeon", accountId: "a2" })],
    [inviteRow("i1", { source: "identifier", identifier: "has space" })],
    [inviteRow("i1", { source: "identifier", identifier: null }),
     inviteRow("i1", { source: "identifier", identifier: null })],
    [{ ...inviteRow("i1", { source: "identifier", identifier: null }),
      id: "" }],
    [inviteRow("i1", { source: "identifier", identifier: null,
      status: "maybe" })],
  ]) {
    const bad = client(fakeFetch([{ status: 200, data: { invites } }]).fetchImpl);
    await assert.rejects(bad.tenantInvites("t1"),
      (err) => err.kind === "bad_response");
  }
});

test("model SEC-37: anonymized upsert never wipes other anonymized rows", () => {
  const anon = (id) => ({ ...inviteRow(id), accountId: null, anonymized: true });
  const state = { ...MEMBERS_UNKNOWN, phase: "ready", tenantId: "t1",
    members: [], invites: [anon("i1"), anon("i2"),
      { ...inviteRow("i3"), accountId: "a9", anonymized: false }] };
  // A fresh anonymized invite joins; both older anonymized rows stand.
  const added = membersReducer(state,
    { type: "invite-upserted", invite: anon("i4") });
  assert.deepEqual(added.invites.map((i) => i.id),
    ["i1", "i2", "i3", "i4"]);
  // A named invite still supersedes that account's older row only.
  const superseded = membersReducer(state, { type: "invite-upserted",
    invite: { ...inviteRow("i5"), accountId: "a9", anonymized: false } });
  assert.deepEqual(superseded.invites.map((i) => i.id), ["i1", "i2", "i5"]);
  // Revoke by the anonymous handle removes exactly that row.
  const revoked = membersReducer(state,
    { type: "invite-removed", inviteId: "i1" });
  assert.deepEqual(revoked.invites.map((i) => i.id), ["i2", "i3"]);
});

test("screen SEC-37: anonymized row shows hidden-identity label bn/en, revoke kept, one toggle", () => {
  const state = { ...MEMBERS_UNKNOWN, phase: "ready", tenantId: "t1",
    myAccountId: "a1", myRole: "owner", members: [],
    invites: [
      { ...inviteRow("i1"), source: "account", accountId: "a2",
        identifier: null, anonymized: false },
      { ...inviteRow("i2"), source: "identifier", accountId: null,
        identifier: "ghost@example.com", anonymized: true },
      { ...inviteRow("i3"), source: "identifier", accountId: null,
        identifier: null, anonymized: true },
    ], invitesStale: true };
  for (const locale of ["bn", "en"]) {
    const screen = tenantMembersScreen(
      { locale, session: signedIn, membersState: state });
    assert.equal(screen.header.toggle.id, "language-toggle");
    assert.equal(screen.inviteItems.length, 3);
    assert.equal(screen.inviteItems[0].targetLabel, "a2");
    assert.equal(screen.inviteItems[0].anonymized, false);
    assert.equal(screen.inviteItems[1].accountId, null);
    assert.equal(screen.inviteItems[1].anonymized, true);
    // Typed identifier shown back; no account identity behind it.
    assert.equal(screen.inviteItems[1].targetLabel, "ghost@example.com");
    assert.match(screen.inviteItems[2].targetLabel,
      locale === "bn" ? /পরিচয় গোপন/ : /Identity hidden/);
    // Revoke works by invite id for the anonymized row too.
    assert.equal(screen.inviteItems[1].revokeAction.inviteId, "i2");
    assert.ok(screen.invitesAnonymousNote);
    assert.ok(screen.invitesStaleHint);
    // No identity leaks into the rendered model for row i2.
    assert.doesNotMatch(JSON.stringify(screen.inviteItems[1]), /a2/);
  }
});

const readinessOps = {
  ready: false,
  checks: {
    auth: { configured: true, ok: true },
    persistence: { mode: "in-memory", ok: false },
    terms: { ok: false, state: "placeholder", version: "v1",
      reason: "placeholder terms", nested: { drop: "me" } },
    modulesWired: { wired: ["identity", "tenant"], ok: true },
  },
};
const modulesOps = {
  summary: { discovered: 49, loaded: 49, notLoaded: 0,
    loadFailed: [], noEntry: [], wired: ["identity", "tenant"],
    wiredRoutes: 123 },
  modules: MODULE_SLUGS.map((name) => ({
    name, status: "loaded",
    wired: ["identity", "tenant"].includes(name),
    routes: name === "identity" ? 20 : 0, loadError: null })),
  pagination: { total: 49, limit: 100, offset: 0 },
};

test("client ops: 503 readiness is an answer, detail sanitized, ready/checks must agree", async () => {
  const { calls, fetchImpl } = fakeFetch([
    { status: 503, data: readinessOps },
    { status: 200, data: { ready: true, checks: {
      auth: { ok: true }, csrf: { ok: true } } } },
  ]);
  const api = client(fetchImpl);
  const notReady = await api.opsReadiness();
  assert.equal(notReady.ready, false);
  assert.equal(notReady.detailLevel, "ops");
  assert.deepEqual(notReady.checks.map((c) => [c.name, c.ok]),
    [["auth", true], ["persistence", false], ["terms", false],
     ["modulesWired", true]]);
  assert.equal(notReady.checks[1].detail.mode, "in-memory");
  assert.equal(notReady.checks[2].detail.nested, undefined); // dropped
  assert.deepEqual(notReady.checks[3].detail.wired, ["identity", "tenant"]);
  const ready = await api.opsReadiness();
  assert.equal(ready.ready, true);
  assert.equal(ready.detailLevel, "public"); // ok flags only
  assert.deepEqual(calls.map((c) => c.url.replace("http://127.0.0.1:9", "")),
    ["/health/ready", "/health/ready"]);

  // Contradictory or malformed answers are bad_response, and a
  // real server error (no data body) stays an http error.
  for (const data of [
    { ready: true, checks: { auth: { ok: false } } },
    { ready: false, checks: { auth: { ok: true } } },
    { ready: false, checks: {} },
    { ready: "no", checks: { auth: { ok: true } } },
    { ready: false, checks: { auth: { ok: "yes" } } },
  ]) {
    const bad = client(fakeFetch([{ status: 503, data }]).fetchImpl);
    await assert.rejects(bad.opsReadiness(),
      (err) => err.kind === "bad_response");
  }
  const errApi = client(fakeFetch(
    [{ status: 500, error: "INTERNAL" }]).fetchImpl);
  await assert.rejects(errApi.opsReadiness(),
    (err) => err.kind === "http" && err.status === 500);
});

test("client ops: module summary counts public vs name lists ops, malformed is bad_response", async () => {
  const pub = client(fakeFetch([{ status: 200, data: {
    summary: { discovered: 39, loaded: 30, notLoaded: 9,
      loadFailed: 1, noEntry: 0, wired: 2, wiredRoutes: 50 },
    modules: [{ name: "identity", status: "loaded", wired: true, routes: 20 }],
    pagination: { total: 1, limit: 100, offset: 0 } } }]).fetchImpl);
  const pubResult = await pub.modules();
  assert.equal(pubResult.summary.detailLevel, "public");
  assert.equal(pubResult.summary.wiredCount, 2);
  assert.equal(pubResult.summary.wiredNames, null); // withheld, not []
  assert.equal(pubResult.summary.loadFailedNames, null);

  const ops = client(fakeFetch(
    [{ status: 200, data: modulesOps }]).fetchImpl);
  const opsResult = await ops.modules();
  assert.equal(opsResult.total, 49);
  assert.equal(opsResult.summary.detailLevel, "ops");
  assert.deepEqual(opsResult.summary.wiredNames, ["identity", "tenant"]);
  assert.deepEqual(opsResult.summary.loadFailedNames, []);

  const bad = client(fakeFetch([{ status: 200, data: {
    summary: { discovered: "39" }, modules: [],
    pagination: { total: 0, limit: 100, offset: 0 } } }]).fetchImpl);
  await assert.rejects(bad.modules(), (err) => err.kind === "bad_response");
});

test("model ops: platform gate withholds health calls, partial failure stays partial", async () => {
  // No audit permission: forbidden, zero health calls.
  const calls = [];
  const memberApi = {
    platformPermissions: async () => {
      calls.push("permissions"); return { permissions: ["tenant.member.read"] };
    },
    opsReadiness: async () => { calls.push("ready"); throw new Error("x"); },
    modules: async () => { calls.push("modules"); throw new Error("x"); },
  };
  const forbidden = await loadOpsSummary(memberApi, OPS_SUMMARY_UNKNOWN);
  assert.equal(forbidden.state.phase, "forbidden");
  assert.equal(forbidden.state.readiness, null);
  assert.equal(forbidden.state.modules, null);
  assert.deepEqual(calls, ["permissions"]);
  assert.equal(canReadOpsSummary(["platform.audit.read"]), true);
  assert.equal(canReadOpsSummary([]), false);
  assert.equal(canReadOpsSummary(null), false);

  // Ops: both sections load; counts are counted, not claimed.
  const { fetchImpl } = fakeFetch([
    { status: 200, data: { permissions: ["platform.audit.read"] } },
    { status: 503, data: readinessOps },
    { status: 200, data: modulesOps },
  ]);
  const loaded = await loadOpsSummary(client(fetchImpl), OPS_SUMMARY_UNKNOWN);
  assert.equal(loaded.state.phase, "ready");
  assert.equal(loaded.error, null);
  const counts = opsSummaryCounts(loaded.state);
  assert.equal(counts.ready, false);
  assert.equal(counts.checksTotal, 4);
  assert.equal(counts.checksOk, 2);
  assert.deepEqual(counts.failedChecks, ["persistence", "terms"]);
  assert.equal(counts.modules.reportedTotal, 49);
  assert.equal(counts.modules.catalogTotal, 49); // incl. avatars, balance, platform, observability, backup, design, academic
  assert.deepEqual(counts.modules.wired, ["identity", "tenant"]);
  assert.equal(counts.modules.notWired.length, 47); // catalog 49 - wired 2
  assert.deepEqual(counts.modules.loadFailed, []);
  assert.deepEqual(counts.modules.notReported, []);
  assert.deepEqual(counts.modules.unknownNames, []);

  // Readiness transport failure: module section still stands.
  const partialApi = {
    platformPermissions: async () => ({ permissions: ["platform.audit.read"] }),
    opsReadiness: async () => { throw new ApiError({ kind: "network" }); },
    modules: async () => loaded.state.modules,
  };
  const partial = await loadOpsSummary(partialApi, OPS_SUMMARY_UNKNOWN);
  assert.equal(partial.state.phase, "ready");
  assert.equal(partial.state.readiness, null);
  assert.equal(partial.state.readinessError.kind, "network");
  assert.ok(partial.state.modules);
  assert.equal(opsSummaryCounts(partial.state).ready, null); // unknown

  // Permission read failure: error phase, nothing claimed.
  const downApi = {
    platformPermissions: async () => {
      throw new ApiError({ kind: "http", status: 401, code: "UNAUTHENTICATED" });
    },
  };
  const down = await loadOpsSummary(downApi, OPS_SUMMARY_UNKNOWN);
  assert.equal(down.state.phase, "error");
  assert.equal(down.state.readiness, null);
});

test("screen ops: forbidden shows nothing, not-ready names gates, bn/en one toggle, route guard", async () => {
  const { fetchImpl } = fakeFetch([
    { status: 200, data: { permissions: ["platform.audit.read"] } },
    { status: 503, data: readinessOps },
    { status: 200, data: modulesOps },
  ]);
  const loaded = await loadOpsSummary(client(fetchImpl), OPS_SUMMARY_UNKNOWN);
  for (const locale of ["bn", "en"]) {
    const screen = opsSummaryScreen(
      { locale, session: signedIn, opsSummaryState: loaded.state });
    assert.equal(screen.header.toggle.id, "language-toggle");
    assert.equal(screen.tabs.length, 5);
    assert.equal(screen.state, "ready");
    assert.equal(screen.readiness.ready, false);
    assert.match(screen.readiness.readyLabel,
      locale === "bn" ? /প্রস্তুত নয়/ : /not ready/);
    assert.deepEqual(screen.readiness.failedChecks,
      ["persistence", "terms"]);
    assert.equal(screen.readiness.checks.length, 4);
    assert.equal(screen.readiness.detailWithheldLabel, null);
    const wired = screen.modules.groups.find((g) => g.id === "ops.modulesWired");
    assert.equal(wired.count, 2);
    assert.deepEqual(wired.items.map((i) => i.slug), ["identity", "tenant"]);
    assert.equal(screen.modules.summary.detailLevel, "ops");
    assert.deepEqual(screen.modules.summary.wiredNames, ["identity", "tenant"]);
  }

  const forbidden = opsSummaryScreen({ locale: "bn", session: signedIn,
    opsSummaryState: { ...OPS_SUMMARY_UNKNOWN, phase: "forbidden",
      platformPermissions: [] } });
  assert.equal(forbidden.state, "forbidden");
  assert.equal(forbidden.readiness, null);
  assert.equal(forbidden.modules, null);
  assert.match(forbidden.emptyLabel, /অনুমতি নেই/);

  // Public-shape answer: detail withheld is stated, not hidden.
  const pubState = { ...OPS_SUMMARY_UNKNOWN, phase: "ready",
    platformPermissions: ["platform.audit.read"],
    readiness: { ready: false, detailLevel: "public",
      checks: [{ name: "persistence", ok: false, detail: {} }] } };
  const pub = opsSummaryScreen(
    { locale: "en", session: signedIn, opsSummaryState: pubState });
  assert.match(pub.readiness.detailWithheldLabel, /no gate detail/);
  assert.equal(pub.modules, null);

  // Profile entry only for audit holders; route guarded + deep link.
  const withOps = profileScreen({ locale: "en", session: signedIn,
    platformPermissions: ["platform.audit.read"] });
  assert.ok(withOps.actions.some((a) => a.id === "ops-summary"));
  const without = profileScreen({ locale: "en", session: signedIn,
    platformPermissions: [] });
  assert.ok(!without.actions.some((a) => a.id === "ops-summary"));
  assert.equal(guardRoute({ name: "ops-summary", params: {} },
    "signedOut").route.name, "login");
  assert.deepEqual(parseDeepLink("main://ops-summary"),
    { name: "ops-summary", params: {} });
  const { screen, redirectedFrom } = screenForRoute(
    { name: "ops-summary", params: {} },
    { locale: "bn", session: signedIn, opsSummaryState: loaded.state });
  assert.equal(redirectedFrom, null);
  assert.equal(screen.name, "ops-summary");
});

test("i18n parity: Wave 28 keys exist in bn and en, non-empty", () => {
  const keys = Object.keys(DICT.bn).filter((k) =>
    k.startsWith("ops.") || k === "member.inviteAnonymous"
    || k === "member.invitesAnonymousNote");
  assert.equal(keys.length, 33); // 31 ops.* + 2 member.*
  for (const key of keys) {
    assert.ok(DICT.bn[key]?.length > 0, `bn ${key}`);
    assert.ok(DICT.en[key]?.length > 0, `en ${key}`);
  }
  assert.deepEqual(Object.keys(DICT.bn).sort(), Object.keys(DICT.en).sort());
});
