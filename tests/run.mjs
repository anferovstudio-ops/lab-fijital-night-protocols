import { readFileSync } from 'node:fs';
import { run } from './engine.test.js';
import { buildEngine } from '../tools/build-gas.mjs';

const root = new URL('../', import.meta.url);
const res = await run(JSON.parse(readFileSync(new URL('rules.json', root), 'utf8')));
for (const r of res) console.log(r.ok ? 'ok  ' : 'FAIL', r.name, r.error || '');
const synced = readFileSync(new URL('apps-script/Engine.gs', root), 'utf8') === buildEngine();
console.log(synced ? 'ok  ' : 'FAIL', 'Engine.gs собран из текущего engine.js');
process.exit(res.every((r) => r.ok) && synced ? 0 : 1);
