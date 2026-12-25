import js from '@eslint/js';
import n from 'eslint-plugin-n';
import playwright from 'eslint-plugin-playwright';
import * as regexp from 'eslint-plugin-regexp';
import security from 'eslint-plugin-security';
import sort from 'eslint-plugin-simple-import-sort';
import sonarjs from 'eslint-plugin-sonarjs';
import unicorn from 'eslint-plugin-unicorn';
import globals from 'globals';

const off = (plugin, rules) => Object.fromEntries(rules.map((rule) => [`${plugin}/${rule}`, 'off']));
const EXPERIMENTAL = ['sqlite', 'stream.Readable.toWeb', 'stream.Readable.fromWeb'];

export default [
  {
    ignores: ['node_modules/', 'worker/public.gen.js', 'playwright-report/', 'test-results/', '.wrangler/', '.cache/'],
  },
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },
  js.configs.recommended,
  sonarjs.configs.recommended,
  regexp.configs['flat/recommended'],
  security.configs.recommended,
  unicorn.configs.recommended,
  {
    plugins: { 'simple-import-sort': sort },
    rules: {
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      curly: ['error', 'multi-line'],
      'no-var': 'error',
      'prefer-const': 'error',
      'no-implicit-coercion': 'error',
      'no-shadow': 'error',
      'object-shorthand': 'error',
      'simple-import-sort/imports': 'error',
      'simple-import-sort/exports': 'error',
      // Отключены только вкусовые правила и те, что здесь дают ложные срабатывания.
      ...off('unicorn', [
        'consistent-function-scoping',
        'import-style',
        'isolated-functions',
        'max-nested-calls',
        'multiline-comment-style',
        'no-asterisk-prefix-in-documentation-comments', // JSDoc без звёздочек непривычно читать
        'single-line-block-comment-style',

        'name-replacements',
        'consistent-boolean-name',
        'no-await-expression-member',
        'no-declarations-before-early-exit',
        'no-duplicate-loops',
        'no-immediate-mutation',
        'no-null',
        'no-object-as-default-parameter',
        'no-process-exit',
        'no-return-array-push',
        'no-top-level-assignment-in-function',
        'no-unnecessary-parameters',
        'no-unreadable-for-of-expression',
        'no-nested-ternary',
        'prefer-await',
        'prefer-default-parameters',
        'prefer-iterator-to-array',
        'prefer-number-is-safe-integer',
        'prefer-options-parameter',
        'prefer-simple-condition-first',
        'prefer-then-catch',
      ]),
      ...off('security', ['detect-object-injection', 'detect-non-literal-fs-filename', 'detect-non-literal-regexp']),
    },
  },
  {
    files: ['src/**', 'worker/**', 'scripts/**', 'test/**', 'e2e/**', '*.js'],
    languageOptions: { globals: globals.node },
  },
  { files: ['src/**', 'scripts/**'], ...n.configs['flat/recommended'] },
  {
    files: ['src/**', 'scripts/**'],
    rules: {
      'n/no-process-exit': 'off',
      'n/no-unsupported-features/node-builtins': ['error', { ignores: EXPERIMENTAL }],
    },
  },
  { files: ['scripts/**', 'e2e/worker.spec.js'], rules: { 'sonarjs/no-os-command-from-path': 'off' } },
  { files: ['public/**'], languageOptions: { globals: globals.browser } },
  { files: ['e2e/*.spec.js'], ...playwright.configs['flat/recommended'] },
  // Регулярные выражения здесь читают только файлы этого репозитория.
  {
    files: ['test/docs.test.js'],
    rules: {
      'sonarjs/super-linear-regex': 'off',
      'security/detect-unsafe-regex': 'off',
      'sonarjs/no-os-command-from-path': 'off',
    },
  },
  {
    files: ['e2e/**'],
    languageOptions: { globals: { document: 'readonly', innerWidth: 'readonly', innerHeight: 'readonly' } },
    rules: {
      'no-empty-pattern': 'off', // так Playwright требует объявлять фикстуры без зависимостей
      ...off('playwright', ['no-conditional-in-test', 'no-conditional-expect', 'no-skipped-test']),
    },
  },
];
