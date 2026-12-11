import { DatabaseSync } from 'node:sqlite';
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  statSync,
  statfsSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import bcrypt from 'bcryptjs';
import { createSeedState, CLOUD_ACCOUNTS } from '../src/data/seed';
import type {
  Asset,
  AssetDraft,
  AuditEntry,
  Relation,
  RiskLevel,
  StoreState,
  VulnTask,
  VulnTaskStatus,
  VulnTaskSummary,
} from '../src/types';

export const DEFAULT_ADMIN = {
  username: 'admin',
  password: 'Admin@12345',
  name: '张伟',
  role: 'admin' as const,
};

export interface UserRecord {
  id: string;
  username: string;
  name: string;
  role: 'admin' | 'analyst';
  passwordHash: string;
  email?: string;
  authProvider: 'local' | 'aad';
  externalId?: string;
  createdAt: string;
}

export type AssetInput = Omit<AssetDraft, 'tags'> & { tags: string[] };

const DB_FILE = process.env.DB_FILE ?? resolve(process.cwd(), 'data', 'exposure.db');
const DB_DIR = dirname(DB_FILE);
const JOURNAL_MODE = (process.env.DB_JOURNAL_MODE ?? 'auto').trim().toLowerCase();

function runtimeIdentity(): string {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 'n/a';
  const gid = typeof process.getgid === 'function' ? process.getgid() : 'n/a';
  return `uid=${uid}, gid=${gid}`;
}

function databaseContext(): string {
  const parts = [`file=${DB_FILE}`, `dir=${DB_DIR}`, runtimeIdentity()];
  try {
    const stats = statfsSync(DB_DIR);
    const freeMb = Math.floor((Number(stats.bavail) * Number(stats.bsize)) / 1024 / 1024);
    parts.push(`free=${freeMb}MB`);
  } catch {
    // 文件系统信息不可用时忽略，错误信息仍包含路径与运行用户
  }
  return parts.join(', ');
}

function databaseFilesContext(): string {
  return ['', '-wal', '-shm']
    .map((suffix) => `${DB_FILE}${suffix}`)
    .filter((file) => existsSync(file))
    .map((file) => {
      try {
        const stats = statSync(file);
        return `${file}(size=${stats.size}, mode=${(stats.mode & 0o777).toString(8)}, uid=${stats.uid})`;
      } catch {
        return file;
      }
    })
    .join(', ');
}

function assertDatabaseWritable(): void {
  const probe = join(DB_DIR, `.aeyes-write-${process.pid}`);
  try {
    writeFileSync(probe, Buffer.alloc(4096));
    unlinkSync(probe);
    for (const suffix of ['', '-wal', '-shm']) {
      const file = `${DB_FILE}${suffix}`;
      if (existsSync(file)) {
        accessSync(file, constants.R_OK | constants.W_OK);
      }
    }
  } catch (error) {
    try {
      unlinkSync(probe);
    } catch {
      // 探测文件未创建或已删除
    }
    throw new Error(
      `数据库路径不可写: ${databaseContext()}。` +
        '请确认 /app/data 可写、数据卷非只读，且磁盘空间充足。',
      { cause: error },
    );
  }
}

function assertSqliteWritable(): void {
  const probeFile = join(DB_DIR, `.aeyes-sqlite-${process.pid}-${Date.now()}.db`);
  let probe: DatabaseSync | undefined;
  try {
    probe = new DatabaseSync(probeFile);
    probe.exec('PRAGMA journal_mode = DELETE;');
    probe.exec('CREATE TABLE probe (id INTEGER PRIMARY KEY, value TEXT);');
    probe.exec("INSERT INTO probe (value) VALUES ('ok');");
  } catch (error) {
    throw new Error(
      `SQLite 写入探测失败: ${databaseContext()}。` +
        '目录普通文件可写，但 SQLite 无法创建或写入数据库；' +
        '通常是网络/共享文件系统、只读挂载、存储 I/O 错误或不支持 SQLite 锁。' +
        '请改用宿主机本地磁盘上的 Docker 命名卷。',
      { cause: error },
    );
  } finally {
    try {
      probe?.close();
    } catch {
      // 写入失败时 close 可能再次抛错，保留原始错误
    }
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        unlinkSync(`${probeFile}${suffix}`);
      } catch {
        // 探测文件可能未创建
      }
    }
  }
}

function setJournalMode(database: DatabaseSync, mode: 'WAL' | 'DELETE'): void {
  database.exec(`PRAGMA journal_mode = ${mode};`);
}

function configureJournalMode(database: DatabaseSync): void {
  if (JOURNAL_MODE === 'delete') {
    setJournalMode(database, 'DELETE');
    return;
  }
  if (JOURNAL_MODE === 'wal') {
    try {
      setJournalMode(database, 'WAL');
    } catch (error) {
      throw new Error(
        `无法启用 WAL 日志模式: ${databaseContext()}。` +
          '请确认数据卷支持 WAL，或设置 DB_JOURNAL_MODE=delete。',
        { cause: error },
      );
    }
    return;
  }

  try {
    setJournalMode(database, 'WAL');
    return;
  } catch (walError) {
    console.warn(
      `[db] WAL 不可用，回退到 DELETE 日志模式: ${(walError as Error).message}`,
    );
    try {
      setJournalMode(database, 'DELETE');
    } catch (fallbackError) {
      throw new Error(
        `SQLite 无法写入 ${databaseContext()}。` +
          '请检查数据卷读写权限、磁盘空间，以及文件系统是否为 NFS/CIFS；' +
          '网络文件系统建议设置 DB_JOURNAL_MODE=delete。',
        { cause: fallbackError },
      );
    }
  }
}

function logJournalMode(database: DatabaseSync): void {
  const row = database.prepare('PRAGMA journal_mode').get() as
    | { journal_mode?: string }
    | undefined;
  console.info(`[db] journal_mode=${row?.journal_mode ?? 'unknown'}, ${databaseContext()}`);
}

try {
  mkdirSync(DB_DIR, { recursive: true });
} catch (error) {
  throw new Error(
    `无法创建数据库目录: ${databaseContext()}。请检查目录权限与挂载配置。`,
    { cause: error },
  );
}
assertDatabaseWritable();
assertSqliteWritable();

export const db = new DatabaseSync(DB_FILE);
configureJournalMode(db);
logJournalMode(db);
db.exec('PRAGMA foreign_keys = ON;');

try {
  db.exec(`
  CREATE TABLE IF NOT EXISTS assets (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    cloud TEXT NOT NULL,
    region TEXT NOT NULL,
    risk TEXT NOT NULL,
    status TEXT NOT NULL,
    owner TEXT NOT NULL,
    tags TEXT NOT NULL,
    attributes TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_seen TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS relations (
    id TEXT PRIMARY KEY,
    source_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    target_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    note TEXT,
    UNIQUE (source_id, target_id, type)
  );

  CREATE TABLE IF NOT EXISTS audit (
    id TEXT PRIMARY KEY,
    action TEXT NOT NULL,
    asset_name TEXT NOT NULL,
    asset_type TEXT NOT NULL,
    detail TEXT NOT NULL,
    at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    role TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS scan_runs (
    id TEXT PRIMARY KEY,
    query TEXT NOT NULL,
    scope TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT NOT NULL,
    total INTEGER NOT NULL,
    limited INTEGER NOT NULL,
    results TEXT NOT NULL,
    report TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS vuln_scan_tasks (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    status TEXT NOT NULL,
    config TEXT NOT NULL,
    stats TEXT NOT NULL,
    results TEXT NOT NULL,
    message TEXT,
    operator TEXT,
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT,
    updated_at TEXT NOT NULL
  );
`);

} catch (error) {
  throw new Error(
    `SQLite 表结构初始化失败: ${databaseContext()}。现有文件: ${databaseFilesContext()}。` +
      '若写入探测已通过，通常是数据库文件或 -wal/-shm 损坏、被其他容器占用，' +
      '或文件系统不支持 SQLite 锁定。请先备份数据卷，再恢复或重建数据库。',
    { cause: error },
  );
}

// 兼容旧库：为审计流水补充操作人字段
const auditColumns = db.prepare('PRAGMA table_info(audit)').all() as unknown as { name: string }[];
if (!auditColumns.some((column) => column.name === 'actor')) {
  db.exec('ALTER TABLE audit ADD COLUMN actor TEXT');
}

// 兼容旧库：为企业目录用户补充来源与外部标识字段
const userColumns = db.prepare('PRAGMA table_info(users)').all() as unknown as { name: string }[];
if (!userColumns.some((column) => column.name === 'email')) {
  db.exec('ALTER TABLE users ADD COLUMN email TEXT');
}
if (!userColumns.some((column) => column.name === 'auth_provider')) {
  db.exec("ALTER TABLE users ADD COLUMN auth_provider TEXT NOT NULL DEFAULT 'local'");
}
if (!userColumns.some((column) => column.name === 'external_id')) {
  db.exec('ALTER TABLE users ADD COLUMN external_id TEXT');
}
db.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS idx_users_external
  ON users(auth_provider, external_id)
  WHERE external_id IS NOT NULL
`);

// 兼容旧库：将历史「域名」资产按名称标签数拆分为主域名 / 子域名
db.prepare(`
  UPDATE assets
  SET type = CASE
    WHEN (length(name) - length(replace(name, '.', ''))) <= 1 THEN 'root-domain'
    ELSE 'sub-domain'
  END
  WHERE type = 'domain'
`).run();

interface AssetRow {
  id: string;
  name: string;
  type: string;
  cloud: string;
  region: string;
  risk: string;
  status: string;
  owner: string;
  tags: string;
  attributes: string;
  created_at: string;
  updated_at: string;
  last_seen: string;
}

interface RelationRow {
  id: string;
  source_id: string;
  target_id: string;
  type: string;
  note: string | null;
}

interface AuditRow {
  id: string;
  action: string;
  asset_name: string;
  asset_type: string;
  detail: string;
  at: string;
  actor: string | null;
}

const toAsset = (row: AssetRow): Asset => ({
  id: row.id,
  name: row.name,
  type: row.type as Asset['type'],
  cloud: row.cloud as Asset['cloud'],
  region: row.region,
  risk: row.risk as Asset['risk'],
  status: row.status as Asset['status'],
  owner: row.owner,
  tags: JSON.parse(row.tags) as string[],
  attributes: JSON.parse(row.attributes) as Record<string, string>,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  lastSeen: row.last_seen,
});

const toRelation = (row: RelationRow): Relation => ({
  id: row.id,
  sourceId: row.source_id,
  targetId: row.target_id,
  type: row.type as Relation['type'],
  note: row.note ?? undefined,
});

const toAudit = (row: AuditRow): AuditEntry => ({
  id: row.id,
  action: row.action as AuditEntry['action'],
  assetName: row.asset_name,
  assetType: row.asset_type as AuditEntry['assetType'],
  detail: row.detail,
  at: row.at,
  actor: row.actor ?? undefined,
});

export const uid = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

export function listAssets(): Asset[] {
  return (db.prepare('SELECT * FROM assets ORDER BY updated_at DESC').all() as unknown as AssetRow[]).map(toAsset);
}

export function getAsset(id: string): Asset | undefined {
  const row = db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as unknown as AssetRow | undefined;
  return row ? toAsset(row) : undefined;
}

export function insertAsset(asset: Asset): Asset {
  db.prepare(
    `INSERT INTO assets (id, name, type, cloud, region, risk, status, owner, tags, attributes, created_at, updated_at, last_seen)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    asset.id,
    asset.name,
    asset.type,
    asset.cloud,
    asset.region,
    asset.risk,
    asset.status,
    asset.owner,
    JSON.stringify(asset.tags),
    JSON.stringify(asset.attributes),
    asset.createdAt,
    asset.updatedAt,
    asset.lastSeen,
  );
  return asset;
}

export function replaceAsset(id: string, draft: AssetInput): Asset | undefined {
  const existing = getAsset(id);
  if (!existing) return undefined;
  const updated: Asset = {
    ...existing,
    name: draft.name,
    type: draft.type,
    cloud: draft.cloud,
    region: draft.region,
    risk: draft.risk,
    status: draft.status,
    owner: draft.owner,
    tags: draft.tags,
    attributes: draft.attributes,
    updatedAt: new Date().toISOString(),
  };
  db.prepare(
    `UPDATE assets SET name = ?, type = ?, cloud = ?, region = ?, risk = ?, status = ?, owner = ?, tags = ?, attributes = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    updated.name,
    updated.type,
    updated.cloud,
    updated.region,
    updated.risk,
    updated.status,
    updated.owner,
    JSON.stringify(updated.tags),
    JSON.stringify(updated.attributes),
    updated.updatedAt,
    id,
  );
  return updated;
}

export function removeAsset(id: string): boolean {
  const result = db.prepare('DELETE FROM assets WHERE id = ?').run(id);
  return Number(result.changes) > 0;
}

export function listRelations(): Relation[] {
  return (db.prepare('SELECT * FROM relations').all() as unknown as RelationRow[]).map(toRelation);
}

export function insertRelation(relation: Relation): Relation {
  db.prepare('INSERT INTO relations (id, source_id, target_id, type, note) VALUES (?, ?, ?, ?, ?)').run(
    relation.id,
    relation.sourceId,
    relation.targetId,
    relation.type,
    relation.note ?? null,
  );
  return relation;
}

export function removeRelation(id: string): boolean {
  const result = db.prepare('DELETE FROM relations WHERE id = ?').run(id);
  return Number(result.changes) > 0;
}

export function getRelation(id: string): Relation | undefined {
  const row = db.prepare('SELECT * FROM relations WHERE id = ?').get(id) as unknown as RelationRow | undefined;
  return row ? toRelation(row) : undefined;
}

export function listAudit(limit = 100): AuditEntry[] {
  return (
    db.prepare('SELECT * FROM audit ORDER BY at DESC LIMIT ?').all(limit) as unknown as AuditRow[]
  ).map(toAudit);
}

export function addAudit(entry: Omit<AuditEntry, 'id' | 'at'>): AuditEntry {
  const record: AuditEntry = { ...entry, id: uid('audit'), at: new Date().toISOString() };
  db.prepare(
    'INSERT INTO audit (id, action, asset_name, asset_type, detail, at, actor) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(
    record.id,
    record.action,
    record.assetName,
    record.assetType,
    record.detail,
    record.at,
    record.actor ?? '系统',
  );
  return record;
}

export interface VulnRiskUpdate {
  assetId: string;
  risk: RiskLevel;
  /** 触发原因，写入审计日志 */
  reason: string;
  actor?: string;
}

export interface VulnRiskChange {
  assetId: string;
  assetName: string;
  assetType: Asset['type'];
  from: RiskLevel;
  to: RiskLevel;
  at: string;
}

const RISK_LABELS: Record<RiskLevel, string> = {
  critical: '严重',
  high: '高危',
  medium: '中危',
  low: '低危',
};

/**
 * 在同一事务内提交「扫描结果 + 资产风险等级 + 审计日志」。
 * 任意一步失败都会整体回滚，避免漏洞已落库但资产风险未同步。
 */
export function commitVulnScanStep(task: VulnTask, updates: VulnRiskUpdate[]): VulnRiskChange[] {
  db.exec('BEGIN IMMEDIATE');
  try {
    updateVulnTask(task);

    const now = new Date().toISOString();
    const changes: VulnRiskChange[] = [];
    const updateRisk = db.prepare('UPDATE assets SET risk = ?, updated_at = ? WHERE id = ?');
    const insertAudit = db.prepare(
      'INSERT INTO audit (id, action, asset_name, asset_type, detail, at, actor) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );

    updates.forEach((update) => {
      const asset = getAsset(update.assetId);
      if (!asset || asset.risk === update.risk) return;
      updateRisk.run(update.risk, now, asset.id);
      insertAudit.run(
        uid('audit'),
        'scan',
        asset.name,
        asset.type,
        `${update.reason}（风险等级 ${RISK_LABELS[asset.risk]} → ${RISK_LABELS[update.risk]}）`,
        now,
        update.actor ?? '漏洞扫描引擎',
      );
      changes.push({
        assetId: asset.id,
        assetName: asset.name,
        assetType: asset.type,
        from: asset.risk,
        to: update.risk,
        at: now,
      });
    });

    db.exec('COMMIT');
    return changes;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export interface ScanRunRecord {
  id: string;
  query: string;
  scope: string;
  startedAt: string;
  finishedAt: string;
  total: number;
  limited: boolean;
  results: string;
  report: string;
  createdAt: string;
}

/** 保存一次扫描的原始结果与处理报告，保证全量留痕 */
export function insertScanRun(run: ScanRunRecord): void {
  db.prepare(
    `INSERT INTO scan_runs (id, query, scope, started_at, finished_at, total, limited, results, report, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    run.id,
    run.query,
    run.scope,
    run.startedAt,
    run.finishedAt,
    run.total,
    run.limited ? 1 : 0,
    run.results,
    run.report,
    run.createdAt,
  );
}

/** 回填历史扫描批次的报告（例如补充逐条明细），原始结果不动 */
export function updateScanRunReport(id: string, report: string): void {
  db.prepare('UPDATE scan_runs SET report = ? WHERE id = ?').run(report, id);
}

export function listScanRuns(limit = 20): Omit<ScanRunRecord, 'results'>[] {
  return (
    db
      .prepare(
        `SELECT id, query, scope, started_at, finished_at, total, limited, report, created_at
         FROM scan_runs ORDER BY created_at DESC LIMIT ?`,
      )
      .all(limit) as unknown as Array<{
      id: string;
      query: string;
      scope: string;
      started_at: string;
      finished_at: string;
      total: number;
      limited: number;
      report: string;
      created_at: string;
    }>
  ).map((row) => ({
    id: row.id,
    query: row.query,
    scope: row.scope,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    total: row.total,
    limited: Boolean(row.limited),
    report: row.report,
    createdAt: row.created_at,
  }));
}

/** 读取最近一次扫描批次的完整记录（含原始结果），用于页面刷新后恢复 */
export function getLatestScanRun(): ScanRunRecord | undefined {
  const row = db
    .prepare(
      `SELECT id, query, scope, started_at, finished_at, total, limited, results, report, created_at
       FROM scan_runs ORDER BY created_at DESC LIMIT 1`,
    )
    .get() as unknown as
    | {
        id: string;
        query: string;
        scope: string;
        started_at: string;
        finished_at: string;
        total: number;
        limited: number;
        results: string;
        report: string;
        created_at: string;
      }
    | undefined;
  if (!row) return undefined;
  return {
    id: row.id,
    query: row.query,
    scope: row.scope,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    total: row.total,
    limited: Boolean(row.limited),
    results: row.results,
    report: row.report,
    createdAt: row.created_at,
  };
}

interface VulnTaskRow {
  id: string;
  name: string;
  status: string;
  config: string;
  stats: string;
  results: string;
  message: string | null;
  operator: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string;
}

function toVulnTask(row: VulnTaskRow): VulnTask {
  return {
    id: row.id,
    name: row.name,
    status: row.status as VulnTaskStatus,
    config: JSON.parse(row.config) as VulnTask['config'],
    stats: JSON.parse(row.stats) as VulnTask['stats'],
    results: JSON.parse(row.results) as VulnTask['results'],
    message: row.message ?? undefined,
    operator: row.operator ?? undefined,
    createdAt: row.created_at,
    startedAt: row.started_at ?? undefined,
    finishedAt: row.finished_at ?? undefined,
    updatedAt: row.updated_at,
  };
}

export function insertVulnTask(task: VulnTask): void {
  db.prepare(
    `INSERT INTO vuln_scan_tasks
      (id, name, status, config, stats, results, message, operator, created_at, started_at, finished_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    task.id,
    task.name,
    task.status,
    JSON.stringify(task.config),
    JSON.stringify(task.stats),
    JSON.stringify(task.results),
    task.message ?? null,
    task.operator ?? null,
    task.createdAt,
    task.startedAt ?? null,
    task.finishedAt ?? null,
    task.updatedAt,
  );
}

export function updateVulnTask(task: VulnTask): void {
  db.prepare(
    `UPDATE vuln_scan_tasks
     SET name = ?, status = ?, config = ?, stats = ?, results = ?, message = ?, operator = ?,
         started_at = ?, finished_at = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    task.name,
    task.status,
    JSON.stringify(task.config),
    JSON.stringify(task.stats),
    JSON.stringify(task.results),
    task.message ?? null,
    task.operator ?? null,
    task.startedAt ?? null,
    task.finishedAt ?? null,
    task.updatedAt,
    task.id,
  );
}

export function getVulnTask(id: string): VulnTask | undefined {
  const row = db.prepare('SELECT * FROM vuln_scan_tasks WHERE id = ?').get(id) as unknown as VulnTaskRow | undefined;
  return row ? toVulnTask(row) : undefined;
}

export function removeVulnTask(id: string): boolean {
  const result = db.prepare('DELETE FROM vuln_scan_tasks WHERE id = ?').run(id);
  return Number(result.changes) > 0;
}

export function listVulnTasks(limit = 30): VulnTaskSummary[] {
  return (
    db
      .prepare(
        `SELECT id, name, status, config, stats, message, operator, created_at, started_at, finished_at, updated_at
         FROM vuln_scan_tasks ORDER BY created_at DESC LIMIT ?`,
      )
      .all(limit) as unknown as Array<
      Omit<VulnTaskRow, 'results'>
    >
  ).map((row) => {
    const task = toVulnTask({ ...row, results: '[]' });
    return {
      id: task.id,
      name: task.name,
      status: task.status,
      config: task.config,
      stats: task.stats,
      message: task.message,
      operator: task.operator,
      createdAt: task.createdAt,
      startedAt: task.startedAt,
      finishedAt: task.finishedAt,
      updatedAt: task.updatedAt,
    };
  });
}

/** 读取包含完整扫描结果的漏洞任务，用于统计聚合 */
export function listVulnTaskDetails(limit = 200): VulnTask[] {
  return (
    db
      .prepare('SELECT * FROM vuln_scan_tasks ORDER BY created_at DESC LIMIT ?')
      .all(limit) as unknown as VulnTaskRow[]
  ).map(toVulnTask);
}

/** 服务重启后，将未完成的漏洞扫描任务标记为已中断 */
export function markInterruptedVulnTasks(): number {
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `UPDATE vuln_scan_tasks
       SET status = 'stopped', message = ?, finished_at = ?, updated_at = ?
       WHERE status IN ('pending', 'running', 'paused')`,
    )
    .run('服务重启，任务已中断', now, now);
  return Number(result.changes);
}

export function readMeta<T>(key: string): T | undefined {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as unknown as { value: string } | undefined;
  return row ? (JSON.parse(row.value) as T) : undefined;
}

export function writeMeta(key: string, value: unknown): void {
  db.prepare(
    'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, JSON.stringify(value));
}

export function loadState(): StoreState {
  return { assets: listAssets(), relations: listRelations(), audit: listAudit(200) };
}

export function seedDatabase(force = false): StoreState {
  const count = db.prepare('SELECT COUNT(*) AS n FROM assets').get() as unknown as { n: number };
  if (count.n > 0 && !force) {
    seedDefaultUser();
    return loadState();
  }

  if (force) {
    db.exec('DELETE FROM relations; DELETE FROM assets; DELETE FROM audit;');
  }

  const seed = createSeedState();
  const insert = db.prepare(
    `INSERT INTO assets (id, name, type, cloud, region, risk, status, owner, tags, attributes, created_at, updated_at, last_seen)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  db.exec('BEGIN');
  try {
    seed.assets.forEach((asset) => {
      insert.run(
        asset.id,
        asset.name,
        asset.type,
        asset.cloud,
        asset.region,
        asset.risk,
        asset.status,
        asset.owner,
        JSON.stringify(asset.tags),
        JSON.stringify(asset.attributes),
        asset.createdAt,
        asset.updatedAt,
        asset.lastSeen,
      );
    });
    const insertRelation = db.prepare(
      'INSERT INTO relations (id, source_id, target_id, type, note) VALUES (?, ?, ?, ?, ?)',
    );
    seed.relations.forEach((relation) => {
      insertRelation.run(relation.id, relation.sourceId, relation.targetId, relation.type, relation.note ?? null);
    });
    const insertAudit = db.prepare(
      'INSERT OR IGNORE INTO audit (id, action, asset_name, asset_type, detail, at, actor) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    seed.audit.forEach((entry) => {
      insertAudit.run(entry.id, entry.action, entry.assetName, entry.assetType, entry.detail, entry.at, entry.actor ?? '系统');
    });
    const syncMap: Record<string, string> = {};
    CLOUD_ACCOUNTS.forEach((account) => {
      syncMap[account.id] = account.syncAt;
    });
    writeMeta('account_sync', syncMap);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  seedDefaultUser();
  return loadState();
}

export function seedDefaultUser(): void {
  const count = db.prepare('SELECT COUNT(*) AS n FROM users').get() as unknown as { n: number };
  if (count.n > 0) return;
  db.prepare('INSERT INTO users (id, username, name, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    uid('user'),
    DEFAULT_ADMIN.username,
    DEFAULT_ADMIN.name,
    DEFAULT_ADMIN.role,
    bcrypt.hashSync(DEFAULT_ADMIN.password, 10),
    new Date().toISOString(),
  );
  console.log(`[auth] 已创建默认管理员：${DEFAULT_ADMIN.username}`);
}

export function findUserByUsername(username: string): UserRecord | undefined {
  const row = db
    .prepare('SELECT * FROM users WHERE username = ?')
    .get(username) as unknown as
    | {
        id: string;
        username: string;
        name: string;
        role: string;
        password_hash: string;
        email: string | null;
        auth_provider: string | null;
        external_id: string | null;
        created_at: string;
      }
    | undefined;
  if (!row) return undefined;
  return {
    id: row.id,
    username: row.username,
    name: row.name,
    role: row.role as UserRecord['role'],
    passwordHash: row.password_hash,
    email: row.email ?? undefined,
    authProvider: row.auth_provider === 'aad' ? 'aad' : 'local',
    externalId: row.external_id ?? undefined,
    createdAt: row.created_at,
  };
}

export function findExternalUser(provider: 'aad', externalId: string): UserRecord | undefined {
  const row = db
    .prepare('SELECT username FROM users WHERE auth_provider = ? AND external_id = ?')
    .get(provider, externalId) as unknown as { username: string } | undefined;
  return row ? findUserByUsername(row.username) : undefined;
}

export interface ExternalUserInput {
  provider: 'aad';
  externalId: string;
  username: string;
  name: string;
  email?: string;
  role: UserRecord['role'];
}

/**
 * 创建或更新企业目录用户。
 * 以 (auth_provider, external_id) 作为稳定标识，避免邮箱或显示名变更导致重复账号。
 */
export function upsertExternalUser(input: ExternalUserInput): UserRecord {
  const existing = db
    .prepare('SELECT * FROM users WHERE auth_provider = ? AND external_id = ?')
    .get(input.provider, input.externalId) as unknown as { id: string } | undefined;

  if (existing) {
    db.prepare('UPDATE users SET name = ?, email = ?, role = ? WHERE id = ?').run(
      input.name,
      input.email ?? null,
      input.role,
      existing.id,
    );
    const record = findUserByUsernameById(existing.id);
    if (record) return record;
  }

  let username = input.username;
  let suffix = 1;
  while (findUserByUsername(username)) {
    username = `${input.username}#${input.provider}${suffix > 1 ? suffix : ''}`;
    suffix += 1;
  }

  const id = uid('user');
  const createdAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO users (id, username, name, role, password_hash, email, auth_provider, external_id, created_at)
     VALUES (?, ?, ?, ?, '', ?, ?, ?, ?)`,
  ).run(id, username, input.name, input.role, input.email ?? null, input.provider, input.externalId, createdAt);

  return {
    id,
    username,
    name: input.name,
    role: input.role,
    passwordHash: '',
    email: input.email,
    authProvider: input.provider,
    externalId: input.externalId,
    createdAt,
  };
}

function findUserByUsernameById(id: string): UserRecord | undefined {
  const row = db.prepare('SELECT username FROM users WHERE id = ?').get(id) as unknown as
    | { username: string }
    | undefined;
  return row ? findUserByUsername(row.username) : undefined;
}
