import type { RequestHandler } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { findUserByUsername, readMeta, writeMeta } from './db';
import { getSession, SESSION_TTL_SECONDS } from './sessions';

export interface SessionUser {
  id: string;
  username: string;
  name: string;
  role: 'admin' | 'analyst';
  authProvider?: 'local' | 'aad';
  email?: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: SessionUser;
      sessionId?: string;
    }
  }
}

const TOKEN_TTL_SECONDS = SESSION_TTL_SECONDS;

let cachedSecret: string | undefined;
let secretLoading: Promise<string> | undefined;

async function loadJwtSecret(): Promise<string> {
  const stored = await readMeta<string>('jwt_secret');
  if (stored) return stored;
  const secret = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  await writeMeta('jwt_secret', secret);
  return secret;
}

async function jwtSecret(): Promise<string> {
  if (cachedSecret) return cachedSecret;
  if (!secretLoading) {
    secretLoading = loadJwtSecret()
      .then((secret) => {
        cachedSecret = secret;
        return secret;
      })
      .finally(() => {
        secretLoading = undefined;
      });
  }
  return secretLoading;
}

export async function issueToken(
  user: SessionUser,
  sessionId: string,
): Promise<{ token: string; expiresIn: number }> {
  const token = jwt.sign(
    {
      sub: user.id,
      username: user.username,
      name: user.name,
      role: user.role,
      sid: sessionId,
      idp: user.authProvider ?? 'local',
    },
    await jwtSecret(),
    { expiresIn: TOKEN_TTL_SECONDS },
  );
  return { token, expiresIn: TOKEN_TTL_SECONDS };
}

export async function verifyCredentials(username: string, password: string): Promise<SessionUser | null> {
  const record = await findUserByUsername(username.trim());
  if (!record) return null;
  if (record.authProvider !== 'local' || !record.passwordHash) return null;
  if (!bcrypt.compareSync(password, record.passwordHash)) return null;
  return {
    id: record.id,
    username: record.username,
    name: record.name,
    role: record.role,
    authProvider: 'local',
    email: record.email,
  };
}

export const requireAuth: RequestHandler = async (req, res, next) => {
  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) {
    res.status(401).json({ error: '未登录或登录已过期' });
    return;
  }
  try {
    const payload = jwt.verify(token, await jwtSecret()) as jwt.JwtPayload & { sid?: string };
    const sessionId = String(payload.sid ?? '');
    const session = await getSession(sessionId);
    if (!session) {
      res.status(401).json({ error: '会话已失效，请重新登录' });
      return;
    }
    req.user = session.user;
    req.sessionId = session.id;
    next();
  } catch {
    res.status(401).json({ error: '登录凭证无效或已过期' });
  }
};

export const requireAdmin: RequestHandler = (req, res, next) => {
  if (req.user?.role !== 'admin') {
    res.status(403).json({ error: '需要管理员权限' });
    return;
  }
  next();
};

// 简单登录失败限流：同一 IP + 用户名，15 分钟内最多 5 次失败
const attempts = new Map<string, { count: number; resetAt: number }>();
const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 5;

export function checkLoginAllowed(key: string): boolean {
  const record = attempts.get(key);
  if (!record) return true;
  if (Date.now() > record.resetAt) {
    attempts.delete(key);
    return true;
  }
  return record.count < MAX_ATTEMPTS;
}

export function recordLoginFailure(key: string): void {
  const record = attempts.get(key);
  if (!record || Date.now() > record.resetAt) {
    attempts.set(key, { count: 1, resetAt: Date.now() + WINDOW_MS });
    return;
  }
  record.count += 1;
}

export function clearLoginFailures(key: string): void {
  attempts.delete(key);
}
