# Пустая папка данных с нужным владельцем: в финальном образе нет оболочки, чтобы её создать.
FROM node:24-alpine AS data
RUN mkdir /data

# Финальный образ: только Node.js и код. Нет оболочки, npm и пакетного менеджера.
FROM gcr.io/distroless/nodejs24-debian13:nonroot
WORKDIR /app
ENV NODE_ENV=production PORT=3000 DB_PATH=/app/data/booking.db
# Код принадлежит root и недоступен для записи процессу.
COPY package.json ./
COPY src ./src
COPY public ./public
COPY --from=data --chown=65532:65532 /data ./data
USER 65532:65532
EXPOSE 3000
VOLUME /app/data
HEALTHCHECK --interval=30s --timeout=4s --start-period=5s CMD ["/nodejs/bin/node", "src/healthcheck.js"]
# Модель прав Node.js: чтение только /app, запись только в папку данных, без дочерних процессов и потоков.
ENTRYPOINT ["/nodejs/bin/node", "--permission", "--allow-fs-read=/app", "--allow-fs-write=/app/data", "--disable-warning=ExperimentalWarning"]
CMD ["src/server.js"]
