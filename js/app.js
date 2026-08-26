/**
 * app.js — shell, routing, keyboard, and the glue between Teams and the store.
 */

import { h, mount, $, toast, icon, avatar, badge, select, debounce, confirmDialog, modal } from './ui.js';
import {
  todayISO, addMonths, startOfMonth, monthLabel, fmtDate, fmtDayShort, fmtRange, addDays,
} from './dates.js';
import { loadConfig } from './config.js';
import store from './store.js';
import { initTeams, teams, onThemeChange, identityFromContext, channelInfo, subEntityParams, deepLinkTo, shareLink } from './teams.js';
import { whoIsOff, dayDetail, balanceFor, coverageForRange } from './rules.js';
import { STATUS, ROLE, LIVE_STATUSES } from './model.js';
import { renderCalendar } from './views/calendar.js';
import { renderTimeline } from './views/timeline.js';
import { renderRequests } from './views/requests.js';
import { renderCoverage } from './views/coverage.js';
import { renderPeople } from './views/people.js';
import { renderSettings } from './views/settings.js';
import { openRequestForm } from './views/request-form.js';
import { openDayPanel } from './views/day-panel.js';

const VIEWS = [
  { id: 'calendar', label: 'Calendar', icon: 'calendar', render: renderCalendar, hasMonthNav: true },
  { id: 'timeline', label: 'Timeline', icon: 'list', render: renderTimeline, hasMonthNav: true },
  { id: 'requests', label: 'Requests', icon: 'check', render: renderRequests, hasMonthNav: false },
  { id: 'coverage', label: 'Coverage', icon: 'chart', render: renderCoverage, hasMonthNav: true },
  { id: 'people', label: 'People', icon: 'users', render: renderPeople, hasMonthNav: false },
  { id: 'settings', label: 'Settings', icon: 'settings', render: renderSettings, hasMonthNav: false, managerOnly: true },
];

const ctx = {
  view: 'calendar',
  anchor: todayISO(),
  filter: {},
  query: '',
  requestTab: 'queue',
  showArchived: false,
  refresh: () => render(),
  setView: (id) => { ctx.view = id; persistUi(); render(); },
  setFilter: (patch) => { ctx.filter = { ...ctx.filter, ...patch }; render(); },
  clearFilter: () => { ctx.filter = {}; ctx.query = ''; render(); },
  setRequestTab: (id) => { ctx.requestTab = id; render(); },
  setShowArchived: (v) => { ctx.showArchived = v; render(); },
};

function persistUi() {
  try {
    sessionStorage.setItem('leaveplanner.ui', JSON.stringify({ view: ctx.view, anchor: ctx.anchor }));
  } catch { /* ignore */ }
}

function restoreUi() {
  try {
    const saved = JSON.parse(sessionStorage.getItem('leaveplanner.ui') || 'null');
    if (saved?.view && VIEWS.some((v) => v.id === saved.view)) ctx.view = saved.view;
    if (saved?.anchor) ctx.anchor = saved.anchor;
  } catch { /* ignore */ }
}

/* ------------------------------------------------------------------ *
 * Chrome
 * ------------------------------------------------------------------ */

function renderChrome() {
  const state = store.state;
  const activeView = VIEWS.find((v) => v.id === ctx.view) || VIEWS[0];
  const isManager = store.isManager;
  const pendingCount = state.requests.filter((r) => r.status === STATUS.PENDING || r.status === STATUS.WAITLISTED).length;

  /* --- nav ---------------------------------------------------------- */
  const nav = h('nav.nav', { 'aria-label': 'Views' }, VIEWS
    .filter((v) => !v.managerOnly || isManager)
    .map((v) => h(`button.nav__btn${v.id === ctx.view ? '.is-active' : ''}`, {
      type: 'button',
      'aria-current': v.id === ctx.view ? 'page' : null,
      onclick: () => ctx.setView(v.id),
    }, [
      icon(v.icon, { size: 16 }),
      h('span.nav__label', v.label),
      v.id === 'requests' && pendingCount ? h('span.nav__badge', String(pendingCount)) : null,
    ])));

  /* --- month navigation --------------------------------------------- */
  const monthNav = activeView.hasMonthNav
    ? h('div.monthnav', [
      h('button.icon-btn', {
        type: 'button', title: 'Previous month', 'aria-label': 'Previous month',
        onclick: () => { ctx.anchor = addMonths(ctx.anchor, -1); persistUi(); render(); },
      }, icon('chevronLeft', { size: 18 })),
      h('button.monthnav__label', {
        type: 'button',
        title: 'Jump to today',
        onclick: () => { ctx.anchor = todayISO(); persistUi(); render(); },
      }, monthLabel(ctx.anchor)),
      h('button.icon-btn', {
        type: 'button', title: 'Next month', 'aria-label': 'Next month',
        onclick: () => { ctx.anchor = addMonths(ctx.anchor, 1); persistUi(); render(); },
      }, icon('chevronRight', { size: 18 })),
      startOfMonth(ctx.anchor) !== startOfMonth(todayISO())
        ? h('button.btn.btn--sm', { type: 'button', onclick: () => { ctx.anchor = todayISO(); persistUi(); render(); } }, 'Today')
        : null,
    ])
    : null;

  /* --- filters ------------------------------------------------------- */
  const advisers = store.advisersSorted();
  const teamNames = [...new Set(state.advisers.map((a) => a.team).filter(Boolean))].sort();

  const searchInput = h('input.search__input', {
    type: 'search',
    placeholder: 'Search…',
    value: ctx.query,
    'aria-label': 'Search requests',
  });
  searchInput.addEventListener('input', debounce((e) => { ctx.query = e.target.value; render(); searchFocus(); }, 220));

  const filters = h('div.filters', [
    h('div.search', [icon('search', { size: 15 }), searchInput]),
    select([{ value: '', label: 'Everyone' }, ...advisers.map((a) => ({ value: a.id, label: a.name }))],
      { value: ctx.filter.adviserId || '', onchange: (e) => ctx.setFilter({ adviserId: e.target.value || null }), class: 'input input--sm' }),
    teamNames.length > 1
      ? select([{ value: '', label: 'All teams' }, ...teamNames.map((t) => ({ value: t, label: t }))],
        { value: ctx.filter.team || '', onchange: (e) => ctx.setFilter({ team: e.target.value || null }), class: 'input input--sm' })
      : null,
    select([{ value: '', label: 'All types' }, ...state.leaveTypes.map((t) => ({ value: t.id, label: t.name }))],
      { value: ctx.filter.typeId || '', onchange: (e) => ctx.setFilter({ typeId: e.target.value || null }), class: 'input input--sm' }),
    (ctx.filter.adviserId || ctx.filter.team || ctx.filter.typeId || ctx.query)
      ? h('button.btn.btn--sm', { type: 'button', onclick: () => { ctx.clearFilter(); } }, 'Clear')
      : null,
  ].filter(Boolean));

  /* --- header -------------------------------------------------------- */
  const me = store.me;
  const header = h('header.hdr', [
    h('div.hdr__left', [
      h('div.hdr__brand', [
        h('span.hdr__mark', icon('calendar', { size: 18 })),
        h('div.hdr__titles', [
          h('h1.hdr__title', state.settings.orgName),
          h('span.hdr__sub', ruleSummary(state)),
        ]),
      ]),
    ]),
    h('div.hdr__right', [
      syncPill(),
      store.canUndo() ? h('button.icon-btn', {
        type: 'button',
        title: `Undo: ${store.lastUndoLabel()}`,
        'aria-label': 'Undo',
        onclick: () => { store.undo(); toast('Undone', { tone: 'info' }); render(); },
      }, icon('undo', { size: 16 })) : null,
      h('button.btn.btn--primary.btn--sm', {
        type: 'button',
        onclick: () => openRequestForm({ onDone: render }),
      }, [icon('plus', { size: 15 }), 'Book leave']),
      h('button.hdr__me', {
        type: 'button',
        title: `${store.identity.name || 'You'} — ${isManager ? 'manager' : 'adviser'}`,
        onclick: () => openWhoAmI(),
      }, me ? avatar(me, { size: 30 }) : h('span.avatar', store.identity.name ? store.identity.name.slice(0, 2).toUpperCase() : '?')),
    ].filter(Boolean)),
  ]);

  const toolbar = h('div.toolbar', [monthNav, h('span.spacer'), filters].filter(Boolean));

  return h('div.shell', [
    header,
    nav,
    toolbar,
    todayStrip(),
    h('main#view.view', { role: 'main' }),
  ]);
}

function ruleSummary(state) {
  const n = state.settings.maxConcurrentApproved;
  const parts = [
    n === 0 ? 'Leave closed' : n === 1 ? 'One adviser off at a time' : `Up to ${n} off at a time`,
  ];
  if (state.settings.autoApprove) parts.push('auto-approving clear requests');
  if (state.settings.waitlistEnabled) parts.push('waitlist on');
  return parts.join(' · ');
}

function syncPill() {
  const { mode, online, syncing, error } = store.status;
  if (mode === 'local') {
    return h('button.pill.pill--warn', {
      type: 'button',
      title: 'Data is stored in this browser only. Advisers will not see it. Open Settings to connect SharePoint.',
      onclick: () => ctx.setView('settings'),
    }, 'Local only');
  }
  if (syncing) return h('span.pill.pill--info', 'Syncing…');
  if (!online) {
    return h('button.pill.pill--bad', {
      type: 'button',
      title: error || 'Not connected',
      onclick: async () => { await store.refresh(); render(); },
    }, 'Offline');
  }
  return h('button.pill.pill--good', {
    type: 'button',
    title: 'Shared with your team. Click to refresh.',
    onclick: async () => { await store.refresh(); toast('Up to date', { tone: 'good' }); render(); },
  }, 'Shared');
}

/** A one-line answer to "who is off right now" — the most asked question. */
function todayStrip() {
  const state = store.state;
  const today = todayISO();
  const detail = dayDetail(state, today);
  const offToday = detail.approved
    .map((e) => state.advisers.find((a) => a.id === e.adviserId))
    .filter(Boolean);

  const tomorrow = addDays(today, 1);
  const offTomorrow = dayDetail(state, tomorrow).approved
    .map((e) => state.advisers.find((a) => a.id === e.adviserId))
    .filter(Boolean);

  return h('div.strip', [
    h('div.strip__block', [
      h('span.strip__label', 'Off today'),
      offToday.length
        ? h('div.strip__people', offToday.map((a) => h('span.strip__person', {
          onclick: () => openDayPanel(today, { onDone: render }),
        }, [avatar(a, { size: 22 }), a.name.split(' ')[0]])))
        : h('span.strip__none', detail.nonWorking ? 'Non-working day' : 'Everyone is in'),
    ]),
    h('div.strip__block', [
      h('span.strip__label', 'Off tomorrow'),
      offTomorrow.length
        ? h('div.strip__people', offTomorrow.map((a) => h('span.strip__person', {
          onclick: () => openDayPanel(tomorrow, { onDone: render }),
        }, [avatar(a, { size: 22 }), a.name.split(' ')[0]])))
        : h('span.strip__none', 'Nobody'),
    ]),
    h('span.spacer'),
    h('button.strip__link', {
      type: 'button',
      onclick: async () => {
        const url = deepLinkTo({ date: ctx.anchor, view: ctx.view });
        const res = await shareLink(url, store.state.settings.orgName);
        toast(res.ok ? (res.via === 'clipboard' ? 'Link copied' : 'Shared') : 'Could not share', {
          tone: res.ok ? 'good' : 'bad',
          detail: res.ok ? '' : res.url,
        });
      },
    }, [icon('link', { size: 14 }), 'Share this view']),
  ]);
}

/* ------------------------------------------------------------------ *
 * Render
 * ------------------------------------------------------------------ */

let searchHadFocus = false;

function searchFocus() {
  const el = $('.search__input');
  if (el && searchHadFocus) {
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }
}

function render() {
  const app = $('#app');
  searchHadFocus = document.activeElement?.classList?.contains('search__input');

  const activeView = VIEWS.find((v) => v.id === ctx.view) || VIEWS[0];
  if (activeView.managerOnly && !store.isManager) {
    ctx.view = 'calendar';
    return render();
  }

  mount(app, renderChrome());
  const viewRoot = $('#view');
  try {
    activeView.render(viewRoot, ctx);
  } catch (err) {
    console.error('[app] view failed', err);
    mount(viewRoot, h('div.empty', [
      h('div.empty__title', 'That view hit a problem'),
      h('p.empty__msg', err.message),
      h('button.btn', { type: 'button', onclick: () => { ctx.view = 'calendar'; render(); } }, 'Back to the calendar'),
    ]));
  }
  searchFocus();
}

/* ------------------------------------------------------------------ *
 * Identity
 * ------------------------------------------------------------------ */

function openWhoAmI() {
  const me = store.me;
  const isManager = store.isManager;
  const bal = me ? balanceFor(store.state, me.id) : null;

  const dialog = modal({
    title: 'You',
    width: 440,
    body: h('div.whoami', [
      h('div.whoami__head', [
        me ? avatar(me, { size: 48 }) : h('span.avatar', { style: { width: '48px', height: '48px' } }, '?'),
        h('div', [
          h('div.whoami__name', store.identity.name || 'Not signed in'),
          h('div.whoami__sub', store.identity.upn || 'Running without sign-in'),
          h('div.whoami__role', badge(isManager ? 'Manager' : 'Adviser', isManager ? 'info' : 'neutral')),
        ]),
      ]),
      bal ? h('p.whoami__bal', `${bal.remaining} of ${bal.entitlement} days left in ${bal.label}.`) : null,
      !me ? h('p.dialog__msg', store.status.mode === 'local'
        ? 'Local mode does not sign anyone in — you have full access.'
        : 'We could not match your account to an adviser. Ask a manager to add your email to the roster.') : null,
      h('div.whoami__meta', [
        h('div', `Storage: ${store.status.mode === 'sharepoint' ? 'shared SharePoint list' : 'this browser only'}`),
        h('div', `Host: ${teams.available ? 'Microsoft Teams' : 'browser'}`),
        store.status.lastSync ? h('div', `Last synced: ${new Date(store.status.lastSync).toLocaleString()}`) : null,
      ].filter(Boolean)),
    ]),
    footer: [
      h('span.spacer'),
      h('button.btn', { type: 'button', onclick: () => dialog.close() }, 'Close'),
    ],
  });
}

async function resolveIdentity() {
  // Teams tells us who is looking without a round trip.
  const fromTeams = identityFromContext();
  if (fromTeams?.upn) {
    store.setIdentity(fromTeams);
    return;
  }
  // Otherwise ask Graph, but only when we are already signed in for storage.
  if (store.adapter?.kind === 'sharepoint') {
    try {
      const profile = await store.adapter.me();
      store.setIdentity(profile);
      return;
    } catch { /* falls through to local default */ }
  }
  store.setIdentity({ name: 'You', upn: '', email: '' });
}

/* ------------------------------------------------------------------ *
 * Keyboard
 * ------------------------------------------------------------------ */

function bindKeys() {
  document.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable;
    if (document.querySelector('.modal-backdrop')) return;

    if (e.key === '/' && !typing) {
      e.preventDefault();
      $('.search__input')?.focus();
      return;
    }
    if (typing) return;
    if (e.ctrlKey || e.metaKey) {
      if (e.key.toLowerCase() === 'z' && !e.shiftKey && store.canUndo()) {
        e.preventDefault();
        store.undo();
        toast('Undone', { tone: 'info' });
        render();
      }
      return;
    }

    switch (e.key) {
      case 'n': case 'N':
        e.preventDefault();
        openRequestForm({ onDone: render });
        break;
      case 't': case 'T':
        ctx.anchor = todayISO(); persistUi(); render();
        break;
      case 'ArrowLeft':
        if (VIEWS.find((v) => v.id === ctx.view)?.hasMonthNav) { ctx.anchor = addMonths(ctx.anchor, -1); persistUi(); render(); }
        break;
      case 'ArrowRight':
        if (VIEWS.find((v) => v.id === ctx.view)?.hasMonthNav) { ctx.anchor = addMonths(ctx.anchor, 1); persistUi(); render(); }
        break;
      case '?':
        openShortcuts();
        break;
      default:
        if (/^[1-6]$/.test(e.key)) {
          const target = VIEWS.filter((v) => !v.managerOnly || store.isManager)[Number(e.key) - 1];
          if (target) ctx.setView(target.id);
        }
    }
  });
}

function openShortcuts() {
  const rows = [
    ['N', 'Book leave'],
    ['T', 'Jump to today'],
    ['← →', 'Previous / next month'],
    ['1 – 6', 'Switch view'],
    ['/', 'Search'],
    ['Ctrl + Z', 'Undo'],
    ['Enter', 'Open the focused day'],
    ['Esc', 'Close a dialog'],
  ];
  const dialog = modal({
    title: 'Keyboard shortcuts',
    width: 420,
    body: h('table.keys', h('tbody', rows.map(([key, what]) => h('tr', [
      h('td', h('kbd', key)),
      h('td', what),
    ])))),
    footer: [h('span.spacer'), h('button.btn', { type: 'button', onclick: () => dialog.close() }, 'Close')],
  });
}

/* ------------------------------------------------------------------ *
 * Theme
 * ------------------------------------------------------------------ */

function applyTheme(theme) {
  const resolved = theme === 'dark' || theme === 'contrast' ? 'dark' : 'light';
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.contrast = theme === 'contrast' ? 'on' : 'off';
}

/* ------------------------------------------------------------------ *
 * Boot
 * ------------------------------------------------------------------ */

async function boot() {
  const app = $('#app');
  mount(app, h('div.boot', [h('div.boot__spinner'), h('p', 'Loading your leave calendar…')]));

  const config = loadConfig();

  // Teams first: its theme and identity shape everything that follows.
  const teamsResult = await initTeams();
  if (teamsResult.available) {
    applyTheme(teams.theme);
    onThemeChange((t) => { applyTheme(t); render(); });
    // Offer the team's own site as the default when nothing is configured.
    const channel = channelInfo();
    if (channel?.siteUrl && !config.sharePoint.siteUrl) config.sharePoint.siteUrl = channel.siteUrl;
  } else {
    const prefersDark = matchMedia('(prefers-color-scheme: dark)');
    applyTheme(prefersDark.matches ? 'dark' : 'light');
    prefersDark.addEventListener('change', (e) => { applyTheme(e.matches ? 'dark' : 'light'); render(); });
  }

  try {
    await store.init(config);
  } catch (err) {
    console.error('[app] store failed to start', err);
  }

  await resolveIdentity();

  if (config.degraded) {
    toast('Running on local storage', { tone: 'warn', detail: config.degraded, timeout: 9000 });
  }

  // Deep links: ?date=… or a Teams subEntityId.
  const qs = subEntityParams() || new URLSearchParams(location.search);
  if (qs.get('date')) ctx.anchor = qs.get('date');
  if (qs.get('view') && VIEWS.some((v) => v.id === qs.get('view'))) ctx.view = qs.get('view');
  else restoreUi();

  store.subscribe((_, reason) => {
    // The store repaints itself for anything that arrived from outside.
    if (reason === 'remote-change') {
      toast('Updated by someone else', { tone: 'info', detail: 'The calendar has been refreshed.' });
      render();
    } else if (reason === 'sync-start' || reason === 'sync-end') {
      const pill = document.querySelector('.pill');
      if (pill) pill.replaceWith(syncPill());
    }
  });

  bindKeys();
  render();

  if (qs.get('date') && ctx.view === 'calendar') {
    openDayPanel(qs.get('date'), { onDone: render });
  }

  // First run with nothing configured: point the manager at what matters.
  if (store.status.mode === 'local' && store.isManager) {
    setTimeout(() => {
      toast('Running on local storage', {
        tone: 'warn',
        detail: 'Your advisers cannot see this yet. Settings → Where the data lives.',
        timeout: 12000,
        action: { label: 'Open settings', onClick: () => ctx.setView('settings') },
      });
    }, 1200);
  }
}

window.addEventListener('error', (e) => {
  console.error('[app] uncaught', e.error || e.message);
});

boot();
