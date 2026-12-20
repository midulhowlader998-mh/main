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

/**
 * SEC-27: render-time URL allowlist. Write-path validation requires
 * https/mailto, but stored/imported blocks must not be trusted — a
 * `javascript:`/`data:`/`vbscript:`/protocol-relative href or src is
 * dropped here, never emitted live. Returns the normalized URL or null.
 * Control characters/whitespace anywhere reject the value outright
 * (browsers strip them, which is how "java\tscript:" smuggles a scheme).
 */
export function safeRenderUrl(value, { schemes = ["https:", "mailto:"] } = {}) {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) return null;
  if (/[\u0000-\u0020\u007f\\]/.test(value)) return null;
  let u;
  try { u = new URL(value); } catch { return null; }
  if (!schemes.includes(u.protocol)) return null;
  if (u.protocol === "https:") {
    if (!u.hostname || u.username || u.password) return null;
  } else if (u.protocol === "mailto:") {
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(u.pathname)) return null;
  }
  return u.href;
}
const safeLink = (v) => safeRenderUrl(v);
const safeImageSrc = (v) => safeRenderUrl(v, { schemes: ["https:"] });
const arr = (v) => (Array.isArray(v) ? v : []);

export function renderPage(store, siteId, pageSlug, { viewerId = null, isMember = false } = {}) {
  store.killSwitch.assertEnabled("publicRendering");
  const site = store.getSite(siteId);
  const role = store.roleOf(site, viewerId);
  const staff = role && ["editor", "admin", "owner"].includes(role);
  if (site.status === "suspended") fail("SITE_SUSPENDED", "this site is suspended");
  if (site.status !== "published" && !staff) fail("NOT_FOUND", "site is not published");
  const page = store.listPages(siteId).find((p) => p.slug === pageSlug);
  if (!page || (page.status !== "published" && !staff)) fail("NOT_FOUND", `no published page: ${pageSlug}`);

  // SEC-22: depth cap so imported/direct-call trees cannot stack-overflow
  // resolve() the way blocksToHtml already refuses to.
  const resolve = (blocks, depth = 0) => {
    if (!Array.isArray(blocks) || depth > 10) return [];
    return blocks.map((block) => {
    const p = block.props ?? {};
    if (block.type === "content-list" || LIST_BLOCK_TYPES[block.type]) {
      const typeSlug = block.type === "content-list" ? p.contentType : LIST_BLOCK_TYPES[block.type];
      const { items, total } = store.queryEntries(siteId,
        { typeSlug, viewerId, isMember, limit: p.limit ?? 10, taxonomy: p.taxonomy ?? null, termSlug: p.termSlug ?? null });
      return { type: block.type, props: p, resolved: { typeSlug, total,
        items: items.map((e) => ({ id: e.id, slug: e.slug, title: e.title, fields: e.fields, terms: e.terms })) } };
    }
    if (block.type === "columns")
      return { type: "columns", props: {}, columns: (Array.isArray(p.columns) ? p.columns : []).map((col) => resolve(col, depth + 1)) };
    if (block.type === "membership-gate" && !isMember && !staff)
      return { type: block.type, props: { planSlug: p.planSlug, teaser: p.teaser ?? null }, locked: true };
    return { type: block.type, props: p };
    });
  };

  const tree = resolve(page.blocks);
  return { site: { id: site.id, slug: site.slug, name: site.name, locale: site.locale },
    page: { slug: page.slug, title: page.title, seo: page.seo }, blocks: tree,
    menus: store.listMenus(siteId).map(({ slug, label, items }) => ({ slug, label, items })),
    html: blocksToHtml(tree) };
}

const MAX_RENDER_DEPTH = 10;
export function blocksToHtml(blocks, depth = 0) {
  if (!Array.isArray(blocks)) return "";
  if (depth > MAX_RENDER_DEPTH) return "<!-- block:depth-limit -->";
  return blocks.map((b) => {
    const p = (b && typeof b === "object" && b.props && typeof b.props === "object") ? b.props : {};
    switch (b?.type) {
      case "hero": {
        const href = p.ctaUrl ? safeLink(p.ctaUrl) : null;
        const cta = href
          ? `<a href="${escapeHtml(href)}">${escapeHtml(p.ctaLabel ?? "Learn more")}</a>`
          : (p.ctaUrl ? `<span>${escapeHtml(p.ctaLabel ?? "Learn more")}</span>` : "");
        return `<section class="hero"><h1>${escapeHtml(p.heading)}</h1>${p.subheading ? `<p>${escapeHtml(p.subheading)}</p>` : ""}${cta}</section>`;
      }
      case "heading": {
        const raw = Number(p.level ?? 2);
        const l = Number.isFinite(raw) ? Math.min(6, Math.max(1, Math.trunc(raw))) : 2;
        return `<h${l}>${escapeHtml(p.text)}</h${l}>`;
      }
      case "paragraph": return `<p>${escapeHtml(p.text)}</p>`;
      case "quote": return `<blockquote>${escapeHtml(p.text)}${p.citation ? `<cite>${escapeHtml(p.citation)}</cite>` : ""}</blockquote>`;
      case "image": {
        const src = safeImageSrc(p.src);
        return src ? `<img src="${escapeHtml(src)}" alt="${escapeHtml(p.alt)}" loading="lazy">` : "<!-- block:image -->";
      }
      case "cta": {
        const href = safeLink(p.url);
        return href
          ? `<a class="cta" href="${escapeHtml(href)}">${escapeHtml(p.label)}</a>`
          : `<span class="cta">${escapeHtml(p.label)}</span>`;
      }
      case "divider": return "<hr>";
      case "spacer": {
        const raw = Number(p.height ?? 24);
        const h = Number.isFinite(raw) ? Math.min(500, Math.max(0, raw)) : 24;
        return `<div style="height:${h}px"></div>`;
      }
      case "features": return `<ul class="features">${arr(p.items).map((i) => `<li><strong>${escapeHtml(i?.title)}</strong> ${escapeHtml(i?.text)}</li>`).join("")}</ul>`;
      case "faq": return arr(p.items).map((i) => `<details><summary>${escapeHtml(i?.question)}</summary><p>${escapeHtml(i?.answer)}</p></details>`).join("");
      case "testimonial": return `<blockquote>${escapeHtml(p.quote)}<cite>${escapeHtml(p.author)}</cite></blockquote>`;
      case "code": return `<pre><code>${escapeHtml(p.code)}</code></pre>`;
      case "table": return `<table><thead><tr>${arr(p.headers).map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead><tbody>${arr(p.rows).map((r) => `<tr>${arr(r).map((c) => `<td>${escapeHtml(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
      case "stats": return `<ul class="stats">${arr(p.items).map((i) => `<li><strong>${escapeHtml(i?.value)}</strong> ${escapeHtml(i?.label)}</li>`).join("")}</ul>`;
      case "columns": return `<div class="columns">${arr(b.columns).map((col) => `<div>${blocksToHtml(col, depth + 1)}</div>`).join("")}</div>`;
      case "content-list": case "job-list": case "classified-list": case "directory-search":
        return `<ul class="content-list">${arr(b.resolved?.items).map((i) => `<li data-slug="${escapeHtml(i?.slug)}">${escapeHtml(i?.title)}</li>`).join("")}</ul>`;
      case "membership-gate":
        return b.locked ? `<div class="membership-gate">${escapeHtml(p.teaser ?? "Members only")}</div>` : "";
      default:
        // Interactive blocks (form, booking-widget, embeds, search...) are
        // mounted by the frontend from the block tree; no fake markup here.
        return `<!-- block:${escapeHtml(b?.type)} -->`;
    }
  }).join("\n");
}
