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
    const events = be.get({ action: 'match', no: '13', initData: init.viewer }).data.events;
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
    assert.equal(boot().data.tournament.states[13].lock.id, '201');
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
