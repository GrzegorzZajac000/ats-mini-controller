import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

// A D1 look-alike over a real, in-memory SQLite, so the SQL under test
// (migrations, purges) runs for real rather than against a hand-written
// imitation of it. Only the slice of the D1 API the app uses: prepare, bind,
// run, first, all. `sqlite` is exposed for assertions.
export function createFakeD1(...migrationFiles) {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of migrationFiles) sqlite.exec(readFileSync(file, 'utf8'));

  const statement = (sql, args) => ({
    bind: (...bound) => statement(sql, bound),
    async run() {
      const result = sqlite.prepare(sql).run(...args);
      return { success: true, meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } };
    },
    async first() {
      return sqlite.prepare(sql).get(...args) ?? null;
    },
    async all() {
      return { success: true, results: sqlite.prepare(sql).all(...args) };
    },
  });

  return { prepare: sql => statement(sql, []), sqlite };
}
