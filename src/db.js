import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { migrate } from './schema.js';

/**
База для Node.js. @returns {import('./schema.js').Db & { close(): void }}
*/
export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const sqlite = new DatabaseSync(path);
  // busy_timeout идёт первым: остальные команды уже могут ждать блокировку
  sqlite.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  const db = {
    prepare: (sql) => /** @type {any} */ (sqlite.prepare(sql)),
    exec: (sql) => sqlite.exec(sql),
    close: () => sqlite.close(),
    /**
    BEGIN IMMEDIATE сразу берёт блокировку записи: проверка мест и вставка неделимы.
    */
    transaction(function_) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const result = function_();
        sqlite.exec('COMMIT');
        return result;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
  migrate(db);
  return db;
}
