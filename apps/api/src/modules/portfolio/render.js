/**
 * Rendering from a published snapshot / CV document only. All owner text is
 * HTML-escaped (no raw HTML, no scripts, no event handlers); URLs were
 * already validated https at write time and are re-checked here so a
 * hand-built snapshot cannot smuggle a javascript: link into the page.
 */
export const escapeHtml = (v) => String(v ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const safeHref = (url) => {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && !u.username && !u.password ? escapeHtml(u.toString()) : null;
  } catch { return null; }
};
const provLabel = (p) => ({
  self_reported: "Self-reported",
  platform_verified: "Platform verified",
  institution_confirmed: "Institution confirmed",
}[p] ?? "Self-reported");
const dateLine = (i) => [i.startDate, i.current ? "Present" : i.endDate].filter(Boolean).join(" – ");

/** Render a getPublicSite() snapshot to a standalone escaped HTML page. */
export function renderPublicSiteHtml(site) {
  const sections = new Set(site.sections ?? []);
  const parts = [];
  parts.push(`<header><h1>${escapeHtml(site.displayName)}</h1>`);
  if (site.headline) parts.push(`<p class="headline">${escapeHtml(site.headline)}</p>`);
  if (site.locationText) parts.push(`<p class="location">${escapeHtml(site.locationText)}</p>`);
  if (site.links?.length) {
    parts.push(`<nav>${site.links.map((l) => {
      const href = safeHref(l.url);
      return href ? `<a href="${href}" rel="noopener noreferrer">${escapeHtml(l.label ?? l.kind)}</a>` : "";
    }).join(" ")}</nav>`);
  }
  parts.push("</header>");
  if (sections.has("about") && site.bio) {
    parts.push(`<section id="about"><h2>About</h2><p>${escapeHtml(site.bio)}</p></section>`);
  }
  if (sections.has("projects") && site.projects?.length) {
    parts.push(`<section id="projects"><h2>Projects</h2>${site.projects.map((pr) => {
      const live = pr.liveUrl ? safeHref(pr.liveUrl) : null;
      const repo = pr.repoUrl ? safeHref(pr.repoUrl) : null;
      return `<article><h3>${escapeHtml(pr.title)}</h3>`
        + `<p class="provenance">${escapeHtml(provLabel(pr.provenance))}</p>`
        + (pr.summary ? `<p>${escapeHtml(pr.summary)}</p>` : "")
        + (pr.description ? `<p>${escapeHtml(pr.description)}</p>` : "")
        + (pr.skills?.length ? `<p class="skills">${pr.skills.map(escapeHtml).join(", ")}</p>` : "")
        + (dateLine(pr) ? `<p class="dates">${escapeHtml(dateLine(pr))}</p>` : "")
        + (live ? `<a href="${live}" rel="noopener noreferrer">Live</a> ` : "")
        + (repo ? `<a href="${repo}" rel="noopener noreferrer">Source</a>` : "")
        + "</article>";
    }).join("")}</section>`);
  }
  if (sections.has("cv") && site.cv?.length) {
    parts.push(`<section id="cv"><h2>CV</h2>${site.cv.map((i) =>
      `<article><h3>${escapeHtml(i.title)}${i.organization ? ` — ${escapeHtml(i.organization)}` : ""}</h3>`
      + `<p class="provenance">${escapeHtml(i.type)} · ${escapeHtml(provLabel(i.provenance))}</p>`
      + (dateLine(i) ? `<p class="dates">${escapeHtml(dateLine(i))}</p>` : "")
      + (i.description ? `<p>${escapeHtml(i.description)}</p>` : "")
      + "</article>").join("")}</section>`);
  }
  if (sections.has("skills") && site.skills?.length) {
    parts.push(`<section id="skills"><h2>Skills</h2><ul>${site.skills.map((s) =>
      `<li>${escapeHtml(s.name)} (${escapeHtml(s.level)}, ${escapeHtml(provLabel(s.provenance))})</li>`).join("")}</ul></section>`);
  }
  const contact = site.contact ?? {};
  if (sections.has("contact") && (contact.email || contact.phone)) {
    parts.push(`<section id="contact"><h2>Contact</h2>`
      + (contact.email ? `<p>${escapeHtml(contact.email)}</p>` : "")
      + (contact.phone ? `<p>${escapeHtml(contact.phone)}</p>` : "")
      + "</section>");
  }
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">`
    + `<meta name="viewport" content="width=device-width, initial-scale=1">`
    + `<title>${escapeHtml(site.displayName)}${site.headline ? ` — ${escapeHtml(site.headline)}` : ""}</title>`
    + `<meta name="description" content="${escapeHtml((site.bio ?? site.headline ?? "").slice(0, 160))}">`
    + `</head><body data-theme="${escapeHtml(site.theme ?? "minimal")}"><main>${parts.join("\n")}</main>`
    + `<footer><p>Published snapshot v${escapeHtml(site.publishVersion ?? 1)} · ${escapeHtml(site.slug ?? "")}</p></footer>`
    + "</body></html>";
}

/** Plain-text CV from an exportCv()/exportPublicCv() document. */
export function renderCvText(doc) {
  const lines = [];
  const b = doc.basics ?? {};
  lines.push(b.name ?? "", b.headline ?? "");
  if (b.locationText) lines.push(b.locationText);
  const contact = [b.email, b.phone].filter(Boolean).join(" · ");
  if (contact) lines.push(contact);
  for (const l of b.links ?? []) lines.push(`${l.kind}: ${l.url}`);
  if (b.summary) lines.push("", "SUMMARY", b.summary);
  const group = (title, rows) => {
    if (!rows?.length) return;
    lines.push("", title.toUpperCase());
    for (const r of rows) {
      lines.push(`- ${r.title}${r.organization ? ` — ${r.organization}` : ""}`
        + `${dateLine(r) ? ` (${dateLine(r)})` : ""} [${provLabel(r.provenance)}]`);
      if (r.description) lines.push(`  ${r.description}`);
    }
  };
  group("Experience", doc.work);
  group("Education", doc.education);
  group("Certificates", doc.certificates);
  group("Awards", doc.awards);
  group("Publications", doc.publications);
  group("Languages", doc.languages);
  group("Volunteering", doc.volunteer);
  group("Courses", doc.courses);
  if (doc.skills?.length) {
    lines.push("", "SKILLS",
      doc.skills.map((s) => `${s.name} (${s.level}, ${provLabel(s.provenance)})`).join(", "));
  }
  if (doc.projects?.length) {
    lines.push("", "PROJECTS");
    for (const pr of doc.projects) {
      lines.push(`- ${pr.title}${pr.summary ? `: ${pr.summary}` : ""} [${provLabel(pr.provenance)}]`);
      if (pr.liveUrl) lines.push(`  ${pr.liveUrl}`);
    }
  }
  lines.push("", doc.meta?.provenanceNote ?? "");
  return lines.filter((l, i, a) => l !== "" || a[i - 1] !== "").join("\n").trim() + "\n";
}
