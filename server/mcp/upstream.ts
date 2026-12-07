import { readFileSync } from 'node:fs';
import { Agent, fetch as undiciFetch, type Dispatcher } from 'undici';
import type { McpConfig } from './config';
import type { Logger } from './logger';

export type UpstreamErrorCode =
  | 'TIMEOUT'
  | 'UPSTREAM_UNAVAILABLE'
  | 'UPSTREAM_AUTH'
  | 'UPSTREAM_REJECTED'
  | 'UPSTREAM_ERROR';

export class UpstreamError extends Error {
  code: UpstreamErrorCode;
  status?: number;
  retryable: boolean;

  constructor(code: UpstreamErrorCode, message: string, options: { status?: number; retryable?: boolean } = {}) {
    super(message);
    this.code = code;
    this.status = options.status;
    this.retryable = options.retryable ?? false;
  }
}

export interface UpstreamRequest {
  method: string;
  path: string;
  query?: Record<string, unknown>;
  body?: Record<string, unknown>;
  timeoutMs: number;
  requestId: string;
  clientId: string;
}

interface TokenState {
  value: string;
  expiresAt: number;
}

function buildUrl(baseUrl: string, path: string, query: Record<string, unknown> = {}): string {
  const url = new URL(`${baseUrl}${path}`);
  Object.entries(query).forEach(([key, value]) => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) {
      value.forEach((item) => url.searchParams.append(key, String(item)));
      return;
    }
    if (typeof value === 'object') {
      url.searchParams.set(key, JSON.stringify(value));
      return;
    }
    url.searchParams.set(key, String(value));
  });
  return url.toString();
}

function errorMessage(data: unknown, fallback: string): string {
  if (data && typeof data === 'object' && 'error' in data) {
    const message = (data as { error?: unknown }).error;
    if (typeof message === 'string' && message.trim()) return message;
  }
  if (typeof data === 'string' && data.trim()) return data.slice(0, 500);
  return fallback;
}

/**
 * 业务 API 网关客户端。
 * MCP 服务不直接读写业务数据库，所有工具调用都通过现有 REST API 完成，
 * 因此可以独立部署、独立重启，不影响控制台自身的运行状态。
 */
export class UpstreamClient {
  private token?: TokenState;
  private loginPromise?: Promise<string>;
  private dispatcher?: Dispatcher;

  constructor(
    private readonly config: McpConfig,
    private readonly logger: Logger,
  ) {}

  /** 关闭底层连接池 */
  async dispose(): Promise<void> {
    if (this.dispatcher) await this.dispatcher.close();
  }

  /** 上游健康检查，不携带凭证 */
  async checkHealth(timeoutMs = 3000): Promise<{ ok: boolean; detail: string }> {
    const dispatcher = this.getDispatcher();
    try {
      const response = await undiciFetch(`${this.config.apiBaseUrl}/api/health`, {
        signal: AbortSignal.timeout(timeoutMs),
        headers: { Accept: 'application/json' },
        ...(dispatcher ? { dispatcher } : {}),
      });
      if (!response.ok) return { ok: false, detail: `HTTP ${response.status}` };
      return { ok: true, detail: 'ok' };
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : '连接失败' };
    }
  }

  async request(input: UpstreamRequest): Promise<{ status: number; data: unknown }> {
    const url = buildUrl(this.config.apiBaseUrl, input.path, input.query);
    const attempts = this.config.apiToken ? 1 : 2;

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const token = await this.ensureToken();
      const dispatcher = this.getDispatcher();
      let response: Awaited<ReturnType<typeof undiciFetch>>;
      try {
        response = await undiciFetch(url, {
          method: input.method,
          signal: AbortSignal.timeout(input.timeoutMs),
          headers: {
            Accept: 'application/json',
            ...(input.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            Authorization: `Bearer ${token}`,
            'X-MCP-Request-Id': input.requestId,
            'X-MCP-Client-Id': input.clientId,
          },
          ...(input.body !== undefined ? { body: JSON.stringify(input.body) } : {}),
          ...(dispatcher ? { dispatcher } : {}),
        });
      } catch (error) {
        const name = (error as Error)?.name;
        if (name === 'TimeoutError' || name === 'AbortError') {
          throw new UpstreamError('TIMEOUT', `调用业务 API 超时（${input.timeoutMs}ms）`, { retryable: true });
        }
        throw new UpstreamError(
          'UPSTREAM_UNAVAILABLE',
          `无法连接业务 API：${(error as Error)?.message ?? '网络异常'}`,
          { retryable: true },
        );
      }

      const text = await response.text();
      let data: unknown = text;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = text;
        }
      } else {
        data = null;
      }

      if (response.status === 401 && attempt < attempts && !this.config.apiToken) {
        this.logger.warn('upstream_token_expired', { requestId: input.requestId, path: input.path });
        this.token = undefined;
        continue;
      }

      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          throw new UpstreamError('UPSTREAM_AUTH', errorMessage(data, '业务 API 认证失败'), {
            status: response.status,
          });
        }
        if ([400, 404, 409, 422].includes(response.status)) {
          throw new UpstreamError(
            'UPSTREAM_REJECTED',
            `业务 API 拒绝请求（HTTP ${response.status}）：${errorMessage(data, '参数或资源不合法')}`,
            { status: response.status },
          );
        }
        throw new UpstreamError(
          'UPSTREAM_ERROR',
          `业务 API 异常（HTTP ${response.status}）：${errorMessage(data, '上游服务错误')}`,
          { status: response.status, retryable: response.status === 429 || response.status >= 500 },
        );
      }

      return { status: response.status, data };
    }

    throw new UpstreamError('UPSTREAM_AUTH', '业务 API 认证失败，且无法通过服务账号重新登录');
  }

  private async ensureToken(): Promise<string> {
    if (this.config.apiToken) return this.config.apiToken;
    if (this.token && this.token.expiresAt > Date.now()) return this.token.value;
    if (!this.loginPromise) {
      this.loginPromise = this.login().finally(() => {
        this.loginPromise = undefined;
      });
    }
    return this.loginPromise;
  }

  private getDispatcher(): Dispatcher | undefined {
    if (!this.config.apiInsecureTls && !this.config.apiCaFile) return undefined;
    if (this.dispatcher) return this.dispatcher;

    let ca: Buffer | undefined;
    if (this.config.apiCaFile) {
      try {
        ca = readFileSync(this.config.apiCaFile);
      } catch {
        this.logger.warn('upstream_ca_unavailable', { file: this.config.apiCaFile });
      }
    }
    if (!this.config.apiInsecureTls && !ca) return undefined;

    this.dispatcher = new Agent({
      connect: {
        rejectUnauthorized: !this.config.apiInsecureTls,
        ...(ca ? { ca } : {}),
      },
    });
    this.logger.info('upstream_tls', {
      insecure: this.config.apiInsecureTls,
      caFile: ca ? this.config.apiCaFile : null,
    });
    return this.dispatcher;
  }

  private async login(): Promise<string> {
    const dispatcher = this.getDispatcher();
    let response: Awaited<ReturnType<typeof undiciFetch>>;
    try {
      response = await undiciFetch(`${this.config.apiBaseUrl}/api/auth/login`, {
        method: 'POST',
        signal: AbortSignal.timeout(this.config.upstreamTimeoutMs),
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          username: this.config.apiUsername,
          password: this.config.apiPassword,
        }),
        ...(dispatcher ? { dispatcher } : {}),
      });
    } catch (error) {
      const name = (error as Error)?.name;
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new UpstreamError('TIMEOUT', '业务 API 登录超时');
      }
      throw new UpstreamError(
        'UPSTREAM_UNAVAILABLE',
        `无法连接业务 API：${(error as Error)?.message ?? '网络异常'}`,
      );
    }

    const text = await response.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }

    if (!response.ok) {
      throw new UpstreamError(
        response.status === 401 || response.status === 403 ? 'UPSTREAM_AUTH' : 'UPSTREAM_ERROR',
        `业务 API 登录失败（HTTP ${response.status}）：${errorMessage(data, '请检查 MCP_API_USERNAME / MCP_API_PASSWORD')}`,
        { status: response.status },
      );
    }

    const payload = data as { token?: unknown; expiresIn?: unknown } | null;
    const token = typeof payload?.token === 'string' ? payload.token : '';
    if (!token) {
      throw new UpstreamError('UPSTREAM_AUTH', '业务 API 登录响应中缺少 token');
    }
    const expiresIn = Number(payload?.expiresIn);
    const ttlMs = Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn * 1000 : 12 * 60 * 60 * 1000;
    this.token = { value: token, expiresAt: Date.now() + Math.max(ttlMs - 60_000, 60_000) };
    this.logger.info('upstream_login', { baseUrl: this.config.apiBaseUrl, user: this.config.apiUsername });
    return token;
  }
}
