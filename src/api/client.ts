import type {
  Asset,
  AssetDraft,
  AuditEntry,
  CloudAccount,
  Relation,
  RelationType,
  ScanPayload,
  ScanReport,
  ScanResult,
  ScanRunInput,
  ScanRunSnapshot,
  ScanStatus,
  StoreState,
  VulnCatalog,
  VulnScanRequest,
  VulnSummary,
  VulnTask,
  VulnTaskSummary,
} from '../types';

export async function readResponse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    let message = `请求失败（HTTP ${response.status}）`;
    try {
      const data = (await response.json()) as { error?: string };
      if (data?.error) message = data.error;
    } catch {
      /* keep default message */
    }
    throw new Error(message);
  }
  return (await response.json()) as T;
}

export interface SyncResult {
  provider: string;
  name: string;
  status: 'skipped' | 'pending' | 'ok' | 'error';
  configured: boolean;
  discovered: number;
  message: string;
}

export type BusinessApi = ReturnType<typeof createApi>;

export const createApi = (request: <T>(path: string, init?: RequestInit) => Promise<T>) => ({
  listAssets: () => request<Asset[]>('/assets'),
  createAsset: (draft: AssetDraft) =>
    request<Asset>('/assets', { method: 'POST', body: JSON.stringify(draft) }),
  updateAsset: (id: string, draft: AssetDraft) =>
    request<Asset>(`/assets/${id}`, { method: 'PUT', body: JSON.stringify(draft) }),
  deleteAsset: (id: string) => request<{ ok: boolean }>(`/assets/${id}`, { method: 'DELETE' }),

  listRelations: () => request<Relation[]>('/relations'),
  createRelation: (sourceId: string, targetId: string, type: RelationType, note?: string) =>
    request<Relation>('/relations', {
      method: 'POST',
      body: JSON.stringify({ sourceId, targetId, type, note }),
    }),
  deleteRelation: (id: string) => request<{ ok: boolean }>(`/relations/${id}`, { method: 'DELETE' }),

  listAudit: (limit = 200) => request<AuditEntry[]>(`/audit?limit=${limit}`),
  listAccounts: () => request<CloudAccount[]>('/accounts'),
  sync: () => request<{ syncedAt: string; results: SyncResult[] }>('/sync', { method: 'POST' }),
  reset: () => request<StoreState>('/reset', { method: 'POST' }),

  fofaStatus: () => request<ScanStatus>('/scan/status'),
  scan: async (payload: ScanPayload): Promise<ScanResult> => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 90_000);
    try {
      return await request<ScanResult>('/scan', {
        method: 'POST',
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (error) {
      if ((error as { name?: string })?.name === 'AbortError') {
        throw new Error('扫描请求超时（超过 90 秒），请缩小探测范围或稍后重试');
      }
      throw error;
    } finally {
      window.clearTimeout(timer);
    }
  },
  processScan: (payload: ScanRunInput) =>
    request<ScanReport>('/scan/process', { method: 'POST', body: JSON.stringify(payload) }),
  latestScan: () => request<ScanRunSnapshot | null>('/scan/latest'),

  vulnCatalog: () => request<VulnCatalog>('/vuln/catalog'),
  vulnSummary: () => request<VulnSummary>('/vuln/summary'),
  listVulnTasks: () => request<VulnTaskSummary[]>('/vuln/tasks'),
  createVulnTask: (payload: VulnScanRequest) =>
    request<VulnTask>('/vuln/tasks', { method: 'POST', body: JSON.stringify(payload) }),
  vulnTask: (id: string) => request<VulnTask>(`/vuln/tasks/${id}`),
  pauseVulnTask: (id: string) => request<VulnTask>(`/vuln/tasks/${id}/pause`, { method: 'POST' }),
  resumeVulnTask: (id: string) => request<VulnTask>(`/vuln/tasks/${id}/resume`, { method: 'POST' }),
  stopVulnTask: (id: string) => request<VulnTask>(`/vuln/tasks/${id}/stop`, { method: 'POST' }),
  deleteVulnTask: (id: string) => request<{ ok: boolean }>(`/vuln/tasks/${id}`, { method: 'DELETE' }),
});
