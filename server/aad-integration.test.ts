import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

process.env.PGHOST ??= '127.0.0.1';
process.env.PGPORT ??= '5432';
process.env.PGUSER ??= 'aeyes';
process.env.PGPASSWORD ??= 'aeyes';
process.env.PGDATABASE = process.env.TEST_PGDATABASE ?? 'aeyes_test_aad';
process.env.JWT_SECRET = 'aad-integration-test-secret';
process.env.AAD_ENABLED = 'true';
process.env.AAD_TENANT_ID = 'test-tenant';
process.env.AAD_CLIENT_ID = 'aeyes-test-client';
process.env.AAD_CLIENT_SECRET = 'test-secret';
process.env.AAD_SCOPES = 'openid profile email User.Read';
process.env.AAD_VALIDATE_ACCESS_TOKEN = 'true';
process.env.AAD_ACCESS_TOKEN_AUDIENCE = 'https://graph.microsoft.com';
process.env.AAD_ACCESS_TOKEN_ISSUER = 'https://sts.windows.net/tid-1/';
process.env.AAD_DEFAULT_ROLE = 'analyst';
process.env.AAD_ADMIN_ROLES = 'Aeyes.Admin';
process.env.AAD_AUTO_PROVISION = 'true';
process.env.AAD_COOKIE_SECURE = 'false';
process.env.AAD_POST_LOGOUT_REDIRECT_URI = 'https://app.example/';
process.env.AAD_CLOCK_TOLERANCE_SECONDS = '60';

type FetchResponse = Awaited<ReturnType<typeof fetch>>;

interface FakeProvider {
  server: Server;
  baseUrl: string;
  issuer: string;
  nonce: string;
  tokenNonce?: string;
  roles: string[];
  groups: string[];
  signIdToken: (claims: { nonce: string; roles: string[]; groups: string[] }) => Promise<string>;
  signAccessToken: () => Promise<string>;
}

let provider: FakeProvider;
let appServer: Server;
let appBase = '';

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('无法获取监听端口'));
        return;
      }
      resolve(address.port);
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

function responseCookies(res: FetchResponse): string[] {
  const headers = res.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof headers.getSetCookie === 'function') return headers.getSetCookie();
  const single = headers.get('set-cookie');
  return single ? [single] : [];
}

function cookiePair(cookies: string[], name: string): string | undefined {
  for (const cookie of cookies) {
    const pair = cookie.split(';')[0]?.trim();
    if (pair?.startsWith(`${name}=`)) return pair;
  }
  return undefined;
}

async function startProvider(): Promise<FakeProvider> {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'aad-test-key', alg: 'RS256', use: 'sig' };
  const state: FakeProvider = {
    server: createServer(),
    baseUrl: '',
    issuer: '',
    nonce: '',
    roles: ['Aeyes.Admin'],
    groups: [],
    signIdToken: async () => '',
    signAccessToken: async () => '',
  };

  state.signIdToken = async (claims) =>
    new SignJWT({
      oid: 'aad-user-001',
      tid: 'tid-1',
      name: 'AAD Test User',
      preferred_username: 'aad.user@example.com',
      ...claims,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'aad-test-key' })
      .setIssuer(state.issuer)
      .setAudience(process.env.AAD_CLIENT_ID ?? '')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(privateKey);

  state.signAccessToken = async () =>
    new SignJWT({ scp: 'User.Read' })
      .setProtectedHeader({ alg: 'RS256', kid: 'aad-test-key' })
      .setIssuer(process.env.AAD_ACCESS_TOKEN_ISSUER ?? '')
      .setAudience(process.env.AAD_ACCESS_TOKEN_AUDIENCE ?? '')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(privateKey);

  state.server.on('request', (req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', state.baseUrl);
      if (url.pathname === '/oidc/.well-known/openid-configuration') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            issuer: state.issuer,
            authorization_endpoint: `${state.issuer}/authorize`,
            token_endpoint: `${state.issuer}/token`,
            jwks_uri: `${state.issuer}/jwks`,
            end_session_endpoint: `${state.issuer}/logout`,
          }),
        );
        return;
      }
      if (url.pathname === '/oidc/jwks') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ keys: [jwk] }));
        return;
      }
      if (url.pathname === '/oidc/token') {
        let body = '';
        for await (const chunk of req) body += String(chunk);
        const idToken = await state.signIdToken({
          nonce: state.tokenNonce ?? state.nonce,
          roles: state.roles,
          groups: state.groups,
        });
        const accessToken = await state.signAccessToken();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            token_type: 'Bearer',
            expires_in: 3600,
            id_token: idToken,
            access_token: accessToken,
            echo: body.length,
          }),
        );
        return;
      }
      if (url.pathname === '/oidc/logout') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('logged out');
        return;
      }
      res.writeHead(404);
      res.end();
    })().catch((error) => {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: String(error) }));
    });
  });

  const port = await listen(state.server);
  state.baseUrl = `http://127.0.0.1:${port}`;
  state.issuer = `${state.baseUrl}/oidc`;
  return state;
}

async function startLogin(): Promise<{ state: string; stateCookie: string }> {
  const res = await fetch(`${appBase}/api/auth/aad/login`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  const location = res.headers.get('location');
  assert.ok(location, '应返回 Entra 授权地址');
  const url = new URL(location);
  const state = url.searchParams.get('state') ?? '';
  provider.nonce = url.searchParams.get('nonce') ?? '';
  const stateCookie = cookiePair(responseCookies(res), 'aeyes_aad_state');
  assert.ok(stateCookie, '应设置绑定浏览器的 state Cookie');
  return { state, stateCookie };
}

async function runCallback(state: string, stateCookie: string): Promise<FetchResponse> {
  return fetch(
    `${appBase}/api/auth/aad/callback?code=test-code&state=${encodeURIComponent(state)}`,
    { redirect: 'manual', headers: { Cookie: stateCookie } },
  );
}

function callbackError(res: FetchResponse): string {
  const location = res.headers.get('location') ?? '';
  const hash = new URL(location, appBase).hash;
  const queryIndex = hash.indexOf('?');
  if (queryIndex < 0) return '';
  return new URLSearchParams(hash.slice(queryIndex + 1)).get('aad_error') ?? '';
}

/** 测试前确保独立测试库存在，避免与 MCP 集成测试共用同一库互相污染 */
async function ensureTestDatabase(): Promise<void> {
  const { Client } = await import('pg');
  const database = process.env.PGDATABASE as string;
  const client = new Client({
    host: process.env.PGHOST,
    port: Number(process.env.PGPORT),
    user: process.env.PGUSER,
    password: process.env.PGPASSWORD,
    database: 'postgres',
  });
  await client.connect();
  try {
    const exists = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [database]);
    if ((exists.rowCount ?? 0) === 0) {
      await client.query(`CREATE DATABASE "${database.replace(/"/g, '""')}"`);
    }
  } finally {
    await client.end();
  }
}

test.before(async () => {
  await ensureTestDatabase();
  provider = await startProvider();
  process.env.AAD_AUTHORITY = provider.issuer;
  process.env.AAD_REDIRECT_URI = '';
  process.env.AAD_UI_BASE_URL = '';

  const { initDb } = await import('./db');
  await initDb();

  const express = (await import('express')).default;
  const { registerAadRoutes } = await import('./aad');
  const { requireAuth } = await import('./auth');

  const app = express();
  registerAadRoutes(app);
  app.use('/api', requireAuth);
  app.get('/api/auth/me', (req, res) => res.json({ user: req.user }));
  app.post('/api/auth/logout', async (req, res) => {
    const { revokeSession } = await import('./sessions');
    if (req.sessionId) await revokeSession(req.sessionId);
    res.json({ ok: true });
  });

  appServer = createServer(app);
  const port = await listen(appServer);
  appBase = `http://127.0.0.1:${port}`;
  process.env.AAD_REDIRECT_URI = `${appBase}/api/auth/aad/callback`;
  process.env.AAD_UI_BASE_URL = appBase;
});

test.after(async () => {
  if (appServer) await close(appServer);
  if (provider) await close(provider.server);
  const { closeDb } = await import('./db');
  await closeDb();
});

test('AAD 正常登录：回调校验、会话创建、单点登出', async () => {
  process.env.AAD_ALLOWED_GROUPS = '';
  provider.roles = ['Aeyes.Admin'];
  provider.groups = [];
  provider.tokenNonce = undefined;

  const { state, stateCookie } = await startLogin();
  const callback = await runCallback(state, stateCookie);
  assert.equal(callback.status, 302);
  assert.equal(callbackError(callback), '');
  const loginCookie = cookiePair(responseCookies(callback), 'aeyes_aad_code');
  assert.ok(loginCookie, '回调应设置一次性登录码 Cookie');

  const exchange = await fetch(`${appBase}/api/auth/aad/exchange`, {
    method: 'POST',
    headers: { Cookie: loginCookie },
  });
  assert.equal(exchange.status, 200);
  const payload = (await exchange.json()) as {
    token: string;
    user: { name: string; role: string; authProvider: string; email?: string };
  };
  assert.equal(payload.user.authProvider, 'aad');
  assert.equal(payload.user.role, 'admin');
  assert.equal(payload.user.email, 'aad.user@example.com');

  const me = await fetch(`${appBase}/api/auth/me`, {
    headers: { Authorization: `Bearer ${payload.token}` },
  });
  assert.equal(me.status, 200);
  const mePayload = (await me.json()) as { user: { username: string } };
  assert.equal(mePayload.user.username, 'aad.user@example.com');

  const logout = await fetch(`${appBase}/api/auth/logout`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${payload.token}` },
  });
  assert.equal(logout.status, 200);

  const afterLogout = await fetch(`${appBase}/api/auth/me`, {
    headers: { Authorization: `Bearer ${payload.token}` },
  });
  assert.equal(afterLogout.status, 401);
});

test('AAD 无效令牌：nonce 不匹配时拒绝回调', async () => {
  process.env.AAD_ALLOWED_GROUPS = '';
  provider.roles = [];
  provider.groups = [];
  provider.tokenNonce = 'replayed-nonce';

  const { state, stateCookie } = await startLogin();
  const callback = await runCallback(state, stateCookie);
  assert.equal(callback.status, 302);
  assert.equal(callbackError(callback), 'invalid_state');
  assert.equal(cookiePair(responseCookies(callback), 'aeyes_aad_code'), undefined);
});

test('AAD 权限不足：不在允许组内时拒绝登录', async () => {
  process.env.AAD_ALLOWED_GROUPS = 'allowed-group-id';
  provider.roles = [];
  provider.groups = ['other-group-id'];
  provider.tokenNonce = undefined;

  const { state, stateCookie } = await startLogin();
  const callback = await runCallback(state, stateCookie);
  assert.equal(callback.status, 302);
  assert.equal(callbackError(callback), 'permission_denied');
  assert.equal(cookiePair(responseCookies(callback), 'aeyes_aad_code'), undefined);
});
