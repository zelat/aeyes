import type { Asset, AssetType, CloudProvider, Relation, ScanReport, ScanReportItem, ScanScope } from '../src/types';
import {
  insertAsset,
  insertRelation,
  insertScanRun,
  listAssets,
  listRelations,
  uid,
  withTransaction,
  type Db,
} from './db';

/**
 * 扫描结果处理：
 * 1. 原始结果全量留痕（scan_runs）
 * 2. 与资产清单逐条精确比对
 * 3. 缺失的域名 / IP / 端口资产作为影子资产入库
 * 4. 新资产统一标记高危
 * 5. 输出可校验的处理报告
 */

const DOMAIN_PATTERN = /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
const IPV4_PATTERN = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const MAX_RESULTS = 5000;
const SHADOW_TAG = '影子资产';
const SCAN_TAG = '资产扫描';
const DEFAULT_REGION = '未指定地域';

export class ScanProcessError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function normalizeDomain(value: string): string {
  return value.trim().toLowerCase();
}

function isValidIp(value: string): boolean {
  if (IPV4_PATTERN.test(value)) {
    return value.split('.').every((part) => Number(part) <= 255);
  }
  return value.includes(':') && /^[0-9a-fA-F:]+$/.test(value);
}

interface PreparedFinding {
  host: string;
  domain: string;
  ip: string;
  port: string;
  protocol: string;
  title: string;
  server: string;
  country: string;
  region: string;
  city: string;
}

function prepareFinding(raw: unknown): PreparedFinding | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const text = (key: string) => String(item[key] ?? '').trim();

  const host = text('host');
  const protocol = text('protocol');
  const title = text('title');
  const server = text('server');
  const country = text('country');
  const region = text('region');
  const city = text('city');

  const hostText = host.toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/\/.*$/, '');
  let ip = isValidIp(text('ip')) ? text('ip') : '';
  let domain = '';
  if (hostText) {
    // host 可能带端口（如 1.2.3.4:8080），先去端口再判断是否为 IP，避免把 IP 误识别为域名
    const hostname = hostText.replace(/:\d+$/, '');
    if (isValidIp(hostname)) {
      ip = ip || hostname;
    } else if (DOMAIN_PATTERN.test(hostname) && !/^\d+(\.\d+)*$/.test(hostname)) {
      domain = normalizeDomain(hostname);
    }
  }

  const portNumber = Number(text('port'));
  const port =
    Number.isInteger(portNumber) && portNumber >= 1 && portNumber <= 65535 ? String(portNumber) : '';

  if (!domain && !ip && !port) return null;
  return {
    host: host || domain || ip,
    domain,
    ip,
    port,
    protocol,
    title,
    server,
    country,
    region,
    city,
  };
}

function prepareFindings(rawResults: unknown[]): PreparedFinding[] {
  const seen = new Set<string>();
  const findings: PreparedFinding[] = [];
  rawResults.forEach((raw) => {
    const finding = prepareFinding(raw);
    if (!finding) return;
    const key = `${finding.domain}|${finding.ip}|${finding.port}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push(finding);
  });
  return findings;
}

function composeRegion(finding: PreparedFinding): string {
  const parts = Array.from(new Set([finding.country, finding.region, finding.city].filter(Boolean)));
  return parts.length > 0 ? parts.join(' · ') : DEFAULT_REGION;
}

function parseScope(value: unknown): ScanScope | null {
  if (!value || typeof value !== 'object') return null;
  const input = value as Record<string, unknown>;
  const num = (v: unknown) => (Number.isFinite(Number(v)) ? Math.max(0, Math.trunc(Number(v))) : 0);
  return { root: num(input.root), sub: num(input.sub), ip: num(input.ip), total: num(input.total) };
}

interface AssetIndex {
  domainNames: Set<string>;
  ipMap: Map<string, Asset>;
  portKeys: Set<string>;
}

function buildIndex(assets: Asset[], relations: Relation[]): AssetIndex {
  const domainNames = new Set<string>();
  const ipMap = new Map<string, Asset>();
  const portKeys = new Set<string>();

  assets.forEach((asset) => {
    if (asset.type === 'root-domain' || asset.type === 'sub-domain') {
      domainNames.add(normalizeDomain(asset.name));
      return;
    }
    if (asset.type === 'ip') {
      const address = String(asset.attributes.address ?? asset.name).trim();
      if (address) ipMap.set(address, asset);
      return;
    }
    if (asset.type === 'port') {
      let ip = String(asset.attributes.ip ?? '').trim();
      if (!ip) {
        const bound = relations.find((relation) => relation.targetId === asset.id && relation.type === 'binds');
        const ipAsset = bound ? assets.find((item) => item.id === bound.sourceId && item.type === 'ip') : undefined;
        if (ipAsset) ip = String(ipAsset.attributes.address ?? ipAsset.name).trim();
      }
      const number = String(asset.attributes.number ?? '').trim();
      if (ip && number) portKeys.add(`${ip}:${number}`);
    }
  });

  return { domainNames, ipMap, portKeys };
}

async function createShadowAsset(
  db: Db,
  params: {
    name: string;
    type: AssetType;
    cloud: CloudProvider;
    region: string;
    attributes: Record<string, string>;
    tags: string[];
    now: string;
  },
): Promise<Asset> {
  const asset: Asset = {
    id: uid('asset'),
    name: params.name,
    type: params.type,
    cloud: params.cloud,
    region: params.region,
    risk: 'high',
    status: 'online',
    owner: '未分配',
    tags: Array.from(new Set([SHADOW_TAG, SCAN_TAG, ...params.tags])),
    attributes: {
      ...params.attributes,
      source: SCAN_TAG,
    },
    createdAt: params.now,
    updatedAt: params.now,
    lastSeen: params.now,
  };
  await insertAsset(asset, db);
  return asset;
}

export async function processScan(input: unknown): Promise<ScanReport> {
  const body = (input ?? {}) as Record<string, unknown>;
  const rawResults = Array.isArray(body.results) ? body.results : [];
  if (rawResults.length === 0) throw new ScanProcessError(400, '扫描结果为空，无法处理');
  if (rawResults.length > MAX_RESULTS) {
    throw new ScanProcessError(400, `单次处理最多支持 ${MAX_RESULTS} 条扫描结果`);
  }

  const findings = prepareFindings(rawResults);
  if (findings.length === 0) {
    throw new ScanProcessError(400, '扫描结果中不存在有效的资产条目（host / ip / port 均缺失）');
  }

  const now = new Date().toISOString();
  const scanId = uid('scan');
  const query = String(body.query ?? '').trim() || '资产清单扫描';
  const startedAt = String(body.startedAt ?? '').trim() || now;
  const scanTime = String(body.fetchedAt ?? '').trim() || now;
  const scope = parseScope(body.scope);
  const limited = Boolean(body.limited);
  const total = Number(body.total) > 0 ? Number(body.total) : rawResults.length;

  return withTransaction(async (client) => {
    const assets = await listAssets(client);
    const relations = await listRelations(client);
    const index = buildIndex(assets, relations);
    const relationKeys = new Set(
      relations.map((relation) => `${relation.sourceId}|${relation.targetId}|${relation.type}`),
    );

    const created: Asset[] = [];
    const createdByType: Record<string, number> = {};
    const items: ScanReportItem[] = [];
    let matchedEntries = 0;
    let newEntries = 0;

    for (const finding of findings) {
      const domainCovered = !finding.domain || index.domainNames.has(finding.domain);
      const ipCovered = !finding.ip || index.ipMap.has(finding.ip);
      const portCovered = !(finding.ip && finding.port) || index.portKeys.has(`${finding.ip}:${finding.port}`);
      if (domainCovered && ipCovered && portCovered) {
        matchedEntries += 1;
        items.push({
          host: finding.host,
          ip: finding.ip,
          port: finding.port,
          protocol: finding.protocol,
          created: [],
        });
        continue;
      }
      newEntries += 1;

      const createdForFinding: Asset[] = [];
      const region = composeRegion(finding);
      const knownIpAsset = finding.ip ? index.ipMap.get(finding.ip) : undefined;
      const cloud: CloudProvider = knownIpAsset?.cloud ?? 'unknown';
      const tags = finding.protocol ? [finding.protocol.toUpperCase()] : [];

      const track = (asset: Asset) => {
        created.push(asset);
        createdForFinding.push(asset);
        createdByType[asset.type] = (createdByType[asset.type] ?? 0) + 1;
      };

      // 1) 缺失的 IP 资产
      if (finding.ip && !index.ipMap.has(finding.ip)) {
        const asset = await createShadowAsset(client, {
          name: finding.ip,
          type: 'ip',
          cloud: 'unknown',
          region,
          attributes: { address: finding.ip, scope: '公网', scanId },
          tags,
          now,
        });
        index.ipMap.set(finding.ip, asset);
        track(asset);
      }

      // 2) 缺失的域名资产
      if (finding.domain && !index.domainNames.has(finding.domain)) {
        const dotCount = (finding.domain.match(/\./g) ?? []).length;
        const type: AssetType = dotCount <= 1 ? 'root-domain' : 'sub-domain';
        const attributes: Record<string, string> = { scanId };
        if (finding.ip) attributes.resolvedTarget = finding.ip;
        if (type === 'sub-domain') attributes.parentDomain = finding.domain.split('.').slice(1).join('.');
        if (region !== DEFAULT_REGION) attributes.location = region;
        const asset = await createShadowAsset(client, {
          name: finding.domain,
          type,
          cloud,
          region,
          attributes,
          tags,
          now,
        });
        index.domainNames.add(finding.domain);
        track(asset);
      }

      // 3) 缺失的端口资产（FOFA 条目对应的暴露服务）
      if (finding.ip && finding.port && !index.portKeys.has(`${finding.ip}:${finding.port}`)) {
        const ipAsset = index.ipMap.get(finding.ip);
        const service = [finding.protocol ? finding.protocol.toUpperCase() : '', finding.server]
          .filter(Boolean)
          .join(' / ');
        const attributes: Record<string, string> = {
          ip: finding.ip,
          number: finding.port,
          protocol: 'TCP',
          exposure: '互联网',
          service,
          host: finding.host,
          title: finding.title,
          scanId,
        };
        if (region !== DEFAULT_REGION) attributes.location = region;
        const asset = await createShadowAsset(client, {
          name: `${finding.ip}:${finding.port}`,
          type: 'port',
          cloud: ipAsset?.cloud ?? cloud,
          region,
          attributes,
          tags: [...tags, '公网端口'],
          now,
        });
        index.portKeys.add(`${finding.ip}:${finding.port}`);
        track(asset);

        if (ipAsset) {
          const relationKey = `${ipAsset.id}|${asset.id}|binds`;
          if (!relationKeys.has(relationKey)) {
            await insertRelation(
              {
                id: uid('rel'),
                sourceId: ipAsset.id,
                targetId: asset.id,
                type: 'binds',
                note: '资产扫描自动关联',
              },
              client,
            );
            relationKeys.add(relationKey);
          }
        }
      }

      items.push({
        host: finding.host,
        ip: finding.ip,
        port: finding.port,
        protocol: finding.protocol,
        created: createdForFinding.map((asset) => ({
          id: asset.id,
          name: asset.name,
          type: asset.type,
          risk: asset.risk,
        })),
      });
    }

    // 高危标记校验：回读刚入库的资产，确认风险等级已落库
    const insertedIds = new Set(created.map((asset) => asset.id));
    const highRiskMarked = (await listAssets(client)).filter(
      (asset) => insertedIds.has(asset.id) && asset.risk === 'high',
    ).length;

    const report: ScanReport = {
      scanId,
      query,
      scanTime,
      scope,
      rawEntries: rawResults.length,
      scannedEntries: findings.length,
      matchedEntries,
      newEntries,
      insertedAssets: created.length,
      insertedByType: createdByType,
      highRiskMarked,
      highRiskVerified: highRiskMarked === created.length,
      newAssets: created.map((asset) => ({
        id: asset.id,
        name: asset.name,
        type: asset.type,
        risk: asset.risk,
      })),
      items,
      createdAt: now,
    };

    await insertScanRun(
      {
        id: scanId,
        query,
        scope: JSON.stringify(scope ?? {}),
        startedAt,
        finishedAt: scanTime,
        total,
        limited,
        results: JSON.stringify(rawResults),
        report: JSON.stringify(report),
        createdAt: now,
      },
      client,
    );

    return report;
  });
}

/**
 * 兼容历史批次：早期报告没有逐条明细（items），
 * 这里按新增资产名称回推到对应扫描条目，保证合并表格仍能展示原有数据。
 */
export function attachLegacyItems(report: ScanReport, rawResults: unknown[]): ScanReport {
  if (Array.isArray(report.items) && report.items.length > 0) return report;
  const findings = prepareFindings(rawResults);
  const items: ScanReportItem[] = findings.map((finding) => ({
    host: finding.host,
    ip: finding.ip,
    port: finding.port,
    protocol: finding.protocol,
    created: [],
  }));

  const domainOf = (host: string) =>
    host
      .toLowerCase()
      .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
      .replace(/\/.*$/, '')
      .replace(/:\d+$/, '');

  (report.newAssets ?? []).forEach((asset) => {
    let targets: ScanReportItem[] = [];
    if (asset.type === 'port') {
      const split = asset.name.lastIndexOf(':');
      const ip = split > 0 ? asset.name.slice(0, split) : '';
      const port = split > 0 ? asset.name.slice(split + 1) : '';
      targets = items.filter((item) => item.ip === ip && item.port === port);
    } else if (asset.type === 'ip') {
      targets = items.filter((item) => item.ip === asset.name);
    } else {
      targets = items.filter((item) => {
        const domain = domainOf(item.host);
        return domain === asset.name || domain.endsWith(`.${asset.name}`);
      });
    }
    targets.forEach((item) => item.created.push(asset));
  });

  return { ...report, items };
}
