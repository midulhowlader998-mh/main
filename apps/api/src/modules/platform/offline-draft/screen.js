// Offline-draft screen models (steps 373-374): sync badge, draft
// list and conflict-resolution screen, built only from the server
// payload. Wording is the honesty rule: local/queued/retryable are
// never labelled saved, and synced is labelled "draft on server,
// not submitted". State is carried by text, not colour alone.
// Mobile: previews wrap and are display-capped, touch target >= 44px.
export const SYNC_LABELS = Object.freeze({
  local_only: { bn: "শুধু এই যন্ত্রে আছে — সার্ভারে পৌঁছায়নি",
    en: "Only on this device — not on the server yet" },
  queued: { bn: "পাঠানোর সারিতে আছে — এখনো মেলেনি",
    en: "In the sync queue — not synced yet" },
  retryable_failed: { bn: "মেলানো ব্যর্থ — আবার চেষ্টা হবে, লেখা যন্ত্রে আছে",
    en: "Sync failed — will retry, writing stays on this device" },
  failed: { bn: "মেলানো যায়নি — লেখা যন্ত্রে আছে, দেখে ঠিক করুন",
    en: "Could not sync — writing stays on this device, please review" },
  conflict: { bn: "দ্বন্দ্ব: দুই জায়গায় বদল হয়েছে — কোনটি রাখবেন বেছে নিন",
    en: "Conflict: changed in two places — choose which to keep" },
  synced: { bn: "সার্ভারে মিলেছে (খসড়া — চূড়ান্ত জমা নয়)",
    en: "Synced to server (draft — not a final submission)" },
  empty: { bn: "কোনো খসড়া নেই", en: "No drafts yet" },
});
export const CHOICE_LABELS = Object.freeze({
  keep_mine: { bn: "আমার এই লেখাটি রাখুন", en: "Keep my version" },
  keep_server: { bn: "সার্ভারের লেখাটি রাখুন", en: "Keep the server version" },
  keep_both: { bn: "দুটোই রাখুন (আলাদা খসড়া হিসেবে)",
    en: "Keep both (as a separate draft)" },
  merged: { bn: "মিলিয়ে লিখে রাখুন", en: "Save a merged version" },
});
const ICONS = { local_only: "device", queued: "queue", retryable_failed: "retry",
  failed: "alert", conflict: "split", synced: "check", empty: "inbox" };
export const MAX_PREVIEW_CHARS = 240;

export function previewText(text, max = MAX_PREVIEW_CHARS) {
  const value = String(text ?? "");
  if (value.length <= max) return { text: value, truncated: false };
  return { text: `${value.slice(0, max - 1).trimEnd()}…`, truncated: true };
}

function badge(state, lang) {
  return { state, label: SYNC_LABELS[state][lang],
    labels: { ...SYNC_LABELS[state] }, icon: ICONS[state], iconDecorative: true,
    colourOnly: false, isFinalSubmission: false };
}

// Derive one draft's badge from recorded facts: an open conflict
// outranks a pending queue entry, which outranks the synced version.
export function screenForSyncStatus(payload = {}, locale = "bn") {
  const lang = locale === "en" ? "en" : "bn";
  const drafts = Array.isArray(payload.drafts) ? payload.drafts : [];
  const queue = Array.isArray(payload.queue) ? payload.queue : [];
  const conflicts = Array.isArray(payload.conflicts) ? payload.conflicts : [];
  const rows = drafts.map((d) => {
    const open = conflicts.find((c) =>
      c.clientDraftId === d.clientDraftId && c.status === "open");
    const pending = queue.filter((e) => e.clientDraftId === d.clientDraftId &&
      ["queued", "retryable_failed", "failed"].includes(e.status)).at(-1);
    const state = open ? "conflict" : pending ? pending.status : "synced";
    return { clientDraftId: d.clientDraftId, kind: d.kind, version: d.version,
      ...badge(state, lang),
      ...(open ? { conflictId: open.conflictId } : {}) };
  });
  // Queue entries with no server draft yet still show, honestly
  // unsynced, instead of disappearing from the screen.
  for (const e of queue) {
    if (drafts.some((d) => d.clientDraftId === e.clientDraftId)) continue;
    if (rows.some((r) => r.clientDraftId === e.clientDraftId)) continue;
    const state = SYNC_LABELS[e.status] ? e.status : "failed";
    rows.push({ clientDraftId: e.clientDraftId, kind: null, version: null,
      ...badge(state, lang),
      ...(e.conflictId ? { conflictId: e.conflictId } : {}) });
  }
  const empty = rows.length === 0;
  return {
    rows, empty, demoData: false,
    ...(empty ? { emptyState: badge("empty", lang) } : {}),
    openConflicts: conflicts.filter((c) => c.status === "open").length,
    queueCounts: payload.queueCounts ?? {},
    encryptionNote: payload.encryptionAtRest
      ? { bn: "সার্ভারে খসড়া এনক্রিপ্ট করে রাখা হয়",
          en: "Drafts are stored encrypted on the server" }
      : { bn: "সার্ভারে খসড়া এনক্রিপশন এখনো চালু নয়",
          en: "Server draft encryption is not enabled yet" },
    encryptionAtRest: payload.encryptionAtRest === true,
    touchTargetMinPx: 44, textWraps: true, isFinalSubmission: false,
  };
}

export function screenForConflict(conflict = {}, locale = "bn") {
  const lang = locale === "en" ? "en" : "bn";
  const server = previewText(conflict.serverContent);
  const client = previewText(conflict.clientContent);
  return {
    conflictId: conflict.conflictId ?? null,
    clientDraftId: conflict.clientDraftId ?? null,
    ...badge("conflict", lang),
    role: "alert",
    serverVersion: conflict.serverVersion ?? null,
    baseVersion: conflict.baseVersion ?? null,
    serverPreview: server.text, clientPreview: client.text,
    truncated: server.truncated || client.truncated,
    fullTextAvailable: server.truncated || client.truncated,
    serverHeading: { bn: "সার্ভারের লেখা", en: "Server version" },
    clientHeading: { bn: "এই যন্ত্রের লেখা", en: "This device's version" },
    choices: Object.keys(CHOICE_LABELS).map((choice) => ({
      choice, label: CHOICE_LABELS[choice][lang],
      labels: { ...CHOICE_LABELS[choice] }, touchTargetMinPx: 44 })),
    silentDelete: false, isFinalSubmission: false,
  };
}
