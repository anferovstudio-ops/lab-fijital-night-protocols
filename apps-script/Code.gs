// Бэкенд протоколов. Правила и счёт — в Engine.gs (генерируется из engine.js).

var EVENT_COLS = ['event_id', 'match_no', 'type', 'team', 'player', 'half', 'clock_sec', 'data', 'author_id', 'author_name', 'created_at', 'received_at', 'voided_by', 'voided_at'];
var MATCH_COLS = ['match_no', 'status', 'home', 'away', 'ea', 'score', 'signed', 'lock_id', 'lock_name', 'rev', 'state', 'updated_at'];
var SHEETS = {
  events: EVENT_COLS,
  matches: MATCH_COLS,
  standings: ['group', 'place', 'team', 'played', 'w', 'wp', 'lp', 'l', 'gf', 'ga', 'gd', 'pts', 'needs_draw'],
  audit: ['at', 'user_id', 'user_name', 'action', 'details'],
  settings: ['key', 'value'],
};
var TEAM_EVENTS = ['lineup_confirmed', 'card_pick', 'goal', 'foul', 'ten_m', 'card_play', 'yellow', 'red', 'shootout', 'tech_loss', 'sign', 'sub_on', 'sub_off'];
var COMMON_EVENTS = ['lineup', 'ea_score', 'period', 'clock', 'note', 'close'];
var ADMIN_EVENTS = ['adjust'];
var SETTING_KEYS = ['cardsEnabled', 'gkPassRuleEnabled', 'draw_A', 'draw_B'];
var AUTH_TTL_SEC = 24 * 3600;

function doGet(e) {
  return respond_(function () {
    var p = e.parameter;
    var user = auth_(p.initData, p.dev);
    var hide = user.role === 'viewer';
    if (p.action === 'bootstrap') return { user: user, tournament: hide ? publicBoot_(bootstrap_()) : bootstrap_() };
    if (p.action === 'match') return hide ? publicMatch_(matchView_(matchNo_(p.no), p.rev)) : matchView_(matchNo_(p.no), p.rev);
    throw fail_('bad_action', 'Неизвестное действие');
  });
}

function doPost(e) {
  return respond_(function () {
    var body = JSON.parse(e.postData.contents);
    var user = auth_(body.initData, body.dev);
    if (user.role === 'viewer') throw fail_('forbidden', 'Нет прав на запись');
    var p = body.payload || {};
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(20000)) throw fail_('busy', 'Сервер занят');
    try {
      switch (body.action) {
        case 'batch': return applyOps_(user, p.ops);
        case 'addEvent': return applyOps_(user, [{ op: 'add', event: p.event }]);
        case 'voidEvent': return applyOps_(user, [{ op: 'void', match_no: p.match_no, event_id: p.event_id }]);
        case 'lock': return setLock_(user, matchNo_(p.match_no), p.force === true);
        case 'unlock': return unlock_(user, matchNo_(p.match_no));
        case 'setSetting': return setSetting_(user, p.key, p.value);
        case 'syncSchedule': requireAdmin_(user); return { sync: syncSchedule_(readMatchRows_()) };
        case 'getAccess': requireAdmin_(user); return { people: listAccess_() };
        case 'setAccess': return setAccess_(user, p.id, p.role, p.name);
        case 'reset': return resetFromApp_(user, p.confirm);
      }
      throw fail_('bad_action', 'Неизвестное действие');
    } finally {
      SpreadsheetApp.flush();
      lock.releaseLock();
    }
  });
}

function respond_(fn) {
  var out;
  try {
    out = { ok: true, data: fn(), server_now: Date.now() };
  } catch (err) {
    if (!err.code) console.error(err.stack || String(err));
    out = { ok: false, error: { code: err.code || 'server', message: err.code ? err.message : 'Ошибка сервера: ' + err.message }, server_now: Date.now() };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function fail_(code, message) {
  var err = new Error(message);
  err.code = code;
  return err;
}

// ---------- Авторизация ----------

// Script Properties имеют дневной лимит чтений, поэтому держим их в кэше минуту.
function config_() {
  var cache = CacheService.getScriptCache();
  var hit = cache.get('config');
  if (hit) return JSON.parse(hit);
  var p = PropertiesService.getScriptProperties().getProperties();
  var cfg = {
    secret: p.BOT_TOKEN ? Utilities.computeHmacSha256Signature(bytes_(p.BOT_TOKEN.trim()), bytes_('WebAppData')) : null,
    admins: ids_(p.ADMIN_IDS),
    secretaries: ids_(p.SECRETARY_IDS),
    roster: String(p.ROSTER_SHEET_ID || '').trim(),
    dev: p.DEV_MODE === 'true',
  };
  cache.put('config', JSON.stringify(cfg), 60);
  return cfg;
}

function ids_(s) {
  return String(s || '').split(',').map(function (x) { return x.trim(); }).filter(String);
}

function bytes_(s) {
  return Utilities.newBlob(s).getBytes();
}

function hex_(b) {
  return b.map(function (x) { return ('0' + (x & 255).toString(16)).slice(-2); }).join('');
}

function auth_(initData, dev) {
  var cfg = config_();
  if (!initData) {
    if (dev && cfg.dev) return { id: '0', name: 'dev', role: 'admin' };
    throw fail_('auth', 'Откройте приложение через бота');
  }
  if (!cfg.secret) throw fail_('setup', 'В Script Properties не задан BOT_TOKEN');
  var fields = {};
  initData.split('&').forEach(function (pair) {
    var i = pair.indexOf('=');
    fields[decodeURIComponent(pair.slice(0, i))] = decodeURIComponent(pair.slice(i + 1).replace(/\+/g, ' '));
  });
  var check = Object.keys(fields).filter(function (k) { return k !== 'hash'; }).sort().map(function (k) { return k + '=' + fields[k]; }).join('\n');
  if (hex_(Utilities.computeHmacSha256Signature(bytes_(check), cfg.secret)) !== fields.hash) throw fail_('auth', 'Подпись Telegram не прошла проверку');
  if (Date.now() / 1000 - Number(fields.auth_date) > AUTH_TTL_SEC) throw fail_('auth', 'Сессия устарела, закройте и откройте приложение заново');
  var u = JSON.parse(fields.user);
  var id = String(u.id);
  var role = cfg.admins.indexOf(id) >= 0 ? 'admin' : cfg.secretaries.indexOf(id) >= 0 ? 'secretary' : 'viewer';
  return { id: id, name: u.username ? '@' + u.username : [u.first_name, u.last_name].filter(Boolean).join(' '), role: role };
}

function requireAdmin_(user) {
  if (user.role !== 'admin') throw fail_('forbidden', 'Это может только админ');
}

// ---------- Доступ ----------

// Списки живут в Script Properties, как и при ручной настройке. Имена, введённые админом, — в ACCESS_NAMES.
function listAccess_() {
  var p = PropertiesService.getScriptProperties().getProperties();
  var names = JSON.parse(p.ACCESS_NAMES || '{}');
  var admins = ids_(p.ADMIN_IDS);
  return admins.concat(ids_(p.SECRETARY_IDS)).filter(function (id, i, all) { return all.indexOf(id) === i; }).map(function (id) {
    return { id: id, role: admins.indexOf(id) >= 0 ? 'admin' : 'secretary', name: names[id] || '' };
  });
}

function setAccess_(user, id, role, name) {
  requireAdmin_(user);
  id = String(id || '').trim();
  if (!/^\d{4,15}$/.test(id)) throw fail_('bad_id', 'Telegram ID состоит только из цифр');
  if (['admin', 'secretary', null].indexOf(role) < 0) throw fail_('bad_role', 'Неизвестная роль');
  if (id === user.id && role !== 'admin') throw fail_('self', 'Себя лишить доступа нельзя, это может другой админ');
  var props = PropertiesService.getScriptProperties();
  var p = props.getProperties();
  var names = JSON.parse(p.ACCESS_NAMES || '{}');
  var without = function (list) { return ids_(list).filter(function (x) { return x !== id; }); };
  var admins = without(p.ADMIN_IDS);
  var secretaries = without(p.SECRETARY_IDS);
  if (role) (role === 'admin' ? admins : secretaries).push(id);
  delete names[id];
  if (role && name) names[id] = String(name).trim().slice(0, 60);
  props.setProperties({ ADMIN_IDS: admins.join(','), SECRETARY_IDS: secretaries.join(','), ACCESS_NAMES: JSON.stringify(names) });
  CacheService.getScriptCache().remove('config');
  audit_(user, 'setAccess', { id: id, role: role });
  return { people: listAccess_() };
}

// ---------- Листы ----------

// Все листы в текстовом формате: иначе «3:1» станет временем, а команда «617» числом.
function sheet_(name) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(name);
  if (sh) return sh;
  try {
    sh = ss.insertSheet(name);
  } catch (err) {
    // Во время обнуления лист мог только что создать другой запрос
    sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
    if (sh) return sh;
    throw err;
  }
  sh.getRange(1, 1, sh.getMaxRows(), sh.getMaxColumns()).setNumberFormat('@');
  sh.getRange(1, 1, 1, SHEETS[name].length).setValues([SHEETS[name]]);
  sh.setFrozenRows(1);
  return sh;
}

function readRows_(name) {
  var sh = sheet_(name);
  var last = sh.getLastRow();
  if (last < 2) return [];
  var cols = SHEETS[name];
  return sh.getRange(2, 1, last - 1, cols.length).getDisplayValues().map(function (r, i) {
    var o = { _row: i + 2 };
    cols.forEach(function (c, j) { o[c] = r[j]; });
    return o;
  });
}

function safe_(v) {
  var s = v === null || v === undefined ? '' : String(v);
  return /^[=+]/.test(s) ? "'" + s : s;
}

function writeRows_(name, startRow, rows) {
  if (!rows.length) return;
  var cols = SHEETS[name];
  var sh = sheet_(name);
  var need = startRow + rows.length - 1 - sh.getMaxRows();
  if (need > 0) sh.insertRowsAfter(sh.getMaxRows(), need + 200);
  sh.getRange(startRow, 1, rows.length, cols.length).setNumberFormat('@').setValues(
    rows.map(function (o) { return cols.map(function (c) { return safe_(o[c]); }); })
  );
}

function audit_(user, action, details) {
  writeRows_('audit', sheet_('audit').getLastRow() + 1, [
    { at: new Date().toISOString(), user_id: user.id, user_name: user.name, action: action, details: JSON.stringify(details) },
  ]);
}

function toEvent_(r) {
  return {
    event_id: r.event_id,
    match_no: Number(r.match_no),
    type: r.type,
    team: r.team || null,
    player: r.player || null,
    half: Number(r.half),
    clock_sec: Number(r.clock_sec),
    data: JSON.parse(r.data || '{}'),
    author_id: r.author_id,
    author_name: r.author_name,
    created_at: r.created_at,
    voided_by: r.voided_by || null,
  };
}

// ---------- Чтение ----------

// Ключ содержит версию, которую меняет каждая запись. Чтение, начатое до записи, кладёт результат под старую версию и никому не мешает.
function cached_(name, sec, build) {
  var cache = CacheService.getScriptCache();
  var key = name + ':' + (cache.get('ver_' + name) || '0');
  var hit = cache.get(key);
  if (hit) return JSON.parse(hit);
  var value = build();
  try {
    cache.put(key, JSON.stringify(value), sec);
  } catch (err) {
    console.warn('Не поместилось в кэш: ' + key);
  }
  return value;
}

function source_() {
  return cached_('source', 60, function () {
    var id = config_().roster;
    if (!id) throw fail_('setup', 'В Script Properties не задан ROSTER_SHEET_ID');
    var ss = SpreadsheetApp.openById(id);
    var teams = {};
    ss.getSheetByName('Составы').getDataRange().getDisplayValues().slice(1).forEach(function (r) {
      var team = r[0].trim();
      var name = r[2].trim();
      if (!team || !name) return;
      if (!teams[team]) teams[team] = [];
      teams[team].push({ name: name, captain: r[1].trim() === 'Капитан' });
    });
    var schedule = ss.getSheetByName('Расписание').getDataRange().getDisplayValues().slice(1)
      .filter(function (r) { return /^\d+$/.test(r[0].trim()); })
      .map(function (r) {
        return { no: Number(r[0]), time: r[1].trim(), stage: r[2].trim(), place: r[3].trim(), group: r[4].trim(), home: r[5].trim(), away: r[6].trim() };
      });
    return { teams: teams, schedule: schedule };
  });
}

function settings_() {
  var out = {};
  readRows_('settings').forEach(function (r) { out[r.key] = JSON.parse(r.value); });
  return out;
}

function rules_(settings) {
  var rules = JSON.parse(JSON.stringify(RULES_DEFAULT));
  ['cardsEnabled', 'gkPassRuleEnabled'].forEach(function (k) { if (k in settings) rules[k] = settings[k]; });
  return rules;
}

function readMatchRows_() {
  var map = {};
  readRows_('matches').forEach(function (r) {
    r.state = JSON.parse(r.state || '{}');
    map[r.match_no] = r;
  });
  return map;
}

function matchPublic_(r) {
  return Object.assign({ rev: Number(r.rev || 0), lock: r.lock_id ? { id: r.lock_id, name: r.lock_name } : null }, r.state);
}

function bootstrap_() {
  return cached_('bootstrap', 60, function () {
    var src = source_();
    var settings = settings_();
    var states = {};
    var rows = readMatchRows_();
    Object.keys(rows).forEach(function (no) { states[no] = matchPublic_(rows[no]); });
    return { teams: src.teams, schedule: src.schedule, rules: rules_(settings), draws: { A: settings.draw_A || null, B: settings.draw_B || null }, states: states, reset_at: settings.reset_at || '' };
  });
}

function matchView_(no, rev) {
  var view = cached_('match_' + no, 60, function () {
    var row = readMatchRows_()[no];
    var events = readRows_('events').filter(function (r) { return Number(r.match_no) === no; }).map(toEvent_);
    return Object.assign({ no: no, events: events }, row ? matchPublic_(row) : { rev: 0, lock: null, status: 'new' });
  });
  return rev !== undefined && String(view.rev) === String(rev) ? { no: no, rev: view.rev, unchanged: true } : view;
}

// Зрителям не нужны имена секретарей, протесты, заметки и отменённые события
function publicBoot_(t) {
  Object.keys(t.states).forEach(function (no) { t.states[no].lock = null; });
  return t;
}

function publicMatch_(view) {
  if (view.unchanged) return view;
  view.lock = null;
  view.events = view.events.filter(function (e) { return !e.voided_by && e.type !== 'note'; });
  view.events.forEach(function (e) { delete e.author_id; delete e.author_name; });
  return view;
}

function matchNo_(v) {
  var no = Number(v);
  if (!(no >= 13 && no <= 32) || (no > 24 && no % 2)) throw fail_('bad_match', 'Нет такого матча');
  return no;
}

function dropCache_(nos) {
  SpreadsheetApp.flush();
  var versions = {};
  ['bootstrap'].concat((nos || []).map(function (n) { return 'match_' + n; })).forEach(function (name) {
    versions['ver_' + name] = Utilities.getUuid();
  });
  CacheService.getScriptCache().putAll(versions, 21600);
}

// ---------- Запись событий ----------

function cleanEvent_(e, user) {
  var allowed = TEAM_EVENTS.concat(COMMON_EVENTS, user.role === 'admin' ? ADMIN_EVENTS : []);
  if (!e || !/^[0-9a-f-]{36}$/i.test(e.event_id)) throw fail_('bad_event', 'Некорректный event_id');
  if (allowed.indexOf(e.type) < 0) throw fail_('bad_event', 'Недопустимый тип события');
  var hasTeam = e.team === 'home' || e.team === 'away';
  if (TEAM_EVENTS.indexOf(e.type) >= 0 && !hasTeam) throw fail_('bad_event', 'Не указана команда');
  var data = JSON.stringify(e.data || {});
  if (data.length > 8000) throw fail_('bad_event', 'Слишком большое событие');
  if (isNaN(Date.parse(e.created_at))) throw fail_('bad_event', 'Некорректное время');
  return {
    event_id: e.event_id,
    match_no: matchNo_(e.match_no),
    type: e.type,
    team: hasTeam ? e.team : '',
    player: e.player ? String(e.player).slice(0, 120) : '',
    half: [1, 2].indexOf(Number(e.half)) >= 0 ? Number(e.half) : 0,
    clock_sec: Math.max(0, Math.round(Number(e.clock_sec) || 0)),
    data: data,
    author_id: user.id,
    author_name: user.name,
    created_at: new Date(e.created_at).toISOString(),
    received_at: new Date().toISOString(),
    voided_by: '',
    voided_at: '',
  };
}

function applyOps_(user, ops) {
  if (!Array.isArray(ops) || !ops.length || ops.length > 100) throw fail_('bad_ops', 'Пустая или слишком большая пачка');
  var rows = readRows_('events');
  var byId = {};
  rows.forEach(function (r) { byId[r.event_id] = r; });
  var matches = readMatchRows_();
  var nextRow = rows.length + 2;
  var added = [];
  var voided = [];
  var touched = {};
  var isClosed = {};
  var settings = settings_();

  var checkAccess = function (no) {
    var m = matches[no] || (matches[no] = { match_no: no, rev: 0, lock_id: '', lock_name: '', state: {} });
    if (user.role === 'admin') return;
    if (!(no in isClosed)) isClosed[no] = m.state.status === 'closed';
    if (isClosed[no]) throw fail_('closed', 'Матч закрыт, правит только админ');
    if (m.lock_id && m.lock_id !== user.id) throw fail_('locked', 'Матч ведёт ' + m.lock_name);
    if (!m.lock_id) {
      m.lock_id = user.id;
      m.lock_name = user.name;
      touched[no] = true;
    }
  };

  var results = ops.map(function (op) {
    var id = op.op === 'add' ? op.event && op.event.event_id : op.event_id;
    try {
      if (op.op === 'add') {
        // Повтор после обрыва: событие уже в логе, но пересчёт мог не выполниться
        if (byId[id]) {
          touched[byId[id].match_no] = true;
          return { event_id: id, ok: true };
        }
        var ev = cleanEvent_(op.event, user);
        if (settings.reset_at && ev.created_at < settings.reset_at) throw fail_('reset', 'Протоколы обнулили, эта запись устарела');
        checkAccess(Number(ev.match_no));
        byId[id] = ev;
        added.push(ev);
        touched[ev.match_no] = true;
        if (ev.type === 'close') isClosed[ev.match_no] = true;
        return { event_id: id, ok: true };
      }
      if (op.op !== 'void') throw fail_('bad_op', 'Неизвестная операция');
      var row = byId[id];
      if (!row) throw fail_('not_found', 'Событие не найдено');
      if (row.voided_by) {
        touched[row.match_no] = true;
        return { event_id: id, ok: true };
      }
      checkAccess(Number(row.match_no));
      if (user.role !== 'admin' && row.author_id !== user.id) throw fail_('forbidden', 'Чужое событие отменяет только админ');
      row.voided_by = user.id;
      row.voided_at = new Date().toISOString();
      if (row._row) voided.push(row);
      touched[row.match_no] = true;
      return { event_id: id, ok: true };
    } catch (err) {
      if (!err.code) throw err;
      return { event_id: id, ok: false, code: err.code, message: err.message };
    }
  });

  writeRows_('events', nextRow, added);
  voided.forEach(function (r) { writeRows_('events', r._row, [r]); });

  var nos = Object.keys(touched).map(Number);
  var all = rows.concat(added);
  var rules = rules_(settings);
  var tableChanged = false;
  var reopened = [];
  nos.forEach(function (no) {
    var m = matches[no] || (matches[no] = { match_no: no, rev: 0, lock_id: '', lock_name: '', state: {} });
    var before = m.state.status === 'closed' ? JSON.stringify(m.state.result) : '';
    m.state = matchSummary(all.filter(function (r) { return Number(r.match_no) === no; }).map(toEvent_), rules);
    var after = m.state.status === 'closed' ? JSON.stringify(m.state.result) : '';
    if (after && !before) m.lock_id = m.lock_name = '';
    if (after !== before) tableChanged = true;
    if (before && !after) reopened.push(no);
    m.rev = Date.now();
  });
  saveMatches_(matches, nos);
  audit_(user, 'batch', { matches: nos, added: added.map(function (e) { return e.type + ':' + e.event_id; }), voided: voided.map(function (e) { return e.event_id; }), rejected: results.filter(function (r) { return !r.ok; }) });
  dropCache_(nos);

  var sync = null;
  if (tableChanged) sync = syncSchedule_(matches, reopened);
  var states = {};
  nos.forEach(function (no) { states[no] = matchPublic_(matches[no]); });
  return { results: results, states: states, sync: sync };
}

function saveMatches_(matches, nos) {
  var src = tournament(pairSchedule(source_().schedule, RULES_DEFAULT), publicStates_(matches), RULES_DEFAULT, draws_());
  var next = sheet_('matches').getLastRow() + 1;
  nos.forEach(function (no) {
    var m = matches[no];
    var info = src.matches.filter(function (x) { return x.no === no; })[0] || {};
    var st = m.state;
    if (!m._row) m._row = next++;
    writeRows_('matches', m._row, [{
      match_no: no,
      status: st.status || 'new',
      home: info.home,
      away: info.away,
      ea: st.ea ? st.ea.home + ':' + st.ea.away : '',
      score: st.text || '',
      signed: st.signs ? ['home', 'away'].filter(function (t) { return st.signs[t]; }).join(',') : '',
      lock_id: m.lock_id,
      lock_name: m.lock_name,
      rev: m.rev,
      state: JSON.stringify(st),
      updated_at: new Date().toISOString(),
    }]);
  });
}

function publicStates_(matches) {
  var out = {};
  Object.keys(matches).forEach(function (no) { out[no] = matches[no].state; });
  return out;
}

function draws_() {
  var s = settings_();
  return { A: s.draw_A || null, B: s.draw_B || null };
}

// ---------- Замок ----------

function setLock_(user, no, force) {
  var matches = readMatchRows_();
  var m = matches[no] || (matches[no] = { match_no: no, rev: 0, lock_id: '', lock_name: '', state: { status: 'new' } });
  if (m.lock_id && m.lock_id !== user.id && !(force && user.role === 'admin')) throw fail_('locked', 'Матч ведёт ' + m.lock_name);
  if (m.state.status === 'closed') requireAdmin_(user);
  if (m.lock_id !== user.id) {
    audit_(user, force ? 'force_lock' : 'lock', { match_no: no, from: m.lock_name });
    m.lock_id = user.id;
    m.lock_name = user.name;
    m.rev = Date.now();
    saveMatches_(matches, [no]);
    dropCache_([no]);
  }
  return matchView_(no);
}

function unlock_(user, no) {
  var matches = readMatchRows_();
  var m = matches[no];
  if (m && m.lock_id && (m.lock_id === user.id || user.role === 'admin')) {
    audit_(user, 'unlock', { match_no: no, from: m.lock_name });
    m.lock_id = m.lock_name = '';
    m.rev = Date.now();
    saveMatches_(matches, [no]);
    dropCache_([no]);
  }
  return matchView_(no);
}

// ---------- Настройки ----------

function setSetting_(user, key, value) {
  requireAdmin_(user);
  if (SETTING_KEYS.indexOf(key) < 0) throw fail_('bad_setting', 'Неизвестная настройка');
  var isDraw = key.indexOf('draw_') === 0;
  if (isDraw ? !(value === null || Array.isArray(value)) : typeof value !== 'boolean') throw fail_('bad_setting', 'Некорректное значение');
  var rows = readRows_('settings');
  var row = rows.filter(function (r) { return r.key === key; })[0];
  writeRows_('settings', row ? row._row : rows.length + 2, [{ key: key, value: JSON.stringify(value) }]);
  audit_(user, 'setSetting', { key: key, value: value });
  dropCache_();
  var sync = isDraw ? syncSchedule_(readMatchRows_()) : null;
  return { tournament: bootstrap_(), sync: sync };
}

// ---------- Итоги в публичную таблицу ----------

// Трогает только матчи, закрытые в приложении, и только что открытые заново (reopened).
// Остальные ячейки не меняет: их могли заполнить руками.
function syncSchedule_(matches, reopened) {
  try {
    var t = tournament(pairSchedule(source_().schedule, RULES_DEFAULT), publicStates_(matches), RULES_DEFAULT, draws_());
    writeStandings_(t.tables);

    var sh = SpreadsheetApp.openById(config_().roster).getSheetByName('Расписание');
    var values = sh.getDataRange().getDisplayValues();
    var rowOf = {};
    values.forEach(function (r, i) { if (/^\d+$/.test(r[0].trim())) rowOf[Number(r[0])] = i; });
    var changed = 0;
    var put = function (no, col, text) {
      var i = rowOf[no];
      if (i === undefined || (values[i][col - 1] || '') === text) return;
      sh.getRange(i + 1, col).setNumberFormat('@').setValue(safe_(text));
      changed++;
    };
    var again = reopened || [];
    t.matches.forEach(function (m) {
      var st = matches[m.no] && matches[m.no].state;
      if (st && st.status === 'closed') {
        var ea = st.ea ? st.ea.home + ':' + st.ea.away : '';
        put(m.eaNo, 8, ea);
        put(m.no, 8, ea);
        put(m.no, 9, st.text);
      } else if (again.indexOf(m.no) >= 0) {
        put(m.eaNo, 8, '');
        put(m.no, 8, m.playoff ? '' : 'из матча №' + m.eaNo);
        put(m.no, 9, '');
      }
      if (!m.slots) return;
      [['home', 6], ['away', 7]].forEach(function (x) {
        var team = t.seeds[m.slots[x[0]]];
        if (!team && !again.length) return;
        put(m.eaNo, x[1], team || m.slots[x[0]]);
        put(m.no, x[1], team || m.slots[x[0]]);
      });
    });
    return { ok: true, changed: changed };
  } catch (err) {
    console.error(err.stack || String(err));
    return { ok: false, message: err.message };
  }
}

function writeStandings_(tables) {
  var rows = [];
  ['A', 'B'].forEach(function (g) {
    tables[g].rows.forEach(function (r) {
      rows.push(Object.assign({ group: g, needs_draw: tables[g].needsDraw.some(function (x) { return x.indexOf(r.team) >= 0; }) ? 'жребий' : '' }, r));
    });
  });
  writeRows_('standings', 2, rows);
}

function resetFromApp_(user, confirm) {
  requireAdmin_(user);
  if (confirm !== 'СБРОС') throw fail_('confirm', 'Обнуление не подтверждено');
  var matches = readMatchRows_();
  audit_(user, 'reset', { matches: Object.keys(matches).map(function (no) { return no + ' ' + matches[no].score; }) });
  reset_();
  return { tournament: bootstrap_() };
}

// Для запуска из редактора. То же самое есть в приложении: Админ → Обнулить протоколы.
function resetProtocols() {
  reset_();
  setup();
}

// Старые листы не удаляет, а переименовывает; в расписании очищает только счёт закрытых в приложении матчей.
function reset_() {
  var matches = readMatchRows_();
  var closed = Object.keys(matches).filter(function (no) { return matches[no].state.status === 'closed'; }).map(Number);
  Object.keys(matches).forEach(function (no) { matches[no].state = {}; });
  if (closed.length) {
    var sync = syncSchedule_(matches, closed);
    if (!sync.ok) throw fail_('sync', 'Расписание не очищено, обнуление остановлено: ' + sync.message);
  }
  CacheService.getScriptCache().put('resetting', '1', 60);
  var now = new Date().toISOString();
  ['events', 'matches', 'standings', 'settings'].forEach(function (name) { sheet_(name).setName(name + '_' + now.replace(/[:.]/g, '-')); });
  Object.keys(SHEETS).forEach(sheet_);
  // По этой метке телефоны удаляют у себя старые данные, а сервер отклоняет опоздавшие события
  writeRows_('settings', 2, [{ key: 'reset_at', value: JSON.stringify(now) }]);
  dropCache_(allMatchNos_());
  CacheService.getScriptCache().remove('resetting');
}

function allMatchNos_() {
  return Object.keys(RULES_DEFAULT.playoff).concat([13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
}

// Запускать из редактора после установки и после обновления кода: создаёт листы, запрашивает доступы и проверяет настройки. Данные не трогает.
function setup() {
  if (!SpreadsheetApp.getActiveSpreadsheet()) throw new Error('Скрипт не привязан к таблице. Откройте таблицу «Протоколы» → Расширения → Apps Script и вставьте код там.');
  Object.keys(SHEETS).forEach(sheet_);
  CacheService.getScriptCache().remove('config');
  dropCache_(allMatchNos_());
  CacheService.getScriptCache().remove('source:0');
  var cfg = config_();
  var src = source_();
  console.log('Команд: ' + Object.keys(src.teams).length + ', позиций расписания: ' + src.schedule.length);
  console.log('BOT_TOKEN: ' + (cfg.secret ? 'есть' : 'НЕТ') + ', админов: ' + cfg.admins.length + ', секретарей: ' + cfg.secretaries.length + ', DEV_MODE: ' + cfg.dev);
  setupReport_();
}
