// Листы для чтения. Раз в минуту собираются заново из событий, технические листы не меняют.
// Работают по триггеру, а не при записи матча, чтобы не задерживать секретарей.

// Лист → [заголовок, ширина в пикселях]
var REPORT = {
  'Матчи': [['№', 40], ['Этап', 110], ['Время', 100], ['Команда 1', 140], ['Команда 2', 140], ['Статус', 110], ['EA FC', 60], ['Счёт', 130], ['Победитель', 140], ['Очки', 60],
    ['Голы команды 1', 230], ['Голы команды 2', 230], ['Фолы, 1-й тайм', 110], ['Фолы, 2-й тайм', 110], ['Сыгранные карточки', 260], ['Предупреждения и удаления', 230], ['Подписи', 140], ['Заметки и протесты', 260], ['Кто вёл', 140]],
  'Ход матчей': [['№', 40], ['Матч', 220], ['Тайм', 50], ['Время', 60], ['Команда', 140], ['Событие', 300], ['Игрок', 230], ['Счёт', 60], ['Записано, МСК', 100], ['Кто записал', 140]],
  'Составы': [['№', 40], ['Матч', 220], ['Команда', 140], ['Игрок', 250], ['Капитан', 90], ['Играл в EA FC', 100], ['Голы', 60], ['Жёлтые', 90], ['Красные', 90], ['На поле', 70], ['Состав подтверждён', 140]],
  'Группы': [['Группа', 60], ['Место', 60], ['Команда', 160], ['Игры', 60], ['Победы', 70], ['Победы по пенальти', 140], ['Поражения по пенальти', 160], ['Поражения', 90], ['Мячи', 70], ['Разница', 70], ['Очки', 60], ['Жребий', 80]],
};
var R_STATUS = {
  new: 'Не начат', lineup: 'Заявка', ea: 'EA FC', draft: 'Выбор карточек', ready: 'Ждёт футзала', half1: '1-й тайм', break: 'Перерыв',
  half2: '2-й тайм', shootout: 'Пенальти', sign: 'Ждёт подписи', closed: 'Закрыт',
};
var R_PLAYOFF = { 26: 'Полуфинал 1', 28: 'Полуфинал 2', 30: 'За 3-е место', 32: 'Финал' };
var R_VARIANT = { '+1': '+1 себе', '-1': '−1 сопернику', bullet: 'буллит', penalty: 'пенальти' };
var R_SIDES = ['home', 'away'];

// Вызывается триггером. Если с прошлого раза ничего не изменилось, сразу выходит.
function refreshReport() {
  var cache = CacheService.getScriptCache();
  if (cache.get('resetting')) return;
  var rows = readMatchRows_();
  var settings = settings_();
  var stamp = JSON.stringify([sheet_('events').getLastRow(), settings, Object.keys(rows).map(function (no) { return [no, rows[no].rev]; })]);
  if (cache.get('report') === stamp) return;
  buildReport_(rows, settings);
  cache.put('report', stamp, 1800);
}

function buildReport_(rows, settings) {
  var src = source_();
  var rules = rules_(settings);
  var t = tournament(pairSchedule(src.schedule, RULES_DEFAULT), publicStates_(rows), RULES_DEFAULT, { A: settings.draw_A || null, B: settings.draw_B || null });
  var byMatch = {};
  readRows_('events').map(toEvent_).forEach(function (e) {
    if (!e.voided_by) (byMatch[e.match_no] = byMatch[e.match_no] || []).push(e);
  });

  var out = { 'Матчи': [], 'Ход матчей': [], 'Составы': [], 'Группы': [] };
  t.matches.forEach(function (m) {
    var events = byMatch[m.no] || [];
    var x = { m: m, title: m.home + ' – ' + m.away, events: events, rules: rules, goals: goalDetails(events, rules), captains: {} };
    R_SIDES.forEach(function (s) {
      (src.teams[m[s]] || []).forEach(function (p) { if (p.captain) x.captains[s + p.name] = true; });
    });
    out['Матчи'].push(matchLine_(x));
    out['Ход матчей'] = out['Ход матчей'].concat(eventLines_(x));
    out['Составы'] = out['Составы'].concat(squadLines_(x));
  });
  ['A', 'B'].forEach(function (g) {
    t.tables[g].rows.forEach(function (r) {
      var draw = t.tables[g].needsDraw.some(function (list) { return list.indexOf(r.team) >= 0; });
      out['Группы'].push([g, r.place, r.team, r.played, r.w, r.wp, r.lp, r.l, r.gf + ':' + r.ga, r.gd, r.pts, draw ? 'нужен' : '']);
    });
  });
  Object.keys(out).forEach(function (name) { writeReport_(name, out[name]); });
}

// ---------- Строки ----------

function matchLine_(x) {
  var m = x.m;
  var ev = x.events;
  var status = statusOf(ev, x.rules);
  var played = ['half1', 'break', 'half2', 'shootout', 'sign', 'closed'].indexOf(status) >= 0;
  var ea = eaScoreOf(ev);
  var res = resultOf(ev, x.rules);
  var over = res.winner && (status === 'sign' || status === 'closed');
  var signs = signsOf(ev);
  var pick = function (types) { return ev.filter(function (e) { return types.indexOf(e.type) >= 0; }); };
  var lines = function (list) {
    return list.map(function (e) { return [when_(e), eventText_(x, e), who_(x, e)].filter(String).join(' '); }).join('\n');
  };
  var fouls = function (half) {
    var f = foulsOf(ev, half, x.rules);
    return played ? f.home + ' – ' + f.away : '';
  };
  return [
    m.no, stage_(m), m.time, m.home, m.away, R_STATUS[status],
    ea ? ea.home + ':' + ea.away : '',
    played ? resultText(res) : '',
    over ? m[res.winner] : '',
    over && !m.playoff ? res.points.home + ' – ' + res.points.away : '',
    scorers_(x, 'home'), scorers_(x, 'away'),
    fouls(1), fouls(2),
    lines(pick(['card_play'])), lines(pick(['yellow', 'red'])),
    R_SIDES.filter(function (s) { return signs[s]; }).map(function (s) { return m[s]; }).join('\n'),
    lines(pick(['note', 'tech_loss', 'adjust'])),
    ev.map(function (e) { return e.author_name; }).filter(function (n, i, all) { return n && all.indexOf(n) === i; }).join('\n'),
  ];
}

// «Иванов Иван – 2», отдельной строкой голы за два и автоголы соперника
function scorers_(x, side) {
  var order = [];
  var count = {};
  x.goals.filter(function (g) { return g.team === side; }).forEach(function (g) {
    var marks = [g.own ? 'автогол' : '', g.value === 2 ? 'за два' : ''].filter(String).join(', ');
    var label = (short_(g.player) || 'Игрок не указан') + (marks ? ' (' + marks + ')' : '');
    if (!count[label]) order.push(label);
    count[label] = (count[label] || 0) + 1;
  });
  return order.map(function (label) { return label + (count[label] > 1 ? ' – ' + count[label] : ''); }).join('\n');
}

function eventLines_(x) {
  return x.events.filter(function (e) { return e.type !== 'lineup'; }).map(function (e) {
    var goal = x.goals.filter(function (g) { return g.event_id === e.event_id; })[0];
    return [
      x.m.no, x.title, e.half || '', e.half ? clock_(e.clock_sec) : '', e.team ? x.m[e.team] : '', eventText_(x, e), e.player || '',
      goal ? goal.score.home + ':' + goal.score.away : '',
      new Date(Date.parse(e.created_at) + 3 * 3600 * 1000).toISOString().slice(11, 19), e.author_name,
    ];
  });
}

function squadLines_(x) {
  var st = lineupState(x.events);
  if (!st.lineup) return [];
  var minutes = eaMinutesCheck(x.events, clockState(x.events, Date.now()).sec, x.rules) || [];
  var rows = [];
  R_SIDES.forEach(function (s) {
    (st.lineup[s] || []).forEach(function (name) {
      var n = function (type) { return x.events.filter(function (e) { return e.type === type && e.team === s && e.player === name; }).length || ''; };
      var onField = minutes.filter(function (p) { return p.team === s && p.player === name; })[0];
      rows.push([
        x.m.no, x.title, x.m[s], name, x.captains[s + name] ? 'да' : '', st.lineup.ea_players[s].indexOf(name) >= 0 ? 'да' : '',
        x.goals.filter(function (g) { return !g.own && g.team === s && g.player === name; }).length || '',
        n('yellow'), n('red'), onField ? clock_(onField.sec) : '', st.confirmed[s] ? 'да' : 'нет',
      ]);
    });
  });
  return rows;
}

function eventText_(x, e) {
  var d = e.data;
  var goal = x.goals.filter(function (g) { return g.event_id === e.event_id; })[0];
  var twice = goal && goal.value === 2 ? ', за два' : '';
  var card = function () {
    var c = x.rules.cards.set.filter(function (k) { return k.id === d.card; })[0];
    return '«' + (c ? c.title : d.card) + '»';
  };
  switch (e.type) {
    case 'lineup_confirmed': return 'Капитан подтвердил состав';
    case 'ea_score': return 'Счёт EA FC ' + d.home + ':' + d.away;
    case 'card_pick': return 'Выбрана карточка ' + card();
    case 'card_play': return 'Карточка ' + [card(), R_VARIANT[d.variant], short_(d.target_player)].filter(Boolean).join(', ');
    case 'period': return (d.action === 'start' ? 'Начало ' : 'Конец ') + e.half + '-го тайма';
    case 'clock': return d.action === 'pause' ? 'Пауза' + (d.reason ? ': ' + d.reason : '') : 'Время пошло';
    case 'goal': return (d.own_goal ? 'Автогол' : 'Гол') + (d.via_card ? ', ' + (R_VARIANT[d.via_card] || d.via_card) : '') + twice;
    case 'ten_m': return d.scored ? 'Гол с 10 м' + twice : 'Промах с 10 м';
    case 'foul':
      var f = foulsOf(x.events, e.half, x.rules).list.filter(function (i) { return i.event_id === e.event_id; })[0];
      return f ? 'Фол № ' + f.n + (f.tenMeter ? ', удар с 10 м' : '') : 'Фол';
    case 'yellow': return 'Жёлтая карточка';
    case 'red': return 'Красная карточка';
    case 'sub_on': return 'Вышел на поле';
    case 'sub_off': return 'Ушёл с поля';
    case 'shootout': return d.scored ? 'Пенальти: гол' : 'Пенальти: мимо';
    case 'tech_loss': return 'Техническое поражение';
    case 'note': return (d.protest ? 'Протест: ' : d.ea_check ? '' : 'Заметка: ') + d.text;
    case 'adjust': return 'Правка счёта ' + signed_(d.home) + ' : ' + signed_(d.away);
    case 'sign': return 'Капитан подписал протокол';
    case 'close': return 'Матч закрыт';
  }
  return e.type;
}

function stage_(m) { return m.playoff ? R_PLAYOFF[m.no] : 'Группа ' + m.group; }
function short_(full) { return (full || '').split(' ').slice(0, 2).join(' '); }
function clock_(sec) { var s = Math.max(0, Math.floor(sec)); return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2); }
function when_(e) { return e.half ? e.half + 'Т ' + clock_(e.clock_sec) : ''; }
function signed_(n) { return n > 0 ? '+' + n : n < 0 ? '−' + -n : '0'; }
function who_(x, e) {
  var who = [short_(e.player), e.team ? x.m[e.team] : ''].filter(String).join(', ');
  return who ? '– ' + who : '';
}

// ---------- Листы ----------

function reportSheet_(name) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var cols = REPORT[name];
  var sh = ss.getSheetByName(name);
  if (sh) {
    if (sh.getLastRow() && sh.getRange(1, 1).getDisplayValue() !== cols[0][0]) throw new Error('Лист «' + name + '» заполнен не приложением. Переименуйте его, и отчёт соберётся.');
    return sh;
  }
  sh = ss.insertSheet(name, Object.keys(REPORT).indexOf(name));
  sh.getRange(1, 1, sh.getMaxRows(), sh.getMaxColumns()).setNumberFormat('@').setWrap(true).setVerticalAlignment('top');
  sh.getRange(1, 1, 1, cols.length).setValues([cols.map(function (c) { return c[0]; })]).setFontWeight('bold').setBackground('#1f2a24').setFontColor('#ffffff');
  cols.forEach(function (c, i) { sh.setColumnWidth(i + 1, c[1]); });
  sh.setFrozenRows(1);
  sh.setTabColor('#bfd957');
  highlight_(sh, name);
  return sh;
}

// Первая строка каждого матча или группы выделена
function highlight_(sh, name) {
  if (name === 'Матчи') return;
  var body = sh.getRange(2, 1, sh.getMaxRows() - 1, REPORT[name].length);
  sh.setConditionalFormatRules([SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=$A2<>$A1').setBackground('#e6efc0').setRanges([body]).build()]);
}

function writeReport_(name, rows) {
  var sh = reportSheet_(name);
  var width = REPORT[name].length;
  var last = sh.getLastRow();
  var need = rows.length + 1 - sh.getMaxRows();
  if (need > 0) {
    sh.insertRowsAfter(sh.getMaxRows(), need + 200);
    highlight_(sh, name);
  }
  if (rows.length) sh.getRange(2, 1, rows.length, width).setNumberFormat('@').setValues(rows.map(function (r) { return r.map(safe_); }));
  if (last > rows.length + 1) sh.getRange(rows.length + 2, 1, last - rows.length - 1, width).clearContent();
}

// Вызывается из setup: собирает листы сразу и включает обновление раз в минуту.
function setupReport_() {
  CacheService.getScriptCache().remove('report');
  refreshReport();
  var on = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'refreshReport'; });
  if (!on) ScriptApp.newTrigger('refreshReport').timeBased().everyMinutes(1).create();
  console.log('Листы для чтения: ' + Object.keys(REPORT).join(', ') + '. Обновляются раз в минуту');
}
