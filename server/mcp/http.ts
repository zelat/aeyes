import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { authenticateApiKey, extractApiKey } from './auth';
import { createMcpServer, type ToolRuntime } from './server';

class BodyError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function headerValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

async function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new BodyError(413, `请求体超过 ${maxBytes} 字节限制`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve(undefined);
        return;
      }
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new BodyError(400, '请求体不是合法的 JSON'));
      }
    });
    req.on('error', (error) => reject(error));
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function applyCors(res: ServerResponse, origin: string): void {
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Authorization, Content-Type, X-API-Key, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID',
  );
  res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
  res.setHeader('Access-Control-Max-Age', '600');
}

export interface HttpServerHandle {
  server: Server;
  close: () => Promise<void>;
}

/** 启动 MCP Streamable HTTP 服务（无状态模式，每个请求独立鉴权） */
export async function startHttpServer(runtime: ToolRuntime): Promise<HttpServerHandle> {
  const { config, logger } = runtime;
  const startedAt = Date.now();

  const server = createServer((req, res) => {
    void handleRequest(runtime, req, res, startedAt).catch((error) => {
      logger.error('http_unhandled', {
        message: error instanceof Error ? error.message : String(error),
        path: req.url,
      });
      if (!res.headersSent) sendJson(res, 500, { error: '服务内部错误' });
      else res.end();
    });
  });

  server.on('clientError', (error, socket) => {
    logger.warn('http_client_error', { message: error.message });
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.httpPort, config.httpHost, () => {
      server.off('error', reject);
      resolve();
    });
  });

  return {
    server,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

async function handleRequest(
  runtime: ToolRuntime,
  req: IncomingMessage,
  res: ServerResponse,
  startedAt: number,
): Promise<void> {
  const { config, logger } = runtime;
  const started = Date.now();
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  applyCors(res, config.httpCorsOrigin);

  res.on('finish', () => {
    logger.info('http_request', {
      method: req.method,
      path: url.pathname,
      status: res.statusCode,
      durationMs: Date.now() - started,
    });
  });

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (url.pathname === '/health' && req.method === 'GET') {
    const upstream = await runtime.upstream.checkHealth(2000);
    sendJson(res, 200, {
      ok: upstream.ok,
      service: config.serverName,
      version: config.serverVersion,
      transport: 'streamable-http',
      uptimeMs: Date.now() - startedAt,
      tools: runtime.tools.length,
      clients: config.clients.length,
      upstream: { baseUrl: config.apiBaseUrl, ...upstream },
      time: new Date().toISOString(),
    });
    return;
  }

  if (url.pathname === '/' && req.method === 'GET') {
    sendJson(res, 200, {
      service: config.serverName,
      version: config.serverVersion,
      endpoint: config.httpPath,
      transport: 'streamable-http',
      auth: 'Authorization: Bearer <MCP_API_KEY> 或 X-API-Key: <MCP_API_KEY>',
    });
    return;
  }

  if (url.pathname !== config.httpPath) {
    sendJson(res, 404, { error: '接口不存在' });
    return;
  }

  if (req.method === 'GET' || req.method === 'DELETE') {
    res.setHeader('Allow', 'POST, OPTIONS');
    sendJson(res, 405, { error: '当前为无状态模式，仅支持 POST 请求' });
    return;
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
    sendJson(res, 405, { error: '仅支持 POST 请求' });
    return;
  }

  const apiKey = extractApiKey(
    headerValue(req.headers.authorization),
    headerValue(req.headers['x-api-key']),
  );
  const client = authenticateApiKey(apiKey, config.clients);
  if (!client) {
    logger.warn('http_auth_failed', { path: url.pathname, ip: req.socket.remoteAddress });
    sendJson(res, 401, { error: '未授权：请提供有效的 Authorization: Bearer <MCP_API_KEY>' });
    return;
  }

  let body: unknown;
  try {
    body = await readJsonBody(req, config.maxBodyBytes);
  } catch (error) {
    const status = error instanceof BodyError ? error.status : 400;
    const message = error instanceof BodyError ? error.message : '读取请求体失败';
    logger.warn('http_body_invalid', { clientId: client.clientId, status, message });
    sendJson(res, status, { error: message });
    return;
  }

  const mcpServer = createMcpServer(runtime, client);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  try {
    await mcpServer.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch (error) {
    logger.error('http_mcp_failed', {
      clientId: client.clientId,
      message: error instanceof Error ? error.message : String(error),
    });
    if (!res.headersSent) sendJson(res, 500, { error: 'MCP 请求处理失败' });
    else res.end();
  } finally {
    await transport.close().catch(() => undefined);
    await mcpServer.close().catch(() => undefined);
  }
}
