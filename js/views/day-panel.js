/**
 * views/day-panel.js — everything about one date.
 *
 * Opened by clicking a calendar cell. Answers three questions in order: who is
 * off, is there room for anyone else, and what happens if you try.
 */

import { h, modal, avatar, badge, icon, toast, promptDialog, confirmDialog } from '../ui.js';
import { fmtDate, fmtRange, todayISO, relativeDays, addDays } from '../dates.js';
import { dayDetail, whoIsOff, freeDays } from '../rules.js';
import { STATUS, LIVE_STATUSES } from '../model.js';
import store from '../store.js';
import { openRequestForm, statusTone } from './request-form.js';

export function openDayPanel(iso, { onDone = () => {} } = {}) {
  const state = store.state;
  const detail = dayDetail(state, iso);
  const canManage = store.isManager;
  const requestById = new Map(state.requests.map((r) => [r.id, r]));

  const body = h('div.day');

  /* --- status strip ---------------------------------------------- */

  const statusChips = [];
  if (detail.holiday) statusChips.push(badge(`${detail.holiday.name}`, 'info'));
  else if (detail.weekend) statusChips.push(badge('Weekend', 'neutral'));
  if (detail.blackout) {
    statusChips.push(badge(
      detail.blackout.maxConcurrent === 0 ? `Leave closed — ${detail.blackout.name}` : `${detail.blackout.name} · max ${detail.blackout.maxConcurrent}`,
      'bad',
    ));
  }
  if (iso === todayISO()) statusChips.push(badge('Today', 'good'));

  body.appendChild(h('div.day__head', [
    h('div.day__date', [
      h('strong', fmtDate(iso)),
      h('span.day__rel', relativeDays(iso)),
    ]),
    statusChips.length ? h('div.day__chips', statusChips) : null,
  ]));

  /* --- capacity --------------------------------------------------- */

  if (detail.capacity === null) {
    body.appendChild(h('div.day__cap.is-off', 'Not a working day — leave spanning it does not get deducted.'));
  } else {
    const free = detail.free;
    const tone = detail.capacity === 0 ? 'is-closed' : free > 0 ? 'is-open' : 'is-full';
    body.appendChild(h(`div.day__cap.${tone}`, [
      h('div.day__capbar', Array.from({ length: Math.max(detail.capacity, detail.used, 1) }, (_, i) => h(
        `span.day__capslot${i < detail.used ? '.is-used' : ''}${i >= detail.capacity ? '.is-over' : ''}`,
      ))),
      h('span.day__captext',
        detail.capacity === 0 ? 'Leave is closed on this day'
          : free > 0 ? `${free} of ${detail.capacity} slot${detail.capacity === 1 ? '' : 's'} still free`
            : `Full — ${detail.used} of ${detail.capacity} taken`),
    ]));
  }

  /* --- who is off -------------------------------------------------- */

  const sections = [
    ['Approved', detail.approved, 'Nobody is off on this day.'],
    ['Awaiting approval', detail.pending, null],
    ['On the waitlist', detail.waitlisted, null],
  ];

  for (const [title, entries, emptyMsg] of sections) {
    if (!entries.length && !emptyMsg) continue;
    body.appendChild(h('div.day__section', [
      h('h3.day__sectiontitle', [title, entries.length ? h('span.day__count', String(entries.length)) : null]),
      entries.length
        ? h('ul.day__list', entries.map((entry) => {
          const adviser = state.advisers.find((a) => a.id === entry.adviserId);
          const req = requestById.get(entry.requestId);
          if (!adviser || !req) return null;
          const type = store.typeOf(req.typeId);
          return h('li.day__row', {
            tabindex: 0,
            role: 'button',
            onclick: () => { dialog.close(); openRequestForm({ requestId: req.id, onDone }); },
            onkeydown: (e) => { if (e.key === 'Enter') { dialog.close(); openRequestForm({ requestId: req.id, onDone }); } },
          }, [
            avatar(adviser, { size: 30 }),
            h('div.day__rowmain', [
              h('div.day__rowname', [
                adviser.name,
                entry.slot !== 'FULL' ? h('span.day__half', entry.slot === 'AM' ? 'morning' : 'afternoon') : null,
              ]),
              h('div.day__rowmeta', [
                h('span.day__type', { style: { '--tc': type?.color || '#888' } }, `${type?.emoji || ''} ${type?.name || 'Leave'}`.trim()),
                req.start !== req.end ? h('span.day__span', fmtRange(req.start, req.end)) : null,
                req.note ? h('span.day__note', { title: req.note }, req.note) : null,
              ]),
            ]),
            req.status !== STATUS.APPROVED ? badge(req.status, statusTone(req.status)) : null,
            icon('chevronRight', { size: 15, cls: 'day__rowchev' }),
          ]);
        }).filter(Boolean))
        : h('p.day__empty', emptyMsg),
    ]));
  }

  /* --- what happens next -------------------------------------------- */

  if (detail.capacity !== null && detail.capacity > 0 && detail.isFull) {
    const nextFree = findNextFree(state, iso);
    if (nextFree) {
      body.appendChild(h('div.day__hint', [
        icon('sparkle', { size: 14 }),
        h('span', 'Next free working day is '),
        h('button.linkbtn', {
          type: 'button',
          onclick: () => { dialog.close(); openDayPanel(nextFree, { onDone }); },
        }, fmtDate(nextFree)),
      ]));
    }
  }

  /* --- footer -------------------------------------------------------- */

  const footer = [];

  if (canManage && detail.approved.length) {
    footer.push(h('button.btn.btn--danger-quiet', {
      type: 'button',
      onclick: async () => {
        const first = detail.approved[0];
        const req = requestById.get(first.requestId);
        const yes = await confirmDialog({
          title: 'Cancel this leave?',
          message: `${store.nameOf(req.adviserId)} · ${fmtRange(req.start, req.end)}`,
          detail: h('p.dialog__detail', 'Anyone on the waitlist for these days is approved automatically.'),
          confirmLabel: 'Cancel the leave',
          tone: 'danger',
        });
        if (!yes) return;
        store.cancelRequest(req.id);
        toast('Leave cancelled', { tone: 'info', action: { label: 'Undo', onClick: () => { store.undo(); onDone(); } } });
        dialog.close();
        onDone();
      },
    }, 'Cancel leave'));
  }

  footer.push(h('span.spacer'));
  footer.push(h('button.btn', { type: 'button', onclick: () => dialog.close() }, 'Close'));
  if (detail.capacity !== null) {
    footer.push(h('button.btn.btn--primary', {
      type: 'button',
      onclick: () => { dialog.close(); openRequestForm({ start: iso, end: iso, onDone }); },
    }, detail.isFull ? 'Request anyway' : 'Book this day'));
  }

  const dialog = modal({ title: 'Day detail', width: 540, body, footer });
  return dialog;
}

/** The next working day with a free slot, searching up to 90 days out. */
function findNextFree(state, fromISO) {
  const free = freeDays(state, addDays(fromISO, 1), addDays(fromISO, 90));
  return free[0] || null;
}
