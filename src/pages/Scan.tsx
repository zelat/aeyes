import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  ChevronUp,
  RefreshCw,
  ScanSearch,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { api } from '../api/client';
import { useAssets } from '../store/AssetsContext';
import { EmptyState, Panel, Toast, type ToastTone } from '../components/ui';
import { RISK_META, TYPE_META, formatDateTime } from '../constants';
import type {
  Asset,
  ScanFinding,
  ScanInsertedAsset,
  ScanPayload,
  ScanReport,
  ScanResult,
  ScanRunInput,
  ScanStatus,
} from '../types';

const PAGE_SIZES = [10, 20, 50];
/** 扫描并发数，避免短时间内对上游发起过多请求（服务端另有节流与 429 重试） */
const CONCURRENCY = 2;
const DOMAIN_PATTERN = /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
const IPV4_PATTERN = /^(?:\d{1,3}\.){3}\d{1,3}$/;

type SortKey = keyof ScanFinding;

function normalizeDomain(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '');
}

function isValidIp(value: string): boolean {
  if (IPV4_PATTERN.test(value)) {
    return value.split('.').every((part) => Number(part) <= 255);
  }
  return value.includes(':') && /^[0-9a-fA-F:]+$/.test(value);
}

export function Scan() {
  const { assets, refresh } = useAssets();

  const [status, setStatus] = useState<ScanStatus | null>(null);
  const [running, setRunning] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [progress, setProgress] = useState<{ done: number; total: number; current: string } | null>(null);
  const [lastDuration, setLastDuration] = useState(0);
  const [lastScanAt, setLastScanAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ScanResult | null>(null);
  const [toast, setToast] = useState<{ message: string; tone: ToastTone } | null>(null);
  const [report, setReport] = useState<ScanReport | null>(null);
  const [processing, setProcessing] = useState(false);
  const [processError, setProcessError] = useState<string | null>(null);
  const startedAtRef = useRef(0);
  const lastPayloadRef = useRef<ScanRunInput | null>(null);

  const [keyword, setKeyword] = useState('');
  const [protocol, setProtocol] = useState('all');
  const [pageSize, setPageSize] = useState(10);
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'host', dir: 'asc' });

  // 读取后端 FOFA 配置状态，用于提示凭证缺失等边界情况
  useEffect(() => {
    let alive = true;
    api
      .fofaStatus()
      .then((data) => {
        if (alive) setStatus(data);
      })
      .catch(() => {
        if (alive) setStatus(null);
      });
    return () => {
      alive = false;
    };
  }, []);

  // 页面刷新后恢复最近一次扫描结果与处理报告（来源：scan_runs 留痕）
  useEffect(() => {
    let alive = true;
    api
      .latestScan()
      .then((snapshot) => {
        if (!alive || !snapshot || !snapshot.report) return;
        setResult({
          query: snapshot.query,
          total: snapshot.total,
          limited: snapshot.limited,
          fetchedAt: snapshot.finishedAt,
          results: snapshot.results,
        });
        setReport(snapshot.report);
        setLastScanAt(snapshot.finishedAt);
        setLastDuration(
          Math.max(
            0,
            (new Date(snapshot.finishedAt).getTime() - new Date(snapshot.startedAt).getTime()) / 1000,
          ),
        );
      })
      .catch(() => {
        // 恢复失败不阻塞正常扫描
      });
    return () => {
      alive = false;
    };
  }, []);

  // 扫描进行中实时刷新已用时长
  useEffect(() => {
    if (!running) return;
    const startedAt = Date.now();
    setElapsedMs(0);
    const timer = window.setInterval(() => setElapsedMs(Date.now() - startedAt), 100);
    return () => window.clearInterval(timer);
  }, [running]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    setPage(1);
  }, [keyword, protocol, pageSize, sort]);

  // 默认扫描范围：资产清单中全部一级域名、二级域名与 IP 资产
  const scanScope = useMemo(() => {
    const targets: { id: string; label: string; payload: ScanPayload }[] = [];
    const counts = { root: 0, sub: 0, ip: 0 };
    let skipped = 0;

    assets.forEach((asset: Asset) => {
      if (asset.type === 'root-domain' || asset.type === 'sub-domain') {
        const domain = normalizeDomain(asset.name);
        if (!DOMAIN_PATTERN.test(domain)) {
          skipped += 1;
          return;
        }
        if (asset.type === 'root-domain') counts.root += 1;
        else counts.sub += 1;
        targets.push({ id: asset.id, label: domain, payload: { dimension: asset.type, target: domain } });
        return;
      }
      if (asset.type === 'ip') {
        const ip = String(asset.attributes.address ?? asset.name).trim();
        if (!isValidIp(ip)) {
          skipped += 1;
          return;
        }
        counts.ip += 1;
        targets.push({ id: asset.id, label: ip, payload: { dimension: 'ip-port', ip } });
      }
    });

    return { targets, counts, skipped };
  }, [assets]);

  const protocols = useMemo(
    () =>
      Array.from(new Set((result?.results ?? []).map((item) => item.protocol).filter(Boolean))).sort((a, b) =>
        a.localeCompare(b, 'en'),
      ),
    [result],
  );

  // 扫描条目 → 本次新增资产明细（合并表格用）
  const { reportItems, reportEndpointItems } = useMemo(() => {
    const exact = new Map<string, ScanInsertedAsset[]>();
    // 同 ip:port 存在多条时记为不确定，避免串行错配
    const endpoint = new Map<string, ScanInsertedAsset[] | null>();
    (report?.items ?? []).forEach((item) => {
      exact.set(`${item.host}|${item.ip}|${item.port}|${item.protocol}`, item.created);
      const endpointKey = `${item.ip}|${item.port}`;
      endpoint.set(endpointKey, endpoint.has(endpointKey) ? null : item.created);
    });
    return { reportItems: exact, reportEndpointItems: endpoint };
  }, [report]);

  const createdOf = (item: ScanFinding) =>
    reportItems.get(`${item.host}|${item.ip}|${item.port}|${item.protocol}`) ??
    reportEndpointItems.get(`${item.ip}|${item.port}`) ??
    [];

  const filtered = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    const list = (result?.results ?? []).filter((item) => {
      if (protocol !== 'all' && item.protocol !== protocol) return false;
      if (!query) return true;
      const created = createdOf(item);
      const createdText = created
        .map((asset) => `${asset.name} ${TYPE_META[asset.type]?.label ?? asset.type} 高危 影子资产`)
        .join(' ');
      return [item.host, item.ip, item.port, item.protocol, item.title, item.domain, item.server, item.country, item.region, item.city, createdText]
        .join(' ')
        .toLowerCase()
        .includes(query);
    });
    const dir = sort.dir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      if (sort.key === 'port') return ((Number(a.port) || 0) - (Number(b.port) || 0)) * dir;
      return String(a[sort.key] ?? '').localeCompare(String(b[sort.key] ?? ''), 'zh-Hans-CN', { numeric: true }) * dir;
    });
  }, [result, keyword, protocol, sort, reportItems, reportEndpointItems]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const current = Math.min(page, totalPages);
  const rows = filtered.slice((current - 1) * pageSize, current * pageSize);

  // 扫描完成后自动处理：原始留痕 → 比对资产清单 → 影子资产入库（高危）→ 输出报告
  const processResult = async (payload: ScanRunInput) => {
    setProcessing(true);
    setProcessError(null);
    lastPayloadRef.current = payload;
    try {
      const data = await api.processScan(payload);
      setReport(data);
      await refresh();
      setToast({
        message: `处理完成：新增影子资产 ${data.insertedAssets} 个，高危标记 ${data.highRiskMarked}/${data.insertedAssets}`,
        tone: 'success',
      });
    } catch (processFailure) {
      const message = processFailure instanceof Error ? processFailure.message : '扫描结果处理失败';
      setProcessError(message);
      setToast({ message: `结果处理失败：${message}`, tone: 'danger' });
    } finally {
      setProcessing(false);
    }
  };

  const startScan = async () => {
    if (running) return;
    const { targets, counts } = scanScope;
    if (targets.length === 0) {
      setError('资产清单中暂无可扫描资产，请先录入一级域名、二级域名或 IP 资产');
      return;
    }

    setError(null);
    setReport(null);
    setProcessError(null);
    lastPayloadRef.current = null;
    setRunning(true);
    setProgress({ done: 0, total: targets.length, current: targets[0].label });
    startedAtRef.current = Date.now();

    const merged: ScanFinding[] = [];
    const seen = new Set<string>();
    const failures: string[] = [];
    let total = 0;
    let limited = false;

    try {
      for (let index = 0; index < targets.length; index += CONCURRENCY) {
        const batch = targets.slice(index, index + CONCURRENCY);
        setProgress({ done: index, total: targets.length, current: batch[0].label });
        const settled = await Promise.allSettled(batch.map((item) => api.scan(item.payload)));
        settled.forEach((outcome, offset) => {
          if (outcome.status === 'fulfilled') {
            const data = outcome.value;
            total += data.total;
            limited = limited || data.limited;
            data.results.forEach((finding) => {
              const dedupeKey = `${finding.host}|${finding.ip}|${finding.port}|${finding.protocol}`;
              if (seen.has(dedupeKey)) return;
              seen.add(dedupeKey);
              merged.push(finding);
            });
          } else {
            const message = outcome.reason instanceof Error ? outcome.reason.message : '扫描失败';
            failures.push(`${batch[offset].label}：${message}`);
          }
        });
        setProgress({
          done: Math.min(index + batch.length, targets.length),
          total: targets.length,
          current: batch[batch.length - 1].label,
        });
      }

      if (merged.length === 0 && failures.length > 0) {
        const message = `扫描失败：${failures[0]}${failures.length > 1 ? `（共 ${failures.length} 个目标失败）` : ''}`;
        setError(message);
        setToast({ message, tone: 'danger' });
        return;
      }

      const summary: ScanResult = {
        query: `资产清单 ${targets.length} 个目标（一级域名 ${counts.root} · 二级域名 ${counts.sub} · IP ${counts.ip}）`,
        total,
        limited,
        fetchedAt: new Date().toISOString(),
        results: merged,
      };
      setResult(summary);
      setLastDuration((Date.now() - startedAtRef.current) / 1000);
      setLastScanAt(summary.fetchedAt);
      setKeyword('');
      setProtocol('all');
      setPage(1);

      if (failures.length > 0) {
        const preview = failures.slice(0, 3).join('；');
        const extra = failures.length > 3 ? ` 等 ${failures.length} 个目标` : '';
        setError(`${failures.length} 个目标扫描失败，已展示其余目标的结果：${preview}${extra}`);
        setToast({ message: `扫描完成，${failures.length} 个目标失败`, tone: 'danger' });
      } else {
        setToast({ message: `扫描完成，命中 ${total} 条结果`, tone: 'success' });
      }

      if (merged.length > 0) {
        void processResult({
          query: summary.query,
          scope: { root: counts.root, sub: counts.sub, ip: counts.ip, total: targets.length },
          startedAt: new Date(startedAtRef.current).toISOString(),
          fetchedAt: summary.fetchedAt,
          total: summary.total,
          limited: summary.limited,
          results: merged,
        });
      } else {
        setToast({ message: '扫描完成，未发现任何资产', tone: 'success' });
      }
    } finally {
      setRunning(false);
      setProgress(null);
    }
  };

  const toggleSort = (key: SortKey) => {
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }));
  };

  const sortHeader = (key: SortKey, label: string) => {
    const active = sort.key === key;
    return (
      <th className={`sort-th${active ? ' active' : ''}`} onClick={() => toggleSort(key)}>
        {label}
        {active ? (
          sort.dir === 'asc' ? (
            <ChevronUp size={11} />
          ) : (
            <ChevronDown size={11} />
          )
        ) : (
          <ChevronsUpDown size={11} />
        )}
      </th>
    );
  };

  const configured = status?.configured ?? true;
  const hasFilter = keyword.trim() !== '' || protocol !== 'all';
  const { counts, skipped } = scanScope;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>资产扫描</h1>
          <p>
            点击「开始扫描」自动覆盖资产清单中的一级域名、二级域名与 IP 资产；扫描完成后自动比对清单，未收录资产将作为影子资产入库并标记为高危。
          </p>
        </div>
        <div className="page-head-actions">
          {status && <span className="pill mono">{status.configured ? 'FOFA 已授权' : 'FOFA 未配置'}</span>}
          {lastScanAt && <span className="pill mono">最近扫描 {formatDateTime(lastScanAt)}</span>}
        </div>
      </div>

      <Panel title="扫描任务" sub="默认扫描资产清单中的全部一级域名、二级域名与 IP 资产，无需额外配置">
        <div className="scan-form">
          <div className="scan-scope">
            {scanScope.targets.length === 0 ? (
              <span className="hint">资产清单中暂无可扫描资产，请先录入一级域名、二级域名或 IP 资产</span>
            ) : (
              <>
                <span className="tag">一级域名 {counts.root}</span>
                <span className="tag">二级域名 {counts.sub}</span>
                <span className="tag">IP {counts.ip}</span>
                <span className="hint">
                  共 {scanScope.targets.length} 个扫描目标
                  {skipped > 0 ? `，已跳过 ${skipped} 条格式异常的资产` : ''}
                </span>
              </>
            )}
          </div>
          <button
            className="btn btn-primary"
            type="button"
            disabled={running || !configured || scanScope.targets.length === 0}
            onClick={() => void startScan()}
          >
            {running ? <span className="spinner" /> : <ScanSearch size={13} />}
            {running ? '扫描中…' : '开始扫描'}
          </button>
        </div>

        {status && !status.configured && (
          <div className="scan-alert warn">
            <AlertTriangle size={14} />
            <div>
              <strong>尚未配置 FOFA 凭证</strong>
              <p>
                请在项目根目录 <code>.env</code> 中填写 <code>FOFA_EMAIL</code> 与 <code>FOFA_KEY</code>
                （可选 <code>FOFA_BASE_URL</code> 指向自建的 FofaMap REST 服务），重启 API 服务后即可扫描。
              </p>
            </div>
          </div>
        )}

        {error && (
          <div className="scan-alert error">
            <AlertTriangle size={14} />
            <div>
              <strong>扫描异常</strong>
              <p>{error}</p>
            </div>
          </div>
        )}

        {processing && (
          <div className="scan-status-bar">
            <span className="spinner" />
            <span>正在处理扫描结果：比对资产清单并写入影子资产…</span>
          </div>
        )}

        {processError && (
          <div className="scan-alert error">
            <AlertTriangle size={14} />
            <div>
              <strong>结果处理失败</strong>
              <p>{processError}</p>
              {lastPayloadRef.current && (
                <button
                  className="btn btn-sm"
                  style={{ marginTop: 8 }}
                  onClick={() => {
                    const payload = lastPayloadRef.current;
                    if (payload) void processResult(payload);
                  }}
                >
                  <RefreshCw size={12} /> 重试处理
                </button>
              )}
            </div>
          </div>
        )}

        {running ? (
          <div className="scan-status-bar">
            <span className="spinner" />
            <span>
              正在扫描 {progress ? `${progress.done}/${progress.total}` : ''} 个目标 · 当前 {progress?.current ?? '—'} ·
              已用时 {(elapsedMs / 1000).toFixed(1)}s
            </span>
          </div>
        ) : (
          result && (
            <div className="scan-status-bar">
              <ShieldCheck size={13} style={{ color: '#4ade80' }} />
              <span>
                扫描完成 · 用时 {lastDuration.toFixed(1)}s · 命中合计 {result.total} 条 · 去重后 {result.results.length} 条
                {result.limited ? '（受上限限制）' : ''}
              </span>
            </div>
          )
        )}
      </Panel>

      {report && (
        <Panel
          title="处理报告"
          sub="本次扫描结果已完成原始留痕、资产清单比对与影子资产入库"
          right={<span className="pill mono">{report.scanId}</span>}
        >
          <div className="scan-report-grid">
            <div className="scan-report-item">
              <span>扫描时间</span>
              <strong>{formatDateTime(report.scanTime)}</strong>
            </div>
            <div className="scan-report-item">
              <span>扫描范围</span>
              <strong>
                {report.scope
                  ? `一级域名 ${report.scope.root} · 二级域名 ${report.scope.sub} · IP ${report.scope.ip}（共 ${report.scope.total} 个目标）`
                  : '—'}
              </strong>
            </div>
            <div className="scan-report-item">
              <span>扫描资产总数</span>
              <strong>
                {report.scannedEntries} 条
                {report.rawEntries !== report.scannedEntries ? `（原始 ${report.rawEntries} 条）` : ''}
              </strong>
            </div>
            <div className="scan-report-item">
              <span>匹配已有资产</span>
              <strong>{report.matchedEntries} 条</strong>
            </div>
            <div className="scan-report-item">
              <span>新增录入资产</span>
              <strong>
                {report.insertedAssets} 个
                {Object.keys(report.insertedByType).length > 0
                  ? `（${Object.entries(report.insertedByType)
                      .map(([type, count]) => `${TYPE_META[type as Asset['type']]?.label ?? type} ${count}`)
                      .join(' · ')}）`
                  : ''}
              </strong>
            </div>
            <div className="scan-report-item">
              <span>高危标记完成情况</span>
              <strong>
                {report.highRiskMarked}/{report.insertedAssets}{' '}
                {report.highRiskVerified ? '已校验' : '校验异常'}
              </strong>
            </div>
          </div>
          <div className="scan-report-actions">
            <span className="hint">
              新增资产已打上「影子资产」标签并标记为高危，可在下方统一结果表中查看，或前往资产清单筛选。
            </span>
            <Link className="btn btn-sm" to="/assets">
              前往资产清单
            </Link>
          </div>
        </Panel>
      )}

      <Panel
        title="扫描结果"
        sub="扫描结果与新增资产明细合并展示，支持排序、筛选与分页"
        right={result ? <span className="pill mono">{filtered.length} / {result.results.length} 条</span> : undefined}
        noBody
      >
        <div className="toolbar">
          <div className="search-field">
            <Search size={13} />
            <input
              className="filter-input"
              value={keyword}
              placeholder="搜索 host、IP、标题或新增资产…"
              onChange={(event) => setKeyword(event.target.value)}
            />
          </div>
          <select className="filter-select" value={protocol} onChange={(event) => setProtocol(event.target.value)}>
            <option value="all">全部协议</option>
            {protocols.map((item) => (
              <option key={item} value={item}>
                {item.toUpperCase()}
              </option>
            ))}
          </select>
          <select
            className="filter-select"
            value={pageSize}
            onChange={(event) => setPageSize(Number(event.target.value))}
          >
            {PAGE_SIZES.map((size) => (
              <option key={size} value={size}>
                每页 {size} 条
              </option>
            ))}
          </select>
          <div className="spacer" />
          {hasFilter && (
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setKeyword('');
                setProtocol('all');
              }}
            >
              清空筛选
            </button>
          )}
        </div>

        {!result ? (
          <EmptyState title="尚未开始扫描" description="点击上方「开始扫描」，系统将自动扫描资产清单中的全部域名与 IP 资产。" />
        ) : result.results.length === 0 ? (
          <EmptyState title="未发现匹配资产" description="本次扫描未返回结果，可稍后重试或检查 FOFA 账号权限。" />
        ) : filtered.length === 0 ? (
          <EmptyState
            title="没有匹配的结果"
            description="当前关键词或协议筛选下无匹配资产，可清空筛选后重试。"
            action={
              <button
                className="btn btn-sm"
                onClick={() => {
                  setKeyword('');
                  setProtocol('all');
                }}
              >
                清空筛选
              </button>
            }
          />
        ) : (
          <>
            <div className="table-wrap">
              <table className="data-table scan-result-table">
                <thead>
                  <tr>
                    {sortHeader('host', 'Host')}
                    {sortHeader('domain', '域名')}
                    {sortHeader('ip', 'IP')}
                    {sortHeader('port', '端口')}
                    {sortHeader('protocol', '协议')}
                    {sortHeader('title', '标题')}
                    {sortHeader('server', '服务器')}
                    {sortHeader('country', '地区')}
                    <th>新增资产</th>
                    <th>风险标记</th>
                    <th>影子资产</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((item, index) => {
                    const location = [item.country, item.region, item.city].filter(Boolean).join(' · ');
                    const created = createdOf(item);
                    return (
                      <tr key={`${item.host}-${item.ip}-${item.port}-${index}`}>
                        <td className="mono cell-strong" title={item.host}>
                          <div className="scan-cell">{item.host || '—'}</div>
                        </td>
                        <td className="mono" title={item.domain}>
                          <div className="scan-cell">{item.domain || '—'}</div>
                        </td>
                        <td className="mono">{item.ip || '—'}</td>
                        <td className="mono">{item.port || '—'}</td>
                        <td>
                          <span className="tag">{item.protocol ? item.protocol.toUpperCase() : '—'}</span>
                        </td>
                        <td>
                          <div className="scan-title-cell" title={item.title}>
                            {item.title || '—'}
                          </div>
                        </td>
                        <td className="mono" title={item.server}>
                          <div className="scan-cell">{item.server || '—'}</div>
                        </td>
                        <td title={location}>
                          <div className="scan-cell">{location || '—'}</div>
                        </td>
                        <td>
                          {created.length === 0 ? (
                            <span className="subtle">—</span>
                          ) : (
                            <div className="scan-created">
                              {created.map((asset) => (
                                <span key={asset.id} className="scan-created-line" title={`${asset.name}（${TYPE_META[asset.type]?.label ?? asset.type}）`}>
                                  <em>{TYPE_META[asset.type]?.label ?? asset.type}</em>
                                  {asset.name}
                                </span>
                              ))}
                            </div>
                          )}
                        </td>
                        <td>
                          {created.length > 0 ? (
                            <span className="tag" style={{ color: RISK_META.high.color }}>
                              {RISK_META.high.label}
                            </span>
                          ) : (
                            <span className="subtle">—</span>
                          )}
                        </td>
                        <td>
                          {created.length > 0 ? <span className="tag">影子资产</span> : <span className="subtle">—</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="hstack" style={{ padding: '10px 14px', borderTop: '1px solid var(--surface-divider)' }}>
              <span className="subtle" style={{ fontSize: 11 }}>
                显示第 {(current - 1) * pageSize + 1}-{Math.min(current * pageSize, filtered.length)} 条，共{' '}
                {filtered.length} 条
              </span>
              <div className="spacer" style={{ flex: 1 }} />
              <button className="btn btn-sm" disabled={current <= 1} onClick={() => setPage(current - 1)}>
                <ChevronLeft size={12} /> 上一页
              </button>
              <span className="mono subtle" style={{ fontSize: 11 }}>
                {current} / {totalPages}
              </span>
              <button className="btn btn-sm" disabled={current >= totalPages} onClick={() => setPage(current + 1)}>
                下一页 <ChevronRight size={12} />
              </button>
            </div>
          </>
        )}
      </Panel>

      {toast && <Toast message={toast.message} tone={toast.tone} />}
    </>
  );
}
