import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  api,
  clearToken,
  getToken,
  setToken,
  TOKEN_KEY,
  type SessionUser,
} from '../api/client';

interface AuthContextValue {
  user: SessionUser | null;
  loading: boolean;
  login: (username: string, password: string) => Promise<void>;
  acceptToken: (token: string, user: SessionUser) => void;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    if (!getToken()) {
      setLoading(false);
      return;
    }
    api
      .me()
      .then((result) => {
        if (active) setUser(result.user);
      })
      .catch(() => {
        if (active) {
          clearToken();
          setUser(null);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const handler = () => setUser(null);
    window.addEventListener('auth:unauthorized', handler);
    return () => window.removeEventListener('auth:unauthorized', handler);
  }, []);

  // 多标签页会话联动：任一标签退出登录后，其余标签同步失效
  useEffect(() => {
    const handler = (event: StorageEvent) => {
      if (event.key === TOKEN_KEY && !event.newValue) setUser(null);
    };
    window.addEventListener('storage', handler);
    return () => window.removeEventListener('storage', handler);
  }, []);

  const login = useCallback(async (username: string, password: string) => {
    const result = await api.login(username, password);
    setToken(result.token);
    setUser(result.user);
  }, []);

  const acceptToken = useCallback((token: string, sessionUser: SessionUser) => {
    setToken(token);
    setUser(sessionUser);
  }, []);

  const logout = useCallback(async () => {
    let logoutUrl: string | undefined;
    try {
      const result = await api.logout();
      logoutUrl = result.logoutUrl;
    } catch {
      // 即使服务端会话已失效，也必须清理本地登录态
    } finally {
      clearToken();
      setUser(null);
    }
    if (logoutUrl) window.location.assign(logoutUrl);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ user, loading, login, acceptToken, logout }),
    [user, loading, login, acceptToken, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
