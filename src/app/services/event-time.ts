// Provider timestamps without an offset are wall times at the library. All-day
// values are calendar dates, represented at UTC midnight for iCalendar/Android.
export const LIBRARY_TIME_ZONE = 'America/New_York';

const DAY_MS = 86_400_000;
const DATE_TIME =
  /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:?\d{2})?)?$/i;

let lastZone: string | undefined;
let formatter: Intl.DateTimeFormat;

function zoneFormatter(zone: string): Intl.DateTimeFormat {
  if (zone === lastZone) return formatter;
  try {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    lastZone = zone;
    return formatter;
  } catch {
    if (zone === LIBRARY_TIME_ZONE) throw new RangeError('Missing library time zone');
    return zoneFormatter(LIBRARY_TIME_ZONE);
  }
}

function offsetAt(instant: number, zone: Intl.DateTimeFormat): number {
  const fields: Record<string, number> = {};
  for (const part of zone.formatToParts(instant)) {
    if (part.type !== 'literal') fields[part.type] = Number(part.value);
  }
  const local = Date.UTC(
    fields['year'],
    fields['month'] - 1,
    fields['day'],
    fields['hour'],
    fields['minute'],
    fields['second']
  );
  return local - Math.floor(instant / 1000) * 1000;
}

export function eventDate(
  value: string | Date | null | undefined,
  timezone?: string | null,
  allDay = false
): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== 'string') return null;
  const parsed = DATE_TIME.exec(value.trim());
  if (!parsed || parsed[1].startsWith('0000-')) return null;

  const [, day, clock = '00:00:00', offset] = parsed;
  const date = new Date(day + 'T00:00:00Z');
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== day) return null;
  if (allDay) return date;

  const raw = Date.parse(day + 'T' + clock + (offset ?? 'Z'));
  if (!Number.isFinite(raw)) return null;
  if (offset) return new Date(raw);

  const zone = zoneFormatter(
    (typeof timezone === 'string' && timezone.trim()) || LIBRARY_TIME_ZONE
  );
  // Use the earlier occurrence during the fall overlap. For a nonexistent
  // spring time, advance by the gap, matching normal calendar behavior.
  const before = offsetAt(raw - DAY_MS, zone);
  const first = raw - before;
  const actual = offsetAt(first, zone);
  if (actual === before) return new Date(first);
  const second = raw - actual;
  return new Date(offsetAt(second, zone) === actual ? second : first);
}

export function eventEnd(
  start: Date,
  end: string | null | undefined,
  timezone?: string | null,
  allDay = false
): Date {
  const explicit = eventDate(end, timezone, allDay);
  if (allDay) {
    // A midnight end is exclusive. Some feeds use the last day's 23:59:59.
    const clock = DATE_TIME.exec(end ?? '')?.[2];
    if (explicit && explicit >= start && clock && /[1-9]/.test(clock)) {
      return new Date(explicit.getTime() + DAY_MS);
    }
    return explicit && explicit > start ? explicit : new Date(start.getTime() + DAY_MS);
  }
  return explicit && explicit > start ? explicit : new Date(start.getTime() + 2 * 60 * 60 * 1000);
}

export function eventHasEnded(
  event: {
    start_date: string;
    end_date?: string | null;
    timezone?: string | null;
    allDay?: boolean;
  },
  now = Date.now()
): boolean {
  const { start_date: startText, end_date: endText, timezone, allDay } = event;
  const start = eventDate(startText, timezone, allDay);
  if (!start) {
    const end = eventDate(endText, timezone);
    return !!end && now >= end.getTime();
  }
  if (allDay || (!endText && /^\d{4}-\d{2}-\d{2}(?:[T ]00:00(?::00)?)?$/.test(startText))) {
    const day = allDay ? start : eventDate(startText, timezone, true);
    if (!day) return false;
    const exclusiveDay = eventEnd(day, endText, timezone, true).toISOString().slice(0, 10);
    const midnight = eventDate(exclusiveDay, timezone);
    return !!midnight && now >= midnight.getTime();
  }
  return now >= eventEnd(start, endText, timezone).getTime();
}
