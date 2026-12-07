import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Eye, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { useAssets } from '../store/AssetsContext';
import { AssetForm } from '../components/AssetForm';
import { CloudChip, ConfirmDialog, EmptyState, RiskBadge, StatusDot, Toast, TypeChip, type ToastTone } from '../components/ui';
import {
  CLOUDS,
  CLOUD_LIST,
  RISK_META,
  STATUS_META,
  TYPE_LIST,
  TYPE_META,
  formatDateTime,
  portDisplayName,
  RISK_ORDER,
} from '../constants';
import type { Asset, AssetDraft, AssetStatus, AssetType, CloudProvider, RiskLevel } from '../types';

const PAGE_SIZE = 10;

export function Assets() {
  const { assets, relations, createAsset, updateAsset, deleteAsset } = useAssets();
  const navigate = useNavigate();
  const [params] = useSearchParams();

  const [keyword, setKeyword] = useState(params.get('q') ?? '');
  const [type, setType] = useState<AssetType | 'all'>('all');
  const [cloud, setCloud] = useState<CloudProvider | 'all'>((params.get('cloud') as CloudProvider) ?? 'all');
  const [risk, setRisk] = useState<RiskLevel | 'all'>((params.get('risk') as RiskLevel) ?? 'all');
  const [status, setStatus] = useState<AssetStatus | 'all'>('all');
  const [page, setPage] = useState(1);
  const [formOpen, setFormOpen] = useState(params.get('new') === '1');
  const [editing, setEditing] = useState<Asset | null>(null);
  const [deleting, setDeleting] = useState<Asset | null>(null);
  const [toast, setToast] = useState<{ message: string; tone: ToastTone } | null>(null);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 2400);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    setPage(1);
  }, [keyword, type, cloud, risk, status]);

  // 基础结果集：应用云厂商、风险、状态与搜索条件，但不含类型筛选
  const baseFiltered = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    return assets
      .filter((item) => (cloud === 'all' ? true : item.cloud === cloud))
      .filter((item) => (risk === 'all' ? true : item.risk === risk))
      .filter((item) => (status === 'all' ? true : item.status === status))
      .filter((item) => {
        if (!query) return true;
        const haystack = [
          portDisplayName(item, assets, relations),
          item.name,
          item.owner,
          item.region,
          CLOUDS[item.cloud].name,
          TYPE_META[item.type].label,
          ...item.tags,
          ...Object.values(item.attributes),
        ]
          .join(' ')
          .toLowerCase();
        return haystack.includes(query);
      })
      .sort((a, b) => RISK_ORDER[a.risk] - RISK_ORDER[b.risk] || b.updatedAt.localeCompare(a.updatedAt));
  }, [assets, keyword, cloud, risk, status, relations]);

  // 类型统计基于当前云厂商等筛选条件联动计算
  const typeCounts = useMemo(() => {
    const counts = new Map<AssetType, number>();
    TYPE_LIST.forEach((item) => counts.set(item, 0));
    baseFiltered.forEach((item) => counts.set(item.type, (counts.get(item.type) ?? 0) + 1));
    return counts;
  }, [baseFiltered]);

  const filtered = useMemo(
    () => (type === 'all' ? baseFiltered : baseFiltered.filter((item) => item.type === type)),
    [baseFiltered, type],
  );

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const current = Math.min(page, totalPages);
  const rows = filtered.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);

  const relationCount = (id: string) =>
    relations.filter((item) => item.sourceId === id || item.targetId === id).length;

  const submit = async (draft: AssetDraft) => {
    try {
      if (editing) {
        await updateAsset(editing.id, draft);
        setToast({ message: `已更新资产「${draft.name}」`, tone: 'success' });
      } else {
        await createAsset(draft);
        setToast({ message: `已创建资产「${draft.name}」`, tone: 'success' });
      }
      setEditing(null);
      setFormOpen(false);
    } catch (error) {
      setToast({ message: error instanceof Error ? error.message : '保存失败', tone: 'danger' });
    }
  };

  const openCreate = () => {
    setEditing(null);
    setFormOpen(true);
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>资产清单</h1>
          <p>覆盖服务、主域名、子域名、IP、端口、云主机、堡垒机、防火墙、应用防火墙 9 类实体，支持增删改查与关系维护。</p>
        </div>
        <div className="page-head-actions">
          <span className="pill mono">{filtered.length} / {assets.length} 条资产</span>
          <button className="btn btn-primary" onClick={openCreate}>
            <Plus size={13} /> 录入资产
          </button>
        </div>
      </div>

      <div className="panel" style={{ marginBottom: 14 }}>
        <div className="toolbar">
          <div className="search-field">
            <Search size={13} />
            <input
              className="filter-input"
              value={keyword}
              placeholder="按名称、IP、负责人或标签搜索…"
              onChange={(event) => setKeyword(event.target.value)}
            />
          </div>
          <select className="filter-select" value={cloud} onChange={(event) => setCloud(event.target.value as CloudProvider | 'all')}>
            <option value="all">全部云厂商</option>
            {CLOUD_LIST.map((item) => (
              <option key={item} value={item}>
                {CLOUDS[item].name}
              </option>
            ))}
          </select>
          <select className="filter-select" value={risk} onChange={(event) => setRisk(event.target.value as RiskLevel | 'all')}>
            <option value="all">全部风险</option>
            {(Object.keys(RISK_META) as RiskLevel[]).map((item) => (
              <option key={item} value={item}>
                {RISK_META[item].label}
              </option>
            ))}
          </select>
          <select className="filter-select" value={status} onChange={(event) => setStatus(event.target.value as AssetStatus | 'all')}>
            <option value="all">全部状态</option>
            {(Object.keys(STATUS_META) as AssetStatus[]).map((item) => (
              <option key={item} value={item}>
                {STATUS_META[item].label}
              </option>
            ))}
          </select>
          <div className="spacer" />
          {(keyword || type !== 'all' || cloud !== 'all' || risk !== 'all' || status !== 'all') && (
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setKeyword('');
                setType('all');
                setCloud('all');
                setRisk('all');
                setStatus('all');
              }}
            >
              清空筛选
            </button>
          )}
        </div>

        <div className="tabs" style={{ margin: 12, border: '1px solid var(--surface-border)' }}>
          <button className={`tab ${type === 'all' ? 'active' : ''}`} onClick={() => setType('all')}>
            全部 <span className="count">{baseFiltered.length}</span>
          </button>
          {TYPE_LIST.map((item) => (
            <button key={item} className={`tab ${type === item ? 'active' : ''}`} onClick={() => setType(item)}>
              {TYPE_META[item].label}
              <span className="count">{typeCounts.get(item) ?? 0}</span>
            </button>
          ))}
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>资产</th>
                <th>类型</th>
                <th>云厂商</th>
                <th>地域</th>
                <th>风险</th>
                <th>状态</th>
                <th>影子资产</th>
                <th className="text-right">关系</th>
                <th>更新时间</th>
                <th className="text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((item) => (
                <tr key={item.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/assets/${item.id}`)}>
                  <td>
                    <div className="cell-strong">{portDisplayName(item, assets, relations)}</div>
                    <div className="cell-sub">{item.owner}</div>
                  </td>
                  <td>
                    <TypeChip type={item.type} cloud={item.cloud} />
                  </td>
                  <td>
                    <CloudChip cloud={item.cloud} />
                  </td>
                  <td className="muted nowrap">{item.region}</td>
                  <td>
                    <RiskBadge risk={item.risk} />
                  </td>
                  <td>
                    <StatusDot status={item.status} />
                  </td>
                  <td>
                    {item.tags.includes('影子资产') ? (
                      <span className="tag" style={{ color: '#f59e0b' }}>
                        影子资产
                      </span>
                    ) : (
                      <span className="subtle">—</span>
                    )}
                  </td>
                  <td className="text-right mono muted">{relationCount(item.id)}</td>
                  <td className="mono subtle nowrap">{formatDateTime(item.updatedAt)}</td>
                  <td>
                    <div className="row-actions" onClick={(event) => event.stopPropagation()}>
                      <button className="icon-btn" title="查看详情" onClick={() => navigate(`/assets/${item.id}`)}>
                        <Eye size={13} />
                      </button>
                      <button
                        className="icon-btn"
                        title="编辑"
                        onClick={() => {
                          setEditing(item);
                          setFormOpen(true);
                        }}
                      >
                        <Pencil size={13} />
                      </button>
                      <button className="icon-btn" title="删除" onClick={() => setDeleting(item)}>
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {filtered.length === 0 && (
          <EmptyState
            title="没有匹配的资产"
            description="调整筛选条件，或录入一个新的暴露面资产。"
            action={
              <button className="btn btn-primary" onClick={openCreate}>
                <Plus size={13} /> 录入资产
              </button>
            }
          />
        )}

        {filtered.length > 0 && (
          <div className="hstack" style={{ padding: '10px 14px', borderTop: '1px solid var(--surface-divider)' }}>
            <span className="subtle" style={{ fontSize: 11 }}>
              显示第 {(current - 1) * PAGE_SIZE + 1}-{Math.min(current * PAGE_SIZE, filtered.length)} 条，共 {filtered.length} 条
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
        )}
      </div>

      {formOpen && (
        <AssetForm
          asset={editing ?? undefined}
          assets={assets}
          defaultType={type === 'all' ? undefined : type}
          onClose={() => {
            setFormOpen(false);
            setEditing(null);
          }}
          onSubmit={submit}
        />
      )}

      {deleting && (
        <ConfirmDialog
          title="删除资产"
          confirmText="确认删除"
          message={
            <>
              确定要删除 <strong style={{ color: 'var(--fg-primary)' }}>{deleting.name}</strong> 吗？
              该资产关联的 <strong style={{ color: '#fca5a5' }}>{relationCount(deleting.id)}</strong> 条关系也会一并移除，
              此操作不可撤销。
            </>
          }
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            const target = deleting;
            void deleteAsset(target.id)
              .then(() => {
                setToast({ message: `已删除资产「${target.name}」`, tone: 'success' });
                setDeleting(null);
              })
              .catch((error: Error) => setToast({ message: error.message, tone: 'danger' }));
          }}
        />
      )}

      {toast && <Toast message={toast.message} tone={toast.tone} />}
    </>
  );
}
