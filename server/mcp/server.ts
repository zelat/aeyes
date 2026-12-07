import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { hasAllScopes } from './auth';
import type { ClientConfig, McpConfig } from './config';
import type { Logger } from './logger';
import type { ToolDefinition } from './router';
import { UpstreamError, type UpstreamClient } from './upstream';
import { buildRequestParts, parseToolArgs } from './validation';

export interface ToolRuntime {
  config: McpConfig;
  tools: ToolDefinition[];
  upstream: UpstreamClient;
  logger: Logger;
}

function successResult(data: unknown): CallToolResult {
  const text = data === undefined ? 'null' : JSON.stringify(data, null, 2);
  return { content: [{ type: 'text', text }] };
}

function errorResult(code: string, message: string): CallToolResult {
  return {
    isError: true,
    content: [{ type: 'text', text: `错误[${code}]：${message}` }],
  };
}

function mapUpstreamError(error: UpstreamError): { code: string; message: string } {
  return { code: error.code, message: error.message };
}

function toolAnnotations(tool: ToolDefinition) {
  return {
    title: tool.title,
    readOnlyHint: tool.readOnly ?? false,
    destructiveHint: tool.destructive ?? false,
    idempotentHint: tool.method === 'GET' || tool.method === 'PUT' || tool.method === 'DELETE',
    openWorldHint: tool.name === 'scan_assets' || tool.name === 'process_scan_results',
  };
}

/** 按客户端权限范围构建 MCP 服务实例（tools/list 只返回已授权工具） */
export function createMcpServer(runtime: ToolRuntime, client: ClientConfig): McpServer {
  const server = new McpServer(
    { name: runtime.config.serverName, version: runtime.config.serverVersion },
    {
      instructions: [
        '本服务将资产暴露面控制台的只读查询、资产维护与扫描能力封装为 MCP 工具。',
        `当前客户端 ${client.clientId} 的权限范围：${client.scopes.join(', ')}。`,
        '建议先调用 list_assets / get_scan_status / get_vuln_catalog 等只读工具了解现状，再执行写入或扫描操作。',
        '工具调用失败时返回 isError=true，并附带错误码（INVALID_ARGUMENTS / TIMEOUT / UPSTREAM_*），可据此调整参数后重试。',
      ].join('\n'),
    },
  );

  const allowed = runtime.tools.filter((tool) => hasAllScopes(client, tool.scopes));

  allowed.forEach((tool) => {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: `[${tool.method} ${tool.path}] ${tool.description}（所需权限：${tool.scopes.join(', ')}）`,
        inputSchema: z.object(tool.input),
        annotations: toolAnnotations(tool),
      },
      async (args: Record<string, unknown>) => {
        const requestId = randomUUID();
        const started = Date.now();
        runtime.logger.info('tool_call_start', {
          requestId,
          clientId: client.clientId,
          tool: tool.name,
          method: tool.method,
          path: tool.path,
        });

        const parsed = parseToolArgs(tool, args);
        if (!parsed.ok) {
          runtime.logger.warn('tool_invalid_arguments', {
            requestId,
            clientId: client.clientId,
            tool: tool.name,
            message: parsed.message,
            durationMs: Date.now() - started,
          });
          return errorResult('INVALID_ARGUMENTS', parsed.message);
        }

        try {
          const parts = buildRequestParts(tool, parsed.data);
          const timeoutMs = Math.min(
            tool.timeoutMs ?? runtime.config.toolTimeoutMs,
            runtime.config.maxToolTimeoutMs,
          );
          const result = await runtime.upstream.request({
            ...parts,
            timeoutMs,
            requestId,
            clientId: client.clientId,
          });
          runtime.logger.info('tool_call_success', {
            requestId,
            clientId: client.clientId,
            tool: tool.name,
            status: result.status,
            durationMs: Date.now() - started,
          });
          return successResult(result.data);
        } catch (error) {
          const mapped =
            error instanceof UpstreamError
              ? mapUpstreamError(error)
              : { code: 'INTERNAL_ERROR', message: error instanceof Error ? error.message : '未知错误' };
          runtime.logger.error('tool_call_failed', {
            requestId,
            clientId: client.clientId,
            tool: tool.name,
            code: mapped.code,
            status: error instanceof UpstreamError ? error.status : undefined,
            message: mapped.message,
            durationMs: Date.now() - started,
          });
          return errorResult(mapped.code, mapped.message);
        }
      },
    );
  });

  return server;
}
