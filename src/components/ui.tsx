import type { ReactNode } from 'react';
import { useOutletContext } from 'react-router-dom';
import type { LucideIcon } from 'lucide-react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Link2,
  Network,
  Radio,
  SearchX,
  Server,
  Shield,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { AssetStatus, AssetType, CloudProvider, RiskLevel } from '../types';
import { CLOUDS, RISK_META, STATUS_META, TYPE_META } from '../constants';
import tencentDomain from '../assets/cloud/tencent/domain.svg';
import tencentIp from '../assets/cloud/tencent/ip.svg';
import tencentPort from '../assets/cloud/tencent/port.svg';
import tencentHost from '../assets/cloud/tencent/host.svg';
import tencentBastion from '../assets/cloud/tencent/bastion.svg';
import tencentFirewall from '../assets/cloud/tencent/firewall.svg';
import azureDomain from '../assets/cloud/azure/domain.svg';
import azureIp from '../assets/cloud/azure/ip.svg';
import azurePort from '../assets/cloud/azure/port.svg';
import azureHost from '../assets/cloud/azure/host.svg';
import azureBastion from '../assets/cloud/azure/bastion.svg';
import azureFirewall from '../assets/cloud/azure/firewall.svg';

const TYPE_ICON: Record<AssetType, LucideIcon> = {
  'root-domain': Link2,
  'sub-domain': Link2,
  ip: Network,
  port: Radio,
  host: Server,
  bastion: ShieldCheck,
  firewall: Shield,
  waf: ShieldAlert,
};

// 腾讯云 / Azure 中国云使用官方产品 SVG 图标，其余云厂商沿用通用图标
const CLOUD_TYPE_ICONS: Partial<Record<CloudProvider, Record<AssetType, string>>> = {
  tencent: {
    'root-domain': tencentDomain,
    'sub-domain': tencentDomain,
    ip: tencentIp,
    port: tencentPort,
    host: tencentHost,
    bastion: tencentBastion,
    firewall: tencentFirewall,
    waf: tencentFirewall,
  },
  'azure-cn': {
    'root-domain': azureDomain,
    'sub-domain': azureDomain,
    ip: azureIp,
    port: azurePort,
    host: azureHost,
    bastion: azureBastion,
    firewall: azureFirewall,
    waf: azureFirewall,
  },
};

export function cloudTypeIconUrl(type: AssetType, cloud?: CloudProvider): string | undefined {
  return cloud ? CLOUD_TYPE_ICONS[cloud]?.[type] : undefined;
}

export function TypeIcon({
  type,
  cloud,
  size = 13,
}: {
  type: AssetType;
  cloud?: CloudProvider;
  size?: number;
}) {
  const src = cloudTypeIconUrl(type, cloud);
  if (src) {
    return <img className="vendor-icon" src={src} alt="" width={size} height={size} />;
  }
  const Icon = TYPE_ICON[type];
  return <Icon size={size} strokeWidth={1.8} />;
}

export function TypeChip({ type, cloud }: { type: AssetType; cloud?: CloudProvider }) {
  return (
    <span className="type-chip">
      <span style={{ color: TYPE_META[type].color, display: 'inline-flex' }}>
        <TypeIcon type={type} cloud={cloud} />
      </span>
      {TYPE_META[type].label}
    </span>
  );
}

export function RiskBadge({ risk }: { risk: RiskLevel }) {
  const meta = RISK_META[risk];
  return (
    <span
      className="badge"
      data-risk={risk}
      style={{ color: `var(--risk-text, ${meta.color})`, background: `${meta.color}18`, borderColor: `${meta.color}38` }}
    >
      <i className="dot" />
      {meta.label}
    </span>
  );
}

export function StatusDot({ status }: { status: AssetStatus }) {
  return <span className={`status-dot ${STATUS_META[status].className}`}>{STATUS_META[status].label}</span>;
}

export function CloudChip({ cloud }: { cloud: CloudProvider }) {
  return (
    <span className="cloud-chip">
      <i className="cloud-dot" style={{ background: CLOUDS[cloud].color }} />
      {CLOUDS[cloud].name}
    </span>
  );
}

export function PageActions({ children }: { children?: ReactNode }) {
  const context = useOutletContext<{ tools?: ReactNode } | null>();
  return <div className="page-head-actions">{context?.tools}{children}</div>;
}

export function Panel({
  title,
  sub,
  right,
  children,
  noBody,
}: {
  title?: ReactNode;
  sub?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
  noBody?: boolean;
}) {
  return (
    <section className="panel">
      {title && (
        <div className="panel-head">
          <div>
            <h2>{title}</h2>
            {sub && <div className="sub">{sub}</div>}
          </div>
          {right && <div className="right">{right}</div>}
        </div>
      )}
      {noBody ? children : <div className="panel-body">{children}</div>}
    </section>
  );
}

export function StatCard({
  label,
  value,
  icon,
  foot,
  color = 'var(--fg-primary)',
  trend,
}: {
  label: string;
  value: ReactNode;
  icon?: ReactNode;
  foot?: ReactNode;
  color?: string;
  trend?: 'up' | 'down';
}) {
  return (
    <div className="stat-card">
      <div className="stat-label">
        <span>{label}</span>
        {icon}
      </div>
      <div className="stat-value" style={{ color }}>
        {value}
      </div>
      {foot && (
        <div className="stat-foot">
          {trend === 'up' && <ArrowUpRight size={11} className="trend-up" />}
          {trend === 'down' && <ArrowDownRight size={11} className="trend-down" />}
          {foot}
        </div>
      )}
    </div>
  );
}

export function Modal({
  title,
  subtitle,
  onClose,
  children,
  footer,
  small,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  small?: boolean;
}) {
  return (
    <div className="overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className={`modal ${small ? 'modal-sm' : ''}`} role="dialog" aria-modal="true">
        <div className="modal-head">
          <div>
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">
            <X size={15} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function ConfirmDialog({
  title,
  message,
  onCancel,
  onConfirm,
  confirmText = '确认删除',
}: {
  title: string;
  message: ReactNode;
  onCancel: () => void;
  onConfirm: () => void;
  confirmText?: string;
}) {
  return (
    <Modal
      title={title}
      onClose={onCancel}
      small
      footer={
        <>
          <button className="btn" onClick={onCancel}>
            取消
          </button>
          <button className="btn btn-danger" onClick={onConfirm}>
            {confirmText}
          </button>
        </>
      }
    >
      <div className="hstack" style={{ alignItems: 'flex-start', gap: 12 }}>
        <span
          style={{
            width: 32,
            height: 32,
            borderRadius: 8,
            display: 'grid',
            placeItems: 'center',
            background: 'rgba(239,68,68,.12)',
            border: '1px solid rgba(239,68,68,.28)',
            color: 'var(--danger-text, #fca5a5)',
            flexShrink: 0,
          }}
        >
          <AlertTriangle size={16} />
        </span>
        <div style={{ fontSize: 12, color: 'var(--fg-secondary)', lineHeight: 1.7 }}>{message}</div>
      </div>
    </Modal>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <SearchX size={26} />
      <strong>{title}</strong>
      <p>{description}</p>
      {action && <div style={{ marginTop: 14 }}>{action}</div>}
    </div>
  );
}

export function CloudMark({ cloud, size = 30 }: { cloud: CloudProvider; size?: number }) {
  const label = cloud === 'azure-cn' ? 'Az' : cloud === 'aws-cn' ? 'AW' : cloud === 'huawei' ? 'HW' : 'Tx';
  return (
    <span
      className="cloud-logo"
      style={{
        width: size,
        height: size,
        background: `linear-gradient(135deg, ${CLOUDS[cloud].color}, ${CLOUDS[cloud].color}88)`,
        fontSize: size * 0.34,
      }}
    >
      {label}
    </span>
  );
}

export type ToastTone = 'success' | 'danger';

export function Toast({ message, tone = 'success' }: { message: string; tone?: ToastTone }) {
  return (
    <div className={`toast ${tone === 'danger' ? 'danger' : ''}`} role="status">
      {tone === 'danger' ? <AlertTriangle size={14} /> : <ShieldCheck size={14} />}
      {message}
    </div>
  );
}
