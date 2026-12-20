import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWebServer, SECURITY_HEADERS } from "../server.mjs";

async function withWeb(rootDir, fn) {
  const web = await createWebServer({ apiOrigin: "off", rootDir });
  await new Promise((r) => web.listen(0, "127.0.0.1", r));
  try { return await fn(`http://127.0.0.1:${web.address().port}`); }
  finally { web.close(); }
}

test("SEC-18: dist only, symlink escape refused, headers, GET/HEAD only", async () => {
  const dir = await mkdtemp(join(tmpdir(), "main-web-sec-"));
  try {
    await mkdir(join(dir, "dist", "src"), { recursive: true });
    await writeFile(join(dir, "dist", "index.html"), "<html>shell</html>");
    await writeFile(join(dir, "dist", "src", "app.js"), "export {};");
    await writeFile(join(dir, "secret.txt"), "source-tree secret");
    await symlink(join(dir, "secret.txt"), join(dir, "dist", "leak.txt"));
    await symlink("/etc/hostname", join(dir, "dist", "host.txt"));

    await withWeb(dir, async (base) => {
      const home = await fetch(`${base}/`);
      assert.equal(home.status, 200);
      assert.match(await home.text(), /shell/);
      for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
        assert.equal(home.headers.get(name), value, name);
      }
      assert.equal((await fetch(`${base}/src/app.js`)).status, 200);
      // Symlinks escaping dist/ are refused (Wave 17 probe served them).
      assert.equal((await fetch(`${base}/leak.txt`)).status, 404);
      assert.equal((await fetch(`${base}/host.txt`)).status, 404);
      // Source tree and traversal never served.
      assert.equal((await fetch(`${base}/secret.txt`)).status, 404);
      assert.equal((await fetch(`${base}/..%2fsecret.txt`)).status, 404);
      assert.equal((await fetch(`${base}/%2e%2e/secret.txt`)).status, 404);
      assert.equal((await fetch(`${base}/.env`)).status, 404);
      // Method limit on static files.
      const post = await fetch(`${base}/index.html`, { method: "POST" });
      assert.equal(post.status, 405);
      assert.equal(post.headers.get("allow"), "GET, HEAD");
      const head = await fetch(`${base}/`, { method: "HEAD" });
      assert.equal(head.status, 200);
      assert.equal(await head.text(), "");
    });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("SEC-18: missing dist is an honest 503, never the source tree", async () => {
  const dir = await mkdtemp(join(tmpdir(), "main-web-nodist-"));
  try {
    await writeFile(join(dir, "index.html"), "<html>source shell</html>");
    await writeFile(join(dir, "server.mjs"), "// source");
    await withWeb(dir, async (base) => {
      const res = await fetch(`${base}/`);
      assert.equal(res.status, 503);
      assert.match(await res.text(), /npm run build/);
      assert.equal((await fetch(`${base}/server.mjs`)).status, 503);
    });
  } finally { await rm(dir, { recursive: true, force: true }); }
});
