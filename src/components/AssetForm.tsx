import { useMemo, useState } from 'react';
import type { Asset, AssetDraft, AssetType, CloudProvider, RiskLevel, AssetStatus } from '../types';
import {
  ATTRIBUTE_SCHEMA,
  CLOUDS,
  CLOUD_LIST,
  CLOUD_REGIONS,
  RISK_META,
  STATUS_META,
  TYPE_LIST,
  TYPE_META,
} from '../constants';
import { Modal, TypeIcon } from './ui';

interface Props {
  asset?: Asset;
  assets: Asset[];
  defaultType?: AssetType;
  onClose: () => void;
  onSubmit: (draft: AssetDraft) => void;
}

function draftFromAsset(asset?: Asset, defaultType?: AssetType): AssetDraft {
  if (asset) {
    return {
      name: asset.name,
      type: asset.type,
      cloud: asset.cloud,
      region: asset.region,
      risk: asset.risk,
      status: asset.status,
      owner: asset.owner,
      tags: asset.tags.join(', '),
      attributes: { ...asset.attributes },
    };
  }
  return {
    name: '',
    type: defaultType ?? 'root-domain',
    cloud: 'huawei',
    region: CLOUD_REGIONS.huawei[0],
    risk: 'medium',
    status: 'online',
    owner: '张伟',
    tags: '',
    attributes: {},
  };
}

export function AssetForm({ asset, assets, defaultType, onClose, onSubmit }: Props) {
  const [draft, setDraft] = useState<AssetDraft>(() => draftFromAsset(asset, defaultType));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const schema = useMemo(() => ATTRIBUTE_SCHEMA[draft.type], [draft.type]);
  const ipAssets = useMemo(() => assets.filter((item) => item.type === 'ip'), [assets]);
  const ipOf = (item: Asset) => String(item.attributes.address ?? item.name).trim();

  const patch = (next: Partial<AssetDraft>) => setDraft((prev) => ({ ...prev, ...next }));

  const setType = (type: AssetType) => {
    setDraft((prev) => ({ ...prev, type, attributes: {} }));
  };

  const setCloud = (cloud: CloudProvider) => {
    setDraft((prev) => ({ ...prev, cloud, region: CLOUD_REGIONS[cloud][0] }));
  };

  const submit = () => {
    const nextErrors: Record<string, string> = {};
    if (!draft.name.trim()) nextErrors.name = '请填写资产名称';
    schema.forEach((field) => {
      if (field.required && !(draft.attributes[field.key] ?? '').trim()) {
        nextErrors[field.key] = `请填写${field.label}`;
      }
    });
    if (draft.type === 'port') {
      const ip = (draft.attributes.ip ?? '').trim();
      if (ip && !ipAssets.some((item) => ipOf(item) === ip)) {
        nextErrors.ip = '请选择系统中已录入的 IP 资产';
      }
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    const attributes: Record<string, string> = {};
    schema.forEach((field) => {
      const value = (draft.attributes[field.key] ?? '').trim();
      if (value) attributes[field.key] = value;
    });
    onSubmit({ ...draft, attributes });
  };

  return (
    <Modal
      title={asset ? '编辑资产' : '录入新资产'}
      subtitle={asset ? `${asset.name} · ${TYPE_META[asset.type].label}` : '登记云上暴露面资产并纳入台账管理'}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" onClick={submit}>
            {asset ? '保存修改' : '创建资产'}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <div className="field">
          <label>
            资产类型 <em>*</em>
          </label>
          <select value={draft.type} onChange={(event) => setType(event.target.value as AssetType)}>
            {TYPE_LIST.map((type) => (
              <option key={type} value={type}>
                {TYPE_META[type].label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>
            云厂商 <em>*</em>
          </label>
          <select value={draft.cloud} onChange={(event) => setCloud(event.target.value as CloudProvider)}>
            {CLOUD_LIST.map((cloud) => (
              <option key={cloud} value={cloud}>
                {CLOUDS[cloud].name}
              </option>
            ))}
          </select>
        </div>

        <div className="field span-2">
          <label>
            资产名称 <em>*</em>
          </label>
          <input
            value={draft.name}
            placeholder="如 www.example.com / 47.96.12.34 / ecs-web-prod-01"
            onChange={(event) => patch({ name: event.target.value })}
          />
          {errors.name ? <span className="error">{errors.name}</span> : <span className="hint">{TYPE_META[draft.type].description}</span>}
        </div>

        <div className="field">
          <label>地域 / 可用区</label>
          <select value={draft.region} onChange={(event) => patch({ region: event.target.value })}>
            {CLOUD_REGIONS[draft.cloud].map((region) => (
              <option key={region} value={region}>
                {region}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>负责人</label>
          <input value={draft.owner} placeholder="资产责任人" onChange={(event) => patch({ owner: event.target.value })} />
        </div>

        {asset && (
          <div className="field">
            <label>风险等级</label>
            <select value={draft.risk} onChange={(event) => patch({ risk: event.target.value as RiskLevel })}>
              {(Object.keys(RISK_META) as RiskLevel[]).map((risk) => (
                <option key={risk} value={risk}>
                  {RISK_META[risk].label}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="field">
          <label>运行状态</label>
          <select value={draft.status} onChange={(event) => patch({ status: event.target.value as AssetStatus })}>
            {(Object.keys(STATUS_META) as AssetStatus[]).map((status) => (
              <option key={status} value={status}>
                {STATUS_META[status].label}
              </option>
            ))}
          </select>
        </div>

        <div className="field span-2">
          <label>标签</label>
          <input value={draft.tags} placeholder="多个标签用逗号分隔，如 生产, 对外" onChange={(event) => patch({ tags: event.target.value })} />
        </div>

        {schema.length > 0 && (
          <>
            <div className="form-section-title">
              <TypeIcon type={draft.type} cloud={draft.cloud} size={11} />
              {TYPE_META[draft.type].label} · 类型属性
            </div>

            {schema.map((field) => (
              <div className="field" key={field.key}>
                <label>
                  {field.label} {field.required && <em>*</em>}
                </label>
                {draft.type === 'port' && field.key === 'ip' ? (
                  <select
                    value={draft.attributes.ip ?? ''}
                    onChange={(event) => patch({ attributes: { ...draft.attributes, ip: event.target.value } })}
                  >
                    <option value="">请选择 IP 地址</option>
                    {ipAssets.map((item) => {
                      const value = ipOf(item);
                      return (
                        <option key={item.id} value={value}>
                          {value}
                          {item.attributes.scope ? ` · ${item.attributes.scope}` : ''}
                        </option>
                      );
                    })}
                    {draft.attributes.ip && !ipAssets.some((item) => ipOf(item) === draft.attributes.ip) && (
                      <option value={draft.attributes.ip}>{draft.attributes.ip}（历史值）</option>
                    )}
                  </select>
                ) : field.options ? (
                  <select
                    value={draft.attributes[field.key] ?? ''}
                    onChange={(event) =>
                      patch({ attributes: { ...draft.attributes, [field.key]: event.target.value } })
                    }
                  >
                    <option value="">未设置</option>
                    {field.options.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    value={draft.attributes[field.key] ?? ''}
                    placeholder={field.placeholder}
                    onChange={(event) =>
                      patch({ attributes: { ...draft.attributes, [field.key]: event.target.value } })
                    }
                  />
                )}
                {errors[field.key] && <span className="error">{errors[field.key]}</span>}
              </div>
            ))}
          </>
        )}
      </div>
    </Modal>
  );
}
