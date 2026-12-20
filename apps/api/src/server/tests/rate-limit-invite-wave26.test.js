import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_RATE_LIMIT, normalizeRateLimitConfig, strictBucketLimits,
  strictRateLimitBucket,
} from "../rate-limit.js";

/** Wave 26: tenant invite creation (incl. invite-by-email/handle)
 * sits in a strict bucket so identifier probing/spam is bounded
 * well below the global budget, on top of the uniform response. */
test("invite routes get the strict invite bucket", () => {
  assert.equal(
    strictRateLimitBucket("POST", "/api/v1/tenants/ten_1/members/invite")?.bucket,
    "invite");
  assert.equal(
    strictRateLimitBucket("POST", "/api/v1/tenants/ten_1/members")?.bucket,
    "invite");
  // Reads and other tenant writes stay on global/account buckets.
  assert.equal(strictRateLimitBucket("GET", "/api/v1/tenants/my-invites"), null);
  assert.equal(
    strictRateLimitBucket("POST", "/api/v1/tenants/ten_1/members/invite/extra"),
    null);
  assert.ok(DEFAULT_RATE_LIMIT.inviteMax < DEFAULT_RATE_LIMIT.max);
  const config = normalizeRateLimitConfig({ inviteMax: 5, inviteWindowMs: 60_000 });
  assert.deepEqual(strictBucketLimits(config, "invite"), { max: 5, windowMs: 60_000 });
  assert.throws(() => normalizeRateLimitConfig({ inviteMax: 0 }), TypeError);
});
