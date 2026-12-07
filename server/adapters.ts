import type { CloudProvider } from '../src/types';

export interface SyncResult {
  provider: CloudProvider;
  name: string;
  status: 'skipped' | 'pending' | 'ok' | 'error';
  configured: boolean;
  discovered: number;
  message: string;
}

/**
 * 云资产适配器契约。
 * 真实接入时在 sync() 内调用官方 SDK（阿里云 OpenAPI、Azure Resource Manager、
 * 腾讯云 API、AWS SDK for China），把云资源映射为 AssetDraft 并调用 upsert。
 * 当前仅完成凭证探测与调用骨架，不做真实网络请求。
 */
interface CloudAdapter {
  provider: CloudProvider;
  name: string;
  envKeys: string[];
  configured: () => boolean;
  sync: () => Promise<SyncResult>;
}

const hasEnv = (keys: string[]) => keys.every((key) => Boolean(process.env[key]?.trim()));

function createAdapter(
  provider: CloudProvider,
  name: string,
  envKeys: string[],
  sdkHint: string,
): CloudAdapter {
  const configured = () => hasEnv(envKeys);
  return {
    provider,
    name,
    envKeys,
    configured,
    async sync() {
      if (!configured()) {
        return {
          provider,
          name,
          status: 'skipped',
          configured: false,
          discovered: 0,
          message: `未配置凭证（${envKeys.join(', ')}），已跳过本次同步`,
        };
      }
      // TODO: 在此接入 ${sdkHint}，拉取实例、EIP、安全组、WAF 等资源并写入资产台账。
      return {
        provider,
        name,
        status: 'pending',
        configured: true,
        discovered: 0,
        message: `适配器已就绪，接入 ${sdkHint} 后生效`,
      };
    },
  };
}

export const CLOUD_ADAPTERS: CloudAdapter[] = [
  createAdapter('aliyun', '阿里云', ['ALIYUN_ACCESS_KEY_ID', 'ALIYUN_ACCESS_KEY_SECRET'], '阿里云 OpenAPI SDK'),
  createAdapter(
    'azure-cn',
    'Azure 中国云',
    ['AZURE_CN_TENANT_ID', 'AZURE_CN_CLIENT_ID', 'AZURE_CN_CLIENT_SECRET', 'AZURE_CN_SUBSCRIPTION_ID'],
    'Azure Resource Manager SDK（世纪互联 endpoint）',
  ),
  createAdapter('tencent', '腾讯云', ['TENCENT_SECRET_ID', 'TENCENT_SECRET_KEY'], '腾讯云 API SDK'),
  createAdapter(
    'aws-cn',
    'AWS 中国云',
    ['AWS_CN_ACCESS_KEY_ID', 'AWS_CN_SECRET_ACCESS_KEY'],
    'AWS SDK（cn-north-1 / cn-northwest-1）',
  ),
];

export async function runSync(): Promise<SyncResult[]> {
  const results: SyncResult[] = [];
  for (const adapter of CLOUD_ADAPTERS) {
    try {
      results.push(await adapter.sync());
    } catch (error) {
      results.push({
        provider: adapter.provider,
        name: adapter.name,
        status: 'error',
        configured: adapter.configured(),
        discovered: 0,
        message: error instanceof Error ? error.message : '同步失败',
      });
    }
  }
  return results;
}
