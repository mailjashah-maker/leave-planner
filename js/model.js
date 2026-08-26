/**
 * model.js — the shape of everything, plus defaults, ids and migrations.
 *
 * The whole app state is one plain object. Adapters persist it; nothing here
 * knows or cares whether that ends up in localStorage or a SharePoint list.
 */

import { todayISO, nowStamp, addDays } from './dates.js';

export const SCHEMA_VERSION = 3;

export const STATUS = {
  PENDING: 'Pending',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  CANCELLED: 'Cancelled',
  WAITLISTED: 'Waitlisted',
};

/** Statuses that occupy a slot on the calendar and count toward the daily cap. */
export const BLOCKING_STATUSES = [STATUS.APPROVED];
/** Statuses still "live" — shown on the calendar, included in booked balance. */
export const LIVE_STATUSES = [STATUS.APPROVED, STATUS.PENDING, STATUS.WAITLISTED];

export const HALF = { FULL: 'FULL', AM: 'AM', PM: 'PM' };

export const ROLE = { MANAGER: 'manager', ADVISER: 'adviser' };

/**
 * Palette assigned round-robin to advisers. Chosen to stay distinguishable
 * against both the light and dark Teams themes, and to avoid putting a red and
 * a green next to each other in the rotation.
 */
export const ADVISER_COLORS = [
  '#4F6BED', '#C239B3', '#0E7C7B', '#D67A00', '#8764B8',
  '#0F7A3D', '#B4304A', '#3A7DBF', '#946200', '#5A5FC7',
  '#087A87', '#A4262C', '#6B57C4', '#2E7D32', '#B5561C',
];

export function newId(prefix = 'id') {
  const rand = (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`)
    .replace(/-/g, '')
    .slice(0, 12);
  return `${prefix}_${rand}`;
}

export function initialsOf(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '??';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function defaultLeaveTypes() {
  return [
    { id: 'lt_annual',   name: 'Annual leave',   color: '#4F6BED', emoji: '\u{1F334}', deductsBalance: true,  countsForConflict: true,  needsApproval: true,  order: 1 },
    { id: 'lt_sick',     name: 'Sick leave',     color: '#B4304A', emoji: '\u{1F912}', deductsBalance: false, countsForConflict: false, needsApproval: false, order: 2 },
    { id: 'lt_unpaid',   name: 'Unpaid leave',   color: '#946200', emoji: '\u{1F4B8}', deductsBalance: false, countsForConflict: true,  needsApproval: true,  order: 3 },
    { id: 'lt_comp',     name: 'Comp off',       color: '#0E7C7B', emoji: '\u{1F501}', deductsBalance: true,  countsForConflict: true,  needsApproval: true,  order: 4 },
    { id: 'lt_training', name: 'Training',       color: '#8764B8', emoji: '\u{1F4DA}', deductsBalance: false, countsForConflict: true,  needsApproval: true,  order: 5 },
    { id: 'lt_wfh',      name: 'Work from home', color: '#0F7A3D', emoji: '\u{1F3E0}', deductsBalance: false, countsForConflict: false, needsApproval: false, order: 6 },
  ];
}

export function defaultSettings() {
  return {
    orgName: 'Adviser Leave Planner',

    // The core rule. 1 = "no two advisers off on the same day".
    maxConcurrentApproved: 1,

    // Mon-Fri. 0 = Sunday.
    workWeek: [1, 2, 3, 4, 5],
    weekStart: 1,

    // Automation
    autoApprove: true,           // clean requests approve themselves
    waitlistEnabled: true,       // clashes queue up and auto-promote on cancellation
    allowHalfDays: true,
    allowOppositeHalfDays: true, // one AM + one PM on the same date is not a clash
    noticeDays: 0,               // minimum days between today and the start date
    maxRequestDays: 30,          // sanity guard on a single request
    blockOnInsufficientBalance: false, // false = warn only

    // Entitlement
    leaveYearStart: '01-01',
    defaultEntitlement: 25,
    carryOverCap: 5,

    // Presentation
    theme: 'auto',               // auto | light | dark
    showWeekends: true,
    region: 'UK',
  };
}

export function makeAdviser(partial = {}, index = 0) {
  const name = partial.name || 'New adviser';
  return {
    id: partial.id || newId('adv'),
    name,
    email: partial.email || '',
    upn: (partial.upn || partial.email || '').toLowerCase(),
    initials: partial.initials || initialsOf(name),
    color: partial.color || ADVISER_COLORS[index % ADVISER_COLORS.length],
    team: partial.team || 'Advisers',
    role: partial.role || ROLE.ADVISER,
    entitlement: partial.entitlement ?? null,   // null = inherit the settings default
    carriedOver: partial.carriedOver ?? 0,
    active: partial.active ?? true,
    joinedOn: partial.joinedOn || null,
    notes: partial.notes || '',
  };
}

export function makeRequest(partial = {}) {
  const start = partial.start || todayISO();
  return {
    id: partial.id || newId('req'),
    adviserId: partial.adviserId || '',
    typeId: partial.typeId || 'lt_annual',
    start,
    end: partial.end || start,
    startHalf: partial.startHalf || HALF.FULL,
    endHalf: partial.endHalf || HALF.FULL,
    note: partial.note || '',
    status: partial.status || STATUS.PENDING,
    createdAt: partial.createdAt || nowStamp(),
    createdBy: partial.createdBy || '',
    decidedAt: partial.decidedAt || null,
    decidedBy: partial.decidedBy || null,
    decisionNote: partial.decisionNote || '',
    overrideReason: partial.overrideReason || '',
    waitlistFor: partial.waitlistFor || null, // the date that pushed it onto the waitlist
  };
}

export function makeHoliday(partial = {}) {
  return {
    id: partial.id || newId('hol'),
    date: partial.date || todayISO(),
    name: partial.name || 'Public holiday',
    region: partial.region || 'UK',
  };
}

export function makeBlackout(partial = {}) {
  return {
    id: partial.id || newId('blk'),
    start: partial.start || todayISO(),
    end: partial.end || partial.start || todayISO(),
    name: partial.name || 'Blackout period',
    // 0 = nobody off at all. A higher number relaxes the normal cap for this
    // window, which is handy for a quiet period where two can be off.
    maxConcurrent: partial.maxConcurrent ?? 0,
    note: partial.note || '',
  };
}

export function makeAudit(action, detail, actor) {
  return {
    id: newId('aud'),
    ts: nowStamp(),
    actor: actor || 'system',
    action,
    detail: detail || '',
  };
}

export function emptyState() {
  return {
    version: SCHEMA_VERSION,
    settings: defaultSettings(),
    advisers: [],
    leaveTypes: defaultLeaveTypes(),
    holidays: [],
    blackouts: [],
    requests: [],
    audit: [],
  };
}

/**
 * UK bank holidays for the years this app is most likely to be used in.
 * Settings has an importer for other regions; these exist so a fresh install
 * already knows not to book leave on Christmas Day.
 */
export function ukBankHolidays(years = [2026, 2027]) {
  const table = {
    2026: [
      ['2026-01-01', 'New Year’s Day'], ['2026-04-03', 'Good Friday'], ['2026-04-06', 'Easter Monday'],
      ['2026-05-04', 'Early May bank holiday'], ['2026-05-25', 'Spring bank holiday'],
      ['2026-08-31', 'Summer bank holiday'], ['2026-12-25', 'Christmas Day'], ['2026-12-28', 'Boxing Day (substitute)'],
    ],
    2027: [
      ['2027-01-01', 'New Year’s Day'], ['2027-03-26', 'Good Friday'], ['2027-03-29', 'Easter Monday'],
      ['2027-05-03', 'Early May bank holiday'], ['2027-05-31', 'Spring bank holiday'],
      ['2027-08-30', 'Summer bank holiday'], ['2027-12-27', 'Christmas Day (substitute)'], ['2027-12-28', 'Boxing Day (substitute)'],
    ],
  };
  const out = [];
  for (const y of years) {
    for (const [date, name] of (table[y] || [])) {
      out.push(makeHoliday({ id: `hol_uk_${date}`, date, name, region: 'UK' }));
    }
  }
  return out;
}

/**
 * A small, believable starting dataset so the calendar is not a blank grid on
 * first run. Settings has a one-click "clear sample data".
 */
export function sampleState() {
  const state = emptyState();
  state.holidays = ukBankHolidays();

  const names = [
    ['Priya Nair', 'Team A'], ['Daniel Okafor', 'Team A'], ['Sofia Marchetti', 'Team A'],
    ['Tom Bradshaw', 'Team B'], ['Aisha Rahman', 'Team B'], ['Luke Fernandes', 'Team B'],
  ];
  state.advisers = names.map(([name, team], i) => makeAdviser({
    name,
    team,
    email: `${name.toLowerCase().replace(/[^a-z]+/g, '.')}@example.com`,
  }, i));

  const t = todayISO();
  const holidayDates = new Set(state.holidays.map((holiday) => holiday.date));

  /**
   * Offsets are counted in *working* days, not calendar days. Anchoring the
   * sample to Mondays-to-Fridays keeps the demo looking populated whatever day
   * of the week someone first opens it — a seed that lands on a Saturday shows
   * an empty grid and teaches nothing.
   */
  const workingOffset = (n) => {
    let iso = t;
    let moved = 0;
    let guard = 0;
    const step = n >= 0 ? 1 : -1;
    while (moved < Math.abs(n) && guard < 400) {
      iso = addDays(iso, step);
      const day = new Date(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))).getDay();
      if (day !== 0 && day !== 6 && !holidayDates.has(iso)) moved += 1;
      guard += 1;
    }
    return iso;
  };

  /** Walk forward `len - 1` working days from a start date. */
  const spanEnd = (startISO, len) => {
    let iso = startISO;
    let counted = 1;
    let guard = 0;
    while (counted < len && guard < 60) {
      iso = addDays(iso, 1);
      const day = new Date(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))).getDay();
      if (day !== 0 && day !== 6 && !holidayDates.has(iso)) counted += 1;
      guard += 1;
    }
    return iso;
  };

  const seed = [
    { who: 0, from: 2,   len: 3, type: 'lt_annual',   status: STATUS.APPROVED,   note: 'Family trip' },
    { who: 1, from: 7,   len: 2, type: 'lt_annual',   status: STATUS.APPROVED,   note: '' },
    { who: 2, from: 7,   len: 1, type: 'lt_annual',   status: STATUS.WAITLISTED, note: 'Dentist' },
    { who: 3, from: 12,  len: 5, type: 'lt_annual',   status: STATUS.APPROVED,   note: 'Booked back in January' },
    { who: 4, from: 19,  len: 1, type: 'lt_training', status: STATUS.PENDING,    note: 'Refresher course' },
    { who: 5, from: -4,  len: 1, type: 'lt_sick',     status: STATUS.APPROVED,   note: 'Flu' },
    { who: 1, from: 24,  len: 3, type: 'lt_annual',   status: STATUS.PENDING,    note: '' },
    // Offset 10 sits in the gap between Daniel (7-8) and Tom (12-16); the
    // sample must obey the same one-per-day rule the app enforces.
    { who: 5, from: 10,  len: 1, type: 'lt_annual',   status: STATUS.APPROVED,   note: 'Half day — school run', half: 'PM' },
  ];

  state.requests = seed.map((s) => {
    const start = workingOffset(s.from);
    return makeRequest({
      adviserId: state.advisers[s.who].id,
      typeId: s.type,
      start,
      end: spanEnd(start, s.len),
      startHalf: s.half || HALF.FULL,
      endHalf: s.half || HALF.FULL,
      status: s.status,
      note: s.note,
      createdBy: 'sample data',
      decidedAt: s.status === STATUS.APPROVED ? nowStamp() : null,
      decidedBy: s.status === STATUS.APPROVED ? 'sample data' : null,
    });
  });

  state.audit = [makeAudit('seed', 'Sample data created', 'system')];
  return state;
}

/** Bring older saved payloads up to the current schema. */
export function migrate(raw) {
  if (!raw || typeof raw !== 'object') return emptyState();
  const state = { ...emptyState(), ...raw };
  state.settings = { ...defaultSettings(), ...(raw.settings || {}) };
  state.leaveTypes = Array.isArray(raw.leaveTypes) && raw.leaveTypes.length
    ? raw.leaveTypes
    : defaultLeaveTypes();
  for (const key of ['advisers', 'holidays', 'blackouts', 'requests', 'audit']) {
    if (!Array.isArray(state[key])) state[key] = [];
  }
  // v1 -> v2: half-days moved from booleans to AM/PM/FULL slots.
  state.requests = state.requests.map((r) => {
    const req = { ...makeRequest(), ...r };
    if (r.halfDayStart === true && req.startHalf === HALF.FULL) req.startHalf = HALF.PM;
    if (r.halfDayEnd === true && req.endHalf === HALF.FULL) req.endHalf = HALF.AM;
    delete req.halfDayStart;
    delete req.halfDayEnd;
    if (req.end < req.start) req.end = req.start;
    return req;
  });
  // v2 -> v3: advisers gained upn/role so Graph sign-in can match a person.
  state.advisers = state.advisers.map((a, i) => ({
    ...makeAdviser({}, i),
    ...a,
    upn: (a.upn || a.email || '').toLowerCase(),
  }));
  state.version = SCHEMA_VERSION;
  return state;
}
