import { test } from "node:test";
import assert from "node:assert/strict";
import { findPii, isPiiKey, piiValueReason } from "../privacy.js";

// SEC-23: compound keys and phone/NID/key values are PII.
test("SEC-23: analytics compound keys rejected", () => {
  assert.equal(isPiiKey("contactEmail"), true);
  assert.equal(isPiiKey("userPhone"), true);
  assert.equal(isPiiKey("webhookSecret"), true);
  assert.equal(isPiiKey("passwordHash"), true);
  assert.equal(isPiiKey("tokenCount"), false);
  assert.equal(findPii({ contactEmail: "x" }), "properties.contactEmail");
});

test("SEC-23: analytics PII-shaped values rejected under innocent keys", () => {
  assert.ok(piiValueReason("01712345678"));
  assert.ok(piiValueReason("+8801712345678"));
  assert.ok(piiValueReason("1234567890123"));
  assert.ok(piiValueReason("sk-abcdefgh12345678"));
  assert.ok(piiValueReason("api_key=xyz12345"));
  assert.equal(piiValueReason("course_completed"), null);
  assert.equal(findPii({ ref: "01712345678" }), "properties.ref");
});
