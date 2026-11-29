import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrar } from './migrar.js';

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// DB_PATH=':memory:' é usado nos testes
export const DB_PATH = process.env.DB_PATH || path.join(raiz, 'database', 'medcontrol.db');

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
db.exec(fs.readFileSync(path.join(raiz, 'database', 'schema.sql'), 'utf8'));
migrar(db);

let nivel = 0;

/** Executa várias operações como uma transação única (aceita chamadas aninhadas). */
export function transacao(fn) {
  const ponto = `sp_${nivel}`;
  db.exec(nivel === 0 ? 'BEGIN' : `SAVEPOINT ${ponto}`);
  nivel++;
  try {
    const r = fn();
    nivel--;
    db.exec(nivel === 0 ? 'COMMIT' : `RELEASE ${ponto}`);
    return r;
  } catch (e) {
    nivel--;
    db.exec(nivel === 0 ? 'ROLLBACK' : `ROLLBACK TO ${ponto}; RELEASE ${ponto}`);
    throw e;
  }
}
