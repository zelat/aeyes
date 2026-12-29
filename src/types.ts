export type CloudProvider = 'huawei' | 'azure-cn' | 'tencent' | 'aws-cn' | 'unknown';

export type AssetType =
  | 'root-domain'
  | 'sub-domain'
  | 'ip'
  | 'port'
  | 'host'
  | 'bastion'
  | 'firewall'
  | 'waf';

export type RiskLevel = 'critical' | 'high' | 'medium' | 'low';

export type AssetStatus = 'online' | 'offline' | 'unknown';

export type RelationType = 'resolves' | 'binds' | 'protects' | 'manages';

export interface Asset {
  id: string;
  name: string;
  type: AssetType;
  cloud: CloudProvider;
  region: string;
  risk: RiskLevel;
  status: AssetStatus;
  owner: string;
  tags: string[];
  attributes: Record<string, string>;
  createdAt: string;
  updatedAt: string;
  lastSeen: string;
}

export interface Relation {
  id: string;
  sourceId: string;
  targetId: string;
  type: RelationType;
  note?: string;
}

export type AuditAction = 'create' | 'update' | 'delete' | 'relate' | 'unrelate' | 'reset' | 'login' | 'scan';

export interface AuditEntry {
  id: string;
  action: AuditAction;
  assetName: string;
  assetType: AssetType | 'relation';
  detail: string;
  at: string;
  actor?: string;
}

export interface CloudAccount {
  id: CloudProvider;
  name: string;
  shortName: string;
  accountId: string;
  regions: string[];
  syncAt: string;
  status: 'connected' | 'warning';
  owner: string;
}

export interface StoreState {
  assets: Asset[];
  relations: Relation[];
  audit: AuditEntry[];
}

export interface AssetDraft {
  name: string;
  type: AssetType;
  cloud: CloudProvider;
  region: string;
  risk: RiskLevel;
  status: AssetStatus;
  owner: string;
  tags: string;
  attributes: Record<string, string>;
}

/** 资产扫描的三种探测维度 */
export type ScanDimension = 'root-domain' | 'sub-domain' | 'ip-port';

export interface ScanPayload {
  dimension: ScanDimension;
  /** 一级域名 / 二级域名的探测目标 */
  target?: string;
  ip?: string;
  port?: string;
}

/** 归一化后的单条探测结果 */
export interface ScanFinding {
  host: string;
  ip: string;
  port: string;
  protocol: string;
  title: string;
  /** 所属域名 */
  domain?: string;
  /** 服务端标识（Server 头） */
  server?: string;
  /** 国家/地区 */
  country?: string;
  region?: string;
  city?: string;
}

export interface ScanResult {
  query: string;
  /** FOFA 命中的总条数（可能大于实际拉取条数） */
  total: number;
  /** 命中数超过拉取上限时为 true */
  limited: boolean;
  fetchedAt: string;
  results: ScanFinding[];
}

/** 扫描范围统计（来源：资产清单） */
export interface ScanScope {
  root: number;
  sub: number;
  ip: number;
  total: number;
}

/** 扫描结果处理请求：完整保留一次扫描的原始信息 */
export interface ScanRunInput {
  query: string;
  scope?: ScanScope;
  startedAt?: string;
  fetchedAt?: string;
  total?: number;
  limited?: boolean;
  results: ScanFinding[];
}

export interface ScanInsertedAsset {
  id: string;
  name: string;
  type: AssetType;
  risk: RiskLevel;
}

/** 扫描条目对应的处理明细（用于合并表格逐行展示） */
export interface ScanReportItem {
  host: string;
  ip: string;
  port: string;
  protocol: string;
  /** 该条目本次新增入库的资产 */
  created: ScanInsertedAsset[];
}

/** 扫描结果处理完成报告 */
export interface ScanReport {
  scanId: string;
  query: string;
  /** 扫描完成时间（原始扫描时间） */
  scanTime: string;
  scope: ScanScope | null;
  /** 上游返回的原始条目数 */
  rawEntries: number;
  /** 去重后的扫描条目数 */
  scannedEntries: number;
  /** 与资产清单精确匹配的条目数 */
  matchedEntries: number;
  /** 存在新增组件的条目数 */
  newEntries: number;
  /** 新录入资产清单的资产数 */
  insertedAssets: number;
  insertedByType: Record<string, number>;
  /** 已标记高危的数量 */
  highRiskMarked: number;
  /** 高危标记校验是否全部通过 */
  highRiskVerified: boolean;
  newAssets: ScanInsertedAsset[];
  /** 逐条扫描结果对应的新增资产明细 */
  items: ScanReportItem[];
  createdAt: string;
}

/** 最近一次扫描批次的完整快照（用于页面刷新后恢复） */
export interface ScanRunSnapshot {
  scanId: string;
  query: string;
  startedAt: string;
  finishedAt: string;
  total: number;
  limited: boolean;
  results: ScanFinding[];
  report: ScanReport;
}

export interface FofaSettings {
  email: string;
  source: 'none' | 'dsh' | 'environment';
  writable: boolean;
  hasEnvironment: boolean;
}

export interface ScanStatus {
  configured: boolean;
  baseUrl: string;
  timeoutMs: number;
  maxResults: number;
}

// ─── 漏洞扫描（POC / EXP 检测）──────────────────────────────────────

export type VulnCategory =
  | 'network-device'
  | 'web-framework'
  | 'middleware'
  | 'remote-service'
  | 'weak-credential'
  | 'tls-config';

/** 单个 POC 检测模板（参考 nuclei 模板的匹配字段设计） */
export interface VulnPoc {
  id: string;
  name: string;
  cve?: string;
  category: VulnCategory;
  risk: RiskLevel;
  /** 适用产品 / 组件描述 */
  product: string;
  /** 关联的指纹关键词，任一命中即视为命中 */
  keywords: string[];
  /** 限定端口；为空表示不限端口 */
  ports?: string[];
  /** 限定协议；为空表示不限协议 */
  protocols?: string[];
  description: string;
  impact: string;
  remediation: string;
  references?: string[];
}

export type VulnTaskStatus = 'pending' | 'running' | 'paused' | 'completed' | 'stopped' | 'failed';

export interface VulnScanConfig {
  assetIds: string[];
  /** 扫描线程数 */
  threads: number;
  /** 单个资产扫描超时（毫秒） */
  timeoutMs: number;
  /** 本次启用的 POC 集合 */
  pocIds: string[];
}

export interface VulnFinding {
  id: string;
  taskId: string;
  pocId: string;
  vulnerability: string;
  cve?: string;
  category: VulnCategory;
  risk: RiskLevel;
  assetId: string;
  assetName: string;
  assetType: AssetType;
  assetCloud: CloudProvider;
  target: string;
  evidence: string;
  impact: string;
  remediation: string;
  detectedAt: string;
}

export interface VulnTaskStats {
  /** 实际可扫描资产数（仅完整域名或 IP:端口） */
  totalAssets: number;
  /** 因目标格式不合规被过滤的资产数 */
  filteredAssets?: number;
  /** 已处理资产数（包含失败） */
  scannedAssets: number;
  pendingAssets: number;
  failedAssets: number;
  /** 存在漏洞的资产数 */
  vulnerableAssets: number;
  /** 已发现漏洞数量 */
  findings: number;
  /** 0-100 */
  progress: number;
  currentTarget?: string;
  elapsedMs: number;
}

export interface VulnTask {
  id: string;
  name: string;
  status: VulnTaskStatus;
  config: VulnScanConfig;
  stats: VulnTaskStats;
  results: VulnFinding[];
  message?: string;
  operator?: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  updatedAt: string;
}

export type VulnTaskSummary = Omit<VulnTask, 'results'>;

export interface VulnPocGroup {
  category: VulnCategory;
  label: string;
  pocs: VulnPoc[];
}

export interface VulnCatalog {
  pocs: VulnPoc[];
  groups: VulnPocGroup[];
  defaults: { threads: number; timeoutMs: number };
  fofaConfigured: boolean;
}

export interface VulnScanRequest {
  assetIds: string[];
  threads?: number;
  timeoutMs?: number;
  pocIds: string[];
}

export interface VulnSeverityCounts {
  critical: number;
  high: number;
  medium: number;
  low: number;
  total: number;
}

/** 漏洞扫描结果聚合，供总览与云账号卡片统计使用 */
export interface VulnSummary {
  /** 去重后的漏洞总数（按资产 + POC 维度） */
  findings: number;
  /** 存在漏洞的资产数 */
  assets: number;
  severity: VulnSeverityCounts;
  byCloud: Record<CloudProvider, VulnSeverityCounts>;
  updatedAt?: string;
}

