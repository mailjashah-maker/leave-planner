/**
 * rules.js — the conflict engine.
 *
 * This is the part that enforces "no two advisers off on the same day". Every
 * decision the app makes about a request routes through evaluateRequest(); the
 * views only render what this file concludes.
 *
 * Pure functions, no DOM, no storage. That is deliberate — it means the rules
 * can be tested headlessly, and the same code decides both what the calendar
 * paints and what an approval is allowed to do.
 */

import {
  eachDay, dow, addDays, diffDays, todayISO, rangesOverlap,
  leaveYearFor, maxISO, minISO, fmtDayShort, isValidISO,
} from './dates.js';
import { STATUS, BLOCKING_STATUSES, LIVE_STATUSES, HALF } from './model.js';

/* ------------------------------------------------------------------ *
 * Calendar shape: working days, holidays, blackouts
 * ------------------------------------------------------------------ */

export function holidayOn(state, iso) {
  return state.holidays.find((h) => h.date === iso) || null;
}

export function blackoutOn(state, iso) {
  return state.blackouts.find((b) => iso >= b.start && iso <= b.end) || null;
}

export function isWeekend(state, iso) {
  return !state.settings.workWeek.includes(dow(iso));
}

/** A day nobody is expected to be at work: weekend or public holiday. */
export function isNonWorking(state, iso) {
  return isWeekend(state, iso) || Boolean(holidayOn(state, iso));
}

/**
 * How many advisers may be off on this date.
 * Non-working days return null, meaning "not applicable" rather than zero —
 * leave spanning a weekend is normal, it just does not consume anything.
 */
export function capacityOn(state, iso) {
  if (isNonWorking(state, iso)) return null;
  const blackout = blackoutOn(state, iso);
  if (blackout) return Math.max(0, Number(blackout.maxConcurrent) || 0);
  return Math.max(0, Number(state.settings.maxConcurrentApproved) || 0);
}

/* ------------------------------------------------------------------ *
 * Expanding a request into the days it actually occupies
 * ------------------------------------------------------------------ */

/**
 * Which half of a given date a request covers.
 * Returns 'FULL' | 'AM' | 'PM'. Middle days of a multi-day request are always
 * FULL; only the first and last date can be halves.
 */
export function slotOn(req, iso) {
  const single = req.start === req.end;
  if (single) return req.startHalf || HALF.FULL;
  if (iso === req.start) return req.startHalf || HALF.FULL;
  if (iso === req.end) return req.endHalf || HALF.FULL;
  return HALF.FULL;
}

/**
 * The working days a request consumes, with the fraction of a day each one
 * costs against the balance. Weekends and public holidays fall out here, which
 * is why a Friday-to-Monday booking costs two days rather than four.
 */
export function occupiedDays(state, req) {
  const out = [];
  for (const iso of eachDay(req.start, req.end)) {
    if (isNonWorking(state, iso)) continue;
    const slot = slotOn(req, iso);
    out.push({ date: iso, slot, fraction: slot === HALF.FULL ? 1 : 0.5 });
  }
  return out;
}

/** Total working-day cost of a request, halves included. */
export function requestCost(state, req) {
  return occupiedDays(state, req).reduce((sum, d) => sum + d.fraction, 0);
}

/* ------------------------------------------------------------------ *
 * Occupancy: who is already off, and does that fill the day
 * ------------------------------------------------------------------ */

function typeById(state, typeId) {
  return state.leaveTypes.find((t) => t.id === typeId) || null;
}

/** Does this request's leave type consume a slot on the daily cap? */
export function countsForConflict(state, req) {
  const type = typeById(state, req.typeId);
  return type ? type.countsForConflict !== false : true;
}

/**
 * Index of every conflict-consuming day across the whole dataset.
 *
 * Returns Map<iso, Array<{ adviserId, requestId, slot, status }>>.
 * Built once per render and reused, so a month view with hundreds of requests
 * still only walks the request list a single time.
 */
export function buildOccupancy(state, {
  statuses = BLOCKING_STATUSES,
  excludeRequestId = null,
  from = null,
  to = null,
} = {}) {
  const index = new Map();
  for (const req of state.requests) {
    if (excludeRequestId && req.id === excludeRequestId) continue;
    if (!statuses.includes(req.status)) continue;
    if (!countsForConflict(state, req)) continue;
    if (from && req.end < from) continue;
    if (to && req.start > to) continue;
    for (const day of occupiedDays(state, req)) {
      if (from && day.date < from) continue;
      if (to && day.date > to) continue;
      if (!index.has(day.date)) index.set(day.date, []);
      index.get(day.date).push({
        adviserId: req.adviserId,
        requestId: req.id,
        slot: day.slot,
        status: req.status,
      });
    }
  }
  return index;
}

/**
 * How many advisers a day is carrying, given the entries on it.
 *
 * With allowOppositeHalfDays on, an AM half and a PM half by two different
 * people do not collide, because nobody is ever short-staffed at the same
 * moment. That is modelled by counting each half of the day separately and
 * taking the worse of the two.
 */
export function occupancyOf(state, entries) {
  if (!entries || !entries.length) return 0;
  const distinct = new Map();
  for (const e of entries) {
    const prev = distinct.get(e.adviserId);
    // One adviser with both an AM and a PM booking is a full day, not two people.
    if (!prev) distinct.set(e.adviserId, e.slot);
    else if (prev !== e.slot) distinct.set(e.adviserId, HALF.FULL);
  }
  const slots = [...distinct.values()];
  if (!state.settings.allowOppositeHalfDays) return slots.length;
  const am = slots.filter((s) => s === HALF.FULL || s === HALF.AM).length;
  const pm = slots.filter((s) => s === HALF.FULL || s === HALF.PM).length;
  return Math.max(am, pm);
}

/** Convenience: everything happening on one date, for the day detail panel. */
export function dayDetail(state, iso, occupancy = null) {
  const index = occupancy || buildOccupancy(state, { statuses: LIVE_STATUSES, from: iso, to: iso });
  const entries = index.get(iso) || [];
  const approved = entries.filter((e) => e.status === STATUS.APPROVED);
  const capacity = capacityOn(state, iso);
  const used = occupancyOf(state, approved);
  return {
    date: iso,
    capacity,
    used,
    free: capacity === null ? null : Math.max(0, capacity - used),
    isFull: capacity !== null && used >= capacity,
    nonWorking: isNonWorking(state, iso),
    weekend: isWeekend(state, iso),
    holiday: holidayOn(state, iso),
    blackout: blackoutOn(state, iso),
    entries,
    approved,
    pending: entries.filter((e) => e.status === STATUS.PENDING),
    waitlisted: entries.filter((e) => e.status === STATUS.WAITLISTED),
  };
}

/* ------------------------------------------------------------------ *
 * Evaluating a request
 * ------------------------------------------------------------------ */

/**
 * The single decision point.
 *
 * Returns:
 *   valid       — false means the request is malformed and cannot be saved
 *   blocks      — hard stops. A manager can still override, but only explicitly.
 *   warnings    — worth saying out loud, but not a reason to refuse.
 *   clashDays   — the dates that are already at capacity, with who holds them.
 *   verdict     — 'approve' | 'pending' | 'waitlist' | 'blocked'
 */
export function evaluateRequest(state, req, { ignoreRequestId = null, asOf = todayISO() } = {}) {
  const s = state.settings;
  const blocks = [];
  const warnings = [];
  const clashDays = [];

  const adviser = state.advisers.find((a) => a.id === req.adviserId);
  const type = typeById(state, req.typeId);

  /* --- structural validity ------------------------------------- */
  if (!adviser) blocks.push({ code: 'no-adviser', message: 'Pick an adviser.' });
  if (!type) blocks.push({ code: 'no-type', message: 'Pick a leave type.' });
  if (!isValidISO(req.start) || !isValidISO(req.end)) {
    blocks.push({ code: 'bad-dates', message: 'Enter a valid start and end date.' });
    return { valid: false, blocks, warnings, clashDays, verdict: 'blocked', cost: 0, days: [] };
  }
  if (req.end < req.start) {
    blocks.push({ code: 'reversed', message: 'The end date is before the start date.' });
    return { valid: false, blocks, warnings, clashDays, verdict: 'blocked', cost: 0, days: [] };
  }

  const span = diffDays(req.start, req.end) + 1;
  if (s.maxRequestDays && span > s.maxRequestDays) {
    blocks.push({
      code: 'too-long',
      message: `That is ${span} calendar days. The limit for one request is ${s.maxRequestDays} — split it into two.`,
    });
  }

  const days = occupiedDays(state, req);
  const cost = days.reduce((sum, d) => sum + d.fraction, 0);

  if (!days.length) {
    blocks.push({
      code: 'no-working-days',
      message: 'Those dates are all weekend or public holiday — there is nothing to book.',
    });
  }

  if (!s.allowHalfDays && (req.startHalf !== HALF.FULL || req.endHalf !== HALF.FULL)) {
    blocks.push({ code: 'no-half-days', message: 'Half days are switched off in Settings.' });
  }

  /* --- notice period -------------------------------------------- */
  const notice = diffDays(asOf, req.start);
  if (s.noticeDays > 0 && notice < s.noticeDays && notice >= 0) {
    warnings.push({
      code: 'short-notice',
      message: `Short notice — ${notice} day${notice === 1 ? '' : 's'} ahead, policy asks for ${s.noticeDays}.`,
    });
  }
  if (notice < 0) {
    warnings.push({ code: 'backdated', message: 'This request starts in the past.' });
  }

  /* --- the adviser's own overlapping leave ---------------------- */
  const ownOverlap = state.requests.filter((r) => (
    r.id !== req.id
    && r.id !== ignoreRequestId
    && r.adviserId === req.adviserId
    && LIVE_STATUSES.includes(r.status)
    && rangesOverlap(req.start, req.end, r.start, r.end)
  ));
  for (const other of ownOverlap) {
    // Two genuinely opposite halves of the same single day are fine.
    const sameDayHalves = other.start === other.end && req.start === req.end
      && req.start === other.start
      && slotOn(req, req.start) !== HALF.FULL
      && slotOn(other, other.start) !== HALF.FULL
      && slotOn(req, req.start) !== slotOn(other, other.start);
    if (sameDayHalves) continue;
    blocks.push({
      code: 'self-overlap',
      message: `${adviser ? adviser.name.split(' ')[0] : 'This adviser'} already has ${other.status.toLowerCase()} leave overlapping these dates.`,
      requestId: other.id,
    });
  }

  /* --- blackout periods ----------------------------------------- */
  for (const day of days) {
    const blackout = blackoutOn(state, day.date);
    if (blackout && blackout.maxConcurrent === 0) {
      blocks.push({
        code: 'blackout',
        message: `${fmtDayShort(day.date)} falls inside "${blackout.name}" — leave is closed.`,
        date: day.date,
      });
      break; // one message is enough; the calendar shades the whole window
    }
  }

  /* --- the headline rule: daily capacity ------------------------ */
  if (countsForConflict(state, req)) {
    const occupancy = buildOccupancy(state, {
      statuses: BLOCKING_STATUSES,
      excludeRequestId: req.id,
      from: req.start,
      to: req.end,
    });
    for (const day of days) {
      const capacity = capacityOn(state, day.date);
      if (capacity === null) continue;
      const existing = occupancy.get(day.date) || [];
      const withThis = [...existing, { adviserId: req.adviserId, requestId: req.id, slot: day.slot, status: STATUS.APPROVED }];
      if (occupancyOf(state, withThis) > capacity) {
        clashDays.push({
          date: day.date,
          capacity,
          holders: existing.map((e) => e.adviserId),
          holderNames: existing.map((e) => nameOf(state, e.adviserId)),
        });
      }
    }
    if (clashDays.length) {
      const first = clashDays[0];
      const who = first.holderNames.filter(Boolean).join(', ') || 'someone else';
      const more = clashDays.length > 1 ? ` (+${clashDays.length - 1} more day${clashDays.length > 2 ? 's' : ''})` : '';
      blocks.push({
        code: 'capacity',
        message: `${fmtDayShort(first.date)} is already taken by ${who}${more}.`,
        date: first.date,
      });
    }
  }

  /* --- balance --------------------------------------------------- */
  if (adviser && type && type.deductsBalance) {
    const bal = balanceFor(state, adviser.id, req.start, { excludeRequestId: req.id });
    const after = bal.remaining - cost;
    if (after < 0) {
      const msg = `${adviser.name.split(' ')[0]} would be ${Math.abs(after)} day${Math.abs(after) === 1 ? '' : 's'} over their ${bal.label} entitlement.`;
      if (s.blockOnInsufficientBalance) blocks.push({ code: 'balance', message: msg });
      else warnings.push({ code: 'balance', message: msg });
    } else if (after < 1 && bal.remaining > 0) {
      warnings.push({ code: 'balance-low', message: `This uses almost all of ${adviser.name.split(' ')[0]}'s remaining allowance.` });
    }
  }

  /* --- soft signals worth surfacing ------------------------------ */
  const pendingSameDays = state.requests.filter((r) => (
    r.id !== req.id
    && r.status === STATUS.PENDING
    && r.adviserId !== req.adviserId
    && rangesOverlap(req.start, req.end, r.start, r.end)
  ));
  if (pendingSameDays.length && !clashDays.length) {
    warnings.push({
      code: 'competing-pending',
      message: `${pendingSameDays.length} other request${pendingSameDays.length === 1 ? '' : 's'} still pending on these dates — approve this one and they will clash.`,
    });
  }

  /* --- verdict ---------------------------------------------------- */
  const hardBlocks = blocks.filter((b) => b.code !== 'capacity');
  let verdict;
  if (hardBlocks.length) verdict = 'blocked';
  else if (clashDays.length) verdict = s.waitlistEnabled ? 'waitlist' : 'blocked';
  else if (type && type.needsApproval === false) verdict = 'approve';
  else verdict = s.autoApprove ? 'approve' : 'pending';

  return {
    valid: !hardBlocks.length,
    blocks,
    warnings,
    clashDays,
    verdict,
    cost,
    days,
    adviser,
    type,
  };
}

function nameOf(state, adviserId) {
  const a = state.advisers.find((x) => x.id === adviserId);
  return a ? a.name : '';
}

/* ------------------------------------------------------------------ *
 * Suggestions: "you can't have that week, here is what you can have"
 * ------------------------------------------------------------------ */

/**
 * Find the nearest windows of the same working-day length that are completely
 * free, searching outward from the requested start date.
 *
 * Searches alternately forward and backward so a suggestion two days earlier
 * beats one three weeks later.
 */
export function suggestAlternatives(state, req, { count = 3, horizon = 120 } = {}) {
  const wanted = occupiedDays(state, req).length;
  if (!wanted) return [];
  const found = [];
  const seen = new Set();

  const tryStart = (startISO) => {
    if (found.length >= count || seen.has(startISO)) return;
    seen.add(startISO);
    if (isNonWorking(state, startISO)) return;

    // Walk forward collecting working days until we have as many as the
    // original request needed; weekends stretch the calendar span for free.
    let cur = startISO;
    let collected = 0;
    let guard = 0;
    let endISO = startISO;
    while (collected < wanted && guard < horizon * 2) {
      if (!isNonWorking(state, cur)) {
        collected += 1;
        endISO = cur;
      }
      if (collected < wanted) cur = addDays(cur, 1);
      guard += 1;
    }
    if (collected < wanted) return;

    const candidate = { ...req, id: `__probe_${startISO}`, start: startISO, end: endISO, startHalf: HALF.FULL, endHalf: HALF.FULL };
    const result = evaluateRequest(state, candidate);
    if (result.verdict === 'approve') {
      found.push({
        start: startISO,
        end: endISO,
        days: wanted,
        offsetDays: diffDays(req.start, startISO),
      });
    }
  };

  for (let delta = 1; delta <= horizon && found.length < count; delta++) {
    tryStart(addDays(req.start, delta));
    if (found.length < count) {
      const back = addDays(req.start, -delta);
      if (back >= todayISO()) tryStart(back);
    }
  }
  return found.sort((a, b) => Math.abs(a.offsetDays) - Math.abs(b.offsetDays)).slice(0, count);
}

/* ------------------------------------------------------------------ *
 * Balances
 * ------------------------------------------------------------------ */

/**
 * Entitlement, taken, booked and remaining for one adviser in the leave year
 * containing `onISO`.
 *
 * "Taken" is leave that has already happened; "booked" is approved future
 * leave. Splitting them matters — a manager approving November wants to know
 * how much is genuinely spent versus merely committed.
 */
export function balanceFor(state, adviserId, onISO = todayISO(), { excludeRequestId = null } = {}) {
  const adviser = state.advisers.find((a) => a.id === adviserId);
  const s = state.settings;
  const year = leaveYearFor(onISO, s.leaveYearStart);
  const base = (adviser && adviser.entitlement != null) ? Number(adviser.entitlement) : Number(s.defaultEntitlement);
  const carried = Math.min(Number(adviser?.carriedOver || 0), Number(s.carryOverCap || 0));
  const entitlement = base + carried;

  const today = todayISO();
  let taken = 0;
  let booked = 0;
  let pending = 0;

  for (const req of state.requests) {
    if (req.adviserId !== adviserId) continue;
    if (excludeRequestId && req.id === excludeRequestId) continue;
    if (!LIVE_STATUSES.includes(req.status)) continue;
    const type = typeById(state, req.typeId);
    if (!type || !type.deductsBalance) continue;
    if (req.end < year.start || req.start > year.end) continue;

    // Clip to the leave year so a request straddling 31 Dec counts on both sides.
    const clipped = { ...req, start: maxISO(req.start, year.start), end: minISO(req.end, year.end) };
    const cost = requestCost(state, clipped);
    if (req.status === STATUS.APPROVED) {
      if (clipped.end < today) taken += cost;
      else booked += cost;
    } else {
      pending += cost;
    }
  }

  const used = taken + booked;
  return {
    adviserId,
    label: year.label,
    yearStart: year.start,
    yearEnd: year.end,
    entitlement,
    base,
    carried,
    taken: round1(taken),
    booked: round1(booked),
    pending: round1(pending),
    used: round1(used),
    remaining: round1(entitlement - used),
    percentUsed: entitlement > 0 ? Math.min(100, Math.round((used / entitlement) * 100)) : 0,
  };
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

/* ------------------------------------------------------------------ *
 * Coverage: the staffing view of the same data
 * ------------------------------------------------------------------ */

/**
 * Per-day staffing across a range: how many advisers are on, how many are off,
 * and whether the day is at or over its cap. This is what turns a leave
 * calendar into something an ops manager can actually plan against.
 */
export function coverageForRange(state, fromISO, toISO) {
  const headcount = state.advisers.filter((a) => a.active).length;
  const occupancy = buildOccupancy(state, { statuses: BLOCKING_STATUSES, from: fromISO, to: toISO });
  const pendingIdx = buildOccupancy(state, { statuses: [STATUS.PENDING], from: fromISO, to: toISO });

  return eachDay(fromISO, toISO).map((iso) => {
    const capacity = capacityOn(state, iso);
    const entries = occupancy.get(iso) || [];
    const off = occupancyOf(state, entries);
    const pending = occupancyOf(state, pendingIdx.get(iso) || []);
    return {
      date: iso,
      nonWorking: isNonWorking(state, iso),
      holiday: holidayOn(state, iso),
      blackout: blackoutOn(state, iso),
      capacity,
      off,
      pending,
      onDuty: Math.max(0, headcount - off),
      headcount,
      isFull: capacity !== null && off >= capacity && capacity > 0,
      isOver: capacity !== null && off > capacity,
      entries,
    };
  });
}

/**
 * Days in the range where nobody has booked anything yet — the answer to
 * "when can I actually take leave?" without making anyone guess.
 */
export function freeDays(state, fromISO, toISO) {
  return coverageForRange(state, fromISO, toISO)
    .filter((d) => !d.nonWorking && d.capacity > 0 && d.off < d.capacity)
    .map((d) => d.date);
}

/* ------------------------------------------------------------------ *
 * Waitlist promotion
 * ------------------------------------------------------------------ */

/**
 * After a cancellation or rejection frees up a day, find waitlisted requests
 * that now fit. Oldest request wins, which is the fair reading of "first come,
 * first served" and the one people can predict.
 *
 * Returns the requests that should be promoted, in order. The caller applies
 * them one at a time, re-checking as it goes, because promoting the first can
 * re-block the second.
 */
export function findPromotable(state) {
  const waitlisted = state.requests
    .filter((r) => r.status === STATUS.WAITLISTED)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));

  const promotable = [];
  // Work against a shadow copy so each promotion is visible to the next check.
  let shadow = state;
  for (const req of waitlisted) {
    const result = evaluateRequest(shadow, req);
    if (result.verdict === 'approve' || (result.valid && !result.clashDays.length)) {
      promotable.push(req);
      shadow = {
        ...shadow,
        requests: shadow.requests.map((r) => (r.id === req.id ? { ...r, status: STATUS.APPROVED } : r)),
      };
    }
  }
  return promotable;
}

/* ------------------------------------------------------------------ *
 * Small helpers the views lean on
 * ------------------------------------------------------------------ */

export function requestsOverlapping(state, fromISO, toISO, { statuses = LIVE_STATUSES } = {}) {
  return state.requests.filter((r) => statuses.includes(r.status) && rangesOverlap(fromISO, toISO, r.start, r.end));
}

export function whoIsOff(state, iso) {
  const detail = dayDetail(state, iso);
  return detail.approved.map((e) => state.advisers.find((a) => a.id === e.adviserId)).filter(Boolean);
}

export function upcomingFor(state, adviserId, { from = todayISO(), limit = 5 } = {}) {
  return state.requests
    .filter((r) => r.adviserId === adviserId && LIVE_STATUSES.includes(r.status) && r.end >= from)
    .sort((a, b) => a.start.localeCompare(b.start))
    .slice(0, limit);
}
