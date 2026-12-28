import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
const load = (name) => JSON.parse(readFileSync('docs/contextcon/replay/' + name + '.json'));
const canary = 'synthetic-case-71@example.invalid';
const privatePlan = { ...load('proofs').authority.now, private: canary };
const clean = ({ verdict, sources, expected }) => ({ verdict, expected, source: sources[0].quote });
const body = JSON.stringify(clean(privatePlan));
const server = createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(body);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const context = await browser.newContext(),
    page = await context.newPage(),
    logs = [];
  page.on('console', (msg) => logs.push(msg.text()));
  const response = await page.goto('http://127.0.0.1:' + server.address().port + '/proof.json');
  assert.equal((await response.json()).verdict, 'STOP');
  const data = [
    await page.content(),
    await context.storageState({ indexedDB: true }),
    await page.evaluate(() => JSON.stringify(sessionStorage)),
    logs,
    body,
    load('connected'),
  ];
  assert(!JSON.stringify(data).includes(canary));
  const result = {
    browser: browser.version(),
    scope: 'isolated JSON only',
    channels: [
      'DOM',
      'cookies, local storage and IndexedDB',
      'session storage',
      'console',
      'export',
      'connected report',
    ],
    leaks: 0,
    explanation: JSON.parse(body),
  };
  if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  process.stdout.write(JSON.stringify(result) + '\n');
} finally {
  await browser?.close();
  server.close();
}
