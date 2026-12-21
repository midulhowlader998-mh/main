// Child-safety screens (step 283): guardian linked-child view,
// safety-officer review queue and report-form summary share one
// renderer over the service's role-scoped views. bn/en labels,
// honest empty states, status as text (never colour alone), >=44px
// touch targets, all values HTML-escaped. Report descriptions,
// evidence refs, reporter identity and birth year are never rendered.
const esc = (s) => String(s ?? "").replace(/[&<>\"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: {
    children: "সংযুক্ত শিশু", noChildren: "এখনো কোনো শিশু সংযুক্ত নেই।",
    queue: "নিরাপত্তা পর্যালোচনা-সারি", noReports: "পর্যালোচনার অপেক্ষায় কোনো প্রতিবেদন নেই।",
    form: "নিরাপত্তা প্রতিবেদন", formHelp: "ঘটনার বিবরণ লিখুন; প্রমাণ না থাকলেও গুরুতর প্রতিবেদন জমা দেওয়া যাবে। পরিচয় গোপন রাখা যায়।",
    ageBand: "বয়স-শ্রেণি", guardians: "যাচাই করা অভিভাবক",
    under_13: "১৩ বছরের নিচে", "13_15": "১৩–১৫ বছর", "16_17": "১৬–১৭ বছর", adult: "প্রাপ্তবয়স্ক",
    submitted: "জমা পড়েছে", triaged: "বাছাই হয়েছে", investigating: "তদন্ত চলছে",
    action_taken: "ব্যবস্থা নেওয়া হয়েছে", appealed: "আপিল হয়েছে",
    closed: "বন্ধ", dismissed: "খারিজ",
    low: "কম", medium: "মাঝারি", high: "বেশি", critical: "অতি গুরুতর",
    inappropriate_content: "অনুপযুক্ত বিষয়বস্তু", inappropriate_behaviour: "অনুপযুক্ত আচরণ",
    bullying: "উৎপীড়ন", grooming_concern: "প্রলোভনের আশঙ্কা",
    self_harm_concern: "নিজের ক্ষতির আশঙ্কা", privacy_violation: "গোপনীয়তা ভঙ্গ", other: "অন্যান্য",
  },
  en: {
    children: "Linked children", noChildren: "No child is linked yet.",
    queue: "Safety review queue", noReports: "No reports are waiting for review.",
    form: "Safety report", formHelp: "Describe what happened; a serious report can be filed without evidence. Your identity can stay confidential.",
    ageBand: "Age band", guardians: "Verified guardians",
    under_13: "Under 13", "13_15": "Age 13-15", "16_17": "Age 16-17", adult: "Adult",
    submitted: "Submitted", triaged: "Triaged", investigating: "Investigating",
    action_taken: "Action taken", appealed: "Appealed",
    closed: "Closed", dismissed: "Dismissed",
    low: "Low", medium: "Medium", high: "High", critical: "Critical",
    inappropriate_content: "Inappropriate content", inappropriate_behaviour: "Inappropriate behaviour",
    bullying: "Bullying", grooming_concern: "Grooming concern",
    self_harm_concern: "Self-harm concern", privacy_violation: "Privacy violation", other: "Other",
  },
};

export function screenForChildren(children, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  if (!children?.length)
    return `<section aria-label="${t.children}"><h1>${t.children}</h1><p>${t.noChildren}</p></section>`;
  const rows = children.map((c) => {
    const name = locale === "en" ? c.displayNameEn : c.displayNameBn;
    return `<li style="display:flex;min-height:44px;align-items:center;gap:8px">` +
      `<span>${esc(name)}</span>` +
      `<span>${t.ageBand}: ${esc(t[c.ageBand] ?? c.ageBand)}</span>` +
      `<span>${t.guardians}: ${esc(c.verifiedGuardianCount ?? 0)}</span></li>`;
  }).join("");
  return `<section aria-label="${t.children}"><h1>${t.children}</h1><ul>${rows}</ul></section>`;
}

export function screenForReviewQueue(reports, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  if (!reports?.length)
    return `<section aria-label="${t.queue}"><h1>${t.queue}</h1><p>${t.noReports}</p></section>`;
  const rows = reports.map((r) =>
    `<li style="display:flex;min-height:44px;align-items:center;gap:8px">` +
    `<span>${esc(t[r.category] ?? r.category)}</span>` +
    `<strong>${esc(t[r.severity] ?? r.severity)}</strong>` +
    `<span>${esc(t[r.status] ?? r.status)}</span></li>`).join("");
  return `<section aria-label="${t.queue}"><h1>${t.queue}</h1><ul>${rows}</ul></section>`;
}

export function screenForReportForm(locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  return `<section aria-label="${t.form}"><h1>${t.form}</h1><p>${t.formHelp}</p>` +
    `<button type="button" style="min-height:44px;min-width:44px">${t.form}</button></section>`;
}
