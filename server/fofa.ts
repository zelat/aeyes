import type { ScanDimension, ScanFinding, ScanPayload, ScanResult } from '../src/types';

/**
 * 资产扫描 / FOFA 检索代理。
 *
 * FofaMap（https://github.com/asaotomo/FofaMap）本身是命令行工具，其数据来源为 FOFA 检索接口。
 * 这里默认直接调用 FOFA RESTful 检索接口；若自建了兼容 FofaMap 的 REST 服务，
 * 可通过 FOFA_BASE_URL 指向该服务（需兼容 email/key/qbase64/fields/page/size 参数与返回结构）。
 *
 * 环境变量：
 * - FOFA_EMAIL / FOFA_KEY：FOFA 账号凭证（必填）
 * - FOFA_BASE_URL：检索接口地址，默认 https://fofa.info/api/v1/search/all
 * - FOFA_TIMEOUT_MS：单次上游请求超时，默认 15000
 * - FOFA_PAGE_SIZE：上游分页大小，默认 100（上限 10000）
 * - FOFA_MAX_RESULTS：单次扫描最多拉取条数，默认 300（上限 3000）
 */
const FOFA_EMAIL = (process.env.FOFA_EMAIL ?? '').trim();
const FOFA_KEY = (process.env.FOFA_KEY ?? '').trim();
const FOFA_BASE_URL = (process.env.FOFA_BASE_URL ?? 'https://fofa.info/api/v1/search/all').trim();
const FOFA_TIMEOUT_MS = clamp(Number(process.env.FOFA_TIMEOUT_MS ?? 15000), 3000, 120000);
const FOFA_PAGE_SIZE = clamp(Number(process.env.FOFA_PAGE_SIZE ?? 100), 1, 10000);
const FOFA_MAX_RESULTS = clamp(Number(process.env.FOFA_MAX_RESULTS ?? 300), 1, 3000);
/** 上游请求最小间隔，避免多目标并发扫描触发 FOFA 频率限制（429） */
const FOFA_MIN_INTERVAL_MS = clamp(Number(process.env.FOFA_MIN_INTERVAL_MS ?? 1500), 0, 60000);
/** 429 / 5xx / 网络异常的最大重试次数 */
const FOFA_MAX_RETRIES = clamp(Number(process.env.FOFA_MAX_RETRIES ?? 3), 0, 5);
/** 重试退避基准，实际延迟按指数增长 */
const FOFA_RETRY_BASE_MS = clamp(Number(process.env.FOFA_RETRY_BASE_MS ?? 1500), 200, 30000);
const FOFA_MAX_RETRY_DELAY_MS = 30000;

const FIELDS = [
  'host',
  'ip',
  'port',
  'protocol',
  'title',
  'domain',
  'server',
  'country_name',
  'region',
  'city',
] as const;
const DOMAIN_PATTERN = /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
const IPV4_PATTERN = /^(?:\d{1,3}\.){3}\d{1,3}$/;

export class FofaError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** 可重试的上游错误：429 限流、5xx 与网络抖动 */
class FofaRetryableError extends FofaError {
  retryAfterMs: number;

  constructor(status: number, message: string, retryAfterMs: number) {
    super(status, message);
    this.retryAfterMs = retryAfterMs;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 全局请求节流：为每次上游请求预留起始时间。
 * 多目标并发扫描时共享同一队列，避免短时间内连续请求触发 FOFA 频率限制。
 */
let nextSlotAt = 0;
let slotChain: Promise<void> = Promise.resolve();

function waitForSlot(): Promise<void> {
  const task = slotChain.then(async () => {
    const delay = nextSlotAt - Date.now();
    if (delay > 0) await sleep(delay);
    nextSlotAt = Date.now() + FOFA_MIN_INTERVAL_MS;
  });
  slotChain = task.catch(() => undefined);
  return task;
}

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - Date.now()) : null;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(Math.max(Math.trunc(value), min), max);
}

function isValidIp(value: string): boolean {
  if (IPV4_PATTERN.test(value)) {
    return value.split('.').every((part) => Number(part) <= 255);
  }
  return value.includes(':') && /^[0-9a-fA-F:]+$/.test(value);
}

export function getFofaStatus() {
  return {
    configured: Boolean(FOFA_EMAIL && FOFA_KEY),
    baseUrl: FOFA_BASE_URL,
    timeoutMs: FOFA_TIMEOUT_MS,
    maxResults: FOFA_MAX_RESULTS,
  };
}

/** 校验并解析前端提交的探测参数 */
function parsePayload(body: unknown): ScanPayload {
  const input = (body ?? {}) as Record<string, unknown>;
  const dimension = String(input.dimension ?? '') as ScanDimension;
  if (dimension === 'root-domain' || dimension === 'sub-domain') {
    const target = String(input.target ?? '')
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '');
    if (!target) throw new FofaError(400, '请输入要探测的域名');
    if (!DOMAIN_PATTERN.test(target)) throw new FofaError(400, '域名格式不合法，示例：example.com');
    return { dimension, target };
  }
  if (dimension === 'ip-port') {
    const ip = String(input.ip ?? '').trim();
    const port = String(input.port ?? '').trim();
    if (!ip) throw new FofaError(400, '请输入要探测的 IP 地址');
    if (!isValidIp(ip)) throw new FofaError(400, 'IP 地址格式不合法');
    // 端口可选：不指定端口时按 IP 覆盖其全部端口
    if (!port) return { dimension, ip };
    const portNumber = Number(port);
    if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
      throw new FofaError(400, '端口需为 1-65535 之间的整数');
    }
    return { dimension, ip, port: String(portNumber) };
  }
  throw new FofaError(400, '探测维度不合法');
}

/** 依据探测维度构造 FOFA 查询语句 */
export function buildFofaQuery(payload: ScanPayload): string {
  const escape = (value: string) => value.replace(/["\\]/g, '');
  switch (payload.dimension) {
    case 'root-domain':
      // FOFA 的 domain 语法会覆盖该主域名下的全部子域
      return `domain="${escape(payload.target ?? '')}"`;
    case 'sub-domain':
      return `host="${escape(payload.target ?? '')}"`;
    case 'ip-port':
      return payload.port
        ? `ip="${escape(payload.ip ?? '')}" && port="${escape(payload.port)}"`
        : `ip="${escape(payload.ip ?? '')}"`;
    default:
      throw new FofaError(400, '探测维度不合法');
  }
}

interface FofaResponse {
  error?: boolean;
  errmsg?: string;
  total?: number;
  results?: unknown[];
}

/** 上游错误信息映射为带语义的 HTTP 状态码 */
function mapUpstreamError(message: string): FofaError {
  const text = message || 'FOFA 返回未知错误';
  if (/权限|认证|鉴权|key|email|未开通|unauthor/i.test(text)) {
    return new FofaError(403, `FOFA 权限校验失败：${text}（请检查 FOFA_EMAIL / FOFA_KEY 及账号权限）`);
  }
  if (/频繁|too many|rate.?limit/i.test(text)) {
    return new FofaRetryableError(429, `FOFA 请求过于频繁：${text}`, FOFA_RETRY_BASE_MS);
  }
  if (/余额|积分|次数|额度|quota|limit/i.test(text)) {
    return new FofaError(429, `FOFA 查询额度不足：${text}`);
  }
  if (/超时|timeout/i.test(text)) {
    return new FofaError(504, `FOFA 上游请求超时：${text}`);
  }
  return new FofaError(400, `FOFA 检索失败：${text}`);
}

async function fetchPageOnce(url: URL): Promise<FofaResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FOFA_TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
    const text = await response.text();
    if (response.status === 429) {
      throw new FofaRetryableError(
        429,
        'FOFA 请求过于频繁（HTTP 429），请降低扫描并发或稍后重试',
        parseRetryAfter(response.headers.get('retry-after')) ?? FOFA_RETRY_BASE_MS,
      );
    }
    if (response.status === 401 || response.status === 403) {
      throw new FofaError(403, 'FOFA 权限校验失败，请检查 FOFA_EMAIL / FOFA_KEY 是否有效');
    }
    if (response.status >= 500) {
      throw new FofaRetryableError(502, `FOFA 服务异常（HTTP ${response.status}）`, FOFA_RETRY_BASE_MS);
    }
    if (!response.ok) {
      throw new FofaError(502, `FOFA 服务异常（HTTP ${response.status}）`);
    }
    let data: FofaResponse;
    try {
      data = JSON.parse(text) as FofaResponse;
    } catch {
      throw new FofaError(502, 'FOFA 返回了非 JSON 响应，请确认 FOFA_BASE_URL 是否正确');
    }
    if (data.error) {
      throw mapUpstreamError(String(data.errmsg ?? '未知错误'));
    }
    return data;
  } catch (error) {
    if (error instanceof FofaError) throw error;
    if ((error as Error)?.name === 'AbortError') {
      throw new FofaRetryableError(
        504,
        `FOFA 请求超时（超过 ${Math.round(FOFA_TIMEOUT_MS / 1000)} 秒），请缩小探测范围后重试`,
        FOFA_RETRY_BASE_MS,
      );
    }
    throw new FofaRetryableError(
      502,
      `无法连接 FOFA 服务：${(error as Error)?.message ?? '网络异常'}`,
      FOFA_RETRY_BASE_MS,
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 带节流与重试的上游请求：
 * 1. 每次请求前等待全局节流槽位，避免多目标并发触发频率限制；
 * 2. 遇到 429 / 5xx / 网络异常时按指数退避重试，优先遵循 Retry-After。
 */
async function fetchPage(url: URL): Promise<FofaResponse> {
  let attempt = 0;
  for (;;) {
    await waitForSlot();
    try {
      return await fetchPageOnce(url);
    } catch (error) {
      if (!(error instanceof FofaRetryableError) || attempt >= FOFA_MAX_RETRIES) throw error;
      const delay = Math.min(
        Math.max(error.retryAfterMs, FOFA_RETRY_BASE_MS * 2 ** attempt),
        FOFA_MAX_RETRY_DELAY_MS,
      );
      // 限流时全局冷却，让排队中的其他目标一并等待，避免继续打满配额
      nextSlotAt = Math.max(nextSlotAt, Date.now() + delay);
      console.warn(
        `[fofa] ${error.message}，${Math.round(delay)}ms 后重试（${attempt + 1}/${FOFA_MAX_RETRIES}）`,
      );
      await sleep(delay);
      attempt += 1;
    }
  }
}

function toFinding(row: unknown): ScanFinding | null {
  if (!Array.isArray(row)) return null;
  // FOFA 按请求的 fields 顺序返回数组，这里按同一顺序还原为对象
  const values: Record<string, string> = {};
  FIELDS.forEach((name, index) => {
    values[name] = String(row[index] ?? '').trim();
  });
  if (!values.host && !values.ip) return null;
  return {
    host: values.host,
    ip: values.ip,
    port: values.port,
    protocol: values.protocol,
    title: values.title,
    domain: values.domain,
    server: values.server,
    country: values.country_name,
    region: values.region,
    city: values.city,
  };
}

/** 执行一次资产探测，聚合多页结果后统一归一化返回 */
export async function runFofaScan(body: unknown): Promise<ScanResult> {
  const payload = parsePayload(body);
  const query = buildFofaQuery(payload);

  if (!FOFA_EMAIL || !FOFA_KEY) {
    throw new FofaError(
      503,
      '未配置 FOFA 凭证：请在服务端设置 FOFA_EMAIL 与 FOFA_KEY 环境变量后重启 API 服务',
    );
  }

  const qbase64 = Buffer.from(query, 'utf8').toString('base64');
  const results: ScanFinding[] = [];
  let knownTotal = 0;
  let page = 1;

  while (results.length < FOFA_MAX_RESULTS) {
    const size = Math.min(FOFA_PAGE_SIZE, FOFA_MAX_RESULTS - results.length);
    const url = new URL(FOFA_BASE_URL);
    url.searchParams.set('email', FOFA_EMAIL);
    url.searchParams.set('key', FOFA_KEY);
    url.searchParams.set('qbase64', qbase64);
    url.searchParams.set('fields', FIELDS.join(','));
    url.searchParams.set('page', String(page));
    url.searchParams.set('size', String(size));

    const data = await fetchPage(url);
    const rows = Array.isArray(data.results) ? data.results : [];
    // 部分 FOFA 部署不返回 total，此时以实际拉取数作为命中数
    const pageTotal = Number(data.total);
    if (Number.isFinite(pageTotal) && pageTotal > 0) knownTotal = pageTotal;
    rows.forEach((row) => {
      const finding = toFinding(row);
      if (finding) results.push(finding);
    });

    if (rows.length < size) break;
    if (knownTotal > 0 && results.length >= knownTotal) break;
    page += 1;
  }

  return {
    query,
    total: knownTotal > 0 ? knownTotal : results.length,
    limited: results.length >= FOFA_MAX_RESULTS || knownTotal > results.length,
    fetchedAt: new Date().toISOString(),
    results,
  };
}
