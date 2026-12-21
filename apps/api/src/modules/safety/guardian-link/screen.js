// Guardian-link screens (step 338): invite, consent, linked
// children and unlink share one renderer over the service's
// role-scoped views. bn/en labels, honest empty states, status as
// text (never colour alone), >=44px touch targets, all values
// HTML-escaped. Invite codes, code hashes, evidence references,
// birthdate and contact details are never rendered.
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: {
    invite: "অভিভাবক সংযোগের আমন্ত্রণ",
    inviteHelp: "শিক্ষার্থী নিজে সংকেত তৈরি করে অভিভাবককে দেবেন, অথবা অভিভাবকের অনুরোধ শিক্ষার্থী গ্রহণ করবেন। সম্মতি ছাড়া সংযোগ হবে না।",
    consent: "সংযোগের সম্মতি", noConsent: "সম্মতির অপেক্ষায় কোনো অনুরোধ নেই।",
    children: "সংযুক্ত সন্তান", noChildren: "এখনো কোনো সন্তান সংযুক্ত নেই।",
    unlink: "সংযোগ ছিন্ন করুন",
    unlinkHelp: "ছিন্ন করলে অভিভাবকের প্রবেশ সঙ্গে সঙ্গে বন্ধ হবে।",
    viewOnly: "অভিভাবক কেবল দেখতে পারবেন।",
    relation: "সম্পর্ক", accept: "গ্রহণ করুন", decline: "অস্বীকার করুন",
    pending: "অপেক্ষমাণ", active: "সক্রিয়", revoked: "ছিন্ন",
    student_code: "শিক্ষার্থীর সংকেত", student_consent: "শিক্ষার্থীর সম্মতি",
    verified_evidence: "যাচাই করা প্রমাণ",
    guardian_request: "অভিভাবকের অনুরোধ",
  },
  en: {
    invite: "Guardian link invite",
    inviteHelp: "The student issues a code for the guardian, or accepts the guardian's request. No link happens without consent.",
    consent: "Link consent", noConsent: "No request is waiting for consent.",
    children: "Linked children", noChildren: "No child is linked yet.",
    unlink: "Unlink",
    unlinkHelp: "Unlinking ends the guardian's access immediately.",
    viewOnly: "Guardians can only view.",
    relation: "Relation", accept: "Accept", decline: "Decline",
    pending: "Pending", active: "Active", revoked: "Unlinked",
    student_code: "Student code", student_consent: "Student consent",
    verified_evidence: "Verified evidence",
    guardian_request: "Guardian request",
  },
};
const pick = (locale) => L[locale === "en" ? "en" : "bn"];
const row = (inner) =>
  `<li style="display:flex;min-height:44px;align-items:center;gap:8px">${inner}</li>`;
const btn = (label) =>
  `<button type="button" style="min-height:44px;min-width:44px">${esc(label)}</button>`;

export function screenForInvite(locale = "bn") {
  const t = pick(locale);
  return `<section aria-label="${t.invite}"><h1>${t.invite}</h1>` +
    `<p>${t.inviteHelp}</p><p>${t.viewOnly}</p>${btn(t.invite)}</section>`;
}

export function screenForConsent(invites, locale = "bn") {
  const t = pick(locale);
  const pending = (invites ?? []).filter((i) => i.status === "pending");
  if (!pending.length)
    return `<section aria-label="${t.consent}"><h1>${t.consent}</h1><p>${t.noConsent}</p></section>`;
  const rows = pending.map((i) => row(
    `<span>${esc(t[i.mode] ?? i.mode)}</span>` +
    `<span>${t.relation}: ${esc(i.relation)}</span>` +
    `<strong>${esc(t.pending)}</strong>${btn(t.accept)}${btn(t.decline)}`,
  )).join("");
  return `<section aria-label="${t.consent}"><h1>${t.consent}</h1><ul>${rows}</ul></section>`;
}

export function screenForChildren(children, locale = "bn") {
  const t = pick(locale);
  if (!children?.length)
    return `<section aria-label="${t.children}"><h1>${t.children}</h1><p>${t.noChildren}</p></section>`;
  const rows = children.map((c) => row(
    `<span>${esc(c.studentUserId)}</span>` +
    `<span>${t.relation}: ${esc(c.relation)}</span>` +
    `<span>${esc(t[c.basis] ?? c.basis)}</span>` +
    `<strong>${esc(t.active)}</strong>`,
  )).join("");
  return `<section aria-label="${t.children}"><h1>${t.children}</h1>` +
    `<p>${t.viewOnly}</p><ul>${rows}</ul></section>`;
}

export function screenForUnlink(link, locale = "bn") {
  const t = pick(locale);
  if (!link)
    return `<section aria-label="${t.unlink}"><h1>${t.unlink}</h1><p>${t.noChildren}</p></section>`;
  return `<section aria-label="${t.unlink}"><h1>${t.unlink}</h1>` +
    `<p>${t.unlinkHelp}</p><ul>${row(
      `<span>${esc(link.studentUserId)}</span>` +
      `<span>${t.relation}: ${esc(link.relation)}</span>` +
      `<strong>${esc(t[link.status] ?? link.status)}</strong>`,
    )}</ul>${btn(t.unlink)}</section>`;
}
