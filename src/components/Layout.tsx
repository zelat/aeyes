import { useEffect, useState } from 'react';
import { Outlet } from 'react-router-dom';
import { WifiOff } from 'lucide-react';
import { useAssets } from '../store/AssetsContext';
import { ConfirmDialog, Toast, type ToastTone } from './ui';
import { PanelTools } from './PanelTools';

export function PageLayout() {
  const { assets, resetData, loading, error, refresh } = useAssets();
  const [askReset, setAskReset] = useState(false);
  const [toast, setToast] = useState<{ message: string; tone: ToastTone } | null>(null);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  return (
    <div className="app-shell">
      <div className="main">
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
            <Outlet context={{ tools: <PanelTools reset={() => setAskReset(true)} /> }} />
          )}
        </main>
      </div>

      {askReset && (
        <ConfirmDialog
          title="恢复初始资产数据"
          message="将清空当前资产、关系和审计记录，恢复内置演示数据。此操作不可撤销。"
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
