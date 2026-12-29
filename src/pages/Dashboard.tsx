import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Boxes, Bug, Plus, ShieldAlert, Radio, Waypoints, ArrowRight, Radar, Ghost } from 'lucide-react';
import { useAssets } from '../store/AssetsContext';
import { CloudChip, Panel, RiskBadge, StatCard, TypeChip, PageActions } from '../components/ui';
import { CloudAccountsSection } from './Accounts';
import { CLOUD_LIST, RISK_META, RISK_ORDER, TYPE_LIST, relativeTime } from '../constants';
import type { AssetType, VulnSummary } from '../types';

export function Dashboard() {
  const { api, assets, accounts } = useAssets();
  const navigate = useNavigate();
  const [vulnSummary, setVulnSummary] = useState<VulnSummary | null>(null);
  const lastSync = accounts.reduce<string | undefined>(
    (latest, account) => (!latest || account.syncAt > latest ? account.syncAt : latest),
    undefined,
  );

  // 漏洞统计随页面停留按固定频率刷新，与扫描任务结果保持同步
  useEffect(() => {
    let alive = true;
    const load = () => {
      if (document.visibilityState === 'hidden') return;
      api
        .vulnSummary()
        .then((summary) => {
          if (alive) setVulnSummary(summary);
        })
        .catch(() => undefined);
    };
    load();
    const timer = window.setInterval(load, 15_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') load();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      alive = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [api]);

  const stats = useMemo(() => {
    const criticalHigh = assets.filter((item) => item.risk === 'critical' || item.risk === 'high').length;
    const exposedPorts = assets.filter(
      (item) => item.type === 'port' && item.attributes.exposure === '互联网',
    ).length;
    const shadow = assets.filter((item) => item.tags.includes('影子资产')).length;
    return { criticalHigh, exposedPorts, assets: assets.length, shadow };
  }, [assets]);

  const topRisk = useMemo(
    () =>
      [...assets]
        .filter((item) => item.risk === 'critical' || item.risk === 'high')
        .sort((a, b) => RISK_ORDER[a.risk] - RISK_ORDER[b.risk])
        .slice(0, 6),
    [assets],
  );

  const typeCount = (type: AssetType) => assets.filter((item) => item.type === type).length;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>暴露面总览</h1>
          <p>统一纳管华为云、Azure 中国云、腾讯云、AWS 中国云的对外暴露资产与影子资产。</p>
        </div>
        <PageActions>
          <button className="btn" onClick={() => navigate('/topology')}>
            <Waypoints size={13} /> 查看拓扑
          </button>
          <button className="btn btn-primary" onClick={() => navigate('/assets?new=1')}>
            <Plus size={13} /> 录入资产
          </button>
        </PageActions>
      </div>

      <div className="hero-strip">
        <span className="hero-icon">
          <Radar size={16} />
        </span>
        <div>
          <strong>最近一次同步 · {lastSync ? relativeTime(lastSync) : '尚未同步'}</strong>
          <p>
            4 个云账号已登记，累计识别 {stats.assets} 个资产、{stats.shadow} 个影子资产；当前有{' '}
            <span style={{ color: 'var(--danger-text, #fca5a5)' }}>{stats.criticalHigh}</span> 个严重 / 高危暴露面待处置。
          </p>
        </div>
        <div className="right">
          <span className="live-dot">全量探测</span>
          <button className="btn btn-sm" onClick={() => navigate('/assets?risk=critical')}>
            处理高危 <ArrowRight size={12} />
          </button>
        </div>
      </div>

      <div className="stat-grid">
        <StatCard
          label="资产总数"
          value={assets.length}
          icon={<Boxes size={13} />}
          foot={`${CLOUD_LIST.length} 个云 · ${TYPE_LIST.length} 类资产`}
        />
        <StatCard
          label="严重 / 高危"
          value={stats.criticalHigh}
          color={RISK_META.critical.color}
          icon={<ShieldAlert size={13} />}
          foot="较上次同步 +2"
          trend="up"
        />
        <StatCard
          label="互联网暴露端口"
          value={stats.exposedPorts}
          color={RISK_META.high.color}
          icon={<Radio size={13} />}
          foot={`共 ${typeCount('port')} 个端口资产`}
        />
        <StatCard
          label="影子资产"
          value={stats.shadow}
          color="var(--warning-text, #f59e0b)"
          icon={<Ghost size={13} />}
          foot="资产扫描自动发现"
        />
        <StatCard
          label="漏洞数目"
          value={vulnSummary?.findings ?? 0}
          color={RISK_META.critical.color}
          icon={<Bug size={13} />}
          foot={
            vulnSummary
              ? `严重 ${vulnSummary.severity.critical} · 高危 ${vulnSummary.severity.high} · 中危 ${vulnSummary.severity.medium}`
              : '来自漏洞扫描结果'
          }
        />
      </div>

      <div style={{ marginBottom: 16 }}>
        <CloudAccountsSection vulnSummary={vulnSummary} />
      </div>

      <Panel
        title="高风险暴露资产"
        sub="严重与高危资产按风险排序，点击进入资产详情"
        right={
          <Link to="/assets?risk=critical" className="btn btn-sm">
            查看全部 <ArrowRight size={12} />
          </Link>
        }
        noBody
      >
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>资产</th>
                <th>类型</th>
                <th>云厂商</th>
                <th>地域</th>
                <th>风险</th>
                <th>负责人</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {topRisk.map((item) => (
                <tr key={item.id} onClick={() => navigate(`/assets/${item.id}`)} style={{ cursor: 'pointer' }}>
                  <td>
                    <div className="cell-strong">{item.name}</div>
                    <div className="cell-sub mono">{item.id}</div>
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
                  <td className="muted">{item.owner}</td>
                  <td className="text-right">
                    <ArrowRight size={13} className="subtle" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </>
  );
}
