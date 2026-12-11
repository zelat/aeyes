import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  Boxes,
  Bug,
  LayoutDashboard,
  LogOut,
  Radar,
  RefreshCw,
  ScanSearch,
  Search,
  ShieldHalf,
  Waypoints,
  WifiOff,
} from 'lucide-react';
import { useAssets } from '../store/AssetsContext';
import { useAuth } from '../store/AuthContext';
import { ConfirmDialog, Toast, type ToastTone } from './ui';

const NAV_SECTIONS = [
  {
    label: '资产运营',
    items: [
      { to: '/', label: '总览', icon: LayoutDashboard, end: true },
      { to: '/assets', label: '资产清单', icon: Boxes },
      { to: '/topology', label: '资产拓扑', icon: Waypoints },
    ],
  },
  {
    label: '资产发现',
    items: [
      { to: '/scan', label: '资产扫描', icon: ScanSearch },
      { to: '/vuln-scan', label: '漏洞扫描', icon: Bug },
    ],
  },
];

function pageTitle(pathname: string): string {
  if (pathname.startsWith('/assets/')) return '资产详情';
  if (pathname.startsWith('/assets')) return '资产清单';
  if (pathname.startsWith('/topology')) return '资产拓扑';
  if (pathname.startsWith('/vuln-scan')) return '漏洞扫描';
  if (pathname.startsWith('/scan')) return '资产扫描';
  return '总览';
}

export function Layout() {
  const { assets, relations, resetData, loading, error, refresh } = useAssets();
  const { user, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [askReset, setAskReset] = useState(false);
  const [toast, setToast] = useState<{ message: string; tone: ToastTone } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const submitSearch = () => {
    const value = query.trim();
    navigate(value ? `/assets?q=${encodeURIComponent(value)}` : '/assets');
  };

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-brand">
          <span className="brand-mark">
            <ShieldHalf size={16} strokeWidth={2} />
          </span>
          <div className="brand-text">
            <strong>暴露面管理</strong>
            <span>Exposure Console</span>
          </div>
        </div>

        <nav className="sidebar-scroll">
          {NAV_SECTIONS.map((section) => (
            <div className="nav-section" key={section.label}>
              <div className="nav-section-label">{section.label}</div>
              {section.items.map((item) => {
                const Icon = item.icon;
                const count =
                  item.to === '/assets' ? assets.length : item.to === '/topology' ? relations.length : undefined;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.end}
                    className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
                  >
                    <Icon size={15} strokeWidth={1.8} />
                    <span>{item.label}</span>
                    {count !== undefined && <span className="nav-badge">{count}</span>}
                  </NavLink>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div className="dot-row">
            <span style={{ color: '#4ade80' }}>●</span>
            <span>API 已连接 · HTTPS 加密</span>
          </div>
          <div>v1.2.0 · JWT 鉴权 · PostgreSQL</div>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <div className="topbar-title">{pageTitle(location.pathname)}</div>

          <div className="search-box">
            <Search size={13} />
            <input
              ref={inputRef}
              value={query}
              placeholder="搜索资产、域名、IP 或端口…"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => event.key === 'Enter' && submitSearch()}
            />
            <span className="kbd">Ctrl K</span>
          </div>

          <div className="topbar-right">
            <span className="pill mono">最近 24 小时</span>
            {user?.role === 'admin' && (
              <button
                className="icon-btn"
                title="恢复初始资产数据"
                onClick={() => setAskReset(true)}
                aria-label="恢复初始资产数据"
              >
                <RefreshCw size={14} />
              </button>
            )}
            <span className="pill">
              <Radar size={12} />
              实时探测
            </span>
            <div className="avatar">{user?.name.slice(0, 1) ?? '—'}</div>
            <div className="user-chip">
              <strong>{user?.name ?? '未登录'}</strong>
              <span>{user?.authProvider === 'aad' ? 'Microsoft Entra ID' : '安全运营'} · {user?.role === 'admin' ? '管理员' : '分析员'}</span>
            </div>
            <button className="icon-btn" title="退出登录" onClick={() => void logout()} aria-label="退出登录">
              <LogOut size={14} />
            </button>
          </div>
        </header>

        <main className="content">
          {loading && assets.length === 0 ? (
            <div className="page-loading">
              <span className="spinner" />
              <span>正在从 API 加载资产台账…</span>
            </div>
          ) : error ? (
            <div className="page-loading error">
              <WifiOff size={22} />
              <strong style={{ color: 'var(--fg-secondary)' }}>无法连接后端服务</strong>
              <span>{error}</span>
              <button className="btn btn-primary btn-sm" onClick={() => void refresh()}>
                重新连接
              </button>
            </div>
          ) : (
            <Outlet />
          )}
        </main>
      </div>

      {askReset && (
        <ConfirmDialog
          title="恢复初始资产数据"
          message="将清空数据库中的资产与关系，并恢复初始的 6 条 Azure 防火墙资产。此操作不可撤销。"
          confirmText="恢复数据"
          onCancel={() => setAskReset(false)}
          onConfirm={() => {
            void resetData()
              .then(() => {
                setAskReset(false);
                setToast({ message: '已恢复初始资产数据', tone: 'success' });
              })
              .catch((err: Error) => setToast({ message: err.message, tone: 'danger' }));
          }}
        />
      )}
      {toast && <Toast message={toast.message} tone={toast.tone} />}
    </div>
  );
}
