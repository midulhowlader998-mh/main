/** Wave 24 Dev5: registration consent version from the server
 * (no literal fallback) + platform kill-switch model/screen.
 * Fake api/fetch only — real-server proof in real-api-e2e.test.js. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import {
  ApiError, KILL_SWITCH_SYSTEMS, createMobileApiClient,
} from "../src/api-client.js";
import {
  TERMS_UNKNOWN, loadTerms, submitRegistration, toggleTermsConsent,
} from "../src/terms.js";
import {
  KILL_SWITCH_UNKNOWN, loadKillSwitch, toggleKillSwitch,
} from "../src/kill-switch.js";
import {
  killSwitchScreen, profileScreen, registerScreen, screenForRoute,
} from "../src/screens.js";
import { guardRoute, parseDeepLink } from "../src/navigation.js";
import { MODULE_SLUGS } from "../src/modules.js";

const BASE = "https://api.example.com";
const signedIn = { status: "signedIn", accountId: "a1", emailVerified: true, tenantId: "t1", error: null };
const signedOut = { status: "signedOut", accountId: null, emailVerified: null, error: null };
const regInput = {
  email: "new@example.com", displayName: "New User", handle: "new_user",
  password: "correct-horse-9", dateOfBirth: "2000-01-15",
  termsAccepted: true, locale: "bn",
};

test("registration: consent version is the server's fresh answer, input spoof ignored", async () => {
  const calls = [];
  const api = {
    async currentTerms() {
      calls.push("terms");
      return { version: "v9-server", placeholder: false,
        consentKind: "terms-consent", contentRef: "terms/v9",
        contentHash: "sha256:v9", acceptedVersions: ["v9-server"] };
    },
    async register(values) {
      calls.push("register");
      assert.equal(values.termsVersion, "v9-server");
      assert.equal(values.termsAccepted, true);
      return { accepted: true, emailVerified: false,
        terms: { version: "v9-server", placeholder: false,
          consentKind: "terms-consent", contentHash: "sha256:v9" } };
    },
  };
  const done = await submitRegistration(api, TERMS_UNKNOWN,
    { ...regInput, termsVersion: "v1-spoof" });
  assert.equal(done.error, null);
  assert.equal(done.result.accepted, true);
  assert.equal(done.state.current.version, "v9-server");
  assert.equal(done.state.acceptanceStatus, "consent-submitted");
  assert.equal(done.state.current.consentKind, "terms-consent");
  assert.equal(done.state.acceptedConsentKind, "terms-consent");
  assert.equal(done.state.requiresReconsent, null); // until /terms/me
  assert.deepEqual(calls, ["terms", "register"]); // terms first, always
  assert.doesNotMatch(JSON.stringify(done.state), /correct-horse-9/);
});

test("registration: terms load failure is honest and register is never attempted", async () => {
  for (const failure of [
    new ApiError({ kind: "network" }),
    new ApiError({ kind: "http", status: 503, code: "MODULE_DISABLED",
      messageEn: "disabled", messageBn: "বন্ধ" }),
    new ApiError({ kind: "bad_response", status: 200 }),
  ]) {
    let registerCalls = 0;
    const api = {
      async currentTerms() { throw failure; },
      async register() { registerCalls++; return { accepted: true }; },
    };
    // Even a previously loaded version is dropped on reload failure.
    const stale = { ...TERMS_UNKNOWN,
      current: { version: "v-old", placeholder: true, contentRef: null },
      consentChecked: true };
    const done = await submitRegistration(api, stale, regInput);
    assert.equal(done.result, null);
    assert.equal(done.error, failure);
    assert.equal(done.state.current, null);
    assert.equal(done.state.consentChecked, false);
    assert.equal(done.fieldErrors.termsVersion, "err.termsVersion");
    assert.equal(registerCalls, 0);
  }
  // Unchecked consent: field error, no register call.
  let registerCalls = 0;
  const api = {
    async currentTerms() {
      return { version: "v9-server", placeholder: true,
        consentKind: "placeholder-consent", contentRef: null,
        contentHash: null, acceptedVersions: ["v9-server"] };
    },
    async register() { registerCalls++; },
  };
  const unchecked = await submitRegistration(api, TERMS_UNKNOWN,
    { ...regInput, termsAccepted: false });
  assert.equal(unchecked.fieldErrors.termsAccepted, "err.terms");
  assert.equal(registerCalls, 0);
  // loadTerms failure alone: current unknown, error surfaced.
  const loaded = await loadTerms(
    { currentTerms: async () => { throw new ApiError({ kind: "timeout" }); } },
    TERMS_UNKNOWN);
  assert.equal(loaded.state.current, null);
  assert.equal(loaded.error.kind, "timeout");
});

test("register screen: version unknown/error disables submit, ready shows server version", () => {
  const unknown = registerScreen({ locale: "bn", session: signedOut });
  assert.equal(unknown.header.toggle.id, "language-toggle");
  assert.equal(unknown.terms.state, "unknown");
  assert.equal(unknown.terms.version, null);
  assert.equal(unknown.submit.enabled, false);
  assert.equal(unknown.fields.find((f) => f.name === "termsAccepted").disabled, true);
  assert.ok(unknown.terms.retryLabel);

  const errored = registerScreen({ locale: "en", session: signedOut,
    termsState: { ...TERMS_UNKNOWN, error: new ApiError({ kind: "network" }) } });
  assert.equal(errored.terms.state, "error");
  assert.match(errored.terms.error, /Cannot reach/);
  assert.equal(errored.submit.enabled, false);

  const readyState = toggleTermsConsent({ ...TERMS_UNKNOWN,
    current: { version: "v9-server", placeholder: true,
      consentKind: "placeholder-consent", contentRef: null,
      contentHash: null } }, true);
  const ready = registerScreen({ locale: "bn", session: signedOut,
    termsState: readyState });
  assert.equal(ready.terms.state, "ready");
  assert.equal(ready.terms.version, "v9-server");
  assert.match(ready.terms.versionLabel, /v9-server/);
  assert.ok(ready.terms.placeholderNotice);
  assert.equal(ready.terms.consentKind, "placeholder-consent");
  assert.match(ready.terms.consentKindLabel, /placeholder-consent/);
  assert.equal(ready.submit.enabled, true);
  const consent = ready.fields.find((f) => f.name === "termsAccepted");
  assert.equal(consent.checked, true);
  assert.match(consent.label, /\(v9-server\)/);
});

const snapshot = (flags = { module: true, registration: true }) => ({
  flags, history: [],
});

test("kill-switch load: platform gate withholds snapshot, audit reads, toggle permission separate", async () => {
  let snapshotCalls = 0;
  const memberApi = {
    async platformPermissions() { return { permissions: [] }; },
    async killSwitchSnapshot() { snapshotCalls++; return snapshot(); },
  };
  const forbidden = await loadKillSwitch(memberApi, KILL_SWITCH_UNKNOWN, "identity");
  assert.equal(forbidden.state.phase, "forbidden");
  assert.equal(forbidden.state.snapshot, null);
  assert.equal(snapshotCalls, 0); // never called without audit permission

  const auditorApi = {
    async platformPermissions() { return { permissions: ["platform.audit.read"] }; },
    async killSwitchSnapshot(id) {
      assert.equal(id, "identity");
      return snapshot({ module: true, registration: false });
    },
  };
  const loaded = await loadKillSwitch(auditorApi, KILL_SWITCH_UNKNOWN, "identity");
  assert.equal(loaded.state.phase, "ready");
  assert.equal(loaded.state.snapshot.flags.registration, false);
  // Read-only: toggle refused locally, zero network.
  let toggleCalls = 0;
  const refused = await toggleKillSwitch(
    { toggleKillSwitch: async () => { toggleCalls++; } },
    loaded.state, { flag: "registration", enabled: true });
  assert.equal(refused.error.code, "err.killSwitchForbidden");
  assert.equal(toggleCalls, 0);
  // Unknown system: local refusal.
  const unknown = await loadKillSwitch(auditorApi, KILL_SWITCH_UNKNOWN, "nope");
  assert.equal(unknown.error.code, "err.killSwitchFlag");
});

test("kill-switch toggle: reason required to disable, success only after re-read", async () => {
  const calls = [];
  let flags = { module: true, registration: true };
  const api = {
    async platformPermissions() {
      return { permissions: ["platform.audit.read", "platform.kill_switch.toggle"] };
    },
    async killSwitchSnapshot() {
      calls.push("snapshot");
      return { flags: { ...flags }, history: [] };
    },
    async toggleKillSwitch(id, { flag, enabled, reason }) {
      calls.push("toggle");
      assert.equal(id, "identity");
      flags = { ...flags, [flag]: enabled };
      return { flag, value: enabled, by: "ops1", reason: reason ?? null,
        at: "2026-12-20T00:00:00Z" };
    },
  };
  const loaded = await loadKillSwitch(api, KILL_SWITCH_UNKNOWN, "identity");
  calls.length = 0;
  // Disabling without a reason: refused locally, zero network.
  const noReason = await toggleKillSwitch(api, loaded.state,
    { flag: "registration", enabled: false, reason: "  " });
  assert.equal(noReason.error.code, "err.killSwitchReason");
  assert.deepEqual(calls, []);
  // Unknown flag: refused locally.
  const badFlag = await toggleKillSwitch(api, loaded.state,
    { flag: "nope", enabled: false, reason: "x" });
  assert.equal(badFlag.error.code, "err.killSwitchFlag");
  assert.deepEqual(calls, []);
  // Disable with reason: POST then re-read proves the new state.
  const disabled = await toggleKillSwitch(api, loaded.state,
    { flag: "registration", enabled: false, reason: "incident" });
  assert.equal(disabled.error, null);
  assert.equal(disabled.state.snapshot.flags.registration, false);
  assert.equal(disabled.state.notice, "killSwitch.changedNotice");
  assert.deepEqual(calls, ["toggle", "snapshot"]);
  // Re-enable needs no reason.
  const enabled = await toggleKillSwitch(api, disabled.state,
    { flag: "registration", enabled: true });
  assert.equal(enabled.state.snapshot.flags.registration, true);
  // Re-read disagreeing with the POST is an error, never claimed.
  const lyingApi = {
    ...api,
    async toggleKillSwitch(id, { flag, enabled: value }) {
      return { flag, value, by: "ops1", reason: "x", at: "2026-12-20T00:00:00Z" };
    },
    async killSwitchSnapshot() { return snapshot(); }, // still enabled
  };
  const unproven = await toggleKillSwitch(lyingApi, enabled.state,
    { flag: "registration", enabled: false, reason: "incident" });
  assert.equal(unproven.error.kind, "bad_response");
  assert.equal(unproven.state.phase, "error");
  assert.equal(unproven.state.notice, null);
});

test("kill-switch client: catalog paths, enabled/value body fields, shape validation", async () => {
  const calls = [];
  const impl = async (url, opts) => {
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    calls.push({ url, method: opts.method, body });
    const data = url.endsWith("/auth/csrf") ? { csrfToken: "c1" }
      : opts.method === "GET"
        ? { flags: { module: true }, history: [
            { flag: "module", value: true, by: "ops1", reason: null,
              at: "2026-12-20T00:00:00Z" }] }
        : { flag: body.flag, value: body.enabled ?? body.value,
            by: "ops1", reason: body.reason ?? null,
            at: "2026-12-20T00:00:00Z" };
    return { ok: true, status: 200, json: async () => ({ data, requestId: "r" }) };
  };
  const api = createMobileApiClient({ base: BASE, fetchImpl: impl });
  assert.deepEqual((await api.killSwitchSnapshot("identity")).flags, { module: true });
  await api.toggleKillSwitch("identity",
    { flag: "registration", enabled: false, reason: "incident" });
  await api.toggleKillSwitch("files",
    { flag: "uploads", enabled: false, reason: "incident" });
  const posts = calls.filter((c) => c.method === "POST");
  assert.deepEqual(posts[0].body,
    { flag: "registration", enabled: false, reason: "incident" });
  assert.ok(posts[0].url.endsWith("/api/v1/identity/kill-switch"));
  // Infra modules take { flag, value } — the server's own contract.
  assert.deepEqual(posts[1].body,
    { flag: "uploads", value: false, reason: "incident" });
  assert.ok(posts[1].url.endsWith("/api/v1/files/kill-switch"));
  // Local refusals make zero network calls.
  const before = calls.length;
  await assert.rejects(api.toggleKillSwitch("identity",
    { flag: "registration", enabled: false }),
    (err) => err.code === "err.killSwitchReason");
  await assert.rejects(api.killSwitchSnapshot("search"),
    (err) => err.code === "err.killSwitchFlag");
  assert.equal(calls.length, before);
  // Malformed snapshot is bad_response, never rendered as enabled.
  const badApi = createMobileApiClient({ base: BASE,
    fetchImpl: async () => ({ ok: true, status: 200,
      json: async () => ({ data: { flags: { module: "yes" }, history: [] } }) }) });
  await assert.rejects(badApi.killSwitchSnapshot("identity"),
    (err) => err.kind === "bad_response");
});

test("kill-switch screen: forbidden shows nothing, read-only vs toggle, one toggle, route guard", () => {
  const forbidden = killSwitchScreen({ locale: "bn", session: signedIn,
    killSwitchState: { ...KILL_SWITCH_UNKNOWN, phase: "forbidden",
      systemId: "identity", platformPermissions: [] } });
  assert.equal(forbidden.header.toggle.id, "language-toggle");
  assert.equal(forbidden.state, "forbidden");
  assert.deepEqual(forbidden.flags, []);
  assert.match(forbidden.emptyLabel, /অনুমতি নেই/);
  assert.equal(forbidden.systems.length, KILL_SWITCH_SYSTEMS.length);

  const readOnly = killSwitchScreen({ locale: "en", session: signedIn,
    killSwitchState: { ...KILL_SWITCH_UNKNOWN, phase: "ready",
      systemId: "identity", platformPermissions: ["platform.audit.read"],
      snapshot: { flags: { module: true, registration: false }, history: [
        { flag: "registration", value: false, by: "ops1",
          reason: "incident", at: "2026-12-20T00:00:00Z" }] } } });
  assert.deepEqual(readOnly.flags.map((f) => f.statusLabel),
    ["Enabled", "Disabled"]);
  assert.ok(readOnly.flags.every((f) => f.toggleAction === null));
  assert.ok(readOnly.readOnlyLabel);
  assert.equal(readOnly.history[0].reason, "incident");

  const ops = killSwitchScreen({ locale: "bn", session: signedIn,
    killSwitchState: { ...KILL_SWITCH_UNKNOWN, phase: "ready",
      systemId: "identity",
      platformPermissions: ["platform.audit.read", "platform.kill_switch.toggle"],
      snapshot: { flags: { module: true, registration: false }, history: [] } } });
  assert.equal(ops.flags[0].toggleAction.nextEnabled, false);
  assert.equal(ops.flags[0].toggleAction.reasonRequired, true);
  assert.equal(ops.flags[0].toggleAction.reasonField.value, "");
  assert.equal(ops.flags[1].toggleAction.nextEnabled, true);
  assert.equal(ops.flags[1].toggleAction.reasonRequired, false);
  assert.ok(ops.historyEmptyLabel);

  // Profile offers the entry only with the audit permission.
  assert.ok(!profileScreen({ locale: "en", session: signedIn })
    .actions.some((a) => a.id === "kill-switch"));
  assert.ok(profileScreen({ locale: "en", session: signedIn,
    platformPermissions: ["platform.audit.read"] })
    .actions.some((a) => a.id === "kill-switch"));
  assert.equal(guardRoute({ name: "kill-switch" }, "signedOut")
    .redirectedFrom.name, "kill-switch");
  assert.equal(parseDeepLink("main://kill-switch").name, "kill-switch");
  const routed = screenForRoute({ name: "kill-switch" },
    { locale: "bn", session: signedIn, killSwitchState: KILL_SWITCH_UNKNOWN });
  assert.equal(routed.screen.name, "kill-switch");
});

test("kill-switch catalog: 15 systems, module slugs, server prefixes present (no drift)", async () => {
  assert.equal(KILL_SWITCH_SYSTEMS.length, 15);
  assert.deepEqual(KILL_SWITCH_SYSTEMS.filter((s) => s.bodyField === "value")
    .map((s) => s.id), ["files", "audit", "domains", "language"]);
  for (const system of KILL_SWITCH_SYSTEMS) {
    assert.ok(MODULE_SLUGS.includes(system.id), system.id);
    assert.ok(system.path.endsWith("/kill-switch"), system.path);
  }
  // Every catalog prefix must exist in the server wiring/routes.
  const here = fileURLToPath(new URL(".", import.meta.url));
  const serverDir = join(here, "..", "..", "api", "src", "server");
  const files = (await readdir(serverDir)).filter((f) => f.endsWith(".js"));
  let sources = "";
  for (const f of files) sources += await readFile(join(serverDir, f), "utf8");
  sources += await readFile(join(here, "..", "..", "api", "src",
    "modules", "identity", "routes.ts"), "utf8");
  sources += await readFile(join(here, "..", "..", "api", "src",
    "modules", "tenant", "routes.ts"), "utf8");
  for (const system of KILL_SWITCH_SYSTEMS) {
    const prefix = system.path.replace(/\/kill-switch$/, "");
    assert.ok(sources.includes(`"${prefix}"`)
      || sources.includes(`"${system.path}"`), `${system.id}: ${prefix}`);
  }
  // Infra body contract drift guard.
  assert.match(sources, /ctx\.body\.value/);
});
