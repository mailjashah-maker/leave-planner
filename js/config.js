/**
 * config.js — deployment settings, kept apart from leave data.
 *
 * Defaults live here so a fresh clone runs with no setup. Whatever a manager
 * enters in Settings is stored in this browser and wins over the defaults, so
 * the connection can be configured without a redeploy.
 *
 * Nothing secret belongs in this file. A client ID is a public identifier, not
 * a credential — the PKCE flow in auth.js is what makes that safe.
 */

const KEY = 'leaveplanner.config';

export const DEFAULT_CONFIG = {
  // 'local' | 'sharepoint'
  storage: 'local',

  orgName: 'Adviser Leave Planner',

  sharePoint: {
    siteUrl: '',
    listName: 'LeavePlanner',
  },

  auth: {
    clientId: '',
    tenantId: 'organizations',
  },

  /**
   * Fallback managers, by email, for before anyone is marked as a manager on
   * the People tab. Handy for a first deployment.
   */
  managers: [],

  localKey: 'leaveplanner.state',
};

function deepMerge(base, override) {
  const out = { ...base };
  for (const [key, value] of Object.entries(override || {})) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      out[key] = deepMerge(base[key] || {}, value);
    } else if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

export function loadConfig() {
  let stored = {};
  try {
    stored = JSON.parse(localStorage.getItem(KEY) || '{}');
  } catch { stored = {}; }

  const merged = deepMerge(DEFAULT_CONFIG, stored);

  // URL overrides, so a deep link can force local mode for a demo.
  const qs = new URLSearchParams(location.search);
  if (qs.get('storage')) merged.storage = qs.get('storage');
  if (qs.get('site')) merged.sharePoint.siteUrl = qs.get('site');

  // Never claim SharePoint mode without the two things it cannot work without.
  if (merged.storage === 'sharepoint' && (!merged.sharePoint.siteUrl || !merged.auth.clientId)) {
    merged.storage = 'local';
    merged.degraded = 'SharePoint is selected but not fully configured, so the app fell back to local storage.';
  }

  return merged;
}

export function saveConfig(next) {
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    console.warn('[config] could not persist settings');
  }
  return next;
}

export function resetConfig() {
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
}
