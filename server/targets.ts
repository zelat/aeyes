import { isIP } from 'node:net';
import type { Asset } from '../src/types';

/** 漏洞扫描工具接收的标准目标：完整域名，或 IP:端口 */
export interface NormalizedTarget {
  kind: 'domain' | 'ip-port';
  /** 最终传给漏扫工具的目标字符串 */
  target: string;
  domain?: string;
  ip?: string;
  port?: string;
}

export interface TargetResolution {
  target: NormalizedTarget | null;
  reason?: string;
}

const DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

function textOf(value: unknown): string {
  return String(value ?? '').trim();
}

/** 清洗并校验完整域名：补全协议头剥离、去路径/参数、小写、去尾点 */
export function normalizeDomain(value: unknown): string | null {
  let text = textOf(value).toLowerCase();
  if (!text) return null;

  text = text.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  text = text.split('/')[0].split('?')[0].split('#')[0];
  text = text.replace(/\.$/, '');

  if (!text || text.length > 253) return null;
  // 域名目标不允许携带端口、通配符、用户信息或 IP 地址
  if (text.includes(':') || text.includes('@') || text.includes('*')) return null;
  if (isIP(text) !== 0) return null;

  const labels = text.split('.');
  if (labels.length < 2) return null;
  if (!labels.every((label) => DOMAIN_LABEL.test(label))) return null;

  const tld = labels[labels.length - 1];
  if (!/[a-z]/.test(tld)) return null;
  return text;
}

function normalizeIp(value: unknown): string | null {
  let text = textOf(value);
  if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1);
  return isIP(text) !== 0 ? text : null;
}

function normalizePort(value: unknown): string | null {
  const text = textOf(value);
  if (!/^\d{1,5}$/.test(text)) return null;
  const port = Number(text);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return String(port);
}

/** 组合 IP 与端口，IPv6 统一使用 [ip]:port 形式 */
export function normalizeIpPort(ipValue: unknown, portValue: unknown): NormalizedTarget | null {
  const ip = normalizeIp(ipValue);
  const port = normalizePort(portValue);
  if (!ip || !port) return null;
  return {
    kind: 'ip-port',
    target: ip.includes(':') ? `[${ip}]:${port}` : `${ip}:${port}`,
    ip,
    port,
  };
}

/** 解析 "ip:port" 或 "[ipv6]:port" 字符串 */
export function normalizeIpPortText(value: unknown): NormalizedTarget | null {
  const text = textOf(value);
  if (!text) return null;

  const v6 = text.match(/^\[([0-9a-fA-F:]+)\]:(\d{1,5})$/);
  if (v6) return normalizeIpPort(v6[1], v6[2]);

  const v4 = text.match(/^([^:]+):(\d{1,5})$/);
  if (v4) return normalizeIpPort(v4[1], v4[2]);
  return null;
}

function domainTarget(value: unknown): NormalizedTarget | null {
  const domain = normalizeDomain(value);
  return domain ? { kind: 'domain', target: domain, domain } : null;
}

function looksLikeIp(value: unknown): boolean {
  const text = textOf(value).replace(/^\[|\]$/g, '');
  return isIP(text) !== 0;
}

/**
 * 从资产台账中提取并校验扫描目标。
 * 只接受完整域名或 IP:端口，其余统一返回过滤原因。
 */
export function resolveAssetTarget(asset: Asset): TargetResolution {
  const attrs = asset.attributes ?? {};

  // 优先使用结构化的 IP + 端口字段
  if (attrs.ip || attrs.number) {
    const target = normalizeIpPort(attrs.ip, attrs.number);
    if (target) return { target };
  }

  // address / name 中可能已包含 ip:port
  for (const value of [attrs.address, asset.name]) {
    const target = normalizeIpPortText(value);
    if (target) return { target };
  }

  // 域名候选字段，清洗 URL、路径等冗余信息
  for (const value of [attrs.endpoint, attrs.domain, attrs.address, asset.name]) {
    const target = domainTarget(value);
    if (target) return { target };
  }

  if (asset.type === 'port') {
    return { target: null, reason: '端口资产缺少合法的 IP 或端口号' };
  }
  if (asset.type === 'ip' || looksLikeIp(attrs.address) || looksLikeIp(asset.name)) {
    return { target: null, reason: 'IP 地址缺少端口号' };
  }
  if (attrs.number) {
    return { target: null, reason: '端口号不合法' };
  }
  return { target: null, reason: '不是完整域名或 IP:端口格式' };
}
