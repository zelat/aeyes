import { useEffect, useMemo, useRef, useState } from 'react';
import { FilterX } from 'lucide-react';
import { CLOUDS, CLOUD_LIST, TYPE_LIST, TYPE_META, portDisplayName } from '../constants';
import type { Asset, AssetType, CloudProvider, Relation } from '../types';

export interface AssetCascadeValue {
  cloud: CloudProvider | 'all';
  type: AssetType | 'all';
  assetId: string | null;
}

interface AssetCascadeFilterProps {
  assets: Asset[];
  relations: Relation[];
  loading?: boolean;
  value: AssetCascadeValue;
  onChange: (value: AssetCascadeValue) => void;
  debounceMs?: number;
}

export function AssetCascadeFilter({
  assets,
  relations,
  loading = false,
  value,
  onChange,
  debounceMs = 180,
}: AssetCascadeFilterProps) {
  const [cloud, setCloud] = useState<CloudProvider | 'all'>(value.cloud);
  const [type, setType] = useState<AssetType | 'all'>(value.type);
  const [assetId, setAssetId] = useState<string | null>(value.assetId);
  const [optionsLoading, setOptionsLoading] = useState(false);
  const timerRef = useRef<number | null>(null);

  // 父级重置或数据变更时同步筛选状态
  useEffect(() => {
    setCloud(value.cloud);
    setType(value.type);
    setAssetId(value.assetId);
  }, [value.cloud, value.type, value.assetId]);

  // 云厂商或资产类型变化后，后续级联选项呈现短暂的加载反馈
  useEffect(() => {
    if (cloud === 'all' && type === 'all') {
      setOptionsLoading(false);
      return;
    }
    setOptionsLoading(true);
    const timer = window.setTimeout(() => setOptionsLoading(false), 220);
    return () => window.clearTimeout(timer);
  }, [cloud, type]);

  useEffect(
    () => () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    },
    [],
  );

  // 云厂商筛选后作为后续级联的数据来源
  const cloudAssets = useMemo(
    () => (cloud === 'all' ? assets : assets.filter((item) => item.cloud === cloud)),
    [assets, cloud],
  );

  const cloudCounts = useMemo(() => {
    const map = new Map<CloudProvider, number>();
    CLOUD_LIST.forEach((item) => map.set(item, 0));
    assets.forEach((item) => map.set(item.cloud, (map.get(item.cloud) ?? 0) + 1));
    return map;
  }, [assets]);

  const counts = useMemo(() => {
    const map = new Map<AssetType, number>();
    TYPE_LIST.forEach((item) => map.set(item, 0));
    cloudAssets.forEach((item) => map.set(item.type, (map.get(item.type) ?? 0) + 1));
    return map;
  }, [cloudAssets]);

  // 第三个下拉框仅展示当前云厂商与类型下的资产
  const options = useMemo(() => {
    if (type === 'all') return [];
    return cloudAssets
      .filter((item) => item.type === type)
      .map((item) => ({
        id: item.id,
        label: `${portDisplayName(item, assets, relations)} · ${CLOUDS[item.cloud].short}`,
      }))
      .sort((a, b) => a.label.localeCompare(b.label, 'zh-Hans-CN'));
  }, [assets, cloudAssets, relations, type]);

  // 防抖推送筛选条件，避免连续操作触发高频重绘
  const emit = (next: AssetCascadeValue) => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => onChange(next), debounceMs);
  };

  const changeCloud = (nextCloud: CloudProvider | 'all') => {
    setCloud(nextCloud);
    setType('all');
    setAssetId(null);
    emit({ cloud: nextCloud, type: 'all', assetId: null });
  };

  const changeType = (nextType: AssetType | 'all') => {
    setType(nextType);
    setAssetId(null);
    emit({ cloud, type: nextType, assetId: null });
  };

  const changeAsset = (nextId: string) => {
    setAssetId(nextId || null);
    emit({ cloud, type, assetId: nextId || null });
  };

  const reset = () => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setCloud('all');
    setType('all');
    setAssetId(null);
    onChange({ cloud: 'all', type: 'all', assetId: null });
  };

  const busy = loading || optionsLoading;
  const empty = !busy && type !== 'all' && options.length === 0;

  return (
    <div className="cascade-filter">
      <label className="cascade-field">
        <span>云厂商</span>
        <select
          className="filter-select"
          value={cloud}
          disabled={loading}
          onChange={(event) => changeCloud(event.target.value as CloudProvider | 'all')}
        >
          <option value="all">全部云厂商（{assets.length}）</option>
          {CLOUD_LIST.map((item) => (
            <option key={item} value={item}>
              {CLOUDS[item].name}（{cloudCounts.get(item) ?? 0}）
            </option>
          ))}
        </select>
      </label>

      <label className="cascade-field">
        <span>资产类型</span>
        <select
          className="filter-select"
          value={type}
          disabled={loading}
          onChange={(event) => changeType(event.target.value as AssetType | 'all')}
        >
          <option value="all">全部类型（{cloudAssets.length}）</option>
          {TYPE_LIST.map((item) => (
            <option key={item} value={item}>
              {TYPE_META[item].label}（{counts.get(item) ?? 0}）
            </option>
          ))}
        </select>
      </label>

      <label className="cascade-field">
        <span>资产</span>
        <select
          className="filter-select"
          value={assetId ?? ''}
          disabled={busy || type === 'all' || options.length === 0}
          onChange={(event) => changeAsset(event.target.value)}
        >
          {type === 'all' ? (
            <option value="">请先选择资产类型</option>
          ) : options.length === 0 ? (
            <option value="">该类型下暂无可用资产</option>
          ) : (
            <>
              <option value="">
                全部{TYPE_META[type].label}资产（{options.length}）
              </option>
              {options.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </>
          )}
        </select>
      </label>

      {busy && (
        <span className="cascade-status">
          <span className="spinner cascade-spinner" /> 正在加载资产列表…
        </span>
      )}
      {empty && (
        <span className="cascade-status empty">
          {cloud === 'all' ? '该类型下暂无资产，可先到资产清单录入' : '当前云厂商下该类型暂无资产'}
        </span>
      )}

      {(cloud !== 'all' || type !== 'all' || assetId) && (
        <button className="btn btn-ghost btn-sm cascade-clear" onClick={reset}>
          <FilterX size={12} /> 清空筛选
        </button>
      )}
    </div>
  );
}
