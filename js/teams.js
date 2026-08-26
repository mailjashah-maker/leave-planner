/**
 * teams.js — Microsoft Teams host integration.
 *
 * Everything here degrades. Open the same URL in a plain browser and the app
 * works identically, minus the theme sync and deep links. That is deliberate:
 * it makes the thing testable without sideloading, and it means a CDN blocked
 * by a corporate proxy costs you a theme, not the app.
 */

const SDK_URL = 'https://res.cdn.office.net/teams-js/2.24.0/js/MicrosoftTeams.min.js';

export const teams = {
  available: false,
  context: null,
  theme: 'default',
  _themeSubs: new Set(),
};

function loadScript(src, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = src;
    el.async = true;
    const timer = setTimeout(() => reject(new Error('Teams SDK timed out')), timeoutMs);
    el.onload = () => { clearTimeout(timer); resolve(); };
    el.onerror = () => { clearTimeout(timer); reject(new Error('Teams SDK failed to load')); };
    document.head.appendChild(el);
  });
}

/** True when the page is framed by a Teams/Office host. */
function looksLikeTeams() {
  try {
    if (window.self === window.top) return false;
  } catch {
    return true; // cross-origin parent — almost certainly a host
  }
  const ref = document.referrer || '';
  const qs = new URLSearchParams(location.search);
  return /teams\.microsoft\.|office\.com|officeapps\.|sharepoint\.com|outlook\.office/.test(ref)
    || qs.has('inTeams') || qs.has('frameContext');
}

export async function initTeams() {
  if (!looksLikeTeams()) return { available: false, reason: 'not-framed' };

  try {
    await loadScript(SDK_URL);
  } catch (err) {
    console.warn('[teams]', err.message, '— running standalone');
    return { available: false, reason: 'sdk-unavailable' };
  }

  const sdk = globalThis.microsoftTeams;
  if (!sdk?.app) return { available: false, reason: 'sdk-shape' };

  try {
    await sdk.app.initialize();
    const context = await sdk.app.getContext();
    teams.available = true;
    teams.context = context;
    teams.theme = context?.app?.theme || 'default';

    sdk.app.registerOnThemeChangeHandler((theme) => {
      teams.theme = theme;
      for (const fn of teams._themeSubs) fn(theme);
    });

    // Tell the host we rendered, otherwise the tab shows a spinner forever.
    sdk.app.notifySuccess();
    return { available: true, context };
  } catch (err) {
    console.warn('[teams] initialize failed', err);
    return { available: false, reason: err.message };
  }
}

export function onThemeChange(fn) {
  teams._themeSubs.add(fn);
  return () => teams._themeSubs.delete(fn);
}

/** Who Teams says is looking at the tab. Not a security claim — a convenience. */
export function identityFromContext() {
  const u = teams.context?.user;
  if (!u) return null;
  return {
    name: u.displayName || u.userPrincipalName || '',
    email: u.userPrincipalName || '',
    upn: String(u.userPrincipalName || '').toLowerCase(),
    oid: u.id || '',
    tenantId: u.tenant?.id || '',
  };
}

/** The team/channel the tab is pinned in, used to name the default site. */
export function channelInfo() {
  const c = teams.context;
  if (!c) return null;
  return {
    teamName: c.team?.displayName || '',
    channelName: c.channel?.displayName || '',
    groupId: c.team?.groupId || '',
    siteUrl: c.sharePointSite?.teamSiteUrl || '',
  };
}

/** Deep-link back into this tab at a given date — used by the share button. */
export function deepLinkTo(params = {}) {
  const c = teams.context;
  const qs = new URLSearchParams(params).toString();
  if (!c?.page?.id || !c?.app?.host) return `${location.origin}${location.pathname}?${qs}`;
  const entityId = encodeURIComponent(c.page.id);
  const appId = encodeURIComponent(c.app.appId?.appIdAsString || c.app.appId || '');
  const sub = encodeURIComponent(JSON.stringify({ subEntityId: qs }));
  return `https://teams.microsoft.com/l/entity/${appId}/${entityId}?context=${sub}`;
}

/** Ask Teams to open a share dialog, falling back to the clipboard. */
export async function shareLink(url, title = 'Leave planner') {
  const sdk = globalThis.microsoftTeams;
  if (teams.available && sdk?.sharing?.shareWebContent) {
    try {
      await sdk.sharing.shareWebContent({ content: [{ type: 'URL', url, message: title, preview: true }] });
      return { ok: true, via: 'teams' };
    } catch { /* fall through */ }
  }
  try {
    await navigator.clipboard.writeText(url);
    return { ok: true, via: 'clipboard' };
  } catch {
    return { ok: false, url };
  }
}

/** A tab opened from a deep link carries the target date in its subEntityId. */
export function subEntityParams() {
  const raw = teams.context?.page?.subPageId || teams.context?.page?.subEntityId;
  if (!raw) return null;
  try { return new URLSearchParams(raw); } catch { return null; }
}
