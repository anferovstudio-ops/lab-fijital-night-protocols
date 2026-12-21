// Сгенерировано из engine.js и rules.json: node tools/build-gas.mjs. Руками не править.
var RULES_DEFAULT = {
  "cardsEnabled": true,
  "gkPassRuleEnabled": true,
  "points": { "win": 3, "winPens": 2, "lossPens": 1, "loss": 0 },
  "techLoss": { "loser": 0, "winner": 5, "lateMinutes": 15 },
  "lineup": { "min": 5, "max": 10 },
  "ea": { "halves": 2, "halfMinutes": 5, "minPlayers": 4, "pausePenalty": 1 },
  "futsal": {
    "halfSec": 450,
    "foulWarnFrom": 5,
    "tenMeterFrom": 6,
    "redSec": 120,
    "eaPlayerMinSec": 300,
    "ownGoalDoubles": true
  },
  "shootout": { "kicks": 5 },
  "cards": {
    "perHalf": 1,
    "perTeam": 2,
    "burnAtHalf": true,
    "notBeforeSec": 180,
    "alertBeforeEndSec": 5,
    "set": [
      { "id": "shot", "title": "Буллит или пенальти", "sec": 0, "hint": "Команда выбирает удар, бьющего выбирает соперник" },
      { "id": "numbers", "title": "Численное преимущество", "sec": 30, "hint": "+1 себе или −1 сопернику. При «−1» соперник сам выбирает, кто уходит" },
      { "id": "double", "title": "Двойной гол", "sec": 60, "hint": "Гол сыгравшей команды считается за два" },
      { "id": "gk_hands", "title": "Вратарь без рук", "sec": 60, "hint": "Вратарь соперника не играет руками, иначе пенальти. Менять его на полевого нельзя" },
      { "id": "gk_play", "title": "Игра через вратаря", "sec": 120, "hint": "Пасы своему вратарю без ограничений" }
    ]
  },
  "groupMatches": 6,
  "playoff": {
    "26": { "home": "A1", "away": "B2" },
    "28": { "home": "B1", "away": "A2" },
    "30": { "home": "Проигравший ПФ1", "away": "Проигравший ПФ2" },
    "32": { "home": "Победитель ПФ1", "away": "Победитель ПФ2" }
  },
  "semifinals": { "ПФ1": 26, "ПФ2": 28 }
};

function other(team) {
  return team === 'home' ? 'away' : 'home';
}

function live(events) {
  return events.filter((e) => !e.voided_by);
}

function lastOf(events, type) {
  const list = live(events).filter((e) => e.type === type);
  return list.length ? list[list.length - 1] : null;
}

// ---------- Время ----------

function currentHalf(events) {
  const starts = live(events).filter((e) => e.type === 'period' && e.data.action === 'start');
  return starts.length ? starts[starts.length - 1].half : 0;
}

function gameTime(events, half, clockSec, rules) {
  if (half < 2) return half === 1 ? clockSec : 0;
  const end = live(events).filter((e) => e.type === 'period' && e.data.action === 'end' && e.half === 1).pop();
  return (end ? end.clock_sec : rules.futsal.halfSec) + clockSec;
}

function clockState(events, nowMs) {
  let st = { half: 0, running: false, ended: false, base: 0, at: 0, reason: '' };
  for (const e of live(events)) {
    const at = Date.parse(e.created_at);
    if (e.type === 'period' && e.data.action === 'start') {
      st = { half: e.half, running: true, ended: false, base: 0, at, reason: '' };
    } else if (e.type === 'period' && e.data.action === 'end') {
      st = { half: e.half, running: false, ended: true, base: e.clock_sec, at, reason: '' };
    } else if (e.type === 'clock' && st.half && !st.ended) {
      const paused = e.data.action === 'pause';
      st = { half: st.half, running: !paused, ended: false, base: e.clock_sec, at, reason: paused ? e.data.reason || '' : '' };
    }
  }
  const sec = st.running ? st.base + Math.max(0, (nowMs - st.at) / 1000) : st.base;
  return { half: st.half, running: st.running, ended: st.ended, reason: st.reason, sec };
}

// ---------- Счёт ----------

function eaScoreOf(events) {
  const e = lastOf(events, 'ea_score');
  return e ? { home: e.data.home, away: e.data.away } : null;
}

function goalDetails(events, rules) {
  const ev = live(events);
  const ea = eaScoreOf(events) || { home: 0, away: 0 };
  const score = { home: ea.home, away: ea.away };
  const windows = [];
  const goals = [];
  for (const e of ev) {
    if (e.type === 'card_play' && e.data.card === 'double') {
      const from = gameTime(events, e.half, e.clock_sec, rules);
      windows.push({ team: e.team, half: e.half, from, to: from + cardRule(rules, 'double').sec });
    }
    const isGoal = e.type === 'goal' || (e.type === 'ten_m' && e.data.scored);
    if (!isGoal) continue;
    const own = Boolean(e.data.own_goal);
    const team = own ? other(e.team) : e.team;
    const t = gameTime(events, e.half, e.clock_sec, rules);
    const doubled = (!own || rules.futsal.ownGoalDoubles) && windows.some((w) => w.team === team && t >= w.from && t < w.to && (w.half === e.half || !rules.cards.burnAtHalf));
    const value = doubled ? 2 : 1;
    score[team] += value;
    goals.push({ event_id: e.event_id, team, player: e.player, own, value, time: t, half: e.half, clock_sec: e.clock_sec, score: { home: score.home, away: score.away } });
  }
  return goals;
}

function scoreOf(events, rules) {
  const tech = lastOf(events, 'tech_loss');
  if (tech) {
    const score = { home: rules.techLoss.winner, away: rules.techLoss.winner };
    score[tech.team] = rules.techLoss.loser;
    return score;
  }
  const ea = eaScoreOf(events) || { home: 0, away: 0 };
  const score = { home: ea.home, away: ea.away };
  for (const g of goalDetails(events, rules)) score[g.team] += g.value;
  for (const e of live(events)) {
    if (e.type === 'adjust') {
      score.home += e.data.home || 0;
      score.away += e.data.away || 0;
    }
  }
  return score;
}

// ---------- Фолы ----------

function foulsOf(events, half, rules) {
  const res = { home: 0, away: 0, list: [] };
  for (const e of live(events)) {
    if (e.type !== 'foul' || e.half !== half) continue;
    res[e.team] += 1;
    res.list.push({ event_id: e.event_id, team: e.team, n: res[e.team], tenMeter: res[e.team] >= rules.futsal.tenMeterFrom });
  }
  return res;
}

// ---------- Карточки ----------

function cardRule(rules, id) {
  return rules.cards.set.find((c) => c.id === id);
}

function activeEffects(events, nowClockSec, rules) {
  const ev = live(events);
  const now = gameTime(events, currentHalf(events), nowClockSec, rules);
  const goals = goalDetails(events, rules);
  const effects = [];
  const reds = [];
  for (const e of ev) {
    if (e.type === 'card_play') {
      const sec = cardRule(rules, e.data.card).sec;
      if (!sec) continue;
      const from = gameTime(events, e.half, e.clock_sec, rules);
      effects.push({ id: e.event_id, kind: 'card', half: e.half, card: e.data.card, variant: e.data.variant || null, target_player: e.data.target_player || null, team: e.team, from, to: from + sec });
    } else if (e.type === 'red') {
      const from = gameTime(events, e.half, e.clock_sec, rules);
      const red = { id: e.event_id, kind: 'red', team: e.team, target_player: e.player, from, to: from + rules.futsal.redSec };
      reds.push(red);
      effects.push(red);
    } else {
      const goal = goals.find((g) => g.event_id === e.event_id);
      if (!goal) continue;
      const activeReds = (team) => reds.filter((r) => r.team === team && goal.time >= r.from && goal.time < r.to);
      const conceding = activeReds(other(goal.team));
      if (conceding.length > activeReds(goal.team).length) conceding[0].to = goal.time;
    }
  }
  // Карточка сгорает со свистком на перерыв, удаление переходит во второй тайм
  const burned = (x) => x.kind === 'card' && rules.cards.burnAtHalf && ev.some((e) => e.type === 'period' && e.data.action === 'end' && e.half === x.half);
  return effects
    .filter((x) => now >= x.from && now < x.to && !burned(x))
    .map((x) => Object.assign({}, x, { remaining: x.to - now }))
    .sort((a, b) => a.remaining - b.remaining);
}

function cardsOf(events, team) {
  const ev = live(events);
  const played = ev.filter((e) => e.type === 'card_play' && e.team === team).map((e) => e.data.card);
  const owned = ev.filter((e) => e.type === 'card_pick' && e.team === team).map((e) => e.data.card);
  return { owned, played, left: owned.filter((c) => !played.includes(c)) };
}

// Возвращает коды нарушений. Это предупреждения: решает судья.
function validateCardPlay(events, team, card, clockSec, rules) {
  const issues = [];
  const half = currentHalf(events);
  const cards = cardsOf(events, team);
  if (!rules.cardsEnabled) issues.push('disabled');
  if (!cards.owned.includes(card)) issues.push('not_owned');
  if (cards.played.includes(card)) issues.push('already_played');
  const inHalf = live(events).filter((e) => e.type === 'card_play' && e.team === team && e.half === half).length;
  if (inHalf >= rules.cards.perHalf) issues.push('half_limit');
  if (!half || gameTime(events, half, clockSec, rules) < rules.cards.notBeforeSec) issues.push('too_early');
  return issues;
}

function draftOrder(eaScore, firstTeam) {
  let first = firstTeam || null;
  if (!first && eaScore && eaScore.home !== eaScore.away) first = eaScore.home > eaScore.away ? 'home' : 'away';
  return first ? [first, other(first), first, other(first)] : null;
}

function draftState(events, rules, firstTeam) {
  const picks = live(events).filter((e) => e.type === 'card_pick').map((e) => ({ event_id: e.event_id, team: e.team, card: e.data.card }));
  const order = draftOrder(eaScoreOf(events), picks.length ? picks[0].team : firstTeam);
  const total = rules.cards.perTeam * 2;
  const done = picks.length >= total;
  return {
    picks,
    order,
    done,
    needsManual: !order,
    next: done || !order ? null : order[picks.length],
    free: rules.cards.set.map((c) => c.id).filter((id) => !picks.some((p) => p.card === id)),
  };
}

// ---------- Заявка и дисциплина ----------

function lineupState(events) {
  let lineup = null;
  let confirmed = { home: false, away: false };
  for (const e of live(events)) {
    if (e.type === 'lineup') {
      const same = (team) => Boolean(lineup) && JSON.stringify([lineup[team], lineup.ea_players[team]]) === JSON.stringify([e.data[team], e.data.ea_players[team]]);
      confirmed = { home: confirmed.home && same('home'), away: confirmed.away && same('away') };
      lineup = e.data;
    } else if (e.type === 'lineup_confirmed') {
      confirmed[e.team] = true;
    }
  }
  return { lineup, confirmed };
}

function yellowsOf(events, team, player) {
  return live(events).filter((e) => e.type === 'yellow' && e.team === team && e.player && e.player === player).length;
}

function onFieldOf(events, team) {
  const on = [];
  for (const e of live(events)) {
    if (e.team !== team || (e.type !== 'sub_on' && e.type !== 'sub_off')) continue;
    const i = on.indexOf(e.player);
    if (e.type === 'sub_on' && i < 0) on.push(e.player);
    if (e.type === 'sub_off' && i >= 0) on.splice(i, 1);
  }
  return on;
}

// null, если замены в этом матче не вели
function eaMinutesCheck(events, nowClockSec, rules) {
  const ev = live(events);
  const { lineup } = lineupState(events);
  if (!lineup || !ev.some((e) => e.type === 'sub_on')) return null;
  const now = gameTime(events, currentHalf(events), nowClockSec, rules);
  const res = [];
  for (const team of ['home', 'away']) {
    for (const player of lineup.ea_players[team]) {
      let total = 0;
      let since = null;
      for (const e of ev) {
        if (e.team !== team || e.player !== player) continue;
        const t = gameTime(events, e.half, e.clock_sec, rules);
        if (e.type === 'sub_on' && since === null) since = t;
        if (e.type === 'sub_off' && since !== null) {
          total += t - since;
          since = null;
        }
      }
      if (since !== null) total += now - since;
      res.push({ team, player, sec: total, ok: total >= rules.futsal.eaPlayerMinSec });
    }
  }
  return res;
}

// ---------- Пенальти, итог, статус ----------

function shootoutState(events, rules) {
  const kicks = live(events).filter((e) => e.type === 'shootout');
  const goals = { home: 0, away: 0 };
  const taken = { home: 0, away: 0 };
  for (const k of kicks) {
    taken[k.team] += 1;
    if (k.data.scored) goals[k.team] += 1;
  }
  const n = rules.shootout.kicks;
  const left = (team) => Math.max(0, n - taken[team]);
  let winner = null;
  for (const team of ['home', 'away']) {
    if (goals[team] > goals[other(team)] + left(other(team)) && taken.home + taken.away > 0) {
      const sudden = taken.home >= n && taken.away >= n;
      if (!sudden || taken.home === taken.away) winner = team;
    }
  }
  const next = kicks.length ? other(kicks[kicks.length - 1].team) : null;
  return { goals, taken, winner, next, kicks: kicks.map((k) => ({ event_id: k.event_id, team: k.team, player: k.player, scored: k.data.scored })) };
}

function resultOf(events, rules) {
  const score = scoreOf(events, rules);
  const p = rules.points;
  const res = { home: score.home, away: score.away, pens: null, winner: null, method: 'regular', points: null };
  if (lastOf(events, 'tech_loss')) res.method = 'tech';
  if (score.home !== score.away) {
    res.winner = score.home > score.away ? 'home' : 'away';
  } else {
    const so = shootoutState(events, rules);
    if (so.kicks.length) res.pens = so.goals;
    if (so.winner) {
      res.winner = so.winner;
      res.method = 'pens';
    }
  }
  if (res.winner) {
    const win = res.method === 'pens' ? p.winPens : p.win;
    const loss = res.method === 'pens' ? p.lossPens : p.loss;
    res.points = res.winner === 'home' ? { home: win, away: loss } : { home: loss, away: win };
  }
  return res;
}

function resultText(result) {
  const base = `${result.home}:${result.away}`;
  if (result.method === 'tech') return `${base} (тех.)`;
  return result.pens ? `${base} (пен. ${result.pens.home}:${result.pens.away})` : base;
}

function signsOf(events) {
  const signs = { home: false, away: false };
  for (const e of live(events)) if (e.type === 'sign') signs[e.team] = true;
  return signs;
}

function statusOf(events, rules) {
  const ev = live(events);
  if (!ev.length) return 'new';
  if (lastOf(events, 'close')) return 'closed';
  if (lastOf(events, 'tech_loss')) return 'sign';
  const clock = clockState(events, 0);
  if (clock.half) {
    if (!clock.ended) return clock.half === 1 ? 'half1' : 'half2';
    if (clock.half === 1) return 'break';
    return resultOf(events, rules).winner ? 'sign' : 'shootout';
  }
  if (eaScoreOf(events)) return rules.cardsEnabled && !draftState(events, rules).done ? 'draft' : 'ready';
  const { confirmed } = lineupState(events);
  return confirmed.home && confirmed.away ? 'ea' : 'lineup';
}

function matchSummary(events, rules) {
  const status = statusOf(events, rules);
  const result = resultOf(events, rules);
  const goals = goalDetails(events, rules).map((g) => ({ team: g.team, player: g.player, own: g.own, value: g.value }));
  return { status, ea: eaScoreOf(events), result, text: resultText(result), signs: signsOf(events), goals };
}

// ---------- Расписание, таблицы, плей-офф ----------

function eaNoOf(no) {
  return no <= 24 ? no - 12 : no - 1;
}

function pairSchedule(rows, rules) {
  const byNo = {};
  for (const r of rows) byNo[r.no] = r;
  return rows
    .filter((r) => r.stage === 'Футзал')
    .map((r) => {
      const ea = byNo[eaNoOf(r.no)] || {};
      const slots = rules.playoff[r.no] || null;
      return {
        no: r.no,
        eaNo: eaNoOf(r.no),
        group: r.group,
        playoff: Boolean(slots),
        slots,
        home: slots ? slots.home : r.home,
        away: slots ? slots.away : r.away,
        time: r.time,
        place: r.place,
        eaTime: ea.time || '',
        eaPlace: ea.place || '',
      };
    });
}

// matches: [{group, home, away, result}], result есть только у закрытых. draw: порядок команд после жребия.
function standings(group, matches, rules, draw) {
  const own = matches.filter((m) => m.group === group);
  const rows = {};
  for (const m of own) {
    for (const team of [m.home, m.away]) {
      if (!rows[team]) rows[team] = { team, played: 0, w: 0, wp: 0, lp: 0, l: 0, gf: 0, ga: 0, gd: 0, pts: 0 };
    }
  }
  const closed = own.filter((m) => m.result && m.result.winner);
  for (const m of closed) {
    for (const side of ['home', 'away']) {
      const row = rows[m[side]];
      const won = m.result.winner === side;
      const pens = m.result.method === 'pens';
      row.played += 1;
      row[won ? (pens ? 'wp' : 'w') : pens ? 'lp' : 'l'] += 1;
      row.gf += m.result[side];
      row.ga += m.result[other(side)];
      row.gd = row.gf - row.ga;
      row.pts += m.result.points[side];
    }
  }
  const complete = own.length > 0 && closed.length === own.length;
  const needsDraw = [];

  const bucketsBy = (teams, key) => {
    const map = new Map();
    for (const t of teams) {
      const k = key(t);
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(t);
    }
    return Array.from(map.entries()).sort((a, b) => b[0] - a[0]).map((x) => x[1]);
  };
  const miniPoints = (team, teams) =>
    closed.reduce((sum, m) => {
      if (!teams.includes(m.home) || !teams.includes(m.away)) return sum;
      if (m.home === team) return sum + m.result.points.home;
      return m.away === team ? sum + m.result.points.away : sum;
    }, 0);
  const byDraw = (teams) => {
    if (teams.length < 2) return teams;
    if (draw && teams.every((t) => draw.includes(t))) return teams.slice().sort((a, b) => draw.indexOf(a) - draw.indexOf(b));
    if (complete) needsDraw.push(teams);
    return teams;
  };
  const byGoals = (teams) =>
    [].concat(...bucketsBy(teams, (t) => rows[t].gd).map((b) => [].concat(...bucketsBy(b, (t) => rows[t].gf).map(byDraw))));
  const byHeadToHead = (teams) => {
    if (teams.length < 2) return teams;
    const parts = bucketsBy(teams, (t) => miniPoints(t, teams));
    return parts.length === 1 ? byGoals(teams) : [].concat(...parts.map(byHeadToHead));
  };

  const order = [].concat(...bucketsBy(Object.keys(rows), (t) => rows[t].pts).map(byHeadToHead));
  return {
    group,
    complete,
    needsDraw,
    rows: order.map((team, i) => Object.assign({ place: i + 1 }, rows[team])),
  };
}

// Возвращает карту «слот → команда»: A1, B2, «Победитель ПФ1» и т. д. Неизвестное = null.
function seedPlayoff(standingsA, standingsB, playoffResults, rules) {
  const seeds = {};
  for (const [letter, table] of [['A', standingsA], ['B', standingsB]]) {
    for (const place of [1, 2]) {
      const row = table.rows[place - 1];
      const open = row && table.needsDraw.some((teams) => teams.includes(row.team));
      seeds[letter + place] = table.complete && row && !open ? row.team : null;
    }
  }
  for (const label of Object.keys(rules.semifinals)) {
    const no = rules.semifinals[label];
    const slots = rules.playoff[no];
    const result = playoffResults[no];
    const known = result && result.winner;
    seeds[`Победитель ${label}`] = known ? seeds[slots[result.winner]] : null;
    seeds[`Проигравший ${label}`] = known ? seeds[slots[other(result.winner)]] : null;
  }
  return seeds;
}

// Общая сборка для клиента и сервера. states: {[no]: {status, result}}
function tournament(matches, states, rules, draws) {
  const result = (no) => (states[no] && states[no].status === 'closed' ? states[no].result : null);
  const withResults = matches.map((m) => Object.assign({}, m, { result: result(m.no) }));
  const tables = {
    A: standings('A', withResults, rules, draws && draws.A),
    B: standings('B', withResults, rules, draws && draws.B),
  };
  const playoffResults = {};
  for (const m of withResults) if (m.playoff) playoffResults[m.no] = m.result;
  const seeds = seedPlayoff(tables.A, tables.B, playoffResults, rules);
  return {
    tables,
    seeds,
    matches: withResults.map((m) =>
      m.slots ? Object.assign({}, m, { home: seeds[m.slots.home] || m.slots.home, away: seeds[m.slots.away] || m.slots.away, ready: Boolean(seeds[m.slots.home] && seeds[m.slots.away]) }) : Object.assign({}, m, { ready: true })
    ),
  };
}
