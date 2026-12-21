import { CONFIG } from './config.js';
import { t } from './i18n.js';
import * as tg from './telegram.js';
import * as api from './api.js';
import { h, button, ask, guard, toast, copy, closeSheet, keepAwake, mmss, shortName } from './ui.js';
import { matchScreen, defaultStep, forgetScreens } from './match.js';
import { accessSection, resetSection, refreshAccess } from './admin.js';
import { homeScreen, watchScreen, scorersScreen } from './viewer.js';

const { store } = api;
const root = document.getElementById('app');

let tickers = [];
let mainBtn = null;
let stage = null;
let listScroll = 0;
let drawPick = {};
let asGuest = false;

// Админ и секретарь могут посмотреть на приложение глазами зрителя
const isGuest = () => Boolean(store.user) && (store.user.role === 'viewer' || asGuest);

// ---------- Роутинг ----------

function route() {
  const parts = location.hash.replace(/^#\/?/, '').split('/');
  if (parts[0] === 'm') return { name: 'match', no: Number(parts[1]), step: parts[2] || null };
  return { name: ['all', 'groups', 'playoff', 'scorers', 'admin', 'me'].includes(parts[0]) ? parts[0] : 'schedule' };
}

const go = (path) => { location.hash = `#/${path}`; };
let listPath = 'schedule';

let current = route();

window.addEventListener('hashchange', () => {
  const from = current;
  if (from.name === 'schedule') listScroll = window.scrollY;
  current = route();
  closeSheet();
  nextPoll = 0;
  if (from.name === 'match' && from.no !== current.no) leaveMatch(from.no);
  if (current.name === 'admin') refreshAccess();
  render();
  window.scrollTo(0, current.name === 'schedule' ? listScroll : 0);
});

// Между EA FC и футзалом группы замок не нужен: футзал может вести другой секретарь
function leaveMatch(no) {
  if (!store.boot || !api.isLeader(no)) return;
  const tour = api.getTournament();
  const m = tour.matches.find((x) => x.no === no);
  if (m && !m.playoff && ['draft', 'ready'].includes(tour.states[no].status)) api.releaseLater(no);
}

// ---------- Отрисовка ----------

const ctx = {
  tick: (fn) => { tickers.push(fn); fn(); },
  main: (text, onClick) => { mainBtn = { text, onClick }; },
  go,
  list: () => { stage = null; listScroll = 0; go('schedule'); },
  tour: null,
  render: () => render(),
};

let pressed = false;
let postponed = false;
document.addEventListener('pointerdown', () => { pressed = true; });
for (const type of ['pointerup', 'pointercancel']) {
  document.addEventListener(type, () => setTimeout(() => {
    pressed = false;
    if (postponed) render();
  }, 60));
}

// Перерисовка под пальцем съела бы нажатие, поэтому фоновые обновления ждут, пока палец поднимут
function backgroundRender() {
  if (pressed) postponed = true;
  else render();
}

function render() {
  postponed = false;
  tickers = [];
  mainBtn = null;
  const r = route();
  const y = window.scrollY;
  const nodes = screen(r);
  const back = r.name === 'match' || r.name === 'me' ? () => { if (!closeSheet()) go(listPath); } : null;
  const nativeBack = tg.setBackButton(back);
  const nativeMain = tg.setMainButton(mainBtn);
  root.replaceChildren(
    h('header', { class: 'top' },
      back && !nativeBack ? button('‹', back, 'icon', { 'aria-label': t.back }) : null,
      h('div', { class: 'brand' }, h('b', null, t.event), h('small', null, isGuest() || !store.user ? t.guest : t.staff)),
      syncPill()),
    ...banners(),
    h('main', null, nodes),
    ...(mainBtn && !nativeMain ? [h('div', { class: 'main-space' }), h('div', { class: 'main-bar' }, button(mainBtn.text, mainBtn.onClick, 'primary big'))] : [])
  );
  window.scrollTo(0, y);
  const step = root.querySelector('.steps .on');
  if (step) step.parentNode.scrollLeft = step.offsetLeft - (step.parentNode.clientWidth - step.offsetWidth) / 2;
  const leading = r.name === 'match' && store.boot && api.isLeader(r.no);
  tg.setClosingConfirmation(leading || store.queue.length > 0);
  keepAwake(leading);
}

function syncPill() {
  const n = store.queue.length;
  const state = !store.online ? 'off' : n ? 'wait' : 'ok';
  const text = !store.online ? (n ? t.sync.offlineQueue(n) : t.sync.offline) : n ? t.sync.queue(n) : isGuest() ? t.watch.sync : t.sync.ok;
  return h('span', { class: `sync ${state}`, id: 'sync', role: 'status' }, text);
}

function rejectedLine({ op }) {
  if (op.op === 'void') return t.err.voidOp;
  const e = op.event;
  const m = api.getTournament().matches.find((x) => x.no === e.match_no);
  const label = typeof t.feed[e.type] === 'string' ? t.feed[e.type] : t.err.types[e.type] || e.type;
  return [`№ ${e.match_no}`, e.half ? `${t.feed.half(e.half)} ${mmss(e.clock_sec)}` : '', label, e.team ? m[e.team] : '', shortName(e.player)].filter(Boolean).join(' · ');
}

function banners() {
  const list = [];
  if (store.fatal) list.push(h('div', { class: 'banner bad' }, store.fatal));
  if (store.rejected.length) {
    list.push(h('div', { class: 'banner bad' },
      h('b', null, t.err.rejected(store.rejected.length)),
      h('p', null, Array.from(new Set(store.rejected.map((r) => r.message))).join('. ')),
      store.rejected.filter((r) => r.op).map((r) => h('small', { class: 'muted' }, rejectedLine(r))),
      h('div', { class: 'row' },
        store.rejected.some((r) => r.op) ? button(t.retry, () => api.retryRejected(), 'small') : null,
        button(t.err.drop, async () => { if (await ask(t.err.dropConfirm, t.err.drop, 'danger')) api.dropRejected(); }, 'small ghost'))));
  }
  return list;
}

function screen(r) {
  if (r.name === 'me') return meScreen();
  if (!api.hasAuth()) return outsideScreen();
  if (!api.isConfigured()) return [h('p', { class: 'empty' }, t.err.noConfig), meScreen()];
  if (!store.boot) {
    return loadError
      ? [h('p', { class: 'empty' }, `${t.err.noData}. ${loadError}`), button(t.retry, () => { loadError = null; nextPoll = 0; render(); }, 'primary'), meScreen()]
      : h('p', { class: 'empty' }, t.loading);
  }
  const tour = api.getTournament();
  if (r.name === 'match') {
    const match = tour.matches.find((m) => m.no === r.no);
    ctx.tour = tour;
    if (match) return isGuest() ? watchScreen(match, ctx) : matchScreen(match, r.step, ctx);
    return scheduleScreen(tour);
  }
  listPath = r.name;
  if (isGuest()) {
    const body = {
      schedule: () => homeScreen(tour), all: () => scheduleScreen(tour), scorers: () => scorersScreen(tour),
    }[r.name] || (() => [groupsScreen(tour), playoffScreen(tour)]);
    return [tabs(r.name), body(), asGuest ? button(t.watch.asStaff, () => { asGuest = false; go('schedule'); render(); }, 'primary') : null];
  }
  const body = { schedule: scheduleScreen, groups: groupsScreen, playoff: playoffScreen, admin: adminScreen, all: scheduleScreen, scorers: scorersScreen }[r.name](tour);
  return [tabs(r.name), body];
}

function tabs(active) {
  const names = isGuest() ? Object.keys(t.watch.tabs) : ['schedule', 'groups', 'playoff'].concat(store.user.role === 'admin' ? ['admin'] : []);
  const titles = isGuest() ? t.watch.tabs : t.tabs;
  return h('nav', { class: 'tabs' }, names.map((n) => h('a', { href: `#/${n}`, class: n === active ? 'on' : '' }, titles[n])));
}

function outsideScreen() {
  const bot = CONFIG.BOT_USERNAME.startsWith('PASTE_') ? '' : `@${CONFIG.BOT_USERNAME}`;
  return h('div', { class: 'empty' }, h('p', null, `${t.err.outside} ${bot}`.trim()));
}

// ---------- Расписание ----------

function badge(status) {
  return h('span', { class: `badge s-${status}` }, (isGuest() && t.watch.status[status]) || t.status[status]);
}

function matchCard(row, m, st, isEa) {
  const score = isEa ? st.ea : st.status !== 'new' && st.result && (st.ea || st.status === 'closed') ? st.result : null;
  const status = isEa && st.ea ? 'eaDone' : isEa && !['lineup', 'ea'].includes(st.status) ? 'new' : st.status;
  const side = (team) => {
    const won = !isEa && st.status === 'closed' && st.result.winner === team;
    const pens = !isEa && st.result && st.result.pens;
    return h('div', { class: `side ${won ? 'won' : ''}` }, h('span', null, m[team]), h('b', null, score ? String(score[team]) : '', pens ? h('i', null, ` (${pens[team]})`) : null));
  };
  return h('a', { class: 'match', href: `#/m/${m.no}/${isEa && st.ea ? 'ea' : defaultStep(st.status)}` },
    h('div', { class: 'match-top' }, h('span', null, `№ ${row.no} · ${row.time} · ${isEa ? t.stages.ea : t.stages.futsal}`), badge(status)),
    side('home'), side('away'),
    st.lock && !isEa && !isGuest() ? h('small', { class: 'muted' }, t.match.ledBy(st.lock.name)) : null);
}

function scheduleScreen(tour) {
  const canLead = !isGuest();
  const byNo = {};
  for (const x of tour.timeline) if (x.m) byNo[x.r.no] = { m: x.m, ea: x.isEa };
  // Зритель видит всё по времени, секретарь — только то, что ещё не сыграно
  const ahead = tour.timeline.filter((x) => !canLead || !x.done);
  const auto = ahead.some((x) => x.m) ? 'now' : 'playoff';
  const active = stage || auto;
  const stageOf = (r) => (r.no <= 12 ? 'ea' : r.no <= 24 ? 'futsal' : 'playoff');
  const rows = active === 'now' ? ahead.map((x) => x.r)
    : active === 'playoff' ? store.boot.schedule.filter((r) => stageOf(r) === active)
      : tour.timeline.filter((x) => (active === 'mine' ? x.m && api.isMine(x.m.no) : stageOf(x.r) === active)).map((x) => x.r);
  const block = (title, list) => list.length
    ? h('section', null, h('h2', null, title), list.map((r) => {
      const x = byNo[r.no];
      if (!x) return h('div', { class: 'match' }, h('div', { class: 'match-top' }, h('span', null, `№ ${r.no} · ${r.time}`)), h('div', { class: 'side' }, h('span', null, r.stage)));
      const st = tour.states[x.m.no];
      return [r.no > 24 && (x.ea || active === 'now') ? h('h3', null, t.playoff[x.m.no]) : null, matchCard(r, x.m, st, x.ea)];
    }))
    : null;
  return [
    h('div', { class: 'seg stages' }, ['now', 'ea', 'futsal', 'playoff'].concat(canLead ? ['mine'] : []).map((s) =>
      button(s === 'now' && !canLead ? t.watch.stageNow : t.stages[s], () => { stage = s === auto ? null : s; render(); window.scrollTo(0, 0); }, s === active ? 'on' : '', { 'aria-pressed': String(s === active) }))),
    rows.length ? null : h('p', { class: 'empty' }, t.noMine),
    active === 'now' ? block(t.blocks.now, rows) : [
    block(t.blocks.ea, rows.filter((r) => r.no <= 12)),
    block(t.blocks.futsal, rows.filter((r) => r.no > 12 && r.no <= 24)),
    block(t.blocks.playoff, rows.filter((r) => r.no > 24 && byNo[r.no])),
    block(t.blocks.award, rows.filter((r) => !byNo[r.no]))],
    canLead ? button(t.watch.asGuest, () => { asGuest = true; render(); window.scrollTo(0, 0); }, 'ghost') : null,
    h('p', { class: 'foot' }, h('a', { href: '#/me' }, t.tabs.me)),
  ];
}

// ---------- Группы и плей-офф ----------

function groupsScreen(tour) {
  return ['A', 'B'].map((g) => {
    const table = tour.tables[g];
    return h('section', null,
      h('h2', null, t.groups.name(g)),
      h('div', { class: 'card table-wrap' },
        h('table', null,
          h('thead', null, h('tr', null, h('th', null, ''), t.groups.cols.map((c) => h('th', null, c)))),
          h('tbody', null, table.rows.map((r) => h('tr', { class: r.place <= 2 && r.played ? 'lead' : '' },
            h('td', null, `${r.place}. ${r.team}`),
            [r.played, r.w, r.wp, r.lp, r.l, `${r.gf}:${r.ga}`, r.gd > 0 ? `+${r.gd}` : r.gd, h('b', null, String(r.pts))].map((v) => h('td', null, v instanceof Node ? v : String(v)))))))),
      table.needsDraw.map((teams) => h('div', { class: 'banner' }, t.groups.draw(teams))));
  }).concat(h('p', { class: 'foot muted' }, t.groups.note));
}

function playoffScreen(tour) {
  return tour.matches.filter((m) => m.playoff).map((m) => {
    const row = store.boot.schedule.find((r) => r.no === m.no);
    return h('section', null, h('h2', null, t.playoff[m.no]), matchCard(row, m, tour.states[m.no], false));
  });
}

// ---------- Админ ----------

function adminScreen(tour) {
  if (store.user.role !== 'admin') return h('p', { class: 'empty' }, t.me.role.viewer);
  const rules = store.boot.rules;
  const flag = (key, label) => h('label', { class: 'check' },
    h('input', { type: 'checkbox', checked: rules[key], onchange: (e) => guard(() => api.setSetting(key, e.target.checked)).then(render) }), h('span', null, label));
  const locks = tour.matches.filter((m) => tour.states[m.no].lock);
  const draws = ['A', 'B'].flatMap((g) => tour.tables[g].needsDraw.map((teams) => ({ g, teams })));
  const saved = ['A', 'B'].filter((g) => store.boot.draws[g]);
  return [
    accessSection(backgroundRender),
    h('section', null, h('h2', null, t.admin.rules), h('div', { class: 'card' }, flag('cardsEnabled', t.admin.cards), flag('gkPassRuleEnabled', t.admin.gk))),
    h('section', null, h('h2', null, t.admin.draw), h('div', { class: 'card' },
      draws.length ? null : h('p', { class: 'muted' }, t.admin.drawNone),
      draws.map(({ g, teams }) => {
        const order = (drawPick[g] || []).filter((x) => teams.includes(x));
        return h('div', null, h('b', null, t.groups.name(g)), h('p', { class: 'muted' }, t.admin.drawHint),
          h('div', { class: 'chips' }, teams.map((team) => {
            const i = order.indexOf(team);
            return button(i >= 0 ? `${i + 1}. ${team}` : team, () => { drawPick[g] = i >= 0 ? order.filter((x) => x !== team) : order.concat(team); render(); }, i >= 0 ? 'on' : '');
          })),
          button(t.admin.drawSave, () => guard(async () => { await api.setSetting(`draw_${g}`, order); drawPick[g] = []; }), 'primary', { disabled: order.length !== teams.length }));
      }),
      saved.map((g) => h('div', { class: 'line' }, h('span', null, `${t.groups.name(g)}: ${store.boot.draws[g].join(', ')}`), button(t.admin.drawReset, () => guard(() => api.setSetting(`draw_${g}`, null)), 'small ghost'))))),
    h('section', null, h('h2', null, t.admin.locks), h('div', { class: 'card' },
      locks.length ? null : h('p', { class: 'muted' }, t.admin.locksNone),
      locks.map((m) => {
        const { lock } = tour.states[m.no];
        return h('div', { class: 'line' }, h('span', null, `№ ${m.no} ${m.home} – ${m.away}`, h('small', { class: 'muted' }, lock.name)),
          lock.id === store.user.id ? null : button(t.match.force, async () => { if (await ask(t.match.forceConfirm(lock.name), t.match.force)) guard(() => api.takeLock(m.no, true)); }, 'small'));
      }))),
    button(t.admin.sync, () => guard(async () => {
      const s = await api.syncSchedule();
      toast(s.ok ? t.admin.synced(s.changed) : t.admin.syncFail(s.message), s.ok ? '' : 'bad');
    }), 'ghost'),
    resetSection(),
  ];
}

// ---------- Кто я ----------

function meScreen() {
  const u = tg.telegramUser();
  if (!u) return h('p', { class: 'empty' }, t.me.none);
  return h('div', { class: 'card me' },
    h('small', { class: 'muted' }, t.me.id),
    h('div', { class: 'huge' }, String(u.id)),
    h('p', null, u.username ? `@${u.username}` : u.first_name, store.user && store.user.id === String(u.id) ? ` · ${t.me.role[store.user.role]}` : ''),
    h('p', { class: 'muted' }, t.me.hint),
    button(t.me.copy, () => copy(String(u.id), t.me.copied, t.me.id), 'primary'));
}

// ---------- Фоновое обновление ----------

let nextPoll = 0;
let polling = false;
let loadError = null;

async function poll() {
  if (polling || document.hidden || Date.now() < nextPoll || !api.hasAuth() || !api.isConfigured()) return;
  const r = route();
  if (r.name === 'me' && store.boot) return;
  const inMatch = r.name === 'match' && store.boot;
  polling = true;
  // Зрителей может быть много, а Google держит до 30 запросов одновременно: место нужно секретарям
  let wait = !inMatch ? (isGuest() ? 30000 : 60000) : isGuest() ? 20000 : api.isLeader(r.no) ? 15000 : 5000;
  try {
    if (inMatch) {
      await api.loadMatch(r.no);
      await api.loadBoot(60000);
    } else await api.loadBoot(10000);
    loadError = null;
  } catch (err) {
    wait = Math.max(wait, 10000);
    loadError = err.message;
    if (!store.boot) render();
    else if (err.code !== 'network') { store.fatal = err.message; backgroundRender(); }
  } finally {
    polling = false;
    const now = route();
    nextPoll = now.name === r.name && now.no === r.no ? Date.now() + wait * (0.9 + Math.random() * 0.2) : 0;
  }
}

// ---------- Старт ----------

api.onChange((kind) => {
  if (kind === 'reset') forgetScreens();
  else if (kind === 'data') backgroundRender();
  else {
    const pill = document.getElementById('sync');
    if (pill) pill.replaceWith(syncPill());
    if (store.fatal) backgroundRender();
  }
});

start();

async function start() {
  await tg.initTelegram();
  api.setAuth(tg.initData);
  if (!location.hash.startsWith('#/')) history.replaceState(null, '', `${location.pathname}${location.search}#/schedule`);
  render();
  setInterval(poll, 400);
  setInterval(() => { for (const fn of tickers) fn(); }, 200);
  poll();
  api.flush();
  api.drainReleases();
  if (store.boot && current.name !== 'match') for (const m of store.boot.schedule) leaveMatch(m.no);
}
