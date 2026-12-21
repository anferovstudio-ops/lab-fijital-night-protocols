import { CONFIG } from './config.js';
import { pairSchedule, tournament, matchSummary } from './engine.js';

const PREFIX = 'labnight:';
const load = (key, fallback) => {
  try {
    const v = localStorage.getItem(PREFIX + key);
    return v === null ? fallback : JSON.parse(v);
  } catch {
    return fallback;
  }
};
const save = (key, value) => {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch (err) {
    console.warn('localStorage недоступен', err);
  }
};

const params = new URLSearchParams(location.search);
const auth = { initData: '', dev: params.get('dev') === '1' ? '1' : '' };

export const store = {
  user: load('user', null),
  boot: load('boot', null),
  matches: load('matches', {}),
  queue: load('queue', []),
  rejected: load('rejected', []),
  lead: load('lead', {}),
  releases: load('releases', []),
  online: true,
  fatal: null,
};

let listener = () => {};
export const onChange = (fn) => { listener = fn; };
const changed = (kind) => listener(kind);

export const setAuth = (initData) => { auth.initData = initData; };
export const hasAuth = () => Boolean(auth.initData || auth.dev);
export const isConfigured = () => !CONFIG.APPS_SCRIPT_URL.startsWith('PASTE_');

// ---------- Время ----------
// Часы идут по performance.now() от серверного времени. Он может стоять, пока телефон спит, поэтому после пробуждения якорь ставится заново.

const clock = { lo: null, hi: null, offset: load('offset', 0), server: 0, perf: 0 };

function anchor() {
  clock.server = Date.now() + clock.offset;
  clock.perf = performance.now();
}
anchor();
document.addEventListener('visibilitychange', () => { if (!document.hidden) anchor(); });

export const serverNow = () => clock.server + (performance.now() - clock.perf);

function syncClock(server, sent, received) {
  let lo = server - received;
  let hi = server - sent;
  if (clock.lo !== null && lo <= clock.hi && clock.lo <= hi) {
    lo = Math.max(lo, clock.lo);
    hi = Math.min(hi, clock.hi);
  }
  clock.lo = lo;
  clock.hi = hi;
  clock.offset = Math.round(lo + Math.min(300, (hi - lo) / 2));
  save('offset', clock.offset);
  anchor();
}

// ---------- Запросы ----------

export class ApiError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

async function send(url, init) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  const sent = Date.now();
  let json;
  try {
    const res = await fetch(url, Object.assign({ signal: ctrl.signal, redirect: 'follow' }, init));
    json = await res.json();
  } catch {
    setOnline(false);
    throw new ApiError('network', 'Нет связи с сервером');
  } finally {
    clearTimeout(timer);
  }
  setOnline(true);
  syncClock(json.server_now, sent, Date.now());
  if (!json.ok) throw new ApiError(json.error.code, json.error.message);
  return json.data;
}

function setOnline(value) {
  if (store.online === value) return;
  store.online = value;
  changed('sync');
}

const get = (query) => send(`${CONFIG.APPS_SCRIPT_URL}?${new URLSearchParams(Object.assign({}, auth, query))}`);
const post = (action, payload) =>
  send(CONFIG.APPS_SCRIPT_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(Object.assign({}, auth, { action, payload })),
  });

// ---------- Чтение ----------

let bootAt = 0;
// Растёт с каждой применённой записью: ответ на чтение, начатое раньше, уже устарел и отбрасывается
let epoch = 0;

export async function loadBoot(maxAgeMs = 0) {
  if (store.boot && Date.now() - bootAt < maxAgeMs) return;
  const started = epoch;
  const data = await get({ action: 'bootstrap' });
  if (started !== epoch) return;
  bootAt = Date.now();
  // Зрителю сервер отдаёт урезанные матчи, после смены роли их нужно загрузить заново
  if (store.user && store.user.role !== data.user.role) store.matches = {};
  store.user = data.user;
  setTournament(data.tournament);
}

function setTournament(t) {
  if (t.reset_at && store.boot && store.boot.reset_at !== t.reset_at) forgetBefore(t.reset_at);
  store.boot = t;
  save('user', store.user);
  save('boot', store.boot);
  changed('data');
}

// Протоколы обнулили: всё, что телефон запомнил раньше, относится к тестовым матчам
function forgetBefore(time) {
  const kept = new Set();
  store.queue = store.queue.filter((op) => {
    if (op.op === 'void') return kept.has(op.event_id);
    if (op.event.created_at < time) return false;
    return kept.add(op.event.event_id);
  });
  Object.assign(store, { matches: {}, rejected: [], lead: {}, releases: [] });
  for (const key of ['queue', 'matches', 'rejected', 'lead', 'releases']) save(key, store[key]);
  try {
    Object.keys(localStorage).filter((k) => /^labnight:(lineup|ea):/.test(k)).forEach((k) => localStorage.removeItem(k));
  } catch (err) {
    console.warn('localStorage недоступен', err);
  }
  changed('reset');
}

export async function loadMatch(no) {
  const known = store.matches[no];
  const started = epoch;
  const data = await get(Object.assign({ action: 'match', no }, known ? { rev: known.rev } : {}));
  if (!data.unchanged && started === epoch) putMatch(data);
}

function putMatch(view) {
  const { no, events, rev, lock, ...state } = view;
  store.matches[no] = { events, rev, lock };
  store.boot.states[no] = Object.assign({ rev, lock }, state);
  save('matches', store.matches);
  save('boot', store.boot);
  changed('data');
}

export function eventsOf(no) {
  const events = ((store.matches[no] || {}).events || []).slice();
  const index = new Map(events.map((e, i) => [e.event_id, i]));
  for (const op of store.queue) {
    if (op.op === 'add' && op.event.match_no === no && !index.has(op.event.event_id)) {
      index.set(op.event.event_id, events.length);
      events.push(Object.assign({ pending: true }, op.event));
    }
    if (op.op === 'void' && op.match_no === no && index.has(op.event_id)) {
      const i = index.get(op.event_id);
      events[i] = Object.assign({}, events[i], { voided_by: store.user.id });
    }
  }
  return events;
}

const opMatch = (op) => (op.op === 'add' ? op.event.match_no : op.match_no);

export function stateOf(no) {
  const server = store.boot.states[no] || { status: 'new', lock: null };
  if (!store.queue.some((op) => opMatch(op) === no)) return server;
  return Object.assign({}, server, matchSummary(eventsOf(no), store.boot.rules));
}

// Турнир идёт с вечера до утра: время до полудня относится к следующему дню
function timeKey(time) {
  const x = /^(\d{1,2}):(\d{2})/.exec(time || '');
  return x ? ((Number(x[1]) + 12) % 24) * 60 + Number(x[2]) : 9999;
}

export function getTournament() {
  const { schedule, rules, draws } = store.boot;
  const matches = pairSchedule(schedule, rules);
  const states = {};
  for (const m of matches) states[m.no] = stateOf(m.no);
  const t = tournament(matches, states, rules, draws);
  // EA FC и футзал идут вперемешку, поэтому порядок задаёт время, а не номер
  const timeline = schedule.map((r) => {
    const m = t.matches.find((x) => x.no === r.no || x.eaNo === r.no) || null;
    const isEa = Boolean(m) && m.no !== r.no;
    const st = m && states[m.no];
    return { r, m, isEa, done: Boolean(st) && (st.status === 'closed' || (isEa && Boolean(st.ea))) };
  }).sort((a, b) => timeKey(a.r.time) - timeKey(b.r.time));
  return Object.assign(t, { states, timeline });
}

export function lockOf(no) {
  const lock = (store.boot.states[no] || {}).lock || null;
  return lock && lock.id === store.user.id && store.releases.includes(no) ? null : lock;
}

// Ведущего назначает сервер. Без сети матч берётся условно ('offline'), замок появится с первым событием
export function isLeader(no) {
  const lock = lockOf(no);
  return lock ? lock.id === store.user.id : store.lead[no] === 'offline' && store.user.role !== 'viewer';
}

// ---------- Очередь ----------

function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64;
  b[8] = (b[8] & 63) | 128;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export function addEvent(no, type, fields) {
  const event = Object.assign(
    { event_id: uuid(), match_no: no, type, team: null, player: null, half: 0, clock_sec: 0, data: {}, created_at: new Date(serverNow()).toISOString(), voided_by: null },
    fields,
    { author_id: store.user.id, author_name: store.user.name }
  );
  enqueue({ op: 'add', event });
  return event;
}

export function voidEvent(no, eventId) {
  enqueue({ op: 'void', match_no: no, event_id: eventId });
}

function enqueue(op) {
  store.queue.push(op);
  save('queue', store.queue);
  changed('data');
  schedule(250);
}

let flushing = false;
let retryMs = 0;
let timer = null;

function schedule(ms) {
  clearTimeout(timer);
  timer = setTimeout(flush, ms);
}

export async function flush() {
  if (flushing || !store.queue.length || !hasAuth()) return;
  flushing = true;
  const ops = store.queue.slice(0, 50);
  try {
    const data = await post('batch', { ops });
    epoch += 1;
    retryMs = 0;
    store.fatal = null;
    ops.forEach((op, i) => settle(op, data.results[i]));
    store.queue = store.queue.filter((op) => !ops.includes(op));
    for (const no of Object.keys(data.states)) {
      const st = data.states[no];
      store.boot.states[no] = st;
      if (store.matches[no]) store.matches[no].lock = st.lock;
      if (st.lock || st.status === 'closed') store.lead[no] = false;
    }
    if (data.sync && !data.sync.ok) store.rejected.push({ message: `Счёт не записан в расписание: ${data.sync.message}`, sync: true });
    save('queue', store.queue);
    save('lead', store.lead);
    save('matches', store.matches);
    save('boot', store.boot);
    save('rejected', store.rejected);
    changed('data');
    const refused = new Set(ops.filter((op, i) => !data.results[i].ok).map(opMatch));
    refused.forEach((no) => loadMatch(no).catch(() => {}));
  } catch (err) {
    retryMs = Math.min(30000, retryMs ? retryMs * 2 : 1000);
    store.fatal = ['auth', 'forbidden', 'setup'].includes(err.code) ? err.message : null;
    changed('sync');
  } finally {
    flushing = false;
    if (store.queue.length) schedule(retryMs || 50);
    drainReleases();
  }
}

function settle(op, result) {
  const no = opMatch(op);
  if (!result.ok) {
    store.rejected.push({ op, code: result.code, message: result.message });
    return;
  }
  const m = store.matches[no] || (store.matches[no] = { events: [], rev: -1, lock: null });
  const i = m.events.findIndex((e) => e.event_id === (op.op === 'add' ? op.event.event_id : op.event_id));
  if (op.op === 'add' && i < 0) m.events.push(op.event);
  if (op.op === 'void' && i >= 0) m.events[i].voided_by = store.user.id;
}

export function retryRejected() {
  const ops = store.rejected.filter((r) => r.op).map((r) => r.op);
  store.rejected = [];
  store.queue.push(...ops);
  save('rejected', store.rejected);
  save('queue', store.queue);
  changed('data');
  schedule(0);
}

export function dropRejected() {
  store.rejected = [];
  save('rejected', store.rejected);
  changed('data');
}

window.addEventListener('online', () => { retryMs = 0; schedule(0); drainReleases(); });
window.addEventListener('offline', () => setOnline(false));
document.addEventListener('visibilitychange', () => { if (!document.hidden) schedule(0); });

// ---------- Действия ----------

export async function takeLock(no, force) {
  await draining;
  setReleases(store.releases.filter((x) => x !== no));
  let lead = false;
  try {
    const view = await post('lock', { match_no: no, force: Boolean(force) });
    epoch += 1;
    putMatch(view);
  } catch (err) {
    const lock = lockOf(no);
    if (err.code !== 'network' || (lock && lock.id !== store.user.id)) throw err;
    lead = 'offline';
  }
  store.lead[no] = lead;
  save('lead', store.lead);
  changed('data');
}

export async function releaseLock(no) {
  if (store.queue.some((op) => opMatch(op) === no)) await flush();
  if (store.queue.some((op) => opMatch(op) === no)) throw new ApiError('queue', 'Сначала дождитесь отправки событий');
  const view = await post('unlock', { match_no: no });
  epoch += 1;
  store.lead[no] = false;
  putMatch(view);
  save('lead', store.lead);
}

function setReleases(list) {
  store.releases = list;
  save('releases', list);
}

// Освобождает матч в фоне: сначала должны уйти его события, без сети попытка повторится
export function releaseLater(no) {
  store.lead[no] = false;
  save('lead', store.lead);
  if (!store.releases.includes(no)) setReleases(store.releases.concat(no));
  drainReleases();
}

let draining = null;
let drainTimer = null;

export function drainReleases() {
  if (draining || !hasAuth()) return;
  const no = store.releases.find((x) => !store.queue.some((op) => opMatch(op) === x));
  if (no === undefined) return;
  clearTimeout(drainTimer);
  draining = unlockNow(no).then((ok) => {
    draining = null;
    drainTimer = setTimeout(drainReleases, ok ? 0 : 15000);
  });
}

async function unlockNow(no) {
  try {
    const view = await post('unlock', { match_no: no });
    epoch += 1;
    setReleases(store.releases.filter((x) => x !== no));
    putMatch(view);
    return true;
  } catch {
    return false;
  }
}

export const isMine = (no) => no in store.lead || (lockOf(no) || {}).id === store.user.id;

export async function setSetting(key, value) {
  const data = await post('setSetting', { key, value });
  epoch += 1;
  setTournament(data.tournament);
  return data.sync;
}

export const getAccess = async () => (await post('getAccess', {})).people;
export const setAccess = async (id, role, name) => (await post('setAccess', { id, role, name })).people;

export async function resetProtocols(confirm) {
  const data = await post('reset', { confirm });
  epoch += 1;
  setTournament(data.tournament);
}

export async function syncSchedule() {
  return (await post('syncSchedule', {})).sync;
}
