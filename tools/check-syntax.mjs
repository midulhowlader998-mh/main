// Parse-check every source file with `node --check`, including files no
// test imports yet. Zero dependencies; runs in CI (syntax job) and locally
// via `npm run check:syntax`. Exits 1 and lists every broken file.
import { spawn } from "node:child_process";
import { readdir } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const ROOTS = ["apps", "packages", "tools"];
const EXTS = new Set([".js", ".mjs", ".ts"]);
const SKIP = new Set(["node_modules", ".git", "dist", "build", ".next"]);

async function collect(dir, out) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (SKIP.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await collect(path, out);
    else if (EXTS.has(entry.name.slice(entry.name.lastIndexOf(".")))) out.push(path);
  }
  return out;
}

function check(file) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--check", file], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => resolve({ file, err: String(e) }));
    child.on("close", (code) => resolve(code === 0 ? null : { file, err: err.trim() }));
  });
}

const files = [];
for (const dir of ROOTS) await collect(join(root, dir), files);
files.sort();

// Small pool: spawning one node per file serially is the slow path.
const failures = [];
let next = 0;
const poolSize = Math.min(16, Math.max(4, availableParallelism() * 2));
await Promise.all(
  Array.from({ length: poolSize }, async () => {
    while (next < files.length) {
      const failure = await check(files[next++]);
      if (failure) failures.push(failure);
    }
  }),
);

for (const { file, err } of failures) {
  console.error(`\n✗ ${file.slice(root.length)}\n${err}`);
}
console.log(`syntax: ${files.length - failures.length}/${files.length} files parse`);
process.exit(failures.length === 0 ? 0 : 1);
