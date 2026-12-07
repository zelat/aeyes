import type { Asset, AssetType, CloudProvider, Relation, RelationType, RiskLevel, AssetStatus } from './types';

export const CLOUDS: Record<CloudProvider, { name: string; short: string; color: string }> = {
  aliyun: { name: '阿里云', short: '阿里云', color: '#f97316' },
  'azure-cn': { name: 'Azure 中国云', short: 'Azure', color: '#3b82f6' },
  tencent: { name: '腾讯云', short: '腾讯云', color: '#22d3ee' },
  'aws-cn': { name: 'AWS 中国云', short: 'AWS', color: '#fbbf24' },
  unknown: { name: '未归属云', short: '未知云', color: '#94a3b8' },
};

export const CLOUD_LIST: CloudProvider[] = ['aliyun', 'azure-cn', 'tencent', 'aws-cn'];

export const CLOUD_REGIONS: Record<CloudProvider, string[]> = {
  aliyun: ['华东1（杭州）', '华东2（上海）', '华北2（北京）', '华南1（深圳）'],
  'azure-cn': ['中国东部2（上海）', '中国北部2（北京）'],
  tencent: ['华南地区（广州）', '华东地区（上海）', '华北地区（北京）'],
  'aws-cn': ['中国（宁夏）', '中国（北京）'],
  unknown: [],
};

export const TYPE_META: Record<AssetType, { label: string; color: string; description: string }> = {
  web: { label: '服务', color: '#60a5fa', description: '对外提供的业务服务' },
  'root-domain': { label: '主域名', color: '#a78bfa', description: '对外注册的主域名（Apex Domain）' },
  'sub-domain': { label: '子域名', color: '#818cf8', description: '隶属于主域名下的业务子域名' },
  ip: { label: 'IP 地址', color: '#22d3ee', description: '公网或私网 IP，承载云主机与端口' },
  port: { label: '端口', color: '#f472b6', description: '云主机上对网络开放的监听端口' },
  host: { label: '云主机', color: '#34d399', description: 'ECS / CVM / VM / EC2 计算实例' },
  bastion: { label: '堡垒机', color: '#fbbf24', description: '运维统一入口与命令审计节点' },
  firewall: { label: '防火墙', color: '#fb7185', description: '云防火墙、安全组与网络访问控制策略' },
  waf: { label: '应用防火墙', color: '#e879f9', description: '面向 Web 业务的应用层防护（WAF）' },
};

export const TYPE_LIST: AssetType[] = [
  'web',
  'root-domain',
  'sub-domain',
  'ip',
  'port',
  'host',
  'bastion',
  'firewall',
  'waf',
];

export const RISK_META: Record<RiskLevel, { label: string; color: string }> = {
  critical: { label: '严重', color: '#ef4444' },
  high: { label: '高危', color: '#f97316' },
  medium: { label: '中危', color: '#eab308' },
  low: { label: '低危', color: '#3b82f6' },
};

export const RISK_ORDER: Record<RiskLevel, number> = { critical: 0, high: 1, medium: 2, low: 3 };

export const STATUS_META: Record<AssetStatus, { label: string; color: string; className: string }> = {
  online: { label: '在线', color: '#22c55e', className: 'status-online' },
  offline: { label: '离线', color: '#64748b', className: 'status-offline' },
  unknown: { label: '未知', color: '#f59e0b', className: 'status-unknown' },
};

export const RELATION_META: Record<
  RelationType,
  { label: string; verb: string; color: string; source: AssetType[]; target: AssetType[]; description: string }
> = {
  serves: {
    label: '服务',
    verb: '提供访问入口',
    color: '#60a5fa',
    source: ['web'],
    target: ['root-domain', 'sub-domain'],
    description: '服务通过主域名或子域名对外提供访问',
  },
  resolves: {
    label: '解析到',
    verb: '解析到',
    color: '#a78bfa',
    source: ['root-domain', 'sub-domain'],
    target: ['ip'],
    description: '主域名 / 子域名解析记录指向云上 IP 地址',
  },
  binds: {
    label: '绑定',
    verb: '绑定到',
    color: '#22d3ee',
    source: ['ip'],
    target: ['host', 'firewall', 'port'],
    description: '公网 / 私网 IP 绑定在云主机、防火墙设备或服务端口上',
  },
  opens: {
    label: '开放端口',
    verb: '开放',
    color: '#f472b6',
    source: ['host'],
    target: ['port'],
    description: '云主机对外监听的服务端口',
  },
  protects: {
    label: '防护',
    verb: '防护',
    color: '#fb7185',
    source: ['firewall', 'waf'],
    target: ['host', 'port', 'web'],
    description: '防火墙 / 应用防火墙策略覆盖的资产',
  },
  manages: {
    label: '运维',
    verb: '运维管理',
    color: '#fbbf24',
    source: ['bastion'],
    target: ['host'],
    description: '堡垒机纳管的运维目标主机',
  },
};

export const RELATION_LIST: RelationType[] = ['serves', 'resolves', 'binds', 'opens', 'protects', 'manages'];

/** 拓扑视图的列顺序：从左到右为流量入口 → 承载 → 防护/运维 */
export const TOPOLOGY_COLUMNS: AssetType[][] = [
  ['web', 'root-domain', 'sub-domain'],
  ['ip'],
  ['port'],
  ['host'],
  ['firewall', 'waf', 'bastion'],
];

export interface FieldSpec {
  key: string;
  label: string;
  placeholder?: string;
  options?: string[];
  required?: boolean;
}

export const ATTRIBUTE_SCHEMA: Record<AssetType, FieldSpec[]> = {
  // 「服务」仅保留通用资产字段，不再包含 Web 专属录入项
  web: [],
  'root-domain': [
    { key: 'recordType', label: '解析记录', options: ['A', 'AAAA', 'CNAME', 'NS'] },
    { key: 'resolvedTarget', label: '解析目标', placeholder: '47.96.12.34' },
    { key: 'cdn', label: 'CDN / 代理', placeholder: '阿里云 CDN' },
    { key: 'registrar', label: '注册商', placeholder: '阿里云' },
    { key: 'expireAt', label: '域名到期', placeholder: '2027-06-18' },
  ],
  'sub-domain': [
    { key: 'parentDomain', label: '所属主域名', placeholder: 'example.com' },
    { key: 'recordType', label: '解析记录', options: ['A', 'AAAA', 'CNAME', 'NS'] },
    { key: 'resolvedTarget', label: '解析目标', placeholder: '47.96.12.34' },
    { key: 'cdn', label: 'CDN / 代理', placeholder: '阿里云 CDN' },
    { key: 'registrar', label: '注册商', placeholder: '阿里云' },
    { key: 'expireAt', label: '域名到期', placeholder: '2027-06-18' },
  ],
  ip: [
    { key: 'address', label: 'IP 地址', placeholder: '47.96.12.34', required: true },
    { key: 'scope', label: '地址类型', options: ['公网', '私网'] },
    { key: 'isp', label: '归属运营商', placeholder: '中国电信' },
    { key: 'cidr', label: '所属网段', placeholder: '47.96.12.0/24' },
  ],
  port: [
    { key: 'ip', label: '关联 IP 地址', placeholder: '请选择已录入的 IP 资产', required: true },
    { key: 'number', label: '端口号', placeholder: '443', required: true },
    { key: 'protocol', label: '传输协议', options: ['TCP', 'UDP'] },
    { key: 'service', label: '服务识别', placeholder: 'HTTPS / nginx 1.24' },
    { key: 'exposure', label: '暴露范围', options: ['互联网', '内网', '仅堡垒机'] },
  ],
  host: [
    { key: 'instanceId', label: '实例 ID', placeholder: 'i-bp1xxxxxxxx', required: true },
    { key: 'spec', label: '实例规格', placeholder: '4 vCPU / 8 GiB' },
    { key: 'os', label: '操作系统', placeholder: 'Alibaba Cloud Linux 3' },
    { key: 'privateIp', label: '私网 IP', placeholder: '10.0.1.15' },
    { key: 'publicIp', label: '公网 IP', placeholder: '47.96.12.34' },
  ],
  bastion: [
    { key: 'product', label: '产品 / 版本', placeholder: '阿里云堡垒机 企业版' },
    { key: 'endpoint', label: '访问入口', placeholder: 'https://bastion.example.com' },
    { key: 'auth', label: '认证方式', options: ['双因子认证', '密码 + 短信', 'SSH 密钥'] },
    { key: 'accounts', label: '纳管账号数', placeholder: '36' },
  ],
  firewall: [
    { key: 'product', label: '产品类型', options: ['WAF', '云防火墙', '安全组', '网络防火墙', 'FortiGate'] },
    { key: 'privateIp', label: '私网 IP', placeholder: '10.65.29.21' },
    { key: 'policyCount', label: '策略条数', placeholder: '128' },
    { key: 'mode', label: '运行模式', options: ['拦截', '告警', '学习'] },
    { key: 'protected', label: '防护对象', placeholder: '生产 VPC / Web 域名' },
  ],
  waf: [
    { key: 'product', label: '产品 / 版本', placeholder: '应用防火墙 企业版', required: true },
    { key: 'protected', label: '防护域名', placeholder: 'www.example.com', required: true },
    { key: 'policyCount', label: '防护规则数', placeholder: '128' },
    { key: 'mode', label: '防护模式', options: ['拦截', '告警', '学习'] },
    { key: 'engine', label: '防护引擎', options: ['云原生 WAF', '应用网关 WAF', '自建 ModSecurity'] },
  ],
};

export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(diff)) return iso;
  const minutes = Math.round(diff / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.round(hours / 24)} 天前`;
}

/** 端口资产对应的 IP 与端口号；属性缺失时回退到 binds 关系绑定的 IP 资产 */
export function portTarget(asset: Asset, assets: Asset[], relations: Relation[]): { ip: string; port: string } {
  if (asset.type !== 'port') return { ip: '', port: '' };
  const port = String(asset.attributes.number ?? '').trim();
  let ip = String(asset.attributes.ip ?? '').trim();

  if (!ip) {
    const bound = relations.find((relation) => relation.targetId === asset.id && relation.type === 'binds');
    const ipAsset = bound ? assets.find((item) => item.id === bound.sourceId && item.type === 'ip') : undefined;
    if (ipAsset) ip = String(ipAsset.attributes.address ?? ipAsset.name).trim();
  }

  return { ip, port };
}

/** 端口资产统一展示为 ip:port；历史数据缺少 IP 时回退到原名称 */
export function portDisplayName(asset: Asset, assets: Asset[], relations: Relation[]): string {
  if (asset.type !== 'port') return asset.name;
  const { ip, port } = portTarget(asset, assets, relations);
  if (!ip) return asset.name;
  return port ? `${ip}:${port}` : ip;
}
