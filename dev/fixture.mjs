// Тестовые данные: команды и сетка как в публичной таблице, игроки вымышленные (репозиторий публичный).
import { Spreadsheet } from './gas-shim.mjs';

export const TOKEN = '000000:LOCAL-TEST-TOKEN';
export const USERS = {
  admin: { id: 100, first_name: 'Админ', username: 'test_admin' },
  sec1: { id: 201, first_name: 'Секретарь', username: 'test_sec1' },
  sec2: { id: 202, first_name: 'Второй', username: 'test_sec2' },
  viewer: { id: 900, first_name: 'Зритель' },
};
export const PROPS = { BOT_TOKEN: TOKEN, ADMIN_IDS: '100', SECRETARY_IDS: '201, 202', ROSTER_SHEET_ID: 'roster-test', DEV_MODE: 'false' };

const A = ['30m', 'ПИК', 'КПД', 'Броуки'];
const B = ['МФК Макан', '617', 'ФК Толстый Фраер', 'НОЖ'];
const ORDER = [[0, 3], [1, 2], [0, 2], [1, 3], [0, 1], [2, 3]];
const NAMES = ['Абрикосов', 'Берёзкин', 'Виноградов', 'Гранатов', 'Дубов', 'Ельников', 'Жасминов', 'Зверобоев', 'Ирисов'];

// Итоговая сетка вечера: время EA FC, время футзала, группа, команды
const FINAL = [
  ['23:00', '23:30', 'A', '30m', 'Броуки'], ['22:30', '23:55', 'B', '617', 'МФК Макан'],
  ['23:45', '00:20', 'A', 'ПИК', 'КПД'], ['23:20', '00:45', 'B', 'НОЖ', 'ФК Толстый Фраер'],
  ['00:35', '01:10', 'A', '30m', 'КПД'], ['00:10', '01:35', 'B', '617', 'ФК Толстый Фраер'],
  ['01:25', '02:00', 'A', 'ПИК', 'Броуки'], ['01:00', '02:25', 'B', 'НОЖ', 'МФК Макан'],
  ['02:15', '02:50', 'A', '30m', 'ПИК'], ['01:50', '03:15', 'B', '617', 'НОЖ'],
  ['03:05', '03:40', 'A', 'КПД', 'Броуки'], ['02:40', '04:05', 'B', 'ФК Толстый Фраер', 'МФК Макан'],
];

export function makeFinalRoster() {
  const book = makeRoster();
  const { rows } = book.sheets['Расписание'];
  FINAL.forEach(([ea, futsal, ...pair], i) => {
    rows[i + 1].splice(1, 1, ea);
    rows[i + 1].splice(4, 3, ...pair);
    rows[i + 13].splice(1, 1, futsal);
    rows[i + 13].splice(4, 3, ...pair);
  });
  [['25', '04:30'], ['26', '04:50'], ['27', '04:50'], ['28', '04:30'], ['31', '05:20'], ['32', '05:40'], ['33', 'после финала']].forEach(([no, time]) => { rows[no][1] = time; });
  rows[29].fill('');
  rows[30].fill('');
  return book;
}

export function makeRoster() {
  const squads = [['Команда', 'Роль', 'ФИО']];
  [...A, ...B].forEach((team, t) => {
    const size = team === 'КПД' ? 6 : 9;
    for (let i = 0; i < size; i++) squads.push([team, i ? 'Игрок' : 'Капитан', `${NAMES[i]} Тест ${'АБВГДЕЖЗ'[t]}`]);
  });
  const rows = [];
  ORDER.forEach(([x, y]) => rows.push(['A', A[x], A[y]], ['B', B[x], B[y]]));
  const time = (m) => `${String((22 + Math.floor(m / 60)) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const span = (from, len) => `${time(from)}–${time(from + len)}`;
  const s = [['№', 'Время', 'Этап', 'Место', 'Группа', 'Команда 1', 'Команда 2', 'Счет EA FC', 'Счет итог']];
  rows.forEach((r, i) => s.push([String(i + 1), span(Math.floor(i / 2) * 15, 15), 'EA FC 27', `Приставка ${(i % 2) + 1}`, ...r, '', '']));
  rows.forEach((r, i) => s.push([String(i + 13), span(90 + i * 20, 20), 'Футзал', 'Паркет', ...r, `из матча №${i + 1}`, '']));
  const po = [['Полуфинал 1', 'A1', 'B2'], ['Полуфинал 2', 'B1', 'A2'], ['За 3-е место', 'Проигравший ПФ1', 'Проигравший ПФ2'], ['Финал', 'Победитель ПФ1', 'Победитель ПФ2']];
  po.forEach((r, i) => {
    s.push([String(25 + i * 2), span(330 + i * 25, 15), 'EA FC 27', `Приставка ${(i % 2) + 1}`, ...r, '', '']);
    s.push([String(26 + i * 2), span(345 + i * 25, 20), 'Футзал', 'Паркет', ...r, '', '']);
  });
  s.push(['33', '05:30–06:00', 'Награждение', '', '', '', '', '', '']);
  return new Spreadsheet({ Составы: squads, Расписание: s });
}
