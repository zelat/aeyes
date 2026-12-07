import { timingSafeEqual } from 'node:crypto';
import type { ClientConfig, Scope } from './config';

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, 'utf8');
  const rightBuffer = Buffer.from(right, 'utf8');
  if (leftBuffer.length !== rightBuffer.length) {
    // 长度不同时仍执行一次比较，避免通过响应时间推断密钥长度
    timingSafeEqual(leftBuffer, leftBuffer);
    return false;
  }
  return timingSafeEqual(leftBuffer, rightBuffer);
}

/** 从 Authorization / X-API-Key 请求头中提取凭证 */
export function extractApiKey(authorization?: string, apiKeyHeader?: string): string {
  const header = (authorization ?? '').trim();
  if (/^bearer\s+/i.test(header)) return header.replace(/^bearer\s+/i, '').trim();
  return (apiKeyHeader ?? '').trim();
}

/** 校验 API Key，返回对应客户端配置；密钥无效时返回 null */
export function authenticateApiKey(apiKey: string, clients: ClientConfig[]): ClientConfig | null {
  if (!apiKey) return null;
  let matched: ClientConfig | null = null;
  clients.forEach((client) => {
    if (safeEqual(apiKey, client.apiKey)) matched = client;
  });
  return matched;
}

/** 解析 stdio 模式下的客户端身份 */
export function resolveStdioClient(config: {
  clients: ClientConfig[];
  stdioApiKey?: string;
  stdioClientId?: string;
}): ClientConfig {
  if (config.stdioApiKey) {
    const client = authenticateApiKey(config.stdioApiKey, config.clients);
    if (!client) {
      throw new Error('MCP_STDIO_API_KEY 与 MCP_API_KEYS 中的任何客户端都不匹配');
    }
    return client;
  }
  if (config.stdioClientId) {
    const client = config.clients.find((item) => item.clientId === config.stdioClientId);
    if (!client) {
      throw new Error(`MCP_STDIO_CLIENT_ID=${config.stdioClientId} 未在 MCP_API_KEYS 中配置`);
    }
    return client;
  }
  if (config.clients.length === 1) return config.clients[0];
  const clientIds = config.clients.map((item) => item.clientId).join(', ');
  throw new Error(
    `stdio 模式需要明确客户端身份：请设置 MCP_STDIO_API_KEY 或 MCP_STDIO_CLIENT_ID（当前客户端：${clientIds}）`,
  );
}

export function hasScope(client: ClientConfig, scope: Scope): boolean {
  return client.scopes.includes(scope);
}

export function hasAllScopes(client: ClientConfig, scopes: Scope[]): boolean {
  return scopes.every((scope) => client.scopes.includes(scope));
}
