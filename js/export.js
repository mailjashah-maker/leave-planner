/**
 * export.js — getting the data back out.
 *
 * ICS so leave shows up in Outlook, CSV for payroll and reporting, JSON for
 * backup and moving between storage modes.
 */

import { eachDay, addDays, todayISO, fmtDate, fmtRange, parseISO } from './dates.js';
import { requestCost, occupiedDays } from './rules.js';
import { STATUS, LIVE_STATUSES } from './model.js';

/* ------------------------------------------------------------------ *
 * ICS
 * ------------------------------------------------------------------ */

function icsEscape(text) {
  return String(text || '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

function icsDate(iso) {
  return iso.replace(/-/g, '');
}

function icsStamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/** RFC 5545 says lines wrap at 75 octets; Outlook is fussy about it. */
function fold(line) {
  if (line.length <= 74) return line;
  const parts = [line.slice(0, 74)];
  let rest = line.slice(74);
  while (rest.length > 73) {
    parts.push(` ${rest.slice(0, 73)}`);
    rest = rest.slice(73);
  }
  if (rest) parts.push(` ${rest}`);
  return parts.join('\r\n');
}

/**
 * Build a calendar file. All-day events use DTEND exclusive, which is the part
 * everyone gets wrong — a one-day event ends the *next* day.
 */
export function buildICS(state, { adviserId = null, statuses = [STATUS.APPROVED], calName = 'Leave' } = {}) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Leave Planner//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${icsEscape(calName)}`,
    'X-PUBLISHED-TTL:PT1H',
  ];

  const requests = state.requests.filter((r) => (
    statuses.includes(r.status) && (!adviserId || r.adviserId === adviserId)
  ));

  for (const req of requests) {
    const adviser = state.advisers.find((a) => a.id === req.adviserId);
    const type = state.leaveTypes.find((t) => t.id === req.typeId);
    const name = adviser?.name || 'Unknown';
    const halfNote = [
      req.startHalf !== 'FULL' ? `${req.start} ${req.startHalf} only` : '',
      req.endHalf !== 'FULL' && req.end !== req.start ? `${req.end} ${req.endHalf} only` : '',
    ].filter(Boolean).join('; ');

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${req.id}@leaveplanner`);
    lines.push(`DTSTAMP:${icsStamp()}`);
    lines.push(`DTSTART;VALUE=DATE:${icsDate(req.start)}`);
    lines.push(`DTEND;VALUE=DATE:${icsDate(addDays(req.end, 1))}`);
    lines.push(fold(`SUMMARY:${icsEscape(`${name} — ${type?.name || 'Leave'}${req.status !== STATUS.APPROVED ? ` (${req.status})` : ''}`)}`));
    const desc = [
      `${name} · ${type?.name || 'Leave'}`,
      `Status: ${req.status}`,
      `${requestCost(state, req)} working days`,
      halfNote,
      req.note ? `Note: ${req.note}` : '',
    ].filter(Boolean).join('\\n');
    lines.push(fold(`DESCRIPTION:${desc}`));
    lines.push('TRANSP:TRANSPARENT');
    lines.push(`STATUS:${req.status === STATUS.APPROVED ? 'CONFIRMED' : 'TENTATIVE'}`);
    if (adviser?.email) lines.push(fold(`ORGANIZER;CN=${icsEscape(name)}:mailto:${adviser.email}`));
    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

/* ------------------------------------------------------------------ *
 * CSV
 * ------------------------------------------------------------------ */

function csvCell(value) {
  const str = String(value ?? '');
  // A leading =, +, - or @ makes Excel treat the cell as a formula.
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function buildCSV(state, { statuses = null } = {}) {
  const header = [
    'Adviser', 'Email', 'Team', 'Leave type', 'Start', 'End', 'First day', 'Last day',
    'Working days', 'Status', 'Note', 'Requested', 'Decided by', 'Decided at', 'Override reason',
  ];
  const rows = state.requests
    .filter((r) => !statuses || statuses.includes(r.status))
    .sort((a, b) => a.start.localeCompare(b.start))
    .map((req) => {
      const adviser = state.advisers.find((a) => a.id === req.adviserId);
      const type = state.leaveTypes.find((t) => t.id === req.typeId);
      return [
        adviser?.name || '', adviser?.email || '', adviser?.team || '',
        type?.name || '', req.start, req.end,
        req.startHalf === 'FULL' ? 'Full day' : `${req.startHalf} only`,
        req.end === req.start ? '' : (req.endHalf === 'FULL' ? 'Full day' : `${req.endHalf} only`),
        requestCost(state, req), req.status, req.note || '',
        (req.createdAt || '').slice(0, 10), req.decidedBy || '', (req.decidedAt || '').slice(0, 10),
        req.overrideReason || '',
      ];
    });
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
}

/** A per-person summary — the one payroll actually asks for. */
export function buildBalanceCSV(state, balanceFn, onISO = todayISO()) {
  const header = ['Adviser', 'Email', 'Team', 'Leave year', 'Entitlement', 'Carried over', 'Taken', 'Booked ahead', 'Pending', 'Remaining'];
  const rows = state.advisers
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((a) => {
      const b = balanceFn(state, a.id, onISO);
      return [a.name, a.email, a.team, b.label, b.entitlement, b.carried, b.taken, b.booked, b.pending, b.remaining];
    });
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
}

/* ------------------------------------------------------------------ *
 * JSON
 * ------------------------------------------------------------------ */

export function buildJSON(state) {
  return JSON.stringify({ ...state, exportedAt: new Date().toISOString() }, null, 2);
}

/**
 * Import advisers from pasted text — one per line, "Name, email, team".
 * Deliberately forgiving: people paste out of Outlook and Excel.
 */
export function parsePeopleText(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    // Handle "Name <email@x.com>" as well as comma-separated columns.
    const angle = line.match(/^(.*?)[<(]([^>)]+@[^>)]+)[>)]\s*(?:,\s*(.*))?$/);
    if (angle) {
      out.push({ name: angle[1].trim().replace(/[,;]$/, ''), email: angle[2].trim(), team: (angle[3] || '').trim() });
      continue;
    }
    const parts = line.split(/[,\t;]/).map((p) => p.trim()).filter(Boolean);
    if (!parts.length) continue;
    const emailPart = parts.find((p) => p.includes('@')) || '';
    const name = parts.find((p) => !p.includes('@')) || emailPart.split('@')[0];
    const team = parts.filter((p) => p !== name && p !== emailPart)[0] || '';
    out.push({ name, email: emailPart, team });
  }
  return out;
}

/** Pull public holidays from pasted "YYYY-MM-DD, Name" lines. */
export function parseHolidaysText(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/(\d{4}-\d{2}-\d{2})\s*[,\t;-]?\s*(.*)/);
    if (m) out.push({ date: m[1], name: (m[2] || 'Public holiday').trim() });
  }
  return out;
}
