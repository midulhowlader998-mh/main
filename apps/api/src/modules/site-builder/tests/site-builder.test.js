import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BLOCK_TYPES, KillSwitch, SITE_TEMPLATES, SiteBuilderStore, TEMPLATE_KINDS,
  blocksToHtml, renderPage, safeRenderUrl, slugify, validateBlocks, validateFieldValue,
} from "../index.js";

const OWNER = "owner1";
function makeStore(templateKind = "blog", over = {}) {
  const store = new SiteBuilderStore(over);
  const site = store.createSite({ ownerId: OWNER, slug: "my-site", name: "My Site", templateKind });
  return { store, site };
}
function publishSite(store, site) {
  store.transitionPage(OWNER, site.id, "home", "publish");
  return store.publishSite(OWNER, site.id);
}

test("catalog: 16 digital templates, each instantiates with types/pages/menu", () => {
  assert.equal(TEMPLATE_KINDS.length, 16);
  for (const kind of ["blog", "portfolio", "company", "landing-page", "jobs", "directory",
    "classified-digital", "booking", "membership", "podcast", "wiki", "helpdesk",
    "newsletter", "digital-store", "online-event", "documentation"])
    assert.ok(TEMPLATE_KINDS.includes(kind), kind);
  for (const t of SITE_TEMPLATES) {
    const store = new SiteBuilderStore();
    const site = store.createSite({ ownerId: OWNER, slug: `s-${t.kind}`, name: t.label, templateKind: t.kind });
    assert.ok(store.listContentTypes(site.id).length >= 1, t.kind);
    assert.ok(store.listPages(site.id).some((p) => p.slug === "home"), t.kind);
    assert.equal(store.listMenus(site.id).length, 1, t.kind);
    assert.equal(site.status, "draft");
  }
  assert.ok(BLOCK_TYPES.length >= 30);
});

test("forbidden kinds and under-18 audience are rejected", () => {
  const store = new SiteBuilderStore();
  for (const kind of ["real-estate", "restaurant", "hotel", "dating", "gambling", "social-feed", "physical-goods"])
    assert.throws(() => store.createSite({ ownerId: OWNER, slug: `x-${kind}`, name: "X Site", templateKind: kind }), /not allowed|unknown/);
  assert.throws(() => store.createSite({ ownerId: OWNER, slug: "kids", name: "Kids", templateKind: "blog", audienceMinAge: 13 }), /18-60/);
  assert.throws(() => store.createSite({ ownerId: OWNER, slug: "admin", name: "Admin", templateKind: "blog" }), /reserved|invalid/);
});

test("site publish requires published homepage; slug immutable; duplicate slug rejected", () => {
  const { store, site } = makeStore();
  assert.throws(() => store.publishSite(OWNER, site.id), /homepage/);
  assert.equal(publishSite(store, site).status, "published");
  assert.throws(() => store.createSite({ ownerId: "o2", slug: "my-site", name: "Copy", templateKind: "blog" }), /taken/);
  assert.throws(() => store.updateSite(OWNER, site.id, { slug: "renamed" }), /immutable/);
  assert.equal(store.unpublishSite(OWNER, site.id).status, "draft");
});

test("roles: author writes own, cannot publish or edit others; viewer cannot write", () => {
  const { store, site } = makeStore();
  store.addMember(OWNER, site.id, { userId: "author1", role: "author" });
  store.addMember(OWNER, site.id, { userId: "author2", role: "author" });
  store.addMember(OWNER, site.id, { userId: "viewer1", role: "viewer" });
  assert.throws(() => store.addMember(OWNER, site.id, { userId: "x", role: "owner" }), /role/);
  const post = store.createEntry("author1", site.id, { typeSlug: "post", title: "Hello", fields: { body: "Text" } });
  assert.throws(() => store.updateEntry("author2", post.id, { title: "Hijack" }), /own entries/);
  assert.throws(() => store.transitionEntry("author1", post.id, "publish"), /editors/);
  assert.throws(() => store.createEntry("viewer1", site.id, { typeSlug: "post", title: "No", fields: { body: "x" } }), /author/);
  assert.equal(store.transitionEntry("author1", post.id, "submit").status, "in_review");
  assert.equal(store.transitionEntry(OWNER, post.id, "publish").status, "published");
  assert.throws(() => store.transitionEntry(OWNER, post.id, "publish"), /cannot publish/);
});

test("field validation: types, required, unknown fields, money, select options", () => {
  const { store, site } = makeStore("digital-store");
  const good = { description: "Ebook", price: { amountMinor: 1299, currency: "USD" }, "delivery-type": "download" };
  const item = store.createEntry(OWNER, site.id, { typeSlug: "digital-product", title: "Ebook", fields: good });
  assert.equal(item.slug, "ebook");
  assert.throws(() => store.createEntry(OWNER, site.id, { typeSlug: "digital-product", title: "Bad",
    fields: { ...good, price: { amountMinor: 12.5, currency: "USD" } } }), /amountMinor/);
  assert.throws(() => store.createEntry(OWNER, site.id, { typeSlug: "digital-product", title: "Bad",
    fields: { ...good, "delivery-type": "shipping" } }), /delivery-type/);
  assert.throws(() => store.createEntry(OWNER, site.id, { typeSlug: "digital-product", title: "Bad",
    fields: { ...good, weight: 3 } }), /unknown field/);
  assert.throws(() => store.createEntry(OWNER, site.id, { typeSlug: "digital-product", title: "Bad",
    fields: { price: good.price, "delivery-type": "download" } }), /description is required/);
  assert.ok(validateFieldValue({ slug: "r", type: "rating" }, 9).length > 0);
  assert.equal(validateFieldValue({ slug: "c", type: "color" }, "#00aa55").length, 0);
});

test("digital-only enforcement on jobs/booking/event field values", () => {
  const jobs = makeStore("jobs");
  assert.throws(() => jobs.store.createEntry(OWNER, jobs.site.id, { typeSlug: "job", title: "Office job",
    fields: { company: "Acme", "location-type": "onsite", "employment-type": "full-time",
      description: "x", "apply-url": "https://example.com/apply" } }), /location-type/);
  const booking = makeStore("booking");
  assert.throws(() => booking.store.createEntry(OWNER, booking.site.id, { typeSlug: "bookable-service", title: "Massage",
    fields: { summary: "x", "service-mode": "in-person", "duration-minutes": 60,
      price: { amountMinor: 100, currency: "USD" } } }), /service-mode/);
});

test("custom content types: validation, relation, unique, field-in-use protection", () => {
  const { store, site } = makeStore();
  assert.throws(() => store.createContentType(OWNER, site.id,
    { slug: "property", label: "Property", fields: [] }), /not allowed/);
  store.createContentType(OWNER, site.id, { slug: "author-profile", label: "Author profile",
    fields: [{ slug: "bio", type: "textarea", required: true }, { slug: "handle", type: "text", unique: true }] });
  const a = store.createEntry(OWNER, site.id, { typeSlug: "author-profile", title: "Ann", fields: { bio: "Hi", handle: "ann" } });
  assert.throws(() => store.createEntry(OWNER, site.id,
    { typeSlug: "author-profile", title: "Ann 2", fields: { bio: "Hi", handle: "ann" } }), /unique/);
  store.createContentType(OWNER, site.id, { slug: "review", label: "Review",
    fields: [{ slug: "subject", type: "relation", relationType: "author-profile", required: true },
             { slug: "stars", type: "rating", required: true }] });
  assert.ok(store.createEntry(OWNER, site.id, { typeSlug: "review", title: "Great", fields: { subject: a.id, stars: 5 } }));
  assert.throws(() => store.createEntry(OWNER, site.id,
    { typeSlug: "review", title: "Bad", fields: { subject: "missing", stars: 5 } }), /reference/);
  assert.throws(() => store.deleteContentType(OWNER, site.id, "review"), /has entries/);
  assert.throws(() => store.updateContentType(OWNER, site.id, "author-profile",
    { fields: [{ slug: "handle", type: "text" }] }), /has values/);
});

test("taxonomies: hierarchy, cycle prevention, term assignment rules", () => {
  const { store, site } = makeStore();
  store.createTerm(OWNER, site.id, "category", { name: "Tech" });
  store.createTerm(OWNER, site.id, "category", { name: "AI", parentSlug: "tech" });
  assert.throws(() => store.reparentTerm(OWNER, site.id, "category", "tech", "ai"), /ancestor/);
  assert.throws(() => store.createTerm(OWNER, site.id, "tag", { name: "X", parentSlug: "tech" }), /flat/);
  const post = store.createEntry(OWNER, site.id, { typeSlug: "post", title: "AI news",
    fields: { body: "x" }, terms: { category: ["ai"] } });
  assert.deepEqual(post.terms, { category: ["ai"] });
  assert.throws(() => store.createEntry(OWNER, site.id, { typeSlug: "post", title: "Bad",
    fields: { body: "x" }, terms: { category: ["nope"] } }), /term not found/);
  store.deleteTerm(OWNER, site.id, "category", "ai");
  assert.deepEqual(store.getEntry(post.id).terms.category, []);
});

test("entry lifecycle: schedule + publishDue, revisions + restore, slug dedupe", () => {
  let now = "2026-01-01T00:00:00.000Z";
  const { store, site } = makeStore("blog", { now: () => now });
  const p1 = store.createEntry(OWNER, site.id, { typeSlug: "post", title: "Same Title", fields: { body: "v1" } });
  const p2 = store.createEntry(OWNER, site.id, { typeSlug: "post", title: "Same Title", fields: { body: "v1" } });
  assert.equal(p1.slug, "same-title"); assert.equal(p2.slug, "same-title-2");
  store.updateEntry(OWNER, p1.id, { fields: { body: "v2" } });
  assert.equal(store.getEntry(p1.id).revisions.length, 1);
  assert.equal(store.restoreRevision(OWNER, p1.id, 0).fields.body, "v1");
  const scheduled = store.transitionEntry(OWNER, p1.id, "publish", { publishAt: "2026-01-02T00:00:00.000Z" });
  assert.equal(scheduled.status, "scheduled");
  assert.equal(store.publishDue(now), 0);
  now = "2026-01-03T00:00:00.000Z";
  assert.equal(store.publishDue(now), 1);
  assert.equal(store.getEntry(p1.id).status, "published");
});

test("public query hides drafts/private, members visibility, search + taxonomy filter", () => {
  const { store, site } = makeStore();
  const pub = store.createEntry(OWNER, site.id, { typeSlug: "post", title: "Public post", fields: { body: "hello world" } });
  store.createEntry(OWNER, site.id, { typeSlug: "post", title: "Draft post", fields: { body: "secret draft" } });
  const mem = store.createEntry(OWNER, site.id, { typeSlug: "post", title: "Members post",
    fields: { body: "members only" }, visibility: "members" });
  const priv = store.createEntry(OWNER, site.id, { typeSlug: "post", title: "Private post",
    fields: { body: "private" }, visibility: "private" });
  for (const e of [pub, mem, priv]) store.transitionEntry(OWNER, e.id, "publish");
  assert.equal(store.queryEntries(site.id).total, 0); // site not published yet
  publishSite(store, site);
  assert.deepEqual(store.queryEntries(site.id).items.map((e) => e.title), ["Public post"]);
  assert.equal(store.queryEntries(site.id, { isMember: true }).total, 2);
  assert.equal(store.queryEntries(site.id, { viewerId: OWNER }).total, 3);
  assert.equal(store.queryEntries(site.id, { search: "hello" }).total, 1);
  assert.throws(() => store.queryEntries(site.id, { includeDrafts: true }), /editor/);
  assert.equal(store.queryEntries(site.id, { viewerId: OWNER, includeDrafts: true }).total, 4);
});

test("blocks: validation rejects raw HTML, javascript URLs, bad embeds, deep nesting", () => {
  assert.equal(validateBlocks([{ type: "hero", props: { heading: "Hi" } }]).ok, true);
  assert.equal(validateBlocks([{ type: "paragraph", props: { text: "x", html: "<script>1</script>" } }]).ok, false);
  assert.equal(validateBlocks([{ type: "cta", props: { label: "Go", url: "javascript:alert(1)" } }]).ok, false);
  assert.equal(validateBlocks([{ type: "embed", props: { provider: "youtube", url: "https://evil.example/x" } }]).ok, false);
  assert.equal(validateBlocks([{ type: "embed", props: { provider: "youtube", url: "https://www.youtube.com/embed/abc" } }]).ok, true);
  assert.equal(validateBlocks([{ type: "form", props: { formKind: "lead", fields: ["password"] } }]).ok, false);
  assert.equal(validateBlocks([{ type: "nope", props: {} }]).ok, false);
  assert.equal(validateBlocks([{ type: "image", props: { src: "https://example.com/a.png" } }]).ok, false); // alt required
  const deep = { type: "columns", props: { columns: [[{ type: "columns", props: { columns: [[
    { type: "columns", props: { columns: [[{ type: "paragraph", props: { text: "x" } }], []] } }], []] } }], []] } };
  assert.equal(validateBlocks([deep]).ok, false);
  assert.equal(validateBlocks([{ type: "content-list", props: { contentType: "ghost" } }],
    { contentTypes: new Set(["post"]) }).ok, false);
});

test("pages/menus: homepage protection, menu target validation", () => {
  const { store, site } = makeStore();
  publishSite(store, site);
  assert.throws(() => store.deletePage(OWNER, site.id, "home"), /homepage/);
  assert.throws(() => store.transitionPage(OWNER, site.id, "home", "archive"), /homepage/);
  assert.throws(() => store.upsertMenu(OWNER, site.id,
    { slug: "footer", label: "Footer", items: [{ label: "Ghost", pageSlug: "ghost" }] }), /not found/);
  const menu = store.upsertMenu(OWNER, site.id, { slug: "footer", label: "Footer",
    items: [{ label: "About", pageSlug: "about" }, { label: "Web", url: "https://example.com" }] });
  assert.equal(menu.items.length, 2);
});

test("render: resolves content lists, escapes HTML, locks membership gate, hides drafts", () => {
  const { store, site } = makeStore();
  const post = store.createEntry(OWNER, site.id, { typeSlug: "post", title: "<script>alert(1)</script>", fields: { body: "x" } });
  store.createEntry(OWNER, site.id, { typeSlug: "post", title: "Unpublished draft", fields: { body: "x" } });
  store.transitionEntry(OWNER, post.id, "publish");
  assert.throws(() => renderPage(store, site.id, "home"), /not published/);
  publishSite(store, site);
  const out = renderPage(store, site.id, "home");
  assert.ok(out.html.includes("&lt;script&gt;"));
  assert.ok(!out.html.includes("Unpublished draft"));
  const listBlock = out.blocks.find((b) => b.type === "content-list");
  assert.equal(listBlock.resolved.total, 1);

  const mem = makeStore("membership");
  publishSite(mem.store, mem.site);
  const locked = renderPage(mem.store, mem.site.id, "home");
  assert.equal(locked.blocks.find((b) => b.type === "membership-gate").locked, true);
  const unlocked = renderPage(mem.store, mem.site.id, "home", { isMember: true });
  assert.equal(unlocked.blocks.find((b) => b.type === "membership-gate").locked, undefined);
});

test("domain: attach stays pending_dns until an external checker confirms", () => {
  const { store, site } = makeStore();
  const attached = store.attachDomain(OWNER, site.id, "blog.example.com");
  assert.equal(attached.status, "pending_dns");
  assert.ok(attached.txtValue.startsWith("site-verify="));
  assert.throws(() => store.verifyDomain(site.id), /external DNS checker/);
  assert.equal(store.verifyDomain(site.id, () => false).status, "pending_dns");
  assert.equal(store.verifyDomain(site.id, (host, name, value) =>
    host === "blog.example.com" && value === attached.txtValue).status, "verified");
  assert.throws(() => store.attachDomain(OWNER, site.id, "not a host"), /invalid hostname/);
});

test("suspend/lift: suspended site serves nothing publicly", () => {
  const { store, site } = makeStore();
  publishSite(store, site);
  assert.throws(() => store.suspendSite(site.id, { opsId: "ops1" }), /reason/);
  store.suspendSite(site.id, { opsId: "ops1", reason: "abuse report" });
  assert.throws(() => renderPage(store, site.id, "home"), /suspended/);
  assert.throws(() => store.publishSite(OWNER, site.id), /suspended/);
  assert.equal(store.liftSuspension(site.id, { opsId: "ops1" }).status, "published");
});

test("kill-switch: disabling blocks creation/publishing/rendering, reads still work", () => {
  const ks = new KillSwitch();
  const { store, site } = makeStore("blog", { killSwitch: ks });
  publishSite(store, site);
  assert.throws(() => ks.set("publishing", false, { by: "ops1" }), /reason/);
  ks.set("publishing", false, { by: "ops1", reason: "incident" });
  const post = store.createEntry(OWNER, site.id, { typeSlug: "post", title: "T", fields: { body: "x" } });
  assert.throws(() => store.transitionEntry(OWNER, post.id, "publish"), /disabled/);
  ks.set("publicRendering", false, { by: "ops1", reason: "incident" });
  assert.throws(() => renderPage(store, site.id, "home"), /disabled/);
  assert.equal(store.getSite(site.id).slug, "my-site"); // reads unaffected
  ks.set("module", false, { by: "ops1", reason: "full stop" });
  assert.throws(() => store.createEntry(OWNER, site.id, { typeSlug: "post", title: "T2", fields: { body: "x" } }), /disabled/);
  assert.equal(ks.snapshot().history.length, 3);
});

test("export/import blueprint round-trip lands as drafts", () => {
  const { store, site } = makeStore();
  store.createTerm(OWNER, site.id, "category", { name: "Tech" });
  const post = store.createEntry(OWNER, site.id, { typeSlug: "post", title: "Hello",
    fields: { body: "world" }, terms: { category: ["tech"] } });
  store.transitionEntry(OWNER, post.id, "publish");
  publishSite(store, site);
  const blueprint = store.exportSite(OWNER, site.id);
  const store2 = new SiteBuilderStore();
  const imported = store2.importSite("owner2", { slug: "imported", blueprint });
  assert.equal(imported.status, "draft");
  assert.equal(store2.queryEntries(imported.id, { viewerId: "owner2", includeDrafts: true }).total, 1);
  assert.equal(store2.queryEntries(imported.id).total, 0);
  assert.equal(store2.listTerms(imported.id, "category").length, 1);
  assert.throws(() => store2.importSite("owner2", { slug: "bad", blueprint: { format: "nope" } }), /blueprint/);
});

test("slugify + audit log", () => {
  assert.equal(slugify("Hello, World! 2026"), "hello-world-2026");
  const { store, site } = makeStore();
  publishSite(store, site);
  const actions = store.auditFor(site.id).map((a) => a.action);
  assert.ok(actions.includes("site.created") && actions.includes("site.published"));
});

test("SEC-27: render drops javascript:/data:/http hrefs and srcs, keeps https/mailto", () => {
  const bad = ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "java\tscript:alert(1)",
    " javascript:alert(1)", "data:text/html,<script>1</script>", "vbscript:msgbox(1)",
    "//evil.example/x", "http://example.com/x", "https://user:pass@example.com/",
    "https://exa mple.com/", "\\evil.example", "/relative/path", ""];
  for (const url of bad) {
    assert.equal(safeRenderUrl(url), null, url);
    const html = blocksToHtml([
      { type: "cta", props: { label: "Go", url } },
      { type: "hero", props: { heading: "H", ctaUrl: url, ctaLabel: "Go" } },
      { type: "image", props: { src: url, alt: "a" } },
    ]);
    assert.ok(!html.includes("href="), `${url} -> ${html}`);
    assert.ok(!html.includes("<img"), `${url} -> ${html}`);
    assert.ok(!/javascript:|vbscript:|data:text/i.test(html), html);
  }
  const good = blocksToHtml([
    { type: "cta", props: { label: "Go", url: "https://example.com/x?y=1" } },
    { type: "cta", props: { label: "Mail", url: "mailto:a@example.com" } },
    { type: "image", props: { src: "https://cdn.example.com/a.png", alt: "a" } },
  ]);
  assert.ok(good.includes('href="https://example.com/x?y=1"'));
  assert.ok(good.includes('href="mailto:a@example.com"'));
  assert.ok(good.includes('src="https://cdn.example.com/a.png"'));
  // mailto is a link scheme only, never an image src.
  assert.ok(!blocksToHtml([{ type: "image", props: { src: "mailto:a@example.com", alt: "a" } }]).includes("<img"));
});
test("SEC-27: render depth cap and malformed imported blocks do not crash", () => {
  let deep = [{ type: "paragraph", props: { text: "x" } }];
  for (let i = 0; i < 20000; i++) deep = [{ type: "columns", props: {}, columns: [deep] }];
  assert.ok(blocksToHtml(deep).includes("depth-limit"));
  assert.equal(blocksToHtml(null), "");
  assert.ok(blocksToHtml([{ type: "table", props: { headers: "x", rows: [null, ["a"]] } }]).includes("<td>a</td>"));
  assert.ok(blocksToHtml([{ type: "heading", props: { level: "x", text: "H" } }]).includes("<h2>H</h2>"));
});
