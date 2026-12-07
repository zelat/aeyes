/**
 * 容器健康检查：
 *   HEALTHCHECK_URL              必填，健康检查地址
 *   HEALTHCHECK_INSECURE_TLS=1   允许自签名 HTTPS 证书
 * 仅当响应为 2xx 且 JSON 中 ok === true 时退出码为 0。
 */
import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';

const url = process.env.HEALTHCHECK_URL;
if (!url) {
  console.error('缺少 HEALTHCHECK_URL');
  process.exit(1);
}

const insecure = process.env.HEALTHCHECK_INSECURE_TLS === '1';
const requester = url.startsWith('https:') ? httpsGet : httpGet;

const timer = setTimeout(() => {
  console.error(`健康检查超时：${url}`);
  process.exit(1);
}, 5000);
timer.unref();

const request = requester(
  url,
  { timeout: 4000, ...(url.startsWith('https:') ? { rejectUnauthorized: !insecure } : {}) },
  (response) => {
    let body = '';
    response.setEncoding('utf8');
    response.on('data', (chunk) => {
      body += chunk;
    });
    response.on('end', () => {
      clearTimeout(timer);
      if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
        console.error(`健康检查失败：HTTP ${response.statusCode ?? 'unknown'}`);
        process.exit(1);
      }
      try {
        const payload = JSON.parse(body);
        if (payload?.ok === true) process.exit(0);
        console.error(`健康检查未就绪：${body.slice(0, 300)}`);
        process.exit(1);
      } catch {
        console.error(`健康检查响应不是 JSON：${body.slice(0, 300)}`);
        process.exit(1);
      }
    });
  },
);

request.on('timeout', () => {
  request.destroy(new Error('请求超时'));
});
request.on('error', (error) => {
  clearTimeout(timer);
  console.error(`健康检查连接失败：${error.message}`);
  process.exit(1);
});
