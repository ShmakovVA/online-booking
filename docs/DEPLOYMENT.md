# Развёртывание

Требования C1, C2, G1–G5 из [SPEC.md](SPEC.md).

## Контейнер

```sh
WEBHOOK_SECRET=$(openssl rand -hex 32) docker compose up --build
```

- Образ distroless: нет оболочки, npm и пакетного менеджера.
- Пользователь 65532, без root. Файловая система только для чтения, писать можно лишь в том с базой.
- Все capabilities сброшены, повышение прав запрещено, заданы пределы памяти, процессора и числа процессов.
- Модель прав Node.js дополнительно ограничивает чтение папкой `/app`, а запись папкой данных.
- Порт открыт только на `127.0.0.1`. Наружу выводите через прокси с HTTPS и задайте `PUBLIC_URL=https://...`.
- Без `WEBHOOK_SECRET` сервис в продакшене не запускается.

Проверка всех ограничений на деле: `npm run container:check`.

## Cloudflare

Контейнеры Cloudflare не хранят диск между перезапусками, и SQLite потерял бы записи. Поэтому используется Worker с Durable Object, где база постоянная.

```sh
npx wrangler login
npx wrangler deploy
openssl rand -hex 32 | npx wrangler secret put WEBHOOK_SECRET
```

Адрес сервиса задаёт `PUBLIC_URL` в `wrangler.jsonc`. Пока не задан `GOOGLE_CLIENT_ID`, расписания открываются, но войти и записаться нельзя.

## Вход через Google

1. Откройте [Google Cloud Console](https://console.cloud.google.com/auth/clients) и создайте клиент OAuth типа «Веб-приложение».
2. Добавьте разрешённый адрес перенаправления: `<PUBLIC_URL>/auth/google/callback`.
3. На экране согласия выберите внешнюю аудиторию и опубликуйте приложение, иначе войдут только тестовые пользователи.
4. Укажите идентификатор клиента в `GOOGLE_CLIENT_ID`. Он не секретный. Секрет клиента не нужен.
