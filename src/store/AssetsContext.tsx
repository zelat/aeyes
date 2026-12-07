import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Asset, AssetDraft, AuditEntry, CloudAccount, Relation, RelationType } from '../types';
import { api, type SyncResult } from '../api/client';

interface AssetsContextValue {
  assets: Asset[];
  relations: Relation[];
  audit: AuditEntry[];
  accounts: CloudAccount[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  createAsset: (draft: AssetDraft) => Promise<Asset>;
  updateAsset: (id: string, draft: AssetDraft) => Promise<Asset>;
  deleteAsset: (id: string) => Promise<void>;
  createRelation: (sourceId: string, targetId: string, type: RelationType, note?: string) => Promise<void>;
  deleteRelation: (id: string) => Promise<void>;
  syncClouds: () => Promise<{ syncedAt: string; results: SyncResult[] }>;
  resetData: () => Promise<void>;
  getAsset: (id: string) => Asset | undefined;
  relationsOf: (id: string) => Relation[];
}

const AssetsContext = createContext<AssetsContextValue | null>(null);

export function AssetsProvider({ children }: { children: ReactNode }) {
  const [assets, setAssets] = useState<Asset[]>([]);
  const [relations, setRelations] = useState<Relation[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [accounts, setAccounts] = useState<CloudAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [nextAssets, nextRelations, nextAudit, nextAccounts] = await Promise.all([
        api.listAssets(),
        api.listRelations(),
        api.listAudit(),
        api.listAccounts(),
      ]);
      setAssets(nextAssets);
      setRelations(nextRelations);
      setAudit(nextAudit);
      setAccounts(nextAccounts);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载资产台账失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const reloadAudit = useCallback(() => {
    void api.listAudit().then(setAudit).catch(() => undefined);
  }, []);

  const createAsset = useCallback(async (draft: AssetDraft) => {
    const asset = await api.createAsset(draft);
    setAssets((prev) => [asset, ...prev]);
    reloadAudit();
    return asset;
  }, [reloadAudit]);

  const updateAsset = useCallback(async (id: string, draft: AssetDraft) => {
    const asset = await api.updateAsset(id, draft);
    setAssets((prev) => prev.map((item) => (item.id === id ? asset : item)));
    reloadAudit();
    return asset;
  }, [reloadAudit]);

  const deleteAsset = useCallback(async (id: string) => {
    await api.deleteAsset(id);
    setAssets((prev) => prev.filter((item) => item.id !== id));
    setRelations((prev) => prev.filter((item) => item.sourceId !== id && item.targetId !== id));
    reloadAudit();
  }, [reloadAudit]);

  const createRelation = useCallback(
    async (sourceId: string, targetId: string, type: RelationType, note?: string) => {
      const relation = await api.createRelation(sourceId, targetId, type, note);
      setRelations((prev) => [...prev, relation]);
      reloadAudit();
    },
    [reloadAudit],
  );

  const deleteRelation = useCallback(async (id: string) => {
    await api.deleteRelation(id);
    setRelations((prev) => prev.filter((item) => item.id !== id));
    reloadAudit();
  }, [reloadAudit]);

  const syncClouds = useCallback(async () => {
    const result = await api.sync();
    const nextAccounts = await api.listAccounts();
    setAccounts(nextAccounts);
    return result;
  }, []);

  const resetData = useCallback(async () => {
    const state = await api.reset();
    setAssets(state.assets);
    setRelations(state.relations);
    setAudit(state.audit);
    const nextAccounts = await api.listAccounts();
    setAccounts(nextAccounts);
  }, []);

  const value = useMemo<AssetsContextValue>(
    () => ({
      assets,
      relations,
      audit,
      accounts,
      loading,
      error,
      refresh,
      createAsset,
      updateAsset,
      deleteAsset,
      createRelation,
      deleteRelation,
      syncClouds,
      resetData,
      getAsset: (id: string) => assets.find((item) => item.id === id),
      relationsOf: (id: string) => relations.filter((item) => item.sourceId === id || item.targetId === id),
    }),
    [
      assets,
      relations,
      audit,
      accounts,
      loading,
      error,
      refresh,
      createAsset,
      updateAsset,
      deleteAsset,
      createRelation,
      deleteRelation,
      syncClouds,
      resetData,
    ],
  );

  return <AssetsContext.Provider value={value}>{children}</AssetsContext.Provider>;
}

export function useAssets(): AssetsContextValue {
  const ctx = useContext(AssetsContext);
  if (!ctx) throw new Error('useAssets must be used inside AssetsProvider');
  return ctx;
}
