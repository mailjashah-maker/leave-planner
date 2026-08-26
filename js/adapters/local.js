/**
 * adapters/local.js — browser-local storage.
 *
 * Used on its own for single-user mode, and as the offline cache behind the
 * SharePoint adapter so a dropped connection shows the last known calendar
 * instead of an empty grid.
 */

export class LocalAdapter {
  constructor(key = 'leaveplanner.state') {
    this.kind = 'local';
    this.key = key;
  }

  async load() {
    try {
      const raw = localStorage.getItem(this.key);
      return raw ? JSON.parse(raw) : null;
    } catch (err) {
      console.warn('[local] could not read saved state', err);
      return null;
    }
  }

  async save(state) {
    try {
      localStorage.setItem(this.key, JSON.stringify(state));
    } catch (err) {
      // Quota exceeded, or storage blocked in a private window. Shed the audit
      // trail first — it is the only part that grows without bound.
      if (state.audit?.length > 50) {
        const trimmed = { ...state, audit: state.audit.slice(0, 50) };
        try {
          localStorage.setItem(this.key, JSON.stringify(trimmed));
          return;
        } catch { /* fall through to the throw below */ }
      }
      throw new Error('Could not save locally — browser storage is full or blocked.');
    }
  }

  async clear() {
    try { localStorage.removeItem(this.key); } catch { /* ignore */ }
  }
}
