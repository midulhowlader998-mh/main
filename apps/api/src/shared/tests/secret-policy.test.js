import { test } from "node:test";
import assert from "node:assert/strict";
import { isStrongSecret, secretWeakness } from "../secret-policy.js";

// SEC-34: length is not strength; fixtures never reach production.
test("SEC-34: weak/placeholder/repeated secrets rejected", () => {
  assert.equal(secretWeakness("short"), "too_short");
  assert.equal(secretWeakness("x".repeat(40)), "repeated_character");
  assert.equal(secretWeakness("abc".repeat(14)), "repeated_pattern");
  assert.equal(secretWeakness("changeme-changeme-changeme-123456"), "placeholder");
  assert.equal(secretWeakness("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaab"), "low_diversity");
  assert.equal(isStrongSecret("kX9$mQ2!vR7#zL4&pW8@nB5^cF3*hJ6!sD"), true);
});

test("SEC-34: test fixtures allowed outside production, refused in it", () => {
  const fixture = "test-only-webhook-secret-0123456789abcdef";
  assert.equal(secretWeakness(fixture, { env: "test" }), null);
  assert.equal(secretWeakness(fixture, { env: "development" }), null);
  assert.equal(secretWeakness(fixture, { env: "production" }),
    "test_fixture_in_production");
  assert.equal(secretWeakness("whsec_test_only_secret_0123456789abcdef",
    { env: "production" }), "test_fixture_in_production");
});
