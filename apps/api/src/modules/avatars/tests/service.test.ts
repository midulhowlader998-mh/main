import assert from "node:assert/strict";
import test from "node:test";
import { AvatarError } from "../errors.ts";
import { AvatarService } from "../service.ts";
import { initialsFor } from "../validation.ts";
import { FakeStorage, cleanScanner, fakeProcessor, jpeg, png } from "./helpers.ts";

let seq = 0;
const key = () => `upload-key-${++seq}`;
const ready = (extra = {}) => new AvatarService({
  storage: new FakeStorage(), processor: fakeProcessor,
  scanner: cleanScanner, publicBaseUrl: "https://cdn.example.com/avatars",
  ...extra,
});
const rejects = async (p: Promise<unknown>, code: string) => {
  await assert.rejects(p, (e: unknown) =>
    e instanceof AvatarError && e.code === code);
};

test("full flow: publish variants, public view has URLs, no storage keys", async () => {
  const storage = new FakeStorage();
  const svc = ready({ storage });
  const r = await svc.uploadAvatar("acct-1", {
    bytes: jpeg(400, 300, { orientation: 6 }), idempotencyKey: key(),
  });
  assert.equal(r.status, "published");
  assert.equal(r.published, true);
  assert.equal(r.scanStatus, "clean");
  assert.equal(r.avatar?.variants.length, 3);
  assert.deepEqual(r.avatar?.variants.map((v) => v.size), [96, 256, 512]);
  assert.ok(r.avatar?.variants.every((v) =>
    v.url?.startsWith("https://cdn.example.com/avatars/")));
  assert.ok(!JSON.stringify(r).includes("storageKey"));
  assert.ok(!/\/(96|256|512)\.(png|jpg|webp)/.test(JSON.stringify(r))); // no raw keys
  assert.equal(storage.map.size, 3);
  // Orientation was handed to the processor (rotated photo uprighted).
  assert.equal(fakeProcessor.calls.at(-1)?.orientation, 6);
  const pub = svc.getAvatar("acct-1", "মিদুল হাওলাদার");
  assert.equal(pub.avatar?.assetId, r.assetId);
  assert.equal(pub.initials, null);
});

test("honest blocked: no storage / no processor / no scanner", async () => {
  const noStorage = new AvatarService(
    { processor: fakeProcessor, scanner: cleanScanner });
  const r1 = await noStorage.uploadAvatar("a", {
    bytes: png(200, 200), idempotencyKey: key() });
  assert.equal(r1.status, "blocked_storage_unconfigured");
  assert.equal(r1.published, false);
  assert.equal(r1.avatar, null);
  assert.match(r1.messageBn, /সংরক্ষণ/);

  const noProcessor = new AvatarService(
    { storage: new FakeStorage(), scanner: cleanScanner });
  const r2 = await noProcessor.uploadAvatar("a", {
    bytes: png(200, 200), idempotencyKey: key() });
  assert.equal(r2.status, "blocked_processor_unconfigured");

  const noScanner = new AvatarService(
    { storage: new FakeStorage(), processor: fakeProcessor });
  const r3 = await noScanner.uploadAvatar("a", {
    bytes: png(200, 200), idempotencyKey: key() });
  assert.equal(r3.status, "blocked_scan_pending");
  assert.equal(r3.scanStatus, "pending"); // never reported clean
  assert.equal(noScanner.uploadPolicy().scannerConfigured, false);
});

test("scan waived by host: publishes but scanStatus stays pending", async () => {
  const svc = new AvatarService({ storage: new FakeStorage(),
    processor: fakeProcessor, requireScanClean: false });
  const r = await svc.uploadAvatar("a", {
    bytes: png(200, 200), idempotencyKey: key() });
  assert.equal(r.status, "published");
  assert.equal(r.scanStatus, "pending");
});

test("infected and unverified scanner verdicts never publish", async () => {
  const infected = ready({ scanner: { async scan() {
    return { verdict: "infected", scannerName: "av", signatureVerified: true };
  } } });
  const r = await infected.uploadAvatar("a", {
    bytes: png(200, 200), idempotencyKey: key() });
  assert.equal(r.status, "rejected_infected");

  const forged = ready({ scanner: { async scan() {
    return { verdict: "clean", scannerName: "av", signatureVerified: false };
  } } });
  const r2 = await forged.uploadAvatar("a", {
    bytes: png(200, 200), idempotencyKey: key() });
  assert.equal(r2.status, "blocked_scan_pending");
});

test("failure keeps the previous photo current (processor/storage)", async () => {
  const storage = new FakeStorage();
  const svc = ready({ storage });
  const first = await svc.uploadAvatar("a", {
    bytes: png(200, 200), idempotencyKey: key() });
  assert.equal(first.published, true);

  storage.failPutAt = 4; // second variant of the next upload (puts 3,4,5)
  const r = await svc.uploadAvatar("a", {
    bytes: png(220, 220), idempotencyKey: key() });
  assert.equal(r.status, "failed_storage");
  assert.equal(svc.getAvatar("a").avatar?.assetId, first.assetId);
  assert.equal(storage.map.size, 3); // partial variant was cleaned up

  const badProcessor = ready({ processor: { async process() {
    throw new Error("decoder exploded");
  } } });
  const r2 = await badProcessor.uploadAvatar("a", {
    bytes: png(200, 200), idempotencyKey: key() });
  assert.equal(r2.status, "failed_processing");
});

test("processor returning metadata/wrong-size variants is rejected", async () => {
  const evil = ready({ processor: { async process({ sizes }: never) {
    return (sizes as number[]).map((size) => ({ size, bytes: png(size, size) }));
  } } });
  const r = await evil.uploadAvatar("a", {
    bytes: png(200, 200), idempotencyKey: key() });
  assert.equal(r.status, "failed_processing"); // eXIf still present
  assert.equal(evil.getAvatar("a").avatar, null);
});

test("replace: old variants deleted; delete: initials fallback returns", async () => {
  const storage = new FakeStorage();
  const svc = ready({ storage });
  await svc.uploadAvatar("a", { bytes: png(200, 200), idempotencyKey: key() });
  const second = await svc.uploadAvatar("a", {
    bytes: png(210, 210), idempotencyKey: key() });
  assert.equal(second.published, true);
  assert.equal(storage.map.size, 3); // old 3 gone, new 3 present

  const del = await svc.deleteAvatar("a");
  assert.equal(del.deleted, true);
  assert.equal(del.deletionPending, false);
  assert.equal(storage.map.size, 0);
  const pub = svc.getAvatar("a", "মিদুল হাওলাদার");
  assert.equal(pub.avatar, null);
  assert.equal(pub.initials, "মিহা"); // first grapheme of each of two words
  const delAgain = await svc.deleteAvatar("a");
  assert.equal(delAgain.deleted, false); // honest, not fake success
});

test("delete with failing storage reports deletionPending", async () => {
  const storage = new FakeStorage();
  const svc = ready({ storage });
  await svc.uploadAvatar("a", { bytes: png(200, 200), idempotencyKey: key() });
  storage.failDelete = true;
  const del = await svc.deleteAvatar("a");
  assert.equal(del.deleted, true);
  assert.equal(del.deletionPending, true);
  assert.equal(svc.getAvatar("a").avatar, null); // pointer still cleared
});

test("idempotency replay/conflict and same-photo dedupe", async () => {
  const svc = ready();
  const k = key();
  const first = await svc.uploadAvatar("a", {
    bytes: png(200, 200), idempotencyKey: k });
  const replay = await svc.uploadAvatar("a", {
    bytes: png(200, 200), idempotencyKey: k });
  assert.equal(replay.replayed, true);
  assert.equal(replay.assetId, first.assetId);
  await rejects(svc.uploadAvatar("a", {
    bytes: png(201, 201), idempotencyKey: k }), "IDEMPOTENCY_CONFLICT");
  const deduped = await svc.uploadAvatar("a", {
    bytes: png(200, 200), idempotencyKey: key() });
  assert.equal(deduped.deduped, true);
  assert.equal(deduped.assetId, first.assetId);
  // Another account reusing the same key gets its own upload.
  const other = await svc.uploadAvatar("b", {
    bytes: png(200, 200), idempotencyKey: k });
  assert.equal(other.published, true);
  assert.notEqual(other.assetId, first.assetId);
});

test("ownership: mass-assignment fields and bad actor rejected", async () => {
  const svc = ready();
  for (const extra of [{ accountId: "victim" }, { ownerId: "victim" },
                       { status: "published" }, { avatarUrl: "https://x/y" },
                       { storageKey: "avatars/x" }])
    await rejects(svc.uploadAvatar("a", {
      bytes: png(200, 200), idempotencyKey: key(), ...extra } as never),
      "VALIDATION_ERROR");
  await rejects(svc.uploadAvatar("", {
    bytes: png(200, 200), idempotencyKey: key() }), "AVATAR_ACCESS_DENIED");
  // Declared type must match the bytes.
  await rejects(svc.uploadAvatar("a", {
    bytes: png(200, 200), declaredContentType: "image/jpeg",
    idempotencyKey: key() }), "IMAGE_TYPE_MISMATCH");
});

test("crop validation", async () => {
  const svc = ready();
  const ok = await svc.uploadAvatar("a", { bytes: png(200, 200),
    crop: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 },
    idempotencyKey: key() });
  assert.equal(ok.published, true);
  for (const crop of [{ x: -0.1, y: 0, width: 0.5, height: 0.5 },
                      { x: 0.8, y: 0, width: 0.5, height: 0.5 },
                      { x: 0, y: 0, width: 0, height: 0.5 },
                      { x: 0, y: 0, width: 0.01, height: 0.5 }])
    await rejects(svc.uploadAvatar("a", {
      bytes: png(210, 210), crop, idempotencyKey: key() }),
      "VALIDATION_ERROR");
});

test("rate limit: concurrent burst cannot exceed the budget", async () => {
  const svc = ready({ rateLimit: { maxUploads: 3, windowMs: 60_000 } });
  const attempts = await Promise.allSettled(
    Array.from({ length: 10 }, (_, i) => svc.uploadAvatar("a", {
      bytes: png(200 + i, 200), idempotencyKey: key() })));
  const limited = attempts.filter((r) => r.status === "rejected" &&
    (r.reason as AvatarError).code === "UPLOAD_RATE_LIMITED");
  assert.equal(limited.length, 7);
  assert.equal(attempts.filter((r) => r.status === "fulfilled").length, 3);
});

test("kill-switch blocks uploads, reads still work, audited", async () => {
  const svc = ready();
  await svc.uploadAvatar("a", { bytes: png(200, 200), idempotencyKey: key() });
  svc.setUploadsEnabled("ops-1", false, "abuse investigation");
  await rejects(svc.uploadAvatar("a", {
    bytes: png(210, 210), idempotencyKey: key() }), "MODULE_DISABLED");
  assert.ok(svc.getAvatar("a").avatar);
  assert.ok(svc.auditLog().some((e) => e.action === "uploads_disabled"));
  assert.ok(svc.auditLog().every((e) => !JSON.stringify(e).includes("Exif")));
});

test("no publicBaseUrl: url is null, never guessed", async () => {
  const svc = new AvatarService({ storage: new FakeStorage(),
    processor: fakeProcessor, scanner: cleanScanner });
  const r = await svc.uploadAvatar("a", {
    bytes: png(200, 200), idempotencyKey: key() });
  assert.equal(r.published, true);
  assert.ok(r.avatar?.variants.every((v) => v.url === null));
});

test("initials: Bangla graphemes and edge cases", () => {
  assert.equal(initialsFor("Midul Howlader"), "MH");
  assert.equal(initialsFor("ক্ষমা রহমান"), "ক্ষর");
  assert.equal(initialsFor("  "), null);
  assert.equal(initialsFor(null), null);
  assert.equal(initialsFor("একক"), "এ");
});
