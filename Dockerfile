FROM node:24-alpine AS base
# Собираем в /out только то, без чего Node.js не запускается, и пустую папку данных с нужным владельцем.
# База пакетов apk копируется намеренно: без неё Trivy не увидел бы библиотеки и молча считал образ чистым.
# hadolint ignore=DL3017 -- исправления безопасности выходят раньше, чем обновляется базовый образ
RUN set -eu; apk upgrade --no-cache; mkdir -p /out/app/data; \
  for file in /usr/local/bin/node /lib/ld-musl-*.so.1 /usr/lib/libstdc++.so.6 /usr/lib/libgcc_s.so.1 \
    /etc/os-release /etc/alpine-release $(find /lib/apk/db /usr/lib/apk/db -name installed 2>/dev/null); do \
    mkdir -p "/out$(dirname "$file")"; cp -L "$file" "/out$file"; \
  done; \
  chown 65532:65532 /out/app/data

# Финальный образ: Node.js, три библиотеки и код. Нет оболочки, npm и пакетного менеджера.
FROM scratch
COPY --from=base /out/ /
WORKDIR /app
ENV NODE_ENV=production PORT=3000 DB_PATH=/app/data/booking.db
# Код принадлежит root и недоступен для записи процессу.
COPY package.json ./
COPY src ./src
COPY public ./public
USER 65532:65532
EXPOSE 3000
VOLUME /app/data
HEALTHCHECK --interval=30s --timeout=4s --start-period=5s CMD ["/usr/local/bin/node", "src/healthcheck.js"]
# Модель прав Node.js: чтение только /app, запись только в папку данных, без дочерних процессов и потоков.
ENTRYPOINT ["/usr/local/bin/node", "--permission", "--allow-fs-read=/app", "--allow-fs-write=/app/data", "--disable-warning=ExperimentalWarning"]
CMD ["src/server.js"]
