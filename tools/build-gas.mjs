// Собирает apps-script/Engine.gs из engine.js и rules.json, чтобы правила жили в одном месте.
import { readFileSync, writeFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');

export function buildEngine() {
  const engine = read('engine.js').replace(/^export /gm, '').replace(/^\/\/ .*\n/, '');
  return `// Сгенерировано из engine.js и rules.json: node tools/build-gas.mjs. Руками не править.\nvar RULES_DEFAULT = ${read('rules.json').trim()};\n${engine}`;
}

if (process.argv[1] && import.meta.url.endsWith('build-gas.mjs') && process.argv[1].endsWith('build-gas.mjs')) {
  writeFileSync(new URL('apps-script/Engine.gs', root), buildEngine());
  console.log('apps-script/Engine.gs готов');
}
