// Lighthouse для трёх экранов на телефоне и компьютере. Поднимает сервис на пустой базе с десятью залами.
// Полные отчёты: .cache/lighthouse. При ARTIFACTS=1 сводка сохраняется в docs/artifacts/lighthouse.md.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { chromium } from '@playwright/test';
import { launch } from 'chrome-launcher';
import lighthouse, { desktopConfig } from 'lighthouse';

const LIMITS = { performance: 90, accessibility: 100, 'best-practices': 100, seo: 100 };
const PORT = 3987;
const BASE = `http://localhost:${PORT}`;

const dir = mkdtempSync(join(tmpdir(), 'lighthouse-'));
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.js'], {
  env: { ...process.env, PORT: String(PORT), DB_PATH: join(dir, 'x.db') },
  stdio: ['ignore', 'pipe', 'inherit'],
});
let cookie = '';

async function api(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', cookie },
    body: body && JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  cookie = res.headers.getSetCookie()[0]?.split(';', 1)[0] ?? cookie;
  return res.json();
}

const failures = [];
const rows = [];
let chrome;
try {
  await new Promise((resolve) => {
    server.stdout.once('data', resolve);
  });
  const owner = { firstName: 'Ольга', lastName: 'Петрова', phone: '+79001234567', code: '0000' };
  await api('POST', '/api/auth/register', { ...owner, businessName: 'Студия', timezone: 'Europe/Moscow' });
  const hours = Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((day) => [day, [540, 1320]]));
  const room = { name: 'Зал', hours, minMinutes: 60, price: 1000, count: 10 };
  await api('POST', '/api/admin/rooms', room);
  const { business } = await api('GET', '/api/admin');

  chrome = await launch({
    chromePath: process.env.CHROME_PATH ?? chromium.executablePath(),
    chromeFlags: ['--headless=new', '--no-sandbox'],
  });
  mkdirSync('.cache/lighthouse', { recursive: true });
  const pages = [
    { name: 'главная', path: '/' },
    { name: 'страница клиента', path: `/c/${business.slug}` },
    { name: 'администратор', path: '/admin', extraHeaders: { cookie } },
  ];
  for (const { name, path, extraHeaders } of pages) {
    for (const device of ['телефон', 'компьютер']) {
      const config = device === 'компьютер' ? desktopConfig : undefined;
      const flags = {
        port: chrome.port,
        extraHeaders,
        output: /** @type {const} */ ('html'),
        logLevel: /** @type {const} */ ('error'),
      };
      const { lhr, report } = await lighthouse(BASE + path, flags, config);
      writeFileSync(`.cache/lighthouse/${rows.length + 1}.html`, String(report));
      const scores = Object.fromEntries(Object.entries(lhr.categories).map(([k, c]) => [k, Math.round(c.score * 100)]));
      rows.push([
        name,
        device,
        ...Object.keys(LIMITS).map((k) => scores[k]),
        lhr.audits['largest-contentful-paint'].displayValue,
      ]);
      console.log(rows.at(-1).join(' | '));
      for (const [category, limit] of Object.entries(LIMITS)) {
        if (scores[category] >= limit) continue;
        const reasons = lhr.categories[category].auditRefs
          .filter((ref) => ref.weight > 0 && (lhr.audits[ref.id].score ?? 1) < 0.9)
          .map((ref) => ref.id);
        failures.push(`${name}, ${device}: ${category} ${scores[category]} < ${limit} (${reasons.join(', ')})`);
      }
    }
  }
} finally {
  chrome?.kill();
  server.kill();
  rmSync(dir, { recursive: true, force: true });
}

if (process.env.ARTIFACTS) {
  const table = [
    ['Экран', 'Устройство', 'Скорость', 'Доступность', 'Практики', 'SEO', 'Главное содержимое'],
    Array.from({ length: 7 }, () => '---'),
    ...rows,
  ];
  const date = new Date().toISOString().slice(0, 10);
  const lines = table.map((r) => `| ${r.join(' | ')} |`).join('\n');
  writeFileSync(
    'docs/artifacts/lighthouse.md',
    `# Отчёт Lighthouse\n\nСоздаётся командой \`npm run artifacts\`, вручную не редактируется. Дата: ${date}.\n\n${lines}\n`,
  );
}
if (failures.length > 0) {
  console.error(failures.join('\n'));
  process.exitCode = 1;
}
