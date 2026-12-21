// Certificate screens (step 278): admin issue board, student/guardian
// certificate list and the public verification result share renderers
// over the service's role-scoped views. bn/en, honest empty state,
// status as text (never colour alone), >=44px touch targets, all
// values HTML-escaped. Verification codes/hashes are never rendered —
// they are not part of any screen payload by design.
const esc = (s) => String(s ?? "").replace(/[&<>\"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: {
    title: "সার্টিফিকেট", empty: "এখনো কোনো সার্টিফিকেট নেই।",
    issued: "বৈধ", revoked: "বাতিল", expired: "মেয়াদ শেষ", valid: "বৈধ",
    invalid: "এই কোডে কোনো সার্টিফিকেট মেলেনি।",
    serial: "ক্রমিক", issuedOn: "ইস্যু", verifyTitle: "সার্টিফিকেট যাচাই",
  },
  en: {
    title: "Certificates", empty: "No certificates yet.",
    issued: "Issued", revoked: "Revoked", expired: "Expired", valid: "Valid",
    invalid: "No certificate matches this code.",
    serial: "Serial", issuedOn: "Issued", verifyTitle: "Certificate verification",
  },
};

export function screenForCertificate(cert, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  if (!cert) return `<section aria-label="${t.title}"><h1>${t.title}</h1><p>${t.empty}</p></section>`;
  const en = locale === "en";
  const name = en ? cert.studentNameEn : cert.studentNameBn;
  const title = en ? cert.titleEn : cert.titleBn;
  const institution = en ? cert.institutionNameEn : cert.institutionNameBn;
  const rendered = en ? cert.renderedEn : cert.renderedBn;
  return `<section aria-label="${t.title}">` +
    `<h1>${esc(title)}</h1>` +
    `<p><strong>${esc(t[cert.status] ?? cert.status)}</strong> · ` +
    `${t.serial}: ${esc(cert.serial)} · ${t.issuedOn}: ${esc(cert.issuedOn)}</p>` +
    `<ul><li style="display:flex;min-height:44px;align-items:center;gap:8px">` +
    `<span>${esc(name)}</span><span>${esc(institution)}</span></li></ul>` +
    `<p>${esc(rendered)}</p></section>`;
}

export function screenForCertificates(certs, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  if (!certs?.length)
    return `<section aria-label="${t.title}"><h1>${t.title}</h1><p>${t.empty}</p></section>`;
  return certs.map((c) => screenForCertificate(c, locale)).join("\n");
}

export function screenForVerification(result, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  if (!result || result.status === "invalid")
    return `<section aria-label="${t.verifyTitle}"><h1>${t.verifyTitle}</h1><p>${t.invalid}</p></section>`;
  const en = locale === "en";
  const name = en ? result.studentNameEn : result.studentNameBn;
  const title = en ? result.titleEn : result.titleBn;
  const institution = en ? result.institutionNameEn : result.institutionNameBn;
  return `<section aria-label="${t.verifyTitle}"><h1>${t.verifyTitle}</h1>` +
    `<p><strong>${esc(t[result.status] ?? result.status)}</strong> · ` +
    `${t.serial}: ${esc(result.serial)}</p>` +
    `<ul><li style="display:flex;min-height:44px;align-items:center;gap:8px">` +
    `<span>${esc(name)}</span><span>${esc(title)}</span>` +
    `<span>${esc(institution)}</span></li></ul></section>`;
}
