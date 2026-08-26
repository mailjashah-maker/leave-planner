/**
 * views/requests.js — the approvals queue and the full request list.
 *
 * Pending work is pinned to the top with the conflict verdict already computed,
 * so a manager can clear the queue without opening anything. Bulk approve only
 * ever touches the requests that are genuinely clear.
 */

import { h, mount, avatar, badge, icon, toast, promptDialog, confirmDialog, select, debounce } from '../ui.js';
import { fmtRange, fmtDate, todayISO, relativeDays, nowStamp } from '../dates.js';
import { evaluateRequest, requestCost } from '../rules.js';
import { STATUS, LIVE_STATUSES } from '../model.js';
import store from '../store.js';
import { openRequestForm, statusTone } from './request-form.js';

const FILTERS = [
  { id: 'queue', label: 'Needs a decision', match: (r) => r.status === STATUS.PENDING || r.status === STATUS.WAITLISTED },
  { id: 'upcoming', label: 'Upcoming approved', match: (r) => r.status === STATUS.APPROVED && r.end >= todayISO() },
  { id: 'past', label: 'Past', match: (r) => r.end < todayISO() },
  { id: 'all', label: 'Everything', match: () => true },
];

export function renderRequests(root, ctx) {
  const state = store.state;
  const canManage = store.isManager;
  const tab = ctx.requestTab || 'queue';
  const query = (ctx.query || '').toLowerCase().trim();

  const activeFilter = FILTERS.find((f) => f.id === tab) || FILTERS[0];

  let rows = state.requests.filter(activeFilter.match);

  if (ctx.filter?.adviserId) rows = rows.filter((r) => r.adviserId === ctx.filter.adviserId);
  if (ctx.filter?.typeId) rows = rows.filter((r) => r.typeId === ctx.filter.typeId);
  if (ctx.filter?.team) {
    const ids = new Set(state.advisers.filter((a) => a.team === ctx.filter.team).map((a) => a.id));
    rows = rows.filter((r) => ids.has(r.adviserId));
  }
  if (query) {
    rows = rows.filter((r) => {
      const adviser = store.nameOf(r.adviserId).toLowerCase();
      const type = (store.typeOf(r.typeId)?.name || '').toLowerCase();
      return adviser.includes(query) || type.includes(query)
        || (r.note || '').toLowerCase().includes(query) || r.start.includes(query) || r.end.includes(query);
    });
  }

  rows.sort((a, b) => {
    if (tab === 'past') return b.start.localeCompare(a.start);
    return a.start.localeCompare(b.start);
  });

  // Evaluate once per row rather than inside the render loop.
  const verdicts = new Map(rows.map((r) => [r.id, evaluateRequest(state, r)]));

  const clearOnes = rows.filter((r) => (
    (r.status === STATUS.PENDING || r.status === STATUS.WAITLISTED)
    && verdicts.get(r.id)?.valid
    && !verdicts.get(r.id)?.clashDays.length
  ));

  /* --- tabs & bulk bar --------------------------------------------- */

  const counts = Object.fromEntries(FILTERS.map((f) => [f.id, state.requests.filter(f.match).length]));

  const tabs = h('div.tabs', FILTERS.map((f) => h(`button.tabs__btn${f.id === tab ? '.is-active' : ''}`, {
    type: 'button',
    onclick: () => { ctx.setRequestTab(f.id); },
  }, [
    f.label,
    counts[f.id] ? h('span.tabs__count', String(counts[f.id])) : null,
  ])));

  const bulkBar = (canManage && tab === 'queue' && clearOnes.length)
    ? h('div.bulkbar', [
      icon('sparkle', { size: 16 }),
      h('span.bulkbar__text', `${clearOnes.length} request${clearOnes.length === 1 ? '' : 's'} ${clearOnes.length === 1 ? 'has' : 'have'} no conflicts`),
      h('button.btn.btn--good.btn--sm', {
        type: 'button',
        onclick: async () => {
          const yes = await confirmDialog({
            title: `Approve ${clearOnes.length} request${clearOnes.length === 1 ? '' : 's'}?`,
            message: 'Only the ones with no conflicts will be approved. Anything clashing is left for you to decide.',
            detail: h('ul.dialog__list', clearOnes.slice(0, 8).map((r) => h('li',
              `${store.nameOf(r.adviserId)} — ${fmtRange(r.start, r.end)}`))),
            confirmLabel: 'Approve them',
          });
          if (!yes) return;
          let done = 0;
          // Re-check as we go: approving one can block the next.
          for (const req of clearOnes) {
            const res = store.approveRequest(req.id);
            if (res.ok) done += 1;
          }
          toast(`Approved ${done} request${done === 1 ? '' : 's'}`, {
            tone: 'good',
            detail: done < clearOnes.length ? `${clearOnes.length - done} became conflicted along the way and were left alone.` : '',
            action: { label: 'Undo', onClick: () => { for (let i = 0; i < done; i++) store.undo(); ctx.refresh(); } },
          });
          ctx.refresh();
        },
      }, 'Approve all clear'),
    ])
    : null;

  /* --- rows ---------------------------------------------------------- */

  const list = rows.length
    ? h('div.reqlist', rows.map((req) => requestRow(req, verdicts.get(req.id), ctx, canManage)))
    : h('div.empty', [
      h('div.empty__title', tab === 'queue' ? 'Nothing waiting' : 'Nothing here'),
      h('p.empty__msg', tab === 'queue'
        ? 'Every request has been dealt with.'
        : 'Try a different tab, or clear the search.'),
    ]);

  mount(root, h('div.reqs', [tabs, bulkBar, list]));
}

function requestRow(req, verdict, ctx, canManage) {
  const state = store.state;
  const adviser = state.advisers.find((a) => a.id === req.adviserId);
  const type = store.typeOf(req.typeId);
  const cost = requestCost(state, req);
  const clashes = verdict?.clashDays || [];
  const decidable = req.status === STATUS.PENDING || req.status === STATUS.WAITLISTED;

  const open = () => openRequestForm({ requestId: req.id, onDone: ctx.refresh });

  return h(`div.reqrow${clashes.length ? '.has-clash' : ''}`, [
    h('div.reqrow__who', {
      onclick: open,
      role: 'button',
      tabindex: 0,
      onkeydown: (e) => { if (e.key === 'Enter') open(); },
    }, [
      avatar(adviser, { size: 34 }),
      h('div.reqrow__whotext', [
        h('span.reqrow__name', adviser ? adviser.name : 'Unknown adviser'),
        h('span.reqrow__team', adviser?.team || ''),
      ]),
    ]),

    h('div.reqrow__when', { onclick: open }, [
      h('span.reqrow__range', fmtRange(req.start, req.end)),
      h('span.reqrow__meta', [
        `${cost} day${cost === 1 ? '' : 's'}`,
        req.start >= todayISO() ? ` · ${relativeDays(req.start)}` : '',
      ].join('')),
    ]),

    h('div.reqrow__type', { onclick: open }, [
      h('span.typedot', { style: { background: type?.color || '#888' } }),
      h('span', `${type?.emoji || ''} ${type?.name || 'Leave'}`.trim()),
    ]),

    h('div.reqrow__status', [
      badge(req.status, statusTone(req.status)),
      clashes.length
        ? h('span.reqrow__clash', {
          title: clashes.map((c) => `${c.date}: ${c.holderNames.filter(Boolean).join(', ')}`).join('\n'),
        }, [
          icon('warn', { size: 13 }),
          `clashes on ${clashes.length} day${clashes.length === 1 ? '' : 's'}`,
        ])
        : (decidable ? h('span.reqrow__clear', [icon('check', { size: 13 }), 'no conflicts']) : null),
      req.note ? h('span.reqrow__note', { title: req.note }, req.note) : null,
    ]),

    h('div.reqrow__actions', decidable && canManage ? [
      h('button.icon-btn.is-good', {
        type: 'button',
        title: clashes.length ? 'Approve (needs an override reason)' : 'Approve',
        'aria-label': 'Approve',
        onclick: async (e) => {
          e.stopPropagation();
          const res = store.approveRequest(req.id);
          if (res.needsOverride) {
            const reason = await promptDialog({
              title: 'This clashes with approved leave',
              message: res.error,
              label: 'Why approve it anyway? (recorded in the audit trail)',
              placeholder: 'e.g. cover arranged with Team B',
              confirmLabel: 'Approve anyway',
              tone: 'danger',
            });
            if (!reason) return;
            const forced = store.approveRequest(req.id, { overrideReason: reason });
            if (!forced.ok) { toast(forced.error, { tone: 'bad' }); return; }
            toast('Approved over the clash', { tone: 'warn', detail: 'Logged in the audit trail.' });
          } else if (!res.ok) {
            toast(res.error, { tone: 'bad' });
            return;
          } else {
            toast(`Approved — ${store.nameOf(req.adviserId).split(' ')[0]}, ${fmtRange(req.start, req.end)}`, {
              tone: 'good',
              action: { label: 'Undo', onClick: () => { store.undo(); ctx.refresh(); } },
            });
          }
          ctx.refresh();
        },
      }, icon('check', { size: 16 })),

      h('button.icon-btn.is-bad', {
        type: 'button',
        title: 'Reject',
        'aria-label': 'Reject',
        onclick: async (e) => {
          e.stopPropagation();
          const note = await promptDialog({
            title: 'Reject this request',
            message: `${store.nameOf(req.adviserId)} · ${fmtRange(req.start, req.end)}`,
            label: 'Reason (the adviser sees this)',
            placeholder: 'e.g. two people already off that week',
            confirmLabel: 'Reject',
            required: false,
          });
          if (note === null) return;
          store.rejectRequest(req.id, note);
          toast('Rejected', { tone: 'info', action: { label: 'Undo', onClick: () => { store.undo(); ctx.refresh(); } } });
          ctx.refresh();
        },
      }, icon('x', { size: 16 })),
    ] : [
      h('button.icon-btn', { type: 'button', title: 'Open', 'aria-label': 'Open', onclick: open }, icon('chevronRight', { size: 16 })),
    ]),
  ]);
}
