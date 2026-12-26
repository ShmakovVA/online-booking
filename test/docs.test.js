import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import config from '../playwright.config.js';

const read = (file) => readFileSync(file, 'utf8');
const tests = ['e2e', 'test']
  .flatMap((dir) => readdirSync(dir).map((f) => `${dir}/${f}`))
  .filter((f) => /\.(?:spec|test)\.js$/.test(f));
const spec = [...read('docs/SPEC.md').matchAll(/^- \*\*([A-Z]\d(?:\.\d)?)\*\*/gm)].map((m) => m[1]);
const rows = new Map(
  [...read('docs/IMPLEMENTATION.md').matchAll(/^\| ([A-Z]\d(?:\.\d)?) +\| (.+?) \| (.+?) \|$/gm)].map((m) => [
    m[1],
    { code: m[2], check: m[3] },
  ]),
);

test('[Q3] у каждого требования есть код, проверка и тест с его номером', () => {
  assert.ok(spec.length > 40);
  assert.deepEqual(new Set(rows.keys()), new Set(spec));
  assert.equal(new Set(spec).size, spec.length, 'номера требований не повторяются');
  for (const [id, { code, check }] of rows) {
    for (const [, file] of `${code} ${check}`.matchAll(/`([\w./-]+)`/g)) {
      assert.ok(existsSync(file), `${id}: нет ${file}`);
    }
    for (const [, file] of check.matchAll(/`([\w./-]+\.(?:spec|test)\.js)`/g)) {
      assert.ok(read(file).includes(`[${id}]`), `${id}: в ${file} нет теста с этим номером`);
    }
  }
});

test('[Q3] каждое требование входит в план, каждый план есть в оглавлении', () => {
  const index = read('docs/PLAN.md');
  const plans = readdirSync('docs/plans');
  const planned = new Set();
  for (const file of plans) {
    assert.ok(index.includes(`(plans/${file})`), `нет в PLAN.md: ${file}`);
    const section = read(`docs/plans/${file}`).split('## Требования', 2)[1].split('## Шаги', 1)[0];
    for (const [id] of section.matchAll(/\b[A-Z]\d(?:\.\d)?\b/g)) planned.add(id);
  }
  assert.deepEqual(planned, new Set(spec));
});

test('[Q3] тесты ссылаются только на существующие требования', () => {
  for (const file of tests) {
    const titles = read(file)
      .split(/\b(?:test|isolated)\(\s*[`']/)
      .slice(1);
    for (const title of titles) {
      const tags = /^(?:\[[^\]]+\])+/.exec(title)?.[0] ?? '';
      for (const [, id] of tags.matchAll(/\[([^\]]+)\]/g)) {
        assert.ok(id.startsWith('UF-') || spec.includes(id), `${file}: ${id}`);
      }
    }
  }
});

test('[Q6] у каждого сценария есть тест, у каждого теста есть сценарий', () => {
  const flows = [...read('docs/USERFLOWS.md').matchAll(/^\| (UF-\d+) +\| .+ \| `([\w./]+)` +\|$/gm)].map((m) => [
    m[1],
    m[2],
  ]);
  assert.equal(new Set(flows.map(([id]) => id)).size, flows.length, 'номера сценариев не повторяются');
  assert.ok(read('docs/USERFLOWS.md').includes(`Всего ${flows.length} сценари`), 'в начале документа верное число');
  for (const [id, file] of flows) assert.ok(read(file).includes(`[${id}]`), `${id}: нет теста в ${file}`);
  const known = new Set(flows.map(([id]) => id));
  for (const file of tests.filter((f) => f.startsWith('e2e/'))) {
    for (const [, title] of read(file).matchAll(/\b(?:test|isolated)\(\s*[`'](\[[^\n]+)/g)) {
      const ids = [...title.matchAll(/\[(UF-\d+)\]/g)].map((m) => m[1]);
      assert.ok(ids.length > 0, `${file}: нет номера сценария: ${title.slice(0, 80)}`);
      for (const id of ids) assert.ok(known.has(id), `${file}: ${id} не описан`);
    }
  }
});

test('[Q6] каждый файл с тестами входит в запуск Playwright', () => {
  for (const file of tests.filter((f) => f.startsWith('e2e/') && !f.includes('live'))) {
    assert.ok(
      config.projects?.some((p) => p.testMatch instanceof RegExp && p.testMatch.test(file)),
      `${file} не запускается ни в одном проекте`,
    );
  }
});

test('[Q3] ссылки в документах ведут на существующие файлы', () => {
  const docs = [
    ...readdirSync('docs/plans').map((f) => `docs/plans/${f}`),
    'README.md',
    'AGENTS.md',
    ...readdirSync('docs')
      .filter((f) => f.endsWith('.md'))
      .map((f) => `docs/${f}`),
  ];
  for (const doc of docs) {
    const links = read(doc)
      .split('](')
      .slice(1)
      .map((rest) => rest.split(')', 1)[0]);
    for (const link of links.filter((l) => !/^(?:https?:|#)/.test(l))) {
      assert.ok(existsSync(path.join(path.dirname(doc), link.split('#', 1)[0])), `${doc}: ${link}`);
    }
  }
});

test('[Q5][R7.1][R7.3][R7.4] нет зависимостей для работы, README описывает запуск, ИИ и время', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.dependencies, undefined);
  const readme = read('README.md');
  for (const text of ['docker compose up', 'npm start', '0000', 'Claude', 'затраченное время']) {
    assert.ok(readme.includes(text), text);
  }
  for (const [, script] of readme.matchAll(/`npm run ([\w:]+)`/g)) assert.ok(pkg.scripts[script], script);
});

test('[R7.5] документы отвечают на каждый вопрос раздела «Обоснование технических решений»', () => {
  const sections = {
    'docs/DECISIONS.md': [
      'Стек',
      'Решения и цена',
      'Требования раздела «Архитектура»',
      'Сопровождение другими разработчиками',
      'Ограничения',
    ],
    'docs/ARCHITECTURE.md': ['Модули', 'Изоляция компаний', 'Рост'],
    'docs/ROADMAP.md': ['Развитие продукта', 'Переход с Bukza', 'Сроки и ресурсы'],
  };
  for (const [file, titles] of Object.entries(sections)) {
    for (const title of titles) assert.ok(read(file).includes(`\n## ${title}\n`), `${file}: ${title}`);
  }
});

test('[N3] в репозитории только вымышленные номера и почта', () => {
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' })
    .split('\n')
    .filter((f) => /\.(?:js|mjs|md|html|css|sh|ya?ml|jsonc?)$/.test(f) && f !== 'package-lock.json' && existsSync(f));
  assert.ok(files.length > 50);
  // Допустимы номера +7 900 и +7 600 с любыми цифрами, а также +7 900 в иных написаниях; почта только example.com.
  const phone = /(?<![\w.])(?:\+7|8)[ (-]*(\d{3})[ )-]*\d{3}[ -]*\d{2}[ -]*\d{2}(?!\d)/g;
  const mail = /[\w.-]+@([\w-]+\.(?:com|ru|me|net|org|io))\b/g;
  for (const file of files) {
    const text = read(file);
    for (const [found, code] of text.matchAll(phone)) assert.ok(['900', '600'].includes(code), `${file}: ${found}`);
    for (const [found, domain] of text.matchAll(mail)) assert.equal(domain, 'example.com', `${file}: ${found}`);
  }
});
