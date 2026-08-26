/**
 * store.js — one state object, one place that changes it.
 *
 * Views never mutate state directly; they call an action, the action runs the
 * rules, writes an audit row, persists through whichever adapter is active and
 * notifies subscribers. That single path is what makes undo, the audit trail
 * and the SharePoint sync all work without each view having to think about them.
 */

import {
  emptyState, migrate, makeRequest, makeAdviser, makeHoliday, makeBlackout,
  makeAudit, sampleState, STATUS, ROLE, LIVE_STATUSES, initialsOf, ADVISER_COLORS,
} from './model.js';
import { evaluateRequest, findPromotable, balanceFor } from './rules.js';
import { todayISO, nowStamp } from './dates.js';
import { LocalAdapter } from './adapters/local.js';
import { SharePointAdapter } from './adapters/sharepoint.js';

const UNDO_LIMIT = 25;

function clone(obj) {
  return (globalThis.structuredClone ? structuredClone(obj) : JSON.parse(JSON.stringify(obj)));
}

class Store {
  constructor() {
    this.state = emptyState();
    this.adapter = null;
    this.identity = { name: 'You', email: '', upn: '', adviserId: null, role: ROLE.MANAGER, resolved: false };
    this.status = { mode: 'local', online: true, syncing: false, lastSync: null, error: null };
    this._subs = new Set();
    this._undo = [];
    this._redo = [];
    this._saveTimer = null;
    this._pollTimer = null;
  }

  /* ---------------- reactivity ---------------- */

  subscribe(fn) {
    this._subs.add(fn);
    return () => this._subs.delete(fn);
  }

  notify(reason = 'change') {
    for (const fn of this._subs) {
      try { fn(this.state, reason); } catch (err) { console.error('[store] subscriber failed', err); }
    }
  }

  /* ---------------- lifecycle ---------------- */

  async init(config = {}) {
    this.config = config;
    const wantSharePoint = config.storage === 'sharepoint' && config.sharePoint?.siteUrl;
    this.adapter = wantSharePoint
      ? new SharePointAdapter(config.sharePoint, config.auth)
      : new LocalAdapter(config.localKey || 'leaveplanner.state');
    this.status.mode = this.adapter.kind;

    try {
      const raw = await this.adapter.load();
      this.state = raw ? migrate(raw) : this._firstRun();
      this.status.online = true;
      this.status.lastSync = nowStamp();
    } catch (err) {
      console.error('[store] load failed', err);
      this.status.error = err.message || String(err);
      this.status.online = false;
      // Fall back to whatever is cached locally rather than showing an empty grid.
      const cached = new LocalAdapter(config.localKey || 'leaveplanner.state');
      const raw = await cached.load().catch(() => null);
      this.state = raw ? migrate(raw) : this._firstRun();
    }

    this._autoPromoteOnLoad();
    this.notify('load');
    if (this.adapter.kind === 'sharepoint') this.startPolling();
    return this.state;
  }

  _firstRun() {
    // A blank grid teaches nothing. Seed a small sample the user can clear in
    // one click from Settings.
    const seeded = sampleState();
    seeded.settings.orgName = this.config?.orgName || seeded.settings.orgName;
    return seeded;
  }

  /** Promote anything that became eligible while nobody was looking. */
  _autoPromoteOnLoad() {
    if (!this.state.settings.waitlistEnabled) return;
    const promotable = findPromotable(this.state);
    if (!promotable.length) return;
    for (const req of promotable) {
      const target = this.state.requests.find((r) => r.id === req.id);
      if (!target) continue;
      target.status = STATUS.APPROVED;
      target.decidedAt = nowStamp();
      target.decidedBy = 'auto (waitlist)';
      this.state.audit.unshift(makeAudit('auto-promote', `${this.nameOf(target.adviserId)} promoted from the waitlist`, 'system'));
    }
    this._persist();
  }

  /* ---------------- identity & roles ---------------- */

  setIdentity(partial) {
    const upn = String(partial.upn || partial.email || '').toLowerCase();
    const match = this.state.advisers.find((a) => a.upn && a.upn === upn);
    this.identity = {
      ...this.identity,
      ...partial,
      upn,
      adviserId: match ? match.id : null,
      resolved: true,
    };
    this.identity.role = this._resolveRole(match);
    this.notify('identity');
  }

  _resolveRole(match) {
    // Local mode is a single-person tool — that person runs it.
    if (this.adapter?.kind === 'local') return ROLE.MANAGER;
    const anyManagerDefined = this.state.advisers.some((a) => a.role === ROLE.MANAGER)
      || (this.config?.managers || []).length > 0;
    // Bootstrap: before anyone is named as a manager, whoever opens it can set up.
    if (!anyManagerDefined) return ROLE.MANAGER;
    const configured = (this.config?.managers || []).map((m) => String(m).toLowerCase());
    if (configured.includes(this.identity.upn)) return ROLE.MANAGER;
    return match?.role === ROLE.MANAGER ? ROLE.MANAGER : ROLE.ADVISER;
  }

  get isManager() {
    return this.identity.role === ROLE.MANAGER;
  }

  /** The adviser record for whoever is signed in, if we could match one. */
  get me() {
    return this.state.advisers.find((a) => a.id === this.identity.adviserId) || null;
  }

  nameOf(adviserId) {
    return this.state.advisers.find((a) => a.id === adviserId)?.name || 'Unknown';
  }

  typeOf(typeId) {
    return this.state.leaveTypes.find((t) => t.id === typeId) || null;
  }

  /* ---------------- committing changes ---------------- */

  /**
   * The only way state changes. `mutator` gets a draft it may edit in place.
   * Anything it returns is ignored — edit the draft.
   */
  commit(mutator, { action = 'change', detail = '', undoable = true, silent = false } = {}) {
    const before = clone(this.state);
    const draft = clone(this.state);
    mutator(draft);
    if (action !== 'audit-noise') {
      draft.audit = draft.audit || [];
      draft.audit.unshift(makeAudit(action, detail, this.identity.name || 'You'));
      if (draft.audit.length > 500) draft.audit.length = 500;
    }
    if (undoable) {
      this._undo.push({ state: before, label: detail || action });
      if (this._undo.length > UNDO_LIMIT) this._undo.shift();
      this._redo.length = 0;
    }
    this.state = draft;
    this._persist();
    if (!silent) this.notify(action);
    return draft;
  }

  canUndo() { return this._undo.length > 0; }
  lastUndoLabel() { return this._undo[this._undo.length - 1]?.label || ''; }

  undo() {
    const entry = this._undo.pop();
    if (!entry) return false;
    this._redo.push({ state: clone(this.state), label: entry.label });
    this.state = entry.state;
    this._persist();
    this.notify('undo');
    return true;
  }

  redo() {
    const entry = this._redo.pop();
    if (!entry) return false;
    this._undo.push({ state: clone(this.state), label: entry.label });
    this.state = entry.state;
    this._persist();
    this.notify('redo');
    return true;
  }

  /** Debounced write-behind so a burst of edits is one round trip. */
  _persist() {
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this.flush(), 350);
  }

  async flush() {
    clearTimeout(this._saveTimer);
    if (!this.adapter) return;
    this.status.syncing = true;
    this.notify('sync-start');
    try {
      await this.adapter.save(this.state);
      this.status.online = true;
      this.status.error = null;
      this.status.lastSync = nowStamp();
    } catch (err) {
      console.error('[store] save failed', err);
      this.status.online = false;
      this.status.error = err.message || String(err);
    } finally {
      this.status.syncing = false;
      this.notify('sync-end');
    }
  }

  /* ---------------- background sync (SharePoint only) ---------------- */

  startPolling(intervalMs = 60000) {
    this.stopPolling();
    this._pollTimer = setInterval(() => this.refresh({ quiet: true }), intervalMs);
    // Coming back to the tab is the moment stale data is most obvious.
    this._onFocus = () => this.refresh({ quiet: true });
    globalThis.addEventListener?.('focus', this._onFocus);
  }

  stopPolling() {
    clearInterval(this._pollTimer);
    if (this._onFocus) globalThis.removeEventListener?.('focus', this._onFocus);
  }

  /** Pull the shared copy and adopt it if it moved on without us. */
  async refresh({ quiet = false } = {}) {
    if (!this.adapter || this.status.syncing) return;
    try {
      this.status.syncing = true;
      if (!quiet) this.notify('sync-start');
      const raw = await this.adapter.load({ force: true });
      if (raw) {
        const incoming = migrate(raw);
        if (JSON.stringify(incoming) !== JSON.stringify(this.state)) {
          this.state = incoming;
          this.notify('remote-change');
        }
      }
      this.status.online = true;
      this.status.error = null;
      this.status.lastSync = nowStamp();
    } catch (err) {
      this.status.online = false;
      this.status.error = err.message || String(err);
    } finally {
      this.status.syncing = false;
      if (!quiet) this.notify('sync-end');
    }
  }

  /* ================================================================
   * Actions — the domain verbs
   * ================================================================ */

  /**
   * Submit a request and let the rules decide what happens to it.
   * Returns { request, result, outcome } so the caller can explain itself.
   */
  submitRequest(partial) {
    const req = makeRequest({
      ...partial,
      createdBy: this.identity.name || 'You',
    });
    const result = evaluateRequest(this.state, req);

    if (!result.valid) return { request: req, result, outcome: 'rejected' };

    let outcome;
    if (result.verdict === 'approve') {
      req.status = STATUS.APPROVED;
      req.decidedAt = nowStamp();
      req.decidedBy = this.state.settings.autoApprove ? 'auto' : (this.identity.name || 'You');
      outcome = 'approved';
    } else if (result.verdict === 'waitlist') {
      req.status = STATUS.WAITLISTED;
      req.waitlistFor = result.clashDays[0]?.date || null;
      outcome = 'waitlisted';
    } else {
      req.status = STATUS.PENDING;
      outcome = 'pending';
    }

    const label = `${this.nameOf(req.adviserId)} · ${req.start}${req.end !== req.start ? ` to ${req.end}` : ''}`;
    this.commit((draft) => { draft.requests.push(req); }, {
      action: `request-${outcome}`,
      detail: `${outcome === 'approved' ? 'Approved' : outcome === 'waitlisted' ? 'Waitlisted' : 'Submitted'}: ${label}`,
    });
    return { request: req, result, outcome };
  }

  updateRequest(id, patch) {
    const existing = this.state.requests.find((r) => r.id === id);
    if (!existing) return { ok: false, error: 'That request no longer exists.' };
    const candidate = { ...existing, ...patch };
    const result = evaluateRequest(this.state, candidate);
    if (!result.valid) return { ok: false, error: result.blocks[0]?.message || 'That change is not allowed.', result };
    this.commit((draft) => {
      const target = draft.requests.find((r) => r.id === id);
      Object.assign(target, patch);
    }, { action: 'request-edit', detail: `Edited ${this.nameOf(candidate.adviserId)} · ${candidate.start}` });
    return { ok: true, result };
  }

  /**
   * Approve a request. Re-runs the rules first — the state may have moved since
   * the button was drawn, and this is exactly where a double-booking would slip
   * in. Approving over a live clash requires an explicit reason, which is logged.
   */
  approveRequest(id, { overrideReason = '', note = '' } = {}) {
    const req = this.state.requests.find((r) => r.id === id);
    if (!req) return { ok: false, error: 'That request no longer exists.' };
    const result = evaluateRequest(this.state, req);

    const hardBlocks = result.blocks.filter((b) => b.code !== 'capacity');
    if (hardBlocks.length) return { ok: false, error: hardBlocks[0].message, result };

    if (result.clashDays.length && !overrideReason) {
      return { ok: false, needsOverride: true, result, error: result.blocks.find((b) => b.code === 'capacity')?.message };
    }

    this.commit((draft) => {
      const target = draft.requests.find((r) => r.id === id);
      target.status = STATUS.APPROVED;
      target.decidedAt = nowStamp();
      target.decidedBy = this.identity.name || 'You';
      target.decisionNote = note;
      target.overrideReason = overrideReason;
      target.waitlistFor = null;
    }, {
      action: overrideReason ? 'approve-override' : 'approve',
      detail: overrideReason
        ? `Approved OVER a clash: ${this.nameOf(req.adviserId)} · ${req.start} — "${overrideReason}"`
        : `Approved ${this.nameOf(req.adviserId)} · ${req.start}`,
    });
    return { ok: true, result, overridden: Boolean(overrideReason) };
  }

  rejectRequest(id, note = '') {
    const req = this.state.requests.find((r) => r.id === id);
    if (!req) return { ok: false, error: 'That request no longer exists.' };
    this.commit((draft) => {
      const target = draft.requests.find((r) => r.id === id);
      target.status = STATUS.REJECTED;
      target.decidedAt = nowStamp();
      target.decidedBy = this.identity.name || 'You';
      target.decisionNote = note;
    }, { action: 'reject', detail: `Rejected ${this.nameOf(req.adviserId)} · ${req.start}${note ? ` — ${note}` : ''}` });
    this.runWaitlist();
    return { ok: true };
  }

  cancelRequest(id, note = '') {
    const req = this.state.requests.find((r) => r.id === id);
    if (!req) return { ok: false, error: 'That request no longer exists.' };
    this.commit((draft) => {
      const target = draft.requests.find((r) => r.id === id);
      target.status = STATUS.CANCELLED;
      target.decidedAt = nowStamp();
      target.decidedBy = this.identity.name || 'You';
      target.decisionNote = note;
    }, { action: 'cancel', detail: `Cancelled ${this.nameOf(req.adviserId)} · ${req.start}` });
    this.runWaitlist();
    return { ok: true };
  }

  deleteRequest(id) {
    const req = this.state.requests.find((r) => r.id === id);
    if (!req) return { ok: false };
    this.commit((draft) => {
      draft.requests = draft.requests.filter((r) => r.id !== id);
    }, { action: 'delete', detail: `Deleted ${this.nameOf(req.adviserId)} · ${req.start}` });
    this.runWaitlist();
    return { ok: true };
  }

  /**
   * Called after anything frees up a day. Promotes waitlisted requests in
   * submission order, re-checking between each one.
   */
  runWaitlist() {
    if (!this.state.settings.waitlistEnabled) return [];
    const promotable = findPromotable(this.state);
    if (!promotable.length) return [];
    this.commit((draft) => {
      for (const req of promotable) {
        const target = draft.requests.find((r) => r.id === req.id);
        if (!target) continue;
        target.status = STATUS.APPROVED;
        target.decidedAt = nowStamp();
        target.decidedBy = 'auto (waitlist)';
        target.waitlistFor = null;
      }
    }, {
      action: 'auto-promote',
      detail: promotable.map((r) => `${this.nameOf(r.adviserId)} · ${r.start}`).join('; ') + ' promoted from the waitlist',
      undoable: false,
    });
    return promotable;
  }

  /* ---------------- people ---------------- */

  addAdviser(partial) {
    const adviser = makeAdviser(partial, this.state.advisers.length);
    this.commit((draft) => { draft.advisers.push(adviser); },
      { action: 'adviser-add', detail: `Added ${adviser.name}` });
    return adviser;
  }

  updateAdviser(id, patch) {
    this.commit((draft) => {
      const target = draft.advisers.find((a) => a.id === id);
      if (!target) return;
      Object.assign(target, patch);
      if (patch.name && !patch.initials) target.initials = initialsOf(patch.name);
      if (patch.email && !patch.upn) target.upn = String(patch.email).toLowerCase();
    }, { action: 'adviser-edit', detail: `Updated ${patch.name || this.nameOf(id)}` });
  }

  /** Archiving keeps the history; deleting would orphan every past request. */
  archiveAdviser(id) {
    this.commit((draft) => {
      const target = draft.advisers.find((a) => a.id === id);
      if (target) target.active = false;
    }, { action: 'adviser-archive', detail: `Archived ${this.nameOf(id)}` });
  }

  removeAdviser(id) {
    const name = this.nameOf(id);
    this.commit((draft) => {
      draft.advisers = draft.advisers.filter((a) => a.id !== id);
      draft.requests = draft.requests.filter((r) => r.adviserId !== id);
    }, { action: 'adviser-remove', detail: `Removed ${name} and all their leave` });
  }

  /* ---------------- calendar setup ---------------- */

  addHoliday(partial) {
    const holiday = makeHoliday(partial);
    this.commit((draft) => { draft.holidays.push(holiday); },
      { action: 'holiday-add', detail: `${holiday.name} on ${holiday.date}` });
    return holiday;
  }

  removeHoliday(id) {
    this.commit((draft) => { draft.holidays = draft.holidays.filter((h) => h.id !== id); },
      { action: 'holiday-remove', detail: 'Removed a public holiday' });
  }

  addBlackout(partial) {
    const blackout = makeBlackout(partial);
    this.commit((draft) => { draft.blackouts.push(blackout); },
      { action: 'blackout-add', detail: `${blackout.name}: ${blackout.start} to ${blackout.end}` });
    return blackout;
  }

  removeBlackout(id) {
    this.commit((draft) => { draft.blackouts = draft.blackouts.filter((b) => b.id !== id); },
      { action: 'blackout-remove', detail: 'Removed a blackout period' });
  }

  updateSettings(patch) {
    this.commit((draft) => { Object.assign(draft.settings, patch); },
      { action: 'settings', detail: Object.keys(patch).join(', ') });
  }

  upsertLeaveType(type) {
    this.commit((draft) => {
      const idx = draft.leaveTypes.findIndex((t) => t.id === type.id);
      if (idx >= 0) draft.leaveTypes[idx] = { ...draft.leaveTypes[idx], ...type };
      else draft.leaveTypes.push({ ...type, id: type.id || `lt_${Date.now()}` });
    }, { action: 'leave-type', detail: type.name || 'Leave type updated' });
  }

  removeLeaveType(id) {
    if (this.state.requests.some((r) => r.typeId === id && LIVE_STATUSES.includes(r.status))) {
      return { ok: false, error: 'That leave type is still in use by live requests.' };
    }
    this.commit((draft) => { draft.leaveTypes = draft.leaveTypes.filter((t) => t.id !== id); },
      { action: 'leave-type-remove', detail: 'Removed a leave type' });
    return { ok: true };
  }

  /* ---------------- bulk / data ---------------- */

  replaceState(next, label = 'Imported data') {
    this.commit((draft) => {
      const migrated = migrate(next);
      draft.settings = migrated.settings;
      draft.advisers = migrated.advisers;
      draft.leaveTypes = migrated.leaveTypes;
      draft.holidays = migrated.holidays;
      draft.blackouts = migrated.blackouts;
      draft.requests = migrated.requests;
    }, { action: 'import', detail: label });
  }

  clearAll({ keepPeople = true } = {}) {
    this.commit((draft) => {
      draft.requests = [];
      if (!keepPeople) draft.advisers = [];
      draft.audit = [];
    }, { action: 'clear', detail: keepPeople ? 'Cleared all leave' : 'Cleared everything' });
  }

  balance(adviserId, onISO = todayISO()) {
    return balanceFor(this.state, adviserId, onISO);
  }

  /** Sorted view of advisers: active first, then alphabetical. */
  advisersSorted({ includeArchived = false } = {}) {
    return this.state.advisers
      .filter((a) => includeArchived || a.active)
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  nextColor() {
    return ADVISER_COLORS[this.state.advisers.length % ADVISER_COLORS.length];
  }
}

export const store = new Store();
export default store;
