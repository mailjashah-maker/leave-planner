/**
 * views/settings.js — rules, calendar setup, storage and data.
 *
 * The rules section is first on purpose: "how many people may be off at once"
 * is the single setting this whole app exists to enforce, so it should not be
 * buried under a connection string.
 */

import {
  h, mount, field, select, toast, icon, badge, confirmDialog, modal, downloadText, avatar,
} from '../ui.js';
import { todayISO, fmtDate, fmtRange, DAY_NAMES, addDays } from '../dates.js';
import { balanceFor } from '../rules.js';
import { ukBankHolidays, defaultSettings, STATUS, ROLE } from '../model.js';
import { buildICS, buildCSV, buildBalanceCSV, buildJSON, parsePeopleText, parseHolidaysText } from '../export.js';
import { loadConfig, saveConfig } from '../config.js';
import store from '../store.js';

export function renderSettings(root, ctx) {
  const state = store.state;
  const s = state.settings;
  const canManage = store.isManager;

  if (!canManage) {
    mount(root, h('div.empty', [
      h('div.empty__title', 'Managers only'),
      h('p.empty__msg', 'Settings change the rules for everyone, so only managers can open them.'),
    ]));
    return;
  }

  const sections = h('div.settings', [
    rulesSection(ctx),
    calendarSection(ctx),
    blackoutSection(ctx),
    leaveTypeSection(ctx),
    storageSection(ctx),
    dataSection(ctx),
    auditSection(ctx),
  ]);

  mount(root, sections);
}

/* ------------------------------------------------------------------ *
 * Rules
 * ------------------------------------------------------------------ */

function rulesSection(ctx) {
  const s = store.state.settings;
  const set = (patch) => { store.updateSettings(patch); ctx.refresh(); };

  const maxInput = h('input.input', { type: 'number', min: '0', max: '20', step: '1', value: s.maxConcurrentApproved });
  maxInput.addEventListener('change', () => {
    const value = Math.max(0, Number(maxInput.value) || 0);
    set({ maxConcurrentApproved: value });
    toast(value === 1
      ? 'Only one adviser can be off per day'
      : value === 0 ? 'Leave is now closed on every day' : `Up to ${value} advisers can be off per day`,
    { tone: 'good' });
  });

  const workWeek = h('div.daypicker', DAY_NAMES.map((name, idx) => {
    const on = s.workWeek.includes(idx);
    return h(`button.dayptn${on ? '.is-on' : ''}`, {
      type: 'button',
      title: name,
      'aria-pressed': on ? 'true' : 'false',
      onclick: () => {
        const next = on ? s.workWeek.filter((d) => d !== idx) : [...s.workWeek, idx].sort();
        if (!next.length) { toast('At least one working day is needed', { tone: 'bad' }); return; }
        set({ workWeek: next });
      },
    }, name.slice(0, 1));
  }));

  return section('The rules', 'What the planner enforces automatically.', [
    field('Maximum advisers off on any one day', maxInput, {
      hint: s.maxConcurrentApproved === 1
        ? 'This is the headline rule — a second approval on the same day is blocked or waitlisted.'
        : 'Requests beyond this are blocked or waitlisted.',
    }),
    field('Working days', workWeek, { hint: 'Leave spanning a non-working day is not deducted.' }),
    toggle('Approve clean requests automatically', s.autoApprove,
      'A request with no conflicts is approved the moment it is submitted.',
      (v) => set({ autoApprove: v })),
    toggle('Waitlist clashing requests', s.waitlistEnabled,
      'Instead of a flat refusal, a clashing request queues up and approves itself if the day frees up.',
      (v) => set({ waitlistEnabled: v })),
    toggle('Allow half days', s.allowHalfDays,
      'Morning-only and afternoon-only bookings, counted as half a day.',
      (v) => set({ allowHalfDays: v })),
    toggle('A morning and an afternoon are not a clash', s.allowOppositeHalfDays,
      'One person off in the morning and another in the afternoon never leaves the desk short.',
      (v) => set({ allowOppositeHalfDays: v })),
    toggle('Block requests that exceed the allowance', s.blockOnInsufficientBalance,
      'Off by default — you get a warning instead, which is usually what a manager wants.',
      (v) => set({ blockOnInsufficientBalance: v })),
    numberField('Minimum notice (days)', s.noticeDays, 0, 90,
      'Requests inside this window still go through, but are flagged as short notice.',
      (v) => set({ noticeDays: v })),
    numberField('Longest single request (days)', s.maxRequestDays, 1, 365,
      'A guard against a mistyped year.', (v) => set({ maxRequestDays: v })),
  ]);
}

/* ------------------------------------------------------------------ *
 * Calendar: leave year, entitlement, holidays
 * ------------------------------------------------------------------ */

function calendarSection(ctx) {
  const state = store.state;
  const s = state.settings;
  const set = (patch) => { store.updateSettings(patch); ctx.refresh(); };

  const yearStart = select(
    Array.from({ length: 12 }, (_, i) => ({
      value: `${String(i + 1).padStart(2, '0')}-01`,
      label: `1 ${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][i]}`,
    })),
    { value: s.leaveYearStart, onchange: (e) => set({ leaveYearStart: e.target.value }) },
  );

  const holidayList = state.holidays
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date))
    .filter((holiday) => holiday.date >= addDays(todayISO(), -365));

  const holidays = h('div.chips', [
    ...holidayList.map((holiday) => h('span.chip', [
      h('span.chip__text', `${fmtDate(holiday.date)} — ${holiday.name}`),
      h('button.chip__x', {
        type: 'button',
        'aria-label': `Remove ${holiday.name}`,
        onclick: () => { store.removeHoliday(holiday.id); ctx.refresh(); },
      }, '×'),
    ])),
    holidayList.length ? null : h('span.chips__empty', 'No public holidays set.'),
  ].filter(Boolean));

  return section('Leave year and holidays', 'Entitlements reset on the leave year start; public holidays are never deducted.', [
    field('Leave year starts', yearStart),
    numberField('Default annual allowance', s.defaultEntitlement, 0, 365,
      'Per adviser. Individuals can override this on the People tab.', (v) => set({ defaultEntitlement: v })),
    numberField('Carry-over cap', s.carryOverCap, 0, 60,
      'The most any adviser may bring forward.', (v) => set({ carryOverCap: v })),
    field('Public holidays', holidays),
    h('div.btnrow', [
      h('button.btn.btn--sm', { type: 'button', onclick: () => openHolidayDialog(ctx) }, [icon('plus', { size: 14 }), 'Add holidays']),
      h('button.btn.btn--sm', {
        type: 'button',
        onclick: () => {
          const year = new Date().getFullYear();
          const fresh = ukBankHolidays([year, year + 1]).filter((holiday) => !state.holidays.some((x) => x.date === holiday.date));
          if (!fresh.length) { toast('Already up to date', { tone: 'info' }); return; }
          for (const holiday of fresh) store.addHoliday(holiday);
          toast(`Added ${fresh.length} UK bank holidays`, { tone: 'good' });
          ctx.refresh();
        },
      }, 'Add UK bank holidays'),
    ]),
  ]);
}

function openHolidayDialog(ctx) {
  const textarea = h('textarea.input', {
    rows: 7,
    placeholder: '2026-12-25, Christmas Day\n2026-12-26, Boxing Day',
  });
  const dialog = modal({
    title: 'Add public holidays',
    width: 520,
    body: h('div', [
      h('p.dialog__msg', 'One per line, as a date then a name. Paste straight from a spreadsheet if you like.'),
      textarea,
    ]),
    footer: [
      h('span.spacer'),
      h('button.btn', { type: 'button', onclick: () => dialog.close() }, 'Cancel'),
      h('button.btn.btn--primary', {
        type: 'button',
        onclick: () => {
          const parsed = parseHolidaysText(textarea.value);
          if (!parsed.length) { toast('Nothing recognised — dates must look like 2026-12-25', { tone: 'bad' }); return; }
          let added = 0;
          for (const holiday of parsed) {
            if (store.state.holidays.some((x) => x.date === holiday.date)) continue;
            store.addHoliday(holiday);
            added += 1;
          }
          toast(`Added ${added} holiday${added === 1 ? '' : 's'}`, { tone: 'good' });
          dialog.close();
          ctx.refresh();
        },
      }, 'Add them'),
    ],
  });
}

/* ------------------------------------------------------------------ *
 * Blackouts
 * ------------------------------------------------------------------ */

function blackoutSection(ctx) {
  const state = store.state;
  const rows = state.blackouts.slice().sort((a, b) => a.start.localeCompare(b.start));

  return section('Blackout periods', 'Windows where leave is closed or the limit changes — month end, peak season, a go-live.', [
    rows.length
      ? h('div.rowlist', rows.map((b) => h('div.rowlist__row', [
        h('div.rowlist__main', [
          h('strong', b.name),
          h('span.rowlist__sub', `${fmtRange(b.start, b.end)} · ${b.maxConcurrent === 0 ? 'leave closed' : `max ${b.maxConcurrent} off`}`),
        ]),
        h('button.icon-btn.btn--danger-quiet', {
          type: 'button',
          'aria-label': `Remove ${b.name}`,
          onclick: () => { store.removeBlackout(b.id); ctx.refresh(); },
        }, icon('trash', { size: 15 })),
      ])))
      : h('p.panel__empty', 'No blackout periods.'),
    h('div.btnrow', [
      h('button.btn.btn--sm', { type: 'button', onclick: () => openBlackoutDialog(ctx) }, [icon('plus', { size: 14 }), 'Add blackout']),
    ]),
  ]);
}

function openBlackoutDialog(ctx) {
  const name = h('input.input', { type: 'text', placeholder: 'e.g. Month end' });
  const start = h('input.input', { type: 'date', value: todayISO() });
  const end = h('input.input', { type: 'date', value: todayISO() });
  const max = h('input.input', { type: 'number', min: '0', max: '20', value: '0' });

  const dialog = modal({
    title: 'Add a blackout period',
    width: 520,
    body: h('div.rf', [
      h('div.rf__grid', [
        field('Name', name),
        field('Max off during it', max, { hint: '0 closes leave entirely. A higher number relaxes the normal limit.' }),
        field('From', start),
        field('To', end),
      ]),
    ]),
    footer: [
      h('span.spacer'),
      h('button.btn', { type: 'button', onclick: () => dialog.close() }, 'Cancel'),
      h('button.btn.btn--primary', {
        type: 'button',
        onclick: () => {
          if (!name.value.trim()) { toast('Give it a name', { tone: 'bad' }); return; }
          if (end.value < start.value) { toast('The end date is before the start', { tone: 'bad' }); return; }
          store.addBlackout({
            name: name.value.trim(),
            start: start.value,
            end: end.value,
            maxConcurrent: Math.max(0, Number(max.value) || 0),
          });
          toast('Blackout added', { tone: 'good' });
          dialog.close();
          ctx.refresh();
        },
      }, 'Add it'),
    ],
  });
}

/* ------------------------------------------------------------------ *
 * Leave types
 * ------------------------------------------------------------------ */

function leaveTypeSection(ctx) {
  const types = store.state.leaveTypes.slice().sort((a, b) => (a.order || 0) - (b.order || 0));
  return section('Leave types', 'Which types eat into the allowance, and which ones count toward the daily limit.', [
    h('div.rowlist', types.map((t) => h('div.rowlist__row', [
      h('span.typedot', { style: { background: t.color } }),
      h('div.rowlist__main', [
        h('strong', `${t.emoji || ''} ${t.name}`.trim()),
        h('span.rowlist__sub', [
          t.deductsBalance ? 'deducted from allowance' : 'not deducted',
          ' · ',
          t.countsForConflict ? 'counts toward the daily limit' : 'ignores the daily limit',
          t.needsApproval === false ? ' · auto-approved' : '',
        ].join('')),
      ]),
      h('label.checkline', [
        h('input', {
          type: 'checkbox',
          checked: t.countsForConflict !== false,
          onchange: (e) => { store.upsertLeaveType({ ...t, countsForConflict: e.target.checked }); ctx.refresh(); },
        }),
        'Blocks the day',
      ]),
      h('label.checkline', [
        h('input', {
          type: 'checkbox',
          checked: Boolean(t.deductsBalance),
          onchange: (e) => { store.upsertLeaveType({ ...t, deductsBalance: e.target.checked }); ctx.refresh(); },
        }),
        'Uses allowance',
      ]),
    ]))),
  ]);
}

/* ------------------------------------------------------------------ *
 * Storage
 * ------------------------------------------------------------------ */

function storageSection(ctx) {
  const cfg = loadConfig();
  const mode = store.status.mode;
  const online = store.status.online;

  const statusRow = h('div.storagestatus', [
    badge(mode === 'sharepoint' ? 'Shared via SharePoint' : 'This browser only', mode === 'sharepoint' ? 'good' : 'warn'),
    mode === 'sharepoint'
      ? badge(online ? 'Connected' : 'Offline', online ? 'good' : 'bad')
      : null,
    store.status.lastSync ? h('span.storagestatus__sync', `last synced ${new Date(store.status.lastSync).toLocaleTimeString()}`) : null,
    store.status.error ? h('span.storagestatus__err', store.status.error) : null,
  ].filter(Boolean));

  const warning = mode === 'local'
    ? h('div.callout.callout--warn', [
      icon('warn', { size: 16 }),
      h('div', [
        h('strong', 'Your advisers cannot see this data.'),
        h('p', 'In this mode everything lives in your browser alone. Connect a SharePoint list below to make the calendar shared — that is what lets advisers plan around each other.'),
      ]),
    ])
    : null;

  const siteUrl = h('input.input', { type: 'url', value: cfg.sharePoint?.siteUrl || '', placeholder: 'https://contoso.sharepoint.com/sites/YourTeam' });
  const listName = h('input.input', { type: 'text', value: cfg.sharePoint?.listName || 'LeavePlanner' });
  const clientId = h('input.input', { type: 'text', value: cfg.auth?.clientId || '', placeholder: '00000000-0000-0000-0000-000000000000' });
  const tenantId = h('input.input', { type: 'text', value: cfg.auth?.tenantId || 'organizations', placeholder: 'organizations, or your tenant GUID' });
  const result = h('div.diagnostics');

  const saveAndConnect = async ({ provision = false } = {}) => {
    const next = {
      ...cfg,
      storage: 'sharepoint',
      sharePoint: { siteUrl: siteUrl.value.trim(), listName: listName.value.trim() || 'LeavePlanner' },
      auth: { ...cfg.auth, clientId: clientId.value.trim(), tenantId: tenantId.value.trim() || 'organizations' },
    };
    if (!next.sharePoint.siteUrl) { toast('A site URL is required', { tone: 'bad' }); return; }
    if (!next.auth.clientId) { toast('A client ID is required — see docs/SHAREPOINT-SETUP.md', { tone: 'bad' }); return; }
    saveConfig(next);

    result.replaceChildren(h('div.diagnostics__line', 'Connecting…'));
    const { SharePointAdapter } = await import('../adapters/sharepoint.js');
    const adapter = new SharePointAdapter(next.sharePoint, next.auth);
    try {
      const diag = await adapter.diagnose();
      const lines = [];
      lines.push(diagLine(Boolean(diag.site), diag.site ? 'Site found' : 'Site not found'));
      if (diag.needsProvision && provision) {
        await adapter.provisionList();
        lines.push(diagLine(true, `Created the "${next.sharePoint.listName}" list`));
      } else {
        lines.push(diagLine(Boolean(diag.list), diag.list ? 'List found' : `List "${next.sharePoint.listName}" not found`));
      }
      for (const e of diag.errors) lines.push(diagLine(false, e));
      result.replaceChildren(...lines);

      if (diag.site && (diag.list || provision)) {
        const yes = await confirmDialog({
          title: 'Switch to shared storage?',
          message: 'The app will reload and read from SharePoint. Your current local data stays in this browser as a backup.',
          detail: h('p.dialog__detail', 'Use "Export everything" first if you want to copy the current data into SharePoint afterwards.'),
          confirmLabel: 'Switch and reload',
        });
        if (yes) location.reload();
      }
    } catch (err) {
      result.replaceChildren(diagLine(false, err.message));
    }
  };

  return section('Where the data lives', 'Shared storage is what makes this a team planner rather than a personal one.', [
    statusRow,
    warning,
    field('SharePoint site URL', siteUrl, { hint: 'The team site the list should live in.' }),
    field('List name', listName),
    field('App (client) ID', clientId, { hint: 'From the Entra ID app registration — docs/SHAREPOINT-SETUP.md has the steps.' }),
    field('Tenant', tenantId, { hint: 'Leave as "organizations" unless your admin says otherwise.' }),
    h('div.btnrow', [
      h('button.btn.btn--primary.btn--sm', { type: 'button', onclick: () => saveAndConnect({ provision: false }) }, 'Test connection'),
      h('button.btn.btn--sm', { type: 'button', onclick: () => saveAndConnect({ provision: true }) }, 'Connect and create the list'),
      mode === 'sharepoint' ? h('button.btn.btn--sm', {
        type: 'button',
        onclick: async () => {
          const yes = await confirmDialog({
            title: 'Switch back to local storage?',
            message: 'The app will stop reading from SharePoint. Nothing in SharePoint is deleted.',
            confirmLabel: 'Switch to local',
            tone: 'danger',
          });
          if (!yes) return;
          saveConfig({ ...cfg, storage: 'local' });
          location.reload();
        },
      }, 'Use local storage') : null,
      mode === 'sharepoint' ? h('button.btn.btn--sm', {
        type: 'button',
        onclick: async () => { await store.refresh(); toast('Refreshed from SharePoint', { tone: 'good' }); ctx.refresh(); },
      }, [icon('refresh', { size: 14 }), 'Refresh now']) : null,
    ].filter(Boolean)),
    result,
  ]);
}

function diagLine(ok, text) {
  return h(`div.diagnostics__line.${ok ? 'is-ok' : 'is-bad'}`, [icon(ok ? 'check' : 'x', { size: 14 }), h('span', text)]);
}

/* ------------------------------------------------------------------ *
 * Data in and out
 * ------------------------------------------------------------------ */

function dataSection(ctx) {
  const state = store.state;
  const stamp = todayISO();

  return section('Import and export', 'Everything here works offline and never leaves your machine unless you send it somewhere.', [
    h('div.btnrow', [
      h('button.btn.btn--sm', {
        type: 'button',
        onclick: () => downloadText(`leave-${stamp}.ics`, buildICS(state, { calName: state.settings.orgName }), 'text/calendar'),
      }, [icon('calendar', { size: 14 }), 'Calendar file (.ics)']),
      h('button.btn.btn--sm', {
        type: 'button',
        onclick: () => downloadText(`leave-requests-${stamp}.csv`, buildCSV(state), 'text/csv'),
      }, [icon('download', { size: 14 }), 'All requests (.csv)']),
      h('button.btn.btn--sm', {
        type: 'button',
        onclick: () => downloadText(`leave-balances-${stamp}.csv`, buildBalanceCSV(state, balanceFor), 'text/csv'),
      }, [icon('download', { size: 14 }), 'Balances (.csv)']),
      h('button.btn.btn--sm', {
        type: 'button',
        onclick: () => downloadText(`leave-planner-backup-${stamp}.json`, buildJSON(state), 'application/json'),
      }, [icon('download', { size: 14 }), 'Export everything (.json)']),
    ]),
    h('div.btnrow', [
      h('button.btn.btn--sm', { type: 'button', onclick: () => openPeopleImport(ctx) }, [icon('users', { size: 14 }), 'Bulk add advisers']),
      h('button.btn.btn--sm', { type: 'button', onclick: () => openJSONImport(ctx) }, 'Restore from backup'),
      h('button.btn.btn--sm', { type: 'button', onclick: () => window.print() }, [icon('print', { size: 14 }), 'Print this month']),
    ]),
    h('div.btnrow', [
      h('button.btn.btn--sm.btn--danger-quiet', {
        type: 'button',
        onclick: async () => {
          const yes = await confirmDialog({
            title: 'Clear all leave records?',
            message: 'Advisers, holidays and settings are kept. Every leave request is removed.',
            confirmLabel: 'Clear the leave',
            tone: 'danger',
          });
          if (!yes) return;
          store.clearAll({ keepPeople: true });
          toast('Leave records cleared', { tone: 'info', action: { label: 'Undo', onClick: () => { store.undo(); ctx.refresh(); } } });
          ctx.refresh();
        },
      }, 'Clear all leave'),
      h('button.btn.btn--sm.btn--danger-quiet', {
        type: 'button',
        onclick: async () => {
          const yes = await confirmDialog({
            title: 'Start completely fresh?',
            message: 'Removes every adviser and every leave record, including the sample data.',
            confirmLabel: 'Delete everything',
            tone: 'danger',
          });
          if (!yes) return;
          store.clearAll({ keepPeople: false });
          toast('Everything cleared', { tone: 'info', action: { label: 'Undo', onClick: () => { store.undo(); ctx.refresh(); } } });
          ctx.refresh();
        },
      }, 'Delete everything'),
    ]),
  ]);
}

function openPeopleImport(ctx) {
  const textarea = h('textarea.input', {
    rows: 8,
    placeholder: 'Priya Nair, priya@company.com, Team A\nDaniel Okafor <daniel@company.com>\nSofia Marchetti',
  });
  const preview = h('div.importpreview');

  const update = () => {
    const parsed = parsePeopleText(textarea.value);
    preview.replaceChildren(parsed.length
      ? h('div', [
        h('p.importpreview__count', `${parsed.length} adviser${parsed.length === 1 ? '' : 's'} recognised`),
        h('ul.importpreview__list', parsed.slice(0, 10).map((p) => h('li', `${p.name}${p.email ? ` · ${p.email}` : ''}${p.team ? ` · ${p.team}` : ''}`))),
      ])
      : h('p.importpreview__count', 'Nothing recognised yet.'));
  };
  textarea.addEventListener('input', update);

  const dialog = modal({
    title: 'Bulk add advisers',
    width: 560,
    body: h('div', [
      h('p.dialog__msg', 'One per line. Name is enough; add an email so they get matched when they open the app in Teams.'),
      textarea,
      preview,
    ]),
    footer: [
      h('span.spacer'),
      h('button.btn', { type: 'button', onclick: () => dialog.close() }, 'Cancel'),
      h('button.btn.btn--primary', {
        type: 'button',
        onclick: () => {
          const parsed = parsePeopleText(textarea.value);
          if (!parsed.length) { toast('Nothing to add', { tone: 'bad' }); return; }
          let added = 0;
          for (const person of parsed) {
            if (store.state.advisers.some((a) => a.name.toLowerCase() === person.name.toLowerCase())) continue;
            store.addAdviser(person);
            added += 1;
          }
          toast(`Added ${added} adviser${added === 1 ? '' : 's'}`, { tone: 'good' });
          dialog.close();
          ctx.refresh();
        },
      }, 'Add them'),
    ],
  });
  update();
}

function openJSONImport(ctx) {
  const input = h('input', { type: 'file', accept: '.json,application/json' });
  const textarea = h('textarea.input', { rows: 6, placeholder: '…or paste the contents of a backup file here' });

  const apply = async (text) => {
    let parsed;
    try { parsed = JSON.parse(text); } catch { toast('That is not valid JSON', { tone: 'bad' }); return; }
    if (!parsed || typeof parsed !== 'object') { toast('That file does not look like a backup', { tone: 'bad' }); return; }
    const yes = await confirmDialog({
      title: 'Replace everything with this backup?',
      message: `${(parsed.advisers || []).length} advisers and ${(parsed.requests || []).length} leave records will replace what is here now.`,
      confirmLabel: 'Restore',
      tone: 'danger',
    });
    if (!yes) return;
    store.replaceState(parsed, 'Restored from backup');
    toast('Restored', { tone: 'good', action: { label: 'Undo', onClick: () => { store.undo(); ctx.refresh(); } } });
    dialog.close();
    ctx.refresh();
  };

  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    apply(await file.text());
  });

  const dialog = modal({
    title: 'Restore from backup',
    width: 520,
    body: h('div', [
      h('p.dialog__msg', 'Pick a .json backup exported from this app.'),
      input,
      textarea,
    ]),
    footer: [
      h('span.spacer'),
      h('button.btn', { type: 'button', onclick: () => dialog.close() }, 'Cancel'),
      h('button.btn.btn--primary', { type: 'button', onclick: () => apply(textarea.value) }, 'Restore from pasted text'),
    ],
  });
}

/* ------------------------------------------------------------------ *
 * Audit
 * ------------------------------------------------------------------ */

function auditSection(ctx) {
  const rows = (store.state.audit || []).slice(0, 40);
  return section('Activity log', 'Every decision, including overrides, with who made it.', [
    rows.length
      ? h('ul.audit', rows.map((entry) => h('li.audit__row', [
        h('span.audit__time', new Date(entry.ts).toLocaleString()),
        h('span.audit__actor', entry.actor),
        h('span.audit__detail', entry.detail || entry.action),
      ])))
      : h('p.panel__empty', 'Nothing logged yet.'),
  ]);
}

/* ------------------------------------------------------------------ *
 * Building blocks
 * ------------------------------------------------------------------ */

function section(title, blurb, children) {
  return h('section.sect', [
    h('div.sect__head', [
      h('h2.sect__title', title),
      blurb ? h('p.sect__blurb', blurb) : null,
    ]),
    h('div.sect__body', children.filter(Boolean)),
  ]);
}

function toggle(label, value, hint, onChange) {
  const input = h('input', { type: 'checkbox', checked: value, onchange: (e) => onChange(e.target.checked) });
  return h('label.toggle', [
    input,
    h('span.toggle__box'),
    h('span.toggle__text', [
      h('span.toggle__label', label),
      hint ? h('span.toggle__hint', hint) : null,
    ]),
  ]);
}

function numberField(label, value, min, max, hint, onChange) {
  const input = h('input.input', { type: 'number', min: String(min), max: String(max), value });
  input.addEventListener('change', () => {
    const n = Math.max(min, Math.min(max, Number(input.value) || 0));
    input.value = n;
    onChange(n);
  });
  return field(label, input, { hint });
}
