import * as E from './engine.js';
import { t } from './i18n.js';
import { store, eventsOf, serverNow } from './api.js';
import { h, button, mmss, shortName } from './ui.js';
import { describe } from './match.js';

const SIDES = ['home', 'away'];
const w = t.watch;
const PLAYING = ['ea', 'half1', 'break', 'half2', 'shootout'];
const FUTSAL = ['half1', 'break', 'half2', 'shootout', 'sign', 'closed'];
const DONE = ['sign', 'closed'];

const stageName = (m) => (m.playoff ? t.playoff[m.no] : t.groups.name(m.group));
const goalMarks = (g) => [g.own ? w.own : '', g.value === 2 ? w.twice : ''].filter(Boolean).join(', ');

// «Иванов Иван – 2, Петров Пётр (за два)»
function scorersText(goals, team) {
  const count = new Map();
  for (const g of (goals || []).filter((x) => x.team === team)) {
    const marks = goalMarks(g);
    const label = `${shortName(g.player) || w.nobody}${marks ? ` (${marks})` : ''}`;
    count.set(label, (count.get(label) || 0) + 1);
  }
  return Array.from(count, ([label, n]) => (n > 1 ? `${label} – ${n}` : label)).join(', ');
}

// ---------- Главная ----------

function card(m, st) {
  const futsal = FUTSAL.includes(st.status);
  const score = futsal ? st.result : st.ea;
  const side = (team) => {
    const who = futsal ? scorersText(st.goals, team) : '';
    const pens = futsal && st.result.pens;
    return h('div', { class: `side ${DONE.includes(st.status) && st.result.winner === team ? 'won' : ''}` },
      h('span', null, m[team], who ? h('small', null, who) : null),
      h('b', null, score ? String(score[team]) : '', pens ? h('i', null, ` (${pens[team]})`) : null));
  };
  return h('a', { class: 'match', href: `#/m/${m.no}` },
    h('div', { class: 'match-top' }, h('span', null, stageName(m)), h('span', { class: `badge s-${st.status}` }, w.status[st.status])),
    side('home'), side('away'));
}

function nextRow(r, m, isEa) {
  return h('a', { class: 'match', href: `#/m/${m.no}` },
    h('div', { class: 'match-top' }, h('span', null, `${r.time} · ${isEa ? `EA FC, ${r.place}` : t.stages.futsal}`), h('span', null, stageName(m))),
    h('div', { class: 'side' }, h('span', null, `${m.home} – ${m.away}`)));
}

export function homeScreen(tour) {
  const { matches, states } = tour;
  const at = (m) => states[m.no];
  const playing = matches.filter((m) => PLAYING.includes(at(m).status));
  const waiting = matches.filter((m) => !m.playoff && ['draft', 'ready'].includes(at(m).status));
  const done = matches.filter((m) => DONE.includes(at(m).status)).reverse();
  const next = store.boot.schedule.flatMap((r) => {
    const ea = matches.find((m) => m.eaNo === r.no);
    const m = ea || matches.find((x) => x.no === r.no);
    if (!m || PLAYING.includes(at(m).status) || DONE.includes(at(m).status) || (ea && at(m).ea)) return [];
    return [nextRow(r, m, Boolean(ea))];
  }).slice(0, 3);
  const block = (title, nodes) => (nodes.length ? h('section', null, h('h2', null, title), nodes) : null);
  return [
    playing.length ? block(w.now, playing.map((m) => card(m, at(m)))) : h('p', { class: 'empty' }, w.nothing),
    block(w.next, next),
    block(w.results, done.map((m) => card(m, at(m)))),
    block(w.ea, waiting.map((m) => card(m, at(m)))),
    h('p', { class: 'foot muted' }, w.refresh),
    h('p', { class: 'foot' }, h('a', { href: '#/me' }, t.tabs.me)),
  ];
}

// ---------- Бомбардиры ----------

export function scorersScreen({ matches, states }) {
  const found = new Map();
  for (const m of matches) {
    for (const g of states[m.no].goals || []) {
      if (g.own || !g.player) continue;
      const key = `${m[g.team]}|${g.player}`;
      const row = found.get(key) || { player: g.player, team: m[g.team], n: 0 };
      row.n += 1;
      found.set(key, row);
    }
  }
  const rows = Array.from(found.values()).sort((a, b) => b.n - a.n || a.player.localeCompare(b.player, 'ru'));
  return h('section', null, h('h2', null, w.scorers),
    rows.length ? h('div', { class: 'card' }, rows.map((r) => h('div', { class: 'line' }, h('span', null, shortName(r.player), h('small', { class: 'muted' }, r.team)), h('b', { class: 'num' }, String(r.n))))) : h('p', { class: 'empty' }, w.scorersNone),
    h('p', { class: 'foot muted' }, w.scorersNote));
}

// ---------- Матч ----------

let view = 'feed';

export function watchScreen(m, ctx) {
  const { rules, states } = store.boot;
  const loaded = Boolean(store.matches[m.no]);
  const events = E.live(eventsOf(m.no));
  const st = loaded ? E.matchSummary(events, rules) : states[m.no] || { status: 'new' };
  const c = { m, rules, events };
  const tab = (id) => button(w.views[id], () => { view = id; ctx.render(); }, id === view ? 'on' : '', { 'aria-pressed': String(id === view) });
  return [
    h('p', { class: 'match-title muted' }, `${stageName(m)} · ${m.time}`),
    board(c, st, ctx),
    m.ready ? [
      h('div', { class: 'seg' }, tab('feed'), tab('squads')),
      !loaded ? h('p', { class: 'empty' }, t.loading) : view === 'feed' ? timeline(c) : squads(c),
    ] : h('div', { class: 'banner' }, t.match.notReady),
  ];
}

function board({ m, rules, events }, st, ctx) {
  const futsal = FUTSAL.includes(st.status);
  const score = futsal ? st.result : st.ea;
  const state = h('span', { class: `badge s-${st.status}` }, w.status[st.status]);
  if (['half1', 'half2'].includes(st.status) && events.length) {
    ctx.tick(() => {
      const k = E.clockState(events, serverNow());
      const left = rules.futsal.halfSec - Math.floor(k.sec);
      state.textContent = left <= 0 ? w.over(k.half) : k.running ? w.left(k.half, mmss(left)) : w.paused(k.half, mmss(left));
    });
  }
  const part = (title, value) => h('div', { class: 'line' }, h('span', { class: 'muted' }, title), h('b', null, value));
  const fouls = (half) => { const f = E.foulsOf(events, half, rules); return `${f.home} – ${f.away}`; };
  const half = E.currentHalf(events);
  const plain = futsal && st.result.method !== 'tech' && st.ea;
  return h('section', { class: 'card board' },
    h('div', { class: 'score-line' }, h('span', null, m.home), h('b', null, score ? `${score.home}:${score.away}` : '–'), h('span', null, m.away)),
    h('p', { class: 'center' }, state),
    DONE.includes(st.status) && st.result.winner ? h('p', { class: 'ok center' }, w.won(m[st.result.winner], st.result.method === 'pens'), st.result.method === 'tech' ? `, ${w.tech}` : '') : null,
    plain ? h('div', { class: 'parts' },
      part(w.parts.ea, `${st.ea.home}:${st.ea.away}`),
      part(w.parts.futsal, `${st.result.home - st.ea.home}:${st.result.away - st.ea.away}`),
      st.result.pens ? part(w.parts.pens, `${st.result.pens.home}:${st.result.pens.away}`) : null,
      half && !DONE.includes(st.status) ? part(`${w.parts.fouls}, ${t.futsal.half(half)}`, fouls(half)) : null) : null,
    st.ea && !DONE.includes(st.status) ? h('p', { class: 'muted center hint' }, w.note) : null);
}

function timeline(c) {
  const goals = E.goalDetails(c.events, c.rules);
  const shown = ['ea_score', 'period', 'goal', 'ten_m', 'yellow', 'red', 'card_play', 'shootout', 'tech_loss', 'adjust'];
  const rows = c.events.filter((e) => shown.includes(e.type)).reverse().map((e) => {
    const goal = goals.find((g) => g.event_id === e.event_id);
    if (!e.team) return h('div', { class: 'moment middle' }, describe(c, e, goals));
    const side = goal ? goal.team : e.team;
    const text = goal
      ? [h('b', null, shortName(e.player) || w.nobody), h('small', null, [e.type === 'ten_m' ? t.feed.ten_m(true) : e.data.via_card ? t.feed.via[e.data.via_card] : '', goalMarks(goal)].filter(Boolean).join(', '))]
      : [h('span', null, describe(c, e, goals)), h('small', null, shortName(e.player))];
    return h('div', { class: `moment ${side} ${goal ? 'goal' : ''} ev-${e.type}` },
      h('div', null, text),
      h('div', { class: 'at' }, goal ? h('b', null, `${goal.score.home}:${goal.score.away}`) : null, h('small', null, e.type === 'shootout' ? '' : `${t.feed.half(e.half)} ${mmss(e.clock_sec)}`)));
  });
  return h('section', { class: 'card moments' }, rows.length ? rows : h('p', { class: 'muted center' }, w.quiet));
}

function squads(c) {
  const { lineup } = E.lineupState(c.events);
  const goals = E.goalDetails(c.events, c.rules);
  const count = (type, team, name) => c.events.filter((e) => e.type === type && e.team === team && e.player === name).length;
  return [
    lineup ? null : h('p', { class: 'muted hint' }, w.noSquad),
    SIDES.map((team) => {
      const roster = store.boot.teams[c.m[team]] || [];
      const names = lineup && lineup[team].length ? lineup[team] : roster.map((p) => p.name);
      return h('section', { class: 'card' }, h('h2', null, c.m[team]), names.map((name) => {
        const n = goals.filter((g) => !g.own && g.team === team && g.player === name).length;
        const info = [
          roster.some((p) => p.captain && p.name === name) ? w.captain : '',
          lineup && lineup.ea_players[team].includes(name) ? w.parts.ea : '',
          count('yellow', team, name) ? t.feed.yellow.toLowerCase() : '',
          count('red', team, name) ? t.feed.red.toLowerCase() : '',
        ].filter(Boolean).join(' · ');
        return h('div', { class: 'line' }, h('span', null, shortName(name), info ? h('small', { class: 'muted' }, info) : null), n ? h('b', null, w.goals(n)) : null);
      }));
    }),
  ];
}
