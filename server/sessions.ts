import { randomBytes } from 'node:crypto';
import { db, uid } from './db';
import type { SessionUser } from './auth';

/** 系统会话有效期，默认 12 小时，可通过 SESSION_TTL_SECONDS 调整 */
export const SESSION_TTL_SECONDS = Math.max(300, Number(process.env.SESSION_TTL_SECONDS ?? 12 * 60 * 60));

const AAD_REQUEST_TTL_MS = 10 * 60 * 1000;
const AAD_LOGIN_CODE_TTL_MS = 60 * 1000;

db.exec(`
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

  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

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
`);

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

export function createSession(
  user: SessionUser,
  meta: { idp: 'local' | 'aad'; aadOid?: string; aadTid?: string },
): SessionRecord {
  const now = new Date();
  const id = uid('sess');
  const expiresAt = new Date(now.getTime() + SESSION_TTL_SECONDS * 1000).toISOString();
  db.prepare(
    `INSERT INTO sessions
       (id, user_id, username, name, role, auth_provider, email, aad_oid, aad_tid, created_at, last_seen_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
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
  );
  return {
    id,
    user,
    createdAt: now.toISOString(),
    lastSeenAt: now.toISOString(),
    expiresAt,
  };
}

export function getSession(id: string): SessionRecord | undefined {
  if (!id) return undefined;
  const row = db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as unknown as SessionRow | undefined;
  if (!row) return undefined;
  if (row.revoked_at) return undefined;
  if (new Date(row.expires_at).getTime() <= Date.now()) return undefined;

  // 每分钟最多刷新一次活跃时间，避免每个请求都写库
  if (Date.now() - new Date(row.last_seen_at).getTime() > 60_000) {
    const now = new Date().toISOString();
    db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(now, id);
    row.last_seen_at = now;
  }
  return rowToSession(row);
}

export function revokeSession(id: string): void {
  db.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(
    new Date().toISOString(),
    id,
  );
}

export function revokeUserSessions(userId: string): number {
  const result = db
    .prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
    .run(new Date().toISOString(), userId);
  return Number(result.changes);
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

export function createAadAuthRequest(input: Omit<AadAuthRequest, 'state'>): AadAuthRequest {
  const now = Date.now();
  db.prepare("DELETE FROM aad_auth_requests WHERE expires_at <= ?").run(new Date(now).toISOString());
  const request: AadAuthRequest = { state: randomToken(), ...input };
  db.prepare(
    `INSERT INTO aad_auth_requests (state, nonce, code_verifier, redirect_uri, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    request.state,
    request.nonce,
    request.codeVerifier,
    request.redirectUri,
    new Date(now).toISOString(),
    new Date(now + AAD_REQUEST_TTL_MS).toISOString(),
  );
  return request;
}

export function consumeAadAuthRequest(state: string): AadAuthRequest | undefined {
  if (!state) return undefined;
  const row = db.prepare('SELECT * FROM aad_auth_requests WHERE state = ?').get(state) as unknown as
    | {
        state: string;
        nonce: string;
        code_verifier: string;
        redirect_uri: string;
        expires_at: string;
      }
    | undefined;
  if (!row) return undefined;
  db.prepare('DELETE FROM aad_auth_requests WHERE state = ?').run(state);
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

export function createAadLoginCode(payload: AadLoginPayload): string {
  const now = Date.now();
  db.prepare("DELETE FROM aad_login_codes WHERE expires_at <= ?").run(new Date(now).toISOString());
  const code = randomToken(24);
  db.prepare(
    'INSERT INTO aad_login_codes (code, payload, created_at, expires_at) VALUES (?, ?, ?, ?)',
  ).run(
    code,
    JSON.stringify(payload),
    new Date(now).toISOString(),
    new Date(now + AAD_LOGIN_CODE_TTL_MS).toISOString(),
  );
  return code;
}

export function consumeAadLoginCode(code: string): AadLoginPayload | undefined {
  if (!code) return undefined;
  const row = db.prepare('SELECT * FROM aad_login_codes WHERE code = ?').get(code) as unknown as
    | { payload: string; expires_at: string }
    | undefined;
  if (!row) return undefined;
  db.prepare('DELETE FROM aad_login_codes WHERE code = ?').run(code);
  if (new Date(row.expires_at).getTime() <= Date.now()) return undefined;
  try {
    return JSON.parse(row.payload) as AadLoginPayload;
  } catch {
    return undefined;
  }
}
