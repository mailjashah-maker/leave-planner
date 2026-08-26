/**
 * adapters/sharepoint.js — shared storage in a SharePoint list, via Microsoft Graph.
 *
 * Design notes:
 *
 * - ONE list holds everything, with a RecordType column separating requests,
 *   people, holidays, blackouts and config. A single list is far less painful
 *   to provision and permission than five, and the app can create it itself.
 *
 * - Requests get real typed columns (Adviser / StartDate / EndDate / Status) so
 *   the list is still readable and reportable in SharePoint itself. Everything
 *   else rides in a JSON Payload column.
 *
 * - Saves are diffed against the last known server snapshot and sent through
 *   Graph's $batch endpoint, so editing one request is one round trip rather
 *   than one per record.
 */

import { Auth } from '../auth.js';
import { emptyState, STATUS } from '../model.js';

const GRAPH = 'https://graph.microsoft.com/v1.0';
const LIST_NAME = 'LeavePlanner';
const BATCH_LIMIT = 20;

const RECORD = {
  REQUEST: 'Request',
  PERSON: 'Person',
  HOLIDAY: 'Holiday',
  BLACKOUT: 'Blackout',
  LEAVETYPE: 'LeaveType',
  CONFIG: 'Config',
};

/** Columns the app provisions. Names are internal (no spaces) on purpose. */
const COLUMNS = [
  { name: 'RecordType', text: {} },
  { name: 'RecordKey', text: {} },
  { name: 'AdviserName', text: {} },
  { name: 'StartDate', dateTime: { format: 'dateOnly' } },
  { name: 'EndDate', dateTime: { format: 'dateOnly' } },
  { name: 'LeaveStatus', text: {} },
  { name: 'Payload', text: { allowMultipleLines: true, maxLength: 60000, textType: 'plain' } },
];

export class SharePointAdapter {
  constructor(spConfig = {}, authConfig = {}) {
    this.kind = 'sharepoint';
    this.siteUrl = spConfig.siteUrl || '';
    this.listName = spConfig.listName || LIST_NAME;
    this.auth = new Auth(authConfig);
    this.siteId = spConfig.siteId || null;
    this.listId = spConfig.listId || null;
    /** recordKey -> { itemId, hash } as last seen on the server. */
    this._snapshot = new Map();
  }

  /* ---------------- plumbing ---------------- */

  async _fetch(path, options = {}) {
    const token = await this.auth.getToken({ interactive: options.interactive !== false });
    const res = await fetch(path.startsWith('http') ? path : `${GRAPH}${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    });
    if (res.status === 204) return null;
    const text = await res.text();
    const json = text ? JSON.parse(text) : null;
    if (!res.ok) {
      const msg = json?.error?.message || `Graph request failed (${res.status})`;
      const err = new Error(msg);
      err.status = res.status;
      err.code = json?.error?.code;
      throw err;
    }
    return json;
  }

  /**
   * Send up to 20 changes per round trip.
   *
   * Graph does not promise that $batch returns responses in request order, so
   * every request carries a caller-supplied `tag` and results are matched back
   * by the batch id rather than by position.
   */
  async _batch(requests) {
    const results = [];
    for (let i = 0; i < requests.length; i += BATCH_LIMIT) {
      const slice = requests.slice(i, i + BATCH_LIMIT);
      const byId = new Map();
      const chunk = slice.map((r, idx) => {
        const id = String(idx + 1);
        byId.set(id, r);
        return {
          id,
          method: r.method,
          url: r.url,
          ...(r.body ? { body: r.body, headers: { 'Content-Type': 'application/json' } } : {}),
        };
      });
      const res = await this._fetch('/$batch', {
        method: 'POST',
        body: JSON.stringify({ requests: chunk }),
      });
      for (const r of (res?.responses || [])) {
        const original = byId.get(String(r.id));
        if (r.status >= 400) {
          console.warn('[sharepoint] batch item failed', original?.url, r.body?.error?.message || r.body);
        }
        results.push({ status: r.status, body: r.body, tag: original?.tag, request: original });
      }
    }
    return results;
  }

  /* ---------------- site & list resolution ---------------- */

  /** "https://contoso.sharepoint.com/sites/Ops" -> a Graph site id. */
  async resolveSite() {
    if (this.siteId) return this.siteId;
    if (!this.siteUrl) throw new Error('No SharePoint site URL configured.');
    let url;
    try { url = new URL(this.siteUrl); } catch { throw new Error('That does not look like a valid SharePoint site URL.'); }
    const host = url.hostname;
    const path = url.pathname.replace(/\/+$/, '');
    const target = path && path !== '/' ? `/sites/${host}:${path}` : `/sites/${host}`;
    const site = await this._fetch(target);
    this.siteId = site.id;
    return this.siteId;
  }

  async resolveList({ create = false } = {}) {
    if (this.listId) return this.listId;
    const siteId = await this.resolveSite();
    const lists = await this._fetch(`/sites/${siteId}/lists?$filter=displayName eq '${encodeURIComponent(this.listName)}'`);
    const found = lists?.value?.[0];
    if (found) {
      this.listId = found.id;
      return this.listId;
    }
    if (!create) {
      const err = new Error(`The list "${this.listName}" does not exist on that site yet.`);
      err.code = 'listMissing';
      throw err;
    }
    return this.provisionList();
  }

  /**
   * Create the list with its columns. Exposed in Settings as a button so the
   * whole SharePoint setup is one click for whoever has permission.
   */
  async provisionList() {
    const siteId = await this.resolveSite();
    const created = await this._fetch(`/sites/${siteId}/lists`, {
      method: 'POST',
      body: JSON.stringify({
        displayName: this.listName,
        description: 'Leave Planner data. Managed by the Teams app — edit through the app, not here.',
        list: { template: 'genericList' },
        columns: COLUMNS,
      }),
    });
    this.listId = created.id;
    return this.listId;
  }

  /** Does the site have what we need, and can this user see it? */
  async diagnose() {
    const out = { site: null, list: null, canWrite: false, itemCount: 0, errors: [] };
    try {
      out.site = await this.resolveSite();
    } catch (err) {
      out.errors.push(`Site: ${err.message}`);
      return out;
    }
    try {
      out.list = await this.resolveList({ create: false });
      const probe = await this._fetch(`/sites/${out.site}/lists/${out.list}/items?$top=1&$select=id`);
      out.itemCount = probe?.value?.length || 0;
      out.canWrite = true;
    } catch (err) {
      out.errors.push(`List: ${err.message}`);
      if (err.code === 'listMissing') out.needsProvision = true;
    }
    return out;
  }

  /* ---------------- encoding ---------------- */

  _encode(recordType, record) {
    const key = `${recordType}:${record.id || record.key}`;
    const fields = {
      Title: String(record.id || record.key || key).slice(0, 250),
      RecordType: recordType,
      RecordKey: key,
      Payload: JSON.stringify(record),
    };
    if (recordType === RECORD.REQUEST) {
      fields.AdviserName = record.__adviserName || '';
      fields.StartDate = record.start ? `${record.start}T00:00:00Z` : null;
      fields.EndDate = record.end ? `${record.end}T00:00:00Z` : null;
      fields.LeaveStatus = record.status || '';
    } else if (recordType === RECORD.HOLIDAY) {
      fields.StartDate = record.date ? `${record.date}T00:00:00Z` : null;
      fields.AdviserName = record.name || '';
    } else if (recordType === RECORD.BLACKOUT) {
      fields.StartDate = record.start ? `${record.start}T00:00:00Z` : null;
      fields.EndDate = record.end ? `${record.end}T00:00:00Z` : null;
      fields.AdviserName = record.name || '';
    } else if (recordType === RECORD.PERSON) {
      fields.AdviserName = record.name || '';
    }
    return { key, fields };
  }

  /**
   * Cheap change detector — avoids PATCHing rows that did not move.
   *
   * Hashes only RecordType + Payload, never the whole field bag. The typed
   * columns are all derived from Payload, and SharePoint normalises date values
   * on the way back out, so hashing them would report a phantom change on every
   * single row after each load.
   */
  _hash(recordType, payload) {
    const str = `${recordType || ''}|${payload || ''}`;
    let h = 0;
    for (let i = 0; i < str.length; i++) {
      h = ((h << 5) - h + str.charCodeAt(i)) | 0;
    }
    return `${str.length}:${h}`;
  }

  /** Flatten app state into the rows the list should contain. */
  _desiredRecords(state) {
    const nameFor = (id) => state.advisers.find((a) => a.id === id)?.name || '';
    const out = [];
    for (const r of state.requests) {
      out.push(this._encode(RECORD.REQUEST, { ...r, __adviserName: nameFor(r.adviserId) }));
    }
    for (const a of state.advisers) out.push(this._encode(RECORD.PERSON, a));
    for (const h of state.holidays) out.push(this._encode(RECORD.HOLIDAY, h));
    for (const b of state.blackouts) out.push(this._encode(RECORD.BLACKOUT, b));
    for (const t of state.leaveTypes) out.push(this._encode(RECORD.LEAVETYPE, t));
    out.push(this._encode(RECORD.CONFIG, { id: 'settings', ...state.settings }));
    // The audit trail is one row, capped — it is the only unbounded part of state.
    out.push(this._encode(RECORD.CONFIG, { id: 'audit', entries: (state.audit || []).slice(0, 120) }));
    return out;
  }

  /* ---------------- load ---------------- */

  async load() {
    const siteId = await this.resolveSite();
    const listId = await this.resolveList({ create: false });

    const items = [];
    let url = `/sites/${siteId}/lists/${listId}/items?expand=fields&$top=500`;
    let guard = 0;
    while (url && guard < 40) {
      const page = await this._fetch(url);
      items.push(...(page?.value || []));
      url = page?.['@odata.nextLink'] || null;
      guard += 1;
    }

    const state = emptyState();
    state.requests = [];
    state.advisers = [];
    state.holidays = [];
    state.blackouts = [];
    state.leaveTypes = [];
    state.audit = [];

    this._snapshot = new Map();

    for (const item of items) {
      const f = item.fields || {};
      const key = f.RecordKey || `${f.RecordType}:${f.Title}`;
      let record;
      try { record = JSON.parse(f.Payload || 'null'); } catch { record = null; }
      if (!record) continue;

      this._snapshot.set(key, { itemId: item.id, hash: this._hash(f.RecordType, f.Payload) });

      switch (f.RecordType) {
        case RECORD.REQUEST: {
          delete record.__adviserName;
          state.requests.push(record);
          break;
        }
        case RECORD.PERSON: state.advisers.push(record); break;
        case RECORD.HOLIDAY: state.holidays.push(record); break;
        case RECORD.BLACKOUT: state.blackouts.push(record); break;
        case RECORD.LEAVETYPE: state.leaveTypes.push(record); break;
        case RECORD.CONFIG: {
          if (record.id === 'settings') {
            const { id, ...settings } = record;
            state.settings = { ...state.settings, ...settings };
          } else if (record.id === 'audit') {
            state.audit = record.entries || [];
          }
          break;
        }
        default: break;
      }
    }

    // A list that exists but is empty is a valid first run, not an error.
    if (!items.length) return null;
    if (!state.leaveTypes.length) state.leaveTypes = emptyState().leaveTypes;
    return state;
  }

  /* ---------------- save ---------------- */

  async save(state) {
    const siteId = await this.resolveSite();
    const listId = await this.resolveList({ create: true });
    const base = `/sites/${siteId}/lists/${listId}/items`;

    const desired = this._desiredRecords(state);
    const desiredKeys = new Set(desired.map((d) => d.key));

    const creates = [];
    const updates = [];

    for (const { key, fields } of desired) {
      const hash = this._hash(fields.RecordType, fields.Payload);
      const known = this._snapshot.get(key);
      if (!known) {
        creates.push({ key, fields, hash });
      } else if (known.hash !== hash) {
        updates.push({ key, fields, hash, itemId: known.itemId });
      }
    }

    const deletes = [];
    for (const [key, known] of this._snapshot) {
      if (!desiredKeys.has(key)) deletes.push({ key, itemId: known.itemId });
    }

    if (!creates.length && !updates.length && !deletes.length) return;

    // Deletes first, then updates, then creates — so a rename that frees a key
    // cannot collide with the row that is about to claim it.
    const requests = [
      ...deletes.map((d) => ({ method: 'DELETE', url: `${base}/${d.itemId}`, tag: { op: 'delete', key: d.key } })),
      ...updates.map((u) => ({ method: 'PATCH', url: `${base}/${u.itemId}/fields`, body: u.fields, tag: { op: 'update', key: u.key, hash: u.hash, itemId: u.itemId } })),
      ...creates.map((c) => ({ method: 'POST', url: base, body: { fields: c.fields }, tag: { op: 'create', key: c.key, hash: c.hash } })),
    ];

    const results = await this._batch(requests);

    // Reconcile the snapshot against what actually succeeded. Anything that
    // failed is deliberately left out, so the next save retries it.
    for (const res of results) {
      const tag = res.tag;
      if (!tag) continue;
      const failed = res.status >= 400;
      if (tag.op === 'delete') {
        // A 404 means it was already gone, which is the outcome we wanted.
        if (!failed || res.status === 404) this._snapshot.delete(tag.key);
      } else if (tag.op === 'update') {
        if (!failed) this._snapshot.set(tag.key, { itemId: tag.itemId, hash: tag.hash });
      } else if (tag.op === 'create') {
        const itemId = res.body?.id;
        if (!failed && itemId) this._snapshot.set(tag.key, { itemId, hash: tag.hash });
      }
    }

    const failures = results.filter((r) => r.status >= 400 && !(r.tag?.op === 'delete' && r.status === 404));
    if (failures.length) {
      const first = failures[0].body?.error?.message || `HTTP ${failures[0].status}`;
      throw new Error(`${failures.length} of ${requests.length} changes did not save (${first}). They will be retried.`);
    }
  }

  /** Who is signed in, for role resolution. */
  async me() {
    const profile = await this._fetch('/me?$select=displayName,mail,userPrincipalName,id');
    return {
      name: profile.displayName || '',
      email: profile.mail || profile.userPrincipalName || '',
      upn: (profile.userPrincipalName || profile.mail || '').toLowerCase(),
      id: profile.id,
    };
  }

  /**
   * Pull the members of the Team's group so the roster does not have to be
   * typed in by hand. Requires the site to be a group-connected team site.
   */
  async suggestPeopleFromSite() {
    const siteId = await this.resolveSite();
    const site = await this._fetch(`/sites/${siteId}?$select=id,displayName,name`);
    // Group-connected sites expose their group through the drive owner.
    const groups = await this._fetch(`/groups?$filter=displayName eq '${encodeURIComponent(site.displayName)}'&$select=id,displayName`)
      .catch(() => null);
    const groupId = groups?.value?.[0]?.id;
    if (!groupId) return [];
    const members = await this._fetch(`/groups/${groupId}/members?$select=displayName,mail,userPrincipalName&$top=100`);
    return (members?.value || [])
      .filter((m) => m.displayName)
      .map((m) => ({
        name: m.displayName,
        email: m.mail || m.userPrincipalName || '',
        upn: (m.userPrincipalName || m.mail || '').toLowerCase(),
      }));
  }
}

export { RECORD, LIST_NAME };
