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
// The full document exceeds the auto-push per-file limit
// (tools/auto_push.py MAX_FILE_BYTES = 450 KiB), so — like the master
// plan, developer-doc volumes and quality schedule — the full file is
// gitignored and the canonical repo copy is an exact byte partition
// under docs/api/parts/ (line boundaries, each part <= 360,000 bytes;
// `cat docs/api/parts/openapi-part-*.txt` reproduces openapi.json).
// Generation always rewrites both; --check verifies the parts (and the
// full file when present) against the live route table.
//
// Usage:
//   node tools/generate-openapi.mjs           write openapi.json + parts/
//   node tools/generate-openapi.mjs --check   exit 1 on drift (SPEC_DRIFT),
//                                             printing added/removed operations
//   node tools/generate-openapi.mjs --stdout  print the document, write nothing
import { readFile, writeFile, mkdir, readdir, unlink } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWiredApp } from "../apps/api/src/server/wiring.js";
import {
  buildOpenApiDocument,
  serializeOpenApiDocument,
  validateOpenApiDocument,
  operationKeys,
} from "../apps/api/src/server/openapi.js";
// Aggregator merges the per-module override files under
// apps/api/src/server/openapi-overrides/ (Wave 28 split: the single
// file outgrew the auto-push per-file limit) and throws on a
// duplicate operation key across modules.
import { CORE_SCHEMA_OVERRIDES } from "../apps/api/src/server/openapi-overrides.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const OUT = path.join(root, "docs", "api", "openapi.json");
const PARTS_DIR = path.join(root, "docs", "api", "parts");
const PART_MAX_BYTES = 360_000; // same cap as developer-doc parts; push limit is 450 KiB
const partName = (i) => `openapi-part-${String(i + 1).padStart(2, "0")}.txt`;

// Exact byte partition at line boundaries: parts.join("") === text.
function splitIntoParts(text) {
  const parts = [];
  let current = "";
  let currentBytes = 0;
  for (const line of text.split(/(?<=\n)/)) {
    const lineBytes = Buffer.byteLength(line);
    if (current && currentBytes + lineBytes > PART_MAX_BYTES) {
      parts.push(current);
      current = "";
      currentBytes = 0;
    }
    current += line;
    currentBytes += lineBytes;
  }
  if (current) parts.push(current);
  return parts;
}

async function readCommittedParts() {
  let names;
  try {
    names = (await readdir(PARTS_DIR))
      .filter((n) => /^openapi-part-\d+\.txt$/.test(n))
      .sort();
  } catch {
    return null;
  }
  if (!names.length) return null;
  const chunks = [];
  for (const name of names) {
    chunks.push(await readFile(path.join(PARTS_DIR, name), "utf8"));
  }
  return chunks.join("");
}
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
  doc = buildOpenApiDocument(app.router.list(), { overrides: CORE_SCHEMA_OVERRIDES });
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
const documented = Object.values(doc.paths)
  .flatMap((item) => Object.values(item))
  .filter((op) => op["x-schema-status"] === "documented").length;
const summary =
  `${ops.length} operations (${documented} with real body schemas, ` +
  `${ops.length - documented} envelope-only), ` +
  `${Object.keys(doc.paths).length} paths, ` +
  `${doc.tags.length} modules, ${Buffer.byteLength(text)} bytes`;

if (args.has("--stdout")) {
  process.stdout.write(text);
  console.error(`openapi: ${summary} (stdout, nothing written)`);
  process.exit(0);
}

if (args.has("--check")) {
  // The parts are the committed copy; the full file is gitignored and
  // may be absent in a fresh clone, but when present it must agree too.
  const committed = await readCommittedParts();
  if (committed === null) {
    console.error(`SPEC_DRIFT: ${path.relative(root, PARTS_DIR)}/openapi-part-*.txt missing; run: npm run openapi:generate`);
    process.exit(1);
  }
  let full = null;
  try {
    full = await readFile(OUT, "utf8");
  } catch { /* absent in a fresh clone; parts above are the check */ }
  if (committed === text && (full === null || full === text)) {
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
  console.error(`SPEC_DRIFT: docs/api/parts (openapi.json) does not match the live route table (${summary})`);
  for (const k of added) console.error(`  + undocumented operation: ${k}`);
  for (const k of removed) console.error(`  - documented but not mounted: ${k}`);
  if (!added.length && !removed.length) {
    console.error("  (same operations; permissions/descriptions/components changed)");
  }
  console.error("run: npm run openapi:generate");
  process.exit(1);
}

await mkdir(PARTS_DIR, { recursive: true });
await writeFile(OUT, text);
const parts = splitIntoParts(text);
for (const [i, part] of parts.entries()) {
  await writeFile(path.join(PARTS_DIR, partName(i)), part);
}
// Remove stale parts from a previously larger document.
for (const name of await readdir(PARTS_DIR)) {
  if (/^openapi-part-\d+\.txt$/.test(name)
      && !parts.some((_, i) => partName(i) === name)) {
    await unlink(path.join(PARTS_DIR, name));
  }
}
console.log(`openapi: wrote ${path.relative(root, OUT)} + ${parts.length} part(s) in docs/api/parts/ — ${summary}`);
