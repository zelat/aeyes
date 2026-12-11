import { z } from 'zod';
import type { Scope } from './config';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface CatalogTool {
  /** 暴露给第三方 AI 的工具名，保持全局唯一 */
  name: string;
  title: string;
  description: string;
  method: HttpMethod;
  /** 对应现有 Express 路由，用于自动发现校验与请求转发 */
  path: string;
  scopes: Scope[];
  /** 工具入参（Zod raw shape），MCP SDK 会自动转换为 JSON Schema */
  input: Record<string, z.ZodTypeAny>;
  /** 需要写入 URL 路径的参数名 */
  pathParams?: string[];
  /** 需要写入 querystring 的参数名 */
  queryParams?: string[];
  /** 其余入参作为 JSON 请求体发送 */
  body?: boolean;
  readOnly?: boolean;
  destructive?: boolean;
  /** 单次调用超时（毫秒），未设置时使用全局配置 */
  timeoutMs?: number;
  /** 是否从 MCP 工具清单中排除 */
  exclude?: boolean;
  excludeReason?: string;
}

const assetType = z
  .enum(['web', 'root-domain', 'sub-domain', 'ip', 'port', 'host', 'bastion', 'firewall', 'waf'])
  .describe('资产类型：web / root-domain / sub-domain / ip / port / host / bastion / firewall / waf');
const cloudProvider = z
  .enum(['huawei', 'azure-cn', 'tencent', 'aws-cn', 'unknown'])
  .describe('云厂商：huawei / azure-cn / tencent / aws-cn / unknown');
const riskLevel = z.enum(['critical', 'high', 'medium', 'low']).describe('风险等级');
const assetStatus = z.enum(['online', 'offline', 'unknown']).describe('运行状态');
const relationType = z
  .enum(['serves', 'resolves', 'binds', 'opens', 'protects', 'manages'])
  .describe('关系类型：serves / resolves / binds / opens / protects / manages');
const idParam = z.string().min(1).describe('资源 ID');

const assetFields = {
  name: z.string().min(1).max(253).describe('资产名称，域名 / IP / 端口等'),
  type: assetType,
  cloud: cloudProvider,
  region: z.string().max(120).optional().describe('地域，缺省为「未指定地域」'),
  status: assetStatus,
  owner: z.string().max(120).optional().describe('责任人，缺省为「未分配」'),
  tags: z
    .union([z.array(z.string()), z.string()])
    .optional()
    .describe('标签，数组或逗号分隔字符串'),
  attributes: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .optional()
    .describe('扩展属性键值对，如 address / number / endpoint'),
};

/**
 * 现有 API 的 MCP 工具目录。
 * 路由自动发现（router.ts）会以 server/index.ts 中的实际注册结果为准：
 * - 目录中存在但源码中找不到的路由不会暴露；
 * - 源码中存在但目录未登记的路由按 MCP_EXPOSE_UNREGISTERED 自动生成工具。
 */
export const TOOL_CATALOG: CatalogTool[] = [
  {
    name: 'get_health',
    title: '服务健康检查',
    description: '查询资产暴露面 API 的健康状态，返回资产数、关系数、HTTPS 状态与服务器时间。',
    method: 'GET',
    path: '/api/health',
    scopes: ['read'],
    input: {},
    readOnly: true,
    timeoutMs: 10000,
  },
  {
    name: 'get_current_user',
    title: '查询当前服务账号',
    description: '返回 MCP 服务调用业务 API 时使用的账号信息，可用于验证上游凭证是否有效。',
    method: 'GET',
    path: '/api/auth/me',
    scopes: ['read'],
    input: {},
    readOnly: true,
    timeoutMs: 10000,
  },
  {
    name: 'list_assets',
    title: '查询资产列表',
    description: '返回全部资产台账，包含资产类型、云厂商、风险等级、责任人、标签与扩展属性。',
    method: 'GET',
    path: '/api/assets',
    scopes: ['read'],
    input: {},
    readOnly: true,
  },
  {
    name: 'get_asset',
    title: '查询单个资产',
    description: '按资产 ID 查询资产详情；资产不存在时返回 404 错误。',
    method: 'GET',
    path: '/api/assets/:id',
    scopes: ['read'],
    input: { id: idParam },
    pathParams: ['id'],
    readOnly: true,
  },
  {
    name: 'create_asset',
    title: '新增资产',
    description:
      '向资产台账新增一条资产。端口类型资产必须绑定已录入的 IP：attributes.ip 必填且对应 IP 资产需已存在。',
    method: 'POST',
    path: '/api/assets',
    scopes: ['write'],
    input: {
      ...assetFields,
      risk: riskLevel.optional().describe('风险等级，缺省按中危入库'),
    },
    body: true,
    destructive: false,
  },
  {
    name: 'update_asset',
    title: '更新资产',
    description: '按资产 ID 覆盖更新资产信息（名称、类型、云厂商、地域、风险等级、状态、责任人、标签、属性）。',
    method: 'PUT',
    path: '/api/assets/:id',
    scopes: ['write'],
    input: {
      id: idParam,
      ...assetFields,
      risk: riskLevel.describe('风险等级，更新时必填'),
    },
    pathParams: ['id'],
    body: true,
  },
  {
    name: 'delete_asset',
    title: '删除资产',
    description: '按资产 ID 删除资产，并级联删除该资产相关的关联关系。该操作不可恢复。',
    method: 'DELETE',
    path: '/api/assets/:id',
    scopes: ['write'],
    input: { id: idParam },
    pathParams: ['id'],
    destructive: true,
  },
  {
    name: 'list_relations',
    title: '查询关联关系',
    description: '返回资产之间的全部关联关系（serves / resolves / binds / opens / protects / manages）。',
    method: 'GET',
    path: '/api/relations',
    scopes: ['read'],
    input: {},
    readOnly: true,
  },
  {
    name: 'create_relation',
    title: '新增关联关系',
    description: '为两个已存在的资产建立关联关系；重复关系会返回 409。',
    method: 'POST',
    path: '/api/relations',
    scopes: ['write'],
    input: {
      sourceId: z.string().min(1).describe('源资产 ID'),
      targetId: z.string().min(1).describe('目标资产 ID'),
      type: relationType,
      note: z.string().max(500).optional().describe('关系备注'),
    },
    body: true,
  },
  {
    name: 'delete_relation',
    title: '删除关联关系',
    description: '按关系 ID 删除关联关系。该操作不可恢复。',
    method: 'DELETE',
    path: '/api/relations/:id',
    scopes: ['write'],
    input: { id: idParam },
    pathParams: ['id'],
    destructive: true,
  },
  {
    name: 'list_audit_logs',
    title: '查询审计日志',
    description: '按时间倒序返回审计日志，包含操作类型、资产、详情、操作人与时间。',
    method: 'GET',
    path: '/api/audit',
    scopes: ['read'],
    input: {
      limit: z.coerce.number().int().min(1).max(200).optional().describe('返回条数，1-200，默认 50'),
    },
    queryParams: ['limit'],
    readOnly: true,
  },
  {
    name: 'list_cloud_accounts',
    title: '查询云账号',
    description: '返回内置的云账号清单及其最近同步时间、连接状态和责任人。',
    method: 'GET',
    path: '/api/accounts',
    scopes: ['read'],
    input: {},
    readOnly: true,
  },
  {
    name: 'sync_cloud_accounts',
    title: '触发云资产同步',
    description: '触发各云厂商适配器同步。未配置凭证的厂商会跳过，已配置但目前仅返回适配器就绪状态。',
    method: 'POST',
    path: '/api/sync',
    scopes: ['write'],
    input: {},
    body: false,
    timeoutMs: 60000,
  },
  {
    name: 'get_scan_status',
    title: '查询扫描配置',
    description: '返回 FOFA / FofaMap 凭证是否已配置、上游地址、超时与最大拉取条数。',
    method: 'GET',
    path: '/api/scan/status',
    scopes: ['read'],
    input: {},
    readOnly: true,
  },
  {
    name: 'scan_assets',
    title: '执行资产扫描',
    description:
      '调用 FOFA / FofaMap 探测指定主域名、子域名或 IP（可带端口），返回归一化后的主机、IP、端口、协议、标题等。该操作会产生上游 API 调用。',
    method: 'POST',
    path: '/api/scan',
    scopes: ['scan'],
    input: {
      dimension: z
        .enum(['root-domain', 'sub-domain', 'ip-port'])
        .describe('探测维度：root-domain / sub-domain / ip-port'),
      target: z.string().optional().describe('域名目标，dimension 为 root-domain / sub-domain 时必填'),
      ip: z.string().optional().describe('IP 地址，dimension 为 ip-port 时必填'),
      port: z
        .union([z.string(), z.number()])
        .optional()
        .describe('端口，1-65535；不填时覆盖该 IP 的全部端口'),
    },
    body: true,
    timeoutMs: 120000,
  },
  {
    name: 'process_scan_results',
    title: '处理扫描结果',
    description:
      '把扫描原始结果与资产台账比对：原始结果留痕、缺失的域名/IP/端口作为影子资产入库并标记高危，返回可校验的处理报告。',
    method: 'POST',
    path: '/api/scan/process',
    scopes: ['scan'],
    input: {
      results: z
        .array(z.record(z.string(), z.unknown()))
        .min(1)
        .max(5000)
        .describe('扫描原始结果数组，单条至少包含 host / ip / port 之一'),
      query: z.string().max(500).optional().describe('本次扫描使用的查询语句'),
      scope: z
        .object({
          root: z.number().int().min(0),
          sub: z.number().int().min(0),
          ip: z.number().int().min(0),
          total: z.number().int().min(0),
        })
        .optional()
        .describe('扫描范围统计'),
      startedAt: z.string().optional().describe('扫描开始时间（ISO 8601）'),
      fetchedAt: z.string().optional().describe('扫描完成时间（ISO 8601）'),
      total: z.number().int().min(0).optional().describe('上游命中总数'),
      limited: z.boolean().optional().describe('是否因拉取上限被截断'),
    },
    body: true,
    timeoutMs: 120000,
  },
  {
    name: 'list_scan_runs',
    title: '查询扫描批次',
    description: '返回最近 20 次资产扫描批次的摘要（不含原始结果明细）。',
    method: 'GET',
    path: '/api/scan/runs',
    scopes: ['read'],
    input: {},
    readOnly: true,
  },
  {
    name: 'get_latest_scan',
    title: '查询最近扫描结果',
    description: '返回最近一次资产扫描的完整快照，包含原始结果与处理报告；没有扫描记录时返回 null。',
    method: 'GET',
    path: '/api/scan/latest',
    scopes: ['read'],
    input: {},
    readOnly: true,
  },
  {
    name: 'get_vuln_catalog',
    title: '查询漏洞检测目录',
    description: '返回内置 POC / EXP 检测项、按类别分组的结果、默认线程数与超时配置。',
    method: 'GET',
    path: '/api/vuln/catalog',
    scopes: ['read'],
    input: {},
    readOnly: true,
  },
  {
    name: 'get_vuln_summary',
    title: '查询漏洞统计',
    description: '按资产最近一次已完成的漏洞扫描结果聚合漏洞数量、严重度分布与云厂商分布。',
    method: 'GET',
    path: '/api/vuln/summary',
    scopes: ['read'],
    input: {},
    readOnly: true,
  },
  {
    name: 'list_vuln_tasks',
    title: '查询漏洞扫描任务',
    description: '返回最近 30 个漏洞扫描任务的摘要（状态、配置、进度、漏洞数），不含逐条漏洞结果。',
    method: 'GET',
    path: '/api/vuln/tasks',
    scopes: ['read'],
    input: {},
    readOnly: true,
  },
  {
    name: 'create_vuln_task',
    title: '创建漏洞扫描任务',
    description:
      '基于资产台账中的资产执行 POC / EXP 检测。任务异步执行，创建后返回任务快照，可继续查询进度。仅完整域名或 IP:端口资产可作为目标。',
    method: 'POST',
    path: '/api/vuln/tasks',
    scopes: ['scan'],
    input: {
      assetIds: z.array(z.string().min(1)).min(1).describe('参与扫描的资产 ID 列表'),
      pocIds: z.array(z.string().min(1)).min(1).describe('启用的 POC ID 列表，可从 get_vuln_catalog 获取'),
      threads: z.number().int().min(1).max(20).optional().describe('扫描线程数，1-20，默认 4'),
      timeoutMs: z.number().int().min(1000).max(120000).optional().describe('单资产超时（毫秒），默认 8000'),
    },
    body: true,
  },
  {
    name: 'get_vuln_task',
    title: '查询漏洞扫描任务详情',
    description: '返回单个任务的完整状态、进度统计与已发现的漏洞明细。',
    method: 'GET',
    path: '/api/vuln/tasks/:id',
    scopes: ['read'],
    input: { id: idParam },
    pathParams: ['id'],
    readOnly: true,
  },
  {
    name: 'pause_vuln_task',
    title: '暂停漏洞扫描任务',
    description: '暂停正在运行的漏洞扫描任务；任务结束后无法暂停。',
    method: 'POST',
    path: '/api/vuln/tasks/:id/pause',
    scopes: ['scan'],
    input: { id: idParam },
    pathParams: ['id'],
  },
  {
    name: 'resume_vuln_task',
    title: '恢复漏洞扫描任务',
    description: '恢复已暂停的漏洞扫描任务；已终止的任务无法恢复。',
    method: 'POST',
    path: '/api/vuln/tasks/:id/resume',
    scopes: ['scan'],
    input: { id: idParam },
    pathParams: ['id'],
  },
  {
    name: 'stop_vuln_task',
    title: '终止漏洞扫描任务',
    description: '终止正在运行的漏洞扫描任务，并保留已产出的结果。',
    method: 'POST',
    path: '/api/vuln/tasks/:id/stop',
    scopes: ['scan'],
    input: { id: idParam },
    pathParams: ['id'],
    destructive: true,
  },
  {
    name: 'delete_vuln_task',
    title: '删除漏洞扫描任务',
    description: '删除历史漏洞扫描任务及其结果；运行中的任务需先终止。该操作不可恢复。',
    method: 'DELETE',
    path: '/api/vuln/tasks/:id',
    scopes: ['scan'],
    input: { id: idParam },
    pathParams: ['id'],
    destructive: true,
  },
  {
    name: 'login',
    title: '控制台登录（不对第三方开放）',
    description: '用于换取控制台 JWT，MCP 服务自身通过服务账号调用，不向第三方 AI 暴露。',
    method: 'POST',
    path: '/api/auth/login',
    scopes: ['write'],
    input: {},
    exclude: true,
    excludeReason: '禁止第三方 AI 直接换取控制台登录凭证',
  },
  {
    name: 'logout',
    title: '注销会话（不对第三方开放）',
    description: '注销当前服务账号会话；MCP 自身使用该接口会破坏后续调用，不向第三方 AI 暴露。',
    method: 'POST',
    path: '/api/auth/logout',
    scopes: ['write'],
    input: {},
    exclude: true,
    excludeReason: '注销 MCP 上游会话会导致后续工具调用失败',
  },
  {
    name: 'reset_database',
    title: '重置演示数据（不对第三方开放）',
    description: '清空并恢复内置演示数据，属于管理员破坏性操作，不通过 MCP 暴露。',
    method: 'POST',
    path: '/api/reset',
    scopes: ['write'],
    input: {},
    exclude: true,
    excludeReason: '破坏性管理员操作，需在控制台人工执行',
  },
];
