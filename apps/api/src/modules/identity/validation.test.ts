import assert from "node:assert/strict";
import { test } from "node:test";
import { IdentityError } from "./errors.ts";
import {
  normalizeEmail,
  normalizeHandle,
  parseDeviceLabel,
  parseKeepCurrent,
  parsePresentedSessionToken,
  parseRememberMe,
  SESSION_TOKEN_MAX_LENGTH,
  requireString,
  requireTermsAccepted,
  validateAvatarUrl,
  validateDisplayName,
  validatePassword,
} from "./validation.ts";

/** Assert fn throws VALIDATION_ERROR for `field`, with bn+en messages. */
function expectValidation(fn: () => unknown, field: string): void {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof IdentityError);
    assert.equal(error.code, "VALIDATION_ERROR");
    assert.equal(error.details?.field, field);
    assert.ok(error.message.length > 0, "english message present");
    assert.ok(error.messageBn.length > 0, "bangla message present");
    return true;
  });
}

test("email: trim + lowercase normalize to one form", () => {
  assert.equal(normalizeEmail("  Midul@Example.COM "), "midul@example.com");
  assert.equal(normalizeEmail("midul@example.com"), "midul@example.com");
});

test("email: plus-addressing and dots are kept distinct", () => {
  assert.equal(normalizeEmail("a+b@example.com"), "a+b@example.com");
  assert.notEqual(
    normalizeEmail("a+b@example.com"),
    normalizeEmail("a@example.com"),
  );
  assert.notEqual(
    normalizeEmail("a.b@example.com"),
    normalizeEmail("ab@example.com"),
  );
});

test("email: malformed shapes are rejected", () => {
  const bad: unknown[] = [
    undefined, null, 42, "", "   ", "no-at-sign", "a@@example.com",
    "@example.com", "a@", "a@example", "a@.example.com", "a@example.com.",
    "a@example..com", "a b@example.com", "a@exam ple.com", ".a@example.com",
    "a.@example.com", "a..b@example.com", "a@-example.com", "a@example-.com",
    "a@example.c", "a\u0000@example.com", "a@exam\nple.com",
  ];
  for (const value of bad) {
    expectValidation(() => normalizeEmail(value), "email");
  }
});

test("email: length limits (254 total, 64 local)", () => {
  const local64 = `${"a".repeat(64)}@example.com`;
  assert.equal(normalizeEmail(local64), local64);
  expectValidation(() => normalizeEmail(`${"a".repeat(65)}@example.com`), "email");
  const domain = `${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(57)}.com`;
  const at254 = `${"a".repeat(64)}@${domain}`;
  assert.equal(at254.length, 254);
  assert.equal(normalizeEmail(at254), at254);
  expectValidation(() => normalizeEmail(`x${at254}`), "email");
});

test("password: 10-128 chars accepted, outside rejected", () => {
  assert.equal(validatePassword("a".repeat(9) + "b"), "a".repeat(9) + "b");
  assert.equal(validatePassword("x".repeat(127) + "y").length, 128);
  expectValidation(() => validatePassword("short1234"), "password"); // 9
  expectValidation(() => validatePassword("x".repeat(129)), "password");
  expectValidation(() => validatePassword(undefined), "password");
  expectValidation(() => validatePassword(12345678901), "password");
});

test("password: weak list and single repeated character rejected", () => {
  for (const weak of ["password123", "PASSWORD123", "1234567890", "qwerty1234"]) {
    expectValidation(() => validatePassword(weak), "password");
  }
  expectValidation(() => validatePassword("aaaaaaaaaa"), "password");
  expectValidation(() => validatePassword("!!!!!!!!!!!!"), "password");
});

test("password: containing email local part or handle rejected (any case)", () => {
  const context = { emailLocal: "midul", handle: "midul_h" };
  expectValidation(() => validatePassword("xxMIDULxx99", context), "password");
  expectValidation(() => validatePassword("midul_h-2026!", context), "password");
  expectValidation(
    () => validatePassword("MIDUL_HOWLADER", { handle: "midul_howlader" }),
    "password",
  );
  // Unrelated strong password passes; no context keeps old callers working.
  assert.equal(validatePassword("correct horse battery", context), "correct horse battery");
  assert.equal(validatePassword("correct horse battery"), "correct horse battery");
});

test("avatarUrl: null and valid https accepted", () => {
  assert.equal(validateAvatarUrl(null), null);
  assert.equal(
    validateAvatarUrl(" https://cdn.example.com/a/b.png?x=1 "),
    "https://cdn.example.com/a/b.png?x=1",
  );
  const at2048 = `https://example.com/${"a".repeat(2048 - 20)}`;
  assert.equal(at2048.length, 2048);
  assert.equal(validateAvatarUrl(at2048), at2048);
});

test("avatarUrl: non-https, credentials, empty, over-long rejected", () => {
  const bad: unknown[] = [
    undefined, 42, "", "   ", "http://example.com/a.png",
    "javascript:alert(1)", "data:image/png;base64,AAAA",
    "ftp://example.com/a.png", "//example.com/a.png", "not a url",
    "https://user:pass@example.com/a.png", "https://user@example.com/a.png",
    "https://example.com/a b.png",
    `https://example.com/${"a".repeat(2048)}`,
  ];
  for (const value of bad) {
    expectValidation(() => validateAvatarUrl(value), "avatarUrl");
  }
});

test("avatarUrl: malformed https shapes and backslash rejected (P2-1)", () => {
  const bad: unknown[] = [
    // The URL parser would silently repair these; the route must not.
    "https:example.com/x.png", "https:/example.com/x.png",
    "https:///x.png", "https:////example.com/x.png",
    "https:\\\\example.com\\x.png", "https://example.com\\x.png",
    "https://example.com\\@evil.example/x.png",
    "https://@example.com/x.png", "https://%65xample.com/x.png",
    "https://example.com:0/x.png",
  ];
  for (const value of bad) {
    expectValidation(() => validateAvatarUrl(value), "avatarUrl");
  }
});

test("avatarUrl: private/loopback/link-local/reserved IP hosts rejected (P2-1)", () => {
  const badHosts = [
    "127.0.0.1", "127.1", "0x7f000001", "2130706433", "0177.0.0.1",
    "10.0.0.5", "172.16.0.5", "172.31.255.1", "192.168.1.1",
    "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1",
    "240.0.0.1", "255.255.255.255", "192.0.2.1", "198.51.100.1",
    "203.0.113.1", "198.18.0.1",
    "[::1]", "[::]", "[fe80::1]", "[fd00::1]", "[fc00::1]", "[ff02::1]",
    "[::ffff:127.0.0.1]", "[::ffff:8.8.8.8]", "[2001:db8::1]",
    "[64:ff9b::a9fe:a9fe]",
  ];
  for (const host of badHosts) {
    expectValidation(() => validateAvatarUrl(`https://${host}/x.png`), "avatarUrl");
  }
});

test("avatarUrl: localhost and local-network names rejected (P2-1)", () => {
  const bad: unknown[] = [
    "https://localhost/x.png", "https://foo.localhost/x.png",
    "https://printer.local/x.png", "https://metadata.google.internal/x.png",
    "https://intranet/x.png", "https://server.lan/x.png",
    "https://foo_bar.example.com/x.png", "https://-bad.example.com/x.png",
    "https://example.c/x.png",
  ];
  for (const value of bad) {
    expectValidation(() => validateAvatarUrl(value), "avatarUrl");
  }
});

test("avatarUrl: public IP and normalized form stored (P2-1)", () => {
  assert.equal(validateAvatarUrl("https://8.8.8.8/x.png"), "https://8.8.8.8/x.png");
  assert.equal(
    validateAvatarUrl("https://[2606:4700:4700::1111]/x.png"),
    "https://[2606:4700:4700::1111]/x.png",
  );
  // Stored form is normalized so it always matches the migration rule.
  assert.equal(
    validateAvatarUrl("HTTPS://CDN.Example.COM:443/A.png"),
    "https://cdn.example.com/A.png",
  );
  assert.equal(
    validateAvatarUrl("https://cdn.example.com./a.png"),
    "https://cdn.example.com/a.png",
  );
  assert.equal(validateAvatarUrl("https://example.com"), "https://example.com/");
});

test("terms: acceptance and version both mandatory", () => {
  assert.equal(requireTermsAccepted(true, "2026-01"), "2026-01");
  assert.equal(requireTermsAccepted(true, " v2 "), "v2");
  assert.equal(
    requireTermsAccepted({ termsAccepted: true, termsVersion: "v2" }),
    "v2",
  );
  expectValidation(() => requireTermsAccepted(false, "v2"), "termsAccepted");
  expectValidation(() => requireTermsAccepted(undefined, "v2"), "termsAccepted");
  expectValidation(() => requireTermsAccepted("yes", "v2"), "termsAccepted");
  expectValidation(() => requireTermsAccepted({}), "termsAccepted");
  expectValidation(() => requireTermsAccepted(true, undefined), "termsVersion");
  expectValidation(() => requireTermsAccepted(true, ""), "termsVersion");
  expectValidation(() => requireTermsAccepted(true, "   "), "termsVersion");
  expectValidation(() => requireTermsAccepted(true, "v".repeat(65)), "termsVersion");
});

test("display name: trimmed, 1-80 chars, control characters rejected", () => {
  assert.equal(validateDisplayName("  Midul Howlader "), "Midul Howlader");
  assert.equal(validateDisplayName("ম".repeat(80)).length, 80);
  expectValidation(() => validateDisplayName(""), "displayName");
  expectValidation(() => validateDisplayName("   "), "displayName");
  expectValidation(() => validateDisplayName("x".repeat(81)), "displayName");
  expectValidation(() => validateDisplayName("a\u0007b"), "displayName");
  expectValidation(() => validateDisplayName(undefined), "displayName");
});

test("requireString: trimmed bound applies to the trimmed value", () => {
  assert.equal(requireString("  abc  ", "field", 3), "abc");
  expectValidation(() => requireString("abcd", "field", 3), "field");
  expectValidation(() => requireString(null, "field", 3), "field");
});

test("handle: normalization and reserved look-alikes still hold", () => {
  assert.equal(normalizeHandle("  Midul_H "), "midul_h");
  assert.throws(
    () => normalizeHandle("0ps"),
    (error: unknown) =>
      error instanceof IdentityError && error.code === "HANDLE_RESERVED",
  );
  assert.throws(
    () => normalizeHandle("adm1n"),
    (error: unknown) =>
      error instanceof IdentityError && error.code === "HANDLE_RESERVED",
  );
});

test("rememberMe: only literal boolean true remembers (login design 2.3)", () => {
  assert.equal(parseRememberMe(true), true);
  // Everything else is "do not remember", never an error: absent, false,
  // string and number look-alikes, null and containers alike.
  for (const raw of [false, "true", "false", 1, 0, null, undefined, {}, [], [true]]) {
    assert.equal(parseRememberMe(raw), false, `parseRememberMe(${JSON.stringify(raw)})`);
  }
});

test("deviceLabel: string passes through, anything else is unknown", () => {
  assert.equal(parseDeviceLabel("Pixel phone"), "Pixel phone");
  assert.equal(parseDeviceLabel(""), "");
  for (const raw of [42, null, undefined, {}, [], true]) {
    assert.equal(parseDeviceLabel(raw), "unknown", `parseDeviceLabel(${JSON.stringify(raw)})`);
  }
});

test("keepCurrent: only literal boolean true keeps the session (session design 2.6)", () => {
  assert.equal(parseKeepCurrent(true), true);
  // Everything else revokes all, current included — never an error,
  // so a malformed choice cannot leave sessions alive.
  for (const raw of [false, "true", "false", 1, 0, null, undefined, {}, [], [true]]) {
    assert.equal(parseKeepCurrent(raw), false, `parseKeepCurrent(${JSON.stringify(raw)})`);
  }
});

test("presented session token: shape gate at 512, value unchanged (session design 2.1)", () => {
  assert.equal(SESSION_TOKEN_MAX_LENGTH, 512);
  assert.equal(parsePresentedSessionToken("abc123"), "abc123");
  // No trimming or case folding: the cookie value either is the
  // issued token or it is not.
  assert.equal(parsePresentedSessionToken("  AbC  "), "  AbC  ");
  assert.equal(parsePresentedSessionToken("x".repeat(512))?.length, 512);
  for (const raw of ["", "x".repeat(513), "x".repeat(100_000), null, undefined, 42, {}, []]) {
    assert.equal(
      parsePresentedSessionToken(raw),
      null,
      `parsePresentedSessionToken(${typeof raw === "string" ? `len ${raw.length}` : JSON.stringify(raw)})`,
    );
  }
});
