import { randomBytes } from 'node:crypto';
import { query, uid } from './db';
import type { SessionUser } from './auth';

/** 系统会话有效期，默认 12 小时，可通过 SESSION_TTL_SECONDS 调整 */
export const SESSION_TTL_SECONDS = Math.max(300, Number(process.env.SESSION_TTL_SECONDS ?? 12 * 60 * 60));

const AAD_REQUEST_TTL_MS = 10 * 60 * 1000;
const AAD_LOGIN_CODE_TTL_MS = 60 * 1000;

export interface SessionRecord {
  id: string;
  user: SessionUser;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
}

interface SessionRow {
  id: string;
  user_id: string;
  username: string;
  name: string;
  role: string;
  auth_provider: string;
  email: string | null;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
  revoked_at: string | null;
}

function rowToSession(row: SessionRow): SessionRecord {
  return {
    id: row.id,
    user: {
      id: row.user_id,
      username: row.username,
      name: row.name,
      role: row.role === 'admin' ? 'admin' : 'analyst',
      authProvider: row.auth_provider === 'aad' ? 'aad' : 'local',
      email: row.email ?? undefined,
    },
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    expiresAt: row.expires_at,
  };
}

export async function createSession(
  user: SessionUser,
  meta: { idp: 'local' | 'aad'; aadOid?: string; aadTid?: string },
): Promise<SessionRecord> {
  const now = new Date();
  const id = uid('sess');
  const expiresAt = new Date(now.getTime() + SESSION_TTL_SECONDS * 1000).toISOString();
  await query(
    `INSERT INTO sessions
       (id, user_id, username, name, role, auth_provider, email, aad_oid, aad_tid, created_at, last_seen_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      id,
      user.id,
      user.username,
      user.name,
      user.role,
      meta.idp,
      user.email ?? null,
      meta.aadOid ?? null,
      meta.aadTid ?? null,
      now.toISOString(),
      now.toISOString(),
      expiresAt,
    ],
  );
  return {
    id,
    user,
    createdAt: now.toISOString(),
    lastSeenAt: now.toISOString(),
    expiresAt,
  };
}

export async function getSession(id: string): Promise<SessionRecord | undefined> {
  if (!id) return undefined;
  const result = await query<SessionRow>('SELECT * FROM sessions WHERE id = $1', [id]);
  const row = result.rows[0];
  if (!row) return undefined;
  if (row.revoked_at) return undefined;
  if (new Date(row.expires_at).getTime() <= Date.now()) return undefined;

  // 每分钟最多刷新一次活跃时间，避免每个请求都写库
  if (Date.now() - new Date(row.last_seen_at).getTime() > 60_000) {
    const now = new Date().toISOString();
    await query('UPDATE sessions SET last_seen_at = $1 WHERE id = $2', [now, id]);
    row.last_seen_at = now;
  }
  return rowToSession(row);
}

export async function revokeSession(id: string): Promise<void> {
  await query('UPDATE sessions SET revoked_at = $1 WHERE id = $2 AND revoked_at IS NULL', [
    new Date().toISOString(),
    id,
  ]);
}

export async function revokeUserSessions(userId: string): Promise<number> {
  const result = await query(
    'UPDATE sessions SET revoked_at = $1 WHERE user_id = $2 AND revoked_at IS NULL',
    [new Date().toISOString(), userId],
  );
  return result.rowCount ?? 0;
}

export interface AadAuthRequest {
  state: string;
  nonce: string;
  codeVerifier: string;
  redirectUri: string;
}

function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export async function createAadAuthRequest(input: Omit<AadAuthRequest, 'state'>): Promise<AadAuthRequest> {
  const now = Date.now();
  await query('DELETE FROM aad_auth_requests WHERE expires_at <= $1', [new Date(now).toISOString()]);
  const request: AadAuthRequest = { state: randomToken(), ...input };
  await query(
    `INSERT INTO aad_auth_requests (state, nonce, code_verifier, redirect_uri, created_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      request.state,
      request.nonce,
      request.codeVerifier,
      request.redirectUri,
      new Date(now).toISOString(),
      new Date(now + AAD_REQUEST_TTL_MS).toISOString(),
    ],
  );
  return request;
}

export async function consumeAadAuthRequest(state: string): Promise<AadAuthRequest | undefined> {
  if (!state) return undefined;
  const result = await query<{
    state: string;
    nonce: string;
    code_verifier: string;
    redirect_uri: string;
    expires_at: string;
  }>('SELECT * FROM aad_auth_requests WHERE state = $1', [state]);
  const row = result.rows[0];
  if (!row) return undefined;
  await query('DELETE FROM aad_auth_requests WHERE state = $1', [state]);
  if (new Date(row.expires_at).getTime() <= Date.now()) return undefined;
  return {
    state: row.state,
    nonce: row.nonce,
    codeVerifier: row.code_verifier,
    redirectUri: row.redirect_uri,
  };
}

export interface AadLoginPayload extends SessionUser {
  aadOid: string;
  aadTid: string;
}

export async function createAadLoginCode(payload: AadLoginPayload): Promise<string> {
  const now = Date.now();
  await query('DELETE FROM aad_login_codes WHERE expires_at <= $1', [new Date(now).toISOString()]);
  const code = randomToken(24);
  await query(
    'INSERT INTO aad_login_codes (code, payload, created_at, expires_at) VALUES ($1, $2, $3, $4)',
    [code, JSON.stringify(payload), new Date(now).toISOString(), new Date(now + AAD_LOGIN_CODE_TTL_MS).toISOString()],
  );
  return code;
}

export async function consumeAadLoginCode(code: string): Promise<AadLoginPayload | undefined> {
  if (!code) return undefined;
  const result = await query<{ payload: string; expires_at: string }>(
    'SELECT * FROM aad_login_codes WHERE code = $1',
    [code],
  );
  const row = result.rows[0];
  if (!row) return undefined;
  await query('DELETE FROM aad_login_codes WHERE code = $1', [code]);
  if (new Date(row.expires_at).getTime() <= Date.now()) return undefined;
  try {
    return JSON.parse(row.payload) as AadLoginPayload;
  } catch {
    return undefined;
  }
}
