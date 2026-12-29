import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { openSQLite } from './src/sqlite';

async function tempFile(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'aeyes-sqlite-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, 'test.sqlite');
}

test('重启后保留用户修改和已清空的资产清单', async t => {
  const path = await tempFile(t);
  const db = await openSQLite(path);
  try {
    await db.query('DELETE FROM assets');
    await db.query('UPDATE meta SET value=$1 WHERE key=$2', ['{}', 'account_sync']);
  } finally {
    await db.end();
  }
  const reopened = await openSQLite(path);
  try {
    assert.equal((await reopened.query('SELECT * FROM assets')).rowCount, 0);
    assert.equal((await reopened.query('SELECT * FROM relations')).rowCount, 0);
    assert.equal((await reopened.query('SELECT value FROM meta')).rows[0].value, '{}');
  } finally {
    await reopened.end();
  }
});

test('事务失败会回滚，其他请求无法读到中间状态，后续写入仍可提交', async t => {
  const db = await openSQLite(await tempFile(t));
  try {
    let concurrent: Promise<{ rowCount: number | null }> | undefined;
    await assert.rejects(db.transaction(async client => {
      await client.query('INSERT INTO meta VALUES ($1, $2)', ['temp', 'value']);
      concurrent = db.query('SELECT * FROM meta WHERE key=$1', ['temp']);
      await client.query('INSERT INTO meta VALUES ($1, $2)', ['temp', 'duplicate']);
    }), /UNIQUE/);
    assert.equal((await concurrent)?.rowCount, 0);
    const values = await db.query('SELECT $2 AS b, $1 AS a, $2 AS c', [false, true]);
    assert.deepEqual({ ...values.rows[0] }, { a: 0, b: 1, c: 1 });
    await db.transaction(client => client.query('INSERT INTO meta VALUES ($1, $2)', ['temp', 'saved']));
    assert.equal((await db.query('SELECT value FROM meta WHERE key=$1', ['temp'])).rows[0].value, 'saved');
  } finally {
    await db.end();
  }
});

test('拒绝在其他应用的 SQLite 文件中初始化表', async t => {
  const path = await tempFile(t);
  const other = new DatabaseSync(path);
  try {
    other.exec('CREATE TABLE unrelated (id INTEGER PRIMARY KEY)');
    await assert.rejects(openSQLite(path), /请选择空文件/);
    assert.equal(other.prepare('SELECT name FROM sqlite_schema').all().length, 1);
  } finally {
    other.close();
  }
});
