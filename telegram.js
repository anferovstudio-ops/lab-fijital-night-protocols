// Обёртка над Telegram.WebApp. Если скрипт Telegram не загрузился, initData берётся из адреса, а кнопки рисуются в HTML.

const SDK_URL = 'https://telegram.org/js/telegram-web-app.js';
const SDK_TIMEOUT_MS = 4000;
const SAVED = 'labnight:initData';

let app = null;
let native = false;
export let initData = '';

function readInitData() {
  const fromHash = new URLSearchParams(location.hash.slice(1)).get('tgWebAppData');
  try {
    if (fromHash) sessionStorage.setItem(SAVED, fromHash);
    return fromHash || sessionStorage.getItem(SAVED) || '';
  } catch {
    return fromHash || '';
  }
}

function loadSdk() {
  return new Promise((resolve) => {
    const s = document.createElement('script');
    const timer = setTimeout(resolve, SDK_TIMEOUT_MS);
    s.onload = s.onerror = () => { clearTimeout(timer); resolve(); };
    s.src = SDK_URL;
    document.head.append(s);
  });
}

const can = (version) => Boolean(app && app.isVersionAtLeast && app.isVersionAtLeast(version));

export async function initTelegram() {
  initData = readInitData();
  await loadSdk();
  app = (window.Telegram && window.Telegram.WebApp) || null;
  if (!app) return;
  initData = app.initData || initData;
  native = app.platform !== 'unknown';
  if (!native) return;
  app.ready();
  app.expand();
  if (can('7.7')) app.disableVerticalSwipes();
  if (app.colorScheme === 'dark') {
    const p = app.themeParams;
    const css = document.documentElement.style;
    const card = [p.section_bg_color, p.secondary_bg_color].find((x) => x && x !== p.bg_color);
    for (const [name, value] of [['--bg', p.bg_color], ['--card', card], ['--text', p.text_color], ['--muted', p.hint_color]]) {
      if (value) css.setProperty(name, value);
    }
  }
  if (can('6.1')) {
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
    app.setHeaderColor(bg);
    app.setBackgroundColor(bg);
  }
}

export function telegramUser() {
  try {
    return JSON.parse(new URLSearchParams(initData).get('user'));
  } catch {
    return null;
  }
}

let mainHandler = null;
let backHandler = null;

// Возвращает true, если кнопку показал сам Telegram и рисовать её в HTML не нужно
export function setMainButton(btn) {
  if (!native) return false;
  if (mainHandler) app.MainButton.offClick(mainHandler);
  mainHandler = btn ? btn.onClick : null;
  if (!btn) {
    app.MainButton.hide();
    return true;
  }
  app.MainButton.setParams({ text: btn.text, color: '#b9d83a', text_color: '#131a0c', is_active: true, is_visible: true });
  app.MainButton.onClick(mainHandler);
  return true;
}

export function setBackButton(onClick) {
  if (!native || !can('6.1')) return false;
  if (backHandler) app.BackButton.offClick(backHandler);
  backHandler = onClick;
  if (!onClick) {
    app.BackButton.hide();
    return true;
  }
  app.BackButton.onClick(onClick);
  app.BackButton.show();
  return true;
}

export function setClosingConfirmation(on) {
  if (native && can('6.2')) app[on ? 'enableClosingConfirmation' : 'disableClosingConfirmation']();
}

export function haptic(kind) {
  if (native && can('6.1')) {
    if (kind === 'light') app.HapticFeedback.impactOccurred('medium');
    else app.HapticFeedback.notificationOccurred(kind);
  } else if (navigator.vibrate) {
    navigator.vibrate(kind === 'light' ? 20 : [80, 60, 80]);
  }
}
