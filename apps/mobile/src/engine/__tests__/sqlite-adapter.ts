import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { SQLiteDatabase } from 'expo-sqlite';

function normalizeParams(params: unknown[]): SQLInputValue[] {
  if (params.length === 0) return [];
  if (params.length === 1 && Array.isArray(params[0])) {
    return params[0] as SQLInputValue[];
  }
  return params as SQLInputValue[];
}

export type TestSqliteAdapter = {
  db: SQLiteDatabase;
  raw: DatabaseSync;
  close: () => void;
};

/**
 * Adapts Node's built-in node:sqlite DatabaseSync to the synchronous
 * expo-sqlite SQLiteDatabase surface used by the mobile learning engine.
 */
export function createSqliteAdapter(path = ':memory:'): TestSqliteAdapter {
  const raw = new DatabaseSync(path);

  const adapter = {
    execSync(source: string): void {
      raw.exec(source);
    },
    runSync(source: string, ...params: unknown[]): { changes: number; lastInsertRowId: number } {
      const stmt = raw.prepare(source);
      const res = stmt.run(...normalizeParams(params));
      return {
        changes: Number(res.changes),
        lastInsertRowId: Number(res.lastInsertRowid),
      };
    },
    getFirstSync<T>(source: string, ...params: unknown[]): T | null {
      const stmt = raw.prepare(source);
      const row = stmt.get(...normalizeParams(params));
      return row === undefined ? null : ({ ...row } as T);
    },
    getAllSync<T>(source: string, ...params: unknown[]): T[] {
      const stmt = raw.prepare(source);
      const rows = stmt.all(...normalizeParams(params));
      return rows.map((row) => ({ ...row }) as T);
    },
    withTransactionSync(task: () => void): void {
      raw.exec('BEGIN IMMEDIATE');
      try {
        task();
        raw.exec('COMMIT');
      } catch (err) {
        try {
          raw.exec('ROLLBACK');
        } catch {
          // Ignore rollback error if transaction was already aborted by SQLite
        }
        throw err;
      }
    },
  };

  return {
    db: adapter as unknown as SQLiteDatabase,
    raw,
    close: () => raw.close(),
  };
}
