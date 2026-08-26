/**
 * views/coverage.js — the staffing read on the same data.
 *
 * A leave calendar tells you who asked for what. This tells you what it costs:
 * which days are down to the bone, where the free windows are, and how the
 * allowance is being spent across the team.
 */

import { h, mount, avatar, badge, icon, withAlpha } from '../ui.js';
import {
  todayISO, addDays, eachDay, fmtDayShort, fmtDate, parseISO, startOfMonth,
  endOfMonth, DAY_SHORT, monthLabel, isoWeek, startOfWeek,
} from '../dates.js';
import { coverageForRange, balanceFor, freeDays, isNonWorking } from '../rules.js';
import { STATUS } from '../model.js';
import store from '../store.js';
import { openDayPanel } from './day-panel.js';
import { openRequestForm } from './request-form.js';

export function renderCoverage(root, ctx) {
  const state = store.state;
  const anchor = ctx.anchor || todayISO();
  const from = startOfMonth(anchor);
  const to = endOfMonth(addDays(endOfMonth(anchor), 1)); // this month + next
  const days = coverageForRange(state, from, to);
  const working = days.filter((d) => !d.nonWorking);
  const headcount = state.advisers.filter((a) => a.active).length;

  /* --- headline numbers ------------------------------------------- */

  const fullDays = working.filter((d) => d.isFull);
  const overDays = working.filter((d) => d.isOver);
  const openDays = working.filter((d) => d.capacity > 0 && d.off < d.capacity);
  const pendingDays = working.filter((d) => d.pending > 0);

  const stats = h('div.stats', [
    stat('Advisers', String(headcount), 'active on the roster'),
    stat('Open days', String(openDays.length), `of ${working.length} working days`, openDays.length === 0 ? 'bad' : 'good'),
    stat('Fully booked', String(fullDays.length), 'nobody else can be off', fullDays.length > working.length * 0.4 ? 'warn' : 'neutral'),
    overDays.length
      ? stat('Over capacity', String(overDays.length), 'approved past the limit', 'bad')
      : stat('Awaiting decision', String(pendingDays.length), 'days with pending requests', pendingDays.length ? 'warn' : 'neutral'),
  ]);

  /* --- the daily bar strip ----------------------------------------- */

  const maxOff = Math.max(1, ...working.map((d) => Math.max(d.off + d.pending, d.capacity || 0)));

  const weeks = groupByWeek(days, state.settings.weekStart);
  const strip = h('div.cov__weeks', weeks.map((week) => h('div.cov__week', [
    h('div.cov__weeklabel', `w/c ${fmtDayShort(week[0].date)}`),
    h('div.cov__bars', week.map((day) => {
      if (day.nonWorking) {
        return h('div.cov__bar.is-nonworking', {
          title: `${fmtDayShort(day.date)} — ${day.holiday ? day.holiday.name : 'weekend'}`,
        }, [h('span.cov__barlabel', String(parseISO(day.date).getDate()))]);
      }
      const offH = (day.off / maxOff) * 100;
      const pendH = (day.pending / maxOff) * 100;
      const capH = day.capacity > 0 ? (day.capacity / maxOff) * 100 : 0;
      const tone = day.isOver ? 'is-over' : day.isFull ? 'is-full' : day.off > 0 ? 'is-some' : 'is-clear';
      const names = day.entries.map((e) => store.nameOf(e.adviserId)).join(', ');
      return h(`div.cov__bar.${tone}${day.date === todayISO() ? '.is-today' : ''}`, {
        title: [
          fmtDate(day.date),
          `${day.onDuty} of ${day.headcount} on duty`,
          day.capacity > 0 ? `${day.off}/${day.capacity} leave slots used` : 'leave closed',
          names ? `Off: ${names}` : '',
          day.pending ? `${day.pending} pending` : '',
        ].filter(Boolean).join('\n'),
        onclick: () => openDayPanel(day.date, { onDone: ctx.refresh }),
        role: 'button',
        tabindex: 0,
        onkeydown: (e) => { if (e.key === 'Enter') openDayPanel(day.date, { onDone: ctx.refresh }); },
      }, [
        h('div.cov__barstack', [
          capH ? h('div.cov__capline', { style: { bottom: `${capH}%` } }) : null,
          pendH ? h('div.cov__barpending', { style: { height: `${offH + pendH}%` } }) : null,
          h('div.cov__baroff', { style: { height: `${offH}%` } }),
        ]),
        h('span.cov__barlabel', String(parseISO(day.date).getDate())),
      ]);
    })),
  ])));

  /* --- next free windows -------------------------------------------- */

  const free = freeDays(state, todayISO(), addDays(todayISO(), 120));
  const windows = groupConsecutive(state, free).slice(0, 6);

  const freePanel = h('div.panel', [
    h('h3.panel__title', [icon('sparkle', { size: 15 }), 'Where the gaps are']),
    windows.length
      ? h('div.cov__windows', windows.map((w) => h('button.cov__window', {
        type: 'button',
        title: 'Book this window',
        onclick: () => openRequestForm({ start: w[0], end: w[w.length - 1], onDone: ctx.refresh }),
      }, [
        h('span.cov__winrange', w.length === 1 ? fmtDayShort(w[0]) : `${fmtDayShort(w[0])} – ${fmtDayShort(w[w.length - 1])}`),
        h('span.cov__windays', `${w.length} day${w.length === 1 ? '' : 's'}`),
      ])))
      : h('p.panel__empty', 'No free working days in the next four months. Raise the daily limit in Settings, or clear some approvals.'),
  ]);

  /* --- risk list ------------------------------------------------------ */

  const risky = working.filter((d) => d.isOver || (d.isFull && d.pending > 0)).slice(0, 8);
  const riskPanel = h('div.panel', [
    h('h3.panel__title', [icon('warn', { size: 15 }), 'Worth a look']),
    risky.length
      ? h('ul.cov__risks', risky.map((d) => h('li.cov__risk', {
        onclick: () => openDayPanel(d.date, { onDone: ctx.refresh }),
        role: 'button',
        tabindex: 0,
        onkeydown: (e) => { if (e.key === 'Enter') openDayPanel(d.date, { onDone: ctx.refresh }); },
      }, [
        h('span.cov__riskdate', fmtDayShort(d.date)),
        h('span.cov__riskwhy', d.isOver
          ? `${d.off} approved, limit is ${d.capacity}`
          : `full, ${d.pending} still waiting`),
        badge(d.isOver ? 'over' : 'contested', d.isOver ? 'bad' : 'warn'),
      ])))
      : h('p.panel__empty', 'Nothing over capacity and nothing contested. The month is clean.'),
  ]);

  /* --- allowance across the team -------------------------------------- */

  const balances = store.advisersSorted()
    .map((a) => ({ adviser: a, bal: balanceFor(state, a.id, anchor) }))
    .sort((a, b) => a.bal.remaining - b.bal.remaining);

  const balancePanel = h('div.panel.panel--wide', [
    h('h3.panel__title', [icon('chart', { size: 15 }), `Allowance used — ${balances[0]?.bal.label || ''}`]),
    h('div.balances', balances.map(({ adviser, bal }) => h('div.balrow', {
      onclick: () => { ctx.setFilter({ adviserId: adviser.id }); ctx.setView('calendar'); },
      role: 'button',
      tabindex: 0,
      title: `${bal.taken} taken · ${bal.booked} booked · ${bal.pending} pending · ${bal.remaining} left`,
    }, [
      avatar(adviser, { size: 26 }),
      h('span.balrow__name', adviser.name),
      h('div.balrow__track', [
        h('div.balrow__taken', { style: { width: `${pct(bal.taken, bal.entitlement)}%`, background: adviser.color } }),
        h('div.balrow__booked', { style: { width: `${pct(bal.booked, bal.entitlement)}%`, background: withAlpha(adviser.color, 0.45) } }),
        h('div.balrow__pending', { style: { width: `${pct(bal.pending, bal.entitlement)}%` } }),
      ]),
      h('span.balrow__num', { class: bal.remaining < 0 ? 'is-neg' : bal.remaining < 3 ? 'is-low' : '' },
        `${bal.remaining}/${bal.entitlement}`),
    ]))),
    h('div.legend', [
      h('span.legend__item', [h('span.legend__swatch.is-taken'), 'Taken']),
      h('span.legend__item', [h('span.legend__swatch.is-booked'), 'Booked ahead']),
      h('span.legend__item', [h('span.legend__swatch.is-pendingbal'), 'Pending']),
    ]),
  ]);

  mount(root, h('div.cov', [
    stats,
    h('div.panel.panel--wide', [
      h('h3.panel__title', [icon('chart', { size: 15 }), `Daily cover — ${monthLabel(from)} to ${monthLabel(to)}`]),
      strip,
      h('div.legend', [
        h('span.legend__item', [h('span.legend__swatch.is-clearbar'), 'Room to spare']),
        h('span.legend__item', [h('span.legend__swatch.is-fullbar'), 'At the limit']),
        h('span.legend__item', [h('span.legend__swatch.is-overbar'), 'Over the limit']),
        h('span.legend__hint', 'The dotted line is the daily limit · click a bar for that day'),
      ]),
    ]),
    h('div.cov__cols', [freePanel, riskPanel]),
    balancePanel,
  ]));
}

/* ------------------------------------------------------------------ */

function stat(label, value, sub, tone = 'neutral') {
  return h(`div.stat.stat--${tone}`, [
    h('span.stat__label', label),
    h('span.stat__value', value),
    h('span.stat__sub', sub),
  ]);
}

function pct(part, whole) {
  if (!whole) return 0;
  return Math.max(0, Math.min(100, (part / whole) * 100));
}

function groupByWeek(days, weekStart) {
  const weeks = [];
  let current = [];
  let currentKey = null;
  for (const day of days) {
    const key = startOfWeek(day.date, weekStart);
    if (key !== currentKey) {
      if (current.length) weeks.push(current);
      current = [];
      currentKey = key;
    }
    current.push(day);
  }
  if (current.length) weeks.push(current);
  return weeks;
}

/**
 * Turn a sorted list of free dates into bookable windows.
 *
 * Two dates belong to the same window only when everything between them is a
 * non-working day. Bridging on a simple "gap of 3 or less" almost works — it
 * spans Friday to Monday — but it also silently swallows a Wednesday that
 * somebody else has already taken, and offers the user a window that cannot
 * actually be booked.
 *
 * Windows are also capped at the longest single request the rules allow, so
 * clicking one never opens a form that immediately refuses itself.
 */
function groupConsecutive(state, dates) {
  const maxSpan = Math.max(1, Number(state.settings.maxRequestDays) || 30);
  const runs = [];
  let run = [];

  const flush = () => {
    if (run.length) runs.push(run);
    run = [];
  };

  for (const iso of dates) {
    if (!run.length) { run = [iso]; continue; }

    const prev = run[run.length - 1];
    let bridgeable = true;
    for (let cur = addDays(prev, 1); cur < iso; cur = addDays(cur, 1)) {
      // Anything skipped must be a weekend or public holiday, not a taken day.
      if (!isNonWorking(state, cur)) { bridgeable = false; break; }
    }

    // Keep the calendar span inside what a single request may cover.
    const wouldSpan = (parseISO(iso) - parseISO(run[0])) / 86400000 + 1;

    if (bridgeable && wouldSpan <= maxSpan) run.push(iso);
    else { flush(); run = [iso]; }
  }
  flush();
  return runs;
}
