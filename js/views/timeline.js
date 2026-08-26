/**
 * views/timeline.js — one row per adviser, one column per day.
 *
 * The month grid answers "what is happening on the 14th". This answers "who is
 * away this month, and where do the gaps line up" — which is the view you want
 * when planning cover rather than checking a single date.
 */

import { h, mount, avatar, icon, badge, readableOn, withAlpha } from '../ui.js';
import {
  startOfMonth, endOfMonth, eachDay, todayISO, parseISO, DAY_SHORT, isoWeek,
  fmtDayShort, monthLabel, addMonths,
} from '../dates.js';
import { isNonWorking, holidayOn, blackoutOn, capacityOn, occupancyOf, buildOccupancy, balanceFor } from '../rules.js';
import { STATUS, LIVE_STATUSES } from '../model.js';
import store from '../store.js';
import { openRequestForm } from './request-form.js';
import { openDayPanel } from './day-panel.js';

export function renderTimeline(root, ctx) {
  const state = store.state;
  const anchor = ctx.anchor || todayISO();
  const from = startOfMonth(anchor);
  const to = endOfMonth(anchor);
  const days = eachDay(from, to);
  const today = todayISO();

  const filter = ctx.filter || {};
  let advisers = store.advisersSorted();
  if (filter.team) advisers = advisers.filter((a) => a.team === filter.team);
  if (filter.adviserId) advisers = advisers.filter((a) => a.id === filter.adviserId);

  if (!advisers.length) {
    mount(root, h('div.empty', [
      h('div.empty__title', 'Nobody to show'),
      h('p.empty__msg', 'Add advisers on the People tab, or clear the filter.'),
    ]));
    return;
  }

  const requestsByAdviser = new Map();
  for (const req of state.requests) {
    if (!LIVE_STATUSES.includes(req.status)) continue;
    if (req.end < from || req.start > to) continue;
    if (filter.typeId && req.typeId !== filter.typeId) continue;
    if (!requestsByAdviser.has(req.adviserId)) requestsByAdviser.set(req.adviserId, []);
    requestsByAdviser.get(req.adviserId).push(req);
  }

  const approvedIndex = buildOccupancy(state, { statuses: [STATUS.APPROVED], from, to });

  /* --- column template shared by every row --------------------- */
  const cols = `var(--tl-name) repeat(${days.length}, minmax(var(--tl-day), 1fr))`;

  /* --- header: day numbers + weekday initials ------------------ */
  const headCells = days.map((iso) => {
    const d = parseISO(iso);
    const nonWorking = isNonWorking(state, iso);
    const holiday = holidayOn(state, iso);
    const blackout = blackoutOn(state, iso);
    const capacity = capacityOn(state, iso);
    const used = occupancyOf(state, approvedIndex.get(iso) || []);
    const full = capacity !== null && capacity > 0 && used >= capacity;
    return h(`div.tl__head${nonWorking ? '.is-nonworking' : ''}${iso === today ? '.is-today' : ''}${full ? '.is-full' : ''}${blackout ? '.is-blackout' : ''}`, {
      title: holiday ? holiday.name : fmtDayShort(iso),
      onclick: () => openDayPanel(iso, { onDone: ctx.refresh }),
    }, [
      h('span.tl__headdow', DAY_SHORT[d.getDay()][0]),
      h('span.tl__headnum', String(d.getDate())),
    ]);
  });

  const header = h('div.tl__row.tl__row--head', { style: { gridTemplateColumns: cols } }, [
    h('div.tl__name.tl__name--head', `${monthLabel(anchor)}`),
    ...headCells,
  ]);

  /* --- one row per adviser -------------------------------------- */
  const rows = advisers.map((adviser) => {
    const bal = balanceFor(state, adviser.id, anchor);
    const reqs = requestsByAdviser.get(adviser.id) || [];

    const cells = days.map((iso) => {
      const nonWorking = isNonWorking(state, iso);
      const req = reqs.find((r) => iso >= r.start && iso <= r.end);
      const cls = [
        'tl__cell',
        nonWorking ? 'is-nonworking' : '',
        iso === today ? 'is-today' : '',
        blackoutOn(state, iso) ? 'is-blackout' : '',
      ].filter(Boolean).join(' ');

      const cell = h('div', {
        class: cls,
        dataset: { date: iso },
        onclick: () => {
          if (req) openRequestForm({ requestId: req.id, onDone: ctx.refresh });
          else if (!nonWorking) openRequestForm({ start: iso, end: iso, adviserId: adviser.id, onDone: ctx.refresh });
        },
      });

      if (req && !nonWorking) {
        const type = store.typeOf(req.typeId);
        const isStart = iso === req.start || iso === from;
        const isEnd = iso === req.end || iso === to;
        const slot = (iso === req.start && req.startHalf !== 'FULL') ? req.startHalf
          : (iso === req.end && req.endHalf !== 'FULL') ? req.endHalf : 'FULL';
        const bar = h(`span.tl__bar.is-${req.status.toLowerCase()}`, {
          title: `${adviser.name} · ${type?.name || 'Leave'} · ${req.status}${req.note ? ` · ${req.note}` : ''}`,
          style: {
            background: req.status === STATUS.APPROVED ? adviser.color : withAlpha(adviser.color, 0.18),
            borderColor: adviser.color,
            borderTopLeftRadius: isStart ? '5px' : '0',
            borderBottomLeftRadius: isStart ? '5px' : '0',
            borderTopRightRadius: isEnd ? '5px' : '0',
            borderBottomRightRadius: isEnd ? '5px' : '0',
            marginLeft: slot === 'PM' ? '45%' : '0',
            marginRight: slot === 'AM' ? '45%' : '0',
          },
        }, isStart && type?.emoji ? h('span.tl__baremoji', type.emoji) : null);
        cell.appendChild(bar);
      }
      return cell;
    });

    return h('div.tl__row', { style: { gridTemplateColumns: cols } }, [
      h('div.tl__name', [
        avatar(adviser, { size: 26 }),
        h('div.tl__nametext', [
          h('span.tl__namemain', adviser.name),
          h('span.tl__namesub', `${bal.remaining} left`),
        ]),
      ]),
      ...cells,
    ]);
  });

  /* --- footer: how many are off each day ------------------------ */
  const footCells = days.map((iso) => {
    const capacity = capacityOn(state, iso);
    const used = occupancyOf(state, approvedIndex.get(iso) || []);
    if (capacity === null) return h('div.tl__foot.is-nonworking');
    const over = used > capacity;
    const full = used >= capacity && capacity > 0;
    return h(`div.tl__foot${full ? '.is-full' : ''}${over ? '.is-over' : ''}`, {
      title: `${used} of ${capacity} slots used on ${fmtDayShort(iso)}`,
    }, used > 0 ? String(used) : '');
  });

  const footer = h('div.tl__row.tl__row--foot', { style: { gridTemplateColumns: cols } }, [
    h('div.tl__name.tl__name--foot', 'Off that day'),
    ...footCells,
  ]);

  mount(root, h('div.tl', [
    h('div.tl__scroll', [header, ...rows, footer]),
    h('div.legend', [
      h('span.legend__item', [h('span.legend__swatch.is-approved'), 'Approved']),
      h('span.legend__item', [h('span.legend__swatch.is-pending'), 'Pending / waitlisted']),
      h('span.legend__item', [h('span.legend__swatch.is-full'), 'Day at capacity']),
      h('span.legend__hint', 'Click any empty cell to book that adviser'),
    ]),
  ]));
}
