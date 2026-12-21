import { t } from './i18n.js';
import { haptic } from './telegram.js';
import * as E from './engine.js';
import { store, eventsOf, stateOf, addEvent, voidEvent, serverNow, isLeader, lockOf, takeLock, releaseLock } from './api.js';
import { h, button, sheet, ask, toast, guard, copy, mmss, shortName, beep } from './ui.js';

const SIDES = ['home', 'away'];

export function defaultStep(status) {
  return { new: 'lineup', lineup: 'lineup', ea: 'ea', draft: 'draft', ready: 'futsal', half1: 'futsal', break: 'futsal', half2: 'futsal', shootout: 'pens', sign: 'final', closed: 'final' }[status];
}

// Черновики экранов до записи события
function draftStore(key, init) {
  const name = `labnight:${key}`;
  let value;
  try {
    value = JSON.parse(localStorage.getItem(name)) || init();
  } catch {
    value = init();
  }
  return {
    value,
    save: () => { try { localStorage.setItem(name, JSON.stringify(value)); } catch { /* черновик останется в памяти до перерисовки */ } },
    clear: () => localStorage.removeItem(name),
  };
}

// ---------- Контекст матча ----------

function context(m, ctx) {
  const rules = store.boot.rules;
  const events = eventsOf(m.no);
  const state = stateOf(m.no);
  const status = E.statusOf(events, rules);
  const admin = store.user.role === 'admin';
  const edit = isLeader(m.no) && (status !== 'closed' || admin);
  const clock = () => E.clockState(eventsOf(m.no), serverNow());
  const stamp = () => {
    const c = clock();
    return { half: c.half, clock_sec: Math.floor(c.sec) };
  };
  const roster = (team) => (store.boot.teams[m[team]] || []).map((p) => p.name);
  const squad = (team) => {
    const { lineup } = E.lineupState(events);
    return lineup && lineup[team].length ? lineup[team] : roster(team);
  };

  // Любая правка после подписи снимает подписи
  const unlockSigned = async () => {
    const signs = E.live(eventsOf(m.no)).filter((e) => e.type === 'sign');
    if (!signs.length || E.statusOf(eventsOf(m.no), rules) === 'closed') return true;
    if (!(await ask(t.match.resign))) return false;
    signs.forEach((e) => voidEvent(m.no, e.event_id));
    return true;
  };
  const emit = async (type, fields) => {
    if (!['sign', 'close'].includes(type) && !(await unlockSigned())) return null;
    haptic('light');
    return addEvent(m.no, type, fields);
  };
  const cancel = async (id) => {
    if (!(await unlockSigned())) return;
    haptic('warning');
    voidEvent(m.no, id);
  };
  return { m, ctx, rules, events, state, status, admin, edit, clock, stamp, roster, squad, emit, cancel };
}

const cardTitle = (c, id) => E.cardRule(c.rules, id).title;

// ---------- Экран матча ----------

export function matchScreen(m, step, ctx) {
  const c = context(m, ctx);
  const current = step || defaultStep(c.status);
  const steps = ['lineup', 'ea'].concat(c.rules.cardsEnabled ? ['draft'] : [], ['futsal'], c.status === 'shootout' || E.shootoutState(c.events, c.rules).kicks.length ? ['pens'] : [], ['final']);
  const screens = { lineup: lineupStep, ea: eaStep, draft: draftStep, futsal: futsalStep, pens: pensStep, final: finalStep };
  const known = m.ready;
  const nodes = [
    h('p', { class: 'match-title muted' }, `${m.playoff ? t.playoff[m.no] : t.groups.name(m.group)} · ${t.match.title(m.no, m.eaNo)}`),
    known ? leadBar(c) : h('div', { class: 'banner' }, t.match.notReady),
    current === 'futsal' ? null : scoreLine(c),
    h('nav', { class: 'steps' }, steps.map((s) => h('a', { href: `#/m/${m.no}/${s}`, class: s === current ? 'on' : '' }, t.match.steps[s]))),
    (screens[current] || finalStep)(c),
  ];
  const canTake = known && !c.edit && store.user.role !== 'viewer' && !lockOf(m.no) && (c.status !== 'closed' || c.admin);
  if (canTake) ctx.main(t.match.lead, () => guard(() => takeLock(m.no)));
  return nodes;
}

function leadBar(c) {
  const lock = lockOf(c.m.no);
  if (c.edit) {
    return h('div', { class: 'lead mine' }, h('span', null, t.match.leading),
      button(t.futsal.more, () => moreSheet(c), 'small'),
      button(t.match.release, () => guard(() => releaseLock(c.m.no)), 'small ghost'));
  }
  if (c.status === 'closed') return h('div', { class: 'lead' }, h('span', null, t.match.closed));
  if (!lock) return h('div', { class: 'lead' }, h('span', null, t.match.view));
  return h('div', { class: 'lead' }, h('span', null, t.match.ledBy(lock.name)),
    c.admin ? button(t.match.force, async () => { if (await ask(t.match.forceConfirm(lock.name), t.match.force)) guard(() => takeLock(c.m.no, true)); }, 'small') : null);
}

function scoreLine(c) {
  const r = E.resultOf(c.events, c.rules);
  const has = E.eaScoreOf(c.events) || r.method === 'tech';
  return h('div', { class: 'score-line' }, h('span', null, c.m.home), h('b', null, has ? E.resultText(r) : '–'), h('span', null, c.m.away));
}

// ---------- Заявка ----------

function lineupStep(c) {
  const { lineup, confirmed } = E.lineupState(c.events);
  const last = E.live(c.events).filter((e) => e.type === 'lineup').pop();
  const all = { home: c.roster('home'), away: c.roster('away') };
  const fromEvent = () => lineup || { home: all.home, away: all.away, ea_players: { home: [], away: [] } };
  const draft = c.edit ? draftStore(`lineup:${c.m.no}:${last ? last.event_id : 'new'}`, () => JSON.parse(JSON.stringify(fromEvent()))) : { value: fromEvent() };
  const { value } = draft;
  const { min, max } = c.rules.lineup;

  const toggle = (list, name) => {
    const i = list.indexOf(name);
    if (i >= 0) list.splice(i, 1);
    else list.push(name);
  };
  const confirm = async (team) => {
    const warn = [];
    if (value[team].length < min || value[team].length > max) warn.push(t.lineup.warnSize(min, max));
    if (value.ea_players[team].length < c.rules.ea.minPlayers) warn.push(t.lineup.warnEa(c.rules.ea.minPlayers));
    if (warn.length && !(await ask(`${c.m[team]}: ${warn.join(', ')}`, t.lineup.anyway))) return;
    const other = E.other(team);
    // Неподтверждённая правка чужой заявки не должна уехать вместе с этой
    const base = lineup && confirmed[other] ? { [other]: lineup[other], ea: lineup.ea_players[other] } : { [other]: value[other], ea: value.ea_players[other] };
    const data = { [team]: value[team], [other]: base[other], ea_players: { [team]: value.ea_players[team], [other]: base.ea } };
    if (!(await c.emit('lineup', { data }))) return;
    draft.clear();
    await c.emit('lineup_confirmed', { team });
  };
  const same = (team) => lineup && JSON.stringify([lineup[team], lineup.ea_players[team]]) === JSON.stringify([value[team], value.ea_players[team]]);

  if (c.edit && confirmed.home && confirmed.away && !E.eaScoreOf(c.events)) c.ctx.main(t.lineup.next, () => c.ctx.go(`m/${c.m.no}/ea`));
  return [
    c.edit ? h('p', { class: 'muted hint' }, t.lineup.hint) : null,
    SIDES.map((team) => {
      const captain = (store.boot.teams[c.m[team]] || []).filter((p) => p.captain).map((p) => p.name)[0];
      const names = all[team].concat(value[team].filter((n) => !all[team].includes(n)));
      const done = confirmed[team] && same(team);
      return h('section', { class: 'card' },
        h('div', { class: 'line' }, h('h2', null, c.m[team]), h('small', { class: 'muted' }, `${t.lineup.onMatch(value[team].length)} · ${t.lineup.eaCount(value.ea_players[team].length)}`)),
        names.map((name) => {
          const inTeam = value[team].includes(name);
          const inEa = value.ea_players[team].includes(name);
          return h('div', { class: `player ${inTeam ? '' : 'out'}` },
            h('label', { class: 'check' },
              h('input', { type: 'checkbox', checked: inTeam, disabled: !c.edit, onchange: () => {
                toggle(value[team], name);
                if (inTeam && inEa) toggle(value.ea_players[team], name);
                draft.save();
                c.ctx.render();
              } }),
              h('span', null, name, name === captain ? h('small', { class: 'muted' }, ` ${t.lineup.captain}`) : null)),
            button(t.lineup.ea, () => {
              toggle(value.ea_players[team], name);
              if (!inTeam && !inEa) toggle(value[team], name);
              draft.save();
              c.ctx.render();
            }, `chip ${inEa ? 'on' : ''}`, { disabled: !c.edit, 'aria-pressed': String(inEa) }));
        }),
        done ? h('p', { class: 'ok' }, `✓ ${t.lineup.confirmed}`) : c.edit ? button(t.lineup.confirm, () => confirm(team), 'primary') : null);
    }),
  ];
}

// ---------- EA FC ----------

function eaStep(c) {
  const ea = E.live(c.events).filter((e) => e.type === 'ea_score').pop();
  if (!c.edit) return h('p', { class: 'empty' }, ea ? `${t.ea.done}: ${ea.data.home}:${ea.data.away}` : t.ea.waiting);
  const draft = draftStore(`ea:${c.m.no}:${ea ? ea.event_id : 'new'}`, () => (ea ? JSON.parse(JSON.stringify(ea.data)) : { home: 0, away: 0, pause_penalties: { home: 0, away: 0 } }));
  const v = draft.value;
  const change = (team, by, pause) => {
    v[team] = Math.max(0, v[team] + by);
    if (pause) v.pause_penalties[team] += 1;
    v.pause_penalties[team] = Math.min(v.pause_penalties[team], v[team]);
    haptic('light');
    draft.save();
    c.ctx.render();
  };
  const saved = ea && ea.data.home === v.home && ea.data.away === v.away;
  if (!saved) {
    c.ctx.main(ea ? t.ea.save : t.ea.finish, async () => {
      if (!(await ask(t.ea.confirm(`${v.home}:${v.away}`), ea ? t.ea.save : t.ea.finish))) return;
      if (!(await c.emit('ea_score', { data: JSON.parse(JSON.stringify(v)) }))) return;
      draft.clear();
      if (c.m.playoff) c.ctx.go(`m/${c.m.no}/${defaultStep(E.statusOf(eventsOf(c.m.no), c.rules))}`);
    });
  }
  return [
    h('div', { class: 'cols' }, SIDES.map((team) => h('section', { class: 'card stepper' },
      h('h2', null, c.m[team]),
      h('div', { class: 'huge' }, String(v[team])),
      h('div', { class: 'row' }, button('−', () => change(team, -1), 'big', { 'aria-label': `−1 ${c.m[team]}` }), button('+', () => change(team, 1), 'big primary', { 'aria-label': `+1 ${c.m[team]}` })),
      button(t.ea.pause, () => change(team, c.rules.ea.pausePenalty, true), 'small ghost wrap'),
      v.pause_penalties[team] ? h('small', { class: 'muted' }, t.ea.pauses(v.pause_penalties[team])) : null))),
    saved ? h('p', { class: 'ok center' }, `✓ ${t.ea.done}`) : null,
    saved && waitsFutsal(c) ? betweenPanel(c) : null,
  ];
}

// ---------- Между EA FC и футзалом ----------
// В группах сначала играются все матчи EA FC, футзал тех же пар идёт позже

export function waitsFutsal(c) {
  return !c.m.playoff && ['draft', 'ready'].includes(c.status);
}

function nextUp(c, drafted) {
  const { matches, states } = c.ctx.tour;
  const free = (m) => { const lock = lockOf(m.no); return !lock || lock.id === store.user.id; };
  const group = matches.filter((m) => !m.playoff && free(m));
  const ea = group.filter((m) => m.no !== c.m.no && ['new', 'lineup', 'ea'].includes(states[m.no].status));
  const later = ea.filter((m) => m.eaNo > c.m.eaNo);
  const next = later.find((m) => m.eaPlace === c.m.eaPlace) || later[0] || ea[0];
  if (next) return { m: next, step: defaultStep(states[next.no].status), text: t.ea.next(next) };
  const futsal = drafted ? c.m : group.find((m) => ['draft', 'ready'].includes(states[m.no].status));
  return futsal ? { m: futsal, step: drafted ? 'futsal' : defaultStep(states[futsal.no].status), text: t.ea.nextFutsal(futsal) } : null;
}

function betweenPanel(c, drafted) {
  const next = nextUp(c, drafted);
  if (next) c.ctx.main(next.text, () => c.ctx.go(`m/${next.m.no}/${next.step}`));
  const pickCards = c.status === 'draft';
  return h('section', { class: 'card' },
    h('h2', null, t.ea.later(c.m)),
    drafted && next.m.no !== c.m.no ? button(t.ea.nextFutsal(c.m), () => c.ctx.go(`m/${c.m.no}/futsal`)) : null,
    pickCards ? [h('p', { class: 'muted' }, t.ea.cards), button(t.ea.cardsNow, () => c.ctx.go(`m/${c.m.no}/draft`))] : null,
    h('p', { class: 'muted' }, t.ea.free),
    button(t.ea.list, () => c.ctx.list(), 'ghost'));
}

// ---------- Драфт ----------

const firstPick = {};

function draftStep(c) {
  if (!E.eaScoreOf(c.events)) return h('p', { class: 'empty' }, t.draft.waitEa);
  const d = E.draftState(c.events, c.rules, firstPick[c.m.no]);
  const owner = (id) => (d.picks.find((p) => p.card === id) || {}).team;
  const between = d.done && c.edit && waitsFutsal(c);
  if (d.done && c.edit && c.m.playoff && c.status === 'ready') c.ctx.main(t.draft.next2, () => c.ctx.go(`m/${c.m.no}/futsal`));
  return [
    d.needsManual
      ? h('div', { class: 'banner' }, h('p', null, t.draft.who), c.edit ? h('div', { class: 'row' }, SIDES.map((s) => button(c.m[s], () => { firstPick[c.m.no] = s; c.ctx.render(); }, 'primary'))) : null)
      : h('div', { class: `turn ${d.done ? '' : 'live'}` }, d.done ? t.draft.done : t.draft.next(c.m[d.next], d.picks.length + 1)),
    h('div', { class: 'cards' }, c.rules.cards.set.map((card) => {
      const team = owner(card.id);
      const free = !team && !d.done;
      return h('button', { type: 'button', class: `tile ${team ? 'taken' : ''} ${free && d.next && c.edit ? 'live' : ''}`, disabled: !free || !d.next || !c.edit, onclick: () => c.emit('card_pick', { team: d.next, data: { card: card.id } }) },
        h('b', null, card.title), h('small', null, card.hint), team ? h('em', null, c.m[team]) : d.done ? h('em', { class: 'muted' }, t.draft.left) : null);
    })),
    c.edit && d.picks.length && !E.currentHalf(c.events) ? button(t.draft.undo, () => c.cancel(d.picks[d.picks.length - 1].event_id), 'ghost') : null,
    between ? betweenPanel(c, true) : null,
  ];
}

// ---------- Футзал ----------

const alerted = new Set();

function futsalStep(c) {
  const { halfSec, foulWarnFrom, tenMeterFrom } = c.rules.futsal;
  const now = c.clock();
  const score = E.scoreOf(c.events, c.rules);
  const fouls = E.foulsOf(c.events, now.half || 1, c.rules);
  const play = now.half > 0 && !now.ended;
  const live = c.edit && now.half > 0 && c.status !== 'closed';

  const time = h('div', { class: 'clock' });
  const passed = h('div', { class: 'passed' });
  const strip = h('div', { class: 'effects' });
  let stripKey = '';

  c.ctx.tick(() => {
    const k = c.clock();
    const left = halfSec - Math.floor(k.sec);
    time.textContent = k.half && !k.ended ? mmss(left) : mmss(halfSec);
    time.className = `clock ${k.running ? 'run' : ''} ${play && left <= 0 ? 'over' : ''}`;
    passed.textContent = !k.half ? t.futsal.before : k.ended ? (k.half === 1 ? t.futsal.breakTime : t.futsal.finished)
      : [t.futsal.half(k.half), k.running ? (left <= 0 ? t.futsal.over : null) : t.futsal.paused(k.reason), t.futsal.passed(mmss(k.sec))].filter(Boolean).join(' · ');
    const effects = E.activeEffects(c.events, k.sec, c.rules);
    const key = effects.map((x) => x.id + Math.ceil(x.remaining)).join();
    if (key !== stripKey) {
      stripKey = key;
      strip.replaceChildren(...effects.map((x) => h('div', { class: `effect ${x.remaining <= c.rules.cards.alertBeforeEndSec ? 'hot' : ''}` }, h('span', null, effectLabel(c, x)), h('b', null, mmss(Math.ceil(x.remaining))))));
    }
    if (!k.running || !c.edit) return;
    const signal = (id, sec) => {
      if (alerted.has(id)) return;
      alerted.add(id);
      haptic('warning');
      beep(sec);
    };
    effects.filter((x) => x.remaining <= c.rules.cards.alertBeforeEndSec).forEach((x) => signal(x.id, 0.15));
    if (left <= 0) signal(`${c.m.no}:${k.half}:end`, 0.8);
  });

  const period = (half, action) => c.emit('period', { half, clock_sec: action === 'end' ? Math.floor(c.clock().sec) : 0, data: { action } });
  if (c.edit && c.status !== 'closed') {
    if (!now.half) c.ctx.main(t.futsal.start1, () => period(1, 'start'));
    else if (now.ended && now.half === 1) c.ctx.main(t.futsal.start2, () => period(2, 'start'));
    else if (c.status === 'shootout') c.ctx.main(t.futsal.toPens, () => c.ctx.go(`m/${c.m.no}/pens`));
    else if (c.status === 'sign') c.ctx.main(t.futsal.toFinal, () => c.ctx.go(`m/${c.m.no}/final`));
  }

  const controls = c.edit && play ? h('div', { class: 'row clock-row' },
    now.running
      ? button(t.futsal.pause, () => pauseSheet(c), 'small')
      : button(t.futsal.resume, () => c.emit('clock', { half: now.half, clock_sec: Math.floor(now.sec), data: { action: 'resume' } }), 'small primary'),
    button(t.futsal.end, async () => {
      const k = c.clock();
      const left = halfSec - k.sec;
      if (left > 0 && !(await ask(t.futsal.endConfirm(mmss(left)), t.futsal.end))) return;
      period(k.half, 'end');
    }, 'small ghost')) : null;

  const foulBox = (team) => h('div', { class: `fouls ${fouls[team] >= foulWarnFrom ? 'bad' : ''}` }, `${t.futsal.fouls} ${fouls[team]}`, fouls[team] >= tenMeterFrom ? h('b', null, t.futsal.ten) : null);

  const column = (team) => {
    const cards = E.cardsOf(c.events, team);
    const kicks = fouls[E.other(team)] >= tenMeterFrom;
    return h('section', { class: 'team-col' },
      button(t.futsal.goal, () => goalSheet(c, team), 'primary goal', { 'aria-label': `${t.futsal.goal} ${c.m[team]}` }),
      button(t.futsal.foul, () => addFoul(c, team), 'big', { 'aria-label': `${t.futsal.foul} ${c.m[team]}` }),
      c.rules.cardsEnabled ? button(`${t.futsal.card} ▾ ${cards.left.length}`, () => cardSheet(c, team), '', { disabled: !cards.left.length }) : null,
      button(`${t.futsal.yellow} / ${t.futsal.red}`, () => bookSheet(c, team)),
      kicks ? button(t.futsal.ten, () => tenSheet(c, E.other(team), fouls[E.other(team)]), 'warn') : null);
  };

  return [
    h('div', { class: 'board' },
      h('div', { class: 'board-row' },
        h('div', { class: 'board-team' }, h('span', null, c.m.home), foulBox('home')),
        h('div', { class: 'board-score' }, `${score.home}:${score.away}`),
        h('div', { class: 'board-team' }, h('span', null, c.m.away), foulBox('away'))),
      time, passed, controls),
    strip,
    live ? h('div', { class: 'cols' }, SIDES.map(column)) : null,
    c.edit && c.status !== 'closed' ? h('div', { class: 'cols' }, SIDES.map((team) => button(`${t.futsal.subs}: ${E.onFieldOf(c.events, team).length}`, () => subsSheet(c, team), 'small ghost', { 'aria-label': `${t.futsal.subs} ${c.m[team]}` }))) : null,
    c.rules.gkPassRuleEnabled && live ? h('p', { class: 'muted hint center' }, t.futsal.gkRule) : null,
    feed(c),
  ];
}

function effectLabel(c, x) {
  const team = c.m[x.team];
  const opp = c.m[E.other(x.team)];
  if (x.kind === 'red') return t.effect.red(team);
  if (x.card === 'numbers') return x.variant === '-1' ? t.effect.minus(team, opp, shortName(x.target_player)) : t.effect.plus(team);
  return t.effect[x.card](team, opp);
}

function pauseSheet(c) {
  const at = c.stamp();
  sheet(t.futsal.pauseTitle, (s) => [
    h('p', { class: 'muted' }, t.futsal.pauseHint),
    t.futsal.pauseReasons.map((reason) => button(reason, () => { s.close(); c.emit('clock', Object.assign({}, at, { data: { action: 'pause', reason } })); }, 'big')),
  ]);
}

function playerButtons(names, onPick, selected) {
  return h('div', { class: 'players' }, names.map((n) => button(shortName(n), () => onPick(n), n === selected ? 'on' : '')), button(t.unknown, () => onPick(null), 'ghost'));
}

function goalSheet(c, team) {
  const at = c.stamp();
  let own = false;
  sheet(t.futsal.whoScored(c.m[team]), (s) => {
    const from = own ? E.other(team) : team;
    return [
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: own, onchange: () => { own = !own; s.draw(); } }), h('span', null, t.futsal.own)),
      playerButtons(c.squad(from), async (player) => {
        s.close();
        if (await c.emit('goal', Object.assign({}, at, { team: from, player, data: own ? { own_goal: true } : {} }))) scored(c);
      }),
    ];
  });
}

function scored(c) {
  const score = E.scoreOf(eventsOf(c.m.no), c.rules);
  haptic('success');
  toast(`${t.futsal.goal}! ${score.home}:${score.away}`);
}

async function addFoul(c, team) {
  const at = c.stamp();
  if (!(await c.emit('foul', Object.assign({ team }, at)))) return;
  const n = E.foulsOf(eventsOf(c.m.no), at.half, c.rules)[team];
  if (n >= c.rules.futsal.tenMeterFrom) {
    haptic('warning');
    tenSheet(c, team, n);
  }
}

function tenSheet(c, offender, n) {
  const team = E.other(offender);
  const at = c.stamp();
  let shooter = null;
  const save = async (s, ok) => {
    s.close();
    if ((await c.emit('ten_m', Object.assign({}, at, { team, player: shooter, data: { scored: ok } }))) && ok) scored(c);
  };
  sheet(t.futsal.tenTitle(c.m[team], n), (s) => [
    h('p', { class: 'muted' }, t.futsal.shooter),
    playerButtons(c.squad(team), (p) => { shooter = p; s.draw(); }, shooter),
    h('div', { class: 'row' }, button(t.futsal.scored, () => save(s, true), 'primary big'), button(t.futsal.missed, () => save(s, false), 'big')),
    button(t.futsal.noKick, () => s.close(), 'ghost'),
  ]);
}

function bookSheet(c, team) {
  const at = c.stamp();
  let kind = 'yellow';
  sheet(c.m[team], (s) => [
    h('div', { class: 'seg' }, ['yellow', 'red'].map((k) => button(t.feed[k], () => { kind = k; s.draw(); }, `${k} ${k === kind ? 'on' : ''}`))),
    playerButtons(c.squad(team), async (player) => {
      s.close();
      if (!(await c.emit(kind, Object.assign({ team, player }, at)))) return;
      if (kind === 'yellow' && player && E.yellowsOf(eventsOf(c.m.no), team, player) === 2 && (await ask(t.futsal.second(shortName(player)), t.feed.red, 'danger'))) {
        c.emit('red', Object.assign({ team, player }, at));
      }
    }),
  ]);
}

function subsSheet(c, team) {
  sheet(`${t.futsal.subs}: ${c.m[team]}`, (s) => {
    const on = E.onFieldOf(eventsOf(c.m.no), team);
    const { lineup } = E.lineupState(c.events);
    const ea = lineup ? lineup.ea_players[team] : [];
    return [
      h('p', { class: 'muted' }, t.futsal.subsHint),
      h('div', { class: 'players' }, c.squad(team).map((p) => button(`${shortName(p)}${ea.includes(p) ? ' · EA' : ''}`, async () => {
        await c.emit(on.includes(p) ? 'sub_off' : 'sub_on', Object.assign({ team, player: p }, c.stamp()));
        s.draw();
      }, on.includes(p) ? 'on' : '', { 'aria-pressed': String(on.includes(p)) }))),
    ];
  });
}

function cardSheet(c, team) {
  let card = null;
  let variant = null;
  let player = null;
  sheet(t.play.title(c.m[team]), (s) => {
    const events = eventsOf(c.m.no);
    if (!card) {
      return E.cardsOf(events, team).left.map((id) => {
        const rule = E.cardRule(c.rules, id);
        return h('button', { type: 'button', class: 'tile live', onclick: () => { card = id; s.draw(); } }, h('b', null, rule.title), h('small', null, rule.hint));
      });
    }
    const rule = E.cardRule(c.rules, card);
    const variants = card === 'numbers' ? t.play.numbers : card === 'shot' ? t.play.shotKind : null;
    const issues = E.validateCardPlay(events, team, card, c.stamp().clock_sec, c.rules);
    const pickFrom = card === 'shot' ? team : variant === '-1' ? E.other(team) : null;
    const ready = !variants || variant;
    return [
      h('b', null, rule.title), h('p', { class: 'muted' }, `${rule.hint}. ${t.play.condition}`),
      variants ? h('div', { class: 'seg' }, Object.keys(variants).map((k) => button(variants[k], () => { variant = k; player = null; s.draw(); }, k === variant ? 'on' : ''))) : null,
      pickFrom && ready ? [h('p', { class: 'muted' }, card === 'shot' ? t.play.shooter : t.play.leaves), playerButtons(c.squad(pickFrom), (p) => { player = p; s.draw(); }, player)] : null,
      issues.length ? h('div', { class: 'banner bad' }, issues.map((i) => h('p', null, t.play.issues[i]))) : null,
      button(issues.length ? t.play.force : t.play.apply, async () => {
        s.close();
        const at = c.stamp();
        const data = { card };
        if (variant) data.variant = variant;
        if (player) data.target_player = player;
        if (!(await c.emit('card_play', Object.assign({ team, data }, at)))) return;
        haptic('success');
        if (card !== 'shot') return;
        sheet(`${t.play.shotKind[variant]}: ${c.m[team]}`, (r) => h('div', { class: 'row' },
          button(t.futsal.scored, async () => { r.close(); if (await c.emit('goal', Object.assign({ team, player, data: { via_card: variant } }, at))) scored(c); }, 'primary big'),
          button(t.futsal.missed, () => r.close(), 'big')));
      }, issues.length ? 'danger big' : 'primary big', { disabled: !ready }),
    ];
  });
}

// ---------- Ещё ----------

function moreSheet(c) {
  const textSheet = (title, team, extra) => {
    let text = '';
    sheet(title, (s) => [
      h('textarea', { class: 'field', rows: 3, placeholder: t.futsal.text, oninput: (e) => { text = e.target.value; } }),
      button(t.futsal.save, () => { if (text.trim()) { s.close(); c.emit('note', Object.assign({ team, data: Object.assign({ text: text.trim() }, extra) }, c.stamp())); } }, 'primary big'),
    ]);
  };
  const pickTeam = (title, fn) => sheet(title, (s) => h('div', { class: 'row' }, SIDES.map((team) => button(c.m[team], () => { s.close(); fn(team); }, 'big'))));
  sheet(t.futsal.more, () => [
    button(t.futsal.note, () => textSheet(t.futsal.note, null, {}), 'big'),
    button(t.futsal.protest, () => pickTeam(t.futsal.protest, (team) => {
      if (E.signsOf(eventsOf(c.m.no))[team]) toast(t.futsal.protestLate, 'bad');
      else textSheet(`${t.futsal.protest}: ${c.m[team]}`, team, { protest: true });
    }), 'big'),
    button(t.futsal.tech, () => pickTeam(t.futsal.tech, async (team) => {
      if (!(await ask(t.futsal.techConfirm(c.m[team]), t.futsal.tech, 'danger'))) return;
      if (await c.emit('tech_loss', Object.assign({ team, data: { reason: t.futsal.techReason } }, c.stamp()))) c.ctx.go(`m/${c.m.no}/final`);
    }), 'big'),
    c.admin ? button(t.futsal.adjust, () => {
      const d = { home: 0, away: 0 };
      sheet(t.futsal.adjust, (s) => [
        h('p', { class: 'muted' }, t.futsal.adjustHint),
        SIDES.map((team) => h('div', { class: 'line' }, h('span', null, c.m[team]), h('div', { class: 'row' },
          button('−', () => { d[team] -= 1; s.draw(); }), h('b', { class: 'num' }, d[team] > 0 ? `+${d[team]}` : String(d[team])), button('+', () => { d[team] += 1; s.draw(); })))),
        button(t.futsal.save, () => { s.close(); c.emit('adjust', Object.assign({ data: d }, c.stamp())); }, 'primary big', { disabled: !d.home && !d.away }),
      ]);
    }, 'big') : null,
  ]);
}

// ---------- Лента ----------

export function describe(c, e, goals) {
  const f = t.feed;
  const d = e.data;
  switch (e.type) {
    case 'goal': case 'ten_m': {
      const g = goals.find((x) => x.event_id === e.event_id);
      const base = e.type === 'ten_m' ? f.ten_m(d.scored) : d.own_goal ? f.own : f.goal;
      return [base, d.via_card ? `(${f.via[d.via_card]})` : '', g && g.value === 2 ? f.x2 : '', g ? `${g.score.home}:${g.score.away}` : ''].filter(Boolean).join(' ');
    }
    case 'period': return d.action === 'start' ? f.start(e.half) : f.end(e.half);
    case 'clock': return d.action === 'pause' ? f.pause(d.reason) : f.resume;
    case 'ea_score': return f.ea_score(d);
    case 'card_pick': return f.card_pick(cardTitle(c, d.card));
    case 'card_play': {
      const v = d.card === 'numbers' ? t.play.numbers[d.variant] : d.card === 'shot' ? t.play.shotKind[d.variant] : '';
      return f.card_play(cardTitle(c, d.card), [v, shortName(d.target_player)].filter(Boolean).join(', '));
    }
    case 'foul': {
      const x = E.foulsOf(c.events, e.half, c.rules).list.find((i) => i.event_id === e.event_id);
      return x ? `${f.foul(x.n)}${x.tenMeter ? `, ${f.ten}` : ''}` : f.foulPlain;
    }
    case 'shootout': return f.shootout(d.scored);
    case 'note': return `${d.protest ? f.protest : f.note}: ${d.text}`;
    case 'adjust': return f.adjust({ home: d.home || 0, away: d.away || 0 });
    default: return f[e.type] || e.type;
  }
}

function feed(c) {
  const goals = E.goalDetails(c.events, c.rules);
  const rows = c.events.slice().reverse().map((e) => {
    const team = e.team ? c.m[e.team] : '';
    const row = h('div', { class: `event ev-${e.type} ${e.voided_by ? 'void' : ''}` },
      h('time', null, e.half ? `${t.feed.half(e.half)} ${mmss(e.clock_sec)}` : ''),
      h('div', null, h('b', null, describe(c, e, goals)), h('small', null, [team, shortName(e.player), e.pending ? t.feed.pending : ''].filter(Boolean).join(' · '))));
    if (c.edit && !e.voided_by) cancelable(row, () => voidSheet(c, e, describe(c, e, goals)));
    return row;
  });
  return h('section', { class: 'feed' }, h('h2', null, t.futsal.feed), rows.length ? rows : h('p', { class: 'muted' }, t.futsal.empty));
}

function voidSheet(c, e, text) {
  const foreign = !c.admin && String(e.author_id) !== store.user.id;
  sheet(t.feed.voidTitle, (s) => [
    h('p', null, [text, e.team ? c.m[e.team] : '', shortName(e.player)].filter(Boolean).join(' · ')),
    h('p', { class: 'muted' }, foreign ? t.feed.voidOther : t.feed.by(e.author_name)),
    foreign ? null : button(t.feed.voidDo, () => { s.close(); c.cancel(e.event_id); }, 'danger big'),
  ]);
}

// Долгое нажатие или свайп влево
function cancelable(row, open) {
  let start = null;
  let timer = null;
  const stop = () => { clearTimeout(timer); start = null; row.style.transform = ''; };
  row.classList.add('can');
  row.addEventListener('pointerdown', (e) => {
    start = { x: e.clientX, y: e.clientY };
    timer = setTimeout(() => { stop(); open(); }, 500);
  });
  row.addEventListener('pointermove', (e) => {
    if (!start) return;
    const dx = e.clientX - start.x;
    if (Math.abs(e.clientY - start.y) > 12 || Math.abs(dx) > 12) clearTimeout(timer);
    if (dx < 0) row.style.transform = `translateX(${Math.max(dx, -90)}px)`;
    if (dx < -70) { stop(); open(); }
  });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) row.addEventListener(type, stop);
  row.addEventListener('contextmenu', (e) => e.preventDefault());
}

// ---------- Пенальти ----------

const pens = {};

// После обнуления протоколов номера матчей те же, а выборы на экране уже не относятся к делу
export function forgetScreens() {
  alerted.clear();
  for (const memo of [firstPick, pens]) for (const no of Object.keys(memo)) delete memo[no];
}

function pensStep(c) {
  const so = E.shootoutState(c.events, c.rules);
  if (c.status !== 'shootout' && !so.kicks.length) return h('p', { class: 'empty' }, t.pens.wait);
  const local = pens[c.m.no] || (pens[c.m.no] = { first: null, player: null });
  const team = so.next || local.first;
  const open = c.edit && !so.winner && c.status !== 'closed';
  const kick = async (scoredKick) => {
    const player = local.player;
    local.player = null;
    await c.emit('shootout', Object.assign({ team, player, data: { scored: scoredKick } }, c.stamp()));
  };
  const n = Math.max(c.rules.shootout.kicks, so.taken.home, so.taken.away);
  if (so.winner && c.edit && c.status === 'sign') c.ctx.main(t.futsal.toFinal, () => c.ctx.go(`m/${c.m.no}/final`));
  return [
    h('section', { class: 'card' }, h('h2', null, t.pens.title), SIDES.map((s) => {
      const kicks = so.kicks.filter((k) => k.team === s);
      return h('div', { class: 'pens-row' }, h('span', null, c.m[s]), h('div', { class: 'dots' }, Array.from({ length: n }, (_, i) => h('i', { class: kicks[i] ? (kicks[i].scored ? 'yes' : 'no') : '' }, kicks[i] ? (kicks[i].scored ? '✓' : '×') : ''))), h('b', null, String(so.goals[s])));
    })),
    so.winner ? h('p', { class: 'ok center' }, t.pens.won(c.m[so.winner])) : null,
    open && !team ? h('div', { class: 'banner' }, h('p', null, t.pens.first), h('div', { class: 'row' }, SIDES.map((s) => button(c.m[s], () => { local.first = s; c.ctx.render(); }, 'primary big')))) : null,
    open && team ? h('section', { class: 'card' },
      h('h2', null, t.pens.kicks(c.m[team])),
      playerButtons(c.squad(team), (p) => { local.player = p; c.ctx.render(); }, local.player),
      h('div', { class: 'row' }, button(t.pens.scored, () => kick(true), 'primary goal'), button(t.pens.missed, () => kick(false), 'goal'))) : null,
    c.edit && so.kicks.length && c.status !== 'closed' ? button(t.pens.undo, () => c.cancel(so.kicks[so.kicks.length - 1].event_id), 'ghost') : null,
  ];
}

// ---------- Итог ----------

function finalStep(c) {
  const ev = E.live(c.events);
  const result = E.resultOf(c.events, c.rules);
  const signs = E.signsOf(c.events);
  const checked = ev.some((e) => e.type === 'note' && e.data.ea_check);
  const minutes = E.eaMinutesCheck(c.events, c.clock().sec, c.rules);
  const block = (title, rows) => (rows.length ? h('section', { class: 'card' }, h('h2', null, title), rows) : null);
  const line = (a, b) => h('div', { class: 'line' }, h('span', null, a), h('b', null, b));
  const canSign = c.edit && ['sign', 'shootout'].includes(c.status);

  const sign = async (team) => {
    const enough = checked || result.method === 'tech' || (minutes && minutes.every((x) => x.ok));
    if (!enough && !(await ask(t.final.eaWarn, t.final.sign(c.m[team])))) return;
    if (await ask(t.final.signConfirm(c.m[team]), t.final.sign(c.m[team]))) c.emit('sign', { team });
  };
  if (c.edit && signs.home && signs.away && c.status === 'sign') {
    c.ctx.main(t.final.close, async () => { if (await ask(t.final.closeConfirm, t.final.close)) c.emit('close', {}); });
  }

  return [
    result.winner ? h('p', { class: 'ok center' }, t.final.winner(c.m[result.winner])) : null,
    summary(c).map((s) => block(s.title, s.rows.map((r) => line(r[0], r[1])))),
    minutes ? block(t.final.minutes, minutes.map((x) => h('div', { class: `line ${x.ok ? '' : 'bad-text'}` }, h('span', null, `${shortName(x.player)} · ${c.m[x.team]}`), h('b', null, mmss(x.sec))))) : null,
    canSign ? h('section', { class: 'card' },
      result.method === 'tech' ? null : h('label', { class: 'check' }, h('input', { type: 'checkbox', checked, onchange: () => {
        const note = ev.find((e) => e.type === 'note' && e.data.ea_check);
        if (note) c.cancel(note.event_id);
        else c.emit('note', { data: { text: t.final.eaCheckNote, ea_check: true } });
      } }), h('span', null, t.final.eaCheck)),
      result.winner ? SIDES.map((team) => (signs[team] ? h('p', { class: 'ok' }, `✓ ${t.final.signed(c.m[team])}`) : button(t.final.sign(c.m[team]), () => sign(team), 'primary big'))) : h('p', { class: 'muted' }, t.final.needWinner)) : null,
    store.user.role === 'viewer' ? null : button(t.final.export, () => copy(protocolText(c), t.final.copied, t.final.copyFail), 'ghost'),
    feed(c),
  ];
}

function summary(c) {
  const ev = E.live(c.events);
  const goals = E.goalDetails(c.events, c.rules);
  const at = (e) => `${t.feed.half(e.half)} ${mmss(e.clock_sec)}`;
  const who = (e) => [shortName(e.player), c.m[e.team]].filter(Boolean).join(', ');
  const ea = E.eaScoreOf(c.events);
  const so = E.shootoutState(c.events, c.rules);
  const f1 = E.foulsOf(c.events, 1, c.rules);
  const f2 = E.foulsOf(c.events, 2, c.rules);
  const rows = [];
  if (ea) rows.push({ title: t.final.ea, rows: [[`${c.m.home} – ${c.m.away}`, `${ea.home}:${ea.away}`]] });
  rows.push({
    title: t.final.goals,
    rows: goals.length ? goals.map((g) => {
      const marks = [g.own ? t.feed.own.toLowerCase() : '', g.value === 2 ? t.feed.x2 : ''].filter(Boolean).join(', ');
      return [`${at(g)} ${[shortName(g.player) || t.unknown, c.m[g.own ? E.other(g.team) : g.team]].join(', ')}${marks ? ` (${marks})` : ''}`, `${g.score.home}:${g.score.away}`];
    }) : [[t.final.noGoals, '']],
  });
  if (so.kicks.length) rows.push({ title: t.pens.title, rows: SIDES.map((s) => [c.m[s], String(so.goals[s])]) });
  rows.push({ title: t.final.fouls, rows: SIDES.map((s) => [c.m[s], `${f1[s]} + ${f2[s]}`]) });
  const list = (types, title) => {
    const found = ev.filter((e) => types.includes(e.type));
    if (found.length) rows.push({ title, rows: found.map((e) => [[e.half ? at(e) : '', describe(c, e, goals)].filter(Boolean).join(' '), who(e)]) });
  };
  list(['card_play'], t.final.cards);
  list(['yellow', 'red'], t.final.discipline);
  list(['note', 'tech_loss', 'adjust'], t.final.notes);
  return rows;
}

export function protocolText(c) {
  const { m } = c;
  const result = E.resultOf(c.events, c.rules);
  const signs = E.signsOf(c.events);
  const out = [`${t.event}. ${m.playoff ? t.playoff[m.no] : t.groups.name(m.group)}, ${t.match.title(m.no, m.eaNo)}`, `${m.home} – ${m.away} ${E.resultText(result)}`];
  if (result.winner) out.push(t.final.winner(m[result.winner]));
  for (const s of summary(c)) out.push('', `${s.title}:`, ...s.rows.map((r) => `${r[0]}${r[1] ? ` — ${r[1]}` : ''}`));
  const signed = SIDES.filter((s) => signs[s]).map((s) => t.final.signed(m[s]));
  if (signed.length) out.push('', ...signed);
  return out.join('\n');
}
