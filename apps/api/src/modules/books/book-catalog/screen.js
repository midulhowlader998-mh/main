// Book-catalog screens (step 298): publisher book list, reader book
// list and book detail share one renderer over the service's
// role-scoped view. bn/en status and titles, honest empty state,
// status/sample/locked as text (never colour alone), >=44px touch
// targets, all values HTML-escaped. contentRefs and rights statements
// are never rendered — they are not part of any screen payload.
const esc = (s) => String(s ?? "").replace(/[&<>\"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const L = {
  bn: {
    title: "বই", empty: "এখনো কোনো বই নেই।",
    emptyChapters: "এখনো কোনো অধ্যায় বসানো হয়নি।",
    draft: "খসড়া", in_review: "পর্যালোচনায়", published: "প্রকাশিত", archived: "প্রত্যাহার করা",
    free: "বিনামূল্যে", readers: "পাঠক", chapters: "অধ্যায়",
    locked: "প্রবেশ নিলে খুলবে", sample: "নমুনা",
    pending: "মূল্য পরিশোধ বাকি", progress: "পড়ার অগ্রগতি",
    all_ages: "সব বয়সের জন্য", guardian_required: "অভিভাবকের সম্মতি লাগবে",
    adults_only: "শুধু প্রাপ্তবয়স্কদের জন্য",
  },
  en: {
    title: "Books", empty: "No books yet.",
    emptyChapters: "No chapters placed yet.",
    draft: "Draft", in_review: "In review", published: "Published", archived: "Withdrawn",
    free: "Free", readers: "readers", chapters: "chapters",
    locked: "Get access to open", sample: "Sample",
    pending: "Payment pending", progress: "Reading progress",
    all_ages: "All ages", guardian_required: "Guardian consent required",
    adults_only: "Adults only",
  },
};

export function screenForBook(book, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  if (!book) return `<section aria-label="${t.title}"><h1>${t.title}</h1><p>${t.empty}</p></section>`;
  const name = locale === "en" ? book.titleEn : book.titleBn;
  const price = book.free ? t.free : `${esc(book.priceMinor)} ${esc(book.currency)}`;
  const chapters = (book.chapters ?? []).map((c) => {
    const chapterName = locale === "en" ? c.titleEn : c.titleBn;
    const state = c.locked ? t.locked : (c.isSample ? t.sample : "");
    return `<li style="display:flex;min-height:44px;align-items:center;gap:8px">` +
      `<span>${esc(chapterName)}</span>` +
      (state ? `<span>${esc(state)}</span>` : "") + `</li>`;
  }).join("");
  const suitability = book.childSuitability ? t[book.childSuitability] : "";
  const mine = book.myAccess
    ? (book.myAccess.status === "pending_payment"
      ? ` · ${t.pending}`
      : book.myAccess.status === "active"
        ? ` · ${t.progress} ${esc(book.myAccess.progressPercent)}%` : "")
    : "";
  return `<section aria-label="${t.title}"><h1>${esc(name)}</h1>` +
    `<p>${esc(book.authorName ?? "")}${book.publisherName ? ` · ${esc(book.publisherName)}` : ""}</p>` +
    `<p><strong>${esc(t[book.status] ?? book.status)}</strong> · ${price} · ` +
    `${esc(book.readerCount)} ${t.readers} · ${esc(book.chapterCount)} ${t.chapters}` +
    (suitability ? ` · ${esc(suitability)}` : "") + mine + `</p>` +
    (chapters ? `<ul>${chapters}</ul>` : `<p>${t.emptyChapters}</p>`) + `</section>`;
}

export function screenForBooks(books, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  if (!books?.length)
    return `<section aria-label="${t.title}"><h1>${t.title}</h1><p>${t.empty}</p></section>`;
  return books.map((b) => screenForBook(b, locale)).join("\n");
}
