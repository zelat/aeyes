import { useMemo, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Link2, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useAssets } from '../store/AssetsContext';
import { AssetForm } from '../components/AssetForm';
import { CloudChip, ConfirmDialog, Modal, RiskBadge, StatusDot, Toast, TypeChip, TypeIcon, cloudTypeIconUrl, PageActions, type ToastTone } from '../components/ui';
import {
  ATTRIBUTE_SCHEMA,
  RELATION_LIST,
  RELATION_META,
  TYPE_META,
  formatDateTime,
  portDisplayName,
  relativeTime,
} from '../constants';
import type { Asset, AssetDraft, Relation, RelationType } from '../types';

type Direction = 'out' | 'in';

export function AssetDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { assets, relations, getAsset, updateAsset, deleteAsset, createRelation, deleteRelation } = useAssets();

  const asset = id ? getAsset(id) : undefined;
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [relOpen, setRelOpen] = useState(false);
  const [toast, setToast] = useState<{ message: string; tone: ToastTone } | null>(null);
  const [relError, setRelError] = useState('');

  const options = useMemo(() => {
    if (!asset) return [];
    const list: { key: string; type: RelationType; direction: Direction; targets: string[]; label: string }[] = [];
    RELATION_LIST.forEach((type) => {
      const meta = RELATION_META[type];
      if (meta.source.includes(asset.type)) {
        list.push({
          key: `out-${type}`,
          type,
          direction: 'out',
          targets: meta.target,
          label: `出向 · ${meta.label}（${asset.type === 'host' ? '本机' : TYPE_META[asset.type].label} → ${meta.target
            .map((item) => TYPE_META[item].label)
            .join('/')}）`,
        });
      }
      if (meta.target.includes(asset.type)) {
        list.push({
          key: `in-${type}`,
          type,
          direction: 'in',
          targets: meta.source,
          label: `入向 · 被 ${meta.source.map((item) => TYPE_META[item].label).join('/')} ${meta.label}（→ 当前资产）`,
        });
      }
    });
    return list;
  }, [asset]);

  const [optionKey, setOptionKey] = useState(options[0]?.key ?? '');
  const [targetId, setTargetId] = useState('');

  if (!asset) {
    return <Navigate to="/assets" replace />;
  }

  const activeOption = options.find((item) => item.key === optionKey) ?? options[0];

  const candidates = assets.filter((item) => {
    if (!activeOption) return false;
    if (item.id === asset.id) return false;
    if (!activeOption.targets.includes(item.type)) return false;
    const exists = relations.some((rel) => {
      if (activeOption.direction === 'out') {
        return rel.sourceId === asset.id && rel.targetId === item.id && rel.type === activeOption.type;
      }
      return rel.sourceId === item.id && rel.targetId === asset.id && rel.type === activeOption.type;
    });
    return !exists;
  });

  const relationCount = relations.filter((rel) => rel.sourceId === asset.id || rel.targetId === asset.id).length;

  const groups = RELATION_LIST.map((type) => ({
    type,
    meta: RELATION_META[type],
    items: relations
      .filter((rel) => rel.type === type && (rel.sourceId === asset.id || rel.targetId === asset.id))
      .map((rel) => {
        const outgoing = rel.sourceId === asset.id;
        const otherId = outgoing ? rel.targetId : rel.sourceId;
        const other = assets.find((item) => item.id === otherId);
        return { rel, outgoing, other };
      })
      .filter((item) => item.other),
  })).filter((group) => group.items.length > 0);

  const attrRows = [
    { label: '负责人', value: asset.owner },
    { label: '地域 / 可用区', value: asset.region },
    { label: '运行状态', value: asset.status === 'online' ? '在线' : asset.status === 'offline' ? '离线' : '未知' },
    { label: '风险等级', value: TYPE_META[asset.type] ? { critical: '严重', high: '高危', medium: '中危', low: '低危' }[asset.risk] : '' },
    { label: '创建时间', value: formatDateTime(asset.createdAt) },
    { label: '最近更新', value: formatDateTime(asset.updatedAt) },
    { label: '最近发现', value: relativeTime(asset.lastSeen) },
    { label: '关联关系', value: `${relationCount} 条` },
    ...ATTRIBUTE_SCHEMA[asset.type].map((field) => ({
      label: field.label,
      value: asset.attributes[field.key] || '—',
    })),
  ];

  const doSubmit = async (draft: AssetDraft) => {
    try {
      await updateAsset(asset.id, draft);
      setEditing(false);
      setToast({ message: '资产已更新', tone: 'success' });
    } catch (error) {
      setToast({ message: error instanceof Error ? error.message : '保存失败', tone: 'danger' });
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <Link to="/assets" className="hstack subtle" style={{ fontSize: 11, marginBottom: 6 }}>
            <ArrowLeft size={12} /> 返回资产清单
          </Link>
          <div className="hstack" style={{ gap: 10, flexWrap: 'wrap' }}>
            <span style={{ color: TYPE_META[asset.type].color, display: 'inline-flex' }}>
              <TypeIcon type={asset.type} cloud={asset.cloud} size={18} />
            </span>
            <h1>{portDisplayName(asset, assets, relations)}</h1>
            <RiskBadge risk={asset.risk} />
            <StatusDot status={asset.status} />
          </div>
          <p>
            {TYPE_META[asset.type].label} · {asset.id}
          </p>
        </div>
        <PageActions>
          <button className="btn" onClick={() => setEditing(true)}>
            <Pencil size={13} /> 编辑
          </button>
          <button className="btn btn-danger" onClick={() => setDeleting(true)}>
            <Trash2 size={13} /> 删除
          </button>
          <button
            className="btn btn-primary"
            onClick={() => {
              setRelError('');
              setTargetId('');
              setOptionKey(options[0]?.key ?? '');
              setRelOpen(true);
            }}
          >
            <Link2 size={13} /> 新增关系
          </button>
        </PageActions>
      </div>

      <div className="detail-grid">
        <div className="vstack" style={{ gap: 14 }}>
          <div className="panel">
            <div className="panel-head">
              <h2>资产属性</h2>
              <div className="right mono subtle" style={{ fontSize: 10 }}>
                {CLOUD_LABEL(asset.cloud)}
              </div>
            </div>
            <div className="panel-body">
              <div className="hstack" style={{ gap: 10, marginBottom: 14, flexWrap: 'wrap' }}>
                <TypeChip type={asset.type} cloud={asset.cloud} />
                <CloudChip cloud={asset.cloud} />
                {asset.tags.map((tag) => (
                  <span className="tag" key={tag}>
                    {tag}
                  </span>
                ))}
              </div>
              <div className="attr-grid">
                {attrRows.map((row) => (
                  <div className="attr-cell" key={row.label}>
                    <span>{row.label}</span>
                    <strong>{row.value}</strong>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <h2>关系网络</h2>
              <div className="sub">以当前资产为中心，共 {relationCount} 条关联</div>
            </div>
            <EgoGraph currentId={asset.id} assets={assets} relations={relations} onPick={(next) => navigate(`/assets/${next}`)} />
          </div>
        </div>

        <div className="panel">
          <div className="panel-head">
            <h2>关联关系</h2>
            <div className="right">
              <button
                className="btn btn-sm"
                onClick={() => {
                  setRelError('');
                  setTargetId('');
                  setOptionKey(options[0]?.key ?? '');
                  setRelOpen(true);
                }}
              >
                <Plus size={12} /> 新增
              </button>
            </div>
          </div>
          {groups.length === 0 && (
            <div className="empty-state" style={{ padding: '34px 16px' }}>
              <Link2 size={22} />
              <strong>暂无关联关系</strong>
              <p>为资产补充上游入口、承载资源或防护关系。</p>
            </div>
          )}
          {groups.map((group) => (
            <div className="relation-block" key={group.type}>
              <div className="relation-block-head">
                <i style={{ width: 10, height: 2, background: group.meta.color, display: 'inline-block' }} />
                {group.meta.label} · {group.items.length}
              </div>
              {group.items.map(({ rel, outgoing, other }) => (
                <div className="relation-item" key={rel.id}>
                  <span className="mono subtle" style={{ fontSize: 11, width: 12, textAlign: 'center' }}>
                    {outgoing ? '→' : '←'}
                  </span>
                  <div className="rel-main">
                    <Link to={`/assets/${other!.id}`}>
                      <strong>{portDisplayName(other!, assets, relations)}</strong>
                    </Link>
                    <div className="rel-sub">
                      {TYPE_META[other!.type].label} · {outgoing ? '当前资产 → 该资产' : '该资产 → 当前资产'}
                    </div>
                  </div>
                  <span style={{ color: TYPE_META[other!.type].color, display: 'inline-flex' }}>
                    <TypeIcon type={other!.type} cloud={other!.cloud} size={12} />
                  </span>
                  <button
                    className="icon-btn"
                    title="解除关系"
                    onClick={() => {
                      void deleteRelation(rel.id)
                        .then(() => setToast({ message: '已解除关联关系', tone: 'success' }))
                        .catch((error: Error) => setToast({ message: error.message, tone: 'danger' }));
                    }}
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>

      {editing && (
        <AssetForm asset={asset} assets={assets} onClose={() => setEditing(false)} onSubmit={doSubmit} />
      )}

      {deleting && (
        <ConfirmDialog
          title="删除资产"
          message={
            <>
              确定要删除 <strong style={{ color: 'var(--fg-primary)' }}>{portDisplayName(asset, assets, relations)}</strong> 吗？关联的 {relationCount} 条关系将一并移除。
            </>
          }
          onCancel={() => setDeleting(false)}
          onConfirm={() => {
            void deleteAsset(asset.id)
              .then(() => navigate('/assets'))
              .catch((error: Error) => setToast({ message: error.message, tone: 'danger' }));
          }}
        />
      )}

      {relOpen && (
        <Modal
          title="新增关联关系"
          subtitle={`为「${portDisplayName(asset, assets, relations)}」补充资产映射`}
          onClose={() => setRelOpen(false)}
          footer={
            <>
              <button className="btn" onClick={() => setRelOpen(false)}>
                取消
              </button>
              <button
                className="btn btn-primary"
                onClick={() => {
                  if (!activeOption) {
                    setRelError('当前资产类型没有可用的关系类型');
                    return;
                  }
                  if (!targetId) {
                    setRelError('请选择关联的目标资产');
                    return;
                  }
                  const action =
                    activeOption.direction === 'out'
                      ? createRelation(
                          asset.id,
                          targetId,
                          activeOption.type,
                          `从 ${portDisplayName(asset, assets, relations)} 建立`,
                        )
                      : createRelation(
                          targetId,
                          asset.id,
                          activeOption.type,
                          `指向 ${portDisplayName(asset, assets, relations)}`,
                        );
                  void action
                    .then(() => {
                      setRelOpen(false);
                      setToast({ message: '已新增关联关系', tone: 'success' });
                    })
                    .catch((error: Error) => setRelError(error.message));
                }}
              >
                建立关系
              </button>
            </>
          }
        >
          <div className="form-grid">
            <div className="field span-2">
              <label>关系类型</label>
              <select
                value={optionKey}
                onChange={(event) => {
                  setOptionKey(event.target.value);
                  setTargetId('');
                }}
              >
                {options.map((option) => (
                  <option key={option.key} value={option.key}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="field span-2">
              <label>目标资产</label>
              <select value={targetId} onChange={(event) => setTargetId(event.target.value)}>
                <option value="">{candidates.length ? '请选择资产…' : '暂无可关联的资产'}</option>
                {candidates.map((item) => (
                  <option key={item.id} value={item.id}>
                    {portDisplayName(item, assets, relations)} · {TYPE_META[item.type].label} · {item.region}
                  </option>
                ))}
              </select>
              <span className="hint">仅展示符合关系语义、尚未建立连接的同云或跨云资产。</span>
            </div>
            {relError && <div className="field span-2 error">{relError}</div>}
          </div>
        </Modal>
      )}

      {toast && <Toast message={toast.message} tone={toast.tone} />}
    </>
  );
}

function CLOUD_LABEL(cloud: string) {
  if (cloud === 'huawei') return '华为云';
  if (cloud === 'azure-cn') return 'Azure 中国云';
  if (cloud === 'tencent') return '腾讯云';
  return 'AWS 中国云';
}

function EgoGraph({
  currentId,
  assets,
  relations,
  onPick,
}: {
  currentId: string;
  assets: Asset[];
  relations: Relation[];
  onPick: (id: string) => void;
}) {
  const current = assets.find((item) => item.id === currentId);
  const currentIcon = current ? cloudTypeIconUrl(current.type, current.cloud) : undefined;
  const links = relations.filter((rel) => rel.sourceId === currentId || rel.targetId === currentId);
  const nodes = links
    .map((rel) => {
      const otherId = rel.sourceId === currentId ? rel.targetId : rel.sourceId;
      const other = assets.find((item) => item.id === otherId);
      return other ? { asset: other, rel } : null;
    })
    .filter((item): item is { asset: (typeof assets)[number]; rel: (typeof relations)[number] } => Boolean(item))
    .slice(0, 12);

  const width = 520;
  const height = 300;
  const cx = width / 2;
  const cy = height / 2;
  const radius = 108;

  if (!current) return null;

  return (
    <svg viewBox={`0 0 ${width} ${height}`} style={{ width: '100%', display: 'block' }}>
      {nodes.map(({ asset, rel }, index) => {
        const angle = (index / Math.max(nodes.length, 1)) * Math.PI * 2 - Math.PI / 2;
        const x = cx + Math.cos(angle) * radius;
        const y = cy + Math.sin(angle) * radius * 0.82;
        const iconUrl = cloudTypeIconUrl(asset.type, asset.cloud);
        return (
          <g key={rel.id}>
            <line
              x1={cx}
              y1={cy}
              x2={x}
              y2={y}
              stroke={RELATION_META[rel.type].color}
              strokeWidth="1.2"
              opacity="0.5"
            />
            <g className="topo-node" onClick={() => onPick(asset.id)}>
              <rect
                x={x - 62}
                y={y - 13}
                width="124"
                height="26"
                rx="6"
                fill="#141926"
                stroke="rgba(148,163,184,.18)"
              />
              {iconUrl ? (
                <image href={iconUrl} x={x - 56} y={y - 6} width="12" height="12" />
              ) : (
                <circle cx={x - 50} cy={y} r="3" fill={TYPE_META[asset.type].color} />
              )}
              <text x={x - 40} y={y + 3.5} className="topo-node-label">
                {(() => {
                  const label = portDisplayName(asset, assets, relations);
                  return label.length > 14 ? `${label.slice(0, 13)}…` : label;
                })()}
              </text>
            </g>
          </g>
        );
      })}

      <circle cx={cx} cy={cy} r="38" fill="rgba(59,130,246,.12)" stroke="rgba(96,165,250,.45)" strokeWidth="1.2" />
      <circle cx={cx} cy={cy} r="46" fill="none" stroke="rgba(96,165,250,.16)" strokeWidth="1" strokeDasharray="3 4" />
      {currentIcon && <image href={currentIcon} x={cx - 7} y={cy - 31} width="14" height="14" />}
      <text x={cx} y={cy - 2} textAnchor="middle" className="topo-node-label" style={{ fill: 'var(--graph-center, #bfdbfe)', fontSize: 11 }}>
        {TYPE_META[current.type].label}
      </text>
      <text x={cx} y={cy + 12} textAnchor="middle" className="topo-node-sub">
        {(() => {
          const label = portDisplayName(current, assets, relations);
          return label.length > 16 ? `${label.slice(0, 15)}…` : label;
        })()}
      </text>
      {nodes.length === 0 && (
        <text x={cx} y={cy + 70} textAnchor="middle" className="topo-node-sub">
          暂无关联资产
        </text>
      )}
    </svg>
  );
}
