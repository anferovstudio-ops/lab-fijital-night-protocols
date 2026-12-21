const isLocal = ['localhost', '127.0.0.1'].includes(location.hostname);

export const CONFIG = {
  // URL веб-приложения Apps Script (заканчивается на /exec), README, шаг 1
  APPS_SCRIPT_URL: isLocal ? '/exec' : 'PASTE_APPS_SCRIPT_EXEC_URL',
  // Имя бота без @, README, шаг 3
  BOT_USERNAME: 'PASTE_BOT_USERNAME',
  VERSION: '1.0.0',
};
