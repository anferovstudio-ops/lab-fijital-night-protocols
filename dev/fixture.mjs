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
