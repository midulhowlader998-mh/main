import { BLOCK_TYPES, DIGITAL_DELIVERY_TYPES, FIELD_TYPES, FORBIDDEN_FULFILMENT, FORBIDDEN_KINDS } from "./catalog.js";

export const RESERVED_SLUGS = Object.freeze(new Set([
  "admin", "api", "app", "www", "login", "ops", "support", "main", "official",
  "developer", "themes", "plugins", "student", "billing", "wallet",
]));
const SLUG = /^[a-z][a-z0-9-]{0,62}$/;
// Reserved names apply to site slugs only (they become subdomains).
// Page/internal slugs live under the site path and may reuse them (e.g. /support).
export const isValidSlug = (s, { allowReserved = false } = {}) =>
  typeof s === "string" && SLUG.test(s) && !s.includes("--") && !s.endsWith("-") &&
  (allowReserved || !RESERVED_SLUGS.has(s));
export function slugify(text) {
  return String(text ?? "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 63).replace(/-+$/, "");
}
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export function validateUrl(v, { schemes = ["https:"] } = {}) {
  if (typeof v !== "string" || v.length > 2048) return false;
  try { const u = new URL(v); return schemes.includes(u.protocol) && Boolean(u.hostname); } catch { return false; }
}
export const isHostname = (h) =>
  typeof h === "string" && h.length <= 253 &&
  /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(h);

/** Explicit-kind digital-only gate. Free text is NOT policed (a blog may write about hotels). */
export function digitalOnlyErrors(kind, fields = {}) {
  const errors = [];
  if (kind && FORBIDDEN_KINDS.has(String(kind).toLowerCase()))
    errors.push(`kind is not allowed on this digital-only platform: ${kind}`);
  const check = (key, allowed) => {
    const v = fields?.[key];
    if (v === undefined || v === null) return;
    if (FORBIDDEN_FULFILMENT.has(String(v).toLowerCase()) || (allowed && !allowed.includes(v)))
      errors.push(`${key} must be digital/online, got: ${v}`);
  };
  check("delivery-type", DIGITAL_DELIVERY_TYPES);
  check("deliveryType", DIGITAL_DELIVERY_TYPES);
  check("fulfilment"); check("fulfillment"); check("shipping");
  check("location-type", ["remote", "online"]);
  check("service-mode", ["online", "remote"]);
  check("event-mode", ["online"]);
  return errors;
}

export function validateFieldDef(field) {
  const errors = [];
  if (!field || typeof field !== "object" || Array.isArray(field)) return ["field must be an object"];
  if (!isValidSlug(field.slug, { allowReserved: true }) || ["title", "slug", "status", "id"].includes(field.slug))
    errors.push(`invalid or reserved field slug: ${field.slug}`);
  if (!FIELD_TYPES.includes(field.type)) errors.push(`unknown field type: ${field.type}`);
  if (["select", "multiselect"].includes(field.type)) {
    if (!Array.isArray(field.options) || field.options.length === 0 ||
        field.options.some((o) => typeof o !== "string" || !o) ||
        new Set(field.options).size !== field.options.length)
      errors.push(`field ${field.slug}: select/multiselect needs unique non-empty string options`);
  }
  if (field.type === "relation" && !isValidSlug(field.relationType, { allowReserved: true }))
    errors.push(`field ${field.slug}: relation needs relationType (content type slug)`);
  for (const k of ["minLength", "maxLength", "min", "max"])
    if (field[k] !== undefined && (typeof field[k] !== "number" || Number.isNaN(field[k])))
      errors.push(`field ${field.slug}: ${k} must be a number`);
  if (field.minLength !== undefined && field.maxLength !== undefined && field.minLength > field.maxLength)
    errors.push(`field ${field.slug}: minLength > maxLength`);
  if (field.min !== undefined && field.max !== undefined && field.min > field.max)
    errors.push(`field ${field.slug}: min > max`);
  return errors;
}

export function validateFieldValue(field, value) {
  const errors = [];
  const label = field.slug;
  if (value === undefined || value === null || value === "") {
    if (field.required) errors.push(`${label} is required`);
    return errors;
  }
  const str = (max = 10000) => {
    if (typeof value !== "string") errors.push(`${label} must be a string`);
    else {
      if (value.length > (field.maxLength ?? max)) errors.push(`${label} exceeds maxLength`);
      if (field.minLength && value.length < field.minLength) errors.push(`${label} below minLength`);
    }
  };
  switch (field.type) {
    case "text": str(500); break;
    case "textarea": case "richtext": str(100000); break;
    case "number": case "integer": case "rating": {
      if (typeof value !== "number" || !Number.isFinite(value)) errors.push(`${label} must be a number`);
      else {
        if (field.type === "integer" && !Number.isInteger(value)) errors.push(`${label} must be an integer`);
        const min = field.type === "rating" ? (field.min ?? 0) : field.min;
        const max = field.type === "rating" ? (field.max ?? 5) : field.max;
        if (min !== undefined && value < min) errors.push(`${label} below min ${min}`);
        if (max !== undefined && value > max) errors.push(`${label} above max ${max}`);
      }
      break;
    }
    case "boolean": if (typeof value !== "boolean") errors.push(`${label} must be a boolean`); break;
    case "date": if (typeof value !== "string" || Number.isNaN(Date.parse(value)) || !/^\d{4}-\d{2}-\d{2}/.test(value)) errors.push(`${label} must be an ISO date`); break;
    case "datetime": if (typeof value !== "string" || Number.isNaN(Date.parse(value))) errors.push(`${label} must be an ISO datetime`); break;
    case "url": case "image": case "file": if (!validateUrl(value)) errors.push(`${label} must be an https URL`); break;
    case "email": if (typeof value !== "string" || !EMAIL.test(value)) errors.push(`${label} must be a valid email`); break;
    case "select": if (!field.options?.includes(value)) errors.push(`${label} must be one of: ${(field.options ?? []).join(", ")}`); break;
    case "multiselect":
      if (!Array.isArray(value) || value.some((v) => !field.options?.includes(v)) || new Set(value).size !== value.length)
        errors.push(`${label} must be a unique subset of its options`);
      break;
    case "relation": if (typeof value !== "string" || !value) errors.push(`${label} must be a related entry id`); break;
    case "money":
      if (!value || typeof value !== "object" || !Number.isInteger(value.amountMinor) || value.amountMinor < 0 ||
          typeof value.currency !== "string" || !/^[A-Z]{3}$/.test(value.currency))
        errors.push(`${label} must be {amountMinor: non-negative integer, currency: ISO 4217}`);
      break;
    case "color": if (typeof value !== "string" || !/^#[0-9a-fA-F]{6}$/.test(value)) errors.push(`${label} must be #rrggbb`); break;
    default: errors.push(`${label}: unknown type ${field.type}`);
  }
  return errors;
}

export function validateSeo(seo) {
  if (seo === undefined || seo === null) return [];
  if (typeof seo !== "object" || Array.isArray(seo)) return ["seo must be an object"];
  const errors = [];
  if (seo.title !== undefined && (typeof seo.title !== "string" || seo.title.length > 70)) errors.push("seo.title must be <= 70 chars");
  if (seo.description !== undefined && (typeof seo.description !== "string" || seo.description.length > 200)) errors.push("seo.description must be <= 200 chars");
  if (seo.canonicalUrl !== undefined && !validateUrl(seo.canonicalUrl)) errors.push("seo.canonicalUrl must be an https URL");
  if (seo.ogImage !== undefined && !validateUrl(seo.ogImage)) errors.push("seo.ogImage must be an https URL");
  if (seo.noindex !== undefined && typeof seo.noindex !== "boolean") errors.push("seo.noindex must be a boolean");
  return errors;
}

const EMBED_HOSTS = { youtube: ["www.youtube.com", "youtube.com", "www.youtube-nocookie.com"],
  vimeo: ["player.vimeo.com", "vimeo.com"], soundcloud: ["w.soundcloud.com", "soundcloud.com"],
  spotify: ["open.spotify.com"] };
const FORM_FIELDS = ["name", "email", "subject", "message", "phone", "company", "website", "budget", "date"];
const noRawHtml = (v, path, errors) => {
  if (Array.isArray(v)) return v.forEach((x, i) => noRawHtml(x, `${path}[${i}]`, errors));
  if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) {
    if (["html", "rawHtml", "script", "innerHTML"].includes(k) || /^on/i.test(k))
      errors.push(`${path}.${k}: raw HTML / event handlers are not allowed`);
    noRawHtml(x, `${path}.${k}`, errors);
  } else if (typeof v === "string" && /^\s*javascript:/i.test(v)) errors.push(`${path}: javascript: URLs are not allowed`);
};
const reqStr = (p, k, errors, max = 2000) => {
  if (typeof p[k] !== "string" || !p[k].trim() || p[k].length > max) errors.push(`props.${k} is required (<= ${max} chars)`);
};
const optUrl = (p, k, errors) => { if (p[k] !== undefined && !validateUrl(p[k], { schemes: ["https:", "mailto:"] })) errors.push(`props.${k} must be an https/mailto URL`); };
const items = (p, k, errors, max, check) => {
  if (!Array.isArray(p[k]) || p[k].length === 0 || p[k].length > max) { errors.push(`props.${k} must be 1-${max} items`); return; }
  p[k].forEach((it, i) => check(it ?? {}, i));
};

/** Validate a page's block tree. ctx.contentTypes: Set of slugs (optional). */
export function validateBlocks(blocks, { contentTypes = null, maxBlocks = 100, maxDepth = 3 } = {}) {
  const errors = [];
  let count = 0;
  const walk = (list, depth, path) => {
    if (!Array.isArray(list)) { errors.push(`${path} must be an array of blocks`); return; }
    if (depth > maxDepth) { errors.push(`${path}: block nesting deeper than ${maxDepth}`); return; }
    list.forEach((block, i) => {
      const at = `${path}[${i}]`;
      count += 1;
      if (count > maxBlocks) { errors.push(`too many blocks (max ${maxBlocks})`); return; }
      if (!block || typeof block !== "object" || !BLOCK_TYPES.includes(block.type)) {
        errors.push(`${at}: unknown block type ${block?.type}`); return;
      }
      const p = block.props ?? {};
      if (typeof p !== "object" || Array.isArray(p)) { errors.push(`${at}.props must be an object`); return; }
      noRawHtml(p, `${at}.props`, errors);
      const e = [];
      switch (block.type) {
        case "hero": reqStr(p, "heading", e, 200); optUrl(p, "ctaUrl", e); break;
        case "heading": reqStr(p, "text", e, 300); if (p.level !== undefined && (!Number.isInteger(p.level) || p.level < 1 || p.level > 6)) e.push("props.level must be 1-6"); break;
        case "paragraph": case "quote": reqStr(p, "text", e, 10000); break;
        case "image": if (!validateUrl(p.src)) e.push("props.src must be an https URL"); reqStr(p, "alt", e, 300); break;
        case "gallery": items(p, "images", e, 24, (im) => { if (!validateUrl(im.src)) e.push("gallery image src must be https"); if (!im.alt) e.push("gallery image alt is required"); }); break;
        case "video-embed":
          if (!["youtube", "vimeo"].includes(p.provider)) e.push("props.provider must be youtube or vimeo");
          if (typeof p.videoId !== "string" || !/^[A-Za-z0-9_-]{3,32}$/.test(p.videoId)) e.push("props.videoId is invalid");
          break;
        case "cta": reqStr(p, "label", e, 100); optUrl(p, "url", e); if (!p.url) e.push("props.url is required"); break;
        case "features": items(p, "items", e, 12, (it) => { if (!it.title || !it.text) e.push("feature needs title and text"); }); break;
        case "pricing": items(p, "plans", e, 6, (pl) => {
          if (!pl.name) e.push("plan needs a name");
          if (!Number.isInteger(pl.priceMinor) || pl.priceMinor < 0) e.push("plan priceMinor must be a non-negative integer");
          if (!/^[A-Z]{3}$/.test(pl.currency ?? "")) e.push("plan currency must be ISO 4217");
          if (!Array.isArray(pl.features)) e.push("plan features must be an array");
        }); break;
        case "testimonial": reqStr(p, "quote", e, 1000); reqStr(p, "author", e, 100); break;
        case "faq": items(p, "items", e, 30, (it) => { if (!it.question || !it.answer) e.push("faq item needs question and answer"); }); break;
        case "form":
          if (!["contact", "lead", "newsletter", "support", "booking-request"].includes(p.formKind)) e.push("props.formKind is invalid");
          if (!Array.isArray(p.fields) || p.fields.length === 0 || p.fields.some((x) => !FORM_FIELDS.includes(x)))
            e.push(`props.fields must be a subset of: ${FORM_FIELDS.join(", ")} (no password/payment fields)`);
          break;
        case "content-list":
          if (!isValidSlug(p.contentType, { allowReserved: true })) e.push("props.contentType must be a content type slug");
          else if (contentTypes && !contentTypes.has(p.contentType)) e.push(`props.contentType not found on this site: ${p.contentType}`);
          if (p.limit !== undefined && (!Number.isInteger(p.limit) || p.limit < 1 || p.limit > 50)) e.push("props.limit must be 1-50");
          break;
        case "podcast-player": if (!validateUrl(p.audioUrl)) e.push("props.audioUrl must be an https URL"); break;
        case "booking-widget":
          if (p.serviceMode !== undefined && p.serviceMode !== "online") e.push("booking is online-only");
          if (p.serviceSlug !== undefined && !isValidSlug(p.serviceSlug, { allowReserved: true })) e.push("props.serviceSlug is invalid");
          break;
        case "membership-gate": if (!isValidSlug(p.planSlug, { allowReserved: true })) e.push("props.planSlug is required"); break;
        case "job-list": case "directory-search": case "classified-list":
          if (p.limit !== undefined && (!Number.isInteger(p.limit) || p.limit < 1 || p.limit > 50)) e.push("props.limit must be 1-50");
          break;
        case "spacer": if (p.height !== undefined && (!Number.isInteger(p.height) || p.height < 0 || p.height > 200)) e.push("props.height must be 0-200"); break;
        case "columns":
          if (!Array.isArray(p.columns) || p.columns.length < 2 || p.columns.length > 4) e.push("props.columns must be 2-4 columns");
          else p.columns.forEach((col, ci) => walk(col, depth + 1, `${at}.props.columns[${ci}]`));
          break;
        case "code": reqStr(p, "code", e, 20000); break;
        case "table":
          if (!Array.isArray(p.headers) || p.headers.length === 0 || !Array.isArray(p.rows) ||
              p.rows.some((r) => !Array.isArray(r) || r.length !== p.headers.length))
            e.push("props.headers/rows must form a rectangular table");
          break;
        case "countdown": if (Number.isNaN(Date.parse(p.endsAt ?? ""))) e.push("props.endsAt must be an ISO datetime"); break;
        case "stats": items(p, "items", e, 8, (it) => { if (it.value === undefined || !it.label) e.push("stat needs value and label"); }); break;
        case "team": items(p, "members", e, 24, (m) => { if (!m.name || !m.role) e.push("team member needs name and role"); if (m.avatarUrl && !validateUrl(m.avatarUrl)) e.push("avatarUrl must be https"); }); break;
        case "download":
          reqStr(p, "label", e, 100);
          if (!validateUrl(p.fileUrl)) e.push("props.fileUrl must be an https URL");
          if (p.deliveryType !== undefined && !DIGITAL_DELIVERY_TYPES.includes(p.deliveryType)) e.push("download deliveryType must be digital");
          break;
        case "embed": {
          const hosts = EMBED_HOSTS[p.provider];
          if (!hosts) e.push(`props.provider must be one of: ${Object.keys(EMBED_HOSTS).join(", ")}`);
          else if (!validateUrl(p.url) || !hosts.includes(new URL(p.url).hostname)) e.push(`props.url host must match provider ${p.provider}`);
          break;
        }
        case "logo-cloud": items(p, "logos", e, 24, (l) => { if (!l.name || !validateUrl(l.src) || !l.alt) e.push("logo needs name, https src and alt"); }); break;
        case "contact-card":
          if (!p.email && !p.url) e.push("contact-card needs email or url");
          if (p.email && !EMAIL.test(p.email)) e.push("props.email is invalid");
          optUrl(p, "url", e);
          break;
        default: break; // divider, helpdesk-search, wiki-nav: no required props
      }
      for (const m of e) errors.push(`${at} (${block.type}): ${m}`);
    });
  };
  walk(blocks, 1, "blocks");
  return { ok: errors.length === 0, errors, blockCount: count };
}

export function validateMenuItems(itemsList, { pageSlugs = null, maxDepth = 3 } = {}) {
  const errors = [];
  const walk = (list, depth) => {
    if (!Array.isArray(list)) { errors.push("menu items must be an array"); return; }
    if (depth > maxDepth) { errors.push(`menu deeper than ${maxDepth}`); return; }
    if (list.length > 50) errors.push("menu has too many items (max 50 per level)");
    for (const item of list) {
      if (!item || typeof item.label !== "string" || !item.label.trim() || item.label.length > 80)
        errors.push("menu item label must be 1-80 chars");
      const targets = [item?.pageSlug, item?.url].filter(Boolean).length;
      if (targets !== 1) errors.push(`menu item "${item?.label}" needs exactly one of pageSlug/url`);
      if (item?.pageSlug && pageSlugs && !pageSlugs.has(item.pageSlug)) errors.push(`menu page not found: ${item.pageSlug}`);
      if (item?.url && !validateUrl(item.url, { schemes: ["https:", "mailto:"] })) errors.push(`menu url invalid: ${item.url}`);
      if (item?.children) walk(item.children, depth + 1);
    }
  };
  walk(itemsList, 1);
  return { ok: errors.length === 0, errors };
}
