import type { Context } from '@deepseek-ai/cordis';
import { defineTool } from '@deepseek-ai/dsh-tools';
import type { Asset, AssetType, RelationType, RiskLevel, CloudProvider, AssetStatus, AuditAction } from '../../src/types';
import { getAsset, listAssets, listAudit, listRelations } from '../../server/db';

const ASSET_TYPES = ['root-domain', 'sub-domain', 'ip', 'port', 'host', 'bastion', 'firewall', 'waf'] as const;
const CLOUDS = ['huawei', 'azure-cn', 'tencent', 'aws-cn', 'unknown'] as const;
const RISKS = ['critical', 'high', 'medium', 'low'] as const;
const STATUSES = ['online', 'offline', 'unknown'] as const;
const RELATION_TYPES = ['resolves', 'binds', 'protects', 'manages'] as const;
const AUDIT_ACTIONS = ['create', 'update', 'delete', 'relate', 'unrelate', 'reset', 'login', 'scan'] as const;

function renderText(value: string) {
  return [{ type: 'text' as const, text: value }];
}

function normalizeLimit(limit: number | undefined, fallback: number, max: number): number {
  if (limit === undefined) return fallback;
  return Math.min(Math.max(Math.trunc(limit), 1), max);
}

function countValues<T extends string>(items: readonly T[], keys: readonly T[]): Record<T, number> {
  const counts = Object.fromEntries(keys.map((key) => [key, 0])) as Record<T, number>;
  for (const item of items) counts[item] += 1;
  return counts;
}

function compactAsset(asset: Asset) {
  return {
    id: asset.id,
    name: asset.name,
    type: asset.type,
    cloud: asset.cloud,
    region: asset.region,
    risk: asset.risk,
    status: asset.status,
    owner: asset.owner,
    tags: asset.tags,
    attributes: asset.attributes,
  };
}

interface AssetFilter {
  query?: string;
  type?: AssetType;
  cloud?: CloudProvider;
  risk?: RiskLevel;
  status?: AssetStatus;
  owner?: string;
}

function matchAsset(asset: Asset, filter: AssetFilter): boolean {
  if (filter.type && asset.type !== filter.type) return false;
  if (filter.cloud && asset.cloud !== filter.cloud) return false;
  if (filter.risk && asset.risk !== filter.risk) return false;
  if (filter.status && asset.status !== filter.status) return false;
  if (filter.owner && asset.owner.toLowerCase() !== filter.owner.trim().toLowerCase()) return false;
  const query = filter.query?.trim().toLowerCase();
  if (!query) return true;
  const haystack = [
    asset.id,
    asset.name,
    asset.region,
    asset.owner,
    asset.tags.join(' '),
    ...Object.entries(asset.attributes).flatMap(([key, value]) => [key, value]),
  ].join('\n').toLowerCase();
  return haystack.includes(query);
}

export function registerTools(ctx: Context, ensureReady: () => Promise<void>): void {
  ctx.tools.register(defineTool({
    name: 'aeyes_list_assets',
    description: '查询 Aeyes 资产清单，支持按关键词、资产类型、云厂商、风险等级、运行状态和负责人过滤。返回匹配总数与资产摘要列表。',
    parameters: {
      query: { type: 'string', description: '关键词，匹配资产 ID、名称、地域、负责人、标签与属性值' },
      type: { type: 'string', enum: ASSET_TYPES, description: '资产类型' },
      cloud: { type: 'string', enum: CLOUDS, description: '云厂商' },
      risk: { type: 'string', enum: RISKS, description: '风险等级' },
      status: { type: 'string', enum: STATUSES, description: '运行状态' },
      owner: { type: 'string', description: '负责人（不区分大小写，精确匹配）' },
      limit: { type: 'integer', default: 20, description: '最多返回条数，默认 20，上限 100' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => renderText(value),
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      await ensureReady();
      if (exec.signal.aborted) throw exec.signal.reason;
      const limit = normalizeLimit(args.limit, 20, 100);
      const matched = (await listAssets()).filter((asset) => matchAsset(asset, {
        query: args.query,
        type: args.type as AssetType | undefined,
        cloud: args.cloud as CloudProvider | undefined,
        risk: args.risk as RiskLevel | undefined,
        status: args.status as AssetStatus | undefined,
        owner: args.owner,
      }));
      return JSON.stringify({
        total: matched.length,
        returned: Math.min(matched.length, limit),
        assets: matched.slice(0, limit).map(compactAsset),
      }, null, 2);
    },
  }));

  ctx.tools.register(defineTool({
    name: 'aeyes_get_asset',
    description: '按资产 ID 获取 Aeyes 中单个资产的完整信息（包含标签、属性与时间字段）。',
    parameters: {
      id: { type: 'string', required: true, description: '资产 ID，可由 aeyes_list_assets 获得' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => renderText(value),
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      await ensureReady();
      if (exec.signal.aborted) throw exec.signal.reason;
      const asset = await getAsset(args.id);
      if (!asset) throw new Error(`资产不存在：${args.id}`);
      return JSON.stringify(asset, null, 2);
    },
  }));

  ctx.tools.register(defineTool({
    name: 'aeyes_list_relations',
    description: '查询 Aeyes 资产拓扑关联关系，可按资产 ID 或关系类型过滤，返回关系两端资产的 ID 与名称。',
    parameters: {
      assetId: { type: 'string', description: '仅返回与该资产 ID 相关的关联关系' },
      type: { type: 'string', enum: RELATION_TYPES, description: '关系类型' },
      limit: { type: 'integer', default: 100, description: '最多返回条数，默认 100，上限 200' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => renderText(value),
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      await ensureReady();
      if (exec.signal.aborted) throw exec.signal.reason;
      const limit = normalizeLimit(args.limit, 100, 200);
      const [relations, assets] = await Promise.all([listRelations(), listAssets()]);
      const names = new Map(assets.map((asset) => [asset.id, asset.name]));
      const matched = relations.filter((relation) => {
        if (args.assetId && relation.sourceId !== args.assetId && relation.targetId !== args.assetId) return false;
        if (args.type && relation.type !== (args.type as RelationType)) return false;
        return true;
      });
      return JSON.stringify({
        total: matched.length,
        returned: Math.min(matched.length, limit),
        relations: matched.slice(0, limit).map((relation) => ({
          id: relation.id,
          sourceId: relation.sourceId,
          sourceName: names.get(relation.sourceId) ?? '未知资产',
          targetId: relation.targetId,
          targetName: names.get(relation.targetId) ?? '未知资产',
          type: relation.type,
          note: relation.note,
        })),
      }, null, 2);
    },
  }));

  ctx.tools.register(defineTool({
    name: 'aeyes_overview',
    description: '获取 Aeyes 资产暴露面总览统计：资产与关联关系总数，以及按资产类型、云厂商、风险等级、运行状态和关系类型的数量分布。',
    parameters: {},
    output: {
      schema: { type: 'string' },
      render: (_args, value) => renderText(value),
    },
    isConcurrencySafe: () => true,
    async execute(_args, exec) {
      await ensureReady();
      if (exec.signal.aborted) throw exec.signal.reason;
      const [assets, relations] = await Promise.all([listAssets(), listRelations()]);
      return JSON.stringify({
        totalAssets: assets.length,
        totalRelations: relations.length,
        assetsByType: countValues(assets.map((asset) => asset.type as AssetType), ASSET_TYPES),
        assetsByCloud: countValues(assets.map((asset) => asset.cloud as CloudProvider), CLOUDS),
        assetsByRisk: countValues(assets.map((asset) => asset.risk as RiskLevel), RISKS),
        assetsByStatus: countValues(assets.map((asset) => asset.status as AssetStatus), STATUSES),
        relationsByType: countValues(relations.map((relation) => relation.type as RelationType), RELATION_TYPES),
      }, null, 2);
    },
  }));

  ctx.tools.register(defineTool({
    name: 'aeyes_list_audit',
    description: '查询 Aeyes 最近的资产操作审计记录，可按操作类型过滤。',
    parameters: {
      action: { type: 'string', enum: AUDIT_ACTIONS, description: '操作类型' },
      limit: { type: 'integer', default: 20, description: '最多返回条数，默认 20，上限 100' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => renderText(value),
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      await ensureReady();
      if (exec.signal.aborted) throw exec.signal.reason;
      const limit = normalizeLimit(args.limit, 20, 100);
      const entries = await listAudit(200);
      const matched = entries.filter((entry) => !args.action || entry.action === (args.action as AuditAction));
      return JSON.stringify({
        total: matched.length,
        returned: Math.min(matched.length, limit),
        entries: matched.slice(0, limit),
      }, null, 2);
    },
  }));
}
