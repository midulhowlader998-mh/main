/**
 * Wave 26: "my invites" + invite-by-email/handle over real HTTP.
 * The invite-by-identifier answer is uniform (existing / missing /
 * already-member indistinguishable); the invitee discovers the
 * invite via GET /api/v1/tenants/my-invites, no id handed around.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import { InMemoryIdentityRepository } from "../../modules/identity/memory-repository.ts";

class Client {
  constructor(base) { this.base = base; this.cookies = new Map(); }
  async req(method, path, body) {
    const h = {};
    if (this.cookies.size) {
      h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    if (!["GET", "HEAD"].includes(method)) {
      const token = [...this.cookies].find(([k]) => k.endsWith("csrf"))?.[1];
      if (token) h["x-csrf-token"] = token;
    }
    if (body !== undefined) h["content-type"] = "application/json";
    const res = await fetch(`${this.base}${path}`, {
      method, headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const setCookie of res.headers.getSetCookie()) {
      const [pair] = setCookie.split(";");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === "" || /max-age=0/i.test(setCookie)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const json = await res.json().catch(() => null);
    return { status: res.status, json, data: json?.data, error: json?.error };
  }
  get(p) { return this.req("GET", p); }
  post(p, body = {}) { return this.req("POST", p, body); }
}

const PASSWORD = "correct-horse-9";
async function makeUser(base, handle) {
  const client = new Client(base);
  const registered = await client.post("/api/v1/auth/register", {
    email: `${handle}@example.com`, handle, displayName: handle,
    password: PASSWORD, dateOfBirth: "2000-01-15",
    termsAccepted: true, termsVersion: "v1",
  });
  assert.equal(registered.status, 202, JSON.stringify(registered.json));
  const login = await client.post("/api/v1/auth/login", {
    email: `${handle}@example.com`, password: PASSWORD,
  });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  return { client, accountId: login.data.accountId };
}

test("invite by email/handle is uniform; invitee lists and accepts own invite", async () => {
  const identityRepo = new InMemoryIdentityRepository();
  const app = await createWiredApp({
    loadModuleCode: false, rateLimit: false,
    identityDeps: { repo: identityRepo },
  });
  const { port } = await app.start(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    const owner = await makeUser(base, "lead_h");
    const invitee = await makeUser(base, "rahim_h");
    const stranger = await makeUser(base, "stranger_h");
    // Invitee completes email verification (direct repo flip stands in
    // for the mailed-token flow, covered by identity tests).
    const account = await identityRepo.findAccountByEmail("rahim_h@example.com");
    account.emailVerified = true;
    account.status = "active";
    await identityRepo.updateAccount(account);

    const created = await owner.client.post("/api/v1/tenants", {
      slug: "shikhor-academy", kind: "school", displayName: "শিখর একাডেমি",
      idempotencyKey: "tenant-create-shikhor-academy",
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const tenantId = created.data.id;

    // Oracle probe over HTTP: existing, missing, already-member and
    // unverified targets all answer byte-identical data.
    const answers = [];
    for (const identifier of [
      "rahim_h@example.com", "ghost@example.com",
      "lead_h@example.com", "stranger_h@example.com",
    ]) {
      const res = await owner.client.post(
        `/api/v1/tenants/${tenantId}/members/invite`,
        { identifier, role: "member" });
      assert.equal(res.status, 202, JSON.stringify(res.json));
      answers.push(res.data);
    }
    for (const answer of answers) assert.deepEqual(answer, { inviteSent: true });

    // Only the verified invitee actually has an invite; the
    // unverified stranger and the owner see empty lists.
    const mine = await invitee.client.get("/api/v1/tenants/my-invites");
    assert.equal(mine.status, 200, JSON.stringify(mine.json));
    assert.equal(mine.data.invites.length, 1);
    assert.equal(mine.data.invites[0].tenantName, "শিখর একাডেমি");
    assert.equal(mine.data.invites[0].tenantSlug, "shikhor-academy");
    assert.equal(mine.data.invites[0].role, "member");
    assert.ok(mine.data.invites[0].expiresAt > new Date().toISOString());
    assert.deepEqual(
      (await stranger.client.get("/api/v1/tenants/my-invites")).data.invites, []);
    assert.deepEqual(
      (await owner.client.get("/api/v1/tenants/my-invites")).data.invites, []);

    // Unauthenticated: refused, nothing listed.
    const anon = await new Client(base).get("/api/v1/tenants/my-invites");
    assert.equal(anon.status, 401);

    // Accept straight from the list — no out-of-band invite id.
    const accepted = await invitee.client.post(
      `/api/v1/tenants/invites/${mine.data.invites[0].id}/accept`, {});
    assert.equal(accepted.status, 201, JSON.stringify(accepted.json));
    assert.deepEqual(
      (await invitee.client.get("/api/v1/tenants/my-invites")).data.invites, []);
  } finally {
    await app.close();
  }
});
