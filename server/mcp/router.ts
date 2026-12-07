import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { TOOL_CATALOG, type CatalogTool, type HttpMethod } from './catalog';
import type { Scope } from './config';

export interface DiscoveredRoute {
  method: HttpMethod;
  path: string;
}

export interface ToolDefinition extends Omit<CatalogTool, 'exclude' | 'excludeReason'> {
  /** 是否由自动发现生成（未在工具目录中登记） */
  auto: boolean;
}

export interface DiscoveryResult {
  routes: DiscoveredRoute[];
  tools: ToolDefinition[];
  warnings: string[];
  sourceFound: boolean;
}

const ROUTE_PATTERN = /app\.(get|post|put|delete|patch)\(\s*['"]([^'"]+)['"]/g;

/** 从业务 API 入口源码中扫描实际注册的 HTTP 路由 */
export function discoverRoutes(sourceFile?: string): DiscoveredRoute[] | null {
  const file = sourceFile ?? fileURLToPath(new URL('../index.ts', import.meta.url));
  let source: string;
  try {
    source = readFileSync(file, 'utf8');
  } catch {
    return null;
  }

  const routes: DiscoveredRoute[] = [];
  const seen = new Set<string>();
  for (const match of source.matchAll(ROUTE_PATTERN)) {
    const method = match[1].toUpperCase() as HttpMethod;
    const path = match[2];
    if (!path.startsWith('/api/')) continue;
    const key = `${method} ${path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    routes.push({ method, path });
  }
  return routes;
}

/** 从 `/api/vuln/tasks/:id` 中提取 `id` */
export function extractPathParams(path: string): string[] {
  return Array.from(path.matchAll(/:([A-Za-z0-9_]+)/g)).map((match) => match[1]);
}

function autoToolName(method: HttpMethod, path: string): string {
  const slug = path
    .replace(/^\/api\//, '')
    .replace(/:([A-Za-z0-9_]+)/g, 'by_$1')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return `auto_${method.toLowerCase()}_${slug || 'root'}`;
}

function buildAutoTool(route: DiscoveredRoute, usedNames: Set<string>): ToolDefinition {
  const pathParams = extractPathParams(route.path);
  const readOnly = route.method === 'GET';
  const input: Record<string, z.ZodTypeAny> = {};
  pathParams.forEach((param) => {
    input[param] = z.string().min(1).describe(`路径参数 ${param}`);
  });
  input.query = z
    .record(z.string(), z.unknown())
    .optional()
    .describe('querystring 参数键值对，按原样转发');
  if (!readOnly) {
    input.body = z.record(z.string(), z.unknown()).optional().describe('JSON 请求体，按原样转发');
  }

  let name = autoToolName(route.method, route.path);
  if (usedNames.has(name)) {
    let index = 2;
    while (usedNames.has(`${name}_${index}`)) index += 1;
    name = `${name}_${index}`;
  }
  usedNames.add(name);

  return {
    name,
    title: `自动生成工具 ${route.method} ${route.path}`,
    description: `自动发现的业务接口 ${route.method} ${route.path}，入参按 querystring / JSON 请求体原样转发。`,
    method: route.method,
    path: route.path,
    scopes: [readOnly ? 'read' : 'write'] as Scope[],
    input,
    pathParams,
    queryParams: [],
    body: !readOnly,
    readOnly,
    auto: true,
  };
}

/**
 * 将源码扫描结果与工具目录合并，生成最终暴露给 MCP 的工具清单。
 * - 目录中登记且源码中存在的路由：使用目录中的完整工具描述与参数校验；
 * - 源码中存在但目录未登记的路由：按 MCP_EXPOSE_UNREGISTERED 自动生成工具；
 * - 目录中登记但源码中不存在的路由：跳过并输出告警，避免暴露已下线接口。
 */
export function buildToolDefinitions(
  routes: DiscoveredRoute[] | null,
  options: { exposeUnregistered: boolean },
): DiscoveryResult {
  const warnings: string[] = [];
  const sourceFound = routes !== null;
  const routeKeys = new Set((routes ?? []).map((route) => `${route.method} ${route.path}`));
  const catalogKeys = new Set(TOOL_CATALOG.map((tool) => `${tool.method} ${tool.path}`));
  const usedNames = new Set<string>();
  const tools: ToolDefinition[] = [];

  TOOL_CATALOG.forEach((tool) => {
    if (tool.exclude) return;
    if (sourceFound && !routeKeys.has(`${tool.method} ${tool.path}`)) {
      warnings.push(`工具目录中的路由已不存在，已跳过：${tool.method} ${tool.path}`);
      return;
    }
    if (usedNames.has(tool.name)) {
      warnings.push(`工具名重复，已跳过：${tool.name}（${tool.method} ${tool.path}）`);
      return;
    }
    usedNames.add(tool.name);
    tools.push({
      name: tool.name,
      title: tool.title,
      description: tool.description,
      method: tool.method,
      path: tool.path,
      scopes: tool.scopes,
      input: tool.input,
      pathParams: tool.pathParams,
      queryParams: tool.queryParams,
      body: tool.body,
      readOnly: tool.readOnly,
      destructive: tool.destructive,
      timeoutMs: tool.timeoutMs,
      auto: false,
    });
  });

  if (sourceFound) {
    (routes ?? []).forEach((route) => {
      const key = `${route.method} ${route.path}`;
      if (catalogKeys.has(key)) return;
      if (!options.exposeUnregistered) {
        warnings.push(`未登记路由未暴露（MCP_EXPOSE_UNREGISTERED=false）：${key}`);
        return;
      }
      tools.push(buildAutoTool(route, usedNames));
    });
  } else {
    warnings.push('未能读取 server/index.ts，跳过路由自动发现，仅加载工具目录中已登记的接口');
  }

  return { routes: routes ?? [], tools, warnings, sourceFound };
}
