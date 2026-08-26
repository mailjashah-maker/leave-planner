/**
 * auth.js — Microsoft Entra ID sign-in, no external library.
 *
 * Why hand-rolled instead of MSAL: this runs inside a Teams tab on corporate
 * networks where CDNs are often blocked, and Teams nests the app in a
 * cross-origin iframe where browsers partition storage — so the popup that does
 * the sign-in cannot hand tokens to the app through localStorage. Both problems
 * disappear with a ~200-line OAuth2 authorization-code + PKCE flow that passes
 * tokens back through the Teams SDK's own channel.
 *
 * Requires an app registration whose redirect URI is registered as type "SPA"
 * (that is what enables CORS on the token endpoint and refresh tokens).
 * docs/SHAREPOINT-SETUP.md walks through it.
 */

const STORAGE_KEY = 'leaveplanner.tokens';
const VERIFIER_KEY = 'leaveplanner.pkce';

const GRAPH_SCOPES = [
  'https://graph.microsoft.com/Sites.ReadWrite.All',
  'https://graph.microsoft.com/User.Read',
  'offline_access',
  'openid',
  'profile',
];

/* ------------------------------------------------------------------ *
 * PKCE primitives
 * ------------------------------------------------------------------ */

function base64url(bytes) {
  let str = '';
  const arr = new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) str += String.fromCharCode(arr[i]);
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomVerifier(length = 64) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return base64url(bytes).slice(0, 128);
}

async function challengeFor(verifier) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64url(digest);
}

/* ------------------------------------------------------------------ *
 * Token cache
 * ------------------------------------------------------------------ */

function readCache() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

function writeCache(tokens) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(tokens)); } catch { /* private mode */ }
}

function clearCache() {
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
}

/** Decode the id_token payload for a display name, without verifying it —
 *  this is only ever used for a label in the UI, never for a trust decision. */
function readIdToken(idToken) {
  try {
    const payload = idToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(decodeURIComponent(escape(atob(payload))));
  } catch { return {}; }
}

/* ------------------------------------------------------------------ *
 * Auth
 * ------------------------------------------------------------------ */

export class Auth {
  constructor(config = {}) {
    this.tenantId = config.tenantId || 'organizations';
    this.clientId = config.clientId || '';
    this.redirectUri = config.redirectUri || `${location.origin}${location.pathname.replace(/\/[^/]*$/, '/')}auth-end.html`;
    this.scopes = config.scopes || GRAPH_SCOPES;
    this.tokens = readCache();
    this._inflight = null;
  }

  get configured() {
    return Boolean(this.clientId);
  }

  get authority() {
    return `https://login.microsoftonline.com/${this.tenantId}`;
  }

  get account() {
    if (!this.tokens?.idToken) return null;
    const claims = readIdToken(this.tokens.idToken);
    return {
      name: claims.name || claims.preferred_username || '',
      upn: (claims.preferred_username || claims.upn || claims.email || '').toLowerCase(),
      oid: claims.oid || '',
      tid: claims.tid || '',
    };
  }

  isSignedIn() {
    return Boolean(this.tokens?.refreshToken || this.validAccessToken());
  }

  validAccessToken() {
    if (!this.tokens?.accessToken) return null;
    // 2-minute skew so a request never leaves with a token about to expire.
    if (Date.now() > (this.tokens.expiresAt || 0) - 120000) return null;
    return this.tokens.accessToken;
  }

  /**
   * The one method callers use. Returns a valid access token, refreshing or
   * prompting as needed. Concurrent calls share a single in-flight refresh.
   */
  async getToken({ interactive = true } = {}) {
    if (!this.configured) throw new Error('No client ID configured — set it in Settings.');
    const cached = this.validAccessToken();
    if (cached) return cached;

    if (this._inflight) return this._inflight;
    this._inflight = (async () => {
      if (this.tokens?.refreshToken) {
        try {
          return await this._refresh();
        } catch (err) {
          console.warn('[auth] silent refresh failed, falling back to prompt', err);
          clearCache();
          this.tokens = null;
        }
      }
      if (!interactive) throw new Error('Sign-in required.');
      return this._interactive();
    })().finally(() => { this._inflight = null; });

    return this._inflight;
  }

  async _refresh() {
    const body = new URLSearchParams({
      client_id: this.clientId,
      grant_type: 'refresh_token',
      refresh_token: this.tokens.refreshToken,
      scope: this.scopes.join(' '),
    });
    const res = await fetch(`${this.authority}/oauth2/v2.0/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (!res.ok) throw new Error(`Token refresh failed (${res.status})`);
    const json = await res.json();
    this._store(json);
    return this.tokens.accessToken;
  }

  _store(json) {
    this.tokens = {
      accessToken: json.access_token,
      refreshToken: json.refresh_token || this.tokens?.refreshToken || '',
      idToken: json.id_token || this.tokens?.idToken || '',
      expiresAt: Date.now() + (Number(json.expires_in || 3600) * 1000),
    };
    writeCache(this.tokens);
  }

  /** Adopt tokens handed back by the sign-in popup. */
  adopt(payload) {
    if (!payload) return;
    this.tokens = {
      accessToken: payload.accessToken,
      refreshToken: payload.refreshToken || '',
      idToken: payload.idToken || '',
      expiresAt: payload.expiresAt || (Date.now() + 3300000),
    };
    writeCache(this.tokens);
  }

  signOut() {
    clearCache();
    this.tokens = null;
  }

  /* ------------------ interactive sign-in ------------------ */

  async _interactive() {
    const inTeams = Boolean(globalThis.microsoftTeams?.authentication);
    const startUrl = new URL('auth-start.html', new URL('.', location.href)).href;
    const params = new URLSearchParams({
      clientId: this.clientId,
      tenantId: this.tenantId,
      redirectUri: this.redirectUri,
      scopes: this.scopes.join(' '),
    });
    const url = `${startUrl}?${params}`;

    const payload = inTeams
      ? await this._teamsPopup(url)
      : await this._browserPopup(url);

    this.adopt(payload);
    if (!this.tokens?.accessToken) throw new Error('Sign-in did not return a token.');
    return this.tokens.accessToken;
  }

  _teamsPopup(url) {
    return new Promise((resolve, reject) => {
      globalThis.microsoftTeams.authentication.authenticate({
        url,
        width: 600,
        height: 640,
        successCallback: (result) => {
          try { resolve(JSON.parse(result)); } catch { reject(new Error('Sign-in returned an unreadable result.')); }
        },
        failureCallback: (reason) => reject(new Error(reason || 'Sign-in was cancelled.')),
      });
    });
  }

  _browserPopup(url) {
    return new Promise((resolve, reject) => {
      const w = 600;
      const h = 660;
      const left = Math.max(0, (screen.width - w) / 2);
      const top = Math.max(0, (screen.height - h) / 2);
      const popup = window.open(url, 'leaveplanner-auth', `width=${w},height=${h},left=${left},top=${top}`);
      if (!popup) {
        reject(new Error('The sign-in window was blocked. Allow pop-ups for this site and try again.'));
        return;
      }
      const onMessage = (event) => {
        if (event.origin !== location.origin) return;
        if (!event.data || event.data.source !== 'leaveplanner-auth') return;
        cleanup();
        if (event.data.error) reject(new Error(event.data.error));
        else resolve(event.data.tokens);
      };
      const timer = setInterval(() => {
        if (popup.closed) { cleanup(); reject(new Error('Sign-in was cancelled.')); }
      }, 500);
      function cleanup() {
        clearInterval(timer);
        window.removeEventListener('message', onMessage);
        try { popup.close(); } catch { /* already gone */ }
      }
      window.addEventListener('message', onMessage);
    });
  }
}

/* ------------------------------------------------------------------ *
 * Helpers used by auth-start.html / auth-end.html
 * ------------------------------------------------------------------ */

export async function beginAuthorize({ clientId, tenantId, redirectUri, scopes }) {
  const verifier = randomVerifier();
  const challenge = await challengeFor(verifier);
  const state = randomVerifier(16);
  sessionStorage.setItem(VERIFIER_KEY, JSON.stringify({ verifier, state, clientId, tenantId, redirectUri, scopes }));

  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    response_mode: 'query',
    scope: scopes,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  });
  location.replace(`https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/authorize?${params}`);
}

export async function completeAuthorize(searchParams) {
  const stored = JSON.parse(sessionStorage.getItem(VERIFIER_KEY) || 'null');
  if (!stored) throw new Error('Sign-in session expired. Close this window and try again.');

  const error = searchParams.get('error');
  if (error) {
    throw new Error(`${searchParams.get('error_description') || error}`);
  }
  const code = searchParams.get('code');
  if (!code) throw new Error('No authorization code came back.');
  if (searchParams.get('state') !== stored.state) throw new Error('Sign-in state did not match. Try again.');

  const body = new URLSearchParams({
    client_id: stored.clientId,
    grant_type: 'authorization_code',
    code,
    redirect_uri: stored.redirectUri,
    code_verifier: stored.verifier,
    scope: stored.scopes,
  });
  const res = await fetch(`https://login.microsoftonline.com/${stored.tenantId}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error_description || `Token exchange failed (${res.status})`);

  sessionStorage.removeItem(VERIFIER_KEY);
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token || '',
    idToken: json.id_token || '',
    expiresAt: Date.now() + (Number(json.expires_in || 3600) * 1000),
  };
}
