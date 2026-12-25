# Имплементация

Каждое требование из [SPEC.md](SPEC.md) связано с кодом и проверкой. Связь контролирует `test/docs.test.js`: если у требования нет строки здесь или теста с его номером, `npm test` не проходит.

| Требование | Код                                                             | Проверка                                                        |
| ---------- | --------------------------------------------------------------- | --------------------------------------------------------------- |
| R1.1       | `src/auth.js`                                                   | `e2e/admin.spec.js`, `e2e/api.spec.js`                          |
| R1.2       | `src/booking.js`                                                | `e2e/admin.spec.js`                                             |
| R1.3       | `src/auth.js`, `src/app.js`                                     | `e2e/admin.spec.js`, `e2e/api.spec.js`                          |
| R1.4       | `src/auth.js`, `src/booking.js`                                 | `e2e/admin.spec.js`, `e2e/client.spec.js`                       |
| R1.5       | `public/dom.js`                                                 | `e2e/admin.spec.js`                                             |
| R2.1       | `src/booking.js`, `public/admin.js`                             | `e2e/admin.spec.js`, `e2e/api.spec.js`                          |
| R2.2       | `src/booking.js`, `public/admin.js`                             | `e2e/admin.spec.js`, `e2e/api.spec.js`                          |
| R2.3       | `src/booking.js`                                                | `e2e/client.spec.js`, `e2e/api.spec.js`                         |
| R2.4       | `src/booking.js`                                                | `e2e/client.spec.js`, `e2e/api.spec.js`                         |
| R2.5       | `src/booking.js`, `src/time.js`                                 | `e2e/api.spec.js`                                               |
| R2.6       | `src/booking.js`, `public/admin.js`                             | `e2e/admin.spec.js`, `e2e/api.spec.js`                          |
| R3.1       | `src/time.js`, `public/client.js`                               | `e2e/client.spec.js`, `e2e/api.spec.js`                         |
| R3.2       | `src/booking.js`, `public/client.js`                            | `e2e/client.spec.js`, `e2e/api.spec.js`                         |
| R3.3       | `src/app.js`, `public/client.js`                                | `e2e/client.spec.js`                                            |
| R3.4       | `src/app.js`                                                    | `e2e/client.spec.js`                                            |
| R3.5       | `src/booking.js`, `src/schema.js`                               | `e2e/api.spec.js`, `e2e/team.spec.js`, `e2e/worker.spec.js`     |
| R4.1       | `src/booking.js`, `public/client.js`                            | `e2e/client.spec.js`                                            |
| R4.2       | `src/booking.js`                                                | `e2e/client.spec.js`, `e2e/api.spec.js`                         |
| R4.3       | `src/booking.js`                                                | `e2e/client.spec.js`, `e2e/api.spec.js`                         |
| R5.1       | `src/webhook.js`, `src/booking.js`                              | `e2e/webhook.spec.js`, `e2e/admin.spec.js`                      |
| R5.2       | `src/app.js`                                                    | `e2e/webhook.spec.js`                                           |
| R6.1       | `package.json`                                                  | `test/docs.test.js`                                             |
| R7.1       | этот репозиторий                                                | `test/docs.test.js`                                             |
| R7.2       | `public/`, `src/`                                               | `e2e/scenario.spec.js`                                          |
| R7.3       | `README.md`                                                     | `test/docs.test.js`                                             |
| R7.4       | `README.md`                                                     | `test/docs.test.js`                                             |
| M1         | `src/app.js`, `public/admin.js`                                 | `e2e/team.spec.js`                                              |
| M2         | `src/booking.js`, `src/schema.js`                               | `e2e/team.spec.js`, `e2e/worker.spec.js`                        |
| M3         | `src/booking.js`                                                | `e2e/team.spec.js`                                              |
| M4         | `src/booking.js`                                                | `e2e/team.spec.js`                                              |
| M5         | `src/app.js`, `src/booking.js`                                  | `e2e/team.spec.js`                                              |
| M6         | `public/admin.js`                                               | `e2e/team.spec.js`                                              |
| M7         | `src/booking.js`, `src/schema.js`, `public/admin.js`            | `e2e/team.spec.js`                                              |
| G1         | `src/google.js`, `public/dom.js`                                | `e2e/google.spec.js`                                            |
| G2         | `src/google.js`                                                 | `e2e/google.spec.js`                                            |
| G3         | `src/google.js`                                                 | `e2e/google.spec.js`                                            |
| G4         | `src/google.js`                                                 | `e2e/google.spec.js`                                            |
| G5         | `src/google.js`, `worker/index.js`                              | `e2e/google.spec.js`                                            |
| G6         | `src/google.js`, `public/admin.js`                              | `e2e/google.spec.js`                                            |
| G7         | `src/google.js`, `public/nav.js`                                | `e2e/google.spec.js`                                            |
| N1         | `public/admin.js`, `public/client.js`                           | `e2e/quality.spec.js`                                           |
| N2         | `public/style.css`                                              | `e2e/quality.spec.js`                                           |
| N3         | `src/app.js`, `src/auth.js`, `public/dom.js`                    | `e2e/api.spec.js`, `e2e/quality.spec.js`                        |
| N4         | `src/webhook.js`, `src/db.js`, `src/schema.js`, `public/dom.js` | `e2e/webhook.spec.js`, `e2e/api.spec.js`, `e2e/quality.spec.js` |
| N5         | `public/dom.js`                                                 | `e2e/quality.spec.js`                                           |
| N6         | `public/style.css`, `public/index.html`                         | `e2e/quality.spec.js`                                           |
| N7         | `public/nav.js`, `public/style.css`                             | `e2e/quality.spec.js`                                           |
| N8         | `public/tabs.js`, `public/admin.js`                             | `e2e/quality.spec.js`                                           |
| N9         | `public/toast.js`, `public/admin.js`                            | `e2e/admin.spec.js`, `e2e/team.spec.js`                         |
| U1         | `public/style.css`, `public/tabs.js`                            | `e2e/quality.spec.js`                                           |
| P1         | `src/schema.js`                                                 | `test/app.test.js`                                              |
| C1         | `worker/index.js`, `wrangler.jsonc`                             | `e2e/worker.spec.js`                                            |
| C2         | `Dockerfile`, `compose.yaml`                                    | CI: `scripts/container-check.sh`                                |
| C3         | `worker/index.js`, `wrangler.jsonc`                             | `e2e/worker.spec.js`                                            |
| Q1         | `eslint.config.js`, `.githooks/pre-commit`                      | CI: `npm run lint`                                              |
| Q2         | `scripts/tool.mjs`, `trivy.yaml`                                | CI: `npm run trivy`, `npm run trivy:image`                      |
| Q3         | `test/docs.test.js`                                             | `test/docs.test.js`                                             |
| Q4         | `scripts/lighthouse.mjs`                                        | CI: `npm run lighthouse`                                        |

## Устройство тестов

- `test/` проверяет ядро без сети и документы.
- `e2e/` запускает настоящий процесс сервиса, свою базу и свою внешнюю систему на каждый поток тестов.
- `e2e/worker.spec.js` запускает сборку для Cloudflare в среде `workerd`.
- `e2e/fake-google.js` выпускает правильные и заведомо плохие токены.
- Пояс браузера (Бангкок) намеренно не совпадает с поясом бизнеса (Москва).
- Любая ошибка JavaScript или нарушение CSP на странице проваливает тест.
