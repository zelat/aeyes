import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import cors from 'cors';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { CLOUD_ACCOUNTS } from '../src/data/seed';
import type { Asset, AuditAction, AuditEntry, RelationType, ScanReport } from '../src/types';
import {
  addAudit,
  getAsset,
  getLatestScanRun,
  getRelation,
  initDb,
  insertAsset,
  insertRelation,
  listAssets,
  listAudit,
  listRelations,
  listScanRuns,
  loadState,
  readMeta,
  removeAsset,
  removeRelation,
  replaceAsset,
  seedDatabase,
  uid,
  updateScanRunReport,
  writeMeta,
  type AssetInput,
} from './db';
import { runSync } from './adapters';
import { FofaError, getFofaStatus, runFofaScan } from './fofa';
import { attachLegacyItems, processScan, ScanProcessError } from './scan-process';
import {
  createVulnTask,
  deleteVulnTask,
  getVulnCatalog,
  getVulnSummary,
  getVulnTaskDetail,
  listVulnTaskSummaries,
  pauseVulnTask,
  recoverVulnTasks,
  resumeVulnTask,
  stopVulnTask,
  VulnScanError,
} from './vuln-scan';
import {
  checkLoginAllowed,
  clearLoginFailures,
  issueToken,
  recordLoginFailure,
  requireAdmin,
  requireAuth,
  verifyCredentials,
} from './auth';
import { buildAadLogoutUrl, registerAadRoutes } from './aad';
import { createSession, revokeSession } from './sessions';
import { loadTls } from './tls';

const PORT = Number(process.env.PORT ?? 8787);
const HTTP_PORT = Number(process.env.HTTP_PORT ?? 8788);
const HOST = process.env.HOST ?? '127.0.0.1';
const tls = await loadTls();
const app = express();

if (process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true') {
  app.set('trust proxy', 1);
}

app.disable('x-powered-by');
app.use(cors());
app.use(express.json({ limit: '1mb' }));

// ── 安全响应头 ──────────────────────────────────────────────
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-XSS-Protection', '0');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'",
  );
  if (tls) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** 将异步路由的异常统一交给 Express 错误处理中间件 */
function asyncRoute(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<void>,
): RequestHandler {
  return (req, res, next) => {
    handler(req, res, next).catch(next);
  };
}

const ASSET_TYPES = [
  'root-domain',
  'sub-domain',
  'ip',
  'port',
  'host',
  'bastion',
  'firewall',
  'waf',
];
const CLOUDS = ['huawei', 'azure-cn', 'tencent', 'aws-cn', 'unknown'];
const RISKS = ['critical', 'high', 'medium', 'low'];
const STATUSES = ['online', 'offline', 'unknown'];
const RELATION_TYPES = ['resolves', 'binds', 'protects', 'manages'];

function parseDraft(body: unknown, fallbackRisk?: AssetInput['risk']): AssetInput {
  const input = (body ?? {}) as Record<string, unknown>;
  const name = String(input.name ?? '').trim();
  if (!name) throw new HttpError(400, '资产名称不能为空');
  if (!ASSET_TYPES.includes(String(input.type))) throw new HttpError(400, '资产类型不合法');
  if (!CLOUDS.includes(String(input.cloud))) throw new HttpError(400, '云厂商不合法');
  const risk = RISKS.includes(String(input.risk)) ? (input.risk as AssetInput['risk']) : fallbackRisk;
  if (!risk) throw new HttpError(400, '风险等级不合法');
  if (!STATUSES.includes(String(input.status))) throw new HttpError(400, '运行状态不合法');

  const tags = Array.isArray(input.tags)
    ? input.tags.map((tag) => String(tag).trim()).filter(Boolean)
    : String(input.tags ?? '')
        .split(/[,，]/)
        .map((tag) => tag.trim())
        .filter(Boolean);

  const attributes: Record<string, string> = {};
  if (input.attributes && typeof input.attributes === 'object') {
    Object.entries(input.attributes as Record<string, unknown>).forEach(([key, value]) => {
      const text = String(value ?? '').trim();
      if (text) attributes[key] = text;
    });
  }

  return {
    name,
    type: input.type as AssetInput['type'],
    cloud: input.cloud as AssetInput['cloud'],
    region: String(input.region ?? '').trim() || '未指定地域',
    risk,
    status: input.status as AssetInput['status'],
    owner: String(input.owner ?? '').trim() || '未分配',
    tags,
    attributes,
  };
}

const IPV4_PATTERN = /^(?:\d{1,3}\.){3}\d{1,3}$/;

function isValidIp(value: string): boolean {
  if (IPV4_PATTERN.test(value)) {
    return value.split('.').every((part) => Number(part) <= 255);
  }
  return value.includes(':') && /^[0-9a-fA-F:]+$/.test(value);
}

/** 端口资产必须绑定一条已录入的 IP 资产 */
async function assertPortIpBound(draft: AssetInput): Promise<void> {
  if (draft.type !== 'port') return;
  const ip = String(draft.attributes.ip ?? '').trim();
  if (!ip) throw new HttpError(400, '端口资产必须绑定关联 IP 地址');
  if (!isValidIp(ip)) throw new HttpError(400, '关联 IP 地址格式不合法');
  const exists = (await listAssets()).some(
    (asset) => asset.type === 'ip' && (asset.name === ip || String(asset.attributes.address ?? '') === ip),
  );
  if (!exists) throw new HttpError(400, `关联 IP「${ip}」不存在，请先录入该 IP 资产`);
}

function parseRelationType(value: unknown): RelationType {
  if (!RELATION_TYPES.includes(String(value))) throw new HttpError(400, '关系类型不合法');
  return value as RelationType;
}

/** 端口仅允许与 IP 建立直接关联：ip --binds--> port */
function assertPortRelationAllowed(source: Asset, target: Asset, type: RelationType): void {
  if (source.type !== 'port' && target.type !== 'port') return;
  if (type === 'binds' && source.type === 'ip' && target.type === 'port') return;
  throw new HttpError(400, '端口只能与 IP 资产建立 binds 关联，不允许与其他设备直接关联');
}

async function audit(
  req: Request,
  action: AuditAction,
  assetName: string,
  assetType: string,
  detail: string,
): Promise<void> {
  await addAudit({
    action,
    assetName,
    assetType: assetType as AuditEntry['assetType'],
    detail,
    actor: req.user?.name,
  });
}

// ── 健康检查 ────────────────────────────────────────────────
app.get(
  '/api/health',
  asyncRoute(async (_req, res) => {
    res.json({
      ok: true,
      assets: (await listAssets()).length,
      relations: (await listRelations()).length,
      https: Boolean(tls),
      tlsSelfSigned: tls?.selfSigned ?? false,
      time: new Date().toISOString(),
    });
  }),
);

// ── 登录 / 会话 ─────────────────────────────────────────────
app.post(
  '/api/auth/login',
  asyncRoute(async (req, res) => {
    const username = String(req.body?.username ?? '').trim();
    const password = String(req.body?.password ?? '');
    if (!username || !password) {
      res.status(400).json({ error: '请输入用户名和密码' });
      return;
    }

    const key = `${req.ip ?? 'unknown'}|${username.toLowerCase()}`;
    if (!checkLoginAllowed(key)) {
      res.status(429).json({ error: '登录失败次数过多，请 15 分钟后再试' });
      return;
    }

    const user = await verifyCredentials(username, password);
    if (!user) {
      recordLoginFailure(key);
      res.status(401).json({ error: '用户名或密码错误' });
      return;
    }

    clearLoginFailures(key);
    const session = await createSession(user, { idp: 'local' });
    const { token, expiresIn } = await issueToken(user, session.id);
    await addAudit({
      action: 'login',
      assetName: user.name,
      assetType: 'relation',
      detail: `账号 ${user.username} 登录暴露面控制台`,
      actor: user.name,
    });
    res.json({ token, expiresIn, user });
  }),
);

// ── AAD / OIDC 登录（公开路由）──────────────────────────────
registerAadRoutes(app);

// ── 以下接口需要登录 ────────────────────────────────────────
app.use('/api', requireAuth);

app.get('/api/auth/me', (req, res) => {
  res.json({ user: req.user });
});

app.post(
  '/api/auth/logout',
  asyncRoute(async (req, res) => {
    if (req.sessionId) await revokeSession(req.sessionId);
    const logoutUrl = req.user?.authProvider === 'aad' ? await buildAadLogoutUrl() : undefined;
    res.json({ ok: true, logoutUrl });
  }),
);

// ── 资产 CRUD ───────────────────────────────────────────────
app.get(
  '/api/assets',
  asyncRoute(async (_req, res) => {
    res.json(await listAssets());
  }),
);

app.get(
  '/api/assets/:id',
  asyncRoute(async (req, res) => {
    const asset = await getAsset(req.params.id);
    if (!asset) throw new HttpError(404, '资产不存在');
    res.json(asset);
  }),
);

app.post(
  '/api/assets',
  asyncRoute(async (req, res) => {
    // 新增资产不再要求填写风险等级，未提供时默认按中危入库
    const draft = parseDraft(req.body, 'medium');
    await assertPortIpBound(draft);
    const now = new Date().toISOString();
    const asset = await insertAsset({
      id: uid('asset'),
      ...draft,
      createdAt: now,
      updatedAt: now,
      lastSeen: now,
    });
    await audit(req, 'create', asset.name, asset.type, '通过 API 录入资产台账');
    res.status(201).json(asset);
  }),
);

app.put(
  '/api/assets/:id',
  asyncRoute(async (req, res) => {
    const draft = parseDraft(req.body);
    await assertPortIpBound(draft);
    const updated = await replaceAsset(req.params.id, draft);
    if (!updated) throw new HttpError(404, '资产不存在');
    await audit(req, 'update', updated.name, updated.type, '通过 API 更新资产属性');
    res.json(updated);
  }),
);

app.delete(
  '/api/assets/:id',
  asyncRoute(async (req, res) => {
    const asset = await getAsset(req.params.id);
    if (!asset) throw new HttpError(404, '资产不存在');
    await removeAsset(asset.id);
    await audit(req, 'delete', asset.name, asset.type, '删除资产并级联清理关联关系');
    res.json({ ok: true });
  }),
);

// ── 关联关系 ────────────────────────────────────────────────
app.get(
  '/api/relations',
  asyncRoute(async (_req, res) => {
    res.json(await listRelations());
  }),
);

app.post(
  '/api/relations',
  asyncRoute(async (req, res) => {
    const sourceId = String(req.body?.sourceId ?? '');
    const targetId = String(req.body?.targetId ?? '');
    const type = parseRelationType(req.body?.type);
    const note = req.body?.note ? String(req.body.note) : undefined;

    if (!sourceId || !targetId) throw new HttpError(400, '源资产与目标资产不能为空');
    if (sourceId === targetId) throw new HttpError(400, '不能与自身建立关系');

    const source = await getAsset(sourceId);
    const target = await getAsset(targetId);
    if (!source || !target) throw new HttpError(404, '关联资产不存在');
    assertPortRelationAllowed(source, target, type);

    const duplicated = (await listRelations()).some(
      (item) => item.sourceId === sourceId && item.targetId === targetId && item.type === type,
    );
    if (duplicated) throw new HttpError(409, '该关系已存在');

    const relation = await insertRelation({ id: uid('rel'), sourceId, targetId, type, note });
    await audit(req, 'relate', source.name, 'relation', `新增关联关系 → ${target.name}`);
    res.status(201).json(relation);
  }),
);

app.delete(
  '/api/relations/:id',
  asyncRoute(async (req, res) => {
    const relation = await getRelation(req.params.id);
    if (!relation) throw new HttpError(404, '关系不存在');
    await removeRelation(relation.id);
    const source = await getAsset(relation.sourceId);
    const target = await getAsset(relation.targetId);
    await audit(
      req,
      'unrelate',
      source?.name ?? '未知资产',
      'relation',
      `解除与 ${target?.name ?? '未知资产'} 的关联`,
    );
    res.json({ ok: true });
  }),
);

// ── 审计 / 账号 / 同步 / 重置 ───────────────────────────────
app.get(
  '/api/audit',
  asyncRoute(async (req, res) => {
    const limit = Math.min(Number(req.query.limit ?? 50) || 50, 200);
    res.json(await listAudit(limit));
  }),
);

app.get(
  '/api/accounts',
  asyncRoute(async (_req, res) => {
    const syncMap = (await readMeta<Record<string, string>>('account_sync')) ?? {};
    res.json(
      CLOUD_ACCOUNTS.map((account) => ({
        ...account,
        syncAt: syncMap[account.id] ?? account.syncAt,
      })),
    );
  }),
);

app.post(
  '/api/sync',
  asyncRoute(async (_req, res) => {
    const results = await runSync();
    const syncedAt = new Date().toISOString();
    const syncMap = (await readMeta<Record<string, string>>('account_sync')) ?? {};
    results.forEach((result) => {
      if (result.status === 'ok' || result.status === 'pending') syncMap[result.provider] = syncedAt;
    });
    await writeMeta('account_sync', syncMap);
    res.json({ syncedAt, results });
  }),
);

app.post(
  '/api/reset',
  requireAdmin,
  asyncRoute(async (req, res) => {
    await seedDatabase(true);
    await audit(req, 'reset', '全部资产', 'relation', '恢复内置演示数据');
    res.json(await loadState());
  }),
);

// ── 资产扫描（FOFA / FofaMap）─────────────────────────────────
app.get('/api/scan/status', (_req, res) => {
  res.json(getFofaStatus());
});

app.post(
  '/api/scan',
  asyncRoute(async (req, res) => {
    try {
      const result = await runFofaScan(req.body);
      await addAudit({
        action: 'scan',
        assetName: result.query,
        assetType: 'relation',
        detail: `资产扫描命中 ${result.total} 条，拉取 ${result.results.length} 条`,
        actor: req.user?.name,
      });
      res.json(result);
    } catch (error) {
      if (error instanceof FofaError) throw new HttpError(error.status, error.message);
      throw error;
    }
  }),
);

// 扫描结果处理：原始留痕 + 影子资产入库 + 高危标记 + 生成报告
app.post(
  '/api/scan/process',
  asyncRoute(async (req, res) => {
    try {
      const report = await processScan(req.body);
      await addAudit({
        action: 'scan',
        assetName: report.scanId,
        assetType: 'relation',
        detail: `扫描处理完成：去重后 ${report.scannedEntries} 条，匹配已有 ${report.matchedEntries} 条，新增影子资产 ${report.insertedAssets} 个，高危标记 ${report.highRiskMarked}/${report.insertedAssets}`,
        actor: req.user?.name,
      });
      res.json(report);
    } catch (error) {
      if (error instanceof ScanProcessError) throw new HttpError(error.status, error.message);
      throw error;
    }
  }),
);

// 扫描批次留痕查询（原始结果与报告见 scan_runs 表）
app.get(
  '/api/scan/runs',
  asyncRoute(async (_req, res) => {
    res.json(await listScanRuns(20));
  }),
);

// 最近一次扫描的完整结果，用于页面刷新后恢复展示
app.get(
  '/api/scan/latest',
  asyncRoute(async (_req, res) => {
    const run = await getLatestScanRun();
    if (!run) {
      res.json(null);
      return;
    }
    const parse = <T>(value: string, fallback: T): T => {
      try {
        return JSON.parse(value) as T;
      } catch {
        return fallback;
      }
    };
    const results = parse<unknown[]>(run.results, []);
    let report = parse<ScanReport | null>(run.report, null);
    // 历史批次缺少逐条明细时回推补全，并回填留痕，保证合并表格数据完整
    if (report) {
      const enriched = attachLegacyItems(report, results);
      if (enriched !== report) {
        report = enriched;
        try {
          await updateScanRunReport(run.id, JSON.stringify(enriched));
        } catch {
          // 回填失败不影响本次返回
        }
      }
    }
    res.json({
      scanId: run.id,
      query: run.query,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      total: run.total,
      limited: run.limited,
      results,
      report,
    });
  }),
);

// ── 漏洞扫描（POC / EXP 检测）──────────────────────────────────
function forwardVulnError(error: unknown): never {
  if (error instanceof VulnScanError) {
    throw new HttpError(error.status, error.message);
  }
  throw error;
}

app.get('/api/vuln/catalog', (_req, res) => {
  res.json(getVulnCatalog());
});

app.get(
  '/api/vuln/summary',
  asyncRoute(async (_req, res) => {
    res.json(await getVulnSummary());
  }),
);

app.get(
  '/api/vuln/tasks',
  asyncRoute(async (_req, res) => {
    res.json(await listVulnTaskSummaries(30));
  }),
);

app.post(
  '/api/vuln/tasks',
  asyncRoute(async (req, res) => {
    try {
      const task = await createVulnTask(req.body, req.user?.name);
      await addAudit({
        action: 'scan',
        assetName: task.id,
        assetType: 'relation',
        detail: `创建漏洞扫描任务：${task.config.assetIds.length} 个资产 · ${task.config.pocIds.length} 个 POC · ${task.config.threads} 线程`,
        actor: req.user?.name,
      });
      res.status(201).json(task);
    } catch (error) {
      forwardVulnError(error);
    }
  }),
);

app.get(
  '/api/vuln/tasks/:id',
  asyncRoute(async (req, res) => {
    try {
      res.json(await getVulnTaskDetail(req.params.id));
    } catch (error) {
      forwardVulnError(error);
    }
  }),
);

app.post(
  '/api/vuln/tasks/:id/pause',
  asyncRoute(async (req, res) => {
    try {
      res.json(await pauseVulnTask(req.params.id));
    } catch (error) {
      forwardVulnError(error);
    }
  }),
);

app.post(
  '/api/vuln/tasks/:id/resume',
  asyncRoute(async (req, res) => {
    try {
      res.json(await resumeVulnTask(req.params.id));
    } catch (error) {
      forwardVulnError(error);
    }
  }),
);

app.post(
  '/api/vuln/tasks/:id/stop',
  asyncRoute(async (req, res) => {
    try {
      const task = await stopVulnTask(req.params.id);
      await addAudit({
        action: 'scan',
        assetName: task.id,
        assetType: 'relation',
        detail: `终止漏洞扫描任务：已扫描 ${task.stats.scannedAssets}/${task.stats.totalAssets} 个资产，发现 ${task.stats.findings} 个漏洞`,
        actor: req.user?.name,
      });
      res.json(task);
    } catch (error) {
      forwardVulnError(error);
    }
  }),
);

app.delete(
  '/api/vuln/tasks/:id',
  asyncRoute(async (req, res) => {
    try {
      const task = await getVulnTaskDetail(req.params.id);
      await deleteVulnTask(req.params.id);
      await addAudit({
        action: 'scan',
        assetName: task.id,
        assetType: 'relation',
        detail: `删除漏洞扫描任务：${task.name}（${task.stats.findings} 个漏洞结果）`,
        actor: req.user?.name,
      });
      res.json({ ok: true });
    } catch (error) {
      forwardVulnError(error);
    }
  }),
);

app.use('/api', (_req, res) => {
  res.status(404).json({ error: '接口不存在' });
});

// ── 生产环境静态托管（构建后的 dist）────────────────────────
const distDir = resolve(process.cwd(), 'dist');
if (existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get(/^(?!\/api).*/, (_req, res) => {
    res.sendFile(resolve(distDir, 'index.html'));
  });
}

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  if (error instanceof SyntaxError) {
    res.status(400).json({ error: '请求体格式错误' });
    return;
  }
  console.error('[api] unhandled error:', error);
  res.status(500).json({ error: '服务器内部错误' });
});

await initDb();
await seedDatabase();
await recoverVulnTasks();

if (tls) {
  createHttpsServer({ key: tls.key, cert: tls.cert }, app).listen(PORT, HOST, () => {
    console.log(
      `[api] exposure console API listening on https://${HOST}:${PORT}${tls.selfSigned ? '（自签名开发证书）' : ''}`,
    );
  });
  createHttpServer((req, res) => {
    const host = (req.headers.host ?? `127.0.0.1:${HTTP_PORT}`).replace(/:\d+$/, '');
    res.writeHead(308, { Location: `https://${host}:${PORT}${req.url ?? '/'}` });
    res.end();
  }).listen(HTTP_PORT, HOST, () => {
    console.log(`[api] HTTP → HTTPS 重定向监听 http://${HOST}:${HTTP_PORT}`);
  });
} else {
  app.listen(PORT, HOST, () => {
    console.log(`[api] exposure console API listening on http://${HOST}:${PORT}（HTTPS 已关闭）`);
  });
}
