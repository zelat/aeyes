import { Boxes, Bug, LayoutDashboard, ScanSearch, Waypoints } from 'lucide-react';
import { Dashboard } from './pages/Dashboard';
import { Assets } from './pages/Assets';
import { Topology } from './pages/Topology';
import { Scan } from './pages/Scan';
import { VulnScan } from './pages/VulnScan';

export const PAGES = [
  { to: '/', label: '总览', icon: LayoutDashboard, Component: Dashboard },
  { to: '/assets', label: '资产清单', icon: Boxes, Component: Assets },
  { to: '/topology', label: '资产拓扑', icon: Waypoints, Component: Topology },
  { to: '/scan', label: '资产扫描', icon: ScanSearch, Component: Scan },
  { to: '/vuln-scan', label: '漏洞扫描', icon: Bug, Component: VulnScan },
];
