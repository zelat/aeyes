import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { LogLevel } from './logger';

export type Scope = 'read' | 'write' | 'scan';

export const ALL_SCOPES: Scope[] = ['read', 'write', 'scan'];

export type TransportMode = 'http' | 'stdio';

export interface ClientConfig {
  /** 第三方 AI 使用的 API Key（仅驻留内存，不写日志） */
  apiKey: string;
  clientId: string;
  scopes: Scope[];
}

export interface McpConfig {
  transport: TransportMode;
  serverName: string;
  serverVersion: string;
  httpHost: string;
  httpPort: number;
  httpPath: string;
  httpCorsOrigin: string;
  maxBodyBytes: number;
  /** 现有业务 API 地址，MCP 服务通过 HTTP 调用，不直接读写业务数据库 */
  apiBaseUrl: string;
  apiUsername?: string;
  apiPassword?: string;
  apiToken?: string;
  /** 跳过上游 HTTPS 证书校验，仅用于本地自签名证书调试 */
  apiInsecureTls: boolean;
  /** 上游 HTTPS 使用的 CA 证书文件 */
  apiCaFile?: string;
  upstreamTimeoutMs: number;
  toolTimeoutMs: number;
  maxToolTimeoutMs: number;
  exposeUnregistered: boolean;
  clients: ClientConfig[];
  stdioClientId?: string;
  stdioApiKey?: string;
  logLevel: LogLevel;
  logFile?: string;
}

export class ConfigError extends Error {}

function text(value: string | undefined): string {
  return (value ?? '').trim();
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1' || hostname === '[::1]';
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  const normalized = text(value).toLowerCase();
  if (!normalized) return fallback;
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return fallback;
}

function parseInteger(
  name: string,
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const normalized = text(value);
  if (!normalized) return fallback;
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new ConfigError(`${name} 需为 ${min}-${max} 之间的整数，当前值：${normalized}`);
  }
  return parsed;
}

function parseScopes(clientId: string, raw: string): Scope[] {
  const tokens = raw
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.includes('*')) return [...ALL_SCOPES];
  const scopes = tokens.filter((item): item is Scope => ALL_SCOPES.includes(item as Scope));
  if (scopes.length === 0) {
    throw new ConfigError(`客户端 ${clientId} 未配置有效权限范围，可选值：read / write / scan / *`);
  }
  return Array.from(new Set(scopes));
}

/**
 * 解析 MCP_API_KEYS，格式：
 *   key1:client-a:read;key2:client-b:read,write,scan
 * 也支持换行分隔。Key 中不允许出现冒号与分号。
 */
export function parseClients(raw: string | undefined): ClientConfig[] {
  const normalized = text(raw);
  if (!normalized) {
    throw new ConfigError(
      '缺少 MCP_API_KEYS：请配置第三方 AI 的访问密钥，格式 key:clientId:scopes;key:clientId:scopes',
    );
  }
  const entries = normalized
    .split(/[;\n]/)
    .map((item) => item.trim())
    .filter(Boolean);

  const clients: ClientConfig[] = [];
  const seen = new Set<string>();
  entries.forEach((entry, index) => {
    const parts = entry.split(':').map((item) => item.trim());
    if (parts.length < 3) {
      throw new ConfigError(`MCP_API_KEYS 第 ${index + 1} 个条目格式错误（应为 key:clientId:scopes）`);
    }
    const [apiKey, clientId, ...scopeParts] = parts;
    if (!apiKey || !clientId) {
      throw new ConfigError(`MCP_API_KEYS 第 ${index + 1} 个条目缺少 key 或 clientId`);
    }
    if (apiKey.length < 16) {
      throw new ConfigError(`客户端 ${clientId} 的 API Key 过短，请使用至少 16 个字符的随机密钥`);
    }
    if (seen.has(apiKey)) {
      throw new ConfigError(`MCP_API_KEYS 中存在重复的 API Key（客户端 ${clientId}）`);
    }
    seen.add(apiKey);
    clients.push({
      apiKey,
      clientId,
      scopes: parseScopes(clientId, scopeParts.join(':')),
    });
  });

  if (clients.length === 0) {
    throw new ConfigError('MCP_API_KEYS 未包含任何有效客户端');
  }
  return clients;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, argv: string[] = process.argv): McpConfig {
  const transport: TransportMode = argv.includes('--stdio')
    ? 'stdio'
    : text(env.MCP_TRANSPORT).toLowerCase() === 'stdio'
      ? 'stdio'
      : 'http';

  const apiBaseUrl = text(env.MCP_API_BASE_URL) || 'https://127.0.0.1:8787';
  if (!/^https?:\/\//i.test(apiBaseUrl)) {
    throw new ConfigError(`MCP_API_BASE_URL 必须是以 http:// 或 https:// 开头的地址，当前值：${apiBaseUrl}`);
  }

  let parsedBaseUrl: URL;
  try {
    parsedBaseUrl = new URL(apiBaseUrl);
  } catch {
    throw new ConfigError(`MCP_API_BASE_URL 不是合法 URL，当前值：${apiBaseUrl}`);
  }
  const apiInsecureTls = parseBoolean(env.MCP_API_INSECURE_TLS, false);
  const explicitCaFile = text(env.MCP_API_CA_FILE);
  let apiCaFile: string | undefined;
  if (explicitCaFile) {
    apiCaFile = resolve(process.cwd(), explicitCaFile);
  } else if (
    parsedBaseUrl.protocol === 'https:' &&
    isLoopbackHost(parsedBaseUrl.hostname) &&
    !text(env.TLS_KEY) &&
    !text(env.TLS_CERT)
  ) {
    // 业务 API 默认使用 data/tls 下的自签名开发证书，回环地址下自动信任该证书
    const candidate = resolve(process.cwd(), 'data', 'tls', 'cert.pem');
    if (existsSync(candidate)) apiCaFile = candidate;
  }

  const apiToken = text(env.MCP_API_TOKEN) || undefined;
  const apiUsername = text(env.MCP_API_USERNAME) || undefined;
  const apiPassword = text(env.MCP_API_PASSWORD) || undefined;
  if (!apiToken && (!apiUsername || !apiPassword)) {
    throw new ConfigError(
      '缺少上游 API 凭证：请设置 MCP_API_TOKEN，或同时设置 MCP_API_USERNAME 与 MCP_API_PASSWORD',
    );
  }

  const httpPath = text(env.MCP_HTTP_PATH) || '/mcp';
  if (!httpPath.startsWith('/')) {
    throw new ConfigError(`MCP_HTTP_PATH 必须以 / 开头，当前值：${httpPath}`);
  }

  const logLevel = (text(env.MCP_LOG_LEVEL).toLowerCase() || 'info') as LogLevel;
  if (!['debug', 'info', 'warn', 'error'].includes(logLevel)) {
    throw new ConfigError(`MCP_LOG_LEVEL 不合法，可选值：debug / info / warn / error`);
  }

  const logFile = text(env.MCP_LOG_FILE);

  return {
    transport,
    serverName: text(env.MCP_SERVER_NAME) || 'aeyes-exposure-mcp',
    serverVersion: text(env.MCP_SERVER_VERSION) || '1.0.0',
    httpHost: text(env.MCP_HTTP_HOST) || '127.0.0.1',
    httpPort: parseInteger('MCP_HTTP_PORT', env.MCP_HTTP_PORT, 8790, 1, 65535),
    httpPath,
    httpCorsOrigin: text(env.MCP_HTTP_CORS_ORIGIN) || '*',
    maxBodyBytes: parseInteger('MCP_MAX_BODY_BYTES', env.MCP_MAX_BODY_BYTES, 1024 * 1024, 1024, 10 * 1024 * 1024),
    apiBaseUrl: apiBaseUrl.replace(/\/+$/, ''),
    apiUsername,
    apiPassword,
    apiToken,
    apiInsecureTls,
    apiCaFile,
    upstreamTimeoutMs: parseInteger('MCP_UPSTREAM_TIMEOUT_MS', env.MCP_UPSTREAM_TIMEOUT_MS, 30000, 1000, 300000),
    toolTimeoutMs: parseInteger('MCP_TOOL_TIMEOUT_MS', env.MCP_TOOL_TIMEOUT_MS, 60000, 1000, 600000),
    maxToolTimeoutMs: parseInteger('MCP_MAX_TOOL_TIMEOUT_MS', env.MCP_MAX_TOOL_TIMEOUT_MS, 300000, 1000, 900000),
    exposeUnregistered: parseBoolean(env.MCP_EXPOSE_UNREGISTERED, true),
    clients: parseClients(env.MCP_API_KEYS),
    stdioClientId: text(env.MCP_STDIO_CLIENT_ID) || undefined,
    stdioApiKey: text(env.MCP_STDIO_API_KEY) || undefined,
    logLevel,
    logFile: logFile ? resolve(process.cwd(), logFile) : undefined,
  };
}
