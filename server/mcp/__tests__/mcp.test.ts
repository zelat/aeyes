import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const ROOT = resolve(import.meta.dirname, '../../..');
const READ_KEY = 'e2e-read-key-0123456789abcdef';
const OPERATOR_KEY = 'e2e-op-key-0123456789abcdef';

process.env.PGHOST ??= '127.0.0.1';
process.env.PGPORT ??= '5432';
process.env.PGUSER ??= 'aeyes';
process.env.PGPASSWORD ??= 'aeyes';
process.env.PGDATABASE = process.env.TEST_PGDATABASE ?? 'aeyes_test_mcp';

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('无法获取空闲端口'));
        return;
      }
      server.close(() => resolvePort(address.port));
    });
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

async function waitFor(url: string, predicate: (body: unknown) => boolean, timeoutMs = 30000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = '等待超时';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
      const body = (await response.json()) as unknown;
      if (predicate(body)) return;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(250);
  }
  throw new Error(`等待 ${url} 就绪失败：${lastError}`);
}

function childEnv(overrides: Record<string, string>): Record<string, string> {
  const base = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );
  return { ...base, ...overrides };
}

function collectOutput(child: ChildProcess): () => string {
  let output = '';
  child.stdout?.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  return () => output;
}

async function stop(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.killed) return;
  await new Promise<void>((resolveStop) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolveStop();
    }, 5000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolveStop();
    });
    child.kill('SIGTERM');
  });
}

function textOf(result: unknown): string {
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((item): item is { type: string; text?: string } => Boolean(item) && typeof item === 'object')
    .filter((item) => item.type === 'text')
    .map((item) => item.text ?? '')
    .join('\n');
}

function isToolError(result: unknown): boolean {
  return Boolean((result as { isError?: boolean }).isError);
}

async function expectToolFailure(call: () => Promise<unknown>, pattern: RegExp): Promise<void> {
  try {
    const result = await call();
    assert.equal(isToolError(result), true, `期望工具调用失败，实际返回：${textOf(result)}`);
    assert.match(textOf(result), pattern);
  } catch (error) {
    assert.match(error instanceof Error ? error.message : String(error), pattern);
  }
}

/** 测试前确保独立测试库存在，避免与 AAD 集成测试共用同一库互相污染 */
async function ensureTestDatabase(): Promise<void> {
  const { Client: PgClient } = await import('pg');
  const database = process.env.PGDATABASE as string;
  const client = new PgClient({
    host: process.env.PGHOST,
    port: Number(process.env.PGPORT),
    user: process.env.PGUSER,
    password: process.env.PGPASSWORD,
    database: 'postgres',
  });
  await client.connect();
  try {
    const exists = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [database]);
    if ((exists.rowCount ?? 0) === 0) {
      await client.query(`CREATE DATABASE "${database.replace(/"/g, '""')}"`);
    }
  } finally {
    await client.end();
  }
}

test('MCP 服务：工具发现、权限控制与接口调用', { timeout: 120000 }, async (t) => {
  await ensureTestDatabase();
  const tempDir = await mkdtemp(join(tmpdir(), 'aeyes-mcp-test-'));
  const apiPort = await freePort();
  const mcpPort = await freePort();
  let api: ChildProcess | undefined;
  let mcp: ChildProcess | undefined;
  const clients: Client[] = [];

  try {
    api = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
      cwd: ROOT,
      env: childEnv({
        PORT: String(apiPort),
        HTTPS: 'false',
        FOFA_EMAIL: '',
        FOFA_KEY: '',
      }),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const apiOutput = collectOutput(api);
    await waitFor(`http://127.0.0.1:${apiPort}/api/health`, (body) => {
      return Boolean(body && typeof body === 'object' && (body as { ok?: boolean }).ok);
    }).catch((error) => {
      throw new Error(`${error instanceof Error ? error.message : String(error)}\nAPI 输出：\n${apiOutput()}`);
    });

    mcp = spawn(process.execPath, ['--import', 'tsx', 'server/mcp/index.ts'], {
      cwd: ROOT,
      env: childEnv({
        MCP_TRANSPORT: 'http',
        MCP_HTTP_HOST: '127.0.0.1',
        MCP_HTTP_PORT: String(mcpPort),
        MCP_API_BASE_URL: `http://127.0.0.1:${apiPort}`,
        MCP_API_USERNAME: 'admin',
        MCP_API_PASSWORD: 'Admin@12345',
        MCP_API_KEYS: `${READ_KEY}:e2e-reader:read;${OPERATOR_KEY}:e2e-operator:read,write,scan`,
        MCP_LOG_FILE: join(tempDir, 'mcp.log'),
      }),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const mcpOutput = collectOutput(mcp);
    await waitFor(`http://127.0.0.1:${mcpPort}/health`, (body) => {
      return Boolean(body && typeof body === 'object' && (body as { ok?: boolean }).ok);
    }).catch((error) => {
      throw new Error(`${error instanceof Error ? error.message : String(error)}\nMCP 输出：\n${mcpOutput()}`);
    });

    await t.test('只读客户端发现工具并调用只读接口', async () => {
      const client = new Client({ name: 'mcp-e2e-reader', version: '1.0.0' });
      clients.push(client);
      const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${mcpPort}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${READ_KEY}` } },
      });
      await client.connect(transport);

      const tools = await client.listTools();
      const names = tools.tools.map((tool) => tool.name);
      assert.ok(names.includes('list_assets'), '应发现 list_assets');
      assert.ok(names.includes('get_asset'), '应发现 get_asset');
      assert.ok(names.includes('get_scan_status'), '应发现 get_scan_status');
      assert.ok(!names.includes('create_asset'), '只读客户端不应看到 create_asset');
      assert.ok(!names.includes('scan_assets'), '只读客户端不应看到 scan_assets');

      const health = await client.callTool({ name: 'get_health', arguments: {} });
      assert.equal(isToolError(health), false);
      assert.equal(JSON.parse(textOf(health)).ok, true);

      const assets = await client.callTool({ name: 'list_assets', arguments: {} });
      const list = JSON.parse(textOf(assets)) as Array<{ id: string; name: string }>;
      assert.ok(Array.isArray(list) && list.length > 0, '资产列表应包含种子数据');

      const detail = await client.callTool({ name: 'get_asset', arguments: { id: list[0].id } });
      assert.equal(JSON.parse(textOf(detail)).id, list[0].id);

      const missing = await client.callTool({ name: 'get_asset', arguments: { id: 'not-exists' } });
      assert.equal(isToolError(missing), true);
      assert.match(textOf(missing), /UPSTREAM_REJECTED/);
      assert.match(textOf(missing), /404/);

      await expectToolFailure(
        () =>
          client.callTool({
            name: 'create_asset',
            arguments: { name: 'x', type: 'sub-domain', cloud: 'unknown', status: 'online' },
          }),
        /not found|not registered|未知|不存在|Invalid/i,
      );

      await client.close();
    });

    await t.test('读写客户端可完成资产创建与删除', async () => {
      const client = new Client({ name: 'mcp-e2e-operator', version: '1.0.0' });
      clients.push(client);
      const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${mcpPort}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${OPERATOR_KEY}` } },
      });
      await client.connect(transport);

      const tools = await client.listTools();
      const names = tools.tools.map((tool) => tool.name);
      assert.ok(names.includes('create_asset'));
      assert.ok(names.includes('scan_assets'));
      assert.ok(names.includes('create_vuln_task'));

      const created = await client.callTool({
        name: 'create_asset',
        arguments: {
          name: 'mcp-e2e.example.com',
          type: 'sub-domain',
          cloud: 'unknown',
          status: 'online',
          risk: 'low',
          tags: ['mcp-e2e'],
        },
      });
      assert.equal(isToolError(created), false, textOf(created));
      const asset = JSON.parse(textOf(created)) as { id: string; name: string };
      assert.equal(asset.name, 'mcp-e2e.example.com');

      const deleted = await client.callTool({ name: 'delete_asset', arguments: { id: asset.id } });
      assert.equal(JSON.parse(textOf(deleted)).ok, true);

      await expectToolFailure(
        () => client.callTool({ name: 'create_asset', arguments: { name: 'missing-fields' } }),
        /Invalid|validation|type|cloud|status/i,
      );

      await client.close();
    });

    await t.test('无效 API Key 无法建立 MCP 连接', async () => {
      const client = new Client({ name: 'mcp-e2e-invalid', version: '1.0.0' });
      const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${mcpPort}/mcp`), {
        requestInit: { headers: { Authorization: 'Bearer invalid-key-000000000000' } },
      });
      await assert.rejects(client.connect(transport));
      await client.close().catch(() => undefined);
    });

    await t.test('stdio 传输可发现并调用工具', async () => {
      const client = new Client({ name: 'mcp-e2e-stdio', version: '1.0.0' });
      clients.push(client);
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: ['--import', 'tsx', 'server/mcp/index.ts', '--stdio'],
        cwd: ROOT,
        env: childEnv({
          MCP_TRANSPORT: 'stdio',
          MCP_STDIO_API_KEY: READ_KEY,
          MCP_API_BASE_URL: `http://127.0.0.1:${apiPort}`,
          MCP_API_USERNAME: 'admin',
          MCP_API_PASSWORD: 'Admin@12345',
          MCP_API_KEYS: `${READ_KEY}:e2e-reader:read;${OPERATOR_KEY}:e2e-operator:read,write,scan`,
        }),
        stderr: 'pipe',
      });
      await client.connect(transport);
      const tools = await client.listTools();
      assert.ok(tools.tools.some((tool) => tool.name === 'list_assets'));
      const result = await client.callTool({ name: 'list_scan_runs', arguments: {} });
      assert.ok(Array.isArray(JSON.parse(textOf(result))));
      await client.close();
    });
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => undefined)));
    await stop(mcp);
    await stop(api);
    await rm(tempDir, { recursive: true, force: true });
  }
});
