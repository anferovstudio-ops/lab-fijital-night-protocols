// Имитация сервисов Google Apps Script: запускает настоящий Code.gs в Node для локальной проверки.
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const signed = (buf) => Array.from(buf, (b) => (b > 127 ? b - 256 : b));

class Sheet {
  constructor(name, rows = []) {
    this.name = name;
    this.rows = rows.map((r) => r.map(String));
    this.formats = {};
    this.max = 1000;
  }
  getMaxRows() { return this.max; }
  getMaxColumns() { return 26; }
  insertRowsAfter(_, n) { this.max += n; }
  setFrozenRows() {}
  setTabColor() {}
  setColumnWidth() {}
  setConditionalFormatRules(rules) { this.rules = rules; }
  setName(n) { this.owner.sheets[n] = this; delete this.owner.sheets[this.name]; this.name = n; }
  getLastRow() {
    for (let i = this.rows.length; i > 0; i--) if ((this.rows[i - 1] || []).some((c) => c !== '' && c !== undefined)) return i;
    return 0;
  }
  getDataRange() {
    return this.getRange(1, 1, Math.max(1, this.getLastRow()), Math.max(1, ...this.rows.map((r) => (r || []).length)));
  }
  getRange(row, col, h = 1, w = 1) {
    const sheet = this;
    if (row < 1 || col < 1 || h < 1 || w < 1 || row + h - 1 > this.max) throw new Error(`Диапазон вне листа ${this.name}: ${row},${col},${h},${w}`);
    const range = {
      setNumberFormat(f) {
        if (h * w < 5000) for (let i = 0; i < h; i++) for (let j = 0; j < w; j++) sheet.formats[`${row + i}:${col + j}`] = f;
        else sheet.allText = f === '@';
        return range;
      },
      setValues(v) {
        if (v.length !== h || v.some((r) => r.length !== w)) throw new Error(`Размер данных не совпал с диапазоном: ${sheet.name}`);
        v.forEach((r, i) => r.forEach((c, j) => {
          const text = sheet.allText || sheet.formats[`${row + i}:${col + j}`] === '@';
          let s = String(c);
          if (!text && /^\d+:\d+$/.test(s)) s = `ВРЕМЯ(${s})`;
          if (s.startsWith('=')) s = '#ФОРМУЛА';
          if (s.startsWith("'")) s = s.slice(1);
          while (sheet.rows.length < row + i) sheet.rows.push([]);
          const line = sheet.rows[row + i - 1];
          while (line.length < col + j) line.push('');
          line[col + j - 1] = s;
        }));
        return range;
      },
      setValue(v) { return range.setValues([[v]]); },
      clearContent() {
        for (let i = 0; i < h; i++) for (let j = 0; j < w; j++) if (sheet.rows[row + i - 1]) sheet.rows[row + i - 1][col + j - 1] = '';
        return range;
      },
      getDisplayValue: () => (sheet.rows[row - 1] || [])[col - 1] || '',
      getDisplayValues() {
        return Array.from({ length: h }, (_, i) => Array.from({ length: w }, (_, j) => (sheet.rows[row + i - 1] || [])[col + j - 1] || ''));
      },
    };
    for (const m of ['setWrap', 'setVerticalAlignment', 'setFontWeight', 'setBackground', 'setFontColor']) range[m] = () => range;
    return range;
  }
}

export class Spreadsheet {
  constructor(sheets = {}) {
    this.sheets = Object.fromEntries(Object.entries(sheets).map(([n, rows]) => [n, new Sheet(n, rows)]));
    for (const s of Object.values(this.sheets)) s.owner = this;
  }
  getSheetByName(n) { return this.sheets[n] || null; }
  insertSheet(n) { this.sheets[n] = new Sheet(n); this.sheets[n].owner = this; return this.sheets[n]; }
}

export function createBackend({ props, roster, quiet = false }) {
  const store = new Spreadsheet();
  const cache = new Map();
  const triggers = [];
  const get = (k) => {
    const x = cache.get(k);
    return x && x.until > Date.now() ? x.v : null;
  };
  const put = (k, v, sec) => {
    if (Buffer.byteLength(v) > 100 * 1024) throw new Error('Argument too large: value');
    cache.set(k, { v, until: Date.now() + sec * 1000 });
  };
  const ctx = vm.createContext({
    console: quiet ? { log() {}, warn() {}, error() {} } : console,
    SpreadsheetApp: {
      getActiveSpreadsheet: () => store,
      openById: (id) => {
        if (id !== props.ROSTER_SHEET_ID) throw new Error('Нет доступа к таблице');
        return roster;
      },
      flush() {},
      newConditionalFormatRule: () => {
        const rule = {};
        for (const m of ['whenFormulaSatisfied', 'setBackground', 'setRanges', 'build']) rule[m] = () => rule;
        return rule;
      },
    },
    ScriptApp: {
      getProjectTriggers: () => triggers.map((name) => ({ getHandlerFunction: () => name })),
      newTrigger: (name) => ({ timeBased: () => ({ everyMinutes: () => ({ create: () => triggers.push(name) }) }) }),
    },
    CacheService: { getScriptCache: () => ({ get, put, putAll: (o, sec) => Object.entries(o).forEach(([k, v]) => put(k, v, sec)), remove: (k) => cache.delete(k) }) },
    PropertiesService: { getScriptProperties: () => ({ getProperties: () => ({ ...props }), setProperties: (o) => { for (const [k, v] of Object.entries(o)) props[k] = String(v); } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    Utilities: {
      newBlob: (s) => ({ getBytes: () => signed(Buffer.from(s, 'utf8')) }),
      computeHmacSha256Signature: (v, k) => signed(createHmac('sha256', Buffer.from(k.map((x) => x & 255))).update(Buffer.from(v.map((x) => x & 255))).digest()),
      getUuid: randomUUID,
    },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (text) => ({ text, setMimeType() { return this; } }) },
  });
  for (const f of ['Engine.gs', 'Code.gs', 'Report.gs']) vm.runInContext(readFileSync(new URL(`../apps-script/${f}`, import.meta.url), 'utf8'), ctx, { filename: f });
  return {
    store,
    cache,
    triggers,
    get: (parameter) => JSON.parse(ctx.doGet({ parameter }).text),
    post: (body) => JSON.parse(ctx.doPost({ postData: { contents: typeof body === 'string' ? body : JSON.stringify(body) } }).text),
    setup: () => ctx.setup(),
    reset: () => ctx.resetProtocols(),
    report: () => ctx.refreshReport(),
  };
}

export function signInitData(token, user, authDate = Math.floor(Date.now() / 1000)) {
  const fields = { auth_date: String(authDate), query_id: 'AAE', signature: 'x', user: JSON.stringify(user) };
  const check = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  fields.hash = createHmac('sha256', secret).update(check).digest('hex');
  return Object.entries(fields).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
}
