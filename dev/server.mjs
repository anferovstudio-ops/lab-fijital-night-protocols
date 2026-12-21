// Локальный запуск: npm run dev, затем http://localhost:8080/login?as=sec1 (admin, sec1, sec2, viewer).
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBackend, signInitData } from './gas-shim.mjs';
import { makeFinalRoster, PROPS, TOKEN, USERS } from './fixture.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const port = Number(process.env.PORT || 8080);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.mjs': 'text/javascript' };
const roster = makeFinalRoster();
const backend = createBackend({ props: { ...PROPS, DEV_MODE: 'true' }, roster });

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  if (url.pathname === '/login') {
    const user = USERS[url.searchParams.get('as')] || USERS.viewer;
    res.writeHead(302, { Location: `/#tgWebAppData=${encodeURIComponent(signInitData(TOKEN, user))}` });
    return res.end();
  }
  if (url.pathname === '/roster') {
    res.writeHead(200, { 'Content-Type': 'application/json;charset=utf-8' });
    return res.end(JSON.stringify(roster.sheets['Расписание'].rows));
  }
  if (url.pathname === '/exec') {
    let body = '';
    for await (const chunk of req) body += chunk;
    const out = req.method === 'POST' ? backend.post(body) : backend.get(Object.fromEntries(url.searchParams));
    await new Promise((r) => setTimeout(r, 300));
    res.writeHead(200, { 'Content-Type': 'application/json;charset=utf-8' });
    return res.end(JSON.stringify(out));
  }
  const path = normalize(url.pathname === '/' ? '/index.html' : url.pathname);
  try {
    const data = await readFile(join(root, path));
    res.writeHead(200, { 'Content-Type': `${types[extname(path)] || 'application/octet-stream'};charset=utf-8`, 'Cache-Control': 'no-store' });
    res.end(data);
  } catch {
    res.writeHead(404).end();
  }
}).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}/login?as=sec1`));
