import { writeFileSync } from 'node:fs';

/** При ARTIFACTS=1 сохраняет итог прогона в docs/artifacts/e2e-report.md. */
export default class MdReporter {
  rows = [];
  onTestEnd(test, result) {
    this.rows.push([
      test.parent.project().name,
      test.title
        .replaceAll('|', '/')
        .replaceAll(/\[([\w.-]+)\]/g, '$1 ')
        .replaceAll('  ', ' '),
      result.status,
      result.duration,
    ]);
  }
  onEnd(result) {
    if (!process.env.ARTIFACTS) return;
    const passed = this.rows.filter((r) => r[2] === 'passed').length;
    this.rows.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
    writeFileSync(
      'docs/artifacts/e2e-report.md',
      [
        '# Отчёт E2E',
        '',
        'Создаётся командой `npm run artifacts`, вручную не редактируется.',
        '',
        `- Дата: ${new Date().toISOString().slice(0, 10)}`,
        `- Итог: ${result.status}`,
        `- Пройдено: ${passed} из ${this.rows.length}, пропущено намеренно: ${this.rows.filter((r) => r[2] === 'skipped').length} (API-тесты не повторяются на телефоне)`,
        '',
        '| Проект | Тест | Результат | мс |',
        '|---|---|---|---|',
        ...this.rows.map((r) => `| ${r.join(' | ')} |`),
        '',
      ].join('\n'),
    );
  }
}
