import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-connection';
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver';
import express from 'express';
import { businessRoutes, handleApiError } from '../../server/business';
import { bindCredentials, credentialRoutes } from '../../server/credentials';
import { closeDb, setDatabase } from '../../server/db';
import { openSQLite } from './sqlite';
import { registerTools } from './tools';
import { recoverVulnTasks } from '../../server/vuln-scan';

export const name = 'aeyes';
export const inject = ['connection', 'webServer', 'credentials', 'tools'];

async function initialize() {
  const db = await openSQLite();
  setDatabase(db);
  try {
    await recoverVulnTasks();
  } catch (error) {
    await db.end();
    throw error;
  }
}

export function apply(ctx: Context) {
  const app = express();
  app.disable('x-powered-by');
  ctx.effect(() => bindCredentials(ctx.credentials));
  app.use('/aeyes/api/settings/fofa', credentialRoutes(ctx.credentials));
  // 配置页不依赖业务数据库。首个面板请求或工具调用才创建 SQLite 文件。
  let ready: Promise<void> | undefined;
  const ensureReady = () => {
    ready ??= initialize().catch((error) => {
      ctx.logger.error(error);
      ready = undefined;
      throw error;
    });
    return ready;
  };
  app.use('/aeyes', async (_req, res, next) => {
    try {
      await ensureReady();
    } catch {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: '无法打开 Aeyes SQLite 数据库，请检查数据目录权限与磁盘空间' }));
      return;
    }
    if (res.destroyed) return;
    if (res.locals.signal.aborted) {
      res.writeHead(403).end();
      return;
    }
    next();
  });
  app.use('/aeyes', express.json({ limit: '1mb' }), businessRoutes);
  app.use(handleApiError);

  const route: WebRoute = {
    path: '/aeyes/api',
    kind: 'prefix',
    auth: 'required',
    async handler(req, res, peer) {
      res.setHeader('Cache-Control', 'no-store');
      // 0.2 的 WebServer 不传 Peer，使用与 DSH 自带 /api 相同的准入检查。
      const admission = peer ? { peer } : ctx.connection.admit(req);
      if ('rejection' in admission) {
        res.writeHead(admission.rejection).end();
        return;
      }
      const caller = admission.peer;
      if (caller.signal.aborted || caller.principal.kind !== 'owner') {
        res.writeHead(403).end();
        return;
      }

      // 默认 owner 没有姓名或邮箱。身份由宿主授予，不使用请求中的用户名、角色或 JWT。
      const actor = `DSH ${caller.principal.kind}`;
      Object.assign(res, { locals: { actor, canReset: true, signal: caller.signal } });
      app(req, res);
    },
  };
  ctx.effect(() => async () => {
    await ready?.catch(() => {});
    if (ready) await closeDb();
  });
  ctx.effect(() => ctx.webServer.register(route));
  registerTools(ctx, ensureReady);
}
