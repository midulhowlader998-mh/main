import { NotificationError } from "./errors.js";
import { CATEGORIES, LOCALES } from "./templates.js";

export const CHANNELS = Object.freeze(["in_app", "email", "sms", "push"]);

export function defaultPreferences() {
  return {
    locale: "bn",
    channels: { in_app: true, email: true, sms: true, push: true },
    categories: Object.fromEntries(CATEGORIES.map((c) => [c, true])),
    // Asia/Dhaka is UTC+6 year-round; offset is explicit, never guessed
    // from the server clock. Callers pass the user's real offset.
    quietHours: { enabled: false, start: "22:00", end: "07:00", utcOffsetMinutes: 360 },
  };
}

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
function parseTime(value, field) {
  const m = TIME.exec(String(value ?? ""));
  if (!m) throw new NotificationError("INVALID_PREFERENCES",
    `${field} must be HH:MM (24h), got ${value}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

/** Merge + validate a partial preference update over current values. */
export function validatePreferences(input = {}, base = defaultPreferences()) {
  const prefs = structuredClone(base);
  if (input.locale !== undefined) {
    if (!LOCALES.includes(input.locale))
      throw new NotificationError("INVALID_PREFERENCES", `locale must be one of ${LOCALES.join("/")}`);
    prefs.locale = input.locale;
  }
  for (const [group, allowed] of [["channels", CHANNELS], ["categories", CATEGORIES]]) {
    if (input[group] === undefined) continue;
    if (typeof input[group] !== "object" || input[group] === null)
      throw new NotificationError("INVALID_PREFERENCES", `${group} must be an object`);
    for (const [key, value] of Object.entries(input[group])) {
      if (!allowed.includes(key))
        throw new NotificationError("INVALID_PREFERENCES", `unknown ${group} key: ${key}`);
      if (typeof value !== "boolean")
        throw new NotificationError("INVALID_PREFERENCES", `${group}.${key} must be boolean`);
      prefs[group][key] = value;
    }
  }
  if (input.quietHours !== undefined) {
    const q = { ...prefs.quietHours, ...input.quietHours };
    if (typeof q.enabled !== "boolean")
      throw new NotificationError("INVALID_PREFERENCES", "quietHours.enabled must be boolean");
    const start = parseTime(q.start, "quietHours.start");
    const end = parseTime(q.end, "quietHours.end");
    if (start === end)
      throw new NotificationError("INVALID_PREFERENCES",
        "quietHours start and end must differ (use enabled:false for no quiet hours)");
    if (!Number.isInteger(q.utcOffsetMinutes) || q.utcOffsetMinutes < -720 || q.utcOffsetMinutes > 840)
      throw new NotificationError("INVALID_PREFERENCES",
        "quietHours.utcOffsetMinutes must be an integer in [-720, 840]");
    prefs.quietHours = q;
  }
  return prefs;
}

function localMinutes(date, offsetMinutes) {
  const shifted = new Date(date.getTime() + offsetMinutes * 60000);
  return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
}

/** Is `date` inside quiet hours? Handles windows wrapping midnight. */
export function isQuietTime(quietHours, date) {
  if (!quietHours?.enabled) return false;
  const start = parseTime(quietHours.start, "quietHours.start");
  const end = parseTime(quietHours.end, "quietHours.end");
  const now = localMinutes(date, quietHours.utcOffsetMinutes);
  return start < end ? (now >= start && now < end)
                     : (now >= start || now < end);
}

/**
 * Next instant quiet hours end (the moment a deferred delivery may go
 * out). Returns `date` unchanged when not in quiet hours.
 */
export function quietHoursEnd(quietHours, date) {
  if (!isQuietTime(quietHours, date)) return new Date(date);
  const offset = quietHours.utcOffsetMinutes;
  const end = parseTime(quietHours.end, "quietHours.end");
  const shifted = new Date(date.getTime() + offset * 60000);
  const candidate = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(),
    shifted.getUTCDate(), Math.floor(end / 60), end % 60) - offset * 60000;
  // End already passed in local terms (evening side of a wrapped window)
  // means it falls on the next local day.
  return new Date(candidate > date.getTime() ? candidate : candidate + 86400000);
}
