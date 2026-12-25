#!/bin/sh
# Собирает образ, запускает его с теми же ограничениями, что в compose.yaml, и проверяет их на деле.
set -eu
export WEBHOOK_SECRET="${WEBHOOK_SECRET:-container-check-secret}"
trap 'docker compose down --volumes >/dev/null 2>&1' EXIT

fail() { echo "ОШИБКА: $1"; docker compose logs; exit 1; }

docker compose up --build --detach --wait
id=$(docker compose ps --quiet booking)
curl --fail --silent http://127.0.0.1:3000/healthz | grep -q '"ok":true' || fail 'сервис не отвечает'

post() {
  curl --fail --silent --cookie-jar /tmp/jar --cookie /tmp/jar --header 'content-type: application/json' --data "$2" "http://127.0.0.1:3000$1"
}
post /api/auth/register '{"firstName":"Анна","lastName":"Иванова","phone":"+79001234567","code":"0000"}' >/dev/null || fail 'запись в базу не работает'

inspect() { docker inspect --format "$1" "$id"; }
[ "$(inspect '{{.Config.User}}')" = '65532:65532' ] || fail 'процесс запущен не от nonroot'
[ "$(inspect '{{.HostConfig.ReadonlyRootfs}}')" = 'true' ] || fail 'корневая файловая система доступна для записи'
[ "$(inspect '{{.HostConfig.CapDrop}}')" = '[ALL]' ] || fail 'capabilities не сброшены'
docker exec "$id" sh -c true 2>/dev/null && fail 'в образе есть оболочка'
node='/usr/local/bin/node'
docker exec "$id" "$node" -e 'require("fs").writeFileSync("/app/src/x","")' 2>/dev/null && fail 'код можно изменить'
grep_caps=$(docker exec "$id" "$node" -p 'require("fs").readFileSync("/proc/self/status","utf8").match(/CapEff:\s+(\w+)/)[1]')
[ "$grep_caps" = '0000000000000000' ] || fail "остались capabilities: $grep_caps"

docker compose restart booking >/dev/null
docker compose up --detach --wait >/dev/null
curl --fail --silent --cookie /tmp/jar http://127.0.0.1:3000/api/me | grep -q '79001234567' || fail 'данные пропали после перезапуска'

if docker run --rm --env WEBHOOK_SECRET= online-booking:local >/dev/null 2>&1; then fail 'запуск без WEBHOOK_SECRET разрешён'; fi
echo 'Контейнер: все проверки пройдены'
