import { fail } from "./errors.js";

/**
 * Render a published page to a safe block tree + escaped HTML for the basic
 * blocks. Dynamic blocks (content-list, job-list, ...) are resolved against
 * the store's public query, so drafts/private entries never leak. Unknown or
 * interactive blocks render as explicit placeholders — never fake content.
 */
export const escapeHtml = (s) => String(s ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");

const LIST_BLOCK_TYPES = { "job-list": "job", "classified-list": "classified", "directory-search": "listing" };

export function renderPage(store, siteId, pageSlug, { viewerId = null, isMember = false } = {}) {
  store.killSwitch.assertEnabled("publicRendering");
  const site = store.getSite(siteId);
  const role = store.roleOf(site, viewerId);
  const staff = role && ["editor", "admin", "owner"].includes(role);
  if (site.status === "suspended") fail("SITE_SUSPENDED", "this site is suspended");
  if (site.status !== "published" && !staff) fail("NOT_FOUND", "site is not published");
  const page = store.listPages(siteId).find((p) => p.slug === pageSlug);
  if (!page || (page.status !== "published" && !staff)) fail("NOT_FOUND", `no published page: ${pageSlug}`);

  const resolve = (blocks) => blocks.map((block) => {
    const p = block.props ?? {};
    if (block.type === "content-list" || LIST_BLOCK_TYPES[block.type]) {
      const typeSlug = block.type === "content-list" ? p.contentType : LIST_BLOCK_TYPES[block.type];
      const { items, total } = store.queryEntries(siteId,
        { typeSlug, viewerId, isMember, limit: p.limit ?? 10, taxonomy: p.taxonomy ?? null, termSlug: p.termSlug ?? null });
      return { type: block.type, props: p, resolved: { typeSlug, total,
        items: items.map((e) => ({ id: e.id, slug: e.slug, title: e.title, fields: e.fields, terms: e.terms })) } };
    }
    if (block.type === "columns")
      return { type: "columns", props: {}, columns: (p.columns ?? []).map((col) => resolve(col)) };
    if (block.type === "membership-gate" && !isMember && !staff)
      return { type: block.type, props: { planSlug: p.planSlug, teaser: p.teaser ?? null }, locked: true };
    return { type: block.type, props: p };
  });

  const tree = resolve(page.blocks);
  return { site: { id: site.id, slug: site.slug, name: site.name, locale: site.locale },
    page: { slug: page.slug, title: page.title, seo: page.seo }, blocks: tree,
    menus: store.listMenus(siteId).map(({ slug, label, items }) => ({ slug, label, items })),
    html: blocksToHtml(tree) };
}

export function blocksToHtml(blocks) {
  return blocks.map((b) => {
    const p = b.props ?? {};
    switch (b.type) {
      case "hero": return `<section class="hero"><h1>${escapeHtml(p.heading)}</h1>${p.subheading ? `<p>${escapeHtml(p.subheading)}</p>` : ""}${p.ctaUrl ? `<a href="${escapeHtml(p.ctaUrl)}">${escapeHtml(p.ctaLabel ?? "Learn more")}</a>` : ""}</section>`;
      case "heading": { const l = Math.min(6, Math.max(1, p.level ?? 2)); return `<h${l}>${escapeHtml(p.text)}</h${l}>`; }
      case "paragraph": return `<p>${escapeHtml(p.text)}</p>`;
      case "quote": return `<blockquote>${escapeHtml(p.text)}${p.citation ? `<cite>${escapeHtml(p.citation)}</cite>` : ""}</blockquote>`;
      case "image": return `<img src="${escapeHtml(p.src)}" alt="${escapeHtml(p.alt)}" loading="lazy">`;
      case "cta": return `<a class="cta" href="${escapeHtml(p.url)}">${escapeHtml(p.label)}</a>`;
      case "divider": return "<hr>";
      case "spacer": return `<div style="height:${Number(p.height ?? 24)}px"></div>`;
      case "features": return `<ul class="features">${(p.items ?? []).map((i) => `<li><strong>${escapeHtml(i.title)}</strong> ${escapeHtml(i.text)}</li>`).join("")}</ul>`;
      case "faq": return (p.items ?? []).map((i) => `<details><summary>${escapeHtml(i.question)}</summary><p>${escapeHtml(i.answer)}</p></details>`).join("");
      case "testimonial": return `<blockquote>${escapeHtml(p.quote)}<cite>${escapeHtml(p.author)}</cite></blockquote>`;
      case "code": return `<pre><code>${escapeHtml(p.code)}</code></pre>`;
      case "table": return `<table><thead><tr>${(p.headers ?? []).map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead><tbody>${(p.rows ?? []).map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
      case "stats": return `<ul class="stats">${(p.items ?? []).map((i) => `<li><strong>${escapeHtml(i.value)}</strong> ${escapeHtml(i.label)}</li>`).join("")}</ul>`;
      case "columns": return `<div class="columns">${(b.columns ?? []).map((col) => `<div>${blocksToHtml(col)}</div>`).join("")}</div>`;
      case "content-list": case "job-list": case "classified-list": case "directory-search":
        return `<ul class="content-list">${(b.resolved?.items ?? []).map((i) => `<li data-slug="${escapeHtml(i.slug)}">${escapeHtml(i.title)}</li>`).join("")}</ul>`;
      case "membership-gate":
        return b.locked ? `<div class="membership-gate">${escapeHtml(p.teaser ?? "Members only")}</div>` : "";
      default:
        // Interactive blocks (form, booking-widget, embeds, search...) are
        // mounted by the frontend from the block tree; no fake markup here.
        return `<!-- block:${escapeHtml(b.type)} -->`;
    }
  }).join("\n");
}
