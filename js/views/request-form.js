/**
 * views/request-form.js — book or edit leave.
 *
 * The form re-runs the conflict engine on every keystroke and shows the verdict
 * before you commit. Nobody should press Submit and only then discover the day
 * was taken — and when it is taken, the form offers the nearest dates that are
 * not, so the answer is never just "no".
 */

import {
  h, modal, field, select, toast, avatar, icon, confirmDialog, promptDialog, badge,
} from '../ui.js';
import { todayISO, fmtRange, fmtDayShort, fmtDate, addDays, diffDays, relativeDays } from '../dates.js';
import { evaluateRequest, suggestAlternatives, balanceFor, requestCost } from '../rules.js';
import { makeRequest, STATUS, HALF, ROLE } from '../model.js';
import store from '../store.js';

export function openRequestForm({ requestId = null, start = null, end = null, adviserId = null, onDone = () => {} } = {}) {
  const state = store.state;
  const existing = requestId ? state.requests.find((r) => r.id === requestId) : null;
  const isEdit = Boolean(existing);
  const canManage = store.isManager;

  // An adviser books for themselves; a manager books for anyone.
  const lockedAdviser = !canManage ? store.identity.adviserId : null;
  const advisers = store.advisersSorted();

  if (!advisers.length) {
    toast('Add an adviser first', { tone: 'warn', detail: 'People tab → Add adviser' });
    return;
  }
  if (!canManage && !lockedAdviser) {
    toast('We could not match you to an adviser', {
      tone: 'warn',
      detail: 'Ask your manager to add your email address to the roster.',
    });
    return;
  }

  const draft = existing
    ? { ...existing }
    : makeRequest({
      adviserId: adviserId || lockedAdviser || advisers[0].id,
      start: start || todayISO(),
      end: end || start || todayISO(),
    });

  /* --- controls -------------------------------------------------- */

  const adviserSel = select(
    advisers.map((a) => ({ value: a.id, label: a.name })),
    { value: draft.adviserId, id: 'rf-adviser', disabled: Boolean(lockedAdviser) && !canManage },
  );
  const typeSel = select(
    state.leaveTypes.slice().sort((a, b) => (a.order || 0) - (b.order || 0))
      .map((t) => ({ value: t.id, label: `${t.emoji || ''} ${t.name}`.trim() })),
    { value: draft.typeId, id: 'rf-type' },
  );
  const startInput = h('input.input', { type: 'date', value: draft.start, id: 'rf-start' });
  const endInput = h('input.input', { type: 'date', value: draft.end, id: 'rf-end' });

  const halfOptions = [
    { value: HALF.FULL, label: 'Full day' },
    { value: HALF.AM, label: 'Morning only' },
    { value: HALF.PM, label: 'Afternoon only' },
  ];
  const startHalfSel = select(halfOptions, { value: draft.startHalf, id: 'rf-starthalf' });
  const endHalfSel = select(
    [{ value: HALF.FULL, label: 'Full day' }, { value: HALF.AM, label: 'Morning only' }],
    { value: draft.endHalf, id: 'rf-endhalf' },
  );
  const noteInput = h('textarea.input', { rows: 2, id: 'rf-note', placeholder: 'Optional — helps whoever approves it', value: draft.note });

  const verdictBox = h('div.verdict');
  const balanceBox = h('div.balbar');

  /* --- live evaluation ------------------------------------------- */

  function collect() {
    const singleDay = startInput.value === endInput.value;
    return {
      ...draft,
      adviserId: adviserSel.value,
      typeId: typeSel.value,
      start: startInput.value,
      end: endInput.value,
      startHalf: startHalfSel.value,
      // A one-day booking has one slot; keep both ends in step so a
      // "morning only" single day cannot silently become a full day.
      endHalf: singleDay ? startHalfSel.value : endHalfSel.value,
      note: noteInput.value,
    };
  }

  let lastResult = null;

  function refresh() {
    const candidate = collect();

    // Keep end >= start without fighting the user mid-typing.
    if (candidate.end && candidate.start && candidate.end < candidate.start) {
      endInput.value = candidate.start;
      candidate.end = candidate.start;
    }
    const singleDay = candidate.start === candidate.end;
    endHalfRow.hidden = singleDay || !state.settings.allowHalfDays;
    startHalfRow.hidden = !state.settings.allowHalfDays;
    startHalfLabel.textContent = singleDay ? 'Duration' : 'First day';

    const result = evaluateRequest(state, { ...candidate, id: existing?.id || candidate.id });
    lastResult = result;
    renderVerdict(result, candidate);
    renderBalance(result, candidate);
    submitBtn.disabled = !result.valid;
    submitBtn.textContent = submitLabel(result);
    return result;
  }

  function submitLabel(result) {
    if (isEdit) return 'Save changes';
    if (!result.valid) return 'Cannot book';
    if (result.verdict === 'approve') return 'Book it';
    if (result.verdict === 'waitlist') return 'Join the waitlist';
    return 'Send for approval';
  }

  function renderVerdict(result, candidate) {
    verdictBox.replaceChildren();
    const cost = result.cost;
    const costText = cost === 0 ? 'no working days' : `${cost} working day${cost === 1 ? '' : 's'}`;

    const tone = !result.valid ? 'bad'
      : result.clashDays.length ? 'warn'
        : result.warnings.length ? 'info' : 'good';

    const headline = !result.valid ? 'This cannot be booked'
      : result.verdict === 'approve' ? 'Clear — this will be approved straight away'
        : result.verdict === 'waitlist' ? 'That day is taken — you can join the waitlist'
          : 'Clear — this will go for approval';

    verdictBox.className = `verdict verdict--${tone}`;
    verdictBox.appendChild(h('div.verdict__head', [
      icon(tone === 'good' ? 'check' : tone === 'bad' ? 'x' : 'warn', { size: 16 }),
      h('strong', headline),
    ]));

    verdictBox.appendChild(h('div.verdict__meta', [
      h('span', fmtRange(candidate.start, candidate.end)),
      h('span.dot', '·'),
      h('span', costText),
      candidate.start >= todayISO() ? [h('span.dot', '·'), h('span', relativeDays(candidate.start))] : null,
    ]));

    for (const block of result.blocks) {
      verdictBox.appendChild(h('div.verdict__line.is-block', [icon('x', { size: 13 }), h('span', block.message)]));
    }
    for (const warn of result.warnings) {
      verdictBox.appendChild(h('div.verdict__line.is-warn', [icon('warn', { size: 13 }), h('span', warn.message)]));
    }

    // Show every clashing day, not just the first — a week-long request that
    // collides on three separate days should say so.
    if (result.clashDays.length > 1) {
      verdictBox.appendChild(h('div.verdict__days', [
        h('span.verdict__dayslabel', 'Days already taken:'),
        ...result.clashDays.map((c) => h('span.pill', {
          title: `${c.holderNames.filter(Boolean).join(', ')} already off`,
        }, fmtDayShort(c.date))),
      ]));
    }

    // The useful half: what CAN they have?
    if (result.clashDays.length) {
      const suggestions = suggestAlternatives(state, { ...candidate, id: existing?.id || candidate.id }, { count: 3 });
      if (suggestions.length) {
        verdictBox.appendChild(h('div.verdict__suggest', [
          h('div.verdict__suggesthead', [icon('sparkle', { size: 13 }), h('span', 'Nearest free dates that fit')]),
          h('div.verdict__chips', suggestions.map((sg) => h('button.suggestion', {
            type: 'button',
            title: `${fmtRange(sg.start, sg.end)} — ${sg.offsetDays > 0 ? `${sg.offsetDays} days later` : `${Math.abs(sg.offsetDays)} days earlier`}`,
            onclick: () => {
              startInput.value = sg.start;
              endInput.value = sg.end;
              startHalfSel.value = HALF.FULL;
              endHalfSel.value = HALF.FULL;
              refresh();
            },
          }, [
            h('span.suggestion__range', fmtRange(sg.start, sg.end)),
            h('span.suggestion__delta', sg.offsetDays > 0 ? `+${sg.offsetDays}d` : `${sg.offsetDays}d`),
          ]))),
        ]));
      } else {
        verdictBox.appendChild(h('div.verdict__line.is-warn', [
          icon('warn', { size: 13 }),
          h('span', 'No clear window in the next four months — try a shorter request.'),
        ]));
      }
    }
  }

  function renderBalance(result, candidate) {
    balanceBox.replaceChildren();
    const type = store.typeOf(candidate.typeId);
    if (!type?.deductsBalance) {
      balanceBox.appendChild(h('div.balbar__note', `${type?.name || 'This type'} does not come out of the annual allowance.`));
      return;
    }
    const bal = balanceFor(state, candidate.adviserId, candidate.start, { excludeRequestId: existing?.id });
    const after = Math.round((bal.remaining - result.cost) * 10) / 10;
    const pct = bal.entitlement > 0 ? Math.min(100, ((bal.used + result.cost) / bal.entitlement) * 100) : 0;
    const usedPct = bal.entitlement > 0 ? Math.min(100, (bal.used / bal.entitlement) * 100) : 0;

    balanceBox.appendChild(h('div.balbar__row', [
      h('span.balbar__label', `${bal.label} allowance`),
      h('span.balbar__nums', [
        h('strong', { class: after < 0 ? 'is-neg' : '' }, `${after}`),
        h('span', ` of ${bal.entitlement} left after this`),
      ]),
    ]));
    balanceBox.appendChild(h('div.balbar__track', [
      h('div.balbar__used', { style: { width: `${usedPct}%` } }),
      h('div.balbar__pending', { style: { width: `${Math.max(0, pct - usedPct)}%`, left: `${usedPct}%` } }),
    ]));
  }

  /* --- layout ----------------------------------------------------- */

  const startHalfLabel = h('span.field__label', 'First day');
  const startHalfRow = h('label.field', [startHalfLabel, startHalfSel]);
  const endHalfRow = h('label.field', [h('span.field__label', 'Last day'), endHalfSel]);

  const quickRanges = h('div.quickrange', [
    ...[
      ['Today', 0, 0], ['Tomorrow', 1, 1], ['This Friday', null, null],
    ].map(([label, from, to]) => h('button.chip-btn', {
      type: 'button',
      onclick: () => {
        if (label === 'This Friday') {
          const t = todayISO();
          const delta = (5 - new Date(t.slice(0, 4), Number(t.slice(5, 7)) - 1, Number(t.slice(8, 10))).getDay() + 7) % 7;
          const friday = addDays(t, delta);
          startInput.value = friday;
          endInput.value = friday;
        } else {
          startInput.value = addDays(todayISO(), from);
          endInput.value = addDays(todayISO(), to);
        }
        refresh();
      },
    }, label)),
    h('button.chip-btn', {
      type: 'button',
      title: 'Monday to Friday of next week',
      onclick: () => {
        const t = todayISO();
        const jsDow = new Date(Number(t.slice(0, 4)), Number(t.slice(5, 7)) - 1, Number(t.slice(8, 10))).getDay();
        const nextMon = addDays(t, ((8 - jsDow) % 7) || 7);
        startInput.value = nextMon;
        endInput.value = addDays(nextMon, 4);
        refresh();
      },
    }, 'Next week'),
  ]);

  const body = h('div.rf', [
    h('div.rf__grid', [
      field('Adviser', adviserSel, { hint: lockedAdviser && !canManage ? 'You can only book your own leave.' : '' }),
      field('Leave type', typeSel),
      field('From', startInput),
      field('To', endInput),
      startHalfRow,
      endHalfRow,
    ]),
    quickRanges,
    field('Note', noteInput),
    balanceBox,
    verdictBox,
  ]);

  /* --- actions ------------------------------------------------------ */

  const submitBtn = h('button.btn.btn--primary', { type: 'button' }, 'Book it');

  submitBtn.addEventListener('click', async () => {
    const candidate = collect();
    const result = evaluateRequest(state, { ...candidate, id: existing?.id || candidate.id });
    if (!result.valid) {
      toast(result.blocks[0]?.message || 'That cannot be booked.', { tone: 'bad' });
      return;
    }

    if (isEdit) {
      const res = store.updateRequest(existing.id, {
        adviserId: candidate.adviserId,
        typeId: candidate.typeId,
        start: candidate.start,
        end: candidate.end,
        startHalf: candidate.startHalf,
        endHalf: candidate.endHalf,
        note: candidate.note,
      });
      if (!res.ok) { toast(res.error, { tone: 'bad' }); return; }
      toast('Changes saved', { tone: 'good', action: undoAction() });
      dialog.close();
      onDone();
      return;
    }

    const { outcome, result: outcomeResult } = store.submitRequest(candidate);
    const who = store.nameOf(candidate.adviserId).split(' ')[0];
    const when = fmtRange(candidate.start, candidate.end);

    if (outcome === 'approved') {
      toast(`Approved — ${who} is off ${when}`, { tone: 'good', action: undoAction() });
    } else if (outcome === 'waitlisted') {
      toast(`Added to the waitlist for ${when}`, {
        tone: 'warn',
        detail: 'It will approve itself automatically if the day frees up.',
        action: undoAction(),
      });
    } else if (outcome === 'pending') {
      toast(`Sent for approval — ${who}, ${when}`, { tone: 'info', action: undoAction() });
    } else {
      toast(outcomeResult.blocks[0]?.message || 'That could not be booked.', { tone: 'bad' });
      return;
    }
    dialog.close();
    onDone();
  });

  function undoAction() {
    return {
      label: 'Undo',
      onClick: () => { store.undo(); onDone(); },
    };
  }

  const footer = [];

  if (isEdit && canManage) {
    if (existing.status === STATUS.PENDING || existing.status === STATUS.WAITLISTED) {
      footer.push(h('button.btn.btn--good', {
        type: 'button',
        onclick: async () => {
          const res = store.approveRequest(existing.id);
          if (res.needsOverride) {
            const reason = await promptDialog({
              title: 'This clashes with approved leave',
              message: res.error,
              label: 'Why are you approving it anyway? (recorded in the audit trail)',
              placeholder: 'e.g. cover arranged with Team B',
              confirmLabel: 'Approve anyway',
              tone: 'danger',
            });
            if (!reason) return;
            const forced = store.approveRequest(existing.id, { overrideReason: reason });
            if (!forced.ok) { toast(forced.error, { tone: 'bad' }); return; }
            toast('Approved over the clash', { tone: 'warn', detail: 'Logged in the audit trail.', action: undoAction() });
          } else if (!res.ok) {
            toast(res.error, { tone: 'bad' });
            return;
          } else {
            toast('Approved', { tone: 'good', action: undoAction() });
          }
          dialog.close();
          onDone();
        },
      }, 'Approve'));

      footer.push(h('button.btn.btn--danger-quiet', {
        type: 'button',
        onclick: async () => {
          const note = await promptDialog({
            title: 'Reject this request',
            label: 'Reason (the adviser will see this)',
            placeholder: 'e.g. already two people off that week',
            confirmLabel: 'Reject',
            required: false,
          });
          if (note === null) return;
          store.rejectRequest(existing.id, note);
          toast('Rejected', { tone: 'info', action: undoAction() });
          dialog.close();
          onDone();
        },
      }, 'Reject'));
    }

    if (existing.status === STATUS.APPROVED) {
      footer.push(h('button.btn.btn--danger-quiet', {
        type: 'button',
        onclick: async () => {
          const yes = await confirmDialog({
            title: 'Cancel this leave?',
            message: `${store.nameOf(existing.adviserId)} · ${fmtRange(existing.start, existing.end)}`,
            detail: h('p.dialog__detail', 'Anyone waitlisted for those days will be approved automatically.'),
            confirmLabel: 'Cancel the leave',
            tone: 'danger',
          });
          if (!yes) return;
          store.cancelRequest(existing.id);
          const promoted = store.state.requests.filter((r) => r.decidedBy === 'auto (waitlist)' && r.status === STATUS.APPROVED);
          toast('Leave cancelled', {
            tone: 'info',
            detail: promoted.length ? 'Someone was promoted from the waitlist.' : '',
            action: undoAction(),
          });
          dialog.close();
          onDone();
        },
      }, 'Cancel leave'));
    }
  }

  if (isEdit && canManage) {
    footer.push(h('button.icon-btn.btn--danger-quiet', {
      type: 'button',
      title: 'Delete permanently',
      'aria-label': 'Delete permanently',
      onclick: async () => {
        const yes = await confirmDialog({
          title: 'Delete permanently?',
          message: 'This removes the record entirely. Cancelling instead keeps the history.',
          confirmLabel: 'Delete',
          tone: 'danger',
        });
        if (!yes) return;
        store.deleteRequest(existing.id);
        toast('Deleted', { tone: 'info', action: undoAction() });
        dialog.close();
        onDone();
      },
    }, icon('trash', { size: 15 })));
  }

  footer.push(h('span.spacer'));
  footer.push(h('button.btn', { type: 'button', onclick: () => dialog.close() }, 'Close'));
  if (!isEdit || canManage || existing.adviserId === store.identity.adviserId) footer.push(submitBtn);

  const dialog = modal({
    title: isEdit ? 'Leave request' : 'Book leave',
    width: 620,
    body,
    footer,
  });

  /* --- wiring ------------------------------------------------------- */

  for (const el of [adviserSel, typeSel, startInput, endInput, startHalfSel, endHalfSel]) {
    el.addEventListener('change', refresh);
    el.addEventListener('input', refresh);
  }

  // Moving the start date drags the end with it, preserving the length —
  // the behaviour every calendar app has trained people to expect.
  let lastStart = startInput.value;
  startInput.addEventListener('change', () => {
    const span = diffDays(lastStart, endInput.value);
    if (span >= 0 && startInput.value) endInput.value = addDays(startInput.value, span);
    lastStart = startInput.value;
    refresh();
  });

  if (isEdit) {
    const statusRow = h('div.rf__status', [
      badge(existing.status, statusTone(existing.status)),
      existing.decidedBy ? h('span.rf__statusmeta', `${existing.status.toLowerCase()} by ${existing.decidedBy}`) : null,
      existing.overrideReason ? h('span.rf__override', { title: existing.overrideReason }, `Override: ${existing.overrideReason}`) : null,
      existing.decisionNote ? h('span.rf__statusmeta', `"${existing.decisionNote}"`) : null,
    ]);
    body.insertBefore(statusRow, body.firstChild);
  }

  refresh();
}

export function statusTone(status) {
  return {
    [STATUS.APPROVED]: 'good',
    [STATUS.PENDING]: 'info',
    [STATUS.WAITLISTED]: 'warn',
    [STATUS.REJECTED]: 'bad',
    [STATUS.CANCELLED]: 'neutral',
  }[status] || 'neutral';
}
