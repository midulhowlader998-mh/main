import { fail } from "./errors.js";
import { mandatoryEvent } from "./catalog.js";

/**
 * Mobile-readable presentation of an audit page / entry / coverage
 * (step 68: screen and API tell the same truth). Pure view model —
 * the web/mobile surface renders these rows verbatim; nothing is
 * recomputed here, counts and hasMore come from the API result, and
 * metadata shown is the already-redacted stored value. Both locales
 * carry the same facts; only the words change. An empty page says so
 * honestly instead of showing sample rows.
 */
const OUTCOME_LABEL = {
  success: { bn: "সফল", en: "Success" },
  failure: { bn: "ব্যর্থ", en: "Failure" },
  denied: { bn: "অস্বীকৃত", en: "Denied" },
};

function localeOf(locale) {
  if (!["bn", "en"].includes(locale)) fail("VALIDATION", "locale must be bn or en");
  return locale;
}
const labelOf = (entry, locale) =>
  mandatoryEvent(entry.action)?.label[locale] ?? entry.action;

export function presentAuditPage(page, { locale = "bn" } = {}) {
  localeOf(locale);
  const t = (bn, en) => (locale === "bn" ? bn : en);
  const entries = page?.entries ?? [];
  return {
    locale,
    title: t("অডিট খাতা", "Audit ledger"),
    isEmpty: entries.length === 0,
    emptyMessage: entries.length === 0
      ? t("এই ছাঁকনিতে কোনো নথি নেই।", "No records match this filter.")
      : null,
    totalMatching: page?.totalMatching ?? entries.length,
    hasMore: Boolean(page?.hasMore),
    nextCursor: page?.nextCursor ?? null,
    countLine: t(
      `মোট ${page?.totalMatching ?? entries.length}টি নথির মধ্যে ${entries.length}টি দেখানো হচ্ছে`,
      `Showing ${entries.length} of ${page?.totalMatching ?? entries.length} records`),
    rows: entries.map((e) => ({
      seq: e.seq,
      id: e.id,
      date: String(e.occurredAt).slice(0, 10),
      time: String(e.occurredAt).slice(11, 19),
      label: labelOf(e, locale),
      action: e.action,
      actorId: e.actorId,
      actorType: e.actorType,
      resource: e.resourceId ? `${e.resourceType}/${e.resourceId}` : e.resourceType,
      outcome: e.outcome,
      outcomeLabel: OUTCOME_LABEL[e.outcome]?.[locale] ?? e.outcome,
      redactedNote: e.redactedPaths?.length
        ? t(`${e.redactedPaths.length}টি ক্ষেত্র গোপনীয়তায় ঢাকা`,
            `${e.redactedPaths.length} field(s) redacted for privacy`)
        : null,
    })),
  };
}

export function presentAuditEntry(entry, { locale = "bn" } = {}) {
  localeOf(locale);
  if (!entry || typeof entry !== "object")
    fail("VALIDATION", "entry is required");
  const t = (bn, en) => (locale === "bn" ? bn : en);
  return {
    locale,
    title: labelOf(entry, locale),
    seq: entry.seq,
    id: entry.id,
    occurredAt: entry.occurredAt,
    recordedAt: entry.recordedAt,
    actorId: entry.actorId,
    actorType: entry.actorType,
    action: entry.action,
    resource: entry.resourceId
      ? `${entry.resourceType}/${entry.resourceId}` : entry.resourceType,
    outcome: entry.outcome,
    outcomeLabel: OUTCOME_LABEL[entry.outcome]?.[locale] ?? entry.outcome,
    // Stored values only: redaction happened before hashing/storage, so
    // what the screen shows is exactly what the ledger holds.
    metadata: entry.metadata ?? {},
    changes: entry.changes ?? null,
    redactedPaths: [...(entry.redactedPaths ?? [])],
    redactedNote: entry.redactedPaths?.length
      ? t("ঢাকা ক্ষেত্রের আসল মান খাতায় কখনোই জমা হয়নি।",
          "Redacted values were never stored in the ledger.")
      : null,
    hash: entry.hash,
    prevHash: entry.prevHash,
  };
}

export function presentCoverage(coverage, { locale = "bn" } = {}) {
  localeOf(locale);
  const t = (bn, en) => (locale === "bn" ? bn : en);
  return {
    locale,
    title: t("বাধ্যতামূলক ঘটনার উপস্থিতি", "Mandatory-event coverage"),
    summaryLine: t(
      `${coverage.totalMandatory}টি বাধ্যতামূলক ঘটনার মধ্যে ${coverage.presentCount}টির নথি আছে, ${coverage.missing.length}টির নেই`,
      `${coverage.presentCount} of ${coverage.totalMandatory} mandatory events have records; ${coverage.missing.length} have none`),
    note: coverage.note[locale],
    rows: coverage.rows.map((r) => ({
      action: r.action,
      label: r.label[locale],
      count: r.count,
      present: r.present,
      statusLabel: r.present
        ? t("নথি আছে", "Recorded") : t("নথি নেই", "No record"),
    })),
  };
}
