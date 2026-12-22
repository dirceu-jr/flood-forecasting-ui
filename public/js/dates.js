/**
 * Timezone-safe date and datetime formatting utilities for GloFAS v5.0 forecasts.
 *
 * Uses native `Temporal.PlainDate` / `Temporal.Instant` where available, falling back to
 * explicit UTC calendar instants with `Intl.DateTimeFormat` so ISO calendar dates
 * (`YYYY-MM-DD`) never drift by -1 day for viewers west of UTC (e.g., South America).
 */

const longDateFmt = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

const mediumDateFmt = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

const shortDateFmt = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

const utcDateTimeFmt = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  timeZone: "UTC",
  timeZoneName: "short",
});

function toUtcCalendarDate(isoDate) {
  if (!isoDate || typeof isoDate !== "string") return null;
  if (typeof Temporal !== "undefined" && Temporal && Temporal.PlainDate) {
    const plain = Temporal.PlainDate.from(isoDate.slice(0, 10));
    return new Date(plain.toZonedDateTime("UTC").epochMilliseconds);
  }
  const [y, m, d] = isoDate.slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(Date.UTC(y, m - 1, d));
}

/**
 * Format an ISO calendar date ("2026-12-22") as e.g. "Tue, Dec 22, 2026".
 */
export function formatCalendarDate(isoDate) {
  const dt = toUtcCalendarDate(isoDate);
  if (!dt) return isoDate || "—";
  return longDateFmt.format(dt);
}

/**
 * Format an ISO calendar date ("2026-12-22") compactly as e.g. "Dec 22".
 */
export function formatShortDate(isoDate) {
  const dt = toUtcCalendarDate(isoDate);
  if (!dt) return isoDate || "";
  return shortDateFmt.format(dt);
}

/**
 * Format a calendar date range ("2026-12-22", "2026-12-24") as e.g. "Dec 22 – 24, 2026".
 */
export function formatDateRange(startIso, endIso) {
  const start = toUtcCalendarDate(startIso);
  const end = toUtcCalendarDate(endIso);
  if (!start || !end) return startIso || "—";
  if (typeof mediumDateFmt.formatRange === "function") {
    return mediumDateFmt.formatRange(start, end);
  }
  return `${mediumDateFmt.format(start)} – ${mediumDateFmt.format(end)}`;
}

/**
 * Format a GloFAS 00:00 UTC initialization run ("2026-12-21") as e.g. "Dec 21, 2026, 00:00 UTC".
 */
export function formatForecastRunUtc(forecastDateIso) {
  const dt = toUtcCalendarDate(forecastDateIso);
  if (!dt) return forecastDateIso || "—";
  return utcDateTimeFmt.format(dt);
}
