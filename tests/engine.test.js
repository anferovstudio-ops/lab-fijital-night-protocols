import * as E from '../engine.js';

export async function run(rules) {
  const results = [];
  const test = (name, fn) => {
    try {
      fn();
      results.push({ name, ok: true });
    } catch (err) {
      results.push({ name, ok: false, error: err.message });
    }
  };
  const eq = (actual, expected, msg = '') => {
    const a = JSON.stringify(actual);
    const b = JSON.stringify(expected);
    if (a !== b) throw new Error(`${msg} получили ${a}, ждали ${b}`);
  };

  let n = 0;
  const T0 = Date.parse('2026-12-21T20:30:00.000Z');
  const ev = (type, team, half, clock_sec, data = {}, extra = {}) =>
    Object.assign({ event_id: `e${++n}`, match_no: 13, type, team, player: null, half, clock_sec, data, author_id: 1, created_at: new Date(T0 + clock_sec * 1000).toISOString(), voided_by: null }, extra);
  const ea = (home, away) => ev('ea_score', null, 0, 0, { home, away });
  const start = (half) => ev('period', null, half, 0, { action: 'start' });
  const end = (half, sec = 450) => ev('period', null, half, sec, { action: 'end' });
  const goal = (team, half, sec, data) => ev('goal', team, half, sec, data);
  const play = (team, card, half, sec, data = {}) => ev('card_play', team, half, sec, Object.assign({ card }, data));
  const pick = (team, card) => ev('card_pick', team, 0, 0, { card });
  const kick = (team, scored) => ev('shootout', team, 2, 450, { scored });
  const full = (h, a) => [ea(h, a), start(1), end(1), start(2), end(2)];

  test('счёт EA FC переносится в футзал', () => {
    eq(E.scoreOf([ea(3, 1)], rules), { home: 3, away: 1 });
    eq(E.scoreOf([ea(3, 1), start(1), goal('away', 1, 20)], rules), { home: 3, away: 2 });
  });
  test('автогол засчитывается сопернику', () => {
    eq(E.scoreOf([ea(0, 0), start(1), goal('home', 1, 20, { own_goal: true })], rules), { home: 0, away: 1 });
  });
  test('отменённый гол не считается', () => {
    const g = goal('home', 1, 20);
    g.voided_by = 1;
    eq(E.scoreOf([ea(3, 1), start(1), g], rules), { home: 3, away: 1 });
  });
  test('техническое поражение 0:5', () => {
    eq(E.scoreOf([ea(3, 1), ev('tech_loss', 'home', 0, 0)], rules), { home: 0, away: 5 });
    const r = E.resultOf([ev('tech_loss', 'away', 0, 0)], rules);
    eq([r.home, r.away, r.points], [5, 0, { home: 3, away: 0 }]);
  });
  test('удар с 10 м: гол считается, промах нет', () => {
    eq(E.scoreOf([ea(0, 0), start(1), ev('ten_m', 'home', 1, 40, { scored: true }), ev('ten_m', 'home', 1, 50, { scored: false })], rules), { home: 1, away: 0 });
  });
  test('правка счёта админом', () => {
    eq(E.scoreOf([ea(3, 1), ev('adjust', null, 0, 0, { home: -1, away: 2 })], rules), { home: 2, away: 3 });
  });

  test('двойной гол: граница 60 секунд', () => {
    const base = [ea(0, 0), start(1), play('home', 'double', 1, 200)];
    eq(E.scoreOf([...base, goal('home', 1, 200)], rules).home, 2, 'сразу');
    eq(E.scoreOf([...base, goal('home', 1, 259)], rules).home, 2, '59 с');
    eq(E.scoreOf([...base, goal('home', 1, 260)], rules).home, 1, '60 с');
    eq(E.scoreOf([...base, goal('away', 1, 230)], rules).away, 1, 'соперник');
  });
  test('двойной гол: гол до карточки в ту же секунду не удваивается', () => {
    eq(E.scoreOf([ea(0, 0), start(1), goal('home', 1, 200), play('home', 'double', 1, 200)], rules).home, 1);
  });
  test('карточка сгорает в перерыве, красная переходит во второй тайм', () => {
    const base = [ea(0, 0), start(1), play('home', 'double', 1, 430), ev('red', 'away', 1, 430, {}, { player: 'X' })];
    const kinds = (list, sec, r = rules) => E.activeEffects(list, sec, r).map((x) => x.kind).sort();
    eq(kinds(base, 440), ['card', 'red']);
    eq(kinds([...base, end(1)], 450), ['red']);
    eq(kinds([...base, end(1), start(2)], 10), ['red']);
    eq(E.scoreOf([...base, goal('home', 1, 445), end(1), start(2)], rules).home, 2);
    eq(E.scoreOf([...base, end(1), start(2), goal('home', 2, 5)], rules).home, 1);
  });
  test('карточка переходит через перерыв, если правило выключено', () => {
    const carry = Object.assign({}, rules, { cards: Object.assign({}, rules.cards, { burnAtHalf: false }) });
    const base = [ea(0, 0), start(1), play('home', 'double', 1, 430), end(1), start(2)];
    eq(E.scoreOf([...base, goal('home', 2, 39)], carry).home, 2);
    eq(E.scoreOf([...base, goal('home', 2, 40)], carry).home, 1);
    eq(E.activeEffects(base, 10, carry).length, 1);
  });
  test('сценарий 10.2: 3:1, «Двойной гол» и два гола за 50 секунд', () => {
    eq(E.scoreOf([ea(3, 1), start(1), play('away', 'double', 1, 210), goal('away', 1, 230), goal('away', 1, 255)], rules), { home: 3, away: 5 });
  });

  test('6-й фол даёт 10 м, во втором тайме счёт с нуля', () => {
    const list = [start(1)];
    for (let i = 1; i <= 6; i++) list.push(ev('foul', 'home', 1, i * 10));
    const f = E.foulsOf(list, 1, rules);
    eq(f.home, 6);
    eq(f.list.map((x) => x.tenMeter), [false, false, false, false, false, true]);
    eq(E.foulsOf([...list, start(2), ev('foul', 'home', 2, 5)], 2, rules).home, 1);
  });

  test('карточка раньше 3 минут даёт предупреждение', () => {
    const list = [pick('home', 'double'), start(1)];
    eq(E.validateCardPlay(list, 'home', 'double', 120, rules), ['too_early']);
    eq(E.validateCardPlay(list, 'home', 'double', 180, rules), []);
  });
  test('две карточки в одном тайме дают предупреждение, во втором тайме можно', () => {
    const list = [pick('home', 'double'), pick('away', 'shot'), pick('home', 'numbers'), start(1), play('home', 'double', 1, 200)];
    eq(E.validateCardPlay(list, 'home', 'numbers', 300, rules), ['half_limit']);
    eq(E.validateCardPlay([...list, end(1), start(2)], 'home', 'numbers', 10, rules), []);
    eq(E.validateCardPlay([...list, end(1), start(2)], 'home', 'double', 10, rules), ['already_played']);
    eq(E.validateCardPlay([...list, end(1), start(2)], 'home', 'shot', 10, rules), ['not_owned']);
  });
  test('карты выключены флагом', () => {
    const off = Object.assign({}, rules, { cardsEnabled: false });
    eq(E.validateCardPlay([pick('home', 'double'), start(1)], 'home', 'double', 200, off), ['disabled']);
    eq(E.statusOf([ea(1, 0)], off), 'ready');
  });
  test('драфт: победитель EA FC берёт 1-ю и 3-ю', () => {
    eq(E.draftOrder({ home: 3, away: 1 }), ['home', 'away', 'home', 'away']);
    eq(E.draftOrder({ home: 1, away: 3 }), ['away', 'home', 'away', 'home']);
    eq(E.draftOrder({ home: 2, away: 2 }), null);
    eq(E.draftState([ea(2, 2)], rules).needsManual, true);
    const d = E.draftState([ea(2, 2), pick('away', 'double')], rules);
    eq([d.next, d.free.length, d.done], ['home', 4, false]);
  });
  test('эффекты карточек: остаток и окончание', () => {
    const list = [start(1), play('home', 'double', 1, 200), play('away', 'numbers', 1, 220, { variant: '-1', target_player: 'X' })];
    eq(E.activeEffects(list, 230, rules).map((x) => [x.card, x.remaining]), [['numbers', 20], ['double', 30]]);
    eq(E.activeEffects(list, 260, rules).length, 0);
  });

  test('красная: 2 минуты или до гола соперника', () => {
    const red = [ea(0, 0), start(1), ev('red', 'home', 1, 100, {}, { player: 'X' })];
    eq(E.activeEffects(red, 219, rules).length, 1);
    eq(E.activeEffects(red, 220, rules).length, 0);
    eq(E.activeEffects([...red, goal('away', 1, 150)], 151, rules).length, 0);
    eq(E.activeEffects([...red, goal('home', 1, 150)], 151, rules).length, 1);
  });
  test('красная у обеих: гол не возвращает игрока', () => {
    const both = [ea(0, 0), start(1), ev('red', 'home', 1, 100), ev('red', 'away', 1, 100), goal('away', 1, 150)];
    eq(E.activeEffects(both, 151, rules).length, 2);
  });

  test('часы: старт, пауза, продолжение', () => {
    const at = (s) => new Date(T0 + s * 1000).toISOString();
    const s = ev('period', null, 1, 0, { action: 'start' }, { created_at: at(0) });
    const p = ev('clock', null, 1, 100, { action: 'pause', reason: 'травма' }, { created_at: at(100) });
    const r = ev('clock', null, 1, 100, { action: 'resume' }, { created_at: at(160) });
    eq(E.clockState([s], T0 + 30000).sec, 30);
    eq([E.clockState([s, p], T0 + 150000).sec, E.clockState([s, p], T0 + 150000).running], [100, false]);
    eq(E.clockState([s, p, r], T0 + 170000).sec, 110);
  });

  test('ничья, пенальти, очки 2 и 1', () => {
    const list = full(5, 5);
    eq(E.statusOf(list, rules), 'shootout');
    for (const [h, a] of [[1, 1], [1, 1], [1, 1], [1, 0], [0, 0]]) list.push(kick('home', !!h), kick('away', !!a));
    const r = E.resultOf(list, rules);
    eq(E.resultText(r), '5:5 (пен. 4:3)');
    eq([r.winner, r.method, r.points], ['home', 'pens', { home: 2, away: 1 }]);
    eq(E.statusOf(list, rules), 'sign');
  });
  test('серия решена досрочно', () => {
    const list = full(1, 1);
    for (let i = 0; i < 3; i++) list.push(kick('home', true), kick('away', false));
    eq(E.shootoutState(list, rules).winner, 'home');
  });
  test('после 5 ударов — по одному до промаха, при равном числе ударов', () => {
    const list = full(1, 1);
    for (let i = 0; i < 5; i++) list.push(kick('home', true), kick('away', true));
    eq(E.shootoutState(list, rules).winner, null);
    list.push(kick('home', true));
    eq(E.shootoutState(list, rules).winner, null);
    list.push(kick('away', false));
    eq(E.shootoutState(list, rules).winner, 'home');
  });

  test('изменённая заявка сбрасывает подтверждение только своей команды', () => {
    const lu = (home, away) => ev('lineup', null, 0, 0, { home, away, ea_players: { home: [], away: [] } });
    const list = [lu(['A'], ['B']), ev('lineup_confirmed', 'home', 0, 0), lu(['A'], ['B', 'C']), ev('lineup_confirmed', 'away', 0, 0)];
    eq(E.statusOf(list, rules), 'ea');
    eq(E.lineupState([...list, lu(['A'], ['B'])]).confirmed, { home: true, away: false });
    eq(E.statusOf([...list, lu(['A'], ['B'])], rules), 'lineup');
  });
  test('5 минут на поле для игроков EA FC', () => {
    const lu = ev('lineup', null, 0, 0, { home: ['A', 'B'], away: [], ea_players: { home: ['A', 'B'], away: [] } });
    eq(E.eaMinutesCheck([lu, start(1)], 100, rules), null);
    const list = [lu, ev('sub_on', 'home', 0, 0, {}, { player: 'A' }), start(1), ev('sub_off', 'home', 1, 200, {}, { player: 'A' }), ev('sub_on', 'home', 1, 200, {}, { player: 'B' }), end(1), start(2)];
    eq(E.eaMinutesCheck(list, 60, rules).map((x) => [x.player, x.sec, x.ok]), [['A', 200, false], ['B', 310, true]]);
  });

  const m = (home, away, h, a, pens) => {
    const winner = pens ? pens : h > a ? 'home' : 'away';
    const win = pens ? 2 : 3;
    return { group: 'A', home, away, result: { home: h, away: a, winner, method: pens ? 'pens' : 'regular', points: winner === 'home' ? { home: win, away: 3 - win } : { home: 3 - win, away: win } } };
  };
  const teamsOf = (t) => t.rows.map((r) => r.team);

  test('две команды поровну: личная встреча важнее разницы', () => {
    const t = E.standings('A', [m('P', 'Q', 1, 0), m('P', 'R', 0, 1), m('P', 'S', 1, 0), m('Q', 'R', 9, 0), m('Q', 'S', 9, 0), m('R', 'S', 0, 1)], rules);
    eq(t.rows.map((r) => r.pts), [6, 6, 3, 3]);
    eq(teamsOf(t), ['P', 'Q', 'S', 'R']);
    eq(t.needsDraw, []);
  });
  test('три команды поровну по кругу: разница мячей', () => {
    const t = E.standings('A', [m('P', 'Q', 3, 0), m('Q', 'R', 2, 0), m('R', 'P', 1, 0), m('P', 'S', 1, 0), m('Q', 'S', 1, 0), m('R', 'S', 1, 0)], rules);
    eq(t.rows.map((r) => r.pts), [6, 6, 6, 0]);
    eq(teamsOf(t), ['P', 'Q', 'R', 'S']);
  });
  test('три команды: очки в матчах между ними важнее общей разницы', () => {
    // P, Q, R по 6 очков; между собой P=5, Q=3, R=1, у R лучшая общая разница
    const t = E.standings('A', [m('P', 'Q', 1, 0), m('P', 'R', 1, 1, 'home'), m('Q', 'R', 1, 0), m('P', 'S', 1, 1, 'away'), m('Q', 'S', 1, 0), m('R', 'S', 20, 0)], rules);
    eq(t.rows.slice(0, 2).map((r) => [r.team, r.pts]), [['P', 6], ['Q', 6]]);
  });
  test('полное равенство: нужен жребий, жребий решает', () => {
    const list = [m('P', 'Q', 1, 0), m('Q', 'R', 1, 0), m('R', 'P', 1, 0), m('P', 'S', 1, 0), m('Q', 'S', 1, 0), m('R', 'S', 1, 0)];
    const t = E.standings('A', list, rules);
    eq(t.needsDraw.map((x) => x.slice().sort()), [['P', 'Q', 'R']]);
    const d = E.standings('A', list, rules, ['R', 'P', 'Q']);
    eq([teamsOf(d), d.needsDraw], [['R', 'P', 'Q', 'S'], []]);
  });

  test('посев плей-офф и победители полуфиналов', () => {
    const table = (letter) => ({ complete: true, needsDraw: [], rows: [1, 2, 3, 4].map((i) => ({ team: `${letter}${i}!` })) });
    const s = E.seedPlayoff(table('A'), table('B'), { 26: { winner: 'away' }, 28: { winner: 'home' } }, rules);
    eq(s, { A1: 'A1!', A2: 'A2!', B1: 'B1!', B2: 'B2!', 'Победитель ПФ1': 'B2!', 'Проигравший ПФ1': 'A1!', 'Победитель ПФ2': 'B1!', 'Проигравший ПФ2': 'A2!' });
  });
  test('пока группа не доиграна или нужен жребий, посева нет', () => {
    const rows = [1, 2, 3, 4].map((i) => ({ team: `T${i}` }));
    eq(E.seedPlayoff({ complete: false, needsDraw: [], rows }, { complete: true, needsDraw: [['T2', 'T3']], rows }, {}, rules), {
      A1: null, A2: null, B1: 'T1', B2: null, 'Победитель ПФ1': null, 'Проигравший ПФ1': null, 'Победитель ПФ2': null, 'Проигравший ПФ2': null,
    });
  });

  return results;
}
