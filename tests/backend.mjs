// Гоняет настоящий Code.gs через имитацию Apps Script.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createBackend, signInitData } from '../dev/gas-shim.mjs';
import { makeRoster, PROPS, TOKEN, USERS } from '../dev/fixture.mjs';

const init = Object.fromEntries(Object.entries(USERS).map(([k, u]) => [k, signInitData(TOKEN, u)]));
let be, roster;
const fresh = (props = {}) => {
  roster = makeRoster();
  be = createBackend({ props: { ...PROPS, ...props }, roster, quiet: true });
};
const ev = (match_no, type, team = null, o = {}) => ({ op: 'add', event: { event_id: randomUUID(), match_no, type, team, player: null, half: 0, clock_sec: 0, data: {}, created_at: new Date().toISOString(), ...o } });
const batch = (who, ops) => be.post({ initData: init[who], action: 'batch', payload: { ops } });
const act = (who, action, payload) => be.post({ initData: init[who], action, payload });
const row = (no) => roster.sheets['Расписание'].rows.find((r) => r[0] === String(no));
const boot = (who = 'viewer') => be.get({ action: 'bootstrap', initData: init[who] });
const goals = (no, team, n) => Array.from({ length: n }, (_, i) => ev(no, 'goal', team, { half: 2, clock_sec: 10 + i }));
const play = (no, h, a, pens) => {
  const p = (half, action) => ev(no, 'period', null, { half, clock_sec: action === 'end' ? 450 : 0, data: { action } });
  const ops = [ev(no, 'ea_score', null, { data: { home: 1, away: 0 } }), p(1, 'start'), p(1, 'end'), p(2, 'start'), ...goals(no, 'home', h - 1), ...goals(no, 'away', a), p(2, 'end')];
  if (pens) for (let i = 0; i < 3; i++) ops.push(ev(no, 'shootout', 'home', { half: 2, data: { scored: pens === 'home' } }), ev(no, 'shootout', 'away', { half: 2, data: { scored: pens === 'away' } }));
  return [...ops, ev(no, 'sign', 'home'), ev(no, 'sign', 'away'), ev(no, 'close')];
};
const allOk = (r) => {
  assert.equal(r.ok, true, JSON.stringify(r.error));
  for (const x of r.data.results) assert.equal(x.ok, true, JSON.stringify(x));
  return r.data;
};

const tests = {
  'подпись Telegram: верная, подделанная, просроченная, пустая'() {
    assert.equal(boot().ok, true);
    assert.equal(be.get({ action: 'bootstrap', initData: init.viewer.replace('900', '100') }).error.code, 'auth');
    assert.equal(be.get({ action: 'bootstrap', initData: signInitData('1:OTHER', USERS.admin) }).error.code, 'auth');
    assert.equal(be.get({ action: 'bootstrap', initData: signInitData(TOKEN, USERS.admin, Date.now() / 1000 - 90000 | 0) }).error.code, 'auth');
    assert.equal(be.get({ action: 'bootstrap' }).error.code, 'auth');
  },
  'dev-режим работает только с DEV_MODE=true'() {
    assert.equal(be.get({ action: 'bootstrap', dev: '1' }).error.code, 'auth');
    fresh({ DEV_MODE: 'true' });
    assert.equal(be.get({ action: 'bootstrap', dev: '1' }).data.user.role, 'admin');
  },
  'роли'() {
    assert.deepEqual(['admin', 'sec1', 'sec2', 'viewer'].map((w) => boot(w).data.user.role), ['admin', 'secretary', 'secretary', 'viewer']);
    assert.equal(batch('viewer', [ev(13, 'foul', 'home')]).error.code, 'forbidden');
    assert.equal(act('sec1', 'setSetting', { key: 'cardsEnabled', value: false }).error.code, 'forbidden');
  },
  'bootstrap: 33 позиции, 8 команд, команда 617 осталась строкой'() {
    const t = boot().data.tournament;
    assert.equal(t.schedule.length, 33);
    assert.equal(Object.keys(t.teams).length, 8);
    assert.equal(t.schedule[3].home, '617');
  },
  'повторная отправка события не дублирует его'() {
    const op = ev(13, 'foul', 'home', { half: 1, clock_sec: 5 });
    allOk(batch('sec1', [op]));
    allOk(batch('sec1', [op, op]));
    assert.equal(be.get({ action: 'match', no: '13', initData: init.viewer }).data.events.length, 1);
  },
  'замок: второй секретарь не пишет, админ забирает'() {
    assert.equal(act('sec1', 'lock', { match_no: 13 }).data.lock.name, '@test_sec1');
    assert.equal(act('sec2', 'lock', { match_no: 13 }).error.code, 'locked');
    assert.equal(act('sec2', 'lock', { match_no: 13, force: true }).error.code, 'locked');
    assert.equal(batch('sec2', [ev(13, 'foul', 'home')]).data.results[0].code, 'locked');
    assert.equal(act('admin', 'lock', { match_no: 13, force: true }).data.lock.id, '100');
    assert.equal(batch('sec1', [ev(13, 'foul', 'home')]).data.results[0].code, 'locked');
    act('admin', 'unlock', { match_no: 13 });
    assert.equal(act('sec2', 'lock', { match_no: 13 }).data.lock.id, '202');
  },
  'отмена: своё можно, чужое только админу, событие остаётся в логе'() {
    const op = ev(13, 'goal', 'home', { half: 1, clock_sec: 9 });
    allOk(batch('sec1', [op]));
    act('sec1', 'unlock', { match_no: 13 });
    const v = { op: 'void', match_no: 13, event_id: op.event.event_id };
    assert.equal(batch('sec2', [v]).data.results[0].code, 'forbidden');
    const d = allOk(batch('admin', [v]));
    assert.equal(d.states[13].result.home, 0);
    const events = be.get({ action: 'match', no: '13', initData: init.sec2 }).data.events;
    assert.equal(events.length, 1);
    assert.equal(events[0].voided_by, '100');
  },
  'некорректные события отклоняются по одному'() {
    const r = batch('sec1', [ev(13, 'hack', 'home'), ev(14, 'goal', null), ev(13, 'adjust', null, { data: { home: 5 } }), ev(13, 'foul', 'home'), ev(27, 'foul', 'home')]);
    assert.deepEqual(r.data.results.map((x) => x.ok), [false, false, false, true, false]);
  },
  'формула в заметке не выполняется'() {
    allOk(batch('sec1', [ev(13, 'foul', 'home', { player: '=HYPERLINK("x")' })]));
    assert.equal(be.get({ action: 'match', no: '13', initData: init.viewer }).data.events[0].player, '=HYPERLINK("x")');
  },
  'поллинг без изменений отвечает коротко, после записи видно новое'() {
    const a = be.get({ action: 'match', no: '13', initData: init.viewer }).data;
    assert.equal(be.get({ action: 'match', no: '13', rev: String(a.rev), initData: init.viewer }).data.unchanged, true);
    allOk(batch('sec1', [ev(13, 'foul', 'home')]));
    assert.equal(be.get({ action: 'match', no: '13', rev: String(a.rev), initData: init.viewer }).data.events.length, 1);
    assert.equal(boot('sec2').data.tournament.states[13].lock.id, '201');
  },
  'закрытие: строки 1 и 13 заполнены текстом, таблица A пересчитана, ручные записи целы'() {
    row(14)[8] = '2:2 вручную';
    const d = allOk(batch('sec1', play(13, 5, 5, 'home')));
    assert.equal(d.sync.ok, true);
    assert.deepEqual([row(1)[7], row(13)[7], row(13)[8]], ['1:0', '1:0', '5:5 (пен. 3:0)']);
    assert.equal(row(14)[8], '2:2 вручную');
    assert.equal(row(14)[7], 'из матча №2');
    const table = be.store.sheets.standings.rows;
    assert.deepEqual(table[1].slice(0, 3), ['A', '1', '30m']);
    assert.equal(table[1][11], '2');
    assert.equal(batch('sec1', [ev(13, 'foul', 'home')]).data.results[0].code, 'closed');
  },
  'админ открывает закрытый матч: ячейки возвращаются'() {
    const ops = play(13, 3, 2);
    allOk(batch('sec1', ops));
    allOk(batch('admin', [{ op: 'void', match_no: 13, event_id: ops.at(-1).event.event_id }]));
    assert.deepEqual([row(1)[7], row(13)[7], row(13)[8]], ['', 'из матча №1', '']);
  },
  'весь турнир: группы, посев, полуфиналы, финал'() {
    for (let no = 13; no <= 24; no++) allOk(batch('sec1', play(no, 3 + (no % 3), 1)));
    const t = boot().data.tournament;
    assert.equal(t.states[24].status, 'closed');
    assert.deepEqual([row(25)[5], row(25)[6], row(26)[5], row(28)[6]], ['30m', '617', '30m', 'ПИК']);
    allOk(batch('sec2', play(26, 2, 1)));
    allOk(batch('sec2', play(28, 1, 3)));
    assert.deepEqual(row(32).slice(5, 7), ['30m', 'ПИК']);
    assert.deepEqual(row(29).slice(5, 7), ['617', 'МФК Макан']);
    allOk(batch('sec1', play(30, 2, 1)));
    allOk(batch('sec1', play(32, 4, 4, 'away')));
    assert.equal(row(32)[8], '4:4 (пен. 0:3)');
  },
  'жребий при полном равенстве'() {
    // A: круг 30m > ПИК > КПД > 30m с одинаковым счётом, все обыграли Броуки
    const score = { 13: [2, 0], 15: [2, 1], 17: [1, 2], 19: [2, 0], 21: [2, 1], 23: [2, 0] };
    for (const no in score) allOk(batch('sec1', play(+no, ...score[no])));
    assert.equal(row(26)[5], 'A1');
    const r = act('admin', 'setSetting', { key: 'draw_A', value: ['КПД', '30m', 'ПИК'] });
    assert.equal(r.ok, true);
    assert.equal(row(26)[5], 'КПД');
    assert.equal(row(28)[6], '30m');
  },
  'сбой записи в публичную таблицу не мешает закрыть матч, админ повторяет запись'() {
    const sh = roster.sheets['Расписание'];
    const real = sh.getRange;
    sh.getRange = function (...a) {
      return Object.assign(real.apply(this, a), { setNumberFormat() { throw new Error('Нет прав на запись'); } });
    };
    const d = allOk(batch('sec1', play(13, 3, 2)));
    assert.deepEqual([d.sync.ok, d.states[13].status], [false, 'closed']);
    sh.getRange = real;
    assert.equal(act('sec1', 'syncSchedule').error.code, 'forbidden');
    assert.equal(act('admin', 'syncSchedule').data.sync.ok, true);
    assert.equal(row(13)[8], '3:2');
  },
  'обрыв между записью событий и пересчётом: повтор доводит до конца'() {
    const ops = play(13, 3, 2);
    boot();
    const real = be.store.insertSheet;
    be.store.insertSheet = function (n) {
      if (n === 'settings') throw new Error('Service timed out');
      return real.call(this, n);
    };
    delete be.store.sheets.settings;
    assert.equal(batch('sec1', ops).ok, false);
    be.store.insertSheet = real;
    const d = allOk(batch('sec1', ops));
    assert.equal(d.states[13].text, '3:2');
    assert.equal(row(13)[8], '3:2');
    assert.equal(be.store.sheets.events.rows.length, ops.length + 1);
  },
  'сброс тестовых данных: копии остаются, расписание возвращается, ручное не тронуто'() {
    const before = JSON.stringify(makeRoster().sheets['Расписание'].rows);
    for (let no = 13; no <= 24; no++) allOk(batch('sec1', play(no, 3 + (no % 3), 1)));
    act('admin', 'setSetting', { key: 'cardsEnabled', value: false });
    assert.equal(row(25)[5], '30m');
    be.reset();
    assert.equal(JSON.stringify(roster.sheets['Расписание'].rows), before);
    assert.equal(be.get({ action: 'match', no: '13', initData: init.viewer }).data.events.length, 0);
    const t = boot().data.tournament;
    assert.deepEqual([Object.keys(t.states).length, t.rules.cardsEnabled], [0, true]);
    assert.equal(Object.keys(be.store.sheets).filter((n) => n.startsWith('events_')).length, 1);
    allOk(batch('sec1', [ev(13, 'foul', 'home')]));
  },
  'зритель видит голы и ход матча, но не секретарей, протесты и отмены'() {
    const wrong = ev(13, 'goal', 'home', { half: 1, clock_sec: 9, player: 'Ошибка' });
    allOk(batch('sec1', [ev(13, 'ea_score', null, { data: { home: 1, away: 0 } }), ev(13, 'period', null, { half: 1, data: { action: 'start' } }), wrong,
      ev(13, 'goal', 'away', { half: 1, clock_sec: 20, player: 'Иванов Иван Тест' }), ev(13, 'note', 'home', { data: { text: 'секрет', protest: true } })]));
    allOk(batch('sec1', [{ op: 'void', match_no: 13, event_id: wrong.event.event_id }]));
    const view = (who) => be.get({ action: 'match', no: '13', initData: init[who] }).data;
    for (let i = 0; i < 2; i++) {
      const text = JSON.stringify([view('viewer'), boot('viewer').data.tournament.states]);
      assert.ok(!/test_sec1|author|секрет|Ошибка/.test(text), text);
      assert.deepEqual(view('viewer').events.map((e) => e.type), ['ea_score', 'period', 'goal']);
      assert.equal(view('sec2').events.length, 5);
      assert.equal(view('sec2').lock.name, '@test_sec1');
      assert.equal(boot('sec2').data.tournament.states[13].lock.name, '@test_sec1');
    }
    assert.deepEqual(boot('viewer').data.tournament.states[13].goals, [{ team: 'away', player: 'Иванов Иван Тест', own: false, value: 1 }]);
    assert.equal(be.get({ action: 'match', no: '13', rev: String(view('viewer').rev), initData: init.viewer }).data.unchanged, true);
  },
  'доступ: админ добавляет и убирает людей'() {
    const access = (who, payload) => act(who, payload ? 'setAccess' : 'getAccess', payload || {});
    const roles = (r) => r.data.people.map((p) => `${p.id}:${p.role}:${p.name}`);
    assert.deepEqual(roles(access('admin')), ['100:admin:', '201:secretary:', '202:secretary:']);
    assert.equal(access('sec1').error.code, 'forbidden');
    assert.equal(access('viewer').error.code, 'forbidden');
    assert.equal(access('sec1', { id: '201', role: 'admin' }).error.code, 'forbidden');
    assert.equal(batch('viewer', [ev(13, 'foul', 'home')]).error.code, 'forbidden');

    assert.deepEqual(roles(access('admin', { id: ' 9000 ', role: 'secretary', name: 'Анна' })).at(-1), '9000:secretary:Анна');
    assert.deepEqual(roles(access('admin', { id: '9000', role: 'admin', name: 'Анна' })).slice(0, 2), ['100:admin:', '9000:admin:Анна']);
    assert.equal(access('admin', { id: '201x', role: 'admin' }).error.code, 'bad_id');
    assert.equal(access('admin', { id: '9000', role: 'owner' }).error.code, 'bad_role');
    assert.deepEqual(roles(access('admin', { id: '9000', role: null })), ['100:admin:', '201:secretary:', '202:secretary:']);
  },
  'доступ: роль начинает и перестаёт действовать сразу, себя убрать нельзя'() {
    const big = { id: 555000, first_name: 'Новый' };
    const sign = signInitData(TOKEN, big);
    const role = () => be.get({ action: 'bootstrap', initData: sign }).data.user.role;
    assert.equal(role(), 'viewer');
    act('admin', 'setAccess', { id: '555000', role: 'admin', name: 'Новый' });
    assert.equal(role(), 'admin');
    const self = be.post({ initData: sign, action: 'setAccess', payload: { id: '555000', role: null } });
    assert.equal(self.error.code, 'self');
    act('admin', 'setAccess', { id: '555000', role: null });
    assert.equal(role(), 'viewer');
    assert.equal(be.post({ initData: sign, action: 'setAccess', payload: { id: '555000', role: 'admin' } }).error.code, 'forbidden');
  },
  'обнуление из приложения: только админ и только со словом'() {
    const before = JSON.stringify(makeRoster().sheets['Расписание'].rows);
    const late = ev(14, 'foul', 'home', { half: 1, clock_sec: 5 });
    allOk(batch('sec1', play(13, 3, 1)));
    assert.notEqual(JSON.stringify(roster.sheets['Расписание'].rows), before);
    assert.equal(act('sec1', 'reset', { confirm: 'СБРОС' }).error.code, 'forbidden');
    assert.equal(act('admin', 'reset', {}).error.code, 'confirm');
    assert.equal(boot().data.tournament.states[13].status, 'closed');
    late.event.created_at = new Date(Date.now() - 1000).toISOString();

    const r = act('admin', 'reset', { confirm: 'СБРОС' });
    assert.equal(r.ok, true, JSON.stringify(r.error));
    assert.deepEqual(r.data.tournament.states, {});
    assert.ok(r.data.tournament.reset_at);
    assert.equal(boot().data.tournament.reset_at, r.data.tournament.reset_at);
    assert.equal(JSON.stringify(roster.sheets['Расписание'].rows), before);
    assert.equal(Object.keys(be.store.sheets).filter((n) => n.startsWith('events_')).length, 1);
    assert.equal(batch('sec1', [late]).data.results[0].code, 'reset');
    const next = ev(13, 'foul', 'home', { half: 1, clock_sec: 5 });
    next.event.created_at = new Date(Date.now() + 5).toISOString();
    allOk(batch('sec1', [next]));
    assert.deepEqual(act('admin', 'getAccess', {}).data.people.length, 3);
  },
  'листы для чтения: матчи, ход, составы, группы'() {
    const text = (name) => be.store.sheets[name].rows.filter((r) => r.some(Boolean));
    be.setup();
    be.setup();
    assert.deepEqual(be.triggers, ['refreshReport']);
    assert.deepEqual([text('Матчи').length, text('Ход матчей').length, text('Составы').length, text('Группы').length], [17, 1, 1, 9]);

    const [a, b, c, d, e] = ['Абрикосов', 'Берёзкин', 'Виноградов', 'Гранатов', 'Дубов'].map((n) => `${n} Тест А`);
    const x = (n) => `${n} Тест Г`;
    const away = ['Абрикосов', 'Берёзкин', 'Виноградов', 'Гранатов', 'Дубов'].map(x);
    const p = (half, action) => ev(13, 'period', null, { half, clock_sec: action === 'end' ? 450 : 0, data: { action } });
    const miss = ev(13, 'goal', 'away', { half: 1, clock_sec: 30, player: x('Дубов') });
    const technical = JSON.stringify(['events', 'matches'].map((n) => be.store.sheets[n].rows[0]));
    allOk(batch('sec1', [
      ev(13, 'lineup', null, { data: { home: [a, b, c, d, e], away, ea_players: { home: [a, b, c, d], away: away.slice(0, 4) } } }),
      ev(13, 'lineup_confirmed', 'home'), ev(13, 'ea_score', null, { data: { home: 3, away: 1 } }), ev(13, 'card_pick', 'home', { data: { card: 'double' } }),
      p(1, 'start'), miss, ev(13, 'goal', 'home', { half: 1, clock_sec: 75, player: a }),
      ev(13, 'card_play', 'home', { half: 1, clock_sec: 200, data: { card: 'double' } }), ev(13, 'goal', 'home', { half: 1, clock_sec: 210, player: a }),
      ev(13, 'foul', 'away', { half: 1, clock_sec: 220, player: x('Берёзкин') }), ev(13, 'yellow', 'away', { half: 1, clock_sec: 220, player: x('Берёзкин') }),
      p(1, 'end'), p(2, 'start'), ev(13, 'goal', 'away', { half: 2, clock_sec: 5, player: b, data: { own_goal: true } }), p(2, 'end'),
      ev(13, 'note', 'away', { half: 2, clock_sec: 450, data: { text: '=1+1', protest: true } }), ev(13, 'sign', 'home'), ev(13, 'sign', 'away'), ev(13, 'close'),
    ]));
    allOk(batch('admin', [{ op: 'void', match_no: 13, event_id: miss.event.event_id }]));
    be.report();

    const m = Object.fromEntries(text('Матчи')[0].map((k, i) => [k, text('Матчи')[1][i]]));
    assert.deepEqual([m['№'], m['Этап'], m['Команда 1'], m['Статус'], m['EA FC'], m['Счёт'], m['Победитель'], m['Очки']], ['13', 'Группа A', '30m', 'Закрыт', '3:1', '7:1', '30m', '3 – 0']);
    assert.equal(m['Голы команды 1'].split('\n')[0], 'Абрикосов Тест');
    assert.ok(m['Голы команды 1'].includes('Абрикосов Тест (за два)') && m['Голы команды 1'].includes('автогол'), m['Голы команды 1']);
    assert.deepEqual([m['Голы команды 2'], m['Фолы, 1-й тайм'], m['Фолы, 2-й тайм'], m['Подписи']], ['', '0 – 1', '0 – 0', '30m\nБроуки']);
    assert.ok(m['Сыгранные карточки'].includes('«Двойной гол»') && m['Предупреждения и удаления'].includes('Берёзкин Тест, Броуки') && m['Заметки и протесты'].includes('Протест: =1+1'));

    const log = text('Ход матчей').slice(1);
    assert.ok(!log.some((r) => r[6] === x('Дубов')), 'отменённый гол не должен попасть в ход матча');
    assert.deepEqual(log.find((r) => r[5] === 'Гол, за два').slice(0, 8), ['13', '30m – Броуки', '1', '3:30', '30m', 'Гол, за два', a, '6:1']);
    const squad = text('Составы').slice(1);
    assert.equal(squad.length, 10);
    assert.deepEqual(squad[0].slice(2, 9), ['30m', a, 'да', 'да', '2', '', '']);
    assert.deepEqual([squad[0][10], squad[5][10], squad[6][7]], ['да', 'нет', '1']);
    assert.deepEqual(text('Группы')[1].slice(0, 4), ['A', '1', '30m', '1']);
    assert.equal(JSON.stringify(['events', 'matches'].map((n) => be.store.sheets[n].rows[0])), technical);

    be.store.sheets['Матчи'].rows[1][3] = 'метка';
    be.report();
    assert.equal(be.store.sheets['Матчи'].rows[1][3], 'метка', 'без изменений лист не переписывается');
    be.reset();
    assert.deepEqual([text('Матчи')[1][5], text('Ход матчей').length, text('Составы').length], ['Не начат', 1, 1]);
  },
  'настройка перекрывает rules.json'() {
    act('admin', 'setSetting', { key: 'cardsEnabled', value: false });
    assert.equal(boot().data.tournament.rules.cardsEnabled, false);
  },
};

let failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  fresh();
  try {
    fn();
    console.log('ok  ', name);
  } catch (err) {
    failed++;
    console.log('FAIL', name, '\n', err.message);
  }
}
process.exit(failed ? 1 : 0);
