// Что из кода выполнилось во время E2E: сервер по данным Node.js, экраны по данным Chromium.
// Запуск: npm run coverage. Печатает невыполненные строки и падает, если покрытие ниже порога.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

const DIR = path.resolve('.cache/coverage');
const LIMIT = 98;

/** Файл проекта по адресу скрипта: file://…/src/x.js или http://…/x.js. */
function fileOf(url) {
  const local = url.startsWith('file:') ? path.relative(process.cwd(), new URL(url).pathname) : '';
  if (/^(?:src|public)\/[\w/-]+\.js$/.test(local)) return local;
  const page = /^http:\/\/(?:127\.0\.0\.1|localhost):\d+\/([\w-]+\.js)$/.exec(url)?.[1];
  return page && `public/${page}`;
}

/** Отмечает выполненные символы: вложенный диапазон уточняет внешний, прогоны складываются. */
function mark(seen, functions) {
  const hits = new Uint8Array(seen.length);
  const ranges = functions
    .flatMap((f) => f.ranges)
    .toSorted((a, b) => b.endOffset - b.startOffset - (a.endOffset - a.startOffset));
  for (const r of ranges) hits.fill(r.count > 0 ? 1 : 0, r.startOffset, r.endOffset);
  for (const [i, hit] of hits.entries()) if (hit) seen[i] = 1;
}

/** Есть ли в строке символы, до которых выполнение не дошло. */
const hasGap = (line, offset, seen) => /\S/.test([...line].filter((_, i) => seen[offset + i] !== 1).join(''));

if (!process.argv.includes('--report')) {
  rmSync(DIR, { recursive: true, force: true });
  mkdirSync(DIR, { recursive: true });
  const run = spawnSync('npx', ['playwright', 'test', '--project=api', '--project=desktop', '--project=mobile'], {
    stdio: 'inherit',
    env: { ...process.env, COVERAGE: DIR },
  });
  if (run.status) process.exit(run.status);
}

const files = new Map();
for (const name of readdirSync(DIR).filter((f) => f.endsWith('.json'))) {
  for (const { url, functions } of JSON.parse(readFileSync(path.join(DIR, name), 'utf8')).result) {
    const file = fileOf(url);
    if (!file) continue;
    if (!files.has(file)) files.set(file, new Uint8Array(readFileSync(file, 'utf8').length));
    mark(files.get(file), functions);
  }
}
let total = 0;
let covered = 0;
for (const [file, seen] of [...files].toSorted(([a], [b]) => a.localeCompare(b))) {
  let offset = 0;
  const missed = [];
  const lines = readFileSync(file, 'utf8').split('\n');
  let code = 0;
  for (const [i, line] of lines.entries()) {
    const isCode = /[\p{L}\d]/u.test(line) && !/^\s*(?:\/\/|\/?\*)/.test(line);
    if (isCode) {
      code++;
      if (hasGap(line, offset, seen)) missed.push([i + 1, line.trim()]);
    }
    offset += line.length + 1;
  }
  total += code;
  covered += code - missed.length;
  console.log(`${file}: ${Math.round((1 - missed.length / code) * 1000) / 10}%`);
  for (const [n, text] of missed) console.log(`  ${n}: ${String(text).slice(0, 110)}`);
}
const percent = Math.round((covered / total) * 1000) / 10;
console.log(`Выполнено строк: ${percent}% (${covered} из ${total})`);
if (percent < LIMIT) process.exitCode = 1;
