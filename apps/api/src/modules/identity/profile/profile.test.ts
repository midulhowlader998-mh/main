import assert from "node:assert/strict";
import test from "node:test";
import { ProfileError } from "./errors.ts";
import { MemoryProfileStore } from "./memory-store.ts";
import { profileRoutes } from "./routes.ts";
import { ProfileService } from "./service.ts";
import type { ProfileDeps, ProfileRecord } from "./types.ts";

const NOW = new Date("2026-12-21T00:00:00.000Z");

function profile(over: Partial<ProfileRecord> = {}): ProfileRecord {
  return {
    accountId: "acc_1",
    displayName: "মিদুল হাওলাদার",
    bio: "শিক্ষা নিয়ে কাজ করি।",
    locale: "bn",
    bioVisibility: "public",
    localeVisibility: "private",
    avatarVisibility: "public",
    version: 1,
    updatedAt: NOW.toISOString(),
    legacyAvatarUrl: null,
    ...over,
  };
}

function setup(deps: Partial<ProfileDeps> = {}) {
  const store = new MemoryProfileStore({
    accounts: [
      { id: "acc_1", handle: "midul_h", status: "active", verificationLevel: "contact" },
      { id: "acc_2", handle: "other_h", status: "active", verificationLevel: "none" },
      { id: "acc_3", handle: "pending_h", status: "pending_verification", verificationLevel: "none" },
      { id: "acc_4", handle: "closed_h", status: "closed", verificationLevel: "document" },
    ],
    profiles: [
      profile(),
      profile({ accountId: "acc_2", displayName: "Other Person", bio: "hi" }),
      profile({ accountId: "acc_3", displayName: "Pending Person" }),
      profile({ accountId: "acc_4", displayName: "Closed Person", bio: "secret bio" }),
    ],
  });
  let seq = 0;
  const service = new ProfileService({
    store,
    now: () => NOW,
    newId: () => `id_${++seq}`,
    ...deps,
  });
  return { store, service };
}

async function expectCode(promise: Promise<unknown>, code: string) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof ProfileError, `expected ProfileError, got ${error}`);
    assert.equal((error as ProfileError).code, code);
    return true;
  });
}

test("public view: hidden locale absent, no accountId, initials fallback", async () => {
  const { service } = setup();
  const view = await service.getProfileByHandle("midul_h");
  assert.equal(view.displayName, "মিদুল হাওলাদার");
  assert.equal(view.bio, "শিক্ষা নিয়ে কাজ করি।");
  assert.ok(!("locale" in view));
  assert.ok(!("accountId" in view));
  assert.ok(!("email" in view));
  assert.equal(view.avatarUrl, null);
  assert.equal(view.avatarState, "initials");
  assert.equal(view.canEdit, false);
  assert.ok(view.initials.length > 0);
});

test("owner view: all fields, visibility, preview equals public view", async () => {
  const { service } = setup();
  const own = await service.getOwnProfile("acc_1");
  assert.equal(own.locale, "bn");
  assert.equal(own.canEdit, true);
  assert.equal(own.version, 1);
  assert.deepEqual(own.publicPreview, await service.getProfileByHandle("midul_h"));
  const preview = await service.previewOwnPublicProfile("acc_1");
  assert.equal(preview.published, true);
  assert.deepEqual(preview.profile, own.publicPreview);
});

test("visibility: private bio hidden, members needs tenant proof", async () => {
  const { service } = setup({
    sharesTenant: (viewer, subject, tenant) =>
      viewer === "acc_2" && subject === "acc_1" && tenant === "ten_1",
  });
  await service.updateOwnProfile("acc_1", {
    bioVisibility: "members", expectedVersion: 1,
  });
  const anon = await service.getProfileByHandle("midul_h");
  assert.ok(!("bio" in anon));
  const noTenant = await service.getProfileByHandle("midul_h", { accountId: "acc_2" });
  assert.ok(!("bio" in noTenant));
  const wrongTenant = await service.getProfileByHandle("midul_h", {
    accountId: "acc_2", tenantId: "ten_2",
  });
  assert.ok(!("bio" in wrongTenant));
  const member = await service.getProfileByHandle("midul_h", {
    accountId: "acc_2", tenantId: "ten_1",
  });
  assert.equal(member.bio, "শিক্ষা নিয়ে কাজ করি।");
  assert.equal(member.canEdit, false);
  const ownAsViewer = await service.getProfileByHandle("midul_h", { accountId: "acc_1" });
  assert.equal(ownAsViewer.canEdit, true);
});

test("members visibility fails closed without port or on throw", async () => {
  const noPort = setup();
  await noPort.service.updateOwnProfile("acc_1", {
    bioVisibility: "members", expectedVersion: 1,
  });
  const view = await noPort.service.getProfileByHandle("midul_h", {
    accountId: "acc_2", tenantId: "ten_1",
  });
  assert.ok(!("bio" in view));

  const throwing = setup({
    sharesTenant: () => { throw new Error("down"); },
  });
  await throwing.service.updateOwnProfile("acc_1", {
    bioVisibility: "members", expectedVersion: 1,
  });
  const view2 = await throwing.service.getProfileByHandle("midul_h", {
    accountId: "acc_2", tenantId: "ten_1",
  });
  assert.ok(!("bio" in view2));
});

test("update: allowlist only, forbidden and unknown fields refused", async () => {
  const { service } = setup();
  for (const patch of [
    { avatarUrl: "https://example.com/a.png", expectedVersion: 1 },
    { email: "x@example.com", expectedVersion: 1 },
    { handle: "new_h", expectedVersion: 1 },
    { role: "admin", expectedVersion: 1 },
    { accountId: "acc_2", expectedVersion: 1 },
    { isAdmin: true, expectedVersion: 1 },
    { reputation: 999, expectedVersion: 1 },
    { ["x".repeat(5000)]: 1, expectedVersion: 1 },
  ]) {
    await expectCode(service.updateOwnProfile("acc_1", patch), "PROFILE_FIELD_FORBIDDEN");
  }
  const error = await service.updateOwnProfile("acc_1", {
    ["<script>".repeat(100)]: 1, expectedVersion: 1,
  }).catch((e) => e);
  assert.equal(error.details.field, "unknown");
  assert.ok(!JSON.stringify(error.toBody("r")).includes("<script>"));
});

test("update: empty/non-object patch and missing version are validation errors", async () => {
  const { service } = setup();
  for (const patch of [null, undefined, [], "x", 42, {}, { expectedVersion: 1 },
    { bio: "x" }, { bio: "x", expectedVersion: "1" },
    { bio: "x", expectedVersion: 1.5 }, { bio: "x", expectedVersion: -1 }]) {
    await expectCode(service.updateOwnProfile("acc_1", patch), "VALIDATION_ERROR");
  }
});

test("update: two devices, second save conflicts instead of overwriting", async () => {
  const { service } = setup();
  const first = await service.updateOwnProfile("acc_1", {
    bio: "device one", expectedVersion: 1,
  });
  assert.equal(first.version, 2);
  await assert.rejects(
    service.updateOwnProfile("acc_1", { locale: "en", expectedVersion: 1 }),
    (error: unknown) => {
      assert.equal((error as ProfileError).code, "PROFILE_VERSION_CONFLICT");
      assert.equal((error as ProfileError).details?.currentVersion, 2);
      return true;
    });
  const own = await service.getOwnProfile("acc_1");
  assert.equal(own.bio, "device one");
  assert.equal(own.locale, "bn");
});

test("update: no-op keeps version, writes no audit", async () => {
  const { store, service } = setup();
  const result = await service.updateOwnProfile("acc_1", {
    bio: "শিক্ষা নিয়ে কাজ করি।", locale: "bn", expectedVersion: 1,
  });
  assert.deepEqual(result.changedFields, []);
  assert.equal(result.version, 1);
  assert.equal((await store.listAuditRecords("acc_1")).length, 0);
});

test("update: audit outbox records field names only, hook failure is honest", async () => {
  const { store, service } = setup({
    onProfileEvent: () => { throw new Error("hook down"); },
  });
  const result = await service.updateOwnProfile("acc_1", {
    bio: "new secret bio", expectedVersion: 1,
  });
  assert.equal(result.auditHookDelivered, false);
  const audit = await store.listAuditRecords("acc_1");
  assert.equal(audit.length, 1);
  assert.deepEqual(audit[0]?.changedFields, ["bio"]);
  assert.ok(!JSON.stringify(audit).includes("new secret bio"));
});

test("name change limit: counted in window, concurrent-safe shape", async () => {
  const { service } = setup({ config: { maxNameChangesPerWindow: 2 } });
  let version = 1;
  for (const name of ["Name Two", "Name Three"]) {
    version = (await service.updateOwnProfile("acc_1", {
      displayName: name, expectedVersion: version,
    })).version;
  }
  await expectCode(
    service.updateOwnProfile("acc_1", {
      displayName: "Name Four", expectedVersion: version,
    }),
    "PROFILE_NAME_CHANGE_LIMITED");
  // Other fields still update at the limit.
  const bio = await service.updateOwnProfile("acc_1", {
    bio: "still fine", expectedVersion: version,
  });
  assert.equal(bio.displayName, "Name Three");
  assert.equal(bio.nameChanges.remaining, 0);
  assert.ok(bio.nameChanges.nextAllowedAt);
});

test("validation: name/bio/locale edge cases", async () => {
  const { service } = setup();
  const bad: Array<Record<string, unknown>> = [
    { displayName: "", expectedVersion: 1 },
    { displayName: "   ", expectedVersion: 1 },
    { displayName: "😀😀", expectedVersion: 1 },
    { displayName: "!!!", expectedVersion: 1 },
    { displayName: "a".repeat(81), expectedVersion: 1 },
    { displayName: "Evil\u202ename", expectedVersion: 1 },
    { displayName: "Zero\u200bwidth", expectedVersion: 1 },
    { displayName: "line\nbreak", expectedVersion: 1 },
    { displayName: "visit https://evil.example", expectedVersion: 1 },
    { displayName: "mail me a@b.example", expectedVersion: 1 },
    { bio: "x".repeat(501), expectedVersion: 1 },
    { bio: "bad\u0007bell", expectedVersion: 1 },
    { bio: "bidi\u2066isolate", expectedVersion: 1 },
    { locale: "BN", expectedVersion: 1 },
    { locale: null, expectedVersion: 1 },
    { bioVisibility: "friends", expectedVersion: 1 },
  ];
  for (const patch of bad) {
    await expectCode(service.updateOwnProfile("acc_1", patch), "VALIDATION_ERROR");
  }
  const ok = await service.updateOwnProfile("acc_1", {
    displayName: "  ক্ষত্রিয়   যুক্তাক্ষর  ",
    bio: "প্রথম লাইন\r\nদ্বিতীয় লাইন\n\n\n\nতৃতীয়",
    locale: "en",
    expectedVersion: 1,
  });
  assert.equal(ok.displayName, "ক্ষত্রিয় যুক্তাক্ষর");
  assert.equal(ok.bio, "প্রথম লাইন\nদ্বিতীয় লাইন\n\nতৃতীয়");
  assert.equal(ok.locale, "en");
});

test("pending: owner can edit, public sees not-found, preview unpublished", async () => {
  const { service } = setup();
  await expectCode(service.getProfileByHandle("pending_h"), "PROFILE_NOT_FOUND");
  const preview = await service.previewOwnPublicProfile("acc_3");
  assert.equal(preview.published, false);
  const updated = await service.updateOwnProfile("acc_3", {
    bio: "ready soon", expectedVersion: 1,
  });
  assert.equal(updated.bio, "ready soon");
});

test("closed/unknown: identical public not-found, owner refused, admin tombstone", async () => {
  const { service } = setup();
  for (const handle of ["closed_h", "no_such_h", "BAD HANDLE!", "", null, 42]) {
    await expectCode(service.getProfileByHandle(handle), "PROFILE_NOT_FOUND");
  }
  await expectCode(service.getOwnProfile("acc_4"), "ACCOUNT_CLOSED");
  await expectCode(
    service.updateOwnProfile("acc_4", { bio: "x", expectedVersion: 1 }),
    "ACCOUNT_CLOSED");
  const tombstone = await service.getAdminProfile(
    { accountId: "admin_1", isPlatformAdmin: true }, "closed_h");
  assert.equal(tombstone.tombstone, true);
  assert.equal(tombstone.displayName, null);
  assert.equal(tombstone.bio, null);
  assert.ok(!JSON.stringify(tombstone).includes("secret bio"));
});

test("admin view: proof before lookup, audit first, cannot edit", async () => {
  const { store, service } = setup();
  for (const viewer of [
    { accountId: "acc_2" },
    { accountId: "acc_2", isPlatformAdmin: "true" },
    { accountId: "acc_2", isPlatformAdmin: 1 },
    {},
  ]) {
    await expectCode(
      service.getAdminProfile(viewer as never, "midul_h"), "PERMISSION_DENIED");
    await expectCode(
      service.getAdminProfile(viewer as never, "no_such_h"), "PERMISSION_DENIED");
  }
  const view = await service.getAdminProfile(
    { accountId: "admin_1", isPlatformAdmin: true }, "midul_h");
  assert.equal(view.bio, "শিক্ষা নিয়ে কাজ করি।");
  assert.equal(view.canEdit, false);
  const audit = await store.listAuditRecords("acc_1");
  assert.equal(audit.length, 1);
  assert.equal(audit[0]?.event, "profile.admin_viewed");
  assert.equal(audit[0]?.actorAccountId, "admin_1");
});

test("avatar port: photo result shown, null means initials, bad URL withheld", async () => {
  const photo = setup({
    avatarPort: { avatarFor: async () => ({ url: "https://cdn.example.com/a.png" }) },
  });
  const withPhoto = await photo.service.getProfileByHandle("midul_h");
  assert.equal(withPhoto.avatarUrl, "https://cdn.example.com/a.png");
  assert.equal(withPhoto.avatarState, "photo");

  const hidden = setup({
    avatarPort: { avatarFor: async () => ({ url: "https://cdn.example.com/a.png" }) },
  });
  await hidden.service.updateOwnProfile("acc_1", {
    avatarVisibility: "private", expectedVersion: 1,
  });
  const hiddenView = await hidden.service.getProfileByHandle("midul_h");
  assert.equal(hiddenView.avatarUrl, null);
  assert.equal(hiddenView.avatarState, "initials");

  for (const url of ["javascript:alert(1)", "http://cdn.example.com/a.png",
    "https://127.0.0.1/a.png", 42]) {
    const bad = setup({ avatarPort: { avatarFor: async () => ({ url }) } });
    const view = await bad.service.getProfileByHandle("midul_h");
    assert.equal(view.avatarUrl, null);
    assert.equal(view.avatarState, "unavailable");
  }
  const down = setup({
    avatarPort: { avatarFor: async () => { throw new Error("down"); } },
  });
  assert.equal(
    (await down.service.getProfileByHandle("midul_h")).avatarState,
    "unavailable");
});

test("rate limit: concurrent burst cannot overshoot the budget", async () => {
  const { service } = setup({ config: { maxUpdateAttemptsPerWindow: 3 } });
  const results = await Promise.allSettled(
    Array.from({ length: 20 }, () =>
      service.updateOwnProfile("acc_1", { bio: "burst", expectedVersion: 1 })));
  const limited = results.filter((r) =>
    r.status === "rejected" &&
    (r.reason as ProfileError).code === "PROFILE_RATE_LIMITED");
  assert.equal(limited.length, 17);
});

test("kill switch blocks edits, reads still work", async () => {
  const { service } = setup({
    killSwitch: {
      assertEnabled: () => {
        const error = new Error("disabled") as Error & { code: string };
        error.code = "MODULE_DISABLED";
        throw error;
      },
    },
  });
  await expectCode(
    service.updateOwnProfile("acc_1", { bio: "x", expectedVersion: 1 }),
    "MODULE_DISABLED");
  assert.equal((await service.getOwnProfile("acc_1")).handle, "midul_h");
});

test("missing profile row: defaults at version 0, first save creates", async () => {
  const store = new MemoryProfileStore({
    accounts: [{ id: "acc_9", handle: "new_h", status: "active", verificationLevel: "none" }],
  });
  const service = new ProfileService({ store, now: () => NOW });
  const own = await service.getOwnProfile("acc_9");
  assert.equal(own.version, 0);
  assert.equal(own.displayName, "new_h");
  assert.equal(own.updatedAt, null);
  const saved = await service.updateOwnProfile("acc_9", {
    displayName: "New Person", expectedVersion: 0,
  });
  assert.equal(saved.version, 1);
  assert.equal(saved.nameChanges.used, 0);
});

test("routes: session actor only, admin permission, body owner ignored", async () => {
  const { service } = setup();
  const routes = profileRoutes(service);
  const byPath = (method: string, path: string) =>
    routes.find((r) => r.method === method && r.path === path)!;
  await expectCode(
    byPath("GET", "/api/v1/identity/profile").handler({
      params: {}, body: {}, accountId: undefined, requestId: "r",
    }),
    "PERMISSION_DENIED");
  const patched = await byPath("PATCH", "/api/v1/identity/profile").handler({
    params: {},
    body: { bio: "via route", expectedVersion: 1, accountId: "acc_2" },
    accountId: "acc_1",
    requestId: "r",
  }).catch((e) => e);
  assert.equal(patched.code, "PROFILE_FIELD_FORBIDDEN");
  const adminDenied = await byPath(
    "GET", "/api/v1/identity/admin/profiles/:handle").handler({
      params: { handle: "midul_h" }, body: {},
      accountId: "acc_2", platformPermissions: [], requestId: "r",
    }).catch((e) => e);
  assert.equal(adminDenied.code, "PERMISSION_DENIED");
  const adminOk = await byPath(
    "GET", "/api/v1/identity/admin/profiles/:handle").handler({
      params: { handle: "midul_h" }, body: {},
      accountId: "admin_1",
      platformPermissions: ["platform.user.read"], requestId: "r",
    });
  assert.equal(adminOk.status, 200);
});
