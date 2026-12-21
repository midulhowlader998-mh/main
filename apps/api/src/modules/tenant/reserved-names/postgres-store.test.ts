import { test } from "node:test";
import assert from "node:assert/strict";
import { PostgresReservedNamesStore } from "./postgres-store.ts";
import { ReservedNamesService } from "./service.ts";

// Recording fake pool: proves SQL shape/params and row mapping.
// No live PostgreSQL exists here; server proof is not claimed.
function fakeDb(handlers: { match: string; rows: any[]; rowCount?: number }[]) {
  const calls: { sql: string; params: unknown[] }[] = [];
  return {
    calls,
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      const handler = handlers.find((h) => sql.includes(h.match));
      return {
        rows: handler?.rows ?? [],
        rowCount: handler?.rowCount ?? handler?.rows.length ?? 0,
      };
    },
    async transaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      return fn(this);
    },
  };
}

test("postgres store: hydrate, add, remove, audit over recording fake", async () => {
  const db = fakeDb([
    {
      match: "FROM tenant_reserved_names ORDER",
      rows: [{
        name: "brandx", category: "authority",
        contexts: ["handle"], added_by: "ops-1", reason: "brand",
        added_at: new Date("2026-12-21T00:00:00Z"),
      }],
    },
    { match: "DELETE FROM tenant_reserved_names", rows: [], rowCount: 1 },
    {
      match: "FROM tenant_reserved_names_audit",
      rows: [{
        id: "rn_1", at: "2026-12-21T00:00:00.000Z", actor_id: "ops-1",
        action: "reserved.added", name: "brandx",
        detail: JSON.stringify({ reason: "brand" }),
      }],
    },
  ]);
  const store = new PostgresReservedNamesStore(db as never);
  const service = new ReservedNamesService({ store });
  await service.hydrate();
  assert.equal((await service.check("handle", "brandx")).status, "reserved");
  assert.equal((await service.check("subdomain", "brandx")).status, "allowed");

  await service.addDynamic({ name: "brandz", by: "ops-1", reason: "brand" });
  const insert = db.calls.find((c) =>
    c.sql.includes("INSERT INTO tenant_reserved_names ("));
  assert.ok(insert);
  assert.match(insert.sql, /ON CONFLICT \(name\) DO NOTHING/);
  assert.deepEqual(insert.params.slice(0, 5),
    ["brandz", "authority", "[]", "ops-1", "brand"]);
  assert.ok(db.calls.some((c) =>
    c.sql.includes("INSERT INTO tenant_reserved_names_audit")));

  const removed = await service.removeDynamic({
    name: "brandx", by: "ops-1", reason: "released",
  });
  assert.equal(removed.name, "brandx");
  const audit = await service.auditLog();
  assert.equal(audit[0]?.action, "reserved.added");
  assert.deepEqual(audit[0]?.detail, { reason: "brand" });
  // Every value travelled as a parameter, never interpolated.
  for (const call of db.calls) {
    assert.ok(!call.sql.includes("brandx") && !call.sql.includes("brandz"),
      call.sql);
  }
});

test("postgres store: constructor refuses a non-adapter", () => {
  assert.throws(
    () => new PostgresReservedNamesStore({} as never),
    /packages\/db adapter/,
  );
});
