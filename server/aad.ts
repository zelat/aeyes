import { createHash, randomBytes } from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { createRemoteJWKSet } from 'jose';
import {
  AadTokenError,
  hasGroupOverage,
  readAadIdentity,
  resolveAadRole,
  verifyAadTokens,
  type AadRoleMapping,
  type AadClaims,
} from './aad-core';
import { addAudit, findExternalUser, upsertExternalUser } from './db';
import { issueToken, type SessionUser } from './auth';
import {
  consumeAadAuthRequest,
  consumeAadLoginCode,
  createAadAuthRequest,
  createAadLoginCode,
  createSession,
} from './sessions';

export interface AadConfig extends AadRoleMapping {
  enabled: boolean;
  configured: boolean;
  tenantId: string;
  clientId: string;
  clientSecret: string;
  authority: string;
  scopes: string[];
  redirectUri: string;
  postLogoutRedirectUri: string;
  validateAccessToken: boolean;
  accessTokenAudience: string;
  accessTokenIssuer?: string;
  clockToleranceSec: number;
  autoProvision: boolean;
  prompt?: string;
  uiBaseUrl: string;
  cookieSecure: boolean;
}

interface OidcDiscovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  end_session_endpoint?: string;
}

interface TokenResponse {
  id_token?: string;
  access_token?: string;
  token_type?: string;
  expires_in?: number;
}

const LOGIN_COOKIE = 'aeyes_aad_code';
const STATE_COOKIE = 'aeyes_aad_state';
const discoveryCache = new Map<string, { value: OidcDiscovery; expiresAt: number }>();
const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function splitList(value: string | undefined, fallback: string[] = []): string[] {
  if (!value) return fallback;
  return value
    .split(/[,;\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function envBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

export function getAadConfig(): AadConfig {
  const tenantId = (process.env.AAD_TENANT_ID ?? '').trim();
  const clientId = (process.env.AAD_CLIENT_ID ?? '').trim();
  const authority = (
    process.env.AAD_AUTHORITY?.trim() ||
    (tenantId ? `https://login.microsoftonline.com/${tenantId}/v2.0` : '')
  ).replace(/\/+$/, '');

  const adminRoles = splitList(process.env.AAD_ADMIN_ROLES);
  const analystRoles = splitList(process.env.AAD_ANALYST_ROLES);
  const adminGroups = splitList(process.env.AAD_ADMIN_GROUPS);
  const analystGroups = splitList(process.env.AAD_ANALYST_GROUPS);
  const defaultRole = (process.env.AAD_DEFAULT_ROLE ?? 'analyst').trim().toLowerCase();
  const enabled = envBool(process.env.AAD_ENABLED, false);

  return {
    enabled,
    configured: Boolean(tenantId && clientId && authority),
    tenantId,
    clientId,
    clientSecret: process.env.AAD_CLIENT_SECRET ?? '',
    authority,
    scopes: splitList(process.env.AAD_SCOPES, ['openid', 'profile', 'email', 'User.Read']),
    redirectUri: process.env.AAD_REDIRECT_URI?.trim() ?? '',
    postLogoutRedirectUri: process.env.AAD_POST_LOGOUT_REDIRECT_URI?.trim() ?? '',
    adminRoles,
    analystRoles,
    adminGroups,
    analystGroups,
    allowedGroups: splitList(process.env.AAD_ALLOWED_GROUPS),
    defaultRole: defaultRole === 'admin' || defaultRole === 'analyst' || defaultRole === 'none' ? defaultRole : 'analyst',
    validateAccessToken: envBool(process.env.AAD_VALIDATE_ACCESS_TOKEN, true),
    accessTokenAudience: process.env.AAD_ACCESS_TOKEN_AUDIENCE?.trim() || 'https://graph.microsoft.com',
    accessTokenIssuer: process.env.AAD_ACCESS_TOKEN_ISSUER?.trim() || undefined,
    clockToleranceSec: Math.max(0, Number(process.env.AAD_CLOCK_TOLERANCE_SECONDS ?? 60)),
    autoProvision: envBool(process.env.AAD_AUTO_PROVISION, true),
    prompt: process.env.AAD_PROMPT?.trim() || undefined,
    uiBaseUrl: process.env.AAD_UI_BASE_URL?.trim().replace(/\/+$/, '') ?? '',
    cookieSecure: envBool(process.env.AAD_COOKIE_SECURE, process.env.HTTPS !== 'false'),
  };
}

async function getDiscovery(config: AadConfig): Promise<OidcDiscovery> {
  const cached = discoveryCache.get(config.authority);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const url = `${config.authority}/.well-known/openid-configuration`;
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) {
    throw new AadTokenError('discovery_failed', `无法获取 OIDC 元数据（HTTP ${response.status}）`);
  }
  const data = (await response.json()) as Partial<OidcDiscovery>;
  if (!data.issuer || !data.authorization_endpoint || !data.token_endpoint || !data.jwks_uri) {
    throw new AadTokenError('discovery_invalid', 'OIDC 元数据缺少必要字段');
  }
  const discovery: OidcDiscovery = {
    issuer: data.issuer,
    authorization_endpoint: data.authorization_endpoint,
    token_endpoint: data.token_endpoint,
    jwks_uri: data.jwks_uri,
    end_session_endpoint: data.end_session_endpoint,
  };
  discoveryCache.set(config.authority, { value: discovery, expiresAt: Date.now() + 60 * 60 * 1000 });
  return discovery;
}

function getJwks(jwksUri: string): ReturnType<typeof createRemoteJWKSet> {
  let jwks = jwksCache.get(jwksUri);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(jwksUri), { cacheMaxAge: 10 * 60 * 1000, cooldownDuration: 30_000 });
    jwksCache.set(jwksUri, jwks);
  }
  return jwks;
}

function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

function baseUrl(req: Request, config: AadConfig): string {
  if (config.uiBaseUrl) return config.uiBaseUrl;
  return `${req.protocol}://${req.get('host') ?? '127.0.0.1'}`;
}

function redirectUriFor(req: Request, config: AadConfig): string {
  return config.redirectUri || `${baseUrl(req, config)}/api/auth/aad/callback`;
}

function redirectError(res: Response, code: string): void {
  res.redirect(302, `/#/login?aad_error=${encodeURIComponent(code)}`);
}

function mapTokenError(error: AadTokenError): string {
  if (error.code === 'nonce_mismatch' || error.code === 'nonce_missing') return 'invalid_state';
  if (error.code === 'access_token_invalid' || error.code === 'access_token_missing') return 'invalid_access_token';
  if (error.code.startsWith('id_token') || error.code === 'azp_mismatch' || error.code === 'subject_missing') {
    return 'invalid_token';
  }
  if (error.code === 'discovery_failed' || error.code === 'discovery_invalid') return 'provider_unavailable';
  return 'auth_failed';
}

function readCookie(req: Request, name: string): string {
  const header = req.headers.cookie ?? '';
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return '';
}

function setLoginCookie(res: Response, value: string, secure: boolean): void {
  const parts = [`${LOGIN_COOKIE}=${encodeURIComponent(value)}`, 'Path=/api/auth/aad', 'HttpOnly', 'SameSite=Lax', 'Max-Age=60'];
  if (secure) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

function clearLoginCookie(res: Response, secure: boolean): void {
  const parts = [`${LOGIN_COOKIE}=`, 'Path=/api/auth/aad', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (secure) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

function setStateCookie(res: Response, state: string, secure: boolean): void {
  const parts = [`${STATE_COOKIE}=${encodeURIComponent(state)}`, 'Path=/api/auth/aad', 'HttpOnly', 'SameSite=Lax', 'Max-Age=600'];
  if (secure) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

function clearStateCookie(res: Response, secure: boolean): void {
  const parts = [`${STATE_COOKIE}=`, 'Path=/api/auth/aad', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (secure) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

async function exchangeCode(config: AadConfig, code: string, request: { codeVerifier: string; redirectUri: string }) {
  const discovery = await getDiscovery(config);
  const body = new URLSearchParams({
    client_id: config.clientId,
    grant_type: 'authorization_code',
    code,
    redirect_uri: request.redirectUri,
    code_verifier: request.codeVerifier,
    scope: config.scopes.join(' '),
  });
  if (config.clientSecret) body.set('client_secret', config.clientSecret);

  const response = await fetch(discovery.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await response.json().catch(() => null)) as (TokenResponse & { error?: string; error_description?: string }) | null;
  if (!response.ok || !data?.id_token) {
    const detail = data?.error_description || data?.error || `HTTP ${response.status}`;
    throw new AadTokenError('token_exchange_failed', `授权码换取令牌失败：${detail}`);
  }
  return { discovery, tokens: data };
}

function roleMapping(config: AadConfig): AadRoleMapping {
  return {
    adminRoles: config.adminRoles,
    analystRoles: config.analystRoles,
    adminGroups: config.adminGroups,
    analystGroups: config.analystGroups,
    allowedGroups: config.allowedGroups,
    defaultRole: config.defaultRole,
  };
}

async function ensureUser(
  config: AadConfig,
  identity: ReturnType<typeof readAadIdentity>,
  role: 'admin' | 'analyst',
): Promise<SessionUser | undefined> {
  if (config.autoProvision) {
    const record = await upsertExternalUser({
      provider: 'aad',
      externalId: identity.oid,
      username: identity.username,
      name: identity.name,
      email: identity.email,
      role,
    });
    return {
      id: record.id,
      username: record.username,
      name: record.name,
      role,
      authProvider: 'aad',
      email: record.email,
    };
  }

  const record = await findExternalUser('aad', identity.oid);
  if (!record) return undefined;
  return {
    id: record.id,
    username: record.username,
    name: identity.name,
    role,
    authProvider: 'aad',
    email: identity.email ?? record.email,
  };
}

export function registerAadRoutes(app: Express): void {
  app.get('/api/auth/providers', (_req, res) => {
    const config = getAadConfig();
    res.json({
      local: true,
      aad: {
        enabled: config.enabled,
        configured: config.configured,
        label: 'Microsoft Entra ID',
      },
    });
  });

  app.get('/api/auth/aad/login', async (req, res) => {
    const config = getAadConfig();
    if (!config.enabled) {
      res.status(404).json({ error: 'AAD 登录未启用' });
      return;
    }
    if (!config.configured) {
      redirectError(res, 'not_configured');
      return;
    }

    try {
      const discovery = await getDiscovery(config);
      const redirectUri = redirectUriFor(req, config);
      const nonce = randomToken(24);
      const codeVerifier = randomToken(32);
      const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
      const authRequest = await createAadAuthRequest({ nonce, codeVerifier, redirectUri });
      setStateCookie(res, authRequest.state, config.cookieSecure);

      const url = new URL(discovery.authorization_endpoint);
      url.searchParams.set('client_id', config.clientId);
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('redirect_uri', redirectUri);
      url.searchParams.set('response_mode', 'query');
      url.searchParams.set('scope', config.scopes.join(' '));
      url.searchParams.set('state', authRequest.state);
      url.searchParams.set('nonce', nonce);
      url.searchParams.set('code_challenge', codeChallenge);
      url.searchParams.set('code_challenge_method', 'S256');
      if (config.prompt) url.searchParams.set('prompt', config.prompt);

      res.redirect(302, url.toString());
    } catch (error) {
      console.error('[aad] 发起登录失败：', error);
      redirectError(res, error instanceof AadTokenError ? mapTokenError(error) : 'provider_unavailable');
    }
  });

  app.get('/api/auth/aad/callback', async (req, res) => {
    const config = getAadConfig();
    if (!config.enabled) {
      redirectError(res, 'not_enabled');
      return;
    }

    const oauthError = String(req.query.error ?? '');
    if (oauthError) {
      redirectError(res, oauthError === 'access_denied' ? 'access_denied' : 'authorization_failed');
      return;
    }

    const state = String(req.query.state ?? '');
    const code = String(req.query.code ?? '');
    const stateCookie = readCookie(req, STATE_COOKIE);
    clearStateCookie(res, config.cookieSecure);
    if (!state || state !== stateCookie) {
      redirectError(res, 'invalid_state');
      return;
    }
    const authRequest = await consumeAadAuthRequest(state);
    if (!authRequest) {
      redirectError(res, 'invalid_state');
      return;
    }
    if (!code) {
      redirectError(res, 'authorization_failed');
      return;
    }

    try {
      const { discovery, tokens } = await exchangeCode(config, code, authRequest);
      const verified = await verifyAadTokens(String(tokens.id_token), tokens.access_token, {
        issuer: discovery.issuer,
        audience: config.clientId,
        nonce: authRequest.nonce,
        jwks: getJwks(discovery.jwks_uri),
        clockToleranceSec: config.clockToleranceSec,
        validateAccessToken: config.validateAccessToken,
        accessTokenAudience: config.accessTokenAudience,
        accessTokenIssuer: config.accessTokenIssuer,
      });

      if (hasGroupOverage(verified.idClaims)) {
        console.warn('[aad] 用户组声明超限，请通过应用角色或 Graph 查询完成授权映射');
      }

      const claims = verified.idClaims as AadClaims;
      const role = resolveAadRole(claims, roleMapping(config));
      if (!role) {
        console.warn(`[aad] 用户 ${claims.oid ?? claims.sub} 未满足访问策略，拒绝登录`);
        redirectError(res, 'permission_denied');
        return;
      }

      const identity = readAadIdentity(claims);
      const user = await ensureUser(config, identity, role);
      if (!user) {
        redirectError(res, 'user_not_provisioned');
        return;
      }

      const loginCode = await createAadLoginCode({
        ...user,
        aadOid: identity.oid,
        aadTid: identity.tid,
      });
      setLoginCookie(res, loginCode, config.cookieSecure);
      res.redirect(302, `${config.uiBaseUrl || ''}/#/login?aad=1`);
    } catch (error) {
      console.error('[aad] 回调处理失败：', error);
      redirectError(res, error instanceof AadTokenError ? mapTokenError(error) : 'auth_failed');
    }
  });

  app.post('/api/auth/aad/exchange', async (req, res, next) => {
    const config = getAadConfig();
    if (!config.enabled) {
      res.status(404).json({ error: 'AAD 登录未启用' });
      return;
    }

    try {
      const payload = await consumeAadLoginCode(readCookie(req, LOGIN_COOKIE));
      clearLoginCookie(res, config.cookieSecure);
      if (!payload) {
        res.status(401).json({ error: '登录状态已失效，请重新登录' });
        return;
      }

      const user: SessionUser = {
        id: payload.id,
        username: payload.username,
        name: payload.name,
        role: payload.role,
        authProvider: 'aad',
        email: payload.email,
      };
      const session = await createSession(user, {
        idp: 'aad',
        aadOid: payload.aadOid,
        aadTid: payload.aadTid,
      });
      const { token, expiresIn } = await issueToken(user, session.id);
      await addAudit({
        action: 'login',
        assetName: user.name,
        assetType: 'relation',
        detail: `Microsoft Entra ID 账号 ${user.email ?? user.username} 登录暴露面控制台`,
        actor: user.name,
      });
      res.json({ token, expiresIn, user });
    } catch (error) {
      next(error);
    }
  });
}

/** 构造 AAD 单点登出地址；未配置 post logout 回调时返回 undefined，仅执行本地会话注销 */
export async function buildAadLogoutUrl(): Promise<string | undefined> {
  const config = getAadConfig();
  if (!config.enabled || !config.postLogoutRedirectUri) return undefined;

  let endpoint = config.authority.endsWith('/v2.0')
    ? config.authority.replace(/\/v2\.0$/, '/oauth2/v2.0/logout')
    : `${config.authority}/oauth2/v2.0/logout`;
  try {
    const discovery = await getDiscovery(config);
    endpoint = discovery.end_session_endpoint || endpoint;
  } catch (error) {
    console.warn('[aad] 获取登出端点失败，使用默认地址：', error);
  }

  const url = new URL(endpoint);
  url.searchParams.set('post_logout_redirect_uri', config.postLogoutRedirectUri);
  return url.toString();
}
