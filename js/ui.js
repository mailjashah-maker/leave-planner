/**
 * ui.js — DOM primitives.
 *
 * No framework. `h()` builds elements, `mount()` swaps children, and the
 * modal/toast/confirm helpers give the app one consistent way to interrupt the
 * user. Everything that renders user data goes through textContent, never
 * innerHTML, so a leave note containing a stray angle bracket stays a note.
 */

/* ------------------------------------------------------------------ *
 * Element construction
 * ------------------------------------------------------------------ */

/**
 * h('div.card', { onclick }, [child, 'text'])
 * Tag supports .class and #id shorthand.
 */
export function h(tag, props = {}, children = []) {
  let tagName = 'div';
  const classes = [];
  let id = null;

  const match = String(tag).match(/^([a-zA-Z0-9-]*)((?:[.#][^.#]+)*)$/);
  if (match) {
    tagName = match[1] || 'div';
    for (const token of (match[2] || '').split(/(?=[.#])/).filter(Boolean)) {
      if (token[0] === '.') classes.push(token.slice(1));
      else id = token.slice(1);
    }
  } else {
    tagName = tag;
  }

  const el = document.createElement(tagName);
  if (classes.length) el.className = classes.join(' ');
  if (id) el.id = id;

  if (props && (Array.isArray(props) || typeof props === 'string' || props instanceof Node)) {
    children = props;
    props = {};
  }

  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    if (key === 'class' || key === 'className') {
      el.className = [el.className, value].filter(Boolean).join(' ');
    } else if (key === 'style' && typeof value === 'object') {
      Object.assign(el.style, value);
    } else if (key === 'dataset') {
      Object.assign(el.dataset, value);
    } else if (key === 'html') {
      el.innerHTML = value; // only ever used with app-authored markup
    } else if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === 'value' && (tagName === 'input' || tagName === 'textarea' || tagName === 'select')) {
      el.value = value;
    } else if (key === 'checked' || key === 'disabled' || key === 'selected' || key === 'multiple') {
      el[key] = Boolean(value);
    } else {
      el.setAttribute(key, value === true ? '' : String(value));
    }
  }

  append(el, children);
  return el;
}

export function append(parent, children) {
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child == null || child === false || child === '') continue;
    if (Array.isArray(child)) { append(parent, child); continue; }
    parent.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return parent;
}

export function mount(container, children) {
  container.replaceChildren();
  append(container, children);
  return container;
}

export function clear(el) {
  el.replaceChildren();
  return el;
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/* ------------------------------------------------------------------ *
 * Colour helpers — chips must stay readable on any adviser colour
 * ------------------------------------------------------------------ */

export function hexToRgb(hex) {
  const clean = String(hex || '').replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const n = parseInt(full, 16);
  if (Number.isNaN(n)) return { r: 100, g: 100, b: 100 };
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/** Relative luminance, per WCAG. */
export function luminance(hex) {
  const { r, g, b } = hexToRgb(hex);
  const chan = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b);
}

/** Black or white, whichever the eye can actually read on this background. */
export function readableOn(hex) {
  return luminance(hex) > 0.45 ? '#11100f' : '#ffffff';
}

export function withAlpha(hex, alpha) {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/* ------------------------------------------------------------------ *
 * Toasts
 * ------------------------------------------------------------------ */

let toastHost = null;

function ensureToastHost() {
  if (!toastHost) {
    toastHost = h('div.toast-host', { role: 'status', 'aria-live': 'polite' });
    document.body.appendChild(toastHost);
  }
  return toastHost;
}

/**
 * toast('Approved', { tone: 'good', action: { label: 'Undo', onClick } })
 * Tones: good | warn | bad | info
 */
export function toast(message, { tone = 'info', action = null, timeout = 5200, detail = '' } = {}) {
  const host = ensureToastHost();
  const el = h(`div.toast.toast--${tone}`, [
    h('div.toast__body', [
      h('div.toast__msg', message),
      detail ? h('div.toast__detail', detail) : null,
    ]),
    action ? h('button.toast__action', {
      type: 'button',
      onclick: () => { action.onClick(); dismiss(); },
    }, action.label) : null,
    h('button.toast__close', { type: 'button', 'aria-label': 'Dismiss', onclick: () => dismiss() }, '×'),
  ]);

  let timer = null;
  function dismiss() {
    clearTimeout(timer);
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 180);
  }

  host.appendChild(el);
  // Let the browser paint the start state before transitioning in.
  requestAnimationFrame(() => el.classList.add('is-in'));
  if (timeout) timer = setTimeout(dismiss, timeout);

  // Keep the stack short enough to stay out of the way.
  while (host.children.length > 4) host.firstChild.remove();
  return dismiss;
}

/* ------------------------------------------------------------------ *
 * Modal
 * ------------------------------------------------------------------ */

let openModal = null;

/**
 * Opens a modal and returns { close }. `render` receives a `close` callback so
 * the body can dismiss itself after a successful action.
 */
export function modal({ title, body, footer, width = 520, onClose = null, dismissable = true }) {
  closeModal();

  const previouslyFocused = document.activeElement;

  const dialog = h('div.modal', { role: 'dialog', 'aria-modal': 'true', 'aria-label': title || 'Dialog', style: { maxWidth: `${width}px` } }, [
    h('header.modal__head', [
      h('h2.modal__title', title || ''),
      dismissable ? h('button.icon-btn.modal__x', { type: 'button', 'aria-label': 'Close', onclick: () => close() }, '×') : null,
    ]),
    h('div.modal__body', body),
    footer ? h('footer.modal__foot', footer) : null,
  ]);

  const backdrop = h('div.modal-backdrop', {
    onclick: (e) => { if (dismissable && e.target === backdrop) close(); },
  }, dialog);

  function onKey(e) {
    if (e.key === 'Escape' && dismissable) { e.stopPropagation(); close(); }
    if (e.key === 'Tab') trapFocus(e, dialog);
  }

  function close() {
    document.removeEventListener('keydown', onKey, true);
    backdrop.classList.add('is-leaving');
    setTimeout(() => backdrop.remove(), 150);
    openModal = null;
    if (previouslyFocused?.focus) previouslyFocused.focus();
    if (onClose) onClose();
  }

  document.addEventListener('keydown', onKey, true);
  document.body.appendChild(backdrop);
  requestAnimationFrame(() => {
    backdrop.classList.add('is-in');
    const first = dialog.querySelector('input, select, textarea, button:not(.modal__x)');
    if (first) first.focus();
  });

  openModal = { close, dialog };
  return openModal;
}

export function closeModal() {
  if (openModal) openModal.close();
}

function trapFocus(e, root) {
  const focusables = [...root.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
    .filter((el) => el.offsetParent !== null);
  if (!focusables.length) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}

/** A yes/no that returns a promise. Destructive actions get the red button. */
export function confirmDialog({ title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel', tone = 'default', detail = null }) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => { if (!settled) { settled = true; resolve(value); } };
    const m = modal({
      title,
      width: 460,
      body: [
        h('p.dialog__msg', message),
        detail ? h('div.dialog__detail', detail) : null,
      ],
      footer: [
        h('button.btn', { type: 'button', onclick: () => { done(false); m.close(); } }, cancelLabel),
        h(`button.btn.btn--${tone === 'danger' ? 'danger' : 'primary'}`, {
          type: 'button',
          onclick: () => { done(true); m.close(); },
        }, confirmLabel),
      ],
      onClose: () => done(false),
    });
  });
}

/** Single-field prompt, used for override reasons and rejection notes. */
export function promptDialog({ title, label, placeholder = '', confirmLabel = 'Save', required = true, multiline = true, message = null, tone = 'primary' }) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => { if (!settled) { settled = true; resolve(value); } };
    const field = multiline
      ? h('textarea.input', { rows: 3, placeholder, id: 'prompt-field' })
      : h('input.input', { type: 'text', placeholder, id: 'prompt-field' });
    const error = h('div.field__error', { hidden: true });

    const submit = () => {
      const value = field.value.trim();
      if (required && !value) {
        error.hidden = false;
        error.textContent = 'This is required.';
        field.focus();
        return;
      }
      done(value);
      m.close();
    };

    field.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (!multiline || e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); }
    });

    const m = modal({
      title,
      width: 480,
      body: [
        message ? h('p.dialog__msg', message) : null,
        h('label.field', [h('span.field__label', label), field, error]),
      ],
      footer: [
        h('button.btn', { type: 'button', onclick: () => { done(null); m.close(); } }, 'Cancel'),
        h(`button.btn.btn--${tone}`, { type: 'button', onclick: submit }, confirmLabel),
      ],
      onClose: () => done(null),
    });
  });
}

/* ------------------------------------------------------------------ *
 * Small shared pieces
 * ------------------------------------------------------------------ */

export function avatar(adviser, { size = 28, ring = false } = {}) {
  if (!adviser) return h('span.avatar', { style: { width: `${size}px`, height: `${size}px` } }, '?');
  return h('span.avatar', {
    title: adviser.name,
    style: {
      width: `${size}px`,
      height: `${size}px`,
      background: adviser.color,
      color: readableOn(adviser.color),
      fontSize: `${Math.max(9, Math.round(size * 0.38))}px`,
      boxShadow: ring ? `0 0 0 2px var(--surface), 0 0 0 3px ${adviser.color}` : 'none',
    },
  }, adviser.initials || '??');
}

export function badge(text, tone = 'neutral', title = '') {
  return h(`span.badge.badge--${tone}`, title ? { title } : {}, text);
}

export function icon(name, { size = 16, cls = '' } = {}) {
  const paths = {
    chevronLeft: 'M15 18l-6-6 6-6',
    chevronRight: 'M9 18l6-6-6-6',
    plus: 'M12 5v14M5 12h14',
    check: 'M20 6L9 17l-5-5',
    x: 'M18 6L6 18M6 6l12 12',
    calendar: 'M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 012 2v14a2 2 0 01-2 2H5a2 2 0 01-2-2V6a2 2 0 012-2z',
    users: 'M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2M9 11a4 4 0 100-8 4 4 0 000 8M23 21v-2a4 4 0 00-3-3.87M16 3.13a4 4 0 010 7.75',
    list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
    chart: 'M18 20V10M12 20V4M6 20v-6',
    settings: 'M12 15a3 3 0 100-6 3 3 0 000 6z M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 11-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 110-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V3a2 2 0 114 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9a1.65 1.65 0 001.51 1H21a2 2 0 110 4h-.09a1.65 1.65 0 00-1.51 1z',
    download: 'M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3',
    search: 'M11 19a8 8 0 100-16 8 8 0 000 16zM21 21l-4.35-4.35',
    warn: 'M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0zM12 9v4M12 17h.01',
    clock: 'M12 22a10 10 0 100-20 10 10 0 000 20zM12 6v6l4 2',
    undo: 'M3 7v6h6M3 13a9 9 0 103-7.7L3 8',
    refresh: 'M23 4v6h-6M1 20v-6h6M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15',
    link: 'M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71',
    trash: 'M3 6h18M8 6V4a2 2 0 012-2h4a2 2 0 012 2v2M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6',
    edit: 'M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7M18.5 2.5a2.12 2.12 0 013 3L12 15l-4 1 1-4 9.5-9.5z',
    print: 'M6 9V2h12v7M6 18H4a2 2 0 01-2-2v-5a2 2 0 012-2h16a2 2 0 012 2v5a2 2 0 01-2 2h-2M6 14h12v8H6z',
    sparkle: 'M12 3l1.9 5.6L19.5 10l-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.4L12 3z',
  };
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  if (cls) svg.setAttribute('class', cls);
  for (const d of (paths[name] || '').split(' M').map((p, i) => (i === 0 ? p : `M${p}`))) {
    if (!d.trim()) continue;
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d.trim());
    svg.appendChild(path);
  }
  return svg;
}

export function field(label, control, { hint = '', error = '' } = {}) {
  return h('label.field', [
    h('span.field__label', label),
    control,
    hint ? h('span.field__hint', hint) : null,
    error ? h('span.field__error', error) : null,
  ]);
}

export function select(options, { value, onchange, id, ...rest } = {}) {
  const el = h('select.input', { id, onchange, ...rest });
  for (const opt of options) {
    const o = h('option', { value: opt.value }, opt.label);
    if (String(opt.value) === String(value)) o.selected = true;
    if (opt.disabled) o.disabled = true;
    el.appendChild(o);
  }
  return el;
}

export function emptyState(title, message, action = null) {
  return h('div.empty', [
    h('div.empty__title', title),
    h('p.empty__msg', message),
    action || null,
  ]);
}

/** Debounce for search boxes and resize handlers. */
export function debounce(fn, ms = 200) {
  let t = null;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

/** Trigger a file download from generated text. */
export function downloadText(filename, text, mime = 'text/plain') {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename, style: { display: 'none' } });
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1000);
}
