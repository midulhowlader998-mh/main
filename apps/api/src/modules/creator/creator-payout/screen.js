// Creator-payout screens (step 423): creator payout view and ops
// approval queue share one renderer over the service's role-scoped
// views. bn/en, status as text (never colour alone), honest empty
// and blocked states, >=44px touch targets, single column for
// mobile, all values HTML-escaped. Only masked methods render; the
// destination token, KYC reference and provider reference are not
// screen payload. Approved is never rendered as paid.
const esc = (s) => String(s ?? "").replace(/[&<>\"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: {
    title: "ক্রিয়েটর পেআউট", queueTitle: "পেআউট অনুমোদন সারি",
    balance: "যোগ্য ব্যালান্স", escrow: "এসক্রোতে আটকে (যোগ্য নয়)",
    held: "আবেদনে আটকানো", available: "তোলা যাবে",
    balanceUnknown: "আয় খাতা যুক্ত হয়নি; ব্যালান্স জানা নেই।",
    providerBlocked: "লাইসেন্সপ্রাপ্ত প্রদানকারী যুক্ত হয়নি; টাকা পাঠানো যাবে না।",
    methods: "পরিশোধ-মাধ্যম", noMethods: "কোনো মাধ্যম নেই।",
    payouts: "পেআউট আবেদন", noPayouts: "কোনো পেআউট আবেদন নেই।",
    amount: "অঙ্ক", fee: "ফি", net: "পাবেন", next: "পরবর্তী করণীয়",
    fourEyes: "অনুমোদনকারী ও পাঠানকারী আলাদা ব্যক্তি হবেন।",
    risk: "ঝুঁকির ইঙ্গিত", creator: "ক্রিয়েটর",
  },
  en: {
    title: "Creator payout", queueTitle: "Payout approval queue",
    balance: "Eligible balance", escrow: "In escrow (not eligible)",
    held: "Held by requests", available: "Available to withdraw",
    balanceUnknown: "Earnings ledger is not connected; balance unknown.",
    providerBlocked: "No licensed provider is connected; money cannot be sent.",
    methods: "Payout methods", noMethods: "No payout method yet.",
    payouts: "Payout requests", noPayouts: "No payout requests yet.",
    amount: "Amount", fee: "Fee", net: "You receive", next: "Next step",
    fourEyes: "Approver and dispatcher must be different people.",
    risk: "Risk flags", creator: "Creator",
  },
};
const pick = (locale) => L[locale === "en" ? "en" : "bn"];
const label = (obj, locale) =>
  obj ? (locale === "en" ? obj.en : obj.bn) : "";

function payoutRows(payouts, locale, t, { ops = false } = {}) {
  if (!payouts?.length) return `<p>${t.noPayouts}</p>`;
  return `<ul>` + payouts.map((p) =>
    `<li style="min-height:44px">` +
    (ops ? `<strong>${t.creator}: ${esc(p.creatorId)}</strong> ` : "") +
    `<strong>${esc(label(p.statusLabel, locale))}</strong> ` +
    `${t.amount}: ${esc(p.amountMinor)} ${esc(p.currency)} · ` +
    `${t.fee}: ${esc(p.feeMinor)} · ${t.net}: ${esc(p.netMinor)} · ` +
    `${esc(p.method?.masked ?? "")}` +
    (ops && p.riskFlags?.length
      ? ` · ${t.risk}: ${esc(p.riskFlags.join(", "))}` : "") +
    `<br>${t.next}: ${esc(label(p.nextAction, locale))}</li>`)
    .join("") + `</ul>`;
}

export function screenForCreatorPayout(data, locale = "bn") {
  const t = pick(locale);
  const balance = data?.balance;
  const balanceHtml = !balance || balance.available !== true
    ? `<p>${t.balanceUnknown}</p>`
    : `<p>${t.balance}: ${esc(balance.eligibleMinor)} ` +
      `${esc(balance.currency)} · ${t.escrow}: ` +
      `${esc(balance.escrowMinor)} · ${t.held}: ` +
      `${esc(balance.heldMinor)} · ${t.available}: ` +
      `${esc(balance.availableMinor)}</p>`;
  const providerHtml = balance && balance.providerBound !== true
    ? `<p><strong>${t.providerBlocked}</strong></p>` : "";
  const methods = data?.methods?.length
    ? `<ul>` + data.methods.map((m) =>
        `<li style="min-height:44px">${esc(m.masked)} · ` +
        `${esc(label(m.statusLabel, locale))}</li>`).join("") + `</ul>`
    : `<p>${t.noMethods}</p>`;
  return `<section aria-label="${t.title}" ` +
    `style="display:flex;flex-direction:column;max-width:640px">` +
    `<h1 style="min-height:44px">${t.title}</h1>` +
    balanceHtml + providerHtml +
    `<h2>${t.methods}</h2>${methods}` +
    `<h2>${t.payouts}</h2>` +
    payoutRows(data?.payouts, locale, t) +
    `</section>`;
}

export function screenForPayoutQueue(payouts, locale = "bn") {
  const t = pick(locale);
  return `<section aria-label="${t.queueTitle}" ` +
    `style="display:flex;flex-direction:column;max-width:640px">` +
    `<h1 style="min-height:44px">${t.queueTitle}</h1>` +
    `<p>${t.fourEyes}</p>` +
    payoutRows(payouts, locale, t, { ops: true }) +
    `</section>`;
}
