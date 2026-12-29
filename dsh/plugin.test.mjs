import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import { apply } from './lib/index.js';

const owner = { principal: { kind: 'owner' }, signal: new AbortController().signal };

async function sandbox(t) {
  const home = await mkdtemp(join(tmpdir(), 'aeyes-dsh-'));
  const { DSH_HOME, AEYES_SQLITE_PATH } = process.env;
  process.env.DSH_HOME = home;
  delete process.env.AEYES_SQLITE_PATH;
  t.after(async () => {
    for (const [key, value] of Object.entries({ DSH_HOME, AEYES_SQLITE_PATH })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(home, { recursive: true, force: true });
  });
  return join(home, 'aeyes', 'aeyes.sqlite');
}

function memoryCredentials() {
  const records = new Map();
  return {
    records,
    readRecord: async id => records.get(id),
    describeRecord: async id => ({ configured: records.has(id), writable: true }),
    async modifyRecord(id, change) {
      const record = await change(records.get(id));
      records.set(id, record);
      return record;
    },
    deleteRecord: async id => records.delete(id),
  };
}

async function mount(t, peer, admission = { rejection: 401 }, credentials = memoryCredentials()) {
  let route;
  const dispose = [];
  const tools = [];
  apply({
    credentials,
    connection: { admit: () => admission },
    webServer: { register(entry) { route = entry; return () => { route = undefined; }; } },
    tools: { register(definition) { tools.push(definition); return () => {}; } },
    logger: console,
    effect: setup => dispose.unshift(setup()),
  });
  assert.equal(route.auth, 'required');
  assert.equal(route.kind, 'prefix');
  assert.equal(route.path, '/aeyes/api');
  const server = createServer((req, res) => route.handler(req, res, peer));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    for (const cleanup of dispose) await cleanup();
    assert.equal(route, undefined);
  });
  const base = `http://127.0.0.1:${server.address().port}${route.path}`;
  const request = (path, init) => fetch(base + path, init);
  request.tools = tools;
  return request;
}

test('五个 DSH 侧栏入口按顺序分别绑定独立主面板', async () => {
  const bundle = await readFile(new URL('./lib/client.js', import.meta.url), 'utf8');
  const entries = [];
  const loader = {
    load({ factory }) {
      const client = factory(createRequire(import.meta.url));
      client.apply({
        slots: {
          inject: (_name, register) => register(),
          register: (options, component) => entries.push({ ...options, component }),
        },
      });
    },
  };
  runInNewContext(bundle, { window: { __ModuleLoader__: loader } });
  const configs = entries.filter(entry => entry.name === 'plugins.bundle.config');
  assert.deepEqual(configs.map(entry => entry.key), ['dsh-plugin-aeyes']);
  const nav = entries.filter(e => e.name === 'sidebar.panellist').sort((a, b) => a.order - b.order);
  const main = entries.filter(e => e.name === 'main');
  assert.deepEqual(nav.map(e => e.label), ['总览', '资产清单', '资产拓扑', '资产扫描', '漏洞扫描']);
  assert.ok(nav.every(e => e.order < 0));
  assert.deepEqual(nav.map(e => e.id), main.map(e => e.key));
  assert.equal(new Set(main.map(e => e.key)).size, 5);
  assert.equal(new Set(main.map(e => e.component)).size, 5);
  assert.ok(!main.some(e => e.key === 'aeyes'));
});

test('构建产物不包含独立账号、旧版导航和登录页', async () => {
  for (const file of ['index', 'client']) {
    const code = await readFile(new URL(`./lib/${file}.js`, import.meta.url), 'utf8');
    assert.doesNotMatch(code, /\.login-shell\b|\.sidebar-brand\b|\.topbar-title\b/);
    assert.doesNotMatch(code, /AEYES_DATABASE_URL|from ["']pg["']/);
    assert.doesNotMatch(code, /aeyes\.token|Admin@12345|\/auth\/login|CREATE TABLE IF NOT EXISTS users/);
  }
});

test('DSH 原生工具可直接查询资产、拓扑、总览与审计', async t => {
  const path = await sandbox(t);
  const request = await mount(t, owner);
  assert.deepEqual(request.tools.map(tool => tool.name).sort(), [
    'aeyes_get_asset',
    'aeyes_list_assets',
    'aeyes_list_audit',
    'aeyes_list_relations',
    'aeyes_overview',
  ]);
  const call = (name, args = {}) =>
    request.tools.find(tool => tool.name === name).execute(args, { signal: new AbortController().signal });

  // 未访问任何 HTTP 接口前，工具调用也能惰性初始化 SQLite
  await assert.rejects(stat(path), { code: 'ENOENT' });
  const assets = JSON.parse(await call('aeyes_list_assets', { query: 'admin.example.com', limit: 2 }));
  assert.equal(assets.total, 1);
  assert.equal(assets.returned, 1);
  assert.equal(assets.assets[0].name, 'admin.example.com');
  assert.equal((await stat(path)).mode & 0o777, 0o600);

  const ips = JSON.parse(await call('aeyes_list_assets', { type: 'ip', limit: 2 }));
  assert.equal(ips.total, 4);
  assert.equal(ips.returned, 2);
  assert.ok(ips.assets.every(asset => asset.type === 'ip'));

  const detail = JSON.parse(await call('aeyes_get_asset', { id: assets.assets[0].id }));
  assert.equal(detail.id, assets.assets[0].id);
  assert.ok(Array.isArray(detail.tags));
  await assert.rejects(call('aeyes_get_asset', { id: 'missing-asset' }), /资产不存在/);

  const relations = JSON.parse(await call('aeyes_list_relations'));
  assert.ok(relations.total > 0);
  assert.ok(relations.relations.every(relation => relation.sourceName && relation.targetName));
  const sourceId = relations.relations[0].sourceId;
  const related = JSON.parse(await call('aeyes_list_relations', { assetId: sourceId, limit: 200 }));
  assert.ok(related.relations.every(relation => relation.sourceId === sourceId || relation.targetId === sourceId));

  const overview = JSON.parse(await call('aeyes_overview'));
  assert.equal(overview.totalAssets, 19);
  assert.equal(overview.assetsByType.ip, 4);
  assert.equal(overview.totalRelations, relations.total);

  const created = await request('/assets', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'tool-test.invalid', type: 'root-domain', cloud: 'unknown', status: 'online',
    }),
  });
  assert.equal(created.status, 201);
  const audit = JSON.parse(await call('aeyes_list_audit', { action: 'create', limit: 100 }));
  assert.ok(audit.entries.some(entry => entry.assetName === 'tool-test.invalid'));
});

test('未认证、非 owner 和已撤销的 Peer 均不能访问数据', async t => {
  const path = await sandbox(t);
  for (const [peer, expected] of [
    [undefined, 401],
    [{ ...owner, principal: { kind: 'guest' } }, 403],
    [{ ...owner, signal: AbortSignal.abort() }, 403],
  ]) {
    const request = await mount(t, peer);
    const response = await request('/assets', { headers: { authorization: 'Bearer invalid' } });
    assert.equal(response.status, expected);
    assert.equal((await request('/settings/fofa')).status, expected);
    assert.equal((await request('/settings/fofa', { method: 'DELETE' })).status, expected);
  }
  await assert.rejects(stat(path), { code: 'ENOENT' });
});

test('旧版 DSH 通过 connection.admit 验证身份后自动创建本地 SQLite', async t => {
  const path = await sandbox(t);
  const request = await mount(t, undefined, { peer: owner });
  assert.equal((await request('/assets')).status, 200);
  if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, 0o600);
});

test('并发首次访问共用数据库，沿用宿主身份记录审计，不建用户表', async t => {
  const path = await sandbox(t);
  const request = await mount(t, owner);
  const responses = await Promise.all(['/assets', '/relations', '/audit', '/accounts', '/scan/runs', '/vuln/tasks']
    .map(path => request(path)));
  for (const response of responses) assert.equal(response.status, 200);
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const names = db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name);
    assert.deepEqual(names.sort(), ['assets', 'audit', 'meta', 'relations', 'scan_runs', 'vuln_scan_tasks']);
  } finally {
    db.close();
  }
  assert.equal((await request('/auth/me')).status, 404);
  const response = await request('/assets', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'test.invalid', type: 'root-domain', cloud: 'unknown', status: 'online', actor: 'forged',
    }),
  });
  assert.equal(response.status, 201);
  const asset = await response.json();
  assert.equal((await request('/assets/' + asset.id, { method: 'DELETE' })).status, 200);
  const audit = await (await request('/audit')).json();
  assert.deepEqual(audit.filter(row => row.assetName === asset.name).map(row => row.actor),
    ['DSH owner', 'DSH owner']);
  const relations = await responses[1].json();
  const source = relations[0].sourceId;
  assert.equal((await request('/assets/' + source, { method: 'DELETE' })).status, 200);
  const remaining = await (await request('/relations')).json();
  assert.ok(!remaining.some(row => row.sourceId === source || row.targetId === source));
  const reset = await request('/reset', { method: 'POST' });
  assert.equal(reset.status, 200);
  assert.equal((await reset.json()).relations.length, relations.length);
});

const settingsPath = '/settings/fofa';
const writeSettings = (email, key) => ({
  method: 'PUT',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email, key }),
});

test('FOFA 凭证可在 DSH 中保存、轮换和清除，密钥不回显且不会写入 SQLite', async t => {
  const file = await sandbox(t);
  const env = { FOFA_EMAIL: process.env.FOFA_EMAIL, FOFA_KEY: process.env.FOFA_KEY };
  delete process.env.FOFA_EMAIL;
  delete process.env.FOFA_KEY;
  t.after(() => {
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const credentials = memoryCredentials();
  const request = await mount(t, owner, undefined, credentials);
  const email = 'aeyes@example.invalid';
  const key = 'only-in-dsh-test-key';
  const expected = { email, source: 'dsh', writable: true, hasEnvironment: false };
  assert.equal((await (await request(settingsPath)).json()).source, 'none');
  const saved = await request(settingsPath, writeSettings(email, key));
  assert.equal(saved.status, 200);
  assert.equal(saved.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await saved.json(), expected);
  assert.equal(credentials.records.get('aeyes/fofa').key, key);
  assert.deepEqual(await (await request(settingsPath)).json(), expected);
  await assert.rejects(stat(file), { code: 'ENOENT' });
  assert.equal((await (await request('/scan/status')).json()).configured, true);
  assert.equal((await (await request('/vuln/catalog')).json()).fofaConfigured, true);
  assert.equal((await request(settingsPath, writeSettings(email, 'rotated'))).status, 200);
  assert.equal(credentials.records.get('aeyes/fofa').key, 'rotated');
  process.env.FOFA_EMAIL = 'fallback@example.invalid';
  process.env.FOFA_KEY = 'environment-test-key';
  assert.deepEqual(await (await request(settingsPath)).json(), { ...expected, hasEnvironment: true });
  const cleared = await request(settingsPath, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(credentials.records.size, 0);
  assert.deepEqual(await cleared.json(), {
    email: process.env.FOFA_EMAIL, source: 'environment', writable: true, hasEnvironment: true,
  });
  delete process.env.FOFA_KEY;
  assert.equal((await (await request('/scan/status')).json()).configured, false);
});

test('FOFA 配置拒绝无效输入、跨站和只读写入，错误响应不包含密钥', async t => {
  const credentials = memoryCredentials();
  const request = await mount(t, owner, undefined, credentials);
  const email = 'owner@example.invalid';
  const key = 'mock-key-do-not-disclose';
  for (const input of [writeSettings('bad', key), writeSettings(email, ''), writeSettings(email, 'a b')]) {
    assert.equal((await request(settingsPath, input)).status, 400);
  }
  const crossSite = writeSettings(email, key);
  crossSite.headers['sec-fetch-site'] = 'cross-site';
  assert.equal((await request(settingsPath, crossSite)).status, 400);
  const invalid = writeSettings(email, key);
  invalid.body = '{' + key;
  const malformed = await request(settingsPath, invalid);
  assert.equal(malformed.status, 400);
  assert.ok(!(await malformed.text()).includes(key));
  credentials.modifyRecord = async () => { throw new Error(key); };
  const error = await request(settingsPath, writeSettings(email, key));
  assert.equal(error.status, 503);
  assert.ok(!(await error.text()).includes(key));
  credentials.describeRecord = async () => ({ writable: false });
  assert.equal((await request(settingsPath, writeSettings(email, key))).status, 409);
  assert.equal(credentials.records.size, 0);
});
