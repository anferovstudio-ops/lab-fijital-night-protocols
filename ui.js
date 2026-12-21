import { t } from './i18n.js';
import { haptic } from './telegram.js';

export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

export const mmss = (sec) => {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export const shortName = (full) => (full || '').split(' ').slice(0, 2).join(' ');

export function button(text, onclick, cls = '', props = {}) {
  return h('button', Object.assign({ type: 'button', class: `btn ${cls}`, onclick }, props), text);
}

// ---------- Нижняя панель ----------

let closeCurrent = null;

export function sheet(title, build) {
  if (closeCurrent) closeCurrent();
  const body = h('div', { class: 'sheet-body' });
  const wrap = h('div', { class: 'sheet-wrap' },
    h('div', { class: 'sheet-shade', onclick: () => close() }),
    h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('div', { class: 'sheet-head' }, h('h2', null, title), button('×', () => close(), 'icon', { 'aria-label': t.close })),
      body));
  let onClose = null;
  function close() {
    wrap.remove();
    if (closeCurrent === close) closeCurrent = null;
    if (onClose) onClose();
  }
  closeCurrent = close;
  const api = { close, set onClose(fn) { onClose = fn; }, draw: () => body.replaceChildren(...[build(api)].flat(Infinity).filter(Boolean)) };
  api.draw();
  document.body.append(wrap);
  return api;
}

export const closeSheet = () => {
  if (!closeCurrent) return false;
  closeCurrent();
  return true;
};

export function ask(text, yes = t.yes, cls = 'primary') {
  return new Promise((resolve) => {
    let answer = false;
    const s = sheet(text, (api) => h('div', { class: 'row' },
      button(t.cancel, () => api.close(), 'ghost'),
      button(yes, () => { answer = true; api.close(); }, cls)));
    s.onClose = () => resolve(answer);
  });
}

let toastTimer = null;
export function toast(text, kind = '') {
  document.querySelectorAll('.toast').forEach((x) => x.remove());
  const el = h('div', { class: `toast ${kind}`, role: 'status' }, text);
  document.body.append(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), kind === 'bad' ? 5000 : 2500);
  if (kind === 'bad') haptic('error');
}

export async function guard(fn) {
  try {
    return await fn();
  } catch (err) {
    if (!err.code) console.error(err);
    toast(err.message, 'bad');
    return undefined;
  }
}

export async function copy(text, done, fail) {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch {
    sheet(fail, () => h('textarea', { class: 'field tall', readOnly: true, value: text, onfocus: (e) => e.target.select() }));
  }
}

// ---------- Сигнал ----------

let audio = null;
document.addEventListener('pointerdown', () => {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!audio && Ctx) audio = new Ctx();
  if (audio && audio.state === 'suspended') audio.resume();
});

export function beep(sec = 0.15, freq = 880) {
  if (!audio || audio.state !== 'running') return;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.frequency.value = freq;
  gain.gain.value = 0.3;
  osc.connect(gain).connect(audio.destination);
  osc.start();
  osc.stop(audio.currentTime + sec);
}

let wake = null;
export async function keepAwake(on) {
  if (!navigator.wakeLock) return;
  try {
    if (on && (!wake || wake.released) && !document.hidden) wake = await navigator.wakeLock.request('screen');
    if (!on && wake) { await wake.release(); wake = null; }
  } catch {
    wake = null;
  }
}
