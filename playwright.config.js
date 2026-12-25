import { defineConfig, devices } from '@playwright/test';

const ui = { testMatch: /(admin|client|team|google|quality|scenario)\.spec\.js/ };
const extra = process.env.ALL_BROWSERS
  ? [
      { name: 'firefox', ...ui, use: devices['Desktop Firefox'] },
      { name: 'safari-mobile', ...ui, use: devices['iPhone 14'] },
    ]
  : [];

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  workers: 2,
  forbidOnly: Boolean(process.env.CI),
  retries: 0, // нестабильный тест считается ошибкой
  reporter: [['list'], ['html', { open: 'never' }], ['./e2e/md-reporter.js']],
  use: {
    locale: 'ru-RU',
    timezoneId: 'Asia/Bangkok', // намеренно не совпадает с поясом бизнеса в тестах
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'api', testMatch: /(api|webhook|worker)\.spec\.js/ },
    { name: 'desktop', ...ui, use: devices['Desktop Chrome'] },
    { name: 'mobile', ...ui, use: devices['Pixel 7'] },
    ...extra,
  ],
});
