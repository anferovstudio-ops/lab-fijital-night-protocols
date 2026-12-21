import { CONFIG } from './config.js';
import { t } from './i18n.js';
import * as api from './api.js';
import { h, button, sheet, ask, guard, toast } from './ui.js';

const { store } = api;

// ---------- Доступ ----------

let people = null;
let problem = '';
let loading = false;
let redraw = () => {};

export async function refreshAccess() {
  if (loading || !api.hasAuth()) return;
  loading = true;
  try {
    people = await api.getAccess();
    problem = '';
  } catch (err) {
    problem = err.code === 'bad_action' ? t.access.oldServer : err.message;
  } finally {
    loading = false;
  }
  redraw();
}

async function change(id, role, name) {
  const list = await guard(() => api.setAccess(id, role, name));
  if (!list) return;
  people = list;
  toast(t.access.saved);
  redraw();
}

function addSheet() {
  let role = 'secretary';
  const id = h('input', { class: 'field', inputMode: 'numeric', autocomplete: 'off', placeholder: t.access.id, 'aria-label': t.access.id });
  const name = h('input', { class: 'field', autocomplete: 'off', maxLength: 60, placeholder: t.access.name, 'aria-label': t.access.name });
  sheet(t.access.add, (s) => [
    id,
    name,
    h('div', { class: 'seg' }, ['secretary', 'admin'].map((r) => button(t.me.role[r], () => { role = r; s.draw(); }, r === role ? 'on' : '', { 'aria-pressed': String(r === role) }))),
    role === 'admin' ? h('p', { class: 'muted' }, t.access.adminWarn) : null,
    button(t.access.save, () => {
      const value = id.value.replace(/\s/g, '');
      if (!/^\d{4,15}$/.test(value)) { toast(t.access.badId, 'bad'); return; }
      s.close();
      change(value, role, name.value.trim());
    }, 'primary big'),
  ]);
}

function editSheet(p) {
  const who = p.name || p.id;
  const other = p.role === 'admin' ? 'secretary' : 'admin';
  sheet(`${who}, ${t.me.role[p.role].toLowerCase()}`, (s) => [
    other === 'admin' ? h('p', { class: 'muted' }, t.access.adminWarn) : null,
    button(t.access.make(other), () => { s.close(); change(p.id, other, p.name); }, 'big'),
    button(t.access.remove, async () => { if (await ask(t.access.removeAsk(who), t.access.remove, 'danger')) change(p.id, null); }, 'danger big'),
  ]);
}

export function accessSection(render) {
  redraw = render;
  if (!people && !problem) refreshAccess();
  const mine = (p) => p.id === store.user.id;
  return h('section', null, h('h2', null, t.access.title), h('div', { class: 'card' },
    problem ? h('p', { class: 'bad-text' }, problem) : null,
    !people && !problem ? h('p', { class: 'muted' }, t.access.loading) : null,
    (people || []).map((p) => h('div', { class: 'line' },
      h('span', null, p.name || (mine(p) ? store.user.name : p.id), h('small', { class: 'muted' }, [t.me.role[p.role], p.id, mine(p) ? t.access.you : ''].filter(Boolean).join(' · '))),
      mine(p) ? null : button(t.access.edit, () => editSheet(p), 'small'))),
    people ? [h('p', { class: 'muted' }, t.access.hint), button(t.access.add, addSheet, 'primary')] : null));
}

// ---------- Обнуление ----------

export function resetSection() {
  return h('section', null, h('h2', null, t.reset.title), h('div', { class: 'card' },
    h('p', { class: 'muted' }, t.reset.hint),
    button(t.reset.title, () => guard(startReset), 'danger')));
}

async function startReset() {
  await api.loadBoot(0);
  const all = Object.values(api.getTournament().states);
  const states = all.filter((s) => s.status !== 'new');
  if (!states.length) { toast(t.reset.empty); return; }
  if (!(await ask(t.reset.first(states.length, states.filter((s) => s.status === 'closed').length), t.reset.next, 'danger'))) return;
  const late = api.serverNow() >= Date.parse(CONFIG.START);
  if (!(await ask(late ? t.reset.after : t.reset.before, late ? t.reset.afterYes : t.reset.beforeYes, 'danger'))) return;
  const leaders = [...new Set(all.filter((s) => s.lock && s.lock.id !== store.user.id).map((s) => s.lock.name))];
  if (leaders.length && !(await ask(t.reset.leaders(leaders.join(', ')), t.reset.leadersYes, 'danger'))) return;
  typeWord();
}

function typeWord() {
  const run = button(t.reset.run, async () => {
    run.disabled = true;
    input.disabled = true;
    run.textContent = t.reset.running;
    const ok = await guard(async () => { await api.resetProtocols(t.reset.word); return true; });
    s.close();
    if (ok) toast(t.reset.done);
    else guard(() => api.loadBoot(0));
  }, 'danger big', { disabled: true });
  const input = h('input', { class: 'field', autocomplete: 'off', autocapitalize: 'characters', placeholder: t.reset.word, 'aria-label': t.reset.type, oninput: () => { run.disabled = input.value.trim().toUpperCase() !== t.reset.word; } });
  const s = sheet(t.reset.type, () => [input, run]);
}
