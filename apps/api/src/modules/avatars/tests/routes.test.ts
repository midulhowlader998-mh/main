import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { AvatarError } from "../errors.ts";
import { avatarRoutes } from "../routes.ts";
import { AvatarService } from "../service.ts";
import { FakeStorage, cleanScanner, fakeProcessor, png } from "./helpers.ts";

const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
let seq = 0;
const key = () => `route-key-${++seq}`;

test("routes: upload/get/delete happy path with session actor", async () => {
  const svc = new AvatarService({ storage: new FakeStorage(),
    processor: fakeProcessor, scanner: cleanScanner,
    publicBaseUrl: "https://cdn.example.com/avatars" });
  const routes = avatarRoutes(svc);
  const post = routes.find((r) => r.method === "POST")!;
  const res = await post.handler({ accountId: "acct-9", params: {},
    body: { imageBase64: b64(png(200, 200)), contentType: "image/png",
            idempotencyKey: key() } });
  assert.equal(res.status, 201);
  const get = routes.find((r) => r.path === "/api/v1/accounts/:id/avatar")!;
  const pub = await get.handler({ params: { id: "acct-9" } });
  assert.equal(pub.status, 200);
  assert.ok((pub.body as { avatar: unknown }).avatar);
  const del = routes.find((r) => r.method === "DELETE")!;
  const deleted = await del.handler({ accountId: "acct-9", params: {} });
  assert.equal((deleted.body as { deleted: boolean }).deleted, true);
});

test("routes: blocked storage answers 503, never fake success", async () => {
  const svc = new AvatarService(
    { processor: fakeProcessor, scanner: cleanScanner });
  const post = avatarRoutes(svc).find((r) => r.method === "POST")!;
  const res = await post.handler({ accountId: "a", params: {},
    body: { imageBase64: b64(png(200, 200)), idempotencyKey: key() } });
  assert.equal(res.status, 503);
  assert.equal((res.body as { published: boolean }).published, false);
});

test("routes: unauthenticated, mass-assignment, bad base64 rejected", async () => {
  const svc = new AvatarService({ storage: new FakeStorage(),
    processor: fakeProcessor, scanner: cleanScanner });
  const post = avatarRoutes(svc).find((r) => r.method === "POST")!;
  const code = async (ctx: never) => {
    try { await post.handler(ctx); } catch (e) {
      assert.ok(e instanceof AvatarError);
      return (e as AvatarError).code;
    }
    throw new Error("expected throw");
  };
  assert.equal(await code({ params: {}, body: {} } as never),
               "AVATAR_ACCESS_DENIED");
  assert.equal(await code({ accountId: "a", params: {}, body: {
    imageBase64: b64(png(200, 200)), accountId: "victim",
    idempotencyKey: key() } } as never), "VALIDATION_ERROR");
  assert.equal(await code({ accountId: "a", params: {}, body: {
    imageBase64: "!!!not-base64!!!", idempotencyKey: key() } } as never),
    "VALIDATION_ERROR");
  assert.equal(await code({ accountId: "a", params: {}, body: {
    imageBase64: b64(png(200, 200)) } } as never), "VALIDATION_ERROR");
  // Idempotency-Key header wins over a missing body key.
  const ok = await post.handler({ accountId: "a", params: {},
    headers: { "idempotency-key": key() },
    body: { imageBase64: b64(png(200, 200)) } });
  assert.equal(ok.status, 201);
});

test("migration: scan honesty, no original/EXIF columns, down drops both", () => {
  const up = readFileSync(new URL(
    "../migrations/0001_avatars.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_avatars.down.sql", import.meta.url), "utf8");
  assert.match(up, /CREATE TABLE IF NOT EXISTS media_assets/);
  assert.match(up, /CREATE TABLE IF NOT EXISTS avatar_current/);
  assert.match(up, /UNIQUE \(account_id, idempotency_key\)/);
  assert.match(up, /scan_status = 'clean' OR scan_waived/);
  assert.match(up, /scan_status <> 'infected'/);
  assert.ok(!/bytea|exif|gps|latitude|filename/i.test(
    up.replace(/--[^\n]*/g, "")));
  assert.match(down, /DROP TABLE IF EXISTS avatar_current/);
  assert.match(down, /DROP TABLE IF EXISTS media_assets/);
});
