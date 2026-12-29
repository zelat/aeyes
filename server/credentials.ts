import type { CredentialKey, CredentialProvider } from '@deepseek-ai/dsh-credentials';
import express, { type ErrorRequestHandler } from 'express';
import type { FofaSettings } from '../src/types';

// DSH 用 <插件名>/<记录名> 隔离凭证，整对更新，避免跨来源拼接邮箱与密钥。
const recordId = 'aeyes/fofa' as CredentialKey;
type Store = Pick<CredentialProvider, 'readRecord' | 'modifyRecord' | 'deleteRecord' | 'describeRecord'>;
let store: Store | undefined;

export function bindCredentials(provider: Store) {
  store = provider;
  return () => {
    if (store === provider) store = undefined;
  };
}

function environment() {
  const email = process.env.FOFA_EMAIL?.trim();
  const key = process.env.FOFA_KEY?.trim();
  return email && key ? { email, key } : undefined;
}

async function load(provider: Store | undefined) {
  const record = await provider?.readRecord(recordId);
  if (record) {
    if (record.kind !== 'api-key' || !record.env?.FOFA_EMAIL || !record.key) {
      throw new Error('FOFA 凭证记录无效');
    }
    return { source: 'dsh' as const, email: record.env.FOFA_EMAIL, key: record.key };
  }
  const env = environment();
  return env ? { source: 'environment' as const, ...env } : undefined;
}

export async function getFofaCredentials() {
  // 凭证服务异常时不回退至其他账号，也不向日志传递存储层的错误内容。
  try {
    return await load(store);
  } catch {
    throw new Error('无法读取 DSH 凭证');
  }
}

async function status(provider: Store): Promise<FofaSettings> {
  const info = await provider.describeRecord(recordId);
  const current = await load(provider);
  return {
    email: current?.email ?? '',
    source: current?.source ?? 'none',
    writable: info.writable,
    hasEnvironment: Boolean(environment()),
  };
}

export function credentialRoutes(provider: Store) {
  const router = express.Router();
  router.use(express.json({ limit: '4kb' }));
  router.all('/', async (req, res) => {
    try {
      if (res.locals.signal.aborted) {
        res.status(403).end();
        return;
      }
      if (req.method === 'GET') {
        res.json(await status(provider));
        return;
      }
      if (req.method !== 'PUT' && req.method !== 'DELETE') {
        res.set('Allow', 'GET, PUT, DELETE').status(405).end();
        return;
      }
      const site = req.get('Sec-Fetch-Site');
      if ((site && site !== 'same-origin') || !req.is('application/json')) {
        res.status(400).json({ error: '请从 DSH 插件配置页面提交。' });
        return;
      }
      if (!(await provider.describeRecord(recordId)).writable) {
        res.status(409).json({ error: '当前 DSH 凭证存储为只读。' });
        return;
      }
      if (req.method === 'PUT') {
        const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
        const key = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
        if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          res.status(400).json({ error: '请输入有效的 FOFA 账号邮箱。' });
          return;
        }
        if (!/^[!-~]{1,1024}$/.test(key)) {
          res.status(400).json({ error: '请输入有效的 API Key，不能包含空格或换行。' });
          return;
        }
        await provider.modifyRecord(recordId, async () => ({ kind: 'api-key', key, env: { FOFA_EMAIL: email } }));
      } else {
        await provider.deleteRecord(recordId);
      }
      res.json(await status(provider));
    } catch {
      res.status(503).json({ error: '无法访问 DSH 凭证存储，请稍后重试。' });
    }
  });
  const invalidBody: ErrorRequestHandler = (_error, _req, res, _next) => {
    res.status(400).json({ error: '凭证请求格式或长度不正确。' });
  };
  router.use(invalidBody);
  return router;
}
