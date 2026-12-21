// Minimal real PDF renderer for invoices (steps 106-110). Produces valid
// PDF 1.4 bytes with correct xref offsets; text is escaped, non-ASCII is
// transliterated to '?' rather than emitting broken encoding (the bn/en
// screen model carries the Bangla labels; numbers/refs are ASCII).
const esc = (s) => String(s ?? "").replace(/[^\x20-\x7e]/g, "?")
  .replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
export const fmtMinor = (minor, currency) =>
  `${currency} ${(minor / 100).toFixed(2)}`;

export function renderInvoicePdf(invoice) {
  const lines = [
    invoice.type === "credit_note" ? "CREDIT NOTE" : "INVOICE",
    `Number: ${invoice.number ?? "(draft)"}`,
    `Status: ${invoice.status}`,
    `Billed to: ${invoice.billingName}`,
    `Issued: ${invoice.issuedAt ?? "-"}`,
    "",
    ...invoice.lines.map((l) =>
      `${l.description}  x${l.quantity}  ${fmtMinor(l.unitAmountMinor, invoice.currency)}` +
      `  subtotal ${fmtMinor(l.subtotalMinor, invoice.currency)}` +
      `  tax ${fmtMinor(l.taxMinor, invoice.currency)}` +
      `  total ${fmtMinor(l.totalMinor, invoice.currency)}`),
    "",
    `Subtotal: ${fmtMinor(invoice.subtotalMinor, invoice.currency)}`,
    `Tax: ${fmtMinor(invoice.taxMinor, invoice.currency)}`,
    `Total: ${fmtMinor(invoice.totalMinor, invoice.currency)}`,
    ...(invoice.status === "paid" ? [`Paid: ${fmtMinor(invoice.amountPaidMinor, invoice.currency)}`] : []),
    ...(invoice.status === "void" ? [`Void reason: ${invoice.voidReason ?? ""}`] : []),
    ...(invoice.creditedMinor > 0
      ? [`Credited: ${fmtMinor(invoice.creditedMinor, invoice.currency)}`] : []),
  ];
  const content = "BT /F1 11 Tf 50 800 Td 14 TL " +
    lines.map((l) => `(${esc(l)}) Tj T*`).join(" ") + " ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] " +
      "/Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefAt = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("") +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}
