/**
 * dates.js — every date in this app is a plain "YYYY-MM-DD" string.
 *
 * Rule: never hand a date string to `new Date(str)` directly. That parses as UTC
 * and silently shifts the day for anyone west of Greenwich. Everything below
 * builds Dates from explicit y/m/d parts so a day is a day, everywhere.
 */

export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];
export const MONTH_SHORT = MONTH_NAMES.map((m) => m.slice(0, 3));

/** "YYYY-MM-DD" -> Date at local midnight. */
export function parseISO(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return new Date(y, m - 1, d);
}

/** Date -> "YYYY-MM-DD" using local calendar fields. */
export function toISO(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function todayISO() {
  return toISO(new Date());
}

export function isValidISO(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))) return false;
  const d = parseISO(iso);
  return !Number.isNaN(d.getTime()) && toISO(d) === iso;
}

export function addDays(iso, n) {
  const d = parseISO(iso);
  d.setDate(d.getDate() + n);
  return toISO(d);
}

export function addMonths(iso, n) {
  const d = parseISO(iso);
  const targetMonth = d.getMonth() + n;
  const anchor = new Date(d.getFullYear(), targetMonth, 1);
  // Clamp: 31 Jan + 1 month should land on 28/29 Feb, not 2/3 March.
  const lastDay = daysInMonth(anchor.getFullYear(), anchor.getMonth());
  anchor.setDate(Math.min(d.getDate(), lastDay));
  return toISO(anchor);
}

export function daysInMonth(year, monthIndex) {
  return new Date(year, monthIndex + 1, 0).getDate();
}

/** Whole days from a to b (b - a). Negative if b is earlier. */
export function diffDays(aISO, bISO) {
  const a = parseISO(aISO);
  const b = parseISO(bISO);
  return Math.round((b - a) / 86400000);
}

export function minISO(a, b) { return a <= b ? a : b; }
export function maxISO(a, b) { return a >= b ? a : b; }
export function clampISO(iso, lo, hi) { return minISO(maxISO(iso, lo), hi); }

/** Day of week, 0 = Sunday. */
export function dow(iso) {
  return parseISO(iso).getDay();
}

/** Inclusive list of ISO dates from start to end. Capped to avoid runaway loops. */
export function eachDay(startISO, endISO, cap = 3660) {
  const out = [];
  if (!isValidISO(startISO) || !isValidISO(endISO) || endISO < startISO) return out;
  let cur = startISO;
  while (cur <= endISO && out.length < cap) {
    out.push(cur);
    cur = addDays(cur, 1);
  }
  return out;
}

export function startOfMonth(iso) {
  const d = parseISO(iso);
  return toISO(new Date(d.getFullYear(), d.getMonth(), 1));
}

export function endOfMonth(iso) {
  const d = parseISO(iso);
  return toISO(new Date(d.getFullYear(), d.getMonth() + 1, 0));
}

/** Start of the week containing `iso`, given a week-start day (0=Sun, 1=Mon). */
export function startOfWeek(iso, weekStart = 1) {
  const delta = (dow(iso) - weekStart + 7) % 7;
  return addDays(iso, -delta);
}

/**
 * The 6x7 grid a month calendar renders: always 42 cells so the grid never
 * reflows between months.
 */
export function monthGrid(anchorISO, weekStart = 1) {
  const first = startOfMonth(anchorISO);
  const gridStart = startOfWeek(first, weekStart);
  const cells = [];
  for (let i = 0; i < 42; i++) cells.push(addDays(gridStart, i));
  return cells;
}

/** Ordered weekday header labels for a given week start. */
export function weekdayHeaders(weekStart = 1, short = true) {
  const src = short ? DAY_SHORT : DAY_NAMES;
  return Array.from({ length: 7 }, (_, i) => src[(weekStart + i) % 7]);
}

export function isSameMonth(a, b) {
  return a.slice(0, 7) === b.slice(0, 7);
}

export function monthLabel(iso) {
  const d = parseISO(iso);
  return `${MONTH_NAMES[d.getMonth()]} ${d.getFullYear()}`;
}

/** "12 Aug 2026" */
export function fmtDate(iso) {
  if (!isValidISO(iso)) return '';
  const d = parseISO(iso);
  return `${d.getDate()} ${MONTH_SHORT[d.getMonth()]} ${d.getFullYear()}`;
}

/** "Wed 12 Aug" — compact, no year. */
export function fmtDayShort(iso) {
  if (!isValidISO(iso)) return '';
  const d = parseISO(iso);
  return `${DAY_SHORT[d.getDay()]} ${d.getDate()} ${MONTH_SHORT[d.getMonth()]}`;
}

/** "12 Aug – 18 Aug 2026", collapsing repeated month/year. */
export function fmtRange(startISO, endISO) {
  if (!isValidISO(startISO)) return '';
  if (!isValidISO(endISO) || endISO === startISO) return fmtDate(startISO);
  const a = parseISO(startISO);
  const b = parseISO(endISO);
  const sameYear = a.getFullYear() === b.getFullYear();
  const sameMonth = sameYear && a.getMonth() === b.getMonth();
  if (sameMonth) return `${a.getDate()}–${b.getDate()} ${MONTH_SHORT[b.getMonth()]} ${b.getFullYear()}`;
  if (sameYear) return `${a.getDate()} ${MONTH_SHORT[a.getMonth()]} – ${b.getDate()} ${MONTH_SHORT[b.getMonth()]} ${b.getFullYear()}`;
  return `${fmtDate(startISO)} – ${fmtDate(endISO)}`;
}

/** Relative phrasing for "starts in 3 days" style hints. */
export function relativeDays(iso, fromISO = todayISO()) {
  const n = diffDays(fromISO, iso);
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n === -1) return 'yesterday';
  if (n > 0) return `in ${n} days`;
  return `${Math.abs(n)} days ago`;
}

/**
 * The leave year containing `iso`, given a "MM-DD" start.
 * Returns { start, end, label } — e.g. an April start gives "2026/27".
 */
export function leaveYearFor(iso, leaveYearStart = '01-01') {
  const [sm, sd] = leaveYearStart.split('-').map(Number);
  const d = parseISO(iso);
  let year = d.getFullYear();
  const boundary = toISO(new Date(year, sm - 1, sd));
  if (iso < boundary) year -= 1;
  const start = toISO(new Date(year, sm - 1, sd));
  const end = addDays(toISO(new Date(year + 1, sm - 1, sd)), -1);
  const label = start.slice(5) === '01-01' ? String(year) : `${year}/${String(year + 1).slice(2)}`;
  return { start, end, label };
}

/** ISO-8601 week number — used by the timeline ruler. */
export function isoWeek(iso) {
  const d = parseISO(iso);
  const target = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  target.setDate(target.getDate() + 3 - ((target.getDay() + 6) % 7));
  const firstThursday = new Date(target.getFullYear(), 0, 4);
  firstThursday.setDate(firstThursday.getDate() + 3 - ((firstThursday.getDay() + 6) % 7));
  return 1 + Math.round((target - firstThursday) / (7 * 86400000));
}

/** Two inclusive ranges overlap? */
export function rangesOverlap(aStart, aEnd, bStart, bEnd) {
  return aStart <= bEnd && bStart <= aEnd;
}

/** Compact UTC stamp for audit rows and ICS output. */
export function nowStamp() {
  return new Date().toISOString();
}
