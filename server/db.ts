import pg from 'pg';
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

const { Pool } = pg;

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

/** Pool 与 PoolClient 共有的 query 能力，便于在事务内复用同一套 SQL */
export type Db = Pick<pg.Pool, 'query'>;

const poolConfig: pg.PoolConfig = process.env.DATABASE_URL
  ? { connectionString: process.env.DATABASE_URL }
  : {
      host: process.env.PGHOST ?? '127.0.0.1',
      port: Number(process.env.PGPORT ?? 5432),
      user: process.env.PGUSER ?? 'aeyes',
      password: process.env.PGPASSWORD ?? 'aeyes',
      database: process.env.PGDATABASE ?? 'aeyes',
    };

poolConfig.max = Number(process.env.PGPOOL_MAX ?? 10);
poolConfig.idleTimeoutMillis = 30_000;
poolConfig.connectionTimeoutMillis = 10_000;

export const pool = new Pool(poolConfig);

pool.on('error', (error) => {
  console.error('[db] PostgreSQL 连接池空闲连接异常:', error);
});

function connectionContext(): string {
  if (process.env.DATABASE_URL) return 'DATABASE_URL';
  return `host=${poolConfig.host}, port=${poolConfig.port}, database=${poolConfig.database}, user=${poolConfig.user}`;
}

export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<pg.QueryResult<T>> {
  return pool.query<T>(text, params);
}

/** 在单个连接上执行事务，异常时自动回滚 */
export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

const SCHEMA_SQL = `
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
    at TEXT NOT NULL,
    actor TEXT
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
    email TEXT,
    auth_provider TEXT NOT NULL DEFAULT 'local',
    external_id TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS scan_runs (
    id TEXT PRIMARY KEY,
    query TEXT NOT NULL,
    scope TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT NOT NULL,
    total INTEGER NOT NULL,
    limited BOOLEAN NOT NULL,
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

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    username TEXT NOT NULL,
    name TEXT NOT NULL,
    role TEXT NOT NULL,
    auth_provider TEXT NOT NULL,
    email TEXT,
    aad_oid TEXT,
    aad_tid TEXT,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT
  );

  CREATE TABLE IF NOT EXISTS aad_auth_requests (
    state TEXT PRIMARY KEY,
    nonce TEXT NOT NULL,
    code_verifier TEXT NOT NULL,
    redirect_uri TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS aad_login_codes (
    code TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_users_external
    ON users(auth_provider, external_id)
    WHERE external_id IS NOT NULL;
`;

/** 建立连接并初始化表结构；服务启动与测试前必须调用 */
export async function initDb(): Promise<void> {
  try {
    await pool.query('SELECT 1');
  } catch (error) {
    throw new Error(
      `无法连接 PostgreSQL（${connectionContext()}）。` +
        '请确认数据库容器已启动、连接参数正确，且网络可达。',
      { cause: error },
    );
  }

  try {
    await pool.query(SCHEMA_SQL);
  } catch (error) {
    throw new Error(`PostgreSQL 表结构初始化失败（${connectionContext()}）。`, { cause: error });
  }

  // 兼容历史「域名」资产：按名称标签数拆分主域名 / 子域名
  await pool.query(`
    UPDATE assets
    SET type = CASE
      WHEN (length(name) - length(replace(name, '.', ''))) <= 1 THEN 'root-domain'
      ELSE 'sub-domain'
    END
    WHERE type = 'domain'
  `);

  // 历史数据清理：下线「服务」（web）资产类型及其关联关系
  await pool.query(`DELETE FROM relations WHERE type IN ('serves', 'opens')`);
  await pool.query(`
    DELETE FROM relations
    WHERE source_id IN (SELECT id FROM assets WHERE type = 'web')
       OR target_id IN (SELECT id FROM assets WHERE type = 'web')
  `);
  await pool.query(`DELETE FROM assets WHERE type = 'web'`);

  // 历史数据清理：端口只保留与 IP 的 binds 关联
  await pool.query(`
    DELETE FROM relations r
    USING assets s, assets t
    WHERE r.source_id = s.id
      AND r.target_id = t.id
      AND (s.type = 'port' OR t.type = 'port')
      AND NOT (r.type = 'binds' AND s.type = 'ip' AND t.type = 'port')
  `);
}

export async function closeDb(): Promise<void> {
  await pool.end();
}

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

export async function listAssets(db: Db = pool): Promise<Asset[]> {
  const result = await db.query<AssetRow>('SELECT * FROM assets ORDER BY updated_at DESC');
  return result.rows.map(toAsset);
}

export async function getAsset(id: string, db: Db = pool): Promise<Asset | undefined> {
  const result = await db.query<AssetRow>('SELECT * FROM assets WHERE id = $1', [id]);
  const row = result.rows[0];
  return row ? toAsset(row) : undefined;
}

export async function insertAsset(asset: Asset, db: Db = pool): Promise<Asset> {
  await db.query(
    `INSERT INTO assets (id, name, type, cloud, region, risk, status, owner, tags, attributes, created_at, updated_at, last_seen)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [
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
    ],
  );
  return asset;
}

export async function replaceAsset(id: string, draft: AssetInput): Promise<Asset | undefined> {
  const existing = await getAsset(id);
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
  await pool.query(
    `UPDATE assets SET name = $1, type = $2, cloud = $3, region = $4, risk = $5, status = $6, owner = $7,
       tags = $8, attributes = $9, updated_at = $10
     WHERE id = $11`,
    [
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
    ],
  );
  return updated;
}

export async function removeAsset(id: string): Promise<boolean> {
  const result = await pool.query('DELETE FROM assets WHERE id = $1', [id]);
  return (result.rowCount ?? 0) > 0;
}

export async function listRelations(db: Db = pool): Promise<Relation[]> {
  const result = await db.query<RelationRow>('SELECT * FROM relations');
  return result.rows.map(toRelation);
}

export async function insertRelation(relation: Relation, db: Db = pool): Promise<Relation> {
  await db.query(
    'INSERT INTO relations (id, source_id, target_id, type, note) VALUES ($1, $2, $3, $4, $5)',
    [relation.id, relation.sourceId, relation.targetId, relation.type, relation.note ?? null],
  );
  return relation;
}

export async function removeRelation(id: string): Promise<boolean> {
  const result = await pool.query('DELETE FROM relations WHERE id = $1', [id]);
  return (result.rowCount ?? 0) > 0;
}

export async function getRelation(id: string): Promise<Relation | undefined> {
  const result = await pool.query<RelationRow>('SELECT * FROM relations WHERE id = $1', [id]);
  const row = result.rows[0];
  return row ? toRelation(row) : undefined;
}

export async function listAudit(limit = 100): Promise<AuditEntry[]> {
  const result = await pool.query<AuditRow>('SELECT * FROM audit ORDER BY at DESC LIMIT $1', [limit]);
  return result.rows.map(toAudit);
}

export async function addAudit(entry: Omit<AuditEntry, 'id' | 'at'>, db: Db = pool): Promise<AuditEntry> {
  const record: AuditEntry = { ...entry, id: uid('audit'), at: new Date().toISOString() };
  await db.query(
    'INSERT INTO audit (id, action, asset_name, asset_type, detail, at, actor) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [
      record.id,
      record.action,
      record.assetName,
      record.assetType,
      record.detail,
      record.at,
      record.actor ?? '系统',
    ],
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
export async function commitVulnScanStep(task: VulnTask, updates: VulnRiskUpdate[]): Promise<VulnRiskChange[]> {
  return withTransaction(async (client) => {
    await updateVulnTask(task, client);

    const now = new Date().toISOString();
    const changes: VulnRiskChange[] = [];

    for (const update of updates) {
      const asset = await getAsset(update.assetId, client);
      if (!asset || asset.risk === update.risk) continue;
      await client.query('UPDATE assets SET risk = $1, updated_at = $2 WHERE id = $3', [
        update.risk,
        now,
        asset.id,
      ]);
      await addAudit(
        {
          action: 'scan',
          assetName: asset.name,
          assetType: asset.type,
          detail: `${update.reason}（风险等级 ${RISK_LABELS[asset.risk]} → ${RISK_LABELS[update.risk]}）`,
          actor: update.actor ?? '漏洞扫描引擎',
        },
        client,
      );
      changes.push({
        assetId: asset.id,
        assetName: asset.name,
        assetType: asset.type,
        from: asset.risk,
        to: update.risk,
        at: now,
      });
    }

    return changes;
  });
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
export async function insertScanRun(run: ScanRunRecord, db: Db = pool): Promise<void> {
  await db.query(
    `INSERT INTO scan_runs (id, query, scope, started_at, finished_at, total, limited, results, report, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      run.id,
      run.query,
      run.scope,
      run.startedAt,
      run.finishedAt,
      run.total,
      run.limited,
      run.results,
      run.report,
      run.createdAt,
    ],
  );
}

/** 回填历史扫描批次的报告（例如补充逐条明细），原始结果不动 */
export async function updateScanRunReport(id: string, report: string): Promise<void> {
  await pool.query('UPDATE scan_runs SET report = $1 WHERE id = $2', [report, id]);
}

export async function listScanRuns(limit = 20): Promise<Omit<ScanRunRecord, 'results'>[]> {
  const result = await pool.query<{
    id: string;
    query: string;
    scope: string;
    started_at: string;
    finished_at: string;
    total: number;
    limited: boolean;
    report: string;
    created_at: string;
  }>(
    `SELECT id, query, scope, started_at, finished_at, total, limited, report, created_at
     FROM scan_runs ORDER BY created_at DESC LIMIT $1`,
    [limit],
  );
  return result.rows.map((row) => ({
    id: row.id,
    query: row.query,
    scope: row.scope,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    total: Number(row.total),
    limited: Boolean(row.limited),
    report: row.report,
    createdAt: row.created_at,
  }));
}

/** 读取最近一次扫描批次的完整记录（含原始结果），用于页面刷新后恢复 */
export async function getLatestScanRun(): Promise<ScanRunRecord | undefined> {
  const result = await pool.query<{
    id: string;
    query: string;
    scope: string;
    started_at: string;
    finished_at: string;
    total: number;
    limited: boolean;
    results: string;
    report: string;
    created_at: string;
  }>(
    `SELECT id, query, scope, started_at, finished_at, total, limited, results, report, created_at
     FROM scan_runs ORDER BY created_at DESC LIMIT 1`,
  );
  const row = result.rows[0];
  if (!row) return undefined;
  return {
    id: row.id,
    query: row.query,
    scope: row.scope,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    total: Number(row.total),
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

export async function insertVulnTask(task: VulnTask): Promise<void> {
  await pool.query(
    `INSERT INTO vuln_scan_tasks
      (id, name, status, config, stats, results, message, operator, created_at, started_at, finished_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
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
    ],
  );
}

export async function updateVulnTask(task: VulnTask, db: Db = pool): Promise<void> {
  await db.query(
    `UPDATE vuln_scan_tasks
     SET name = $1, status = $2, config = $3, stats = $4, results = $5, message = $6, operator = $7,
         started_at = $8, finished_at = $9, updated_at = $10
     WHERE id = $11`,
    [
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
    ],
  );
}

export async function getVulnTask(id: string): Promise<VulnTask | undefined> {
  const result = await pool.query<VulnTaskRow>('SELECT * FROM vuln_scan_tasks WHERE id = $1', [id]);
  const row = result.rows[0];
  return row ? toVulnTask(row) : undefined;
}

export async function removeVulnTask(id: string): Promise<boolean> {
  const result = await pool.query('DELETE FROM vuln_scan_tasks WHERE id = $1', [id]);
  return (result.rowCount ?? 0) > 0;
}

export async function listVulnTasks(limit = 30): Promise<VulnTaskSummary[]> {
  const result = await pool.query<Omit<VulnTaskRow, 'results'>>(
    `SELECT id, name, status, config, stats, message, operator, created_at, started_at, finished_at, updated_at
     FROM vuln_scan_tasks ORDER BY created_at DESC LIMIT $1`,
    [limit],
  );
  return result.rows.map((row) => {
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
export async function listVulnTaskDetails(limit = 200): Promise<VulnTask[]> {
  const result = await pool.query<VulnTaskRow>(
    'SELECT * FROM vuln_scan_tasks ORDER BY created_at DESC LIMIT $1',
    [limit],
  );
  return result.rows.map(toVulnTask);
}

/** 服务重启后，将未完成的漏洞扫描任务标记为已中断 */
export async function markInterruptedVulnTasks(): Promise<number> {
  const now = new Date().toISOString();
  const result = await pool.query(
    `UPDATE vuln_scan_tasks
     SET status = 'stopped', message = $1, finished_at = $2, updated_at = $3
     WHERE status IN ('pending', 'running', 'paused')`,
    ['服务重启，任务已中断', now, now],
  );
  return result.rowCount ?? 0;
}

export async function readMeta<T>(key: string): Promise<T | undefined> {
  const result = await pool.query<{ value: string }>('SELECT value FROM meta WHERE key = $1', [key]);
  const row = result.rows[0];
  return row ? (JSON.parse(row.value) as T) : undefined;
}

export async function writeMeta(key: string, value: unknown, db: Db = pool): Promise<void> {
  await db.query(
    'INSERT INTO meta (key, value) VALUES ($1, $2) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [key, JSON.stringify(value)],
  );
}

export async function loadState(): Promise<StoreState> {
  const [assets, relations, audit] = await Promise.all([listAssets(), listRelations(), listAudit(200)]);
  return { assets, relations, audit };
}

export async function seedDatabase(force = false): Promise<StoreState> {
  const countResult = await pool.query<{ n: string }>('SELECT COUNT(*) AS n FROM assets');
  const count = Number(countResult.rows[0]?.n ?? 0);
  if (count > 0 && !force) {
    await seedDefaultUser();
    return loadState();
  }

  const seed = createSeedState();

  await withTransaction(async (client) => {
    if (force) {
      await client.query('DELETE FROM relations; DELETE FROM assets; DELETE FROM audit;');
    }

    for (const asset of seed.assets) {
      await insertAsset(asset, client);
    }
    for (const relation of seed.relations) {
      await insertRelation(relation, client);
    }
    for (const entry of seed.audit) {
      await client.query(
        `INSERT INTO audit (id, action, asset_name, asset_type, detail, at, actor)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (id) DO NOTHING`,
        [entry.id, entry.action, entry.assetName, entry.assetType, entry.detail, entry.at, entry.actor ?? '系统'],
      );
    }

    const syncMap: Record<string, string> = {};
    CLOUD_ACCOUNTS.forEach((account) => {
      syncMap[account.id] = account.syncAt;
    });
    await writeMeta('account_sync', syncMap, client);
  });

  await seedDefaultUser();
  return loadState();
}

export async function seedDefaultUser(): Promise<void> {
  const countResult = await pool.query<{ n: string }>('SELECT COUNT(*) AS n FROM users');
  if (Number(countResult.rows[0]?.n ?? 0) > 0) return;
  await pool.query(
    'INSERT INTO users (id, username, name, role, password_hash, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
    [
      uid('user'),
      DEFAULT_ADMIN.username,
      DEFAULT_ADMIN.name,
      DEFAULT_ADMIN.role,
      bcrypt.hashSync(DEFAULT_ADMIN.password, 10),
      new Date().toISOString(),
    ],
  );
  console.log(`[auth] 已创建默认管理员：${DEFAULT_ADMIN.username}`);
}

export async function findUserByUsername(username: string): Promise<UserRecord | undefined> {
  const result = await pool.query<{
    id: string;
    username: string;
    name: string;
    role: string;
    password_hash: string;
    email: string | null;
    auth_provider: string | null;
    external_id: string | null;
    created_at: string;
  }>('SELECT * FROM users WHERE username = $1', [username]);
  const row = result.rows[0];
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

export async function findExternalUser(provider: 'aad', externalId: string): Promise<UserRecord | undefined> {
  const result = await pool.query<{ username: string }>(
    'SELECT username FROM users WHERE auth_provider = $1 AND external_id = $2',
    [provider, externalId],
  );
  const row = result.rows[0];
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
export async function upsertExternalUser(input: ExternalUserInput): Promise<UserRecord> {
  const existingResult = await pool.query<{ id: string }>(
    'SELECT id FROM users WHERE auth_provider = $1 AND external_id = $2',
    [input.provider, input.externalId],
  );
  const existing = existingResult.rows[0];

  if (existing) {
    await pool.query('UPDATE users SET name = $1, email = $2, role = $3 WHERE id = $4', [
      input.name,
      input.email ?? null,
      input.role,
      existing.id,
    ]);
    const record = await findUserById(existing.id);
    if (record) return record;
  }

  let username = input.username;
  let suffix = 1;
  while (await findUserByUsername(username)) {
    username = `${input.username}#${input.provider}${suffix > 1 ? suffix : ''}`;
    suffix += 1;
  }

  const id = uid('user');
  const createdAt = new Date().toISOString();
  await pool.query(
    `INSERT INTO users (id, username, name, role, password_hash, email, auth_provider, external_id, created_at)
     VALUES ($1, $2, $3, $4, '', $5, $6, $7, $8)`,
    [id, username, input.name, input.role, input.email ?? null, input.provider, input.externalId, createdAt],
  );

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

async function findUserById(id: string): Promise<UserRecord | undefined> {
  const result = await pool.query<{ username: string }>('SELECT username FROM users WHERE id = $1', [id]);
  const row = result.rows[0];
  return row ? findUserByUsername(row.username) : undefined;
}
