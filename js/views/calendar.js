/**
 * views/calendar.js — the month grid.
 *
 * This is the view people live in, so it earns the most detail: every cell has
 * to answer "can I book this day?" at a glance, before anyone clicks anything.
 * Capacity is shown as dots, taken days are visibly full, blackouts are shaded
 * and pre-approved leave reads differently from anything still pending.
 */

import { h, mount, avatar, icon, badge, withAlpha, readableOn, toast } from '../ui.js';
import {
  monthGrid, weekdayHeaders, isSameMonth, startOfMonth, endOfMonth, addMonths,
  todayISO, dow, fmtDayShort, monthLabel, addDays, parseISO, fmtRange,
} from '../dates.js';
import {
  buildOccupancy, occupancyOf, capacityOn, holidayOn, blackoutOn, isNonWorking,
  dayDetail, isWeekend,
} from '../rules.js';
import { STATUS, LIVE_STATUSES } from '../model.js';
import store from '../store.js';
import { openRequestForm } from './request-form.js';
import { openDayPanel } from './day-panel.js';

export function renderCalendar(root, ctx) {
  const state = store.state;
  const s = state.settings;
  const anchor = ctx.anchor || todayISO();
  const today = todayISO();
  const cells = monthGrid(anchor, s.weekStart);
  const gridStart = cells[0];
  const gridEnd = cells[cells.length - 1];

  // One pass over the request list for the whole grid, rather than per cell.
  const liveIndex = buildOccupancy(state, { statuses: LIVE_STATUSES, from: gridStart, to: gridEnd });
  const approvedIndex = buildOccupancy(state, { statuses: [STATUS.APPROVED], from: gridStart, to: gridEnd });
  const adviserById = new Map(state.advisers.map((a) => [a.id, a]));
  const requestById = new Map(state.requests.map((r) => [r.id, r]));

  const filter = ctx.filter || {};
  const matchesFilter = (entry) => {
    if (filter.adviserId && entry.adviserId !== filter.adviserId) return false;
    if (filter.typeId) {
      const req = requestById.get(entry.requestId);
      if (!req || req.typeId !== filter.typeId) return false;
    }
    if (filter.team) {
      const adv = adviserById.get(entry.adviserId);
      if (!adv || adv.team !== filter.team) return false;
    }
    return true;
  };

  /* --- drag-to-select ------------------------------------------- *
   * mouseup fires before click, so a completed drag sets `justDragged` and the
   * cell's click handler stands down. Without that, dragging a range would open
   * the request form and then immediately bury it under the day panel.
   */
  let dragStart = null;
  let dragEnd = null;
  let justDragged = false;

  const grid = h('div.cal__grid', { role: 'grid', 'aria-label': `${monthLabel(anchor)} leave calendar` });

  function paintDragSelection() {
    const lo = dragStart && dragEnd ? (dragStart <= dragEnd ? dragStart : dragEnd) : null;
    const hi = dragStart && dragEnd ? (dragStart <= dragEnd ? dragEnd : dragStart) : null;
    for (const cell of grid.children) {
      const iso = cell.dataset.date;
      if (!iso) continue;
      cell.classList.toggle('is-selecting', Boolean(lo && iso >= lo && iso <= hi));
    }
  }

  function endDrag() {
    if (!dragStart) return;
    const lo = dragStart <= dragEnd ? dragStart : dragEnd;
    const hi = dragStart <= dragEnd ? dragEnd : dragStart;
    const dragged = lo !== hi;
    dragStart = null;
    dragEnd = null;
    paintDragSelection();
    if (dragged) {
      justDragged = true;
      openRequestForm({ start: lo, end: hi, onDone: ctx.refresh });
    }
  }

  /* --- cells ----------------------------------------------------- */

  for (const iso of cells) {
    const inMonth = isSameMonth(iso, anchor);
    const isToday = iso === today;
    const weekend = isWeekend(state, iso);
    const holiday = holidayOn(state, iso);
    const blackout = blackoutOn(state, iso);
    const capacity = capacityOn(state, iso);
    const entries = (liveIndex.get(iso) || []).filter(matchesFilter);
    const approved = (approvedIndex.get(iso) || []);
    const used = occupancyOf(state, approved);
    const isFull = capacity !== null && capacity > 0 && used >= capacity;
    const isOver = capacity !== null && used > capacity;

    if (!s.showWeekends && weekend) continue;

    const cls = [
      'cal__cell',
      inMonth ? '' : 'is-outside',
      isToday ? 'is-today' : '',
      weekend ? 'is-weekend' : '',
      holiday ? 'is-holiday' : '',
      blackout ? 'is-blackout' : '',
      isFull ? 'is-full' : '',
      isOver ? 'is-over' : '',
      capacity === null ? 'is-nonworking' : '',
    ].filter(Boolean).join(' ');

    const cell = h('div', {
      class: cls,
      role: 'gridcell',
      tabindex: inMonth ? 0 : -1,
      dataset: { date: iso },
      'aria-label': cellLabel(state, iso, entries, capacity, used),
      onmousedown: (e) => {
        if (e.button !== 0 || capacity === null) return;
        e.preventDefault();
        dragStart = iso;
        dragEnd = iso;
        paintDragSelection();
        document.addEventListener('mouseup', endDrag, { once: true });
      },
      onmouseenter: () => {
        if (!dragStart) return;
        dragEnd = iso;
        paintDragSelection();
      },
      onclick: (e) => {
        if (e.detail === 0) return; // keyboard activation is handled in onkeydown
        if (justDragged) { justDragged = false; return; }
        if (dragStart) return;
        openDayPanel(iso, { onDone: ctx.refresh });
      },
      onkeydown: (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openDayPanel(iso, { onDone: ctx.refresh });
        } else if (e.key === 'n' && capacity !== null) {
          e.preventDefault();
          openRequestForm({ start: iso, end: iso, onDone: ctx.refresh });
        } else {
          handleGridArrow(e, iso, grid);
        }
      },
    });

    /* header row of the cell */
    const dayNum = h('span.cal__daynum', String(parseISO(iso).getDate()));
    const head = h('div.cal__cellhead', [
      dayNum,
      isToday ? h('span.cal__todaydot', { title: 'Today' }) : null,
      capacity !== null && capacity > 0 ? capacityDots(used, capacity) : null,
    ]);
    cell.appendChild(head);

    if (holiday) {
      cell.appendChild(h('div.cal__holiday', { title: holiday.name }, holiday.name));
    }
    if (blackout && !holiday) {
      cell.appendChild(h('div.cal__blackout', { title: blackout.note || blackout.name },
        blackout.maxConcurrent === 0 ? `⛔ ${blackout.name}` : `${blackout.name} · max ${blackout.maxConcurrent}`));
    }

    /* leave chips */
    const chipWrap = h('div.cal__chips');
    const shown = entries.slice(0, 3);
    for (const entry of shown) {
      const adv = adviserById.get(entry.adviserId);
      const req = requestById.get(entry.requestId);
      if (!adv || !req) continue;
      chipWrap.appendChild(leaveChip(adv, req, entry, iso, ctx));
    }
    if (entries.length > shown.length) {
      chipWrap.appendChild(h('button.cal__more', {
        type: 'button',
        onclick: (e) => { e.stopPropagation(); openDayPanel(iso, { onDone: ctx.refresh }); },
      }, `+${entries.length - shown.length} more`));
    }
    cell.appendChild(chipWrap);

    /* the "can I book this?" signal, which is the whole point of the view */
    if (capacity !== null) {
      if (isOver) {
        cell.appendChild(h('div.cal__flag.cal__flag--over', 'Over capacity'));
      } else if (isFull) {
        cell.appendChild(h('div.cal__flag.cal__flag--full', 'Full'));
      } else if (!entries.length && inMonth && iso >= today) {
        cell.appendChild(h('button.cal__add', {
          type: 'button',
          'aria-label': `Book leave on ${fmtDayShort(iso)}`,
          title: 'Book this day',
          onclick: (e) => { e.stopPropagation(); openRequestForm({ start: iso, end: iso, onDone: ctx.refresh }); },
        }, icon('plus', { size: 14 })));
      }
    }

    grid.appendChild(cell);
  }

  /* --- weekday header ------------------------------------------- */
  const headers = weekdayHeaders(s.weekStart)
    .map((label, i) => {
      const d = (s.weekStart + i) % 7;
      const isWknd = !s.workWeek.includes(d);
      if (!s.showWeekends && isWknd) return null;
      return h(`div.cal__dow${isWknd ? '.is-weekend' : ''}`, label);
    })
    .filter(Boolean);

  const columns = headers.length;
  grid.style.gridTemplateColumns = `repeat(${columns}, minmax(0, 1fr))`;

  const view = h('div.cal', [
    h('div.cal__dows', { style: { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } }, headers),
    grid,
    legend(state),
  ]);

  mount(root, view);
}

/* ------------------------------------------------------------------ *
 * Pieces
 * ------------------------------------------------------------------ */

function capacityDots(used, capacity) {
  const wrap = h('span.cal__cap', { title: `${used} of ${capacity} slot${capacity === 1 ? '' : 's'} used` });
  for (let i = 0; i < Math.min(capacity, 4); i++) {
    wrap.appendChild(h(`span.cal__capdot${i < used ? '.is-used' : ''}`));
  }
  if (capacity > 4) wrap.appendChild(h('span.cal__capnum', `${used}/${capacity}`));
  return wrap;
}

function leaveChip(adviser, req, entry, iso, ctx) {
  const type = store.typeOf(req.typeId);
  const isStart = iso === req.start;
  const isEnd = iso === req.end;
  const statusCls = {
    [STATUS.APPROVED]: 'is-approved',
    [STATUS.PENDING]: 'is-pending',
    [STATUS.WAITLISTED]: 'is-waitlisted',
  }[req.status] || '';

  const half = entry.slot !== 'FULL' ? entry.slot : '';
  const tip = [
    adviser.name,
    type?.name || '',
    fmtRange(req.start, req.end),
    half ? `${half} only` : '',
    req.status !== STATUS.APPROVED ? req.status : '',
    req.note || '',
  ].filter(Boolean).join(' · ');

  return h(`button.cal__chip.${statusCls}`, {
    type: 'button',
    title: tip,
    'aria-label': tip,
    dataset: { requestId: req.id },
    style: {
      '--chip': adviser.color,
      background: req.status === STATUS.APPROVED ? adviser.color : 'transparent',
      color: req.status === STATUS.APPROVED ? readableOn(adviser.color) : 'var(--text)',
      borderColor: adviser.color,
      borderTopLeftRadius: isStart ? '' : '2px',
      borderBottomLeftRadius: isStart ? '' : '2px',
      borderTopRightRadius: isEnd ? '' : '2px',
      borderBottomRightRadius: isEnd ? '' : '2px',
    },
    onclick: (e) => {
      e.stopPropagation();
      openRequestForm({ requestId: req.id, onDone: ctx.refresh });
    },
  }, [
    h('span.cal__chipinit', adviser.initials),
    h('span.cal__chipname', adviser.name.split(' ')[0]),
    half ? h('span.cal__chiphalf', half) : null,
    req.status === STATUS.WAITLISTED ? h('span.cal__chipmark', { title: 'On the waitlist' }, '⏳') : null,
    req.status === STATUS.PENDING ? h('span.cal__chipmark', { title: 'Awaiting approval' }, '•') : null,
  ]);
}

function legend(state) {
  const items = [
    h('span.legend__item', [h('span.legend__swatch.is-approved'), 'Approved']),
    h('span.legend__item', [h('span.legend__swatch.is-pending'), 'Pending']),
    h('span.legend__item', [h('span.legend__swatch.is-waitlisted'), 'Waitlisted']),
    h('span.legend__item', [h('span.legend__swatch.is-full'), 'Day full']),
    h('span.legend__item', [h('span.legend__swatch.is-holiday'), 'Public holiday']),
    state.blackouts.length ? h('span.legend__item', [h('span.legend__swatch.is-blackout'), 'Leave closed']) : null,
  ].filter(Boolean);
  return h('div.legend', [
    ...items,
    h('span.legend__hint', 'Drag across days to book a range · click a day for detail'),
  ]);
}

function cellLabel(state, iso, entries, capacity, used) {
  const parts = [fmtDayShort(iso)];
  const holiday = holidayOn(state, iso);
  if (holiday) parts.push(holiday.name);
  else if (capacity === null) parts.push('non-working day');
  else if (capacity === 0) parts.push('leave closed');
  else if (used >= capacity) parts.push('full');
  else parts.push(`${capacity - used} slot${capacity - used === 1 ? '' : 's'} free`);
  if (entries.length) {
    parts.push(entries.map((e) => {
      const a = state.advisers.find((x) => x.id === e.adviserId);
      return a ? a.name : '';
    }).filter(Boolean).join(', ') + ' off');
  }
  return parts.join(', ');
}

/** Arrow-key navigation across the grid, so the calendar is usable without a mouse. */
function handleGridArrow(e, iso, grid) {
  const deltas = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
  const delta = deltas[e.key];
  if (delta === undefined) return;
  e.preventDefault();
  const target = addDays(iso, delta);
  const next = grid.querySelector(`[data-date="${target}"]`);
  if (next) next.focus();
}
