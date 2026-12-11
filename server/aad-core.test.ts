import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import {
  AadTokenError,
  hasGroupOverage,
  readAadIdentity,
  resolveAadRole,
  verifyAadTokens,
  type AadRoleMapping,
} from './aad-core';

const ISSUER = 'https://login.microsoftonline.com/test-tenant/v2.0';
const AUDIENCE = 'aeyes-client-id';
const NONCE = 'test-nonce';
const KID = 'aad-test-key';
const ACCESS_ISSUER = 'https://sts.windows.net/test-tid/';
const ACCESS_AUDIENCE = 'https://graph.microsoft.com';

type SigningKey = Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];

interface TestKeys {
  privateKey: SigningKey;
  jwks: ReturnType<typeof createLocalJWKSet>;
}

async function createKeys(): Promise<TestKeys> {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: KID, alg: 'RS256', use: 'sig' };
  return { privateKey, jwks: createLocalJWKSet({ keys: [jwk] }) };
}

interface TokenOverrides {
  issuer?: string;
  audience?: string;
  nonce?: string;
  expiresIn?: string;
  claims?: Record<string, unknown>;
  key?: SigningKey;
}

async function signIdToken(keys: TestKeys, overrides: TokenOverrides = {}): Promise<string> {
  return new SignJWT({
    oid: 'aad-oid-001',
    tid: 'test-tid',
    name: 'Alice Zhang',
    preferred_username: 'alice@example.com',
    nonce: overrides.nonce ?? NONCE,
    ...overrides.claims,
  })
    .setProtectedHeader({ alg: 'RS256', kid: KID })
    .setIssuer(overrides.issuer ?? ISSUER)
    .setAudience(overrides.audience ?? AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(overrides.expiresIn ?? '5m')
    .sign(overrides.key ?? keys.privateKey);
}

async function signAccessToken(keys: TestKeys, overrides: TokenOverrides = {}): Promise<string> {
  return new SignJWT({ scp: 'User.Read', ...overrides.claims })
    .setProtectedHeader({ alg: 'RS256', kid: KID })
    .setIssuer(overrides.issuer ?? ACCESS_ISSUER)
    .setAudience(overrides.audience ?? ACCESS_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(overrides.expiresIn ?? '5m')
    .sign(overrides.key ?? keys.privateKey);
}

function options(keys: TestKeys) {
  return {
    issuer: ISSUER,
    audience: AUDIENCE,
    nonce: NONCE,
    jwks: keys.jwks,
    clockToleranceSec: 0,
    validateAccessToken: true,
    accessTokenAudience: ACCESS_AUDIENCE,
    accessTokenIssuer: ACCESS_ISSUER,
  };
}

const ROLE_MAPPING: AadRoleMapping = {
  adminRoles: ['Aeyes.Admin'],
  analystRoles: ['Aeyes.Analyst'],
  adminGroups: ['group-admin'],
  analystGroups: ['group-analyst'],
  allowedGroups: [],
  defaultRole: 'analyst',
};

test('正常登录：有效 ID Token 与 Access Token 通过校验并映射为管理员', async () => {
  const keys = await createKeys();
  const idToken = await signIdToken(keys, { claims: { roles: ['Aeyes.Admin'] } });
  const accessToken = await signAccessToken(keys);

  const result = await verifyAadTokens(idToken, accessToken, options(keys));
  const identity = readAadIdentity(result.idClaims);

  assert.equal(identity.oid, 'aad-oid-001');
  assert.equal(identity.username, 'alice@example.com');
  assert.equal(identity.name, 'Alice Zhang');
  assert.equal(resolveAadRole(result.idClaims, ROLE_MAPPING), 'admin');
  assert.ok(result.accessClaims);
});

test('无效令牌：过期 ID Token 被拒绝', async () => {
  const keys = await createKeys();
  const idToken = await signIdToken(keys, { expiresIn: '-1m' });
  const accessToken = await signAccessToken(keys);
  await assert.rejects(
    () => verifyAadTokens(idToken, accessToken, options(keys)),
    (error: unknown) => error instanceof AadTokenError && error.code === 'id_token_invalid',
  );
});

test('无效令牌：受众不匹配的 ID Token 被拒绝', async () => {
  const keys = await createKeys();
  const idToken = await signIdToken(keys, { audience: 'another-client' });
  const accessToken = await signAccessToken(keys);
  await assert.rejects(
    () => verifyAadTokens(idToken, accessToken, options(keys)),
    (error: unknown) => error instanceof AadTokenError && error.code === 'id_token_invalid',
  );
});

test('无效令牌：签名密钥不匹配被拒绝', async () => {
  const keys = await createKeys();
  const attacker = await createKeys();
  const idToken = await signIdToken(keys, { key: attacker.privateKey });
  const accessToken = await signAccessToken(keys);
  await assert.rejects(
    () => verifyAadTokens(idToken, accessToken, options(keys)),
    (error: unknown) => error instanceof AadTokenError && error.code === 'id_token_invalid',
  );
});

test('无效令牌：nonce 不匹配被拒绝', async () => {
  const keys = await createKeys();
  const idToken = await signIdToken(keys, { nonce: 'replayed-nonce' });
  const accessToken = await signAccessToken(keys);
  await assert.rejects(
    () => verifyAadTokens(idToken, accessToken, options(keys)),
    (error: unknown) => error instanceof AadTokenError && error.code === 'nonce_mismatch',
  );
});

test('无效令牌：Access Token 受众不匹配被拒绝', async () => {
  const keys = await createKeys();
  const idToken = await signIdToken(keys);
  const accessToken = await signAccessToken(keys, { audience: 'https://management.azure.com' });
  await assert.rejects(
    () => verifyAadTokens(idToken, accessToken, options(keys)),
    (error: unknown) => error instanceof AadTokenError && error.code === 'access_token_invalid',
  );
});

test('权限不足：不在允许组内的用户被拒绝', async () => {
  const keys = await createKeys();
  const idToken = await signIdToken(keys, { claims: { groups: ['group-other'] } });
  const result = await verifyAadTokens(idToken, await signAccessToken(keys), options(keys));
  const mapping: AadRoleMapping = { ...ROLE_MAPPING, allowedGroups: ['group-allowed'] };

  assert.equal(resolveAadRole(result.idClaims, mapping), null);
});

test('权限不足：默认角色为 none 且未命中规则时被拒绝', async () => {
  const keys = await createKeys();
  const idToken = await signIdToken(keys);
  const result = await verifyAadTokens(idToken, await signAccessToken(keys), options(keys));

  assert.equal(resolveAadRole(result.idClaims, { ...ROLE_MAPPING, defaultRole: 'none' }), null);
  assert.equal(resolveAadRole(result.idClaims, ROLE_MAPPING), 'analyst');
});

test('角色映射：支持安全组映射为管理员/分析员', async () => {
  const keys = await createKeys();
  const adminToken = await signIdToken(keys, { claims: { groups: ['group-admin'] } });
  const analystToken = await signIdToken(keys, { claims: { groups: ['group-analyst'] } });

  const admin = await verifyAadTokens(adminToken, await signAccessToken(keys), options(keys));
  const analyst = await verifyAadTokens(analystToken, await signAccessToken(keys), options(keys));

  assert.equal(resolveAadRole(admin.idClaims, ROLE_MAPPING), 'admin');
  assert.equal(resolveAadRole(analyst.idClaims, ROLE_MAPPING), 'analyst');
});

test('组声明超限可被识别', () => {
  assert.equal(hasGroupOverage({ _claim_names: { groups: 'src1' } }), true);
  assert.equal(hasGroupOverage({ groups: ['group-admin'] }), false);
});
