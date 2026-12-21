import { test } from "node:test";
import assert from "node:assert/strict";
import {
  RESERVED_NAMES_MANAGE,
  RESERVED_NAMES_READ,
  ReservedNamesError,
  ReservedNamesService,
  reservedNamesRoutes,
} from "./index.ts";
import type { TenantRoute, TenantRouteContext } from "../routes.ts";

function route(
  routes: TenantRoute[],
  method: string,
  path: string,
): TenantRoute {
  const found = routes.find((r) => r.method === method && r.path === path);
  assert.ok(found, `${method} ${path}`);
  return found;
}

function ctx(partial: Partial<TenantRouteContext>): TenantRouteContext {
  return {
    params: {}, body: {}, accountId: undefined, requestId: "req-1",
    ...partial,
  };
}

const codeOf = (code: string) => (err: unknown) =>
  err instanceof ReservedNamesError && err.code === code;

test("check route: authenticated, public verdict, unknown fields refused", async () => {
  const routes = reservedNamesRoutes(new ReservedNamesService());
  const check = route(routes, "POST", "/api/v1/reserved-names/check");
  assert.equal(check.permission, "authenticated");
  await assert.rejects(
    check.handler(ctx({ body: { context: "subdomain", name: "admin" } })),
    codeOf("PERMISSION_DENIED"),
  );
  const res = await check.handler(ctx({
    accountId: "acct-1", body: { context: "subdomain", name: "admin" },
  }));
  assert.equal(res.status, 200);
  const body = res.body as Record<string, unknown>;
  assert.equal(body.status, "reserved");
  assert.ok(!("matched" in body) && !("category" in body));
  await assert.rejects(
    check.handler(ctx({
      accountId: "acct-1",
      body: { context: "subdomain", name: "alo", by: "ops" },
    })),
    codeOf("VALIDATION_ERROR"),
  );
  await assert.rejects(
    check.handler(ctx({
      accountId: "acct-1", body: { context: "nope", name: "alo" },
    })),
    codeOf("VALIDATION_ERROR"),
  );
});

test("ops routes: permission re-checked in handler, body cannot grant it", async () => {
  const service = new ReservedNamesService();
  const routes = reservedNamesRoutes(service);
  const add = route(routes, "POST", "/api/v1/reserved-names/dynamic");
  const list = route(routes, "GET", "/api/v1/reserved-names");
  const remove = route(routes, "DELETE", "/api/v1/reserved-names/dynamic/:name");
  assert.equal(add.permission, RESERVED_NAMES_MANAGE);
  assert.equal(list.permission, RESERVED_NAMES_READ);

  // Authenticated but no grant, body claiming actor/permission: refused.
  await assert.rejects(
    add.handler(ctx({
      accountId: "acct-1",
      body: { name: "brandx", reason: "r", by: "ops-1" },
    })),
    codeOf("PERMISSION_DENIED"),
  );
  await assert.rejects(
    list.handler(ctx({ accountId: "acct-1" })),
    codeOf("PERMISSION_DENIED"),
  );

  const ops = {
    accountId: "ops-1",
    platformPermissions: [RESERVED_NAMES_MANAGE, RESERVED_NAMES_READ],
  };
  const created = await add.handler(ctx({
    ...ops, body: { name: "brandx", reason: "brand protection" },
  }));
  assert.equal(created.status, 201);
  // Actor recorded is the session account.
  const listed = await list.handler(ctx({ ...ops }));
  const listBody = listed.body as {
    staticCount: number;
    dynamic: { name: string; addedBy: string }[];
  };
  assert.equal(listBody.staticCount, 260);
  assert.deepEqual(
    listBody.dynamic.map((d) => [d.name, d.addedBy]),
    [["brandx", "ops-1"]],
  );
  const dup = await add.handler(ctx({
    ...ops, body: { name: "brandx", reason: "brand protection" },
  }));
  assert.equal(dup.status, 200);
  const removed = await remove.handler(ctx({
    ...ops, params: { name: "brandx" }, body: { reason: "released" },
  }));
  assert.equal(removed.status, 200);
  assert.equal((await service.check("subdomain", "brandx")).status, "allowed");
});
