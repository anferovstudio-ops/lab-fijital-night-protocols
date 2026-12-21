const isLocal = ['localhost', '127.0.0.1'].includes(location.hostname);

export const CONFIG = {
  // URL веб-приложения Apps Script (заканчивается на /exec), README, шаг 1
  APPS_SCRIPT_URL: isLocal ? '/exec' : 'https://script.google.com/macros/s/AKfycbzPy6lNPv1sSQviY38UDvS2vg-nDpfFhgb8XopF7hrIB9eyDcM8NT7trcKoMNBIsT7m/exec',
  // Имя бота без @, README, шаг 3
  BOT_USERNAME: 'winterlabbot',
  // После этого времени обнуление протоколов спрашивает строже
  START: '2026-12-21T22:30:00+03:00',
  VERSION: '1.4.0',
};
