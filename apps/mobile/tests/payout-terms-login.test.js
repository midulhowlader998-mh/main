/** Wave 23/26 Dev5: payout destination model, terms model
 * (consentKind/requiresReconsent verbatim), MFA login
 * challenge model. Fake fetch / fake api only — the real-server
 * proof lives in real-api-e2e.test.js. */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ApiError, createMobileApiClient, parseLoginResult,
  validateLoginChallenge, validatePayoutDestination, validatePayoutRequest,
} from "../src/api-client.js";
import {
  PAYOUT_UNKNOWN, canOpsReviewDestination, disablePayoutDestination,
  dismissStepUpPrompt, loadPayoutDestinations, registerPayoutDestination,
  rejectPayoutDestination, requestPayout, submitPayoutStepUp,
  verifyPayoutDestination,
} from "../src/payout.js";
import {
  TERMS_UNKNOWN, acceptCurrentTerms, acceptanceFromServer,
  hasAcceptedCurrentTerms, loadTerms, markConsentSubmitted,
  termsConsentPayload, toggleTermsConsent,
} from "../src/terms.js";
import {
  LOGIN_UNKNOWN, cancelLoginChallenge, submitLogin, submitLoginChallenge,
} from "../src/security.js";
import {
  loginMfaScreen, payoutDestinationsScreen, screenForRoute, termsScreen,
} from "../src/screens.js";
import { guardRoute, parseDeepLink } from "../src/navigation.js";
import { DICT } from "../src/i18n.js";

const BASE = "https://api.example.com";
const signedIn = { status: "signedIn", accountId: "a1", emailVerified: true, tenantId: "t1", error: null };
const dest = (over = {}) => ({
  id: "dst_1", destinationRef: "bank:****7777", label: "Main bank",
  last4: "7777", status: "pending_verification", ownerAccountId: "a1",
  verificationRef: null, rejectionReason: null,
  createdAt: "2026-12-20T00:00:00Z", updatedAt: "2026-12-20T00:00:00Z",
  ...over,
});
function fakeFetch(handler) {
  const calls = [];
  const impl = async (url, opts) => {
    calls.push({ url, opts, body: opts.body ? JSON.parse(opts.body) : undefined });
    const { status, body } = await handler(url, opts);
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  return { impl, calls };
}
const ok = (data, status = 200) => ({ status, body: { data, requestId: "r1" } });
const fail = (status, code) => ({
  status, body: { error: { code, message: { en: code, bn: code } }, requestId: "r2" },
});

test("payout endpoints: exact paths, allowlist bodies, no tenantId/verified claim", async () => {
  const { impl, calls } = fakeFetch(async (url, opts) => {
    if (url.endsWith("/auth/csrf")) return ok({ csrfToken: "csrf-1", required: true });
    if (url.endsWith("/payout-destinations") && opts.method === "GET") {
      return ok({ destinations: [dest()] });
    }
    if (url.endsWith("/payout-destinations")) return ok(dest(), 201);
    if (url.endsWith("/verify")) return ok(dest({ status: "verified", verificationRef: "ev-1" }));
    if (url.endsWith("/reject")) return ok(dest({ status: "rejected", rejectionReason: "no match" }));
    if (url.endsWith("/disable")) return ok(dest({ status: "disabled" }));
    if (url.endsWith("/wallet/account")) {
      return ok({ id: "wal_1", status: "pending_provider", currency: "BDT", kycTier: 0 }, 201);
    }
    if (url.endsWith("/wallet/payouts")) {
      return ok({ id: "pay_1", status: "requested", amountMinor: 1000,
        currency: "BDT", destinationRef: "bank:****7777" }, 201);
    }
    if (url.includes("/rbac/me/effective")) {
      return ok({ userId: "a1", scope: "platform", permissions: ["platform.wallet.operate"] });
    }
    throw new Error(`unexpected ${url}`);
  });
  const api = createMobileApiClient({ base: BASE, fetchImpl: impl });
  assert.equal((await api.payoutDestinations()).destinations[0].status, "pending_verification");
  const registered = await api.registerPayoutDestination({
    destinationRef: "bank:****7777", label: "Main bank", last4: "7777",
    tenantId: "spoof", status: "verified", verified: true });
  assert.equal(registered.status, "pending_verification"); // server word only
  assert.equal((await api.verifyPayoutDestination("dst_1", "ev-1")).status, "verified");
  assert.equal((await api.rejectPayoutDestination("dst_1", "no match")).status, "rejected");
  assert.equal((await api.disablePayoutDestination("dst_1")).status, "disabled");
  assert.equal((await api.walletOpen("BDT")).status, "pending_provider");
  assert.equal((await api.requestPayout({ walletId: "wal_1", amountMinor: 1000,
    destinationRef: "bank:****7777", idempotencyKey: "pay-key-1234" })).status, "requested");
  assert.deepEqual((await api.platformPermissions()).permissions,
    ["platform.wallet.operate"]);

  const writes = calls.filter((c) => c.opts.method === "POST");
  const registerBody = writes.find((c) => c.url.endsWith("/payout-destinations")).body;
  assert.deepEqual(Object.keys(registerBody).sort(),
    ["destinationRef", "label", "last4"]);
  assert.ok(writes.every((c) => !("tenantId" in (c.body ?? {}))));
  assert.ok(writes.every((c) => c.opts.headers["x-csrf-token"] === "csrf-1"));
});

test("payout shape validation: invented status / malformed list is bad_response", async () => {
  const answers = [
    (api) => api.payoutDestinations(),
    (api) => api.registerPayoutDestination({ destinationRef: "bank:****7777" }),
    (api) => api.disablePayoutDestination("dst_1"),
    (api) => api.walletOpen("BDT"),
    (api) => api.requestPayout({ walletId: "w", amountMinor: 1,
      destinationRef: "bank:****7777", idempotencyKey: "k-12345678" }),
    (api) => api.platformPermissions(),
  ];
  for (const call of answers) {
    const { impl } = fakeFetch(async (url) =>
      url.endsWith("/auth/csrf") ? ok({ csrfToken: "c" }) : ok({ nope: true }));
    const api = createMobileApiClient({ base: BASE, fetchImpl: impl });
    await assert.rejects(call(api),
      (err) => err instanceof ApiError && err.kind === "bad_response");
  }
  const { impl } = fakeFetch(async () =>
    ok({ destinations: [dest({ status: "verified-ish" })] }));
  const api = createMobileApiClient({ base: BASE, fetchImpl: impl });
  await assert.rejects(api.payoutDestinations(), (err) => err.kind === "bad_response");
});

test("register flow: STEP_UP_REQUIRED prompt holds input, proof retries once, lands pending", async () => {
  let attempts = 0;
  const api = {
    async registerPayoutDestination(input) {
      attempts++;
      if (attempts === 1) {
        throw new ApiError({ kind: "http", status: 403, code: "STEP_UP_REQUIRED",
          messageEn: "step up", messageBn: "যাচাই করুন" });
      }
      return dest({ destinationRef: input.destinationRef });
    },
    async stepUp(proof) {
      assert.deepEqual(Object.keys(proof), ["password"]);
      return { stepUpVerifiedAt: "2026-12-20T00:00:00Z", method: "password" };
    },
  };
  const input = { destinationRef: "bank:****7777", label: "Main", last4: "7777" };
  const first = await registerPayoutDestination(api, PAYOUT_UNKNOWN, input);
  assert.equal(first.state.phase, "step-up-required");
  assert.deepEqual(first.state.pendingAction, { kind: "register", input });
  assert.equal(first.destination, null);
  // No password/code anywhere in state.
  assert.doesNotMatch(JSON.stringify(first.state), /password/i);

  const done = await submitPayoutStepUp(api, first.state, { password: "secret-pw-1" });
  assert.equal(done.error, null);
  assert.equal(done.state.phase, "ready");
  assert.equal(done.destination.status, "pending_verification");
  assert.equal(done.state.destinations.length, 1);
  assert.equal(done.state.pendingAction, null);
  assert.doesNotMatch(JSON.stringify(done.state), /secret-pw-1/);
  assert.equal(attempts, 2);

  // Dismissing the prompt drops the held input, claims nothing.
  const again = await registerPayoutDestination(
    { registerPayoutDestination: async () => {
      throw new ApiError({ kind: "http", status: 403, code: "STEP_UP_REQUIRED" });
    } }, PAYOUT_UNKNOWN, input);
  const dismissed = dismissStepUpPrompt(again.state);
  assert.equal(dismissed.phase, "ready");
  assert.equal(dismissed.pendingAction, null);
});

test("payout flow: unverified refusal is the result; requested is never paid", async () => {
  const refusing = {
    async requestPayout() {
      throw new ApiError({ kind: "http", status: 403,
        code: "DESTINATION_NOT_VERIFIED",
        messageEn: "not verified", messageBn: "যাচাই হয়নি" });
    },
  };
  const refused = await requestPayout(refusing, PAYOUT_UNKNOWN,
    { walletId: "wal_1", amountMinor: 1000, destinationRef: "bank:****7777",
      idempotencyKey: "pay-key-1234" });
  assert.equal(refused.state.phase, "error");
  assert.equal(refused.error.code, "DESTINATION_NOT_VERIFIED");
  assert.equal(refused.state.lastPayout, null);

  const okApi = { async requestPayout(input) {
    return { id: "pay_1", status: "requested", amountMinor: input.amountMinor,
      currency: "BDT", destinationRef: input.destinationRef, failureReason: null };
  } };
  const done = await requestPayout(okApi, PAYOUT_UNKNOWN,
    { walletId: "wal_1", amountMinor: 1000, destinationRef: "bank:****7777",
      idempotencyKey: "pay-key-1234" });
  assert.equal(done.state.lastPayout.status, "requested");
  assert.equal(done.state.notice, "payout.requested");
});

test("ops review: own destination and missing permission refused locally, zero network", async () => {
  let network = 0;
  const api = {
    async verifyPayoutDestination() { network++; return dest({ status: "verified" }); },
    async rejectPayoutDestination() { network++; return dest({ status: "rejected" }); },
    async disablePayoutDestination() { network++; return dest({ status: "disabled" }); },
  };
  const opsState = { ...PAYOUT_UNKNOWN, phase: "ready",
    destinations: [dest()], platformPermissions: ["platform.wallet.operate"] };
  // Own destination: never, even with the ops permission.
  assert.equal(canOpsReviewDestination(dest(), "a1", opsState.platformPermissions), false);
  const own = await verifyPayoutDestination(api, opsState, dest(), "a1", "ev-1");
  assert.equal(own.error.code, "err.cannotVerifyOwn");
  assert.equal(network, 0);
  // Someone else's, but no permission known: also refused locally.
  const noPerm = { ...opsState, platformPermissions: null };
  const other = dest({ ownerAccountId: "a2" });
  assert.equal(canOpsReviewDestination(other, "a1", null), false);
  assert.equal((await rejectPayoutDestination(api, noPerm, other, "a1", "x")).error.code,
    "err.cannotVerifyOwn");
  assert.equal(network, 0);
  // Someone else's pending + permission: goes to the server.
  assert.equal(canOpsReviewDestination(other, "a1", opsState.platformPermissions), true);
  const verified = await verifyPayoutDestination(api, opsState, other, "a1", "ev-1");
  assert.equal(verified.destination.status, "verified");
  assert.equal(network, 1);
  // Non-pending is not reviewable.
  assert.equal(canOpsReviewDestination(
    dest({ ownerAccountId: "a2", status: "verified" }), "a1",
    opsState.platformPermissions), false);
  // Disable is the owner's action and reflects the server answer.
  const disabled = await disablePayoutDestination(api, opsState, "dst_1");
  assert.equal(disabled.destination.status, "disabled");
  assert.equal(disabled.state.destinations[0].status, "disabled");
});

test("load: tenant-less is zero-network no-tenant; permissions failure keeps the list", async () => {
  let network = 0;
  const api = {
    async payoutDestinations() { network++; return { destinations: [dest()] }; },
    async platformPermissions() {
      network++;
      throw new ApiError({ kind: "http", status: 403, code: "FORBIDDEN",
        messageEn: "no", messageBn: "না" });
    },
  };
  const noTenant = await loadPayoutDestinations(api, PAYOUT_UNKNOWN, null);
  assert.equal(noTenant.state.phase, "no-tenant");
  assert.equal(network, 0);
  const loaded = await loadPayoutDestinations(api, PAYOUT_UNKNOWN, "t1");
  assert.equal(loaded.state.phase, "ready");
  assert.equal(loaded.state.destinations.length, 1);
  assert.equal(loaded.state.platformPermissions, null); // unknown, ops hidden
  assert.ok(loaded.state.permissionsError);
});

test("payout screen: honest statuses, ops only for others, step-up prompt, one toggle", () => {
  const state = { ...PAYOUT_UNKNOWN, phase: "ready",
    platformPermissions: ["platform.wallet.operate"],
    destinations: [
      dest(),
      dest({ id: "dst_2", destinationRef: "bank:****8888", ownerAccountId: "a2",
        status: "verified", label: null }),
      dest({ id: "dst_3", destinationRef: "bank:****9999", ownerAccountId: "a2",
        status: "rejected", rejectionReason: "name mismatch" }),
      dest({ id: "dst_4", destinationRef: "bank:****0000", status: "disabled" }),
    ] };
  const bn = payoutDestinationsScreen({ locale: "bn", session: signedIn,
    payoutState: state, tenantId: "t1" });
  assert.equal(bn.header.toggle.id, "language-toggle");
  assert.equal(bn.tabs.length, 5);
  assert.deepEqual(bn.destinations.map((d) => d.statusLabel),
    ["যাচাইয়ের অপেক্ষায়", "যাচাইকৃত", "প্রত্যাখ্যাত", "বন্ধ করা"]);
  assert.deepEqual(bn.destinations.map((d) => d.usableForPayout),
    [false, true, false, false]);
  // Own pending: no ops actions. Others' pending would have them;
  // verified/rejected/disabled never do. Disabled has no disable.
  assert.ok(bn.destinations.every((d) => d.verifyAction === null));
  assert.equal(bn.destinations[3].disableAction, null);
  assert.equal(bn.destinations[2].rejectionReason, "name mismatch");
  assert.ok(bn.register.fields.every((f) => f.value === ""));

  const prompt = payoutDestinationsScreen({ locale: "en", session: signedIn,
    tenantId: "t1", stepUpMethod: "password",
    payoutState: { ...state, phase: "step-up-required",
      pendingAction: { kind: "register", input: { destinationRef: "bank:****7777" } },
      error: new ApiError({ kind: "http", status: 403, code: "STEP_UP_REQUIRED",
        messageEn: "step up", messageBn: "যাচাই" }) } });
  assert.equal(prompt.stepUpPrompt.pendingKind, "register");
  assert.equal(prompt.stepUpPrompt.field.name, "password");
  assert.equal(prompt.stepUpPrompt.field.secure, true);
  assert.equal(prompt.stepUpPrompt.field.value, "");
  assert.equal(prompt.error, null); // prompt carries it, not a dead error

  const noTenant = payoutDestinationsScreen({ locale: "bn", session: signedIn,
    payoutState: PAYOUT_UNKNOWN, tenantId: null });
  assert.equal(noTenant.state, "no-tenant");
  assert.equal(noTenant.action.route.name, "tenants");
});

test("validators: masked ref only, raw account number refused, amount rules", () => {
  assert.deepEqual(validatePayoutDestination(
    { destinationRef: "bank:****7777", label: "Main", last4: "7777" }).errors, {});
  assert.equal(validatePayoutDestination({ destinationRef: "" })
    .errors.destinationRef, "err.destinationRef");
  assert.equal(validatePayoutDestination({ destinationRef: "1234567890123" })
    .errors.destinationRef, "err.destinationRefRaw");
  assert.equal(validatePayoutDestination(
    { destinationRef: "bank:****7777", last4: "77a" }).errors.last4, "err.last4");
  assert.deepEqual(validatePayoutRequest(
    { walletId: "wal_1", amountMinor: 100, destinationRef: "bank:****7777" }).errors, {});
  assert.equal(validatePayoutRequest(
    { walletId: "wal_1", amountMinor: 0, destinationRef: "x" })
    .errors.amountMinor, "err.amountMinor");
  assert.equal(validatePayoutRequest(
    { walletId: "", amountMinor: 1.5, destinationRef: "x" }).errors.walletId,
    "err.walletId");
});

test("terms: version only from server, consent payload, acceptance never assumed", () => {
  // No literal fallback: current is unknown until the server answers.
  assert.equal(TERMS_UNKNOWN.current, null);
  assert.equal(TERMS_UNKNOWN.acceptanceStatus, "unknown");
  assert.equal(hasAcceptedCurrentTerms(TERMS_UNKNOWN), false);
  // Checked consent without a server version still yields no payload.
  assert.deepEqual(termsConsentPayload(toggleTermsConsent(TERMS_UNKNOWN, true)),
    { payload: null, errorKey: "err.termsVersion" });
  const loaded = acceptanceFromServer(TERMS_UNKNOWN,
    { version: "v1", placeholder: true, consentKind: "placeholder-consent",
      contentRef: null, contentHash: null, acceptedVersions: ["v1"] });
  assert.deepEqual(loaded.current,
    { version: "v1", placeholder: true, consentKind: "placeholder-consent",
      contentRef: null, contentHash: null });
  assert.equal(loaded.requiresReconsent, null); // not reported, not derived
  // Unchecked consent yields no payload.
  assert.deepEqual(termsConsentPayload(loaded),
    { payload: null, errorKey: "err.terms" });
  const checked = toggleTermsConsent(loaded, true);
  assert.deepEqual(termsConsentPayload(checked).payload,
    { termsAccepted: true, termsVersion: "v1" });
  // Submitted with registration is not server-confirmed acceptance.
  const submitted = markConsentSubmitted(checked);
  assert.equal(submitted.acceptanceStatus, "consent-submitted");
  assert.equal(hasAcceptedCurrentTerms(submitted), false);
  // Server reporting nothing recognizable = not-reported.
  assert.equal(acceptanceFromServer(TERMS_UNKNOWN, { accountId: "a1" })
    .acceptanceStatus, "not-reported");
  assert.equal(acceptanceFromServer(TERMS_UNKNOWN, null).acceptanceStatus,
    "not-reported");
  // Current-version answer alone does not invent acceptance.
  const currentOnly = acceptanceFromServer(TERMS_UNKNOWN,
    { version: "v1", placeholder: true, consentKind: "placeholder-consent",
      contentRef: null, contentHash: null, acceptedVersions: ["v1"] });
  assert.equal(currentOnly.current.version, "v1");
  assert.equal(currentOnly.acceptanceStatus, "unknown");
  // Server-reported acceptance is read exactly (terms/me shape).
  const current = acceptanceFromServer(TERMS_UNKNOWN,
    { currentVersion: "v1", placeholder: true,
      consentKind: "placeholder-consent", contentRef: null,
      contentHash: null, acceptedVersions: ["v1"],
      acceptedVersion: "v1", acceptedPlaceholder: true,
      acceptedConsentKind: "placeholder-consent",
      hasAcceptedCurrent: true, requiresReconsent: false });
  assert.equal(current.acceptanceStatus, "accepted-current");
  assert.equal(current.acceptedConsentKind, "placeholder-consent");
  assert.equal(current.requiresReconsent, false);
  assert.equal(hasAcceptedCurrentTerms(current), true);
  const older = acceptanceFromServer(TERMS_UNKNOWN,
    { currentVersion: "v2", placeholder: false,
      consentKind: "terms-consent", contentRef: "terms/v2",
      contentHash: "sha256:abc", acceptedVersions: ["v2"],
      acceptedVersion: "v1", acceptedPlaceholder: true,
      acceptedConsentKind: "placeholder-consent",
      hasAcceptedCurrent: false, requiresReconsent: true });
  assert.equal(older.acceptanceStatus, "accepted-older");
  assert.equal(older.current.placeholder, false);
  assert.equal(older.current.consentKind, "terms-consent");
  assert.equal(older.acceptedConsentKind, "placeholder-consent");
  assert.equal(older.requiresReconsent, true);
  assert.equal(hasAcceptedCurrentTerms(older), false);
  // Same version string, placeholder consent, real terms now
  // current: SEC-36 reconsent, never accepted-current/older.
  const reconsent = acceptanceFromServer(TERMS_UNKNOWN,
    { currentVersion: "v1", placeholder: false,
      consentKind: "terms-consent", contentRef: "terms/v1",
      contentHash: "sha256:def", acceptedVersions: ["v1"],
      acceptedVersion: "v1", acceptedPlaceholder: true,
      acceptedConsentKind: "placeholder-consent",
      hasAcceptedCurrent: false, requiresReconsent: true });
  assert.equal(reconsent.acceptanceStatus, "reconsent-required");
  assert.equal(hasAcceptedCurrentTerms(reconsent), false);
  const none = acceptanceFromServer(TERMS_UNKNOWN,
    { currentVersion: "v1", placeholder: true,
      consentKind: "placeholder-consent", contentRef: null,
      contentHash: null, acceptedVersions: ["v1"],
      acceptedVersion: null, acceptedPlaceholder: null,
      acceptedConsentKind: null,
      hasAcceptedCurrent: false, requiresReconsent: true });
  assert.equal(none.acceptanceStatus, "not-accepted");
  assert.equal(none.acceptedConsentKind, null);
  assert.equal(none.requiresReconsent, true);
  // Contradictions are not rendered: kind/placeholder mismatch and
  // reconsent/hasAcceptedCurrent agreeing are not-reported.
  for (const bad of [
    { version: "v1", placeholder: true, consentKind: "terms-consent",
      contentRef: null, contentHash: null },
    { currentVersion: "v1", placeholder: true,
      consentKind: "placeholder-consent", contentRef: null,
      contentHash: null, acceptedVersion: "v1",
      acceptedPlaceholder: true,
      acceptedConsentKind: "placeholder-consent",
      hasAcceptedCurrent: true, requiresReconsent: true },
    { currentVersion: "v1", placeholder: false,
      consentKind: "terms-consent", contentRef: "terms/v1",
      contentHash: null, acceptedVersion: null,
      acceptedPlaceholder: null,
      acceptedConsentKind: "terms-consent",
      hasAcceptedCurrent: false, requiresReconsent: true },
  ]) {
    assert.equal(acceptanceFromServer(TERMS_UNKNOWN, bad).acceptanceStatus,
      "not-reported", JSON.stringify(bad));
  }
  // placeholder is the server boolean verbatim: real terms with
  // no contentRef stay placeholder:false, never inferred true.
  const realNoRef = acceptanceFromServer(TERMS_UNKNOWN,
    { version: "v3", placeholder: false, consentKind: "terms-consent",
      contentRef: null, contentHash: "sha256:ghi",
      acceptedVersions: ["v3"] });
  assert.equal(realNoRef.current.placeholder, false);
  assert.equal(realNoRef.current.consentKind, "terms-consent");
});

test("terms screen: placeholder stated, no legal text, consent checkbox, one toggle", () => {
  const unknown = termsScreen({ locale: "bn", session: signedIn,
    termsState: TERMS_UNKNOWN });
  assert.equal(unknown.currentVersion, null); // never a guessed version
  assert.match(unknown.currentVersionLabel, /জানা যায়নি/);
  assert.equal(unknown.acceptSubmit.enabled, false);
  const bn = termsScreen({ locale: "bn", session: signedIn,
    termsState: { ...acceptanceFromServer(TERMS_UNKNOWN,
        { version: "v1", placeholder: true,
          consentKind: "placeholder-consent", contentRef: null,
          contentHash: null }),
      acceptanceStatus: "not-reported" } });
  assert.equal(bn.header.toggle.id, "language-toggle");
  assert.equal(bn.currentVersion, "v1");
  assert.equal(bn.placeholder, true);
  assert.match(bn.placeholderNotice, /placeholder/);
  assert.equal(bn.consentKind, "placeholder-consent");
  assert.match(bn.consentKindLabel, /placeholder-consent/);
  assert.equal(bn.requiresReconsent, null); // unknown, not claimed
  assert.equal(bn.reconsentNotice, null);
  assert.equal(bn.legalText, null);
  assert.match(bn.acceptanceLabel, /ধরে নেওয়া হচ্ছে না/);
  assert.equal(bn.consent.checked, false);
  const en = termsScreen({ locale: "en", session: signedIn,
    termsState: toggleTermsConsent(
      { ...acceptanceFromServer(TERMS_UNKNOWN,
          { version: "v1", placeholder: true,
            consentKind: "placeholder-consent", contentRef: null,
            contentHash: null }),
        acceptanceStatus: "accepted-current", acceptedVersion: "v1",
        acceptedPlaceholder: true,
        acceptedConsentKind: "placeholder-consent",
        hasAcceptedCurrent: true, requiresReconsent: false }, true) });
  assert.match(en.acceptanceLabel, /reported by the server/);
  assert.equal(en.acceptedConsentKind, "placeholder-consent");
  assert.match(en.acceptedConsentKindLabel, /Placeholder consent/);
  assert.equal(en.requiresReconsent, false);
  assert.equal(en.reconsentNotice, null);
  assert.equal(en.consent.checked, true);
  assert.match(en.consent.label, /\(v1\)/);
});

test("terms flow: load current+status, accept posts then re-reads server record", async () => {
  const calls = [];
  const api = {
    async currentTerms() {
      calls.push("current");
      return { version: "v1", placeholder: true,
        consentKind: "placeholder-consent", contentRef: null,
        contentHash: null, acceptedVersions: ["v1"] };
    },
    async termsStatus() {
      calls.push("status");
      const done = calls.includes("accept");
      return { currentVersion: "v1", placeholder: true,
        consentKind: "placeholder-consent", contentRef: null,
        contentHash: null, acceptedVersions: ["v1"],
        acceptedVersion: done ? "v1" : null,
        acceptedPlaceholder: done ? true : null,
        acceptedConsentKind: done ? "placeholder-consent" : null,
        hasAcceptedCurrent: done, requiresReconsent: !done };
    },
    async acceptTerms(version) {
      calls.push("accept");
      assert.equal(version, "v1");
      return { accepted: true, version, placeholder: true,
        consentKind: "placeholder-consent", contentHash: null,
        hasAcceptedCurrent: true };
    },
  };
  const loaded = await loadTerms(api, TERMS_UNKNOWN, { signedIn: true });
  assert.equal(loaded.error, null);
  assert.equal(loaded.state.acceptanceStatus, "not-accepted");
  assert.equal(loaded.state.current.placeholder, true);
  assert.equal(loaded.state.current.consentKind, "placeholder-consent");
  assert.equal(loaded.state.requiresReconsent, true);
  // Unchecked consent cannot accept, zero network.
  const refused = await acceptCurrentTerms(api, loaded.state);
  assert.equal(refused.error.code, "err.terms");
  assert.ok(!calls.includes("accept"));
  const accepted = await acceptCurrentTerms(
    api, toggleTermsConsent(loaded.state, true));
  assert.equal(accepted.error, null);
  assert.equal(accepted.state.acceptanceStatus, "accepted-current");
  assert.equal(accepted.state.acceptedConsentKind, "placeholder-consent");
  assert.equal(accepted.state.requiresReconsent, false);
  assert.equal(accepted.result.consentKind, "placeholder-consent");
  assert.equal(hasAcceptedCurrentTerms(accepted.state), true);
  assert.deepEqual(calls, ["current", "status", "accept", "status"]);

  // A malformed fresh answer never lets a stale version ride
  // through: current drops to unknown with a bad_response.
  const stale = await loadTerms({
    currentTerms: async () => ({ version: "v2", placeholder: true,
      consentKind: "terms-consent", contentRef: null,
      contentHash: null, acceptedVersions: ["v2"] }),
  }, accepted.state);
  assert.equal(stale.error.kind, "bad_response");
  assert.equal(stale.state.current, null);
});

test("terms client: consentKind/requiresReconsent verbatim, malformed is bad_response", async () => {
  const current = { version: "v1", placeholder: true,
    consentKind: "placeholder-consent", contentRef: null,
    contentHash: null, acceptedVersions: ["v1"] };
  const status = { currentVersion: "v1", placeholder: true,
    consentKind: "placeholder-consent", contentRef: null,
    contentHash: null, acceptedVersions: ["v1"],
    acceptedVersion: "v1", acceptedPlaceholder: true,
    acceptedConsentKind: "placeholder-consent",
    hasAcceptedCurrent: true, requiresReconsent: false };
  const { impl, calls } = fakeFetch(async (url, opts) => {
    if (url.endsWith("/auth/csrf")) return ok({ csrfToken: "csrf-1" });
    if (url.endsWith("/identity/terms/me")) return ok(status);
    if (url.endsWith("/identity/terms/accept")) {
      return ok({ accepted: true, version: "v1", placeholder: true,
        consentKind: "placeholder-consent", contentHash: null,
        hasAcceptedCurrent: true });
    }
    if (url.endsWith("/identity/terms")) return ok(current);
    throw new Error(`unexpected ${url} ${opts.method}`);
  });
  const api = createMobileApiClient({ base: BASE, fetchImpl: impl });
  assert.deepEqual(await api.currentTerms(), current);
  assert.deepEqual(await api.termsStatus(), status);
  assert.equal((await api.acceptTerms("v1")).consentKind,
    "placeholder-consent");
  assert.deepEqual(calls.filter((c) => !c.url.endsWith("/auth/csrf"))
    .map((c) => `${c.opts.method} ${new URL(c.url).pathname}`), [
    "GET /api/v1/identity/terms",
    "GET /api/v1/identity/terms/me",
    "POST /api/v1/identity/terms/accept",
  ]);
  assert.deepEqual(calls.find((c) => c.url.endsWith("/terms/accept")).body,
    { termsVersion: "v1" });

  // Missing/contradictory consent fields never render half-true.
  const badAnswers = [
    ["currentTerms", { ...current, consentKind: undefined }],
    ["currentTerms", { ...current, consentKind: "terms-consent" }],
    ["currentTerms", { ...current, placeholder: "yes" }],
    ["termsStatus", { ...status, requiresReconsent: undefined }],
    ["termsStatus", { ...status, requiresReconsent: true }],
    ["termsStatus", { ...status, acceptedConsentKind: "terms-consent" }],
    ["termsStatus", { ...status, acceptedVersion: null }],
    ["acceptTerms", { accepted: true, version: "v1", placeholder: true,
      contentHash: null, hasAcceptedCurrent: true }],
  ];
  for (const [method, data] of badAnswers) {
    const bad = createMobileApiClient({ base: BASE,
      fetchImpl: fakeFetch(async (url) => url.endsWith("/auth/csrf")
        ? ok({ csrfToken: "csrf-1" }) : ok(data)).impl });
    await assert.rejects(bad[method]("v1"),
      (err) => err.kind === "bad_response",
      `${method} ${JSON.stringify(data)}`);
  }
});

test("login result parsing: session vs challenge vs garbage", () => {
  assert.deepEqual(parseLoginResult(
    { accountId: "a1", emailVerified: false, expiresAt: "2026-12-21T00:00:00Z" }),
    { kind: "session", accountId: "a1", emailVerified: false,
      expiresAt: "2026-12-21T00:00:00Z" });
  assert.deepEqual(parseLoginResult(
    { mfaRequired: true, challengeToken: "ch_tok_1",
      challengeExpiresAt: "2026-12-20T00:05:00Z",
      methods: ["totp", "backup_code", "sms"] }),
    { kind: "mfa_challenge", challengeToken: "ch_tok_1",
      methods: ["totp", "backup_code"], expiresAt: "2026-12-20T00:05:00Z" });
  // A challenge answer carrying an accountId is still not a session.
  assert.equal(parseLoginResult(
    { mfaRequired: true, challengeToken: "ch_tok_1", accountId: "a1" }).kind,
    "mfa_challenge");
  // mfaRequired without a challenge token is a broken answer.
  assert.throws(() => parseLoginResult({ mfaRequired: true }),
    (err) => err.kind === "bad_response");
  assert.throws(() => parseLoginResult({ nope: true }),
    (err) => err.kind === "bad_response");
  assert.throws(() => parseLoginResult(null), (err) => err.kind === "bad_response");
});

test("login challenge flow: password/code never in state, wrong code stays on step", async () => {
  const api = {
    async login({ password }) {
      assert.equal(password, "secret-pw-1");
      return { kind: "mfa_challenge", challengeToken: "ch_tok_1",
        methods: ["totp", "backup_code"], expiresAt: null };
    },
    async completeLoginMfa({ challengeToken, totpCode }) {
      assert.equal(challengeToken, "ch_tok_1");
      if (totpCode !== "123456") {
        throw new ApiError({ kind: "http", status: 401, code: "AUTH_INVALID",
          messageEn: "bad code", messageBn: "ভুল কোড" });
      }
      return { kind: "session", accountId: "a1", emailVerified: true, expiresAt: null };
    },
  };
  const first = await submitLogin(api, LOGIN_UNKNOWN,
    { email: "a@example.com", password: "secret-pw-1" });
  assert.equal(first.state.phase, "challenge");
  assert.equal(first.state.session, null); // not signed in yet
  assert.doesNotMatch(JSON.stringify(first.state), /secret-pw-1/);

  const wrong = await submitLoginChallenge(api, first.state, { totpCode: "000000" });
  assert.equal(wrong.state.phase, "challenge");
  assert.equal(wrong.state.session, null);
  assert.equal(wrong.error.code, "AUTH_INVALID");
  assert.doesNotMatch(JSON.stringify(wrong.state), /000000/);

  const done = await submitLoginChallenge(api, wrong.state, { totpCode: "123456" });
  assert.equal(done.state.phase, "signed-in");
  assert.equal(done.state.session.accountId, "a1");
  assert.equal(done.state.challenge, null);
  assert.doesNotMatch(JSON.stringify(done.state), /123456/);

  // No-MFA login goes straight to signed-in; cancel resets a challenge.
  const direct = await submitLogin(
    { login: async () => ({ kind: "session", accountId: "a2",
        emailVerified: false, expiresAt: null }) },
    LOGIN_UNKNOWN, { email: "b@example.com", password: "secret-pw-2" });
  assert.equal(direct.state.phase, "signed-in");
  assert.equal(cancelLoginChallenge(first.state).phase, "idle");
  // Completing without a challenge is a no-op, zero network.
  const noop = await submitLoginChallenge(api, LOGIN_UNKNOWN, { totpCode: "123456" });
  assert.equal(noop.state.phase, "idle");
});

test("login challenge client: exactly one code or local refusal, zero network", async () => {
  const { impl, calls } = fakeFetch(async () =>
    ok({ accountId: "a1", emailVerified: true, expiresAt: null }));
  const api = createMobileApiClient({ base: BASE, fetchImpl: impl });
  await assert.rejects(api.completeLoginMfa(
    { challengeToken: "ch_tok_1", totpCode: "123456", backupCode: "ABCD" }),
    (err) => err.kind === "config");
  await assert.rejects(api.completeLoginMfa({ challengeToken: "ch_tok_1" }),
    (err) => err.kind === "config");
  assert.equal(calls.length, 0);
  const done = await api.completeLoginMfa({ challengeToken: "ch_tok_1", totpCode: "123456" });
  assert.equal(done.kind, "session");
  assert.deepEqual(calls.at(-1).body,
    { challengeToken: "ch_tok_1", totpCode: "123456" });
  assert.deepEqual(validateLoginChallenge({ method: "totp", totpCode: "123456" }).errors, {});
  assert.equal(validateLoginChallenge({ method: "totp", totpCode: "12" })
    .errors.totpCode, "err.totpCode");
  assert.equal(validateLoginChallenge({}).errors.proof, "err.proofRequired");
});

test("login-mfa screen + routes: challenge only when real, guards hold", () => {
  const none = loginMfaScreen({ locale: "bn", session: { status: "signedOut" },
    loginState: LOGIN_UNKNOWN });
  assert.equal(none.state, "no-challenge");
  assert.equal(none.action.route.name, "login");
  assert.equal(none.header.toggle.id, "language-toggle");

  const challenge = loginMfaScreen({ locale: "en", session: { status: "signedOut" },
    loginState: { phase: "challenge", session: null, error: null,
      challenge: { challengeToken: "ch_tok_1", methods: ["totp", "backup_code"],
        expiresAt: null } } });
  assert.equal(challenge.state, "challenge");
  assert.equal(challenge.signedIn, false);
  assert.equal(challenge.field.name, "totpCode");
  assert.equal(challenge.field.value, "");
  assert.match(challenge.lead, /not logged in yet/);
  assert.doesNotMatch(JSON.stringify(challenge), /ch_tok_1/);

  // Payout route is auth-guarded; terms/login-mfa are reachable
  // signed-out (terms readable, challenge pre-session).
  assert.equal(guardRoute({ name: "payout-destinations" }, "signedOut")
    .redirectedFrom.name, "payout-destinations");
  assert.equal(guardRoute({ name: "terms" }, "signedOut").redirectedFrom, null);
  assert.equal(guardRoute({ name: "login-mfa" }, "signedOut").redirectedFrom, null);
  assert.equal(parseDeepLink("main://payout-destinations").name, "payout-destinations");
  assert.equal(parseDeepLink("main://terms").name, "terms");
  const routed = screenForRoute({ name: "terms" },
    { locale: "bn", session: signedIn, termsState: TERMS_UNKNOWN });
  assert.equal(routed.screen.name, "terms");
});

test("i18n parity: every key exists in bn and en, no empty strings", () => {
  assert.deepEqual(Object.keys(DICT.bn).sort(), Object.keys(DICT.en).sort());
  for (const loc of ["bn", "en"]) {
    for (const [key, value] of Object.entries(DICT[loc])) {
      assert.equal(typeof value, "string", `${loc}:${key}`);
      assert.ok(value.length > 0, `${loc}:${key}`);
    }
  }
});
