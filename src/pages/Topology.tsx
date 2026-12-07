import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Boxes, Search, SlidersHorizontal, Waypoints } from 'lucide-react';
import { useAssets } from '../store/AssetsContext';
import { AssetTopology } from '../components/AssetTopology';
import { AssetCascadeFilter, type AssetCascadeValue } from '../components/AssetCascadeFilter';
import { DataCenterScene } from '../components/DataCenterScene';
import { EmptyState, TypeIcon } from '../components/ui';
import { CLOUDS, CLOUD_LIST, RISK_META } from '../constants';
import type { CloudProvider } from '../types';

type ViewMode = 'graph' | 'scene';

export function Topology() {
  const { assets, relations, loading } = useAssets();
  const navigate = useNavigate();
  const [mode, setMode] = useState<ViewMode>('graph');
  const [cloud, setCloud] = useState<CloudProvider | 'all'>('all');
  const [highOnly, setHighOnly] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [cascade, setCascade] = useState<AssetCascadeValue>({ cloud: 'all', type: 'all', assetId: null });

  // 筛选资产被删除后自动清空资产选择
  useEffect(() => {
    if (cascade.assetId && !assets.some((item) => item.id === cascade.assetId)) {
      setCascade((prev) => ({ ...prev, assetId: null }));
    }
  }, [assets, cascade.assetId]);

  const visibleAssets = useMemo(
    () =>
      assets.filter((item) => {
        if (cloud !== 'all' && item.cloud !== cloud) return false;
        if (highOnly && item.risk !== 'critical' && item.risk !== 'high') return false;
        return true;
      }),
    [assets, cloud, highOnly],
  );

  const visibleIds = useMemo(() => new Set(visibleAssets.map((item) => item.id)), [visibleAssets]);
  const visibleRelations = useMemo(
    () => relations.filter((rel) => visibleIds.has(rel.sourceId) && visibleIds.has(rel.targetId)),
    [relations, visibleIds],
  );

  const matched = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    if (!query) return null;
    return new Set(
      visibleAssets
        .filter((item) =>
          [item.name, item.owner, item.region, ...item.tags, ...Object.values(item.attributes)]
            .join(' ')
            .toLowerCase()
            .includes(query),
        )
        .map((item) => item.id),
    );
  }, [keyword, visibleAssets]);

  if (assets.length === 0) {
    return <EmptyState title="暂无资产" description="先录入资产，再查看暴露面拓扑。" />;
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{mode === 'graph' ? '资产关系拓扑' : '三维资产拓扑'}</h1>
          <p>
            {mode === 'graph'
              ? '点击云服务商图标展开该云下的资产节点，以拓扑连线呈现关联关系；悬停资产图标查看完整信息。'
              : '以三维数据中心视角查看防火墙、堡垒机、云主机、IP、域名与暴露端口的空间分布及连接关系。'}
          </p>
        </div>
        <div className="page-head-actions">
          <span className="pill mono">
            {visibleAssets.length} 资产 · {visibleRelations.length} 关系
          </span>
          <div className="tabs">
            <button className={`tab ${mode === 'graph' ? 'active' : ''}`} onClick={() => setMode('graph')}>
              <Waypoints size={12} /> 关系拓扑
            </button>
            <button className={`tab ${mode === 'scene' ? 'active' : ''}`} onClick={() => setMode('scene')}>
              <Boxes size={12} /> 三维场景
            </button>
          </div>
        </div>
      </div>

      <div className="panel" style={{ marginBottom: 0 }}>
        {mode === 'scene' && (
          <div className="toolbar">
            <div className="tabs">
              <button className={`tab ${cloud === 'all' ? 'active' : ''}`} onClick={() => setCloud('all')}>
                全部云 <span className="count">{assets.length}</span>
              </button>
              {CLOUD_LIST.map((item) => (
                <button key={item} className={`tab ${cloud === item ? 'active' : ''}`} onClick={() => setCloud(item)}>
                  <i style={{ width: 6, height: 6, borderRadius: 2, background: CLOUDS[item].color }} />
                  {CLOUDS[item].short}
                  <span className="count">{assets.filter((asset) => asset.cloud === item).length}</span>
                </button>
              ))}
            </div>
            <div className="spacer" />
            <button className={`btn btn-sm ${highOnly ? 'btn-primary' : ''}`} onClick={() => setHighOnly((prev) => !prev)}>
              <i style={{ width: 6, height: 6, borderRadius: 999, background: RISK_META.critical.color, display: 'inline-block' }} />
              仅严重 / 高危
            </button>
            <div className="search-field">
              <Search size={13} />
              <input
                className="filter-input"
                style={{ minWidth: 190 }}
                value={keyword}
                placeholder="高亮资产…"
                onChange={(event) => setKeyword(event.target.value)}
              />
            </div>
          </div>
        )}

        {mode === 'graph' && (
          <div className="toolbar cascade-toolbar">
            <span className="cascade-title">
              <SlidersHorizontal size={13} /> 资产联动筛选
            </span>
            <AssetCascadeFilter
              assets={assets}
              relations={relations}
              loading={loading}
              value={cascade}
              onChange={setCascade}
            />
          </div>
        )}

        {mode === 'graph' ? (
          <AssetTopology
            assets={assets}
            relations={relations}
            cloudFilter={cascade.cloud}
            typeFilter={cascade.type}
            pinnedId={cascade.assetId}
            onClearPinned={() =>
              setCascade((prev) => {
                // 未限定云厂商时，清空聚焦后回落到该资产所属云，避免图谱变空
                if (prev.cloud === 'all' && prev.assetId) {
                  const asset = assets.find((item) => item.id === prev.assetId);
                  if (asset) return { ...prev, cloud: asset.cloud, assetId: null };
                }
                return { ...prev, assetId: null };
              })
            }
            onPick={(id) => navigate(`/assets/${id}`)}
          />
        ) : (
          <DataCenterScene
            assets={visibleAssets}
            relations={visibleRelations}
            matched={matched}
            onPick={(id) => navigate(`/assets/${id}`)}
          />
        )}
      </div>

      <div className="cloud-summary" style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 10, marginTop: 14 }}>
        {CLOUD_LIST.map((item) => {
          const cloudAssets = visibleAssets.filter((asset) => asset.cloud === item);
          const exposed = cloudAssets.filter(
            (asset) => asset.type === 'port' && asset.attributes.exposure === '互联网',
          ).length;
          const high = cloudAssets.filter((asset) => asset.risk === 'critical' || asset.risk === 'high').length;
          return (
            <div key={item} className="stat-card">
              <div className="stat-label">
                <span>{CLOUDS[item].name}</span>
                <span className="cloud-chip">
                  <i className="cloud-dot" style={{ background: CLOUDS[item].color }} />
                </span>
              </div>
              <div className="stat-value" style={{ fontSize: 20 }}>
                {cloudAssets.length}
              </div>
              <div className="stat-foot">
                <TypeIcon type="port" size={10} /> {exposed} 个公网端口 · <span style={{ color: high ? '#fca5a5' : undefined }}>{high} 高危</span>
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}
