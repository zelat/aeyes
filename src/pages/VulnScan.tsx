import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bug,
  Filter,
  History,
  ListChecks,
  Pause,
  Play,
  RefreshCw,
  ScanSearch,
  Search,
  ShieldAlert,
  Square,
  Trash2,
} from 'lucide-react';
import { api } from '../api/client';
import { useAssets } from '../store/AssetsContext';
import { ConfirmDialog, EmptyState, Panel, RiskBadge, Toast, TypeChip, type ToastTone } from '../components/ui';
import { RISK_META, RISK_ORDER, TYPE_META, formatDateTime } from '../constants';
import type {
  Asset,
  AssetType,
  RiskLevel,
  VulnCatalog,
  VulnFinding,
  VulnPocGroup,
  VulnTask,
  VulnTaskStatus,
  VulnTaskSummary,
} from '../types';

const ACTIVE_STATUSES: VulnTaskStatus[] = ['pending', 'running', 'paused'];

/** 资产清单类型筛选仅展示可扫描的四类资产 */
const SCAN_ASSET_TYPES: AssetType[] = ['root-domain', 'sub-domain', 'ip', 'port'];

const STATUS_META: Record<VulnTaskStatus, { label: string; tone: string }> = {
  pending: { label: '等待中', tone: 'pending' },
  running: { label: '扫描中', tone: 'running' },
  paused: { label: '已暂停', tone: 'paused' },
  completed: { label: '已完成', tone: 'completed' },
  stopped: { label: '已终止', tone: 'stopped' },
  failed: { label: '失败', tone: 'failed' },
};

function targetOf(asset: Asset): string {
  const attrs = asset.attributes ?? {};
  if (asset.type === 'port') {
    const ip = String(attrs.ip ?? '').trim();
    const port = String(attrs.number ?? '').trim();
    return ip ? `${ip}:${port}` : asset.name;
  }
  return String(attrs.address ?? attrs.publicIp ?? asset.name).trim();
}

function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
}

export function VulnScan() {
  const { assets, refresh } = useAssets();

  const [catalog, setCatalog] = useState<VulnCatalog | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tasks, setTasks] = useState<VulnTaskSummary[]>([]);
  const [activeTask, setActiveTask] = useState<VulnTask | null>(null);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [assetKeyword, setAssetKeyword] = useState('');
  const [assetType, setAssetType] = useState<'all' | AssetType>('all');
  const [threads, setThreads] = useState(4);
  const [timeoutSec, setTimeoutSec] = useState(8);
  const [selectedPocs, setSelectedPocs] = useState<Set<string>>(new Set());

  const [creating, setCreating] = useState(false);
  const [taskLoading, setTaskLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ message: string; tone: ToastTone } | null>(null);
  const [askStop, setAskStop] = useState(false);
  const [deletingTask, setDeletingTask] = useState<VulnTaskSummary | null>(null);

  const [resultsKeyword, setResultsKeyword] = useState('');
  const [resultsRisk, setResultsRisk] = useState<'all' | RiskLevel>('all');

  const selectionInitialized = useRef(false);
  const selectAllRef = useRef<HTMLInputElement>(null);

  const refreshTasks = async () => {
    try {
      setTasks(await api.listVulnTasks());
    } catch {
      // 历史列表刷新失败不阻断扫描主流程
    }
  };

  const loadTask = async (id: string) => {
    setTaskLoading(true);
    try {
      setActiveTask(await api.vulnTask(id));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '加载扫描任务失败');
    } finally {
      setTaskLoading(false);
    }
  };

  useEffect(() => {
    let alive = true;
    Promise.all([api.vulnCatalog(), api.listVulnTasks()])
      .then(([nextCatalog, nextTasks]) => {
        if (!alive) return;
        setCatalog(nextCatalog);
        setThreads(nextCatalog.defaults.threads);
        setTimeoutSec(Math.round(nextCatalog.defaults.timeoutMs / 1000));
        setSelectedPocs(new Set(nextCatalog.pocs.map((poc) => poc.id)));
        setTasks(nextTasks);
        if (nextTasks[0]) void loadTask(nextTasks[0].id);
      })
      .catch((failure) => {
        if (alive) setLoadError(failure instanceof Error ? failure.message : '加载漏洞扫描配置失败');
      });
    return () => {
      alive = false;
    };
  }, []);

  // 资产清单仅展示可扫描的四类资产，防火墙、云主机等不参与选择
  const scannableAssets = useMemo(
    () => assets.filter((asset) => SCAN_ASSET_TYPES.includes(asset.type)),
    [assets],
  );

  // 首次加载资产清单时默认全选，便于一键执行全量扫描
  useEffect(() => {
    if (selectionInitialized.current || scannableAssets.length === 0) return;
    selectionInitialized.current = true;
    setSelectedIds(new Set(scannableAssets.map((asset) => asset.id)));
  }, [scannableAssets]);

  useEffect(() => {
    if (!selectAllRef.current) return;
    selectAllRef.current.indeterminate = selectedIds.size > 0 && selectedIds.size < scannableAssets.length;
  }, [selectedIds, scannableAssets.length]);

  // 任务运行期间轮询服务端状态，实现实时进度
  useEffect(() => {
    if (!activeTask || !ACTIVE_STATUSES.includes(activeTask.status)) return;
    const taskId = activeTask.id;
    const timer = window.setInterval(() => {
      api
        .vulnTask(taskId)
        .then((next) => {
          setActiveTask(next);
          if (!ACTIVE_STATUSES.includes(next.status)) {
            void refreshTasks();
            // 扫描完成后刷新资产台账，及时呈现同步后的风险等级
            void refresh();
          }
        })
        .catch(() => undefined);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activeTask?.id, activeTask?.status]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const filteredAssets = useMemo(() => {
    const keyword = assetKeyword.trim().toLowerCase();
    return scannableAssets.filter((asset) => {
      if (assetType !== 'all' && asset.type !== assetType) return false;
      if (!keyword) return true;
      return [asset.name, asset.owner, targetOf(asset), ...(asset.tags ?? [])]
        .join(' ')
        .toLowerCase()
        .includes(keyword);
    });
  }, [scannableAssets, assetKeyword, assetType]);

  const allAssetsSelected = scannableAssets.length > 0 && selectedIds.size === scannableAssets.length;
  const liveTask = tasks.find((task) => ACTIVE_STATUSES.includes(task.status));

  const activePocs = catalog?.pocs ?? [];
  const activePocCount = activePocs.filter((poc) => selectedPocs.has(poc.id)).length;

  const findings = activeTask?.results ?? [];
  const filteredFindings = useMemo(() => {
    const keyword = resultsKeyword.trim().toLowerCase();
    return findings
      .filter((item) => {
        if (resultsRisk !== 'all' && item.risk !== resultsRisk) return false;
        if (!keyword) return true;
        return [item.assetName, item.target, item.vulnerability, item.cve, item.evidence, item.impact]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
          .includes(keyword);
      })
      .sort((a, b) => RISK_ORDER[a.risk] - RISK_ORDER[b.risk]);
  }, [findings, resultsKeyword, resultsRisk]);

  const toggleAsset = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAllAssets = () => {
    setSelectedIds(allAssetsSelected ? new Set() : new Set(scannableAssets.map((asset) => asset.id)));
  };

  const mergeFilteredAssets = () => {
    setSelectedIds((prev) => new Set([...prev, ...filteredAssets.map((asset) => asset.id)]));
  };

  const removeFilteredAssets = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      filteredAssets.forEach((asset) => next.delete(asset.id));
      return next;
    });
  };

  const togglePoc = (id: string) => {
    setSelectedPocs((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const togglePocGroup = (group: VulnPocGroup) => {
    const allChecked = group.pocs.every((poc) => selectedPocs.has(poc.id));
    setSelectedPocs((prev) => {
      const next = new Set(prev);
      group.pocs.forEach((poc) => {
        if (allChecked) next.delete(poc.id);
        else next.add(poc.id);
      });
      return next;
    });
  };

  const selectByRisk = (levels: RiskLevel[]) => {
    setSelectedPocs(new Set(activePocs.filter((poc) => levels.includes(poc.risk)).map((poc) => poc.id)));
  };

  const startScan = async () => {
    if (selectedIds.size === 0) {
      setError('请至少选择一个待扫描资产');
      return;
    }
    if (selectedPocs.size === 0) {
      setError('请至少选择一个 POC / EXP 检测项');
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const task = await api.createVulnTask({
        assetIds: Array.from(selectedIds),
        threads,
        timeoutMs: Math.round(timeoutSec * 1000),
        pocIds: Array.from(selectedPocs),
      });
      setActiveTask(task);
      setResultsKeyword('');
      setResultsRisk('all');
      await refreshTasks();
      setToast({ message: `扫描任务已启动：${task.config.assetIds.length} 个资产 · ${threads} 线程`, tone: 'success' });
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : '启动扫描失败';
      setError(message);
      setToast({ message, tone: 'danger' });
    } finally {
      setCreating(false);
    }
  };

  const pauseCurrent = async () => {
    if (!activeTask) return;
    try {
      setActiveTask(await api.pauseVulnTask(activeTask.id));
      setToast({ message: '扫描任务已暂停', tone: 'success' });
    } catch (failure) {
      setToast({ message: failure instanceof Error ? failure.message : '暂停失败', tone: 'danger' });
    }
  };

  const resumeCurrent = async () => {
    if (!activeTask) return;
    try {
      setActiveTask(await api.resumeVulnTask(activeTask.id));
      setToast({ message: '扫描任务已继续', tone: 'success' });
    } catch (failure) {
      setToast({ message: failure instanceof Error ? failure.message : '继续失败', tone: 'danger' });
    }
  };

  const stopCurrent = async () => {
    if (!activeTask) return;
    setAskStop(false);
    try {
      setActiveTask(await api.stopVulnTask(activeTask.id));
      await refreshTasks();
      void refresh();
      setToast({ message: '扫描任务已终止', tone: 'success' });
    } catch (failure) {
      setToast({ message: failure instanceof Error ? failure.message : '终止失败', tone: 'danger' });
    }
  };

  const deleteHistoryTask = async () => {
    if (!deletingTask) return;
    const target = deletingTask;
    setDeletingTask(null);
    try {
      await api.deleteVulnTask(target.id);
      await refreshTasks();
      if (activeTask?.id === target.id) setActiveTask(null);
      setToast({ message: `已删除历史任务「${target.name}」`, tone: 'success' });
    } catch (failure) {
      setToast({ message: failure instanceof Error ? failure.message : '删除任务失败', tone: 'danger' });
    }
  };

  const canPause = activeTask?.status === 'running' || activeTask?.status === 'pending';
  const canResume = activeTask?.status === 'paused';
  const canStop = Boolean(activeTask && ACTIVE_STATUSES.includes(activeTask.status));
  const running = Boolean(activeTask && ACTIVE_STATUSES.includes(activeTask.status));
  const scanBusy = running || Boolean(liveTask);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>漏洞扫描</h1>
          <p>
            基于 FofaMap 指纹能力对资产清单执行批量 POC / EXP 检测，任务异步运行，支持暂停、继续与终止，结果实时落库可追溯。
          </p>
        </div>
        <div className="page-head-actions">
          {catalog && (
            <span className="pill mono">{catalog.fofaConfigured ? 'FofaMap 已授权' : 'FofaMap 未配置 · 台账指纹模式'}</span>
          )}
          <span className="pill mono">历史任务 {tasks.length}</span>
        </div>
      </div>

      {loadError && (
        <div className="scan-alert error">
          <AlertTriangle size={14} />
          <div>
            <strong>加载失败</strong>
            <p>{loadError}</p>
          </div>
        </div>
      )}

      <div className="vuln-layout">
        <Panel
          title="资产清单"
          sub="仅展示主域名、子域名、IP、端口四类资产；默认全量选中，可按类型与关键词筛选后批量勾选"
          right={
            <span className="pill mono">
              已选 {selectedIds.size} / {scannableAssets.length}
            </span>
          }
        >
          <div className="vuln-asset-toolbar">
            <div className="search-field">
              <Search size={13} />
              <input
                className="filter-input"
                value={assetKeyword}
                placeholder="搜索资产名称、IP 或标签…"
                onChange={(event) => setAssetKeyword(event.target.value)}
              />
            </div>
            <select
              className="filter-select"
              value={assetType}
              onChange={(event) => setAssetType(event.target.value as 'all' | AssetType)}
            >
              <option value="all">全部类型</option>
              {SCAN_ASSET_TYPES.map((type) => (
                <option key={type} value={type}>
                  {TYPE_META[type].label}
                </option>
              ))}
            </select>
            <button className="btn btn-sm" onClick={mergeFilteredAssets} disabled={filteredAssets.length === 0}>
              勾选筛选结果
            </button>
            <button className="btn btn-sm" onClick={removeFilteredAssets} disabled={filteredAssets.length === 0}>
              取消筛选结果
            </button>
          </div>

          <div className="vuln-asset-selectall">
            <label className="vuln-check">
              <input ref={selectAllRef} type="checkbox" checked={allAssetsSelected} onChange={toggleAllAssets} />
              <span>全选资产清单</span>
            </label>
            <span className="subtle">
              当前筛选 {filteredAssets.length} 个资产，共 {scannableAssets.length} 个
            </span>
          </div>

          <div className="vuln-asset-list">
            {scannableAssets.length === 0 ? (
              <EmptyState title="资产清单为空" description="请先录入主域名、子域名、IP 或端口资产后再执行漏洞扫描。" />
            ) : filteredAssets.length === 0 ? (
              <EmptyState title="没有匹配的资产" description="请调整关键词或资产类型筛选条件。" />
            ) : (
              filteredAssets.map((asset) => (
                <label key={asset.id} className={`vuln-asset-item${selectedIds.has(asset.id) ? ' selected' : ''}`}>
                  <input
                    type="checkbox"
                    checked={selectedIds.has(asset.id)}
                    onChange={() => toggleAsset(asset.id)}
                  />
                  <span className="vuln-asset-main">
                    <span className="vuln-asset-name" title={asset.name}>
                      {asset.name}
                    </span>
                    <span className="vuln-asset-target mono">{targetOf(asset)}</span>
                  </span>
                  <TypeChip type={asset.type} cloud={asset.cloud} />
                  <RiskBadge risk={asset.risk} />
                </label>
              ))
            )}
          </div>
        </Panel>

        <Panel
          title="扫描配置"
          sub="配置线程数、单资产超时与 POC / EXP 检测范围"
          right={<span className="pill mono">{activePocCount} / {activePocs.length} POC</span>}
        >
          <div className="vuln-config-grid">
            <label className="vuln-field">
              <span>扫描线程数</span>
              <input
                type="number"
                min={1}
                max={20}
                value={threads}
                onChange={(event) => setThreads(Math.min(20, Math.max(1, Number(event.target.value) || 1)))}
              />
              <em>1 - 20，建议按上游接口配额设置</em>
            </label>
            <label className="vuln-field">
              <span>单资产超时（秒）</span>
              <input
                type="number"
                min={1}
                max={120}
                value={timeoutSec}
                onChange={(event) => setTimeoutSec(Math.min(120, Math.max(1, Number(event.target.value) || 1)))}
              />
              <em>超时后跳过该资产，不阻塞整体任务</em>
            </label>
          </div>

          <div className="vuln-poc-head">
            <span className="vuln-section-label">POC / EXP 选择范围</span>
            <div className="vuln-quick-scope">
              <button className="btn btn-sm" onClick={() => setSelectedPocs(new Set(activePocs.map((poc) => poc.id)))}>
                全选
              </button>
              <button className="btn btn-sm" onClick={() => selectByRisk(['critical'])}>
                仅严重
              </button>
              <button className="btn btn-sm" onClick={() => selectByRisk(['critical', 'high'])}>
                严重 + 高危
              </button>
              <button className="btn btn-sm" onClick={() => setSelectedPocs(new Set())}>
                清空
              </button>
            </div>
          </div>

          <div className="vuln-poc-list">
            {(catalog?.groups ?? []).map((group) => {
              const checked = group.pocs.filter((poc) => selectedPocs.has(poc.id)).length;
              return (
                <div className="vuln-poc-group" key={group.category}>
                  <label className="vuln-check vuln-poc-group-head">
                    <input
                      type="checkbox"
                      checked={checked === group.pocs.length}
                      onChange={() => togglePocGroup(group)}
                    />
                    <span>{group.label}</span>
                    <span className="subtle mono">
                      {checked}/{group.pocs.length}
                    </span>
                  </label>
                  <div className="vuln-poc-items">
                    {group.pocs.map((poc) => (
                      <label className="vuln-check vuln-poc-item" key={poc.id}>
                        <input
                          type="checkbox"
                          checked={selectedPocs.has(poc.id)}
                          onChange={() => togglePoc(poc.id)}
                        />
                        <span className="vuln-poc-name" title={poc.description}>
                          {poc.name}
                        </span>
                        {poc.cve && <span className="tag mono">{poc.cve}</span>}
                        <span className="vuln-risk-dot" style={{ color: RISK_META[poc.risk].color }}>
                          {RISK_META[poc.risk].label}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>

          {catalog && !catalog.fofaConfigured && (
            <div className="scan-alert warn">
              <AlertTriangle size={14} />
              <div>
                <strong>FofaMap 未配置凭证</strong>
                <p>当前将基于资产台账中的产品、服务、端口指纹执行检测；配置 FOFA_EMAIL / FOFA_KEY 后可补充互联网服务指纹。</p>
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

          <div className="vuln-actions">
            <button
              className="btn btn-primary"
              onClick={() => void startScan()}
              disabled={creating || scanBusy || selectedIds.size === 0 || selectedPocs.size === 0}
            >
              {creating ? <span className="spinner" /> : <ScanSearch size={13} />}
              {running ? '扫描进行中…' : creating ? '正在创建任务…' : '启动扫描'}
            </button>
            {canPause && (
              <button className="btn" onClick={() => void pauseCurrent()}>
                <Pause size={13} /> 暂停
              </button>
            )}
            {canResume && (
              <button className="btn" onClick={() => void resumeCurrent()}>
                <Play size={13} /> 继续
              </button>
            )}
            {canStop && (
              <button className="btn btn-danger" onClick={() => setAskStop(true)}>
                <Square size={13} /> 终止
              </button>
            )}
            <button className="btn btn-ghost btn-sm" onClick={() => void refreshTasks()}>
              <RefreshCw size={12} /> 刷新历史
            </button>
          </div>
        </Panel>
      </div>

      <div className="vuln-stack">
      <Panel
        title="扫描进度"
        sub={activeTask ? activeTask.name : '启动扫描后可在此查看实时进度'}
        right={
          activeTask ? (
            <span className={`vuln-status vuln-status-${STATUS_META[activeTask.status].tone}`}>
              {STATUS_META[activeTask.status].label}
            </span>
          ) : undefined
        }
      >
        {!activeTask ? (
          <EmptyState title="尚未选择扫描任务" description="选择资产与 POC 后点击「启动扫描」，进度将实时展示。" />
        ) : (
          <>
            <div className="vuln-stat-grid">
              <div className="vuln-stat">
                <span>已扫描资产</span>
                <strong>{activeTask.stats.scannedAssets}</strong>
                <em>
                  共 {activeTask.stats.totalAssets} 个
                  {activeTask.stats.filteredAssets ? ` · 已过滤 ${activeTask.stats.filteredAssets} 个` : ''}
                </em>
              </div>
              <div className="vuln-stat">
                <span>待扫描资产</span>
                <strong>{activeTask.stats.pendingAssets}</strong>
                <em>{activeTask.stats.failedAssets > 0 ? `失败 ${activeTask.stats.failedAssets} 个` : '队列剩余'}</em>
              </div>
              <div className="vuln-stat" style={{ color: RISK_META.critical.color }}>
                <span>已发现漏洞</span>
                <strong>{activeTask.stats.findings}</strong>
                <em>涉及 {activeTask.stats.vulnerableAssets} 个资产</em>
              </div>
              <div className="vuln-stat">
                <span>已用时</span>
                <strong>{formatDuration(activeTask.stats.elapsedMs)}</strong>
                <em>{activeTask.startedAt ? formatDateTime(activeTask.startedAt) : '等待启动'}</em>
              </div>
            </div>

            <div className="vuln-progress-row">
              <div className="vuln-progress-track">
                <i style={{ width: `${activeTask.stats.progress}%` }} />
              </div>
              <span className="mono">{activeTask.stats.progress}%</span>
            </div>

            <div className="vuln-progress-meta">
              <span>
                <Activity size={12} />
                当前目标：{activeTask.stats.currentTarget || '—'}
              </span>
              <span>
                <ListChecks size={12} />
                线程 {activeTask.config.threads} · POC {activeTask.config.pocIds.length} · 超时{' '}
                {Math.round(activeTask.config.timeoutMs / 1000)}s
              </span>
              {activeTask.stats.filteredAssets ? (
                <span className="vuln-message">
                  <Filter size={12} />
                  已过滤 {activeTask.stats.filteredAssets} 个不合规资产（仅支持完整域名或 IP:端口）
                </span>
              ) : null}
              {activeTask.message && (
                <span className="vuln-message">
                  <Bug size={12} />
                  {activeTask.message}
                </span>
              )}
            </div>
          </>
        )}
      </Panel>

      <Panel
        title="历史扫描任务"
        sub="任务与结果已持久化，离开页面后再次进入仍可回看"
        right={<span className="pill mono">{tasks.length} 条</span>}
      >
        {tasks.length === 0 ? (
          <EmptyState title="暂无历史任务" description="完成一次扫描后，任务记录会保存在这里。" />
        ) : (
          <div className="vuln-history-grid">
            {tasks.map((task) => (
              <div key={task.id} className="vuln-history-cell">
                <button
                  className={`vuln-history-item${activeTask?.id === task.id ? ' active' : ''}`}
                  onClick={() => void loadTask(task.id)}
                  disabled={taskLoading}
                >
                  <div className="vuln-history-head">
                    <span className={`vuln-status vuln-status-${STATUS_META[task.status].tone}`}>
                      {STATUS_META[task.status].label}
                    </span>
                    <span className="subtle mono">{formatDateTime(task.createdAt)}</span>
                  </div>
                  <strong>{task.name}</strong>
                  <div className="vuln-history-stats">
                    <span>
                      <History size={11} /> {task.stats.scannedAssets}/{task.stats.totalAssets} 资产
                    </span>
                    <span style={{ color: task.stats.findings > 0 ? RISK_META.critical.color : undefined }}>
                      <ShieldAlert size={11} /> {task.stats.findings} 漏洞
                    </span>
                  </div>
                </button>
                <button
                  type="button"
                  className="vuln-history-delete"
                  title={ACTIVE_STATUSES.includes(task.status) ? '运行中的任务需先终止后再删除' : '删除任务'}
                  aria-label={`删除任务 ${task.name}`}
                  disabled={ACTIVE_STATUSES.includes(task.status)}
                  onClick={() => setDeletingTask(task)}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
      </Panel>

      {liveTask && liveTask.id !== activeTask?.id && (
        <div className="vuln-live-banner">
          <span className="live-dot">任务运行中</span>
          <span>「{liveTask.name}」正在执行，可返回查看实时进度。</span>
          <button className="btn btn-sm" onClick={() => void loadTask(liveTask.id)}>
            查看运行中任务
          </button>
        </div>
      )}

      <Panel
        title="扫描结果"
        sub="按资产汇总漏洞名称、风险等级、影响描述与修复建议"
        right={
          activeTask ? (
            <span className="pill mono">
              {filteredFindings.length} / {findings.length} 条
            </span>
          ) : undefined
        }
        noBody
      >
        <div className="toolbar">
          <div className="search-field">
            <Search size={13} />
            <input
              className="filter-input"
              value={resultsKeyword}
              placeholder="搜索资产、漏洞名称、CVE 或证据…"
              onChange={(event) => setResultsKeyword(event.target.value)}
            />
          </div>
          <select
            className="filter-select"
            value={resultsRisk}
            onChange={(event) => setResultsRisk(event.target.value as 'all' | RiskLevel)}
          >
            <option value="all">全部风险</option>
            {(Object.keys(RISK_META) as RiskLevel[]).map((risk) => (
              <option key={risk} value={risk}>
                {RISK_META[risk].label}
              </option>
            ))}
          </select>
          <div className="spacer" />
          {(resultsKeyword || resultsRisk !== 'all') && (
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setResultsKeyword('');
                setResultsRisk('all');
              }}
            >
              清空筛选
            </button>
          )}
        </div>

        {!activeTask ? (
          <EmptyState title="暂无扫描结果" description="启动一次漏洞扫描，或从历史任务中选择记录查看结果。" />
        ) : findings.length === 0 ? (
          <EmptyState
            title={ACTIVE_STATUSES.includes(activeTask.status) ? '扫描进行中' : '未发现漏洞'}
            description={
              ACTIVE_STATUSES.includes(activeTask.status)
                ? '当前任务仍在执行，已发现漏洞会实时出现在下方列表。'
                : '本次扫描未命中任何 POC，可调整检测范围后重新扫描。'
            }
          />
        ) : filteredFindings.length === 0 ? (
          <EmptyState title="没有匹配的结果" description="请调整关键词或风险等级筛选条件。" />
        ) : (
          <div className="table-wrap">
            <table className="data-table vuln-result-table">
              <thead>
                <tr>
                  <th>所属资产</th>
                  <th>漏洞名称</th>
                  <th>风险等级</th>
                  <th>影响描述</th>
                  <th>修复建议</th>
                </tr>
              </thead>
              <tbody>
                {filteredFindings.map((item: VulnFinding) => (
                  <tr key={item.id}>
                    <td>
                      <div className="vuln-result-asset">
                        <strong title={item.assetName}>{item.assetName}</strong>
                        <span className="subtle mono" title={item.target}>
                          {item.target}
                        </span>
                        <span className="vuln-result-type">
                          <TypeChip type={item.assetType} cloud={item.assetCloud} />
                        </span>
                      </div>
                    </td>
                    <td>
                      <div className="vuln-result-vuln">
                        <strong title={item.vulnerability}>{item.vulnerability}</strong>
                        <span>
                          {item.cve && <span className="tag mono">{item.cve}</span>}
                          <span className="subtle">{item.evidence}</span>
                        </span>
                      </div>
                    </td>
                    <td>
                      <RiskBadge risk={item.risk} />
                    </td>
                    <td>
                      <div className="vuln-text-cell" title={item.impact}>
                        {item.impact}
                      </div>
                    </td>
                    <td>
                      <div className="vuln-text-cell" title={item.remediation}>
                        {item.remediation}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      </div>

      {askStop && activeTask && (
        <ConfirmDialog
          title="终止扫描任务"
          message={`确认终止「${activeTask.name}」？已发现的 ${activeTask.stats.findings} 个漏洞会保留，未扫描资产将不再执行。`}
          confirmText="终止任务"
          onCancel={() => setAskStop(false)}
          onConfirm={() => void stopCurrent()}
        />
      )}

      {deletingTask && (
        <ConfirmDialog
          title="删除历史扫描任务"
          message={`确认删除「${deletingTask.name}」？该任务的扫描结果将从历史记录中移除且不可恢复，已同步到资产的风险等级不会自动回退。`}
          confirmText="删除任务"
          onCancel={() => setDeletingTask(null)}
          onConfirm={() => void deleteHistoryTask()}
        />
      )}

      {toast && <Toast message={toast.message} tone={toast.tone} />}
    </>
  );
}
