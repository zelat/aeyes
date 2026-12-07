import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { resolve } from 'node:path';
import { generate } from 'selfsigned';

const TLS_DIR = resolve(process.cwd(), 'data', 'tls');
const KEY_FILE = process.env.TLS_KEY ?? resolve(TLS_DIR, 'key.pem');
const CERT_FILE = process.env.TLS_CERT ?? resolve(TLS_DIR, 'cert.pem');

export interface TlsMaterial {
  key: string;
  cert: string;
  selfSigned: boolean;
}

/**
 * 读取 TLS 证书：
 * 1. 优先使用 TLS_KEY / TLS_CERT 指定的生产证书；
 * 2. 否则使用 data/tls 下的证书；
 * 3. 本地开发缺省时自动生成 127.0.0.1 / localhost 自签名证书（825 天）。
 * 设置 HTTPS=false 可退回 HTTP（仅限内网调试）。
 */
export async function loadTls(): Promise<TlsMaterial | null> {
  if (process.env.HTTPS === 'false') return null;

  if (existsSync(KEY_FILE) && existsSync(CERT_FILE)) {
    return {
      key: readFileSync(KEY_FILE, 'utf8'),
      cert: readFileSync(CERT_FILE, 'utf8'),
      selfSigned: !process.env.TLS_KEY && !process.env.TLS_CERT,
    };
  }

  if (process.env.TLS_KEY || process.env.TLS_CERT) {
    throw new Error('已指定 TLS_KEY / TLS_CERT，但对应证书文件不存在');
  }

  mkdirSync(TLS_DIR, { recursive: true });
  const extraHosts = (process.env.TLS_HOSTS ?? '')
    .split(',')
    .map((host) => host.trim())
    .filter(Boolean);
  const extraAltNames = extraHosts.map((host) =>
    isIP(host) ? { type: 7 as const, ip: host } : { type: 2 as const, value: host },
  );
  const pems = await generate(
    [{ name: 'commonName', value: '127.0.0.1' }],
    {
      notAfterDate: new Date(Date.now() + 825 * 24 * 60 * 60 * 1000),
      keySize: 2048,
      algorithm: 'sha256',
      extensions: [
        {
          name: 'subjectAltName',
          altNames: [
            { type: 2, value: 'localhost' },
            { type: 7, ip: '127.0.0.1' },
            ...extraAltNames,
          ],
        },
      ],
    },
  );
  writeFileSync(KEY_FILE, pems.private);
  writeFileSync(CERT_FILE, pems.cert);
  console.log(`[tls] 已生成自签名开发证书：${CERT_FILE}`);
  return { key: pems.private, cert: pems.cert, selfSigned: true };
}
