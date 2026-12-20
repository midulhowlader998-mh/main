/** Wave 22 Dev4: security settings (MFA/step-up/backup codes) +
 * wallet payout destinations. Real API shapes only (fake fetch),
 * BN/EN, honest pending/verified/rejected/disabled states, ops gate
 * (platform permission, never own destination), one-time secrets,
 * escaping, exactly one language toggle. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DICT, LOCALES, t } from "../src/i18n.js";
import { escapeHtml, parseRoute, renderApp } from "../src/app.js";
import { createApiClient } from "../src/api.js";
import {
  canOpsReviewDestination, destinationStatusKey, hasPlatformWalletOperate,
  validateDestinationRegister, validateMfaConfirm, validateMfaDisable,
  validatePasswordProof, validatePayout, validateStepUp,
} from "../src/security-pages.js";

const ANON = { status: "anonymous", me: null, profile: null, profileError: null, error: null };
const AUTHED = {
  status: "authenticated",
  me: { accountId: "acct-1", tenantId: "t1", authMethod: "cookie" },
  profile: { accountId: "acct-1", handle: "midul_h", displayName: "Midul",
    email: "midul@example.com", emailVerified: true, status: "active", verificationLevel: "none" },
  profileError: null, emailVerified: true, error: null,
};
const ready = (data, errors = {}, extra = {}) => ({ status: "ready", data, errors, ...extra });
const renderSecurity = (locale, state, auth = AUTHED) =>
  renderApp({ hash: "#/settings/security", locale, auth, pageState: { security: state } });
const renderWallet = (locale, state, auth = AUTHED) =>
  renderApp({ hash: "#/wallet", locale, auth, pageState: { wallet: state } });

test("routes: #/settings/security and #/security are the same page, one toggle, BN/EN", () => {
  assert.equal(parseRoute("#/settings/security").name, "security");
  assert.equal(parseRoute("#/security").name, "security");
  for (const locale of LOCALES) {
    for (const hash of ["#/settings/security", "#/security"]) {
      const html = renderApp({ hash, locale, auth: AUTHED,
        pageState: { security: ready({ mfaStatus: { enabled: false, pending: false, confirmedAt: null } }) } });
      assert.ok(html.includes(t(locale, "security.title")), `${locale} ${hash}`);
      assert.equal((html.match(/data-action="lang"/g) ?? []).length, 1, "exactly one toggle");
      assert.ok(html.includes('href="#/security"'), "nav link");
    }
    const anon = renderSecurity(locale, ready({}), ANON);
    assert.ok(anon.includes(escapeHtml(t(locale, "page.signIn"))), "anon gate, no MFA forms");
    assert.ok(!anon.includes('data-page-form="security-mfa-enroll"'));
  }
});

test("i18n: every security/wallet-destination key exists in BN and EN", () => {
  const keys = Object.keys(DICT.bn).filter((k) =>
    k.startsWith("security.") || k.startsWith("wallet.dest") || k.startsWith("wallet.payout")
    || k === "nav.security");
  assert.ok(keys.length >= 65, `counted ${keys.length} new keys`);
  for (const key of keys) {
    assert.ok(DICT.bn[key]?.length > 0, `bn ${key}`);
    assert.ok(DICT.en[key]?.length > 0, `en ${key}`);
  }
});

test("MFA status: enabled/pending/disabled/error/checking render only the server state", () => {
  for (const locale of LOCALES) {
    const off = renderSecurity(locale, ready({ mfaStatus: { enabled: false, pending: false, confirmedAt: null } }));
    assert.ok(off.includes(t(locale, "security.mfaDisabled")));
    assert.ok(off.includes('data-page-form="security-mfa-enroll"'), "enroll offered when off");
    assert.ok(!off.includes('data-page-form="security-mfa-disable"'), "no disable when off");
    assert.ok(!off.includes('data-page-form="security-mfa-confirm"'), "no confirm when not pending");

    const pending = renderSecurity(locale, ready({ mfaStatus: { enabled: false, pending: true, confirmedAt: null } }));
    assert.ok(pending.includes(t(locale, "security.mfaPending")));
    assert.ok(pending.includes('data-page-form="security-mfa-confirm"'), "confirm offered while pending");
    assert.ok(!pending.includes(t(locale, "security.mfaEnabled")), "pending is not claimed enabled");

    const on = renderSecurity(locale, ready({
      mfaStatus: { enabled: true, pending: false, confirmedAt: "2026-12-20T00:00:00Z" } }));
    assert.ok(on.includes(t(locale, "security.mfaEnabled")));
    assert.ok(on.includes("2026-12-20T00:00:00Z"), "confirmedAt from server");
    assert.ok(!on.includes('data-page-form="security-mfa-enroll"'), "no re-enroll while enabled");
    assert.ok(on.includes('data-page-form="security-mfa-disable"'), "disable offered while enabled");

    const failed = renderSecurity(locale, ready({}, {
      mfaStatus: { message: "MFA <b>down</b>", code: "AUTH_NOT_CONFIGURED" } }));
    assert.ok(failed.includes("MFA &lt;b&gt;down&lt;/b&gt;"), "server error escaped");
    assert.ok(failed.includes("AUTH_NOT_CONFIGURED"));
    assert.ok(!failed.includes(t(locale, "security.mfaDisabled")), "error is not faked as disabled");

    const checking = renderSecurity(locale, { status: "checking", data: {}, errors: {} });
    assert.ok(checking.includes(t(locale, "page.checking")));
    // Wave 23 / SEC-35: login challenges for MFA (real-API proven in
    // real-api-e2e.test.js); the page states that scope plainly.
    assert.ok(on.includes(escapeHtml(t(locale, "security.mfaScopeNote"))),
      "MFA login scope stated while MFA is on");
  }
});

test("one-time secret/otpauth/backup codes: shown once, escaped, honest no-QR note", () => {
  for (const locale of LOCALES) {
    const html = renderSecurity(locale, ready(
      { mfaStatus: { enabled: false, pending: true, confirmedAt: null } }, {},
      { enrollment: { secret: "JBSWY3DPEHPK3PXP",
          otpauthUri: "otpauth://totp/MAIN%3Amidul_h?secret=JBSWY3DPEHPK3PXP&issuer=MAIN" },
        freshBackupCodes: ["AAAA-BBBB-CCCC-DDDD", "EEEE-<script>-GGGG-HHHH"] }));
    assert.ok(html.includes("JBSWY3DPEHPK3PXP"));
    assert.ok(html.includes("otpauth://totp/MAIN%3Amidul_h?secret=JBSWY3DPEHPK3PXP&amp;issuer=MAIN"),
      "otpauth text escaped");
    assert.ok(html.includes(t(locale, "security.noQrNote")), "honest: no QR claimed");
    assert.ok(html.includes(t(locale, "security.secretOnce")));
    assert.ok(html.includes("AAAA-BBBB-CCCC-DDDD"));
    assert.ok(html.includes("EEEE-&lt;script&gt;-GGGG-HHHH"), "backup code escaped");
    assert.ok(!html.includes("<script>"), "no injected markup");
    // Password/code inputs never carry a rendered value.
    for (const match of html.matchAll(/<input[^>]*type="password"[^>]*>/g)) {
      assert.ok(!/value="[^"]/.test(match[0]), `password input has no value: ${match[0]}`);
    }
    assert.ok(html.includes('autocomplete="current-password"'));
    assert.ok(html.includes('autocomplete="one-time-code"'));
  }
});

test("step-up prompt: three methods, needed banner, server result shown", () => {
  for (const locale of LOCALES) {
    const html = renderSecurity(locale, ready(
      { mfaStatus: { enabled: true, pending: false, confirmedAt: null } }, {},
      { stepUpNeeded: true, stepUp: { method: "totp", stepUpVerifiedAt: "2026-12-20T10:00:00Z" } }));
    assert.ok(html.includes('data-page-form="security-step-up"'));
    assert.ok(html.includes(t(locale, "security.stepUpNeeded")));
    assert.ok(html.includes("totp") && html.includes("2026-12-20T10:00:00Z"));
    for (const method of ["password", "totp", "backup"]) {
      assert.ok(html.includes(`<option value="${method}">`), method);
    }
  }
});

const DESTINATIONS = [
  { id: "dst_1", ownerAccountId: "acct-1", destinationRef: "bank:****7777", label: "Main <b>bank</b>",
    last4: "7777", status: "pending_verification", verificationRef: null, rejectionReason: null,
    createdAt: "2026-12-20T00:00:00Z" },
  { id: "dst_2", ownerAccountId: "acct-1", destinationRef: "bank:****8888", label: null,
    last4: "8888", status: "verified", verificationRef: "name-match-42", rejectionReason: null,
    createdAt: "2026-12-20T00:00:00Z" },
  { id: "dst_3", ownerAccountId: "acct-1", destinationRef: "bank:****9999", label: "Old",
    last4: "9999", status: "rejected", verificationRef: null, rejectionReason: "name mismatch <i>x</i>",
    createdAt: "2026-12-20T00:00:00Z" },
  { id: "dst_4", ownerAccountId: "acct-1", destinationRef: "bank:****0000", label: "Closed",
    last4: "0000", status: "disabled", verificationRef: null, rejectionReason: null,
    createdAt: "2026-12-20T00:00:00Z" },
];

test("wallet destinations: four honest badges, escaping, register/payout/step-up forms", () => {
  for (const locale of LOCALES) {
    const html = renderWallet(locale, ready({ destinations: DESTINATIONS,
      platformPermissions: { permissions: [] } }));
    for (const key of ["wallet.destPending", "wallet.destVerified",
        "wallet.destRejected", "wallet.destDisabled"]) {
      assert.ok(html.includes(t(locale, key)), `${locale} ${key}`);
    }
    assert.ok(html.includes("Main &lt;b&gt;bank&lt;/b&gt;"), "label escaped");
    assert.ok(html.includes("name mismatch &lt;i&gt;x&lt;/i&gt;"), "rejection reason escaped");
    assert.ok(html.includes('data-page-form="wallet-destination-register"'));
    assert.ok(html.includes('data-page-form="wallet-payout"'));
    assert.ok(html.includes('data-page-form="wallet-step-up"'));
    assert.ok(html.includes('data-action="destination-disable" data-id="dst_1"'));
    assert.ok(!html.includes('data-action="destination-disable" data-id="dst_4"'),
      "already-disabled has no disable button");
    assert.equal((html.match(/data-action="lang"/g) ?? []).length, 1, "exactly one toggle");
  }
  const empty = renderWallet("bn", ready({ destinations: [], platformPermissions: { permissions: [] } }));
  assert.ok(empty.includes(t("bn", "wallet.destNone")), "empty means server returned empty");
  const failed = renderWallet("en", ready({}, {
    destinations: { message: "wallet down", code: "WALLET_NOT_ACTIVE" } }));
  assert.ok(failed.includes("wallet down") && failed.includes("WALLET_NOT_ACTIVE"));
  assert.ok(!failed.includes(t("en", "wallet.destNone")), "error is not faked as empty");
});

test("ops verify/reject: platform gate only, never own destination", () => {
  const ops = { permissions: ["platform.wallet.operate"] };
  const other = { ...DESTINATIONS[0], id: "dst_9", ownerAccountId: "acct-2" };
  assert.equal(hasPlatformWalletOperate(ops), true);
  assert.equal(hasPlatformWalletOperate({ permissions: ["tenant.wallet.write"] }), false);
  assert.equal(hasPlatformWalletOperate(null), false);
  assert.equal(canOpsReviewDestination(other, AUTHED, ops), true);
  assert.equal(canOpsReviewDestination(DESTINATIONS[0], AUTHED, ops), false, "own: never");
  assert.equal(canOpsReviewDestination(other, AUTHED, { permissions: [] }), false, "no gate: never");
  assert.equal(canOpsReviewDestination({ ...other, status: "verified" }, AUTHED, ops), false,
    "only pending can be reviewed");

  for (const locale of LOCALES) {
    const asOps = renderWallet(locale, ready({ destinations: [...DESTINATIONS, other],
      platformPermissions: ops }));
    assert.ok(asOps.includes('data-page-form="wallet-destination-verify" data-destination-id="dst_9"'),
      "ops sees verify for someone else's pending destination");
    assert.ok(asOps.includes('data-page-form="wallet-destination-reject" data-destination-id="dst_9"'));
    assert.ok(!asOps.includes('data-destination-id="dst_1"'),
      "own pending destination gets no verify/reject form even for ops");
    const asMember = renderWallet(locale, ready({ destinations: [...DESTINATIONS, other],
      platformPermissions: { permissions: ["tenant.wallet.read", "tenant.wallet.write"] } }));
    assert.ok(!asMember.includes("wallet-destination-verify"), "member sees no ops controls");
    assert.ok(!asMember.includes("wallet-destination-reject"));
    const gateUnknown = renderWallet(locale, ready({ destinations: [other] }, {
      platformPermissions: { message: "rbac down", code: "FORBIDDEN" } }));
    assert.ok(!gateUnknown.includes("wallet-destination-verify"),
      "gate unknown (error) offers no ops controls");
    assert.ok(gateUnknown.includes("rbac down"), "gate error shown honestly");
  }
});

test("validators: exactly one step-up proof, destination/payout shapes", () => {
  assert.deepEqual(validateStepUp({ method: "password", password: "pw", totpCode: "123456" }).values,
    { password: "pw" }, "other proofs dropped: server refuses more than one");
  assert.deepEqual(validateStepUp({ method: "totp", totpCode: " 123456 " }).values, { totpCode: "123456" });
  assert.ok(validateStepUp({ method: "totp", totpCode: "12345" }).errors.totpCode);
  assert.deepEqual(validateStepUp({ method: "backup", backupCode: "AAAA-BBBB" }).values,
    { backupCode: "AAAA-BBBB" });
  assert.ok(validateStepUp({ method: "password", password: "" }).errors.password);
  assert.ok(validatePasswordProof({}).errors.password);
  assert.deepEqual(validateMfaConfirm({ code: "654321" }).values, { code: "654321" });
  assert.ok(validateMfaConfirm({ code: "abc" }).errors.code);
  assert.deepEqual(validateMfaDisable({ password: "pw", code: "123456" }).values,
    { password: "pw", code: "123456" });
  assert.deepEqual(validateMfaDisable({ password: "pw" }).values, { password: "pw" });
  assert.deepEqual(validateDestinationRegister(
    { destinationRef: " bank:****7777 ", label: " Main ", last4: "7777" }).values,
    { destinationRef: "bank:****7777", label: "Main", last4: "7777" });
  assert.ok(validateDestinationRegister({ destinationRef: "" }).errors.destinationRef);
  assert.ok(validateDestinationRegister({ destinationRef: "x", last4: "77a7" }).errors.last4);
  assert.deepEqual(validatePayout({ destinationRef: "bank:****7777", amountMinor: "10000" }).values,
    { destinationRef: "bank:****7777", amountMinor: 10000 });
  assert.ok(validatePayout({ destinationRef: "x", amountMinor: "0" }).errors.amountMinor);
  assert.equal(destinationStatusKey("pending_verification"), "wallet.destPending");
  assert.equal(destinationStatusKey("something_new"), null, "unknown status renders raw, not guessed");
});

test("api client: MFA/step-up/backup + destination/payout paths, bodies, CSRF", async () => {
  const calls = [];
  const impl = async (url, opts) => {
    calls.push({ url, opts });
    const data = url.endsWith("/auth/backup-codes") ? { codes: ["AAAA-BBBB-CCCC-DDDD"] }
      : url.endsWith("/payout-destinations") && opts.method === "GET" ? { destinations: DESTINATIONS }
      : {};
    return { ok: true, status: 200, json: async () => ({ data, requestId: "req-1" }) };
  };
  const api = createApiClient({ fetchImpl: impl, cookieReader: () => "__Host-csrf=csrf-abc" });
  await api.mfaStatus();
  await api.mfaEnroll("correct-horse-9");
  await api.mfaConfirm("123456");
  await api.mfaDisable("correct-horse-9", "123456");
  await api.stepUp({ totpCode: "123456" });
  assert.deepEqual(await api.issueBackupCodes("correct-horse-9"), ["AAAA-BBBB-CCCC-DDDD"]);
  assert.equal((await api.walletPayoutDestinations()).length, 4);
  await api.walletRegisterPayoutDestination({ destinationRef: "bank:****7777", label: "Main", last4: "7777" });
  await api.walletVerifyPayoutDestination("dst_9", "name-match-42");
  await api.walletRejectPayoutDestination("dst_9", "name mismatch");
  await api.walletDisablePayoutDestination("dst_1");
  await api.walletRequestPayout("wal_1", 10000, "bank:****7777", "idem-1");
  await api.rbacEffective("platform");
  assert.deepEqual(calls.map((c) => `${c.opts.method} ${c.url}`), [
    "GET /api/v1/auth/mfa",
    "POST /api/v1/auth/mfa/enroll",
    "POST /api/v1/auth/mfa/confirm",
    "POST /api/v1/auth/mfa/disable",
    "POST /api/v1/auth/step-up",
    "POST /api/v1/auth/backup-codes",
    "GET /api/v1/wallet/payout-destinations",
    "POST /api/v1/wallet/payout-destinations",
    "POST /api/v1/wallet/payout-destinations/dst_9/verify",
    "POST /api/v1/wallet/payout-destinations/dst_9/reject",
    "POST /api/v1/wallet/payout-destinations/dst_1/disable",
    "POST /api/v1/wallet/payouts",
    "GET /api/v1/rbac/me/effective?scope=platform",
  ]);
  assert.deepEqual(JSON.parse(calls[4].opts.body), { totpCode: "123456" }, "exactly one proof");
  assert.deepEqual(JSON.parse(calls[11].opts.body),
    { walletId: "wal_1", amountMinor: 10000, destinationRef: "bank:****7777", idempotencyKey: "idem-1" },
    "no client-claimed stepUpVerified/destinationOwnershipVerified fields");
  for (const call of calls.filter((c) => c.opts.method === "POST")) {
    assert.equal(call.opts.headers["x-csrf-token"], "csrf-abc", `CSRF on ${call.url}`);
    assert.equal(call.opts.credentials, "include");
  }
});

test("browser wiring: step-up retry, secret clearing, no secret storage", () => {
  const main = readFileSync(new URL("../src/main.js", import.meta.url), "utf8");
  assert.ok(main.includes('err?.code === "STEP_UP_REQUIRED"'), "step-up prompt on server demand");
  assert.ok(main.includes("pendingDestination") && main.includes("pendingPayout"),
    "held request retried after step-up");
  assert.ok(main.includes("enrollment: null, freshBackupCodes: null"),
    "one-time secrets cleared on navigation away");
  assert.ok(!/localStorage\.setItem\([^)]*(enrollment|freshBackupCodes|secret|password)/i.test(main),
    "secrets/passwords never written to storage");
  assert.ok(main.includes('["destinations", () => api.walletPayoutDestinations()]'));
  assert.ok(main.includes('["mfaStatus", () => api.mfaStatus()]'));
  const pages = readFileSync(new URL("../src/security-pages.js", import.meta.url), "utf8");
  assert.ok(!pages.includes("localStorage"), "render layer stores nothing");
});
