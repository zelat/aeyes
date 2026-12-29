import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client';
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client';
import { useCallback, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { MemoryRouter, Route, Routes, useLocation, type Location } from 'react-router-dom';
import { PAGES } from '../../src/navigation';
import { PageLayout } from '../../src/components/Layout';
import { AssetDetail } from '../../src/pages/AssetDetail';
import { AssetsProvider } from '../../src/store/AssetsContext';
import { createApi, readResponse } from '../../src/api/client';
import styles from '../../src/styles.css';
import { FofaSettings } from './FofaSettings';
import panelStyles from './panel.css';

export const inject = ['slots', 'layout'];

const panels = PAGES.map(page => ({
  ...page,
  id: `aeyes-${page.to.slice(1) || 'overview'}` as MainPanelId,
}));
type Panel = (typeof panels)[number];

const api = createApi(async <T,>(path: string, init?: RequestInit) => {
  const response = await fetch('./aeyes/api' + path, {
    ...init,
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    redirect: 'error',
  });
  if (response.status === 401) throw new Error('DSH 会话已失效，请重新打开 DeepSeek Harness');
  if (response.status === 403) throw new Error('仅 DSH 宿主所有者可以使用 Aeyes');
  return readResponse<T>(response);
});

// 站内链接可能跨越 DSH 面板，例如总览的风险筛选、拓扑中的资产详情。
function SwitchPanel({ open }: { open: (location: Location) => void }) {
  const location = useLocation();
  useLayoutEffect(() => open(location), [location, open]);
  return null;
}

function Page({ panel: { Component } }: { panel: Panel }) {
  const { search } = useLocation();
  return <Component key={search} />;
}

export function apply(ctx: Context) {
  ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config', key: 'dsh-plugin-aeyes',
  }, FofaSettings));

  // 只向目标面板传递一次完整路径，直接点击侧栏时从该页面的默认状态开始。
  let pending: { id: MainPanelId; location: Location } | undefined;
  function open(location: Location) {
    const target = panels.find(({ to }) =>
      location.pathname === to || (to === '/assets' && location.pathname.startsWith('/assets/')),
    );
    if (!target) return;
    pending = { id: target.id, location };
    ctx.layout.selectPanel(target.id);
  }

  panels.forEach((panel, index) => {
    const { id, to, label, icon: Icon } = panel;

    function MainPanel() {
      const [entry] = useState(() => pending?.id === id ? pending.location : to);
      useLayoutEffect(() => { pending = undefined; }, []);
      const [root, setRoot] = useState<ShadowRoot | null>(null);
      const mount = useCallback((node: HTMLDivElement | null) => {
        if (node) setRoot(node.shadowRoot ?? node.attachShadow({ mode: 'open' }));
      }, []);

      return (
        <div ref={mount} style={{ width: '100%', height: '100%', minWidth: 0, minHeight: 0 }}>
          {root && createPortal(
            <>
              <style>{styles + panelStyles}</style>
              <MemoryRouter initialEntries={[entry]}>
                <AssetsProvider api={api}>
                  <Routes>
                    <Route element={<PageLayout />}>
                      <Route path={to} element={<Page panel={panel} />} />
                      {to === '/assets' && <Route path="/assets/:id" element={<AssetDetail />} />}
                    </Route>
                    <Route path="*" element={<SwitchPanel open={open} />} />
                  </Routes>
                </AssetsProvider>
              </MemoryRouter>
            </>, root,
          )}
        </div>
      );
    }

    ctx.slots.inject('main', () => ctx.slots.register({
      name: 'main', key: id,
    }, MainPanel));
    ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist', id, order: index - panels.length, label,
    }, ({ size }) => <Icon size={size} aria-hidden />));
  });
}
