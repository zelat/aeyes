import { closeSync, mkdirSync, openSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { insertSeedData, SCHEMA_SQL, type Database, type Db } from '../../server/db';

// SQLite 文件头标记，避免自定义路径指向其他应用的数据库时误写。
const APPLICATION_ID = 0x41455945; // AEYE
const SCHEMA_VERSION_SQL = `PRAGMA application_id = ${APPLICATION_ID}; PRAGMA user_version = 1;`;

function sqlitePath() {
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh');
  return resolve(process.env.AEYES_SQLITE_PATH?.trim() || join(home, 'aeyes', 'aeyes.sqlite'));
}

function sqliteValue(value: unknown): SQLInputValue {
  if (typeof value === 'boolean') return Number(value);
  if (value === null || typeof value === 'string' || typeof value === 'number') return value;
  throw new TypeError('不支持的 SQLite 参数类型');
}

function adapter(sqlite: DatabaseSync): Database {
  const client: Db = {
    async query<T>(text: string, params: unknown[] = []) {
      const stmt = sqlite.prepare(text);
      const bindings: Record<string, SQLInputValue> = {};
      params.forEach((value, i) => { bindings['$' + (i + 1)] = sqliteValue(value); });
      if (stmt.columns().length) {
        const rows = stmt.all(bindings) as T[];
        return { rows, rowCount: rows.length };
      }
      return { rows: [], rowCount: Number(stmt.run(bindings).changes) };
    },
  };

  // 单连接上的事务可能跨过多个 await，其他请求必须排在整个事务之后。
  let tail = Promise.resolve();
  function enqueue<T>(operation: () => Promise<T>) {
    const result = tail.then(operation);
    tail = result.then(() => {}, () => {});
    return result;
  }
  return {
    query: <T extends object>(sql: string, params?: unknown[]) => enqueue(() => client.query<T>(sql, params)),
    transaction: (fn) => enqueue(async () => {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(client);
        sqlite.exec('COMMIT');
        return result;
      } catch (error) {
        if (sqlite.isTransaction) sqlite.exec('ROLLBACK');
        throw error;
      }
    }),
    end: () => enqueue(async () => sqlite.close()),
  };
}

export async function openSQLite(path = sqlitePath()): Promise<Database> {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  closeSync(openSync(path, 'a', 0o600));
  const sqlite = new DatabaseSync(path);
  const db = adapter(sqlite);
  try {
    sqlite.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    await db.transaction(async (client) => {
      const version = sqlite.prepare('PRAGMA user_version').get()?.user_version;
      const id = sqlite.prepare('PRAGMA application_id').get()?.application_id;
      if (id === APPLICATION_ID && version === 1) return;
      if (id !== 0 || sqlite.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
        throw new Error('请选择空文件或已有的 Aeyes SQLite 数据库');
      }
      if (version !== 0) throw new Error('不支持的 Aeyes SQLite 数据库版本');
      sqlite.exec(SCHEMA_SQL);
      await insertSeedData(client);
      sqlite.exec(SCHEMA_VERSION_SQL);
    });
    sqlite.exec('PRAGMA journal_mode = WAL;');
    return db;
  } catch (error) {
    sqlite.close();
    throw error;
  }
}
