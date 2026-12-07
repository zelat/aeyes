import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react';
import { Maximize2, MousePointerClick, RotateCcw } from 'lucide-react';
import {
  ATTRIBUTE_SCHEMA,
  CLOUDS,
  RELATION_META,
  RISK_META,
  TYPE_META,
  formatDateTime,
  portDisplayName,
  relativeTime,
} from '../constants';
import { TypeIcon, cloudTypeIconUrl } from './ui';
import type { Asset, AssetType, CloudProvider, Relation } from '../types';

interface AssetTopologyProps {
  assets: Asset[];
  relations: Relation[];
  onPick: (id: string) => void;
  /** 由多级联动筛选器选择的云厂商 */
  cloudFilter?: CloudProvider | 'all';
  /** 由多级联动筛选器选择的资产类型 */
  typeFilter?: AssetType | 'all';
  /** 由多级联动筛选器固定的资产，设置后仅展示该资产的关联链路 */
  pinnedId?: string | null;
  onClearPinned?: () => void;
}

interface Point {
  x: number;
  y: number;
}

interface AssetNodeLayout extends Point {
  asset: Asset;
}

interface EdgeLayout {
  id: string;
  sourceId: string;
  targetId: string;
  d: string;
  color: string;
}

interface HoverState {
  asset: Asset;
  x: number;
  y: number;
}

const WORLD_W = 1200;
const WORLD_H = 760;
const POSITION_KEY = 'aeyes.icon-topo.positions.v1';

function loadPositions(): Record<string, Point> {
  try {
    const parsed = JSON.parse(localStorage.getItem(POSITION_KEY) ?? '{}') as Record<string, Point>;
    const result: Record<string, Point> = {};
    Object.entries(parsed).forEach(([id, point]) => {
      if (point && Number.isFinite(point.x) && Number.isFinite(point.y)) result[id] = { x: point.x, y: point.y };
    });
    return result;
  } catch {
    return {};
  }
}

export function AssetTopology({
  assets,
  relations,
  onPick,
  cloudFilter = 'all',
  typeFilter = 'all',
  pinnedId,
  onClearPinned,
}: AssetTopologyProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef({ scale: 1, x: 0, y: 0 });
  const dragRef = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);
  const nodeDragRef = useRef<{ id: string; startX: number; startY: number; origin: Point; moved: boolean } | null>(
    null,
  );
  const nodeMovedRef = useRef(false);
  const movedRef = useRef(false);
  const [hover, setHover] = useState<HoverState | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [positions, setPositions] = useState<Record<string, Point>>(loadPositions);
  const positionsRef = useRef(positions);
  positionsRef.current = positions;
  // 筛选资产变化时，将其设为聚焦节点
  useEffect(() => {
    setHover(null);
    setFocusId(pinnedId ?? null);
  }, [pinnedId]);

  // 关系总是跨资产类型存在，仅按类型筛选会让连线全部消失；
  // 因此补充一跳关联资产作为上下文节点（灰色弱化），保证筛选后仍能看到关系
  const typeContextIds = useMemo(() => {
    if (pinnedId || typeFilter === 'all') return null;
    const primaryIds = new Set(
      assets
        .filter((item) => (cloudFilter === 'all' || item.cloud === cloudFilter) && item.type === typeFilter)
        .map((item) => item.id),
    );
    if (primaryIds.size === 0) return null;
    const ids = new Set<string>();
    relations.forEach((relation) => {
      if (primaryIds.has(relation.sourceId)) ids.add(relation.targetId);
      if (primaryIds.has(relation.targetId)) ids.add(relation.sourceId);
    });
    primaryIds.forEach((id) => ids.delete(id));
    return ids;
  }, [assets, relations, cloudFilter, typeFilter, pinnedId]);

  // 固定资产时展示其完整关联链路（跨云节点也保留），否则展示所选云厂商与资产类型下的资产
  const cloudAssets = useMemo(() => {
    if (!pinnedId) {
      if (cloudFilter === 'all' && typeFilter === 'all') return [];
      const primary = assets.filter(
        (item) =>
          (cloudFilter === 'all' || item.cloud === cloudFilter) &&
          (typeFilter === 'all' || item.type === typeFilter),
      );
      if (!typeContextIds || typeContextIds.size === 0) return primary;
      const primaryIds = new Set(primary.map((item) => item.id));
      const context = assets.filter(
        (item) =>
          typeContextIds.has(item.id) &&
          !primaryIds.has(item.id) &&
          (cloudFilter === 'all' || item.cloud === cloudFilter),
      );
      return [...primary, ...context];
    }
    const adjacency = new Map<string, Set<string>>();
    relations.forEach((relation) => {
      if (!adjacency.has(relation.sourceId)) adjacency.set(relation.sourceId, new Set());
      if (!adjacency.has(relation.targetId)) adjacency.set(relation.targetId, new Set());
      adjacency.get(relation.sourceId)!.add(relation.targetId);
      adjacency.get(relation.targetId)!.add(relation.sourceId);
    });
    const visited = new Set<string>([pinnedId]);
    const queue: string[] = [pinnedId];
    while (queue.length > 0) {
      const current = queue.shift() as string;
      adjacency.get(current)?.forEach((next) => {
        if (visited.has(next)) return;
        visited.add(next);
        queue.push(next);
      });
    }
    return assets.filter((item) => visited.has(item.id));
  }, [assets, relations, cloudFilter, typeFilter, pinnedId, typeContextIds]);

  const clearPinned = useCallback(() => {
    if (!pinnedId) return false;
    onClearPinned?.();
    return true;
  }, [pinnedId, onClearPinned]);

  // 初始自由布局：椭圆环形分布，仅为首次展示提供默认位置，不做行列约束
  const defaultPositions = useMemo(() => {
    const map: Record<string, Point> = {};
    const count = cloudAssets.length;
    const radiusX = count <= 1 ? 0 : Math.min(340, Math.max(140, 90 + count * 16));
    const radiusY = radiusX * 0.62;
    cloudAssets.forEach((asset, index) => {
      const angle = (index / Math.max(count, 1)) * Math.PI * 2 - Math.PI / 2;
      map[asset.id] = {
        x: WORLD_W / 2 + Math.cos(angle) * radiusX,
        y: WORLD_H / 2 + Math.sin(angle) * radiusY,
      };
    });
    return map;
  }, [cloudAssets]);

  useEffect(() => {
    if (cloudAssets.length === 0) return;
    setPositions((prev) => {
      const next = { ...prev };
      let changed = false;
      cloudAssets.forEach((asset) => {
        if (!next[asset.id]) {
          next[asset.id] = defaultPositions[asset.id];
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, [cloudAssets, defaultPositions]);

  const nodes = useMemo<AssetNodeLayout[]>(
    () =>
      cloudAssets.map((asset) => {
        const point = positions[asset.id] ?? defaultPositions[asset.id] ?? { x: WORLD_W / 2, y: WORLD_H / 2 };
        return { asset, x: point.x, y: point.y };
      }),
    [cloudAssets, positions, defaultPositions],
  );
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;

  // 连线位置完全由节点当前位置计算，拖拽节点时实时同步
  const edges = useMemo<EdgeLayout[]>(() => {
    const nodeMap = new Map(nodes.map((node) => [node.asset.id, node]));
    const result: EdgeLayout[] = [];
    relations.forEach((relation) => {
      const source = nodeMap.get(relation.sourceId);
      const target = nodeMap.get(relation.targetId);
      if (!source || !target) return;
      const dx = target.x - source.x;
      const dy = target.y - source.y;
      const distance = Math.hypot(dx, dy) || 1;
      const offset = Math.min(80, distance * 0.18);
      const cx = (source.x + target.x) / 2 - (dy / distance) * offset;
      const cy = (source.y + target.y) / 2 + (dx / distance) * offset;
      result.push({
        id: relation.id,
        sourceId: relation.sourceId,
        targetId: relation.targetId,
        d: `M ${source.x} ${source.y} Q ${cx} ${cy} ${target.x} ${target.y}`,
        color: RELATION_META[relation.type].color,
      });
    });
    return result;
  }, [nodes, relations]);

  // 点击资产后，沿关系双向遍历得到完整关联链路（直接 + 间接）
  const focusSet = useMemo(() => {
    if (!focusId) return null;
    const visible = new Set(nodes.map((node) => node.asset.id));
    if (!visible.has(focusId)) return null;
    const adjacency = new Map<string, Set<string>>();
    edges.forEach((edge) => {
      if (!adjacency.has(edge.sourceId)) adjacency.set(edge.sourceId, new Set());
      if (!adjacency.has(edge.targetId)) adjacency.set(edge.targetId, new Set());
      adjacency.get(edge.sourceId)!.add(edge.targetId);
      adjacency.get(edge.targetId)!.add(edge.sourceId);
    });
    const visited = new Set<string>([focusId]);
    const queue: string[] = [focusId];
    while (queue.length > 0) {
      const current = queue.shift() as string;
      adjacency.get(current)?.forEach((next) => {
        if (visited.has(next)) return;
        visited.add(next);
        queue.push(next);
      });
    }
    return visited;
  }, [focusId, nodes, edges]);

  const focusEdgeIds = useMemo(() => {
    if (!focusSet) return null;
    return new Set(
      edges.filter((edge) => focusSet.has(edge.sourceId) && focusSet.has(edge.targetId)).map((edge) => edge.id),
    );
  }, [focusSet, edges]);

  const focusAsset = focusId ? assets.find((item) => item.id === focusId) : undefined;

  const applyView = useCallback(() => {
    const world = worldRef.current;
    if (!world) return;
    const { scale, x, y } = viewRef.current;
    world.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
  }, []);

  const fitView = useCallback(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const width = stage.clientWidth;
    const height = stage.clientHeight;
    if (!width || !height) return;

    const list = nodesRef.current;
    let minX = 0;
    let minY = 0;
    let maxX = WORLD_W;
    let maxY = WORLD_H;
    if (list.length > 0) {
      minX = Math.min(...list.map((node) => node.x)) - 130;
      maxX = Math.max(...list.map((node) => node.x)) + 130;
      minY = Math.min(...list.map((node) => node.y)) - 110;
      maxY = Math.max(...list.map((node) => node.y)) + 110;
      const centerX = (minX + maxX) / 2;
      const centerY = (minY + maxY) / 2;
      if (maxX - minX < 560) {
        minX = centerX - 280;
        maxX = centerX + 280;
      }
      if (maxY - minY < 380) {
        minY = centerY - 190;
        maxY = centerY + 190;
      }
    }

    const boundsW = maxX - minX;
    const boundsH = maxY - minY;
    const scale = Math.max(0.2, Math.min((width - 56) / boundsW, (height - 56) / boundsH, 1));
    viewRef.current = {
      scale,
      x: (width - boundsW * scale) / 2 - minX * scale,
      y: (height - boundsH * scale) / 2 - minY * scale,
    };
    applyView();
  }, [applyView]);

  useLayoutEffect(() => {
    fitView();
  }, [fitView, cloudFilter, typeFilter, pinnedId]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const observer = new ResizeObserver(() => fitView());
    observer.observe(stage);
    return () => observer.disconnect();
  }, [fitView]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = stage.getBoundingClientRect();
      const mx = event.clientX - rect.left;
      const my = event.clientY - rect.top;
      const current = viewRef.current;
      const nextScale = Math.min(2.4, Math.max(0.25, current.scale * (event.deltaY < 0 ? 1.12 : 1 / 1.12)));
      const wx = (mx - current.x) / current.scale;
      const wy = (my - current.y) / current.scale;
      viewRef.current = { scale: nextScale, x: mx - wx * nextScale, y: my - wy * nextScale };
      applyView();
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [applyView]);

  const startPan = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    movedRef.current = false;
    dragRef.current = { x: event.clientX, y: event.clientY, vx: viewRef.current.x, vy: viewRef.current.y };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.style.cursor = 'grabbing';
  };

  const movePan = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (Math.abs(event.clientX - drag.x) > 4 || Math.abs(event.clientY - drag.y) > 4) {
      movedRef.current = true;
    }
    viewRef.current = {
      ...viewRef.current,
      x: drag.vx + event.clientX - drag.x,
      y: drag.vy + event.clientY - drag.y,
    };
    applyView();
  };

  const endPan = (event: ReactPointerEvent<HTMLDivElement>) => {
    dragRef.current = null;
    event.currentTarget.style.cursor = 'grab';
  };

  const handleStageClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (movedRef.current) {
      movedRef.current = false;
      return;
    }
    const target = event.target as HTMLElement;
    if (target.closest('.icon-topo-node, .icon-topo-actions')) return;
    if (!focusId) return;
    setFocusId(null);
    setHover(null);
  };

  const startNodeDrag = (event: ReactPointerEvent<HTMLDivElement>, node: AssetNodeLayout) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    nodeDragRef.current = {
      id: node.asset.id,
      startX: event.clientX,
      startY: event.clientY,
      origin: { x: node.x, y: node.y },
      moved: false,
    };
    nodeMovedRef.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.style.cursor = 'grabbing';
  };

  const moveNodeDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = nodeDragRef.current;
    if (!drag) return;
    event.stopPropagation();
    const scale = viewRef.current.scale || 1;
    const dx = (event.clientX - drag.startX) / scale;
    const dy = (event.clientY - drag.startY) / scale;
    if (Math.hypot(dx, dy) > 4) {
      drag.moved = true;
      nodeMovedRef.current = true;
    }
    const point = { x: drag.origin.x + dx, y: drag.origin.y + dy };
    setPositions((prev) => {
      const next = { ...prev, [drag.id]: point };
      positionsRef.current = next;
      return next;
    });
  };

  const endNodeDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = nodeDragRef.current;
    if (!drag) return;
    event.stopPropagation();
    nodeDragRef.current = null;
    event.currentTarget.style.cursor = 'grab';
    if (drag.moved) {
      localStorage.setItem(POSITION_KEY, JSON.stringify(positionsRef.current));
    }
  };

  // 拓扑图统一使用 Azure 官方资产图标，保证所有云的资产节点视觉一致
  const renderIcon = (asset: Asset, size: number) => {
    const url = cloudTypeIconUrl(asset.type, 'azure-cn');
    if (url) {
      return <img src={url} width={size} height={size} alt="" draggable={false} />;
    }
    return (
      <span
        className="icon-topo-fallback"
        style={{
          width: size,
          height: size,
          color: TYPE_META[asset.type].color,
          borderColor: `${TYPE_META[asset.type].color}55`,
        }}
      >
        <TypeIcon type={asset.type} size={Math.round(size * 0.62)} />
      </span>
    );
  };

  const hoverRelations = useMemo(() => {
    if (!hover) return [];
    const assetMap = new Map(assets.map((item) => [item.id, item]));
    return relations
      .filter((relation) => relation.sourceId === hover.asset.id || relation.targetId === hover.asset.id)
      .slice(0, 4)
      .map((relation) => {
        const outgoing = relation.sourceId === hover.asset.id;
        const other = assetMap.get(outgoing ? relation.targetId : relation.sourceId);
        if (!other) return null;
        return {
          id: relation.id,
          outgoing,
          label: RELATION_META[relation.type].label,
          name: portDisplayName(other, assets, relations),
        };
      })
      .filter((item): item is { id: string; outgoing: boolean; label: string; name: string } => item !== null);
  }, [hover, assets, relations]);

  const cardStyle = (() => {
    if (!hover) return undefined;
    const stage = stageRef.current;
    const width = stage?.clientWidth ?? 800;
    const height = stage?.clientHeight ?? 600;
    const cardW = 300;
    const cardH = 400;
    const rawLeft = hover.x + cardW + 24 > width ? hover.x - cardW - 18 : hover.x + 18;
    const left = Math.min(Math.max(rawLeft, 12), Math.max(width - cardW - 12, 12));
    const top = Math.min(Math.max(hover.y + 16, 12), Math.max(height - cardH, 12));
    return { left, top };
  })();

  return (
    <div className="icon-topo">
      <div
        className="icon-topo-stage"
        ref={stageRef}
        onPointerDown={startPan}
        onPointerMove={movePan}
        onPointerUp={endPan}
        onPointerCancel={endPan}
        onClick={handleStageClick}
      >
      <div className="icon-topo-world" ref={worldRef}>
        <svg
          className="icon-topo-edges"
          width={WORLD_W}
          height={WORLD_H}
          viewBox={`0 0 ${WORLD_W} ${WORLD_H}`}
        >
          {edges.map((edge) => {
            const dimmed = focusSet !== null && !focusEdgeIds?.has(edge.id);
            return (
              <path
                key={edge.id}
                className={`icon-topo-edge${focusSet ? (dimmed ? ' faded' : ' active') : ''}`}
                d={edge.d}
                fill="none"
                stroke={edge.color}
              />
            );
          })}
        </svg>

        {nodes.map((node) => {
          const selected = focusId === node.asset.id;
          const dimmed = focusSet !== null && !focusSet.has(node.asset.id);
          const isContext = typeContextIds?.has(node.asset.id) ?? false;
          return (
            <div
              key={node.asset.id}
              className={`icon-topo-node${selected ? ' focus' : ''}${dimmed ? ' faded' : ''}${isContext ? ' context' : ''}`}
              style={{ left: node.x, top: node.y }}
              onPointerDown={(event) => startNodeDrag(event, node)}
              onPointerMove={moveNodeDrag}
              onPointerUp={endNodeDrag}
              onPointerCancel={endNodeDrag}
              onMouseEnter={(event) => {
                const rect = stageRef.current?.getBoundingClientRect();
                setHover({ asset: node.asset, x: event.clientX - (rect?.left ?? 0), y: event.clientY - (rect?.top ?? 0) });
              }}
              onMouseMove={(event) => {
                const rect = stageRef.current?.getBoundingClientRect();
                setHover({ asset: node.asset, x: event.clientX - (rect?.left ?? 0), y: event.clientY - (rect?.top ?? 0) });
              }}
              onMouseLeave={() => setHover((current) => (current?.asset.id === node.asset.id ? null : current))}
              onClick={(event) => {
                event.stopPropagation();
                if (nodeMovedRef.current) {
                  nodeMovedRef.current = false;
                  return;
                }
                setHover(null);
                setFocusId((current) => (current === node.asset.id ? null : node.asset.id));
              }}
              onDoubleClick={(event) => {
                event.stopPropagation();
                onPick(node.asset.id);
              }}
              title={`${isContext ? '关联资产 · ' : ''}${portDisplayName(node.asset, assets, relations)} · 点击聚焦关联链路 · 双击查看详情`}
            >
              <div className="icon-topo-icon">
                {renderIcon(node.asset, 44)}
                <i
                  className={`icon-topo-risk ${node.asset.risk === 'critical' || node.asset.risk === 'high' ? 'pulse' : ''}`}
                  style={{ background: RISK_META[node.asset.risk].color }}
                />
              </div>
              <span className="icon-topo-name">{portDisplayName(node.asset, assets, relations)}</span>
            </div>
          );
        })}

      </div>

      {cloudAssets.length === 0 && (
        <div className="icon-topo-empty">
          <MousePointerClick size={22} />
          <strong>选择云厂商、资产类型或资产</strong>
          <span>通过上方联动筛选选择云厂商与资产类型，展示对应的资产与关联关系</span>
        </div>
      )}

      {hover && cardStyle && (
        <div className="asset-hover-card" style={cardStyle}>
          <div className="ahc-head">
            <span className="ahc-icon">{renderIcon(hover.asset, 30)}</span>
            <div>
              <strong>{portDisplayName(hover.asset, assets, relations)}</strong>
              <span>
                {TYPE_META[hover.asset.type].label} · {CLOUDS[hover.asset.cloud].name}
              </span>
            </div>
          </div>
          <div className="ahc-grid">
            <div className="ahc-cell">
              <span>风险等级</span>
              <strong style={{ color: RISK_META[hover.asset.risk].color }}>
                {RISK_META[hover.asset.risk].label}风险
              </strong>
            </div>
            <div className="ahc-cell">
              <span>运行状态</span>
              <strong>
                {hover.asset.status === 'online' ? '在线' : hover.asset.status === 'offline' ? '离线' : '未知'}
              </strong>
            </div>
            <div className="ahc-cell">
              <span>地域 / 可用区</span>
              <strong>{hover.asset.region}</strong>
            </div>
            <div className="ahc-cell">
              <span>负责人</span>
              <strong>{hover.asset.owner}</strong>
            </div>
            <div className="ahc-cell">
              <span>最近发现</span>
              <strong>{relativeTime(hover.asset.lastSeen)}</strong>
            </div>
            <div className="ahc-cell">
              <span>关联关系</span>
              <strong>
                {
                  relations.filter(
                    (relation) =>
                      relation.sourceId === hover.asset.id || relation.targetId === hover.asset.id,
                  ).length
                }{' '}
                条
              </strong>
            </div>
            <div className="ahc-cell">
              <span>最近更新</span>
              <strong>{formatDateTime(hover.asset.updatedAt)}</strong>
            </div>
            <div className="ahc-cell">
              <span>资产编号</span>
              <strong className="mono">{hover.asset.id}</strong>
            </div>
          </div>

          {ATTRIBUTE_SCHEMA[hover.asset.type].some((field) => hover.asset.attributes[field.key]) && (
            <>
              <div className="ahc-section">资产属性</div>
              <div className="ahc-grid">
                {ATTRIBUTE_SCHEMA[hover.asset.type]
                  .filter((field) => hover.asset.attributes[field.key])
                  .map((field) => (
                    <div className="ahc-cell" key={field.key}>
                      <span>{field.label}</span>
                      <strong>{hover.asset.attributes[field.key]}</strong>
                    </div>
                  ))}
              </div>
            </>
          )}

          {hover.asset.tags.length > 0 && (
            <div className="ahc-tags">
              {hover.asset.tags.map((tag) => (
                <span className="tag" key={tag}>
                  {tag}
                </span>
              ))}
            </div>
          )}

          {hoverRelations.length > 0 && (
            <>
              <div className="ahc-section">关联资产</div>
              {hoverRelations.map((item) => (
                <div className="ahc-rel" key={item.id}>
                  <span>{item.outgoing ? '→' : '←'}</span>
                  <span>{item.label}</span>
                  <strong>{item.name}</strong>
                </div>
              ))}
            </>
          )}
        </div>
      )}

      <div className="icon-topo-hint">
        <MousePointerClick size={11} />
        {focusSet ? (
          <span>
            已聚焦「{focusAsset?.name ?? focusId}」· {focusSet.size} 个节点 / {focusEdgeIds?.size ?? 0} 条关系 ·
            点击空白或“显示全部”还原
          </span>
        ) : typeContextIds && typeContextIds.size > 0 ? (
          <span>
            高亮节点为所选类型资产，灰色节点为关联资产 · 点击资产聚焦关联链路 · 拖拽节点自由摆放 · 滚轮缩放
          </span>
        ) : (
          <span>点击资产聚焦关联链路 · 拖拽节点自由摆放 · 悬停查看详情 · 拖拽空白平移 · 滚轮缩放</span>
        )}
      </div>

      <div className="icon-topo-actions" onPointerDown={(event) => event.stopPropagation()}>
        {(focusSet || pinnedId) && (
          <button
            className="btn btn-sm"
            onClick={() => {
              clearPinned();
              setFocusId(null);
              setHover(null);
            }}
            title="恢复展示当前筛选范围内的全部资产与关系"
          >
            <RotateCcw size={12} /> 显示全部
          </button>
        )}
        <button className="btn btn-sm" onClick={fitView} title="自适应视图">
          <Maximize2 size={12} /> 自适应
        </button>
      </div>

      <div className="icon-topo-legend">
        {Object.entries(RELATION_META).map(([type, meta]) => (
          <span key={type}>
            <i style={{ background: meta.color }} />
            {meta.label}
          </span>
        ))}
      </div>
      </div>
    </div>
  );
}
