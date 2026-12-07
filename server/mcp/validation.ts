import { z } from 'zod';
import type { ToolDefinition } from './router';

export interface ToolRequestParts {
  method: string;
  path: string;
  query: Record<string, unknown>;
  body?: Record<string, unknown>;
}

export type ArgParseResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; message: string };

const IPV4_PATTERN = /^(?:\d{1,3}\.){3}\d{1,3}$/;

function isValidIp(value: string): boolean {
  if (IPV4_PATTERN.test(value)) {
    return value.split('.').every((part) => Number(part) <= 255);
  }
  return value.includes(':') && /^[0-9a-fA-F:]+$/.test(value);
}

function formatZodError(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join('.') : '(root)';
      return `${path}: ${issue.message}`;
    })
    .join('；');
}

/** 在 Zod 结构校验之外补充业务语义校验 */
function semanticCheck(tool: ToolDefinition, data: Record<string, unknown>): string | null {
  if (tool.name === 'scan_assets') {
    const dimension = String(data.dimension ?? '');
    if (dimension === 'root-domain' || dimension === 'sub-domain') {
      if (!String(data.target ?? '').trim()) return 'dimension 为 root-domain / sub-domain 时必须提供 target 域名';
    }
    if (dimension === 'ip-port') {
      const ip = String(data.ip ?? '').trim();
      if (!ip) return 'dimension 为 ip-port 时必须提供 ip 地址';
      if (!isValidIp(ip)) return `ip 地址格式不合法：${ip}`;
      if (data.port !== undefined && data.port !== '') {
        const port = Number(data.port);
        if (!Number.isInteger(port) || port < 1 || port > 65535) return 'port 需为 1-65535 之间的整数';
      }
    }
  }

  if (tool.name === 'create_relation' && data.sourceId === data.targetId) {
    return '不能与自身建立关联关系';
  }

  if (tool.name === 'create_asset' || tool.name === 'update_asset') {
    if (String(data.type) === 'port') {
      const attributes = (data.attributes ?? {}) as Record<string, unknown>;
      const ip = String(attributes.ip ?? '').trim();
      if (!ip) return '端口资产必须在 attributes.ip 中绑定关联 IP 地址';
      if (!isValidIp(ip)) return `attributes.ip 格式不合法：${ip}`;
    }
  }

  return null;
}

/** 校验工具入参，返回去除未知字段后的参数 */
export function parseToolArgs(tool: ToolDefinition, args: unknown): ArgParseResult {
  const schema = z.object(tool.input);
  const result = schema.safeParse(args ?? {});
  if (!result.success) {
    return { ok: false, message: `参数校验失败：${formatZodError(result.error)}` };
  }
  const data = result.data as Record<string, unknown>;
  const semanticError = semanticCheck(tool, data);
  if (semanticError) return { ok: false, message: `参数校验失败：${semanticError}` };
  return { ok: true, data };
}

function composePath(tool: ToolDefinition, data: Record<string, unknown>): string {
  return tool.path.replace(/:([A-Za-z0-9_]+)/g, (_match, name: string) => {
    const value = data[name];
    if (value === undefined || value === null || value === '') {
      throw new Error(`缺少路径参数 ${name}`);
    }
    return encodeURIComponent(String(value));
  });
}

/**
 * 根据工具定义拆分出入参：
 * - 目录工具：路径参数 / 查询参数 / 其余字段作为请求体；
 * - 自动发现工具：路径参数 + query / body 两个原样转发对象。
 */
export function buildRequestParts(tool: ToolDefinition, data: Record<string, unknown>): ToolRequestParts {
  const path = composePath(tool, data);
  const pathParams = new Set(tool.pathParams ?? []);
  const queryParams = new Set(tool.queryParams ?? []);

  const query: Record<string, unknown> = {};
  if (tool.auto) {
    const passthrough = data.query;
    if (passthrough && typeof passthrough === 'object') Object.assign(query, passthrough);
  } else {
    queryParams.forEach((key) => {
      if (data[key] !== undefined && data[key] !== null && data[key] !== '') query[key] = data[key];
    });
  }

  let body: Record<string, unknown> | undefined;
  if (tool.body) {
    if (tool.auto) {
      const passthrough = data.body;
      if (passthrough && typeof passthrough === 'object') body = passthrough as Record<string, unknown>;
    } else {
      body = {};
      Object.entries(data).forEach(([key, value]) => {
        if (pathParams.has(key) || queryParams.has(key)) return;
        if (value !== undefined) body![key] = value;
      });
    }
  }

  return { method: tool.method, path, query, body };
}
