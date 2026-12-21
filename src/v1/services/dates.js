import NotificationPreference from "../../models/NotificationPreference.js";

export const DEFAULT_TZ = "Africa/Lagos";

/** "YYYY-MM-DD" for `date` in the given IANA time zone. */
export function localDay(date = new Date(), timeZone = DEFAULT_TZ) {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

export async function getTimeZone(accountId) {
  const prefs = await NotificationPreference.findOne({ account: accountId }).select("timeZone").lean();
  return prefs?.timeZone || DEFAULT_TZ;
}

export function relativeLabel(date, now = new Date()) {
  const days = Math.floor((now - new Date(date)) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days} days ago`;
  return new Date(date).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

// ---- zoned time helpers (no external date library) ----
function tzOffsetMs(instantMs, timeZone) {
  const t = Math.floor(instantMs / 1000) * 1000;
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(new Date(t)).filter((p) => p.type !== "literal").map((p) => [p.type, Number(p.value)]));
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - t;
}

/** The UTC instant at which the wall clock in `timeZone` reads `day` + `hhmm`. */
export function zonedInstant(day, hhmm, timeZone) {
  const [y, m, d] = day.split("-").map(Number);
  const [h, mi] = hhmm.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, h, mi);
  const first = guess - tzOffsetMs(guess, timeZone);
  return new Date(guess - tzOffsetMs(first, timeZone)); // second pass settles DST edges
}

export function addDays(day, n) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Next time (strictly after `after`) a daily reminder at timeOfDay is due, honouring start/end dates. null = finished. */
export function nextDoseAfter({ timeOfDay, startDate, endDate }, timeZone, after = new Date()) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(timeOfDay || "")) return null;
  const startDay = startDate ? new Date(startDate).toISOString().slice(0, 10) : null;
  const endDay = endDate ? new Date(endDate).toISOString().slice(0, 10) : null;
  let day = localDay(after, timeZone);
  if (startDay && startDay > day) day = startDay;
  for (let i = 0; i < 3; i += 1, day = addDays(day, 1)) {
    if (endDay && day > endDay) return null;
    const at = zonedInstant(day, timeOfDay, timeZone);
    if (at > after) return at;
  }
  return null;
}
