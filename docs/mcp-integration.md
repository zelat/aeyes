# MCP 服务第三方 AI 接入文档

本文档面向需要接入资产暴露面控制台的第三方 AI 客户端，说明鉴权配置、工具发现、接口调用与常见问题。服务实现与部署细节见 [mcp.md](mcp.md)。

## 1. 接入信息

| 项目 | 值 |
| --- | --- |
| MCP 端点 | `POST http://127.0.0.1:8790/mcp` |
| 传输协议 | MCP Streamable HTTP（无状态） |
| 健康检查 | `GET http://127.0.0.1:8790/health` |
| 协议版本 | `2025-03-26`（由服务端与客户端协商） |
| 鉴权方式 | `Authorization: Bearer <MCP_API_KEY>` 或 `X-API-Key: <MCP_API_KEY>` |
| 本地客户端 | 支持 stdio 传输，见第 5.2 节 |
| 工具数量 | 27 个，按客户端权限动态过滤 |

MCP 服务不直接访问业务数据库，所有工具调用都会以独立服务账号转发到现有业务 API。

## 2. 鉴权配置

### 2.1 签发第三方 API Key

在 MCP 服务所在环境的 `.env` 中配置 `MCP_API_KEYS`：

```dotenv
# 格式：API Key:客户端ID:权限范围;API Key:客户端ID:权限范围
MCP_API_KEYS=ai-reader-key-0123456789abcdef:reader-ai:read;ai-ops-key-0123456789abcdef:ops-ai:read,write,scan
```

规则：

- 每个第三方 AI 使用独立 Key，便于单独禁用与轮换；
- API Key 至少 16 个字符，建议使用 32 位以上随机字符串；
- Key 中不能包含 `:` 或 `;`；
- 多个客户端用 `;` 或换行分隔；
- 修改 `MCP_API_KEYS` 后需重启 MCP 服务。

生成随机 Key 的示例：

```bash
# Linux / macOS
openssl rand -hex 24

# Windows PowerShell
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
$bytes = New-Object byte[] 24
$rng.GetBytes($bytes)
-join ($bytes | ForEach-Object { $_.ToString('x2') })
```

### 2.2 权限范围

| 权限 | 可调用工具 | 适用场景 |
| --- | --- | --- |
| `read` | 14 个只读工具：资产、关系、审计、云账号、扫描状态、漏洞目录与任务查询等 | 问答、分析、报表生成 |
| `write` | 6 个写入工具：资产增删改、关系增删、云资产同步 | 自动化运维、资产维护 |
| `scan` | 7 个扫描工具：资产扫描、结果处理、漏洞任务创建/暂停/恢复/终止/删除 | 扫描编排、漏洞运营 |
| `*` | 全部工具 | 受信任的内部 Agent，谨慎使用 |

推荐的权限组合：

- 只读分析类 AI：`read`
- 资产维护类 AI：`read,write`
- 扫描编排类 AI：`read,scan`
- 全功能运营 Agent：`read,write,scan`

### 2.3 上游业务账号

MCP 服务使用独立服务账号登录业务 API，第三方 AI 不会接触业务 JWT：

```dotenv
MCP_API_BASE_URL=https://127.0.0.1:8787
MCP_API_USERNAME=admin
MCP_API_PASSWORD=Admin@12345
```

- 业务 API 默认使用 `data/tls` 下的自签名证书，MCP 在回环地址下会自动信任该证书；
- 若业务 API 以 `HTTPS=false` 启动，将 `MCP_API_BASE_URL` 改为 `http://127.0.0.1:8787`；
- 也可设置 `MCP_API_TOKEN` 直接使用预签发 JWT，避免配置账号密码；
- 生产环境建议为 MCP 创建独立的低权限业务账号。

### 2.4 安全边界

- 未携带或携带错误 Key 的请求返回 `401`，不会进入 MCP 协议处理；
- 未授权工具不会出现在 `tools/list` 中，即使直接调用也会返回工具不存在；
- 登录接口 `/api/auth/login` 与重置接口 `/api/reset` 已从工具清单排除；
- MCP 服务默认只监听 `127.0.0.1`，远程访问应通过 TLS 反向代理；
- 所有调用都会记录 `clientId`、工具名、状态码、耗时与错误码，可通过 `MCP_LOG_FILE` 落盘。

## 3. 启动服务

```bash
# 启动现有业务 API
npm start

# 启动 MCP 服务（HTTP）
npm run mcp
```

启动日志示例：

```text
{"event":"routes_discovered","routes":29,"tools":27,"autoTools":0}
{"event":"mcp_ready","transport":"streamable-http","url":"http://127.0.0.1:8790/mcp"}
```

验证：

```bash
curl -s http://127.0.0.1:8790/health
```

## 4. 协议调用流程

标准 MCP 客户端会自动完成 `initialize`、`tools/list` 与 `tools/call`。手工调试时按以下顺序调用。

### 4.1 初始化

```bash
curl -s http://127.0.0.1:8790/mcp \
  -H "Authorization: Bearer ai-reader-key-0123456789abcdef" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {
      "protocolVersion": "2025-03-26",
      "capabilities": {},
      "clientInfo": { "name": "third-party-ai", "version": "1.0.0" }
    }
  }'
```

响应核心字段：

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "protocolVersion": "2025-03-26",
    "capabilities": { "tools": { "listChanged": true } },
    "serverInfo": { "name": "aeyes-exposure-mcp", "version": "1.0.0" }
  }
}
```

### 4.2 发现工具

```bash
curl -s http://127.0.0.1:8790/mcp \
  -H "Authorization: Bearer ai-reader-key-0123456789abcdef" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}'
```

只读客户端只会看到 14 个只读工具；`read,write,scan` 客户端会看到全部 27 个工具。

### 4.3 调用工具

```bash
curl -s http://127.0.0.1:8790/mcp \
  -H "Authorization: Bearer ai-reader-key-0123456789abcdef" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": 3,
    "method": "tools/call",
    "params": { "name": "list_assets", "arguments": {} }
  }'
```

`result.content[0].text` 是业务 API 返回的 JSON 字符串：

```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "result": {
    "content": [
      {
        "type": "text",
        "text": "[{\"id\":\"asset-1\",\"name\":\"example.com\",\"type\":\"root-domain\",...}]"
      }
    ]
  }
}
```

## 5. 客户端配置示例

### 5.1 HTTP 模式（远程 / 多客户端）

适用于支持 Streamable HTTP 的 MCP 客户端，如 Cursor、VS Code MCP 扩展及自研 Agent。

```json
{
  "mcpServers": {
    "aeyes-exposure": {
      "url": "http://127.0.0.1:8790/mcp",
      "headers": {
        "Authorization": "Bearer ai-reader-key-0123456789abcdef"
      }
    }
  }
}
```

不同客户端对远程 MCP 的字段命名可能略有差异，核心是配置 `url` 与 `Authorization` 请求头。若客户端要求显式指定传输类型，选择 `streamable-http` / `http`。

### 5.2 stdio 模式（Claude Desktop / Cursor 本地）

```json
{
  "mcpServers": {
    "aeyes-exposure": {
      "command": "node",
      "args": ["--env-file=.env", "--import", "tsx", "server/mcp/index.ts", "--stdio"],
      "cwd": "D:\\CodeRepository\\aeyes",
      "env": {
        "MCP_TRANSPORT": "stdio",
        "MCP_STDIO_API_KEY": "ai-reader-key-0123456789abcdef"
      }
    }
  }
}
```

说明：

- `MCP_STDIO_API_KEY` 必须存在于 `MCP_API_KEYS`，决定该本地客户端可用的工具范围；
- 若只配置了一个客户端，可省略 `MCP_STDIO_API_KEY`；
- 协议数据走 stdout，日志走 stderr，不会互相污染；
- `.env` 中仍需配置 `MCP_API_BASE_URL`、业务账号与 `MCP_API_KEYS`。

### 5.3 TypeScript SDK

```ts
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const client = new Client({ name: 'third-party-ai', version: '1.0.0' });

const transport = new StreamableHTTPClientTransport(
  new URL('http://127.0.0.1:8790/mcp'),
  {
    requestInit: {
      headers: { Authorization: 'Bearer ai-reader-key-0123456789abcdef' },
    },
  },
);

await client.connect(transport);

const { tools } = await client.listTools();
console.log(tools.map((tool) => tool.name));

const result = await client.callTool({ name: 'list_assets', arguments: {} });
console.log(result.content);

await client.close();
```

### 5.4 Windows PowerShell

PowerShell 对 JSON 引号转义较敏感，推荐直接使用 `Invoke-RestMethod`：

```powershell
$headers = @{
  Authorization = "Bearer ai-reader-key-0123456789abcdef"
  "Content-Type" = "application/json"
  Accept = "application/json, text/event-stream"
}

$body = '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}'
Invoke-RestMethod -Uri "http://127.0.0.1:8790/mcp" -Method Post -Headers $headers -Body $body
```

## 6. 常用工具调用示例

### 6.1 查询资产列表

```json
{
  "jsonrpc": "2.0",
  "id": 10,
  "method": "tools/call",
  "params": { "name": "list_assets", "arguments": {} }
}
```

所需权限：`read`。

### 6.2 查询单个资产

```json
{
  "jsonrpc": "2.0",
  "id": 11,
  "method": "tools/call",
  "params": {
    "name": "get_asset",
    "arguments": { "id": "替换为资产 ID" }
  }
}
```

所需权限：`read`。资产不存在时返回 `isError: true`，错误码为 `UPSTREAM_REJECTED`。

### 6.3 新增资产

```json
{
  "jsonrpc": "2.0",
  "id": 12,
  "method": "tools/call",
  "params": {
    "name": "create_asset",
    "arguments": {
      "name": "ai-created.example.com",
      "type": "sub-domain",
      "cloud": "unknown",
      "status": "online",
      "risk": "low",
      "owner": "third-party-ai",
      "tags": ["ai", "mcp"],
      "attributes": { "address": "203.0.113.10" }
    }
  }
}
```

所需权限：`write`。

端口类型资产必须绑定已录入的 IP：

```json
{
  "name": "203.0.113.10:443",
  "type": "port",
  "cloud": "unknown",
  "status": "online",
  "attributes": { "ip": "203.0.113.10", "port": 443 }
}
```

### 6.4 查询扫描配置

```json
{
  "jsonrpc": "2.0",
  "id": 13,
  "method": "tools/call",
  "params": { "name": "get_scan_status", "arguments": {} }
}
```

所需权限：`read`。返回 FOFA / FofaMap 凭证是否已配置，以及上游地址与拉取上限。

### 6.5 执行资产扫描

```json
{
  "jsonrpc": "2.0",
  "id": 14,
  "method": "tools/call",
  "params": {
    "name": "scan_assets",
    "arguments": {
      "dimension": "root-domain",
      "target": "example.com"
    }
  }
}
```

所需权限：`scan`。该工具会产生真实的上游 FOFA 调用，默认超时 120 秒。

### 6.6 创建漏洞扫描任务

```json
{
  "jsonrpc": "2.0",
  "id": 15,
  "method": "tools/call",
  "params": {
    "name": "create_vuln_task",
    "arguments": {
      "assetIds": ["替换为资产 ID"],
      "pocIds": ["替换为 POC ID"],
      "threads": 4,
      "timeoutMs": 8000
    }
  }
}
```

所需权限：`scan`。建议先调用 `get_vuln_catalog` 获取可用 POC ID。

## 7. 错误处理

工具执行失败时返回 `isError: true`，并在文本中携带错误码：

```json
{
  "jsonrpc": "2.0",
  "id": 11,
  "result": {
    "isError": true,
    "content": [
      {
        "type": "text",
        "text": "错误[UPSTREAM_REJECTED]：业务 API 拒绝请求（HTTP 404）：资产不存在"
      }
    ]
  }
}
```

| 错误码 | 含义 | 建议处理 |
| --- | --- | --- |
| `INVALID_ARGUMENTS` | 参数缺失或业务语义不合法 | 根据报错字段修正参数后重试 |
| `UPSTREAM_REJECTED` | 业务 API 返回 400 / 404 / 409 / 422 | 检查资源 ID、重复关系、参数取值 |
| `UPSTREAM_AUTH` | 服务账号或上游凭证无效 | 检查 `MCP_API_USERNAME` / `MCP_API_PASSWORD` / `MCP_API_TOKEN` |
| `UPSTREAM_ERROR` | 业务 API 返回 429 / 5xx | 稍后重试，或检查业务 API 日志 |
| `UPSTREAM_UNAVAILABLE` | 无法连接业务 API | 确认 `npm start` 已运行且 `MCP_API_BASE_URL` 正确 |
| `TIMEOUT` | 调用超过工具超时 | 调大 `MCP_TOOL_TIMEOUT_MS`，扫描类工具检查上游网络 |
| `INTERNAL_ERROR` | 未预期错误 | 查看 MCP 服务日志中的 `requestId` |

HTTP 层鉴权失败（非工具错误）：

```json
{ "error": "未授权：请提供有效的 Authorization: Bearer <MCP_API_KEY>" }
```

状态码为 `401`。

## 8. 反向代理与远程接入

MCP 默认只监听 `127.0.0.1`。远程 AI 平台接入时，建议通过 Nginx 提供 TLS：

```nginx
location /mcp {
    proxy_pass http://127.0.0.1:8790/mcp;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Authorization $http_authorization;
    proxy_buffering off;
    proxy_read_timeout 300s;
}

location /mcp-health {
    proxy_pass http://127.0.0.1:8790/health;
}
```

注意事项：

- 必须启用 TLS，避免 API Key 在公网明文传输；
- 建议在代理层增加来源 IP 白名单与速率限制；
- 扫描类工具耗时较长，`proxy_read_timeout` 不应低于 180 秒；
- 不要将 MCP 端点直接暴露在公网。

## 9. 接入检查清单

- [ ] 已为第三方 AI 生成独立 API Key，并写入 `MCP_API_KEYS`
- [ ] 已按最小权限原则分配 `read` / `write` / `scan`
- [ ] 已确认业务 API 与 MCP 服务均正常运行
- [ ] 已通过 `/health` 确认上游可达
- [ ] 已使用 `tools/list` 验证工具范围符合预期
- [ ] 已用只读工具完成一次成功调用
- [ ] 远程接入已启用 TLS、IP 白名单与速率限制
- [ ] 已配置 `MCP_LOG_FILE` 并接入日志采集
- [ ] 已制定 Key 轮换与泄露处置流程
