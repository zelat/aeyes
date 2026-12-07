import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, RefreshCw, ShieldAlert } from 'lucide-react';
import { useAssets } from '../store/AssetsContext';
import { CloudMark, Panel, Toast, type ToastTone } from '../components/ui';
import { CLOUDS, RISK_META, TYPE_LIST, TYPE_META, formatDateTime } from '../constants';
import type { VulnSummary } from '../types';

/** 云账号完整内容区块：云账号卡片、分布表格、接入说明与同步操作，供云账号页与总览页复用 */
export function CloudAccountsSection({
  showTitle = true,
  vulnSummary,
}: {
  showTitle?: boolean;
  vulnSummary?: VulnSummary | null;
}) {
  const { assets, relations, accounts, syncClouds } = useAssets();
  const [syncing, setSyncing] = useState(false);
  const [toast, setToast] = useState<{ message: string; tone: ToastTone } | null>(null);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const rows = accounts.map((account) => {
    const cloudAssets = assets.filter((item) => item.cloud === account.id);
    const high = cloudAssets.filter((item) => item.risk === 'critical' || item.risk === 'high').length;
    const exposed = cloudAssets.filter(
      (item) => item.type === 'port' && item.attributes.exposure === '互联网',
    ).length;
    const shadow = cloudAssets.filter((item) => item.tags.includes('影子资产')).length;
    const nodeIds = new Set(cloudAssets.map((item) => item.id));
    const cloudRelations = relations.filter((rel) => nodeIds.has(rel.sourceId) && nodeIds.has(rel.targetId));
    const severity = vulnSummary?.byCloud[account.id];
    return { account, cloudAssets, high, exposed, shadow, cloudRelations, severity };
  });

  const lastSync = accounts.reduce<string | undefined>(
    (latest, account) => (!latest || account.syncAt > latest ? account.syncAt : latest),
    undefined,
  );

  const doSync = async () => {
    setSyncing(true);
    try {
      const { results } = await syncClouds();
      const ok = results.filter((item) => item.status === 'ok').length;
      const pending = results.filter((item) => item.status === 'pending').length;
      const skipped = results.filter((item) => item.status === 'skipped').length;
      setToast({
        message: `同步已执行：完成 ${ok} · 待接入 ${pending} · 跳过 ${skipped}`,
        tone: skipped === results.length ? 'danger' : 'success',
      });
    } catch (error) {
      setToast({ message: error instanceof Error ? error.message : '同步失败', tone: 'danger' });
    } finally {
      setSyncing(false);
    }
  };

  return (
    <>
      <div className="hstack" style={{ marginBottom: 14, flexWrap: 'wrap', gap: 10 }}>
        {showTitle && (
          <div className="section-title" style={{ margin: 0 }}>
            云账号{' '}
            <span className="subtle">已登记 4 个中国区云账号，尚未接入云 API</span>
          </div>
        )}
        <div style={{ flex: 1 }} />
        {lastSync && <span className="pill mono">最近同步 {formatDateTime(lastSync)}</span>}
        <button className="btn btn-primary" onClick={() => void doSync()} disabled={syncing}>
          <RefreshCw size={13} className={syncing ? 'spin-icon' : undefined} />
          {syncing ? '同步中…' : '立即同步'}
        </button>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(276px, 1fr))',
          gap: 14,
          marginBottom: 16,
        }}
      >
        {rows.map(({ account, cloudAssets, exposed, shadow, cloudRelations, severity }) => {
          // 当前系统登记的均为公有云账号；非公有云保持原有展示
          const isPublic = account.id !== 'unknown';
          return (
          <div
            className="cloud-card"
            key={account.id}
            style={{ ['--cloud-color' as string]: CLOUDS[account.id].color }}
          >
            <div className="cloud-card-head">
              <CloudMark cloud={account.id} size={34} />
              <div className="cloud-meta">
                <strong>{account.name}</strong>
                <span>{account.accountId}</span>
              </div>
              {!isPublic && (
                <span
                  className="badge"
                  style={{
                    marginLeft: 'auto',
                    color: '#94a3b8',
                    background: 'rgba(148,163,184,.12)',
                    borderColor: 'rgba(148,163,184,.3)',
                  }}
                >
                  <i className="dot" />
                  未连接
                </span>
              )}
            </div>

            <div className="cloud-stats">
              <div className="cloud-stat">
                <span>资产数量</span>
                <strong>{cloudAssets.length}</strong>
              </div>
              <div className="cloud-stat">
                <span>公网端口</span>
                <strong>{exposed}</strong>
              </div>
              <div className="cloud-stat">
                <span>{isPublic ? '影子资产' : '内部关系'}</span>
                <strong>{isPublic ? shadow : cloudRelations.length}</strong>
              </div>
              <div className="cloud-stat">
                <span>严重漏洞</span>
                <strong style={{ color: severity && severity.critical > 0 ? RISK_META.critical.color : undefined }}>
                  {severity?.critical ?? 0}
                </strong>
              </div>
              <div className="cloud-stat">
                <span>高危漏洞</span>
                <strong style={{ color: severity && severity.high > 0 ? RISK_META.high.color : undefined }}>
                  {severity?.high ?? 0}
                </strong>
              </div>
              <div className="cloud-stat">
                <span>中危漏洞</span>
                <strong style={{ color: severity && severity.medium > 0 ? RISK_META.medium.color : undefined }}>
                  {severity?.medium ?? 0}
                </strong>
              </div>
            </div>

            <div className="region-tags">
              {account.regions.map((region) => (
                <span className="tag" key={region}>
                  {region}
                </span>
              ))}
            </div>

            <div className="cloud-foot">
              {!isPublic && (
                <>
                  <span>负责人 {account.owner}</span>
                  <span>·</span>
                  <span className="mono">{formatDateTime(account.syncAt)} 同步</span>
                </>
              )}
              <Link to={`/assets?cloud=${account.id}`} className="btn btn-sm" style={{ marginLeft: 'auto' }}>
                查看资产 <ArrowRight size={12} />
              </Link>
            </div>
          </div>
          );
        })}
      </div>

      <Panel
        title="云厂商 × 资产类型分布"
        sub="四个云账号下的资产类型明细"
        right={
          <Link to="/topology" className="btn btn-sm">
            关系拓扑 <ArrowRight size={12} />
          </Link>
        }
        noBody
      >
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>云账号</th>
                {TYPE_LIST.map((type) => (
                  <th key={type} className="text-right">
                    {TYPE_META[type].label}
                  </th>
                ))}
                <th className="text-right">合计</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ account, cloudAssets, high }) => (
                <tr key={account.id}>
                  <td>
                    <div className="hstack" style={{ gap: 8 }}>
                      <i
                        style={{
                          width: 7,
                          height: 7,
                          borderRadius: 2,
                          background: CLOUDS[account.id].color,
                          display: 'inline-block',
                        }}
                      />
                      <span className="cell-strong">{CLOUDS[account.id].name}</span>
                      {high > 0 && (
                        <span className="hstack" style={{ gap: 3, color: RISK_META.critical.color, fontSize: 10 }}>
                          <ShieldAlert size={10} /> {high}
                        </span>
                      )}
                    </div>
                  </td>
                  {TYPE_LIST.map((type) => {
                    const count = cloudAssets.filter((item) => item.type === type).length;
                    return (
                      <td key={type} className={`text-right mono ${count ? '' : 'subtle'}`}>
                        {count || '—'}
                      </td>
                    );
                  })}
                  <td className="text-right mono cell-strong">{cloudAssets.length}</td>
                </tr>
              ))}
              <tr>
                <td className="cell-strong">全部云账号</td>
                {TYPE_LIST.map((type) => (
                  <td key={type} className="text-right mono muted">
                    {assets.filter((item) => item.type === type).length}
                  </td>
                ))}
                <td className="text-right mono cell-strong">{assets.length}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </Panel>

      {toast && <Toast message={toast.message} tone={toast.tone} />}
    </>
  );
}
