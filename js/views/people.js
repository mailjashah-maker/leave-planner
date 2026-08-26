/**
 * views/people.js — the adviser roster and their allowances.
 */

import {
  h, mount, avatar, badge, icon, toast, modal, field, select, confirmDialog, readableOn,
} from '../ui.js';
import { fmtRange, todayISO, fmtDate } from '../dates.js';
import { balanceFor, upcomingFor } from '../rules.js';
import { ADVISER_COLORS, ROLE, initialsOf, STATUS } from '../model.js';
import store from '../store.js';
import { openRequestForm, statusTone } from './request-form.js';

export function renderPeople(root, ctx) {
  const state = store.state;
  const canManage = store.isManager;
  const showArchived = Boolean(ctx.showArchived);
  const advisers = store.advisersSorted({ includeArchived: showArchived });

  const teams = [...new Set(state.advisers.map((a) => a.team).filter(Boolean))].sort();

  const head = h('div.people__head', [
    h('div.people__count', `${advisers.filter((a) => a.active).length} active adviser${advisers.filter((a) => a.active).length === 1 ? '' : 's'}`),
    h('div.people__actions', [
      h('label.checkline', [
        h('input', {
          type: 'checkbox',
          checked: showArchived,
          onchange: (e) => ctx.setShowArchived(e.target.checked),
        }),
        'Show archived',
      ]),
      canManage ? h('button.btn.btn--primary.btn--sm', {
        type: 'button',
        onclick: () => openAdviserForm({ onDone: ctx.refresh }),
      }, [icon('plus', { size: 14 }), 'Add adviser']) : null,
    ]),
  ]);

  const cards = advisers.length
    ? h('div.people__grid', advisers.map((adviser) => adviserCard(adviser, ctx, canManage)))
    : h('div.empty', [
      h('div.empty__title', 'No advisers yet'),
      h('p.empty__msg', 'Add the people whose leave you are tracking. Everything else follows from this list.'),
      canManage ? h('button.btn.btn--primary', {
        type: 'button',
        onclick: () => openAdviserForm({ onDone: ctx.refresh }),
      }, 'Add the first adviser') : null,
    ]);

  mount(root, h('div.people', [head, cards]));
}

function adviserCard(adviser, ctx, canManage) {
  const bal = balanceFor(store.state, adviser.id);
  const upcoming = upcomingFor(store.state, adviser.id, { limit: 3 });
  const usedPct = bal.entitlement > 0 ? Math.min(100, (bal.used / bal.entitlement) * 100) : 0;

  return h(`div.pcard${adviser.active ? '' : '.is-archived'}`, [
    h('div.pcard__head', [
      avatar(adviser, { size: 42 }),
      h('div.pcard__ident', [
        h('div.pcard__name', [
          adviser.name,
          adviser.role === ROLE.MANAGER ? badge('Manager', 'info') : null,
          !adviser.active ? badge('Archived', 'neutral') : null,
        ]),
        h('div.pcard__sub', [adviser.team, adviser.email].filter(Boolean).join(' · ') || 'No details yet'),
      ]),
      canManage ? h('button.icon-btn', {
        type: 'button',
        title: 'Edit',
        'aria-label': `Edit ${adviser.name}`,
        onclick: () => openAdviserForm({ adviserId: adviser.id, onDone: ctx.refresh }),
      }, icon('edit', { size: 15 })) : null,
    ]),

    h('div.pcard__bal', [
      h('div.pcard__balrow', [
        h('span.pcard__ballabel', `${bal.label} allowance`),
        h('span.pcard__balnum', { class: bal.remaining < 0 ? 'is-neg' : bal.remaining < 3 ? 'is-low' : '' },
          `${bal.remaining} left`),
      ]),
      h('div.pcard__track', [
        h('div.pcard__fill', { style: { width: `${usedPct}%`, background: adviser.color } }),
      ]),
      h('div.pcard__balmeta', [
        h('span', `${bal.taken} taken`),
        h('span.dot', '·'),
        h('span', `${bal.booked} booked`),
        bal.pending ? [h('span.dot', '·'), h('span', `${bal.pending} pending`)] : null,
        h('span.dot', '·'),
        h('span', `${bal.entitlement} total`),
      ]),
    ]),

    h('div.pcard__next', [
      h('span.pcard__nextlabel', 'Coming up'),
      upcoming.length
        ? h('ul.pcard__list', upcoming.map((req) => {
          const type = store.typeOf(req.typeId);
          return h('li.pcard__item', {
            role: 'button',
            tabindex: 0,
            onclick: () => openRequestForm({ requestId: req.id, onDone: ctx.refresh }),
            onkeydown: (e) => { if (e.key === 'Enter') openRequestForm({ requestId: req.id, onDone: ctx.refresh }); },
          }, [
            h('span.typedot', { style: { background: type?.color || '#888' } }),
            h('span.pcard__itemrange', fmtRange(req.start, req.end)),
            req.status !== STATUS.APPROVED ? badge(req.status, statusTone(req.status)) : null,
          ]);
        }))
        : h('p.pcard__none', 'Nothing booked.'),
    ]),

    h('div.pcard__foot', [
      h('button.linkbtn', {
        type: 'button',
        onclick: () => { ctx.setFilter({ adviserId: adviser.id }); ctx.setView('calendar'); },
      }, 'Show on calendar'),
      canManage && adviser.active ? h('button.linkbtn', {
        type: 'button',
        onclick: () => openRequestForm({ adviserId: adviser.id, onDone: ctx.refresh }),
      }, 'Book leave') : null,
    ]),
  ]);
}

/* ------------------------------------------------------------------ *
 * Add / edit
 * ------------------------------------------------------------------ */

export function openAdviserForm({ adviserId = null, onDone = () => {} } = {}) {
  const state = store.state;
  const existing = adviserId ? state.advisers.find((a) => a.id === adviserId) : null;
  const teams = [...new Set(state.advisers.map((a) => a.team).filter(Boolean))].sort();

  const nameInput = h('input.input', { type: 'text', value: existing?.name || '', placeholder: 'e.g. Priya Nair', id: 'ad-name' });
  const emailInput = h('input.input', { type: 'email', value: existing?.email || '', placeholder: 'name@company.com', id: 'ad-email' });
  const teamInput = h('input.input', {
    type: 'text', value: existing?.team || 'Advisers', placeholder: 'Team', id: 'ad-team', list: 'team-list',
  });
  const teamList = h('datalist#team-list', teams.map((t) => h('option', { value: t })));
  const entInput = h('input.input', {
    type: 'number', min: '0', step: '0.5', id: 'ad-ent',
    value: existing?.entitlement ?? '',
    placeholder: String(state.settings.defaultEntitlement),
  });
  const carryInput = h('input.input', {
    type: 'number', min: '0', step: '0.5', id: 'ad-carry', value: existing?.carriedOver ?? 0,
  });
  const roleSel = select(
    [{ value: ROLE.ADVISER, label: 'Adviser — books their own leave' },
      { value: ROLE.MANAGER, label: 'Manager — approves everyone' }],
    { value: existing?.role || ROLE.ADVISER, id: 'ad-role' },
  );

  let chosenColor = existing?.color || store.nextColor();
  const swatches = h('div.swatches', ADVISER_COLORS.map((c) => {
    const btn = h('button.swatch', {
      type: 'button',
      style: { background: c },
      'aria-label': `Colour ${c}`,
      title: c,
      onclick: () => {
        chosenColor = c;
        for (const s of swatches.children) s.classList.toggle('is-on', s === btn);
      },
    });
    if (c === chosenColor) btn.classList.add('is-on');
    return btn;
  }));

  const body = h('div.rf', [
    h('div.rf__grid', [
      field('Name', nameInput),
      field('Email', emailInput, { hint: 'Used to match them when they open the app.' }),
      field('Team', h('div', [teamInput, teamList])),
      field('Role', roleSel),
      field('Annual allowance', entInput, { hint: `Blank uses the default of ${state.settings.defaultEntitlement}.` }),
      field('Carried over', carryInput, { hint: `Capped at ${state.settings.carryOverCap}.` }),
    ]),
    field('Calendar colour', swatches),
  ]);

  const save = () => {
    const name = nameInput.value.trim();
    if (!name) { toast('A name is required', { tone: 'bad' }); nameInput.focus(); return; }
    const patch = {
      name,
      email: emailInput.value.trim(),
      upn: emailInput.value.trim().toLowerCase(),
      team: teamInput.value.trim() || 'Advisers',
      role: roleSel.value,
      color: chosenColor,
      initials: initialsOf(name),
      entitlement: entInput.value === '' ? null : Number(entInput.value),
      carriedOver: Number(carryInput.value) || 0,
    };
    if (existing) {
      store.updateAdviser(existing.id, patch);
      toast(`${name} updated`, { tone: 'good' });
    } else {
      store.addAdviser(patch);
      toast(`${name} added`, { tone: 'good', action: { label: 'Undo', onClick: () => { store.undo(); onDone(); } } });
    }
    dialog.close();
    onDone();
  };

  const footer = [];
  if (existing) {
    footer.push(h('button.btn.btn--danger-quiet', {
      type: 'button',
      onclick: async () => {
        const live = store.state.requests.filter((r) => r.adviserId === existing.id).length;
        const yes = await confirmDialog({
          title: existing.active ? `Archive ${existing.name}?` : `Restore ${existing.name}?`,
          message: existing.active
            ? 'They stop appearing on the calendar and cannot book new leave. Their history is kept.'
            : 'They will appear on the calendar again.',
          detail: live ? h('p.dialog__detail', `${live} leave record${live === 1 ? '' : 's'} will be kept either way.`) : null,
          confirmLabel: existing.active ? 'Archive' : 'Restore',
          tone: existing.active ? 'danger' : 'default',
        });
        if (!yes) return;
        if (existing.active) store.archiveAdviser(existing.id);
        else store.updateAdviser(existing.id, { active: true });
        dialog.close();
        onDone();
      },
    }, existing.active ? 'Archive' : 'Restore'));
  }
  footer.push(h('span.spacer'));
  footer.push(h('button.btn', { type: 'button', onclick: () => dialog.close() }, 'Cancel'));
  footer.push(h('button.btn.btn--primary', { type: 'button', onclick: save }, existing ? 'Save' : 'Add adviser'));

  const dialog = modal({
    title: existing ? 'Edit adviser' : 'Add adviser',
    width: 560,
    body,
    footer,
  });

  nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
}
