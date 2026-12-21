// Freelance-work screens (step 433): list, detail and publish form
// rendered from the server view only — no invented counts, honest
// empty state, bn/en, status in text (never colour-only), >=44px
// touch targets, everything HTML-escaped.
const esc = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");

const T = {
  bn: {
    jobs: "ফ্রিল্যান্স কাজ", empty: "এখন কোনো প্রকাশিত কাজ নেই।",
    budget: "বাজেট", milestones: "মাইলফলক", criteria: "সরবরাহের মানদণ্ড",
    accepting: "প্রস্তাব নেওয়া হচ্ছে", closed: "প্রস্তাব গ্রহণ বন্ধ",
    escrow: "এসক্রো", publish: "কাজ প্রকাশ করুন", missing: "বাকি আছে",
    complete: "সব শর্ত পূরণ হয়েছে", warning: "সতর্কতা",
    form: "কাজ প্রকাশের ফর্ম", queue: "মডারেশন সারি",
    queueEmpty: "মডারেশনে কোনো কাজ আটকানো নেই।",
    status: {
      draft: "খসড়া", published: "প্রকাশিত", proposals_closed: "প্রস্তাব বন্ধ",
      in_progress: "চলমান", completed: "সম্পন্ন", cancelled: "বাতিল",
      moderation_hold: "মডারেশনে আটকানো", expired: "মেয়াদ শেষ",
    },
  },
  en: {
    jobs: "Freelance jobs", empty: "No published jobs right now.",
    budget: "Budget", milestones: "Milestones", criteria: "Delivery criteria",
    accepting: "Accepting proposals", closed: "Proposals closed",
    escrow: "Escrow", publish: "Publish job", missing: "Still missing",
    complete: "All requirements met", warning: "Warning",
    form: "Publish a job", queue: "Moderation queue",
    queueEmpty: "No jobs are held for moderation.",
    status: {
      draft: "Draft", published: "Published", proposals_closed: "Proposals closed",
      in_progress: "In progress", completed: "Completed", cancelled: "Cancelled",
      moderation_hold: "Moderation hold", expired: "Expired",
    },
  },
};
const pick = (locale) => T[locale === "en" ? "en" : "bn"];
const title = (j, locale) => (locale === "en" ? j.titleEn : j.titleBn) ?? j.titleEn ?? j.titleBn ?? "";
const desc = (j, locale) => (locale === "en" ? j.descriptionEn : j.descriptionBn) ?? "";
const money = (j) => j.totalBudgetMinor === null || j.totalBudgetMinor === undefined
  ? "—" : `${esc(j.currency ?? "")} ${(j.totalBudgetMinor / 100).toFixed(2)}`;

const STYLE = `<style>
.fw{font-family:system-ui,sans-serif;max-width:720px;margin:0 auto;padding:12px}
.fw .card{border:1px solid #8884;border-radius:12px;padding:14px;margin:10px 0}
.fw button,.fw a.btn{display:inline-flex;align-items:center;min-height:44px;
 padding:10px 16px;border-radius:10px}
.fw .meta{opacity:.8;font-size:.92em}
</style>`;

export function screenForJobs(list, locale = "bn") {
  const t = pick(locale);
  const items = list?.items ?? [];
  const body = items.length === 0
    ? `<p>${esc(t.empty)}</p>`
    : items.map((j) => `<article class="card">
        <h3>${esc(title(j, locale))}</h3>
        <p>${esc(desc(j, locale))}</p>
        <p class="meta">${esc(t.status[j.status] ?? j.status)} ·
          ${esc(j.acceptProposals ? t.accepting : t.closed)} ·
          ${esc(t.budget)}: ${money(j)} ·
          ${esc((j.skills ?? []).join(", "))}</p>
      </article>`).join("");
  return `${STYLE}<main class="fw"><h2>${esc(t.jobs)}</h2>${body}</main>`;
}

export function screenForJob(job, locale = "bn") {
  const t = pick(locale);
  const ms = (job.milestones ?? []).map((m) =>
    `<li>${esc(locale === "en" ? m.titleEn : m.titleBn)} —
      ${esc(job.currency ?? "")} ${(m.amountMinor / 100).toFixed(2)}:
      ${esc(locale === "en" ? m.criteriaEn : m.criteriaBn)}</li>`).join("");
  const warnings = (job.warnings ?? []).map((w) =>
    `<p role="alert">${esc(t.warning)}: ${esc(w)}</p>`).join("");
  return `${STYLE}<main class="fw"><article class="card">
    <h2>${esc(title(job, locale))}</h2>
    <p class="meta">${esc(t.status[job.status] ?? job.status)} ·
      ${esc(job.acceptProposals ? t.accepting : t.closed)}</p>
    <p>${esc(desc(job, locale))}</p>
    <p>${esc(t.budget)}: ${money(job)}</p>
    <h3>${esc(t.criteria)}</h3>
    <p>${esc(locale === "en" ? job.deliveryCriteriaEn : job.deliveryCriteriaBn)}</p>
    <h3>${esc(t.milestones)}</h3>
    ${ms ? `<ol>${ms}</ol>` : `<p>—</p>`}
    <p>${esc(t.escrow)}: ${esc(job.escrow?.fundingStatus ?? "")}<br>
      ${esc(job.escrow?.note?.[locale === "en" ? "en" : "bn"] ?? "")}</p>
    ${warnings}
  </article></main>`;
}

export function screenForJobForm(job, locale = "bn") {
  const t = pick(locale);
  const c = job.completeness ?? { complete: false, missing: [], warnings: [] };
  const missing = c.missing.length
    ? `<p>${esc(t.missing)}: ${esc(c.missing.join(", "))}</p>`
    : `<p>${esc(t.complete)}</p>`;
  const warnings = (c.warnings ?? []).map((w) =>
    `<p role="alert">${esc(t.warning)}: ${esc(w)}</p>`).join("");
  return `${STYLE}<main class="fw"><h2>${esc(t.form)}</h2>
    <article class="card"><h3>${esc(title(job, locale))}</h3>
    <p class="meta">${esc(t.status[job.status] ?? job.status)}</p>
    ${missing}${warnings}
    <button type="button" ${c.complete ? "" : "disabled"}>${esc(t.publish)}</button>
    </article></main>`;
}

export function screenForModerationQueue(list, locale = "bn") {
  const t = pick(locale);
  const items = list?.items ?? [];
  const body = items.length === 0
    ? `<p>${esc(t.queueEmpty)}</p>`
    : items.map((j) => `<article class="card">
        <h3>${esc(title(j, locale))}</h3>
        <p class="meta">${esc(t.status[j.status] ?? j.status)} ·
          ${esc(j.holdReasonCode ?? "")}</p></article>`).join("");
  return `${STYLE}<main class="fw"><h2>${esc(t.queue)}</h2>${body}</main>`;
}
