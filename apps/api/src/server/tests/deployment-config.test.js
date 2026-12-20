/** Deployment config guardrails (Wave 15): Dockerfile / compose /
 * .env.example / docs/DEPLOYMENT.md stay honest and secret-free.
 * Liveness (/health) must never be confused with readiness
 * (/health/ready, 503 until durable persistence is injected). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../../../..");
const read = (p) => readFileSync(join(root, p), "utf8");

test("Dockerfile: api+web targets, non-root, liveness healthcheck only", () => {
  const df = read("Dockerfile");
  assert.match(df, /FROM node:24-alpine/);
  assert.match(df, /AS api\b/);
  assert.match(df, /AS web\b/);
  assert.equal((df.match(/^USER node$/gm) ?? []).length, 2, "both runtime stages non-root");
  assert.match(df, /HEALTHCHECK[\s\S]*?\/health'\)/);
  const active = df.split("\n").filter((l) => !l.trimStart().startsWith("#")).join("\n");
  assert.ok(!active.includes("/health/ready"), "readiness is not a container healthcheck");
  assert.ok(!/^(ARG|ENV)\s+\w*(PASSWORD|SECRET|TOKEN|KEY)/im.test(df), "no secret baked into image");
});

test(".dockerignore keeps secrets and tests out of images", () => {
  const di = read(".dockerignore");
  for (const line of [".env", "*.pem", "*.key", "**/tests"]) assert.ok(di.includes(line), line);
});

test(".env.example covers every configFromEnv var and holds no real secret", () => {
  const env = read(".env.example");
  const app = read("apps/api/src/server/app.js");
  const vars = new Set([...app.matchAll(/env\.([A-Z_]+)|envBool\(env, "([A-Z_]+)"|envInt\(env, "([A-Z_]+)"/g)]
    .map((m) => m[1] ?? m[2] ?? m[3]));
  assert.ok(vars.size >= 10, `found ${vars.size} env vars in configFromEnv`);
  for (const v of vars) assert.match(env, new RegExp(`^${v}=`, "m"), `${v} documented in .env.example`);
  for (const v of ["API_ORIGIN", "DATABASE_URL", "DATABASE_SSL_MODE", "POSTGRES_PASSWORD"])
    assert.match(env, new RegExp(`^${v}=`, "m"), v);
  // Secret-bearing vars must be empty placeholders, never values.
  assert.match(env, /^DATABASE_URL=$/m);
  assert.match(env, /^POSTGRES_PASSWORD=$/m);
  assert.ok(!/postgres:\/\/[^\s<]+:[^\s<@]+@/.test(env), "no credentialed connection string");
});

test("compose: no default password, liveness healthchecks, hardened", () => {
  const compose = read("docker-compose.yml");
  assert.match(compose, /POSTGRES_PASSWORD: \$\{POSTGRES_PASSWORD:\?/);
  const active = compose.split("\n").filter((l) => !l.trimStart().startsWith("#")).join("\n");
  assert.ok(!active.includes("/health/ready"), "no readiness healthcheck (comments may explain it)");
  assert.match(compose, /127\.0\.0\.1:4000\/health/);
  assert.equal((compose.match(/read_only: true/g) ?? []).length, 2);
  assert.equal((compose.match(/no-new-privileges:true/g) ?? []).length, 3);
});

test("deployment docs state the honest readiness position", () => {
  const docs = read("docs/DEPLOYMENT.md");
  assert.match(docs, /\/health\/ready/);
  assert.match(docs, /503/);
  assert.match(docs, /in-memory/i);
  assert.match(docs, /exactly one API replica/i);
  assert.match(docs, /livenessProbe/);
  assert.match(docs, /readinessProbe/);
});
