/**
 * Honest reporting: every number is counted from recorded events only.
 * No estimates, no modelled reach, no invented conversions, no rounding of
 * spend. Ratios with a zero denominator are null, not 0 — "no impressions"
 * is not the same fact as "0% CTR".
 *
 * Event shape (as recorded by the service):
 * { id, type: 'impression'|'click', status: 'valid'|'invalid'|'duplicate',
 *   invalidReason, billable, costMinor, viewerHash, adId, campaignId,
 *   advertiserId, at (ISO) }
 */
export function summariseEvents(events) {
  const s = {
    recordedEvents: events.length,
    validImpressions: 0, validClicks: 0,
    invalidImpressions: 0, invalidClicks: 0,
    duplicateImpressions: 0, duplicateClicks: 0,
    invalidByReason: {},
    billableEvents: 0,
    spendMinor: 0,
    uniqueViewers: 0, // distinct viewer hashes among valid impressions
    ctr: null,        // validClicks / validImpressions, null when no valid impressions
    source: "recorded_events_only",
  };
  const viewers = new Set();
  for (const e of events) {
    const isImp = e.type === "impression";
    if (e.status === "valid") {
      if (isImp) { s.validImpressions += 1; viewers.add(e.viewerHash); }
      else s.validClicks += 1;
    } else if (e.status === "invalid") {
      if (isImp) s.invalidImpressions += 1; else s.invalidClicks += 1;
      const r = e.invalidReason ?? "unknown";
      s.invalidByReason[r] = (s.invalidByReason[r] ?? 0) + 1;
    } else if (e.status === "duplicate") {
      if (isImp) s.duplicateImpressions += 1; else s.duplicateClicks += 1;
    }
    if (e.billable) { s.billableEvents += 1; s.spendMinor += e.costMinor; }
  }
  s.uniqueViewers = viewers.size;
  s.ctr = s.validImpressions > 0 ? s.validClicks / s.validImpressions : null;
  return s;
}

export function groupByDay(events) {
  const byDay = new Map();
  for (const e of events) {
    const day = e.at.slice(0, 10); // UTC date of the server-recorded timestamp
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(e);
  }
  return [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([day, evts]) => ({ day, ...summariseEvents(evts) }));
}

export function groupByAd(events) {
  const byAd = new Map();
  for (const e of events) {
    if (!byAd.has(e.adId)) byAd.set(e.adId, []);
    byAd.get(e.adId).push(e);
  }
  return [...byAd.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([adId, evts]) => ({ adId, ...summariseEvents(evts) }));
}
