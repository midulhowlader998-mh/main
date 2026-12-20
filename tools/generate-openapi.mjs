#!/usr/bin/env node
// Generate docs/api/openapi.json from the LIVE wired route table.
//
// Why boot the real app instead of parsing routes.* files: wiring
// overrides module-declared permissions, mounts some routes under
// different paths, and deliberately does not mount others (e.g.
// earning's internal payment-confirmed route). router.list() after
// createWiredApp() is the only truthful source — the same table
// GET /api/v1 (ops) and GET /api/v1/openapi.json serve from.
//
// The app is booted in-memory with no database/mail options, so the
// output never depends on DATABASE_URL or provider env. Nothing
// listens on a port.
//
// Usage:
//   node tools/generate-openapi.mjs           write docs/api/openapi.json
//   node tools/generate-openapi.mjs --check   exit 1 on drift (SPEC_DRIFT),
//                                             printing added/removed operations
//   node tools/generate-openapi.mjs --stdout  print the document, write nothing
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWiredApp } from "../apps/api/src/server/wiring.js";
import {
  buildOpenApiDocument,
  serializeOpenApiDocument,
  validateOpenApiDocument,
  operationKeys,
} from "../apps/api/src/server/openapi.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const OUT = path.join(root, "docs", "api", "openapi.json");
const args = new Set(process.argv.slice(2));
for (const arg of args) {
  if (!["--check", "--stdout"].includes(arg)) {
    console.error(`unknown argument: ${arg} (expected --check or --stdout)`);
    process.exit(2);
  }
}

const app = await createWiredApp({ rateLimit: { enabled: false } });
let doc;
try {
  doc = buildOpenApiDocument(app.router.list());
} finally {
  await app.close();
}

const problems = validateOpenApiDocument(doc);
if (problems.length) {
  console.error(`generated document is structurally unsound (${problems.length} problem(s)):`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}

const text = serializeOpenApiDocument(doc);
const ops = operationKeys(doc);
const summary =
  `${ops.length} operations, ${Object.keys(doc.paths).length} paths, ` +
  `${doc.tags.length} modules, ${Buffer.byteLength(text)} bytes`;

if (args.has("--stdout")) {
  process.stdout.write(text);
  console.error(`openapi: ${summary} (stdout, nothing written)`);
  process.exit(0);
}

if (args.has("--check")) {
  let committed = null;
  try {
    committed = await readFile(OUT, "utf8");
  } catch {
    console.error(`SPEC_DRIFT: ${path.relative(root, OUT)} does not exist; run: npm run openapi:generate`);
    process.exit(1);
  }
  if (committed === text) {
    console.log(`openapi:check ok — ${summary}, no drift`);
    process.exit(0);
  }
  // Name the drift in operation terms, not a raw byte diff.
  let oldOps = [];
  try {
    oldOps = operationKeys(JSON.parse(committed));
  } catch {
    console.error("SPEC_DRIFT: committed openapi.json is not valid JSON; regenerate it");
    process.exit(1);
  }
  const added = ops.filter((k) => !oldOps.includes(k));
  const removed = oldOps.filter((k) => !ops.includes(k));
  console.error(`SPEC_DRIFT: docs/api/openapi.json does not match the live route table (${summary})`);
  for (const k of added) console.error(`  + undocumented operation: ${k}`);
  for (const k of removed) console.error(`  - documented but not mounted: ${k}`);
  if (!added.length && !removed.length) {
    console.error("  (same operations; permissions/descriptions/components changed)");
  }
  console.error("run: npm run openapi:generate");
  process.exit(1);
}

await mkdir(path.dirname(OUT), { recursive: true });
await writeFile(OUT, text);
console.log(`openapi: wrote ${path.relative(root, OUT)} — ${summary}`);
