import type {
  Asset,
  CloudProvider,
  RiskLevel,
  VulnCatalog,
  VulnCategory,
  VulnFinding,
  VulnPoc,
  VulnPocGroup,
  VulnScanConfig,
  VulnScanRequest,
  VulnSeverityCounts,
  VulnSummary,
  VulnTask,
  VulnTaskStats,
  VulnTaskSummary,
} from '../src/types';
import {
  commitVulnScanStep,
  getAsset,
  getVulnTask,
  insertVulnTask,
  listAssets,
  listVulnTaskDetails,
  listVulnTasks,
  markInterruptedVulnTasks,
  removeVulnTask,
  updateVulnTask,
  uid,
} from './db';
import { getFofaStatus, runFofaScan } from './fofa';
import { resolveAssetTarget, type NormalizedTarget } from './targets';

/**
 * 漏洞扫描引擎。
 *
 * 复用项目中已有的 FofaMap 对接层（server/fofa.ts）完成目标资产指纹采集，
 * 再按 POC 模板（参考 nuclei 模板的 keywords / ports / protocols 匹配字段）
 * 对指纹逐条匹配，产出可复核的漏洞结果。
 *
 * 任务在服务端异步执行，状态与结果实时写入 SQLite（vuln_scan_tasks），
 * 因此页面刷新、离开后返回、甚至服务重启后仍可查看历史记录。
 */

const MAX_THREADS = 20;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 120_000;
const DEFAULT_THREADS = 4;
const DEFAULT_TIMEOUT_MS = 8_000;
/** 单次检测模拟单个 POC 探测耗时，让进度与暂停/终止可被实时感知 */
const PROBE_DELAY_MS = 30;
/** 单个目标最多采信的 FofaMap 指纹条目数，避免返回过多干扰匹配 */
const MAX_FINDINGS_PER_TARGET = 20;

const CATEGORY_LABELS: Record<VulnCategory, string> = {
  'network-device': '网络设备',
  'web-framework': 'Web 框架',
  middleware: '中间件',
  'remote-service': '远程服务',
  'weak-credential': '弱口令 / 未授权',
  'tls-config': '加密配置',
};

export const VULN_POCS: VulnPoc[] = [
  {
    id: 'poc-fortios-cve-2023-27997',
    name: 'FortiOS SSL-VPN 堆溢出远程代码执行',
    cve: 'CVE-2023-27997',
    category: 'network-device',
    risk: 'critical',
    product: 'FortiGate / FortiOS',
    keywords: ['fortigate', 'fortios'],
    description: 'FortiOS SSL-VPN 接口在处理特定请求时存在堆溢出，可被未认证攻击者利用。',
    impact: '攻击者无需登录即可在设备上执行任意代码，进而控制边界防火墙并横向渗透内网。',
    remediation: '升级 FortiOS 至 7.0.12 / 7.2.5 及以上版本，限制 SSL-VPN 管理入口仅对可信网段开放。',
    references: ['https://www.fortiguard.com/psirt/FG-IR-23-097'],
  },
  {
    id: 'poc-fortios-cve-2022-40684',
    name: 'FortiOS 管理接口认证绕过',
    cve: 'CVE-2022-40684',
    category: 'network-device',
    risk: 'critical',
    product: 'FortiGate / FortiOS',
    keywords: ['fortigate', 'fortios'],
    description: 'FortiOS / FortiProxy 管理接口存在身份认证绕过，攻击者可构造请求直接获得管理权限。',
    impact: '攻击者可读取设备配置、创建管理员账号并修改安全策略，导致边界防护完全失效。',
    remediation: '升级至官方修复版本，关闭管理接口的互联网暴露，并启用双因子认证与访问白名单。',
    references: ['https://www.fortiguard.com/psirt/FG-IR-22-377'],
  },
  {
    id: 'poc-fortios-cve-2018-13379',
    name: 'FortiOS SSL VPN 路径穿越信息泄露',
    cve: 'CVE-2018-13379',
    category: 'network-device',
    risk: 'high',
    product: 'FortiGate / FortiOS',
    keywords: ['fortigate', 'fortios'],
    description: 'SSL VPN Web 门户的会话文件路径处理不当，可读取设备上的任意文件。',
    impact: '攻击者可读取 SSL VPN 会话文件，获取明文账号口令并直接登录 VPN。',
    remediation: '升级至官方修复版本，重置所有 VPN 账号口令并排查异常登录日志。',
    references: ['https://www.fortiguard.com/psirt/FG-IR-18-384'],
  },
  {
    id: 'poc-ssh-weak-algorithms',
    name: 'SSH 服务弱加密算法暴露',
    category: 'remote-service',
    risk: 'medium',
    product: 'OpenSSH / SSH 服务',
    keywords: ['ssh'],
    ports: ['22', '2222', '8222'],
    description: 'SSH 服务允许使用已不推荐的密钥交换或加密算法，存在被降级攻击的风险。',
    impact: '攻击者可通过降级攻击或中间人攻击还原会话内容，获取运维凭证。',
    remediation: '在 sshd_config 中禁用 diffie-hellman-group1-sha1、3des-cbc 等弱算法，并升级 OpenSSH。',
  },
  {
    id: 'poc-tls-weak-protocol',
    name: 'TLS 1.0 / 1.1 弱协议支持',
    category: 'tls-config',
    risk: 'medium',
    product: 'HTTPS 服务',
    keywords: ['https'],
    ports: ['443', '8443'],
    description: 'HTTPS 服务仍协商 TLS 1.0 / 1.1，协议本身存在已知缺陷且不符合等保要求。',
    impact: '攻击者可利用协议缺陷进行降级或中间人攻击，导致传输数据泄露或被篡改。',
    remediation: '在负载均衡或 Web 服务器上禁用 TLS 1.0 / 1.1，仅保留 TLS 1.2 及以上版本并更新证书套件。',
  },
  {
    id: 'poc-redis-unauthorized',
    name: 'Redis 未授权访问',
    category: 'weak-credential',
    risk: 'critical',
    product: 'Redis',
    keywords: [],
    ports: ['6379'],
    description: 'Redis 服务对公网开放且未启用认证，可直接执行任意命令。',
    impact: '攻击者可读取或清空全部缓存数据，并通过主从复制等方式写入后门、执行系统命令。',
    remediation: '为 Redis 配置 requirepass 与 ACL，禁止公网访问，并以最小权限账号运行服务。',
  },
  {
    id: 'poc-mysql-weak-password',
    name: 'MySQL 数据库弱口令',
    category: 'weak-credential',
    risk: 'high',
    product: 'MySQL',
    keywords: [],
    ports: ['3306'],
    description: 'MySQL 服务对公网开放，且存在可被常见字典命中的弱口令。',
    impact: '攻击者可直接登录数据库，窃取业务数据或篡改数据，造成数据泄露与业务中断。',
    remediation: '设置高强度口令并限制来源 IP，关闭公网访问，开启审计日志并定期轮换凭证。',
  },
  {
    id: 'poc-mongodb-unauthorized',
    name: 'MongoDB 未授权访问',
    category: 'weak-credential',
    risk: 'high',
    product: 'MongoDB',
    keywords: [],
    ports: ['27017'],
    description: 'MongoDB 实例未开启认证即对公网提供访问。',
    impact: '攻击者可导出、删除整个数据库，甚至利用备份功能写入恶意文件。',
    remediation: '启用 authorization 与 SCRAM 认证，限制监听地址与安全组来源。',
  },
  {
    id: 'poc-elasticsearch-unauthorized',
    name: 'Elasticsearch 未授权访问',
    category: 'weak-credential',
    risk: 'high',
    product: 'Elasticsearch',
    keywords: [],
    ports: ['9200'],
    description: 'Elasticsearch HTTP 接口未启用认证，可直接读取全部索引数据。',
    impact: '攻击者可下载全部业务索引，造成大规模敏感数据泄露。',
    remediation: '开启 X-Pack Security 或前置网关认证，禁止 9200 端口对公网开放。',
  },
  {
    id: 'poc-rdp-exposure',
    name: 'RDP 远程桌面服务暴露',
    category: 'remote-service',
    risk: 'high',
    product: 'Windows RDP',
    keywords: [],
    ports: ['3389'],
    description: '远程桌面服务直接暴露在互联网，易遭受爆破与漏洞利用攻击。',
    impact: '攻击者可通过口令爆破或 BlueKeep 等漏洞获取主机控制权。',
    remediation: '通过 VPN / 堡垒机收敛 RDP 入口，启用网络级认证与账号锁定策略。',
  },
  {
    id: 'poc-nginx-cve-2021-23017',
    name: 'Nginx DNS 解析器堆溢出',
    cve: 'CVE-2021-23017',
    category: 'middleware',
    risk: 'high',
    product: 'Nginx',
    keywords: ['nginx'],
    description: 'Nginx resolver 在处理上游 DNS 响应时存在一字节堆溢出。',
    impact: '在特定配置下可导致 worker 进程崩溃，甚至被利用执行任意代码。',
    remediation: '升级 Nginx 至 1.21.0 / 1.20.1 及以上版本，并限制 resolver 指向可信 DNS。',
  },
  {
    id: 'poc-apache-cve-2021-41773',
    name: 'Apache HTTP Server 路径穿越',
    cve: 'CVE-2021-41773',
    category: 'middleware',
    risk: 'high',
    product: 'Apache HTTP Server',
    keywords: ['apache'],
    description: 'Apache HTTP Server 2.4.49 对路径规范化处理缺陷，可读取 DocumentRoot 之外的文件。',
    impact: '攻击者可读取系统敏感文件；开启 CGI 时还可远程执行命令。',
    remediation: '升级至 2.4.51 及以上版本，并检查 Require all denied 等目录授权配置。',
  },
  {
    id: 'poc-log4j-cve-2021-44228',
    name: 'Log4j2 JNDI 注入远程代码执行',
    cve: 'CVE-2021-44228',
    category: 'web-framework',
    risk: 'critical',
    product: 'Apache Log4j2',
    keywords: ['log4j', 'log4shell'],
    description: 'Log4j2 在记录日志时解析 ${jndi:} 表达式，可加载远程恶意类。',
    impact: '攻击者通过构造请求头或参数即可触发远程代码执行，获取服务器权限。',
    remediation: '升级 Log4j2 至 2.17.1 及以上版本，临时可设置 log4j2.formatMsgNoLookups=true。',
  },
  {
    id: 'poc-spring-cve-2022-22965',
    name: 'Spring Framework 远程代码执行',
    cve: 'CVE-2022-22965',
    category: 'web-framework',
    risk: 'critical',
    product: 'Spring Framework',
    keywords: ['spring'],
    description: 'Spring MVC 数据绑定存在缺陷，在特定部署方式下可写入 WebShell。',
    impact: '攻击者可远程写入后门文件并执行任意命令，完全控制应用服务器。',
    remediation: '升级 Spring Framework 至 5.3.18 / 5.2.20 及以上，或降级 JDK 并限制数据绑定字段。',
  },
  {
    id: 'poc-tomcat-cve-2017-12615',
    name: 'Tomcat PUT 任意文件写入',
    cve: 'CVE-2017-12615',
    category: 'middleware',
    risk: 'high',
    product: 'Apache Tomcat',
    keywords: ['tomcat'],
    description: 'Tomcat 在启用 DefaultServlet 可写时存在 PUT 方法任意文件写入漏洞。',
    impact: '攻击者可上传 JSP 后门并执行任意代码，控制整个应用服务器。',
    remediation: '升级至 7.0.81 及以上版本，禁用 DefaultServlet 的 readonly=false 配置。',
  },
  {
    id: 'poc-weblogic-cve-2020-14882',
    name: 'WebLogic 控制台未授权 RCE',
    cve: 'CVE-2020-14882',
    category: 'web-framework',
    risk: 'critical',
    product: 'Oracle WebLogic',
    keywords: ['weblogic'],
    description: 'WebLogic 管理控制台存在权限校验绕过，可未授权访问并执行任意代码。',
    impact: '攻击者可直接在服务器上执行命令，获取中间件与业务系统控制权。',
    remediation: '安装 Oracle 2020 年 10 月补丁，禁止管理控制台对公网开放。',
  },
  {
    id: 'poc-jenkins-cve-2018-1000861',
    name: 'Jenkins 脚本控制台远程代码执行',
    cve: 'CVE-2018-1000861',
    category: 'web-framework',
    risk: 'critical',
    product: 'Jenkins',
    keywords: ['jenkins'],
    description: 'Jenkins 路由与 Stapler 组件存在缺陷，可绕过权限执行 Groovy 脚本。',
    impact: '攻击者可执行任意命令，窃取 CI/CD 凭证并污染构建产物。',
    remediation: '升级 Jenkins 至 2.150.1 / LTS 2.138.1 及以上，限制脚本控制台权限。',
  },
  {
    id: 'poc-phpmyadmin-cve-2018-12613',
    name: 'phpMyAdmin 本地文件包含',
    cve: 'CVE-2018-12613',
    category: 'middleware',
    risk: 'high',
    product: 'phpMyAdmin',
    keywords: ['phpmyadmin'],
    description: 'phpMyAdmin 的 index.php 存在本地文件包含，可读取或执行服务器文件。',
    impact: '攻击者可读取数据库配置并进一步获取数据库权限，特定条件下可执行代码。',
    remediation: '升级 phpMyAdmin 至 4.8.2 及以上版本，并限制访问来源。',
  },
  {
    id: 'poc-citrix-cve-2019-19781',
    name: 'Citrix ADC 路径穿越远程代码执行',
    cve: 'CVE-2019-19781',
    category: 'network-device',
    risk: 'critical',
    product: 'Citrix ADC / NetScaler',
    keywords: ['citrix', 'netscaler'],
    description: 'Citrix ADC 的 VPN 虚拟服务器存在路径穿越，可写入并执行任意代码。',
    impact: '攻击者可在设备上执行命令，进而访问内网业务系统。',
    remediation: '安装官方缓解措施并升级至修复版本，排查设备上的异常文件与进程。',
  },
  {
    id: 'poc-web-dir-listing',
    name: 'Web 目录浏览信息暴露',
    category: 'middleware',
    risk: 'low',
    product: 'Web Server',
    keywords: ['index of /'],
    description: 'Web 服务器未关闭目录浏览功能，暴露了目录内文件列表。',
    impact: '攻击者可枚举备份文件、配置文件和源码，为后续攻击提供信息。',
    remediation: '在 Web 服务器配置中关闭 autoindex / directory browsing。',
  },
  {
    id: 'poc-fastjson-rce',
    name: 'Fastjson 反序列化远程代码执行',
    category: 'web-framework',
    risk: 'critical',
    product: 'Fastjson',
    keywords: ['fastjson'],
    description: 'Fastjson 在解析恶意 JSON 时触发 AutoType 反序列化，可加载远程恶意类。',
    impact: '攻击者可远程执行任意命令，完全控制应用服务器。',
    remediation: '升级 Fastjson 至安全版本，关闭 AutoType 并使用 safeMode。',
  },
];

interface RuntimeTask {
  task: VulnTask;
  paused: boolean;
  stopped: boolean;
  running: boolean;
}

interface ScanTarget {
  asset: Asset;
  /** 传给漏扫工具的标准目标：完整域名或 IP:端口 */
  label: string;
  normalized: NormalizedTarget;
}

interface FilteredAsset {
  asset: Asset;
  reason: string;
}

interface Fingerprint {
  text: string;
  ports: Set<string>;
  protocols: Set<string>;
  server: string;
  title: string;
}

const runtime = new Map<string, RuntimeTask>();

export class VulnScanError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(Math.max(Math.trunc(value), min), max);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class TargetTimeoutError extends Error {}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<T>((_resolve, reject) => {
    timer = setTimeout(() => reject(new TargetTimeoutError('扫描超时')), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function buildGroups(): VulnPocGroup[] {
  return (Object.keys(CATEGORY_LABELS) as VulnCategory[])
    .map((category) => ({
      category,
      label: CATEGORY_LABELS[category],
      pocs: VULN_POCS.filter((poc) => poc.category === category),
    }))
    .filter((group) => group.pocs.length > 0);
}

export async function getVulnCatalog(): Promise<VulnCatalog> {
  return {
    pocs: VULN_POCS,
    groups: buildGroups(),
    defaults: { threads: DEFAULT_THREADS, timeoutMs: DEFAULT_TIMEOUT_MS },
    fofaConfigured: (await getFofaStatus()).configured,
  };
}

const CLOUD_KEYS: CloudProvider[] = ['huawei', 'azure-cn', 'tencent', 'aws-cn', 'unknown'];

function emptySeverity(): VulnSeverityCounts {
  return { critical: 0, high: 0, medium: 0, low: 0, total: 0 };
}

/**
 * 汇总漏洞扫描结果。
 * 以每个资产最近一次“已完成”扫描为准（未被新任务覆盖的资产沿用历史结果），
 * 从而保证总览指标与最近一次扫描结果一致，同时避免重复扫描导致重复计数。
 */
export async function getVulnSummary(): Promise<VulnSummary> {
  const cloudByAsset = new Map((await listAssets()).map((asset) => [asset.id, asset.cloud]));
  const current = new Map<string, VulnFinding[]>();
  const covered = new Set<string>();
  let updatedAt: string | undefined;

  (await listVulnTaskDetails()).forEach((task) => {
    if (task.status !== 'completed' && task.status !== 'stopped') return;
    const findingsByAsset = new Map<string, VulnFinding[]>();
    task.results.forEach((finding) => {
      if (!cloudByAsset.has(finding.assetId)) return;
      const list = findingsByAsset.get(finding.assetId) ?? [];
      list.push(finding);
      findingsByAsset.set(finding.assetId, list);
    });

    task.config.assetIds.forEach((assetId) => {
      if (!cloudByAsset.has(assetId) || covered.has(assetId)) return;
      // 已完成任务可确认未命中资产的漏洞已清零；已终止任务仅采信实际产出的结果
      if (task.status === 'stopped' && !findingsByAsset.has(assetId)) return;
      current.set(assetId, findingsByAsset.get(assetId) ?? []);
      covered.add(assetId);
    });

    if (covered.size > 0 && !updatedAt) {
      updatedAt = task.finishedAt ?? task.updatedAt;
    }
  });

  const severity = emptySeverity();
  const byCloud = Object.fromEntries(CLOUD_KEYS.map((cloud) => [cloud, emptySeverity()])) as Record<
    CloudProvider,
    VulnSeverityCounts
  >;
  let findings = 0;

  current.forEach((items, assetId) => {
    const cloud = cloudByAsset.get(assetId);
    if (!cloud) return;
    items.forEach((finding) => {
      findings += 1;
      severity[finding.risk] += 1;
      severity.total += 1;
      byCloud[cloud][finding.risk] += 1;
      byCloud[cloud].total += 1;
    });
  });

  return {
    findings,
    assets: new Set(Array.from(current.entries()).filter(([, items]) => items.length > 0).map(([id]) => id)).size,
    severity,
    byCloud,
    updatedAt,
  };
}

/**
 * 从资产台账提取漏扫目标。
 * 仅保留完整域名或 IP:端口，其余资产一律过滤并记录原因，避免非法目标进入扫描器。
 */
function buildTargets(assets: Asset[]): { targets: ScanTarget[]; filtered: FilteredAsset[] } {
  const targets: ScanTarget[] = [];
  const filtered: FilteredAsset[] = [];

  assets.forEach((asset) => {
    const { target, reason } = resolveAssetTarget(asset);
    if (!target) {
      filtered.push({ asset, reason: reason ?? '不是完整域名或 IP:端口格式' });
      return;
    }
    targets.push({ asset, label: target.target, normalized: target });
  });

  return { targets, filtered };
}

function baseFingerprint(target: ScanTarget): Fingerprint {
  const { asset } = target;
  const attrs = asset.attributes ?? {};
  const parts = [
    asset.name,
    asset.type,
    ...(asset.tags ?? []),
    ...Object.entries(attrs).map(([key, value]) => `${key}=${value}`),
  ];
  const ports = new Set<string>();
  const number = String(attrs.number ?? '').trim();
  if (number) ports.add(number);
  const protocol = String(attrs.protocol ?? '').trim().toLowerCase();
  return {
    text: parts.join(' ').toLowerCase(),
    ports,
    protocols: new Set(protocol ? [protocol] : []),
    server: String(attrs.server ?? attrs.service ?? '').trim(),
    title: String(attrs.title ?? '').trim(),
  };
}

/** 调用 FofaMap 对接层补充服务指纹（失败时退回资产台账自带属性） */
async function enrichFingerprint(fingerprint: Fingerprint, target: ScanTarget): Promise<void> {
  if (!(await getFofaStatus()).configured) return;
  const { normalized } = target;
  // 只把校验通过的标准化目标交给探测接口：域名按 host 检索，IP 携带对应端口
  const lookup =
    normalized.kind === 'domain'
      ? { dimension: 'sub-domain' as const, target: normalized.domain }
      : { dimension: 'ip-port' as const, ip: normalized.ip, port: normalized.port };
  try {
    const result = await runFofaScan(lookup);
    result.results.slice(0, MAX_FINDINGS_PER_TARGET).forEach((finding) => {
      const text = [finding.host, finding.domain, finding.title, finding.server, finding.protocol, finding.port]
        .filter(Boolean)
        .join(' ');
      if (text) fingerprint.text += ` ${text.toLowerCase()}`;
      if (finding.port) fingerprint.ports.add(String(finding.port));
      if (finding.protocol) fingerprint.protocols.add(finding.protocol.toLowerCase());
      if (!fingerprint.server && finding.server) fingerprint.server = finding.server;
      if (!fingerprint.title && finding.title) fingerprint.title = finding.title;
    });
  } catch {
    // FofaMap 不可用时不阻断扫描，继续使用资产台账中的指纹
  }
}

async function waitWhilePaused(rt: RuntimeTask): Promise<boolean> {
  while (rt.paused && !rt.stopped) {
    await sleep(120);
  }
  return !rt.stopped;
}

function matchPoc(poc: VulnPoc, fingerprint: Fingerprint): string[] | null {
  const evidence: string[] = [];

  if (poc.ports && poc.ports.length > 0) {
    const port = poc.ports.find((item) => fingerprint.ports.has(item));
    if (!port) return null;
    evidence.push(`端口 ${port} 开放`);
  }

  if (poc.protocols && poc.protocols.length > 0) {
    const protocol = poc.protocols.find((item) => fingerprint.protocols.has(item.toLowerCase()));
    if (!protocol) return null;
    evidence.push(`协议 ${protocol.toUpperCase()}`);
  }

  if (poc.keywords.length > 0) {
    const keyword = poc.keywords.find((item) => fingerprint.text.includes(item.toLowerCase()));
    if (!keyword) return null;
    evidence.push(`指纹命中「${keyword}」`);
  }

  if (fingerprint.server) evidence.push(`Server: ${fingerprint.server}`);
  if (fingerprint.title) evidence.push(`Title: ${fingerprint.title}`);
  return evidence;
}

async function scanTarget(
  rt: RuntimeTask,
  target: ScanTarget,
  pocs: VulnPoc[],
): Promise<VulnFinding[]> {
  const fingerprint = baseFingerprint(target);
  await enrichFingerprint(fingerprint, target);

  const findings: VulnFinding[] = [];
  const now = new Date().toISOString();

  for (const poc of pocs) {
    if (!(await waitWhilePaused(rt))) return [];
    await sleep(PROBE_DELAY_MS);
    if (rt.stopped) return [];

    const evidence = matchPoc(poc, fingerprint);
    if (!evidence) continue;

    findings.push({
      id: uid('vuln'),
      taskId: rt.task.id,
      pocId: poc.id,
      vulnerability: poc.name,
      cve: poc.cve,
      category: poc.category,
      risk: poc.risk,
      assetId: target.asset.id,
      assetName: target.asset.name,
      assetType: target.asset.type,
      assetCloud: target.asset.cloud,
      target: target.label,
      evidence: evidence.slice(0, 5).join(' · '),
      impact: poc.impact,
      remediation: poc.remediation,
      detectedAt: now,
    });
  }

  return findings;
}

async function persist(rt: RuntimeTask): Promise<void> {
  touchTask(rt);
  await updateVulnTask(rt.task);
}

function touchTask(rt: RuntimeTask): void {
  rt.task.updatedAt = new Date().toISOString();
  if (rt.task.startedAt) {
    rt.task.stats.elapsedMs = Math.max(0, Date.now() - new Date(rt.task.startedAt).getTime());
  }
}

/** 漏洞等级 → 资产风险等级：存在严重漏洞即严重，否则任意其余漏洞统一为高危 */
function resolveAssetRisk(findings: VulnFinding[]): RiskLevel | null {
  if (findings.some((finding) => finding.risk === 'critical')) return 'critical';
  if (findings.length > 0) return 'high';
  return null;
}

function riskSyncReason(taskId: string, findings: VulnFinding[]): string {
  const counts = { critical: 0, high: 0, medium: 0, low: 0 };
  findings.forEach((finding) => {
    counts[finding.risk] += 1;
  });
  return `漏洞扫描同步（来源任务 ${taskId}）：严重 ${counts.critical} 个、高危 ${counts.high} 个、中危 ${counts.medium} 个、低危 ${counts.low} 个`;
}

async function runTask(id: string): Promise<void> {
  const rt = runtime.get(id);
  if (!rt || rt.running) return;
  rt.running = true;
  rt.task.status = 'running';
  rt.task.startedAt = rt.task.startedAt ?? new Date().toISOString();
  rt.task.stats.currentTarget = undefined;
  await persist(rt);

  try {
    const assetList = await Promise.all(rt.task.config.assetIds.map((assetId) => getAsset(assetId)));
    const assets = assetList.filter((asset): asset is Asset => Boolean(asset));
    const pocs = rt.task.config.pocIds
      .map((pocId) => VULN_POCS.find((poc) => poc.id === pocId))
      .filter((poc): poc is VulnPoc => Boolean(poc));
    const { targets, filtered } = buildTargets(assets);
    if (filtered.length > 0) {
      const details = filtered.map((item) => `${item.asset.name}（${item.reason}）`).join('；');
      console.log(`[vuln] ${rt.task.id} 已过滤 ${filtered.length} 个不合规资产：${details}`);
    }
    const total = targets.length;
    rt.task.stats.totalAssets = total;
    rt.task.stats.filteredAssets = Math.max(rt.task.stats.filteredAssets ?? 0, filtered.length);
    rt.task.stats.pendingAssets = total;
    await persist(rt);

    if (total === 0) {
      rt.task.status = 'failed';
      rt.task.message =
        assets.length === 0
          ? '所选资产已不存在，无法执行扫描'
          : '所选资产均不符合扫描目标规范（仅支持完整域名或 IP:端口）';
      rt.task.finishedAt = new Date().toISOString();
      await persist(rt);
      return;
    }

    let cursor = 0;
    const worker = async () => {
      while (cursor < targets.length) {
        if (rt.stopped) return;
        if (!(await waitWhilePaused(rt))) return;
        const target = targets[cursor];
        cursor += 1;
        if (!target) return;

        rt.task.stats.currentTarget = target.label;
        const previousResultsLength = rt.task.results.length;
        const previousStats: VulnTaskStats = { ...rt.task.stats };
        let findings: VulnFinding[] = [];
        let scanned = false;
        try {
          findings = await withTimeout(
            scanTarget(rt, target, pocs),
            rt.task.config.timeoutMs,
          );
          // 终止信号可能在对当前资产检测期间到达，此时不再计入结果与进度
          if (rt.stopped) return;
          rt.task.results.push(...findings);
          scanned = true;
        } catch (error) {
          if (rt.stopped) return;
          rt.task.stats.failedAssets += 1;
          if (error instanceof TargetTimeoutError) {
            rt.task.message = `部分资产扫描超时（${target.label}），已跳过`;
          }
        }
        if (rt.stopped) return;
        rt.task.stats.scannedAssets += 1;
        rt.task.stats.pendingAssets = Math.max(0, total - rt.task.stats.scannedAssets);
        rt.task.stats.findings = rt.task.results.length;
        rt.task.stats.vulnerableAssets = new Set(rt.task.results.map((item) => item.assetId)).size;
        rt.task.stats.progress = Math.round((rt.task.stats.scannedAssets / total) * 100);
        rt.task.stats.currentTarget = cursor < total ? target.label : undefined;

        // 扫描结果、资产风险等级与审计日志在同一事务内提交
        const nextRisk = scanned ? resolveAssetRisk(findings) : null;
        const updates = nextRisk
          ? [
              {
                assetId: target.asset.id,
                risk: nextRisk,
                reason: riskSyncReason(rt.task.id, findings),
                actor: rt.task.operator,
              },
            ]
          : [];
        touchTask(rt);
        try {
          const changes = await commitVulnScanStep(rt.task, updates);
          changes.forEach((change) => {
            console.log(
              `[vuln] ${change.assetName} 风险等级同步：${change.from} → ${change.to}（${rt.task.id}）`,
            );
          });
        } catch (error) {
          // 事务失败时回滚内存状态，避免出现“结果已写入、风险未同步”
          rt.task.results.length = previousResultsLength;
          rt.task.stats = previousStats;
          throw error;
        }
      }
    };

    const workers = Array.from(
      { length: Math.min(rt.task.config.threads, total) },
      () => worker(),
    );
    await Promise.all(workers);

    if (!rt.stopped) {
      rt.task.status = 'completed';
      rt.task.stats.currentTarget = undefined;
      rt.task.stats.progress = 100;
      rt.task.stats.pendingAssets = 0;
      rt.task.finishedAt = new Date().toISOString();
      rt.task.message =
        rt.task.results.length > 0
          ? `扫描完成，共发现 ${rt.task.results.length} 个漏洞`
          : '扫描完成，未发现匹配漏洞';
      await persist(rt);
    }
  } catch (error) {
    rt.task.status = 'failed';
    rt.task.message = error instanceof Error ? error.message : '扫描执行失败';
    rt.task.finishedAt = new Date().toISOString();
    await persist(rt);
  } finally {
    rt.running = false;
    runtime.delete(id);
  }
}

function snapshot(task: VulnTask): VulnTask {
  const elapsed =
    task.startedAt && (task.status === 'running' || task.status === 'pending')
      ? Math.max(task.stats.elapsedMs, Date.now() - new Date(task.startedAt).getTime())
      : task.stats.elapsedMs;
  return {
    ...task,
    config: { ...task.config, assetIds: [...task.config.assetIds], pocIds: [...task.config.pocIds] },
    stats: { ...task.stats, elapsedMs: elapsed },
    results: [...task.results],
  };
}

async function parseRequest(
  input: VulnScanRequest,
): Promise<{ assetIds: string[]; pocIds: string[]; threads: number; timeoutMs: number }> {
  const payload = input ?? ({} as VulnScanRequest);
  const assetIds = Array.from(
    new Set((Array.isArray(payload.assetIds) ? payload.assetIds : []).map((item) => String(item ?? '').trim()).filter(Boolean)),
  );
  if (assetIds.length === 0) throw new VulnScanError(400, '请至少选择一个资产');

  for (const assetId of assetIds) {
    if (!(await getAsset(assetId))) throw new VulnScanError(404, `资产不存在：${assetId}`);
  }

  const pocIds = Array.from(
    new Set((Array.isArray(payload.pocIds) ? payload.pocIds : []).map((item) => String(item ?? '').trim()).filter(Boolean)),
  );
  const validPocIds = pocIds.filter((pocId) => VULN_POCS.some((poc) => poc.id === pocId));
  if (validPocIds.length === 0) throw new VulnScanError(400, '请至少选择一个 POC / EXP 检测项');

  return {
    assetIds,
    pocIds: validPocIds,
    threads: clamp(Number(payload.threads ?? DEFAULT_THREADS), 1, MAX_THREADS),
    timeoutMs: clamp(Number(payload.timeoutMs ?? DEFAULT_TIMEOUT_MS), MIN_TIMEOUT_MS, MAX_TIMEOUT_MS),
  };
}

export async function createVulnTask(input: VulnScanRequest, operator?: string): Promise<VulnTask> {
  const { assetIds, pocIds, threads, timeoutMs } = await parseRequest(input);
  const assetList = await Promise.all(assetIds.map((assetId) => getAsset(assetId)));
  const assets = assetList.filter((asset): asset is Asset => Boolean(asset));

  // 创建任务前先完成目标格式校验与清洗，仅保留完整域名或 IP:端口
  const { targets, filtered } = buildTargets(assets);
  if (targets.length === 0) {
    const details = filtered.map((item) => `${item.asset.name}（${item.reason}）`).join('；');
    throw new VulnScanError(
      400,
      `所选 ${assetIds.length} 个资产均不符合扫描目标规范（仅支持完整域名或 IP:端口），已全部过滤${details ? `：${details}` : ''}`,
    );
  }
  if (filtered.length > 0) {
    const details = filtered.map((item) => `${item.asset.name}（${item.reason}）`).join('；');
    console.log(`[vuln] 新任务已过滤 ${filtered.length} 个不合规资产：${details}`);
  }

  const validAssetIds = targets.map((item) => item.asset.id);
  const now = new Date().toISOString();
  const stats: VulnTaskStats = {
    totalAssets: validAssetIds.length,
    filteredAssets: filtered.length,
    scannedAssets: 0,
    pendingAssets: validAssetIds.length,
    failedAssets: 0,
    vulnerableAssets: 0,
    findings: 0,
    progress: 0,
    elapsedMs: 0,
  };
  const config: VulnScanConfig = { assetIds: validAssetIds, threads, timeoutMs, pocIds };
  const task: VulnTask = {
    id: uid('vulnscan'),
    name: `漏洞扫描 · ${validAssetIds.length} 个资产 · ${now.slice(5, 16).replace('T', ' ')}`,
    status: 'pending',
    config,
    stats,
    results: [],
    operator,
    createdAt: now,
    updatedAt: now,
  };

  await insertVulnTask(task);
  runtime.set(task.id, { task, paused: false, stopped: false, running: false });
  void runTask(task.id);
  return snapshot(task);
}

export async function listVulnTaskSummaries(limit = 30): Promise<VulnTaskSummary[]> {
  return listVulnTasks(limit);
}

export async function getVulnTaskDetail(id: string): Promise<VulnTask> {
  const rt = runtime.get(id);
  const task = rt?.task ?? (await getVulnTask(id));
  if (!task) throw new VulnScanError(404, '扫描任务不存在');
  return snapshot(task);
}

export async function pauseVulnTask(id: string): Promise<VulnTask> {
  const rt = runtime.get(id);
  if (!rt) throw new VulnScanError(409, '任务已结束，无法暂停');
  rt.paused = true;
  rt.task.status = 'paused';
  rt.task.message = '任务已暂停，等待恢复';
  await persist(rt);
  return snapshot(rt.task);
}

export async function resumeVulnTask(id: string): Promise<VulnTask> {
  const rt = runtime.get(id);
  if (!rt) throw new VulnScanError(409, '任务已结束，无法继续');
  if (rt.stopped) throw new VulnScanError(409, '任务已终止，无法继续');
  rt.paused = false;
  rt.task.status = 'running';
  rt.task.message = undefined;
  await persist(rt);
  return snapshot(rt.task);
}

export async function stopVulnTask(id: string): Promise<VulnTask> {
  const rt = runtime.get(id);
  if (!rt) throw new VulnScanError(409, '任务已结束，无需终止');
  rt.stopped = true;
  rt.paused = false;
  rt.task.status = 'stopped';
  rt.task.message = '任务已被用户终止';
  rt.task.stats.currentTarget = undefined;
  rt.task.finishedAt = new Date().toISOString();
  await persist(rt);
  return snapshot(rt.task);
}

/** 删除历史扫描任务；运行中的任务需先终止，避免删除后仍继续写入结果 */
export async function deleteVulnTask(id: string): Promise<void> {
  const rt = runtime.get(id);
  if (rt && (rt.task.status === 'pending' || rt.task.status === 'running' || rt.task.status === 'paused')) {
    throw new VulnScanError(409, '任务仍在执行，请先终止后再删除');
  }
  if (!(await removeVulnTask(id))) throw new VulnScanError(404, '任务不存在');
  if (rt) {
    rt.stopped = true;
    runtime.delete(id);
  }
}

/** 服务启动时把上次未完成的任务标记为中断，避免历史记录长期停留在运行中 */
export async function recoverVulnTasks(): Promise<void> {
  const count = await markInterruptedVulnTasks();
  if (count > 0) console.log(`[vuln] 已将 ${count} 个未完成漏洞扫描任务标记为中断`);
}
