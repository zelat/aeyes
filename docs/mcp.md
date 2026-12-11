# MCP 服务接入指南

本项目内置一个符合 [Model Context Protocol](https://modelcontextprotocol.io/) 规范的服务端，把资产暴露面控制台现有的 REST 接口封装为 MCP 工具，供第三方 AI 客户端安全调用。

MCP 服务是独立进程，通过 HTTP 调用现有业务 API，不直接访问业务数据库，因此可以单独部署、单独重启，不影响控制台本身运行。

## 1. 架构

```text
第三方 AI 客户端
   │  MCP (Streamable HTTP 或 stdio)
   ▼
MCP 服务 (server/mcp)
   │  Bearer API Key + 权限范围校验
   │  工具注册 / 参数校验 / 超时 / 日志 / 错误统一处理
   ▼
现有业务 API (server/index.ts, 默认 https://127.0.0.1:8787)
   │  服务账号登录换取 JWT
   ▼
PostgreSQL / FOFA / 漏洞扫描引擎
```

模块职责：

| 文件 | 职责 |
| --- | --- |
| [config.ts](../server/mcp/config.ts) | 环境变量解析、API Key 与权限范围配置 |
| [auth.ts](../server/mcp/auth.ts) | API Key 校验、权限范围判断、stdio 身份解析 |
| [catalog.ts](../server/mcp/catalog.ts) | 现有接口的工具描述、参数 Schema、权限与超时目录 |
| [router.ts](../server/mcp/router.ts) | 扫描 `server/index.ts` 实际路由并生成工具清单 |
| [validation.ts](../server/mcp/validation.ts) | Zod 参数校验、业务语义校验、路径/查询/请求体拆分 |
| [upstream.ts](../server/mcp/upstream.ts) | 业务 API 登录、请求转发、超时与上游错误映射 |
| [server.ts](../server/mcp/server.ts) | MCP 工具注册与调用处理（按权限过滤 tools/list） |
| [http.ts](../server/mcp/http.ts) | MCP Streamable HTTP 传输、Bearer 鉴权、健康检查 |
| [index.ts](../server/mcp/index.ts) | 独立进程入口（HTTP / stdio） |
| [logger.ts](../server/mcp/logger.ts) | JSON Lines 结构化日志 |

## 2. 快速启动

### 2.1 启动现有业务 API

MCP 服务依赖现有 API，先确保它已运行：

```bash
npm start
# 默认以 HTTPS 监听 https://127.0.0.1:8787（自签名开发证书，位于 data/tls）
# 若在 .env 中设置 HTTPS=false，则监听 http://127.0.0.1:8787
```

### 2.2 配置环境变量

在 `.env` 中追加以下配置（示例值请替换）：

```dotenv
# ─── MCP 服务 ────────────────────────────────────────────────────
MCP_TRANSPORT=http
MCP_HTTP_HOST=127.0.0.1
MCP_HTTP_PORT=8790
MCP_HTTP_PATH=/mcp

# 现有业务 API 地址
# 默认 HTTPS + data/tls 自签名证书时，MCP 会自动信任该证书；
# 若业务 API 以 HTTPS=false 启动，请改为 http://127.0.0.1:8787
MCP_API_BASE_URL=https://127.0.0.1:8787
# 可选：指定上游 CA 证书；本地自签名调试也可设置 MCP_API_INSECURE_TLS=true
# MCP_API_CA_FILE=data/tls/cert.pem
# MCP_API_INSECURE_TLS=false
# MCP 服务调用业务 API 使用的服务账号
MCP_API_USERNAME=admin
MCP_API_PASSWORD=Admin@12345

# 第三方 AI 访问密钥：key:clientId:scopes;key:clientId:scopes
# scopes 可选 read / write / scan，使用 * 表示全部权限
MCP_API_KEYS=change-me-to-a-random-32-char-key:ops-agent:read,write,scan
```

### 2.3 启动 MCP 服务

```bash
# HTTP 模式（远程 AI / 多客户端）
npm run mcp

# stdio 模式（Claude Desktop、Cursor 等本地客户端）
npm run mcp:stdio
```

启动后会输出：

```text
{"event":"routes_discovered","routes":29,"tools":27,"autoTools":0}
{"event":"mcp_ready","transport":"streamable-http","url":"http://127.0.0.1:8790/mcp"}
```

健康检查：`GET http://127.0.0.1:8790/health`。

## 3. 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `MCP_TRANSPORT` | `http` | `http` 或 `stdio`；命令行 `--stdio` 优先级更高 |
| `MCP_HTTP_HOST` | `127.0.0.1` | HTTP 监听地址；对外暴露时建议置于反向代理之后 |
| `MCP_HTTP_PORT` | `8790` | HTTP 监听端口 |
| `MCP_HTTP_PATH` | `/mcp` | MCP 端点路径 |
| `MCP_HTTP_CORS_ORIGIN` | `*` | CORS 允许来源 |
| `MCP_MAX_BODY_BYTES` | `1048576` | 单次请求体上限 |
| `MCP_SERVER_NAME` | `aeyes-exposure-mcp` | MCP 服务名称 |
| `MCP_SERVER_VERSION` | `1.0.0` | MCP 服务版本 |
| `MCP_API_BASE_URL` | `https://127.0.0.1:8787` | 现有业务 API 地址 |
| `MCP_API_CA_FILE` | 自动探测 `data/tls/cert.pem` | 上游 HTTPS 使用的 CA 证书；回环地址且未配置 `TLS_KEY` / `TLS_CERT` 时，默认信任项目自签名开发证书 |
| `MCP_API_INSECURE_TLS` | `false` | 跳过上游 HTTPS 证书校验，仅用于本地自签名调试 |
| `MCP_API_USERNAME` | 无 | 服务账号用户名（与 `MCP_API_PASSWORD` 配套） |
| `MCP_API_PASSWORD` | 无 | 服务账号密码 |
| `MCP_API_TOKEN` | 无 | 预签发的业务 API JWT；设置后无需账号密码 |
| `MCP_API_KEYS` | 无（必填） | 第三方客户端密钥，格式 `key:clientId:scopes;...` |
| `MCP_STDIO_API_KEY` | 无 | stdio 模式使用的密钥，需存在于 `MCP_API_KEYS` |
| `MCP_STDIO_CLIENT_ID` | 无 | stdio 模式使用的客户端 ID；单客户端时可省略 |
| `MCP_EXPOSE_UNREGISTERED` | `true` | 是否自动暴露未登记到工具目录的新路由 |
| `MCP_UPSTREAM_TIMEOUT_MS` | `30000` | 业务 API 登录与普通请求超时 |
| `MCP_TOOL_TIMEOUT_MS` | `60000` | 工具调用默认超时 |
| `MCP_MAX_TOOL_TIMEOUT_MS` | `300000` | 工具调用超时上限 |
| `MCP_LOG_LEVEL` | `info` | `debug` / `info` / `warn` / `error` |
| `MCP_LOG_FILE` | 无 | 追加写入的 JSON Lines 日志文件路径 |

`MCP_API_KEYS` 规则：

- 多个客户端用 `;` 或换行分隔；
- 单个条目为 `API Key:客户端ID:权限1,权限2`；
- API Key 至少 16 个字符，不能包含 `:` 或 `;`；
- 权限范围：
  - `read`：只读查询；
  - `write`：资产、关联关系、云账号同步；
  - `scan`：资产扫描与漏洞扫描任务；
  - `*`：等同于 `read,write,scan`。

示例：

```dotenv
MCP_API_KEYS=ai-reader-key-0123456789abcdef:reader:read;ai-ops-key-0123456789abcdef:ops:read,write,scan
```

## 4. 认证与权限

1. 第三方 AI 在 HTTP 请求头中携带 `Authorization: Bearer <API Key>`，或 `X-API-Key: <API Key>`。
2. MCP 服务使用常量时间比较校验密钥，未授权请求直接返回 `401`。
3. 每个客户端只能看到并调用自己权限范围内的工具：
   - `read` 客户端调用 `tools/list` 时不会出现写操作与扫描工具；
   - 即使伪造工具名，未授权工具也未注册，调用会返回工具不存在错误。
4. MCP 服务使用独立服务账号登录业务 API，第三方 AI 不会接触业务 API 的 JWT。
5. 登录接口 `/api/auth/login` 与重置接口 `/api/reset` 已从工具清单中排除，第三方 AI 无法通过 MCP 换取控制台凭证或重置数据。

## 5. 工具清单

共暴露 27 个工具。`tools/list` 会按客户端权限自动过滤。

### 只读（read）

| 工具 | 对应接口 | 说明 |
| --- | --- | --- |
| `get_health` | `GET /api/health` | 服务健康状态 |
| `get_current_user` | `GET /api/auth/me` | 当前服务账号 |
| `list_assets` | `GET /api/assets` | 资产列表 |
| `get_asset` | `GET /api/assets/:id` | 资产详情 |
| `list_relations` | `GET /api/relations` | 关联关系 |
| `list_audit_logs` | `GET /api/audit?limit=` | 审计日志（1-200 条） |
| `list_cloud_accounts` | `GET /api/accounts` | 云账号 |
| `get_scan_status` | `GET /api/scan/status` | FOFA 配置状态 |
| `list_scan_runs` | `GET /api/scan/runs` | 最近扫描批次 |
| `get_latest_scan` | `GET /api/scan/latest` | 最近扫描完整快照 |
| `get_vuln_catalog` | `GET /api/vuln/catalog` | POC / EXP 目录 |
| `get_vuln_summary` | `GET /api/vuln/summary` | 漏洞统计 |
| `list_vuln_tasks` | `GET /api/vuln/tasks` | 漏洞任务列表 |
| `get_vuln_task` | `GET /api/vuln/tasks/:id` | 漏洞任务详情 |

### 写入（write）

| 工具 | 对应接口 | 说明 |
| --- | --- | --- |
| `create_asset` | `POST /api/assets` | 新增资产 |
| `update_asset` | `PUT /api/assets/:id` | 更新资产 |
| `delete_asset` | `DELETE /api/assets/:id` | 删除资产（级联关系） |
| `create_relation` | `POST /api/relations` | 新增关联关系 |
| `delete_relation` | `DELETE /api/relations/:id` | 删除关联关系 |
| `sync_cloud_accounts` | `POST /api/sync` | 触发云资产同步 |

### 扫描（scan）

| 工具 | 对应接口 | 说明 |
| --- | --- | --- |
| `scan_assets` | `POST /api/scan` | FOFA / FofaMap 资产探测 |
| `process_scan_results` | `POST /api/scan/process` | 扫描结果比对与影子资产入库 |
| `create_vuln_task` | `POST /api/vuln/tasks` | 创建异步漏洞扫描任务 |
| `pause_vuln_task` | `POST /api/vuln/tasks/:id/pause` | 暂停任务 |
| `resume_vuln_task` | `POST /api/vuln/tasks/:id/resume` | 恢复任务 |
| `stop_vuln_task` | `POST /api/vuln/tasks/:id/stop` | 终止任务 |
| `delete_vuln_task` | `DELETE /api/vuln/tasks/:id` | 删除任务 |

## 6. 第三方 AI 接入

更聚焦的鉴权配置、客户端配置与调用示例见 [MCP 服务第三方 AI 接入文档](mcp-integration.md)。

### 6.1 HTTP 模式（远程客户端）

MCP 端点为 `POST http://<host>:8790/mcp`，支持 MCP Streamable HTTP 协议。

调用 `initialize`：

```bash
curl -s http://127.0.0.1:8790/mcp \
  -H "Authorization: Bearer change-me-to-a-random-32-char-key" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"curl","version":"1.0.0"}}}'
```

发现工具：

```bash
curl -s http://127.0.0.1:8790/mcp \
  -H "Authorization: Bearer change-me-to-a-random-32-char-key" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}'
```

调用工具：

```bash
curl -s http://127.0.0.1:8790/mcp \
  -H "Authorization: Bearer change-me-to-a-random-32-char-key" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_assets","arguments":{}}}'
```

### 6.2 MCP TypeScript SDK 客户端

```ts
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const client = new Client({ name: 'third-party-ai', version: '1.0.0' });
const transport = new StreamableHTTPClientTransport(new URL('http://127.0.0.1:8790/mcp'), {
  requestInit: { headers: { Authorization: 'Bearer <MCP_API_KEY>' } },
});

await client.connect(transport);
const { tools } = await client.listTools();
const result = await client.callTool({ name: 'list_assets', arguments: {} });
console.log(result.content);
await client.close();
```

### 6.3 stdio 模式（Claude Desktop / Cursor）

在客户端配置文件中加入：

```json
{
  "mcpServers": {
    "aeyes-exposure": {
      "command": "node",
      "args": ["--env-file=.env", "--import", "tsx", "server/mcp/index.ts", "--stdio"],
      "cwd": "D:\\CodeRepository\\aeyes",
      "env": {
        "MCP_TRANSPORT": "stdio",
        "MCP_STDIO_API_KEY": "change-me-to-a-random-32-char-key"
      }
    }
  }
}
```

说明：

- stdio 模式的协议数据走 stdout，服务日志统一写入 stderr，不会污染协议流；
- 若配置了多个客户端，必须通过 `MCP_STDIO_API_KEY` 或 `MCP_STDIO_CLIENT_ID` 指定身份；
- 客户端会继承 `.env` 中的业务 API 地址与服务账号配置。

## 7. 自动发现机制

MCP 服务启动时会扫描 [server/index.ts](../server/index.ts) 中通过 `app.get/post/put/delete/patch` 注册的路由，并与 [catalog.ts](../server/mcp/catalog.ts) 合并：

1. 目录中已登记且源码中存在的路由：使用完整的工具名、描述、参数 Schema、权限与超时；
2. 源码中存在但目录未登记的新路由：按 `MCP_EXPOSE_UNREGISTERED` 自动生成工具。`GET` 默认归入 `read`，其余方法归入 `write`，参数按 `query` / `body` 原样转发；
3. 目录中登记但源码中已删除的路由：跳过并输出告警；
4. 新增接口后如需精细的权限、参数说明与超时控制，建议在 `catalog.ts` 中补充登记。

启动日志会输出发现的路由数量、暴露的工具数量与自动生成数量，便于校验。

## 8. 参数校验、错误处理与超时

- 参数校验：MCP 工具 Schema 由 Zod 生成，MCP SDK 在协议层校验一次；[validation.ts](../server/mcp/validation.ts) 再执行维度必填、IP/端口格式、端口资产 IP 绑定等业务语义校验。
- 统一错误：工具执行失败返回 `isError: true`，文本中包含错误码，常见错误码：
  - `INVALID_ARGUMENTS`：参数或业务语义校验失败；
  - `UPSTREAM_REJECTED`：业务 API 返回 400 / 404 / 409 / 422；
  - `UPSTREAM_AUTH`：服务账号或上游凭证无效；
  - `UPSTREAM_ERROR`：业务 API 返回 429 / 5xx；
  - `UPSTREAM_UNAVAILABLE`：无法连接业务 API；
  - `TIMEOUT`：调用超时；
  - `INTERNAL_ERROR`：未预期错误。
- 超时控制：每次工具调用使用 `AbortSignal.timeout`，默认 `MCP_TOOL_TIMEOUT_MS`；资产扫描类工具单独放宽到 120 秒。
- 请求日志：每次调用记录 `requestId`、`clientId`、工具名、方法、路径、状态码、耗时与错误码；可通过 `MCP_LOG_FILE` 落盘。
- 审计：MCP 服务本身不写业务审计表；业务 API 在资产增删改、扫描等接口内继续写入原有审计日志。

## 9. 部署与安全建议

独立部署：

```bash
# 进程一：现有业务 API
npm start

# 进程二：MCP 服务
npm run mcp
```

- MCP 服务只通过 HTTP 调用业务 API，不直接连接 PostgreSQL，不启动扫描引擎，不依赖 Express 进程内状态；
- 两个进程可分别重启、扩容或迁移；
- 建议使用 systemd / pm2 / 容器编排分别托管两个进程，并配置自动重启。

安全建议：

1. 默认仅监听 `127.0.0.1`；需要远程访问时，放在 Nginx / API Gateway 之后并启用 TLS。
2. 每个第三方 AI 使用独立 API Key，定期轮换；密钥只配置在服务端环境变量中。
3. 生产环境建议为 MCP 创建独立业务账号，而不是复用默认管理员；可通过 `MCP_API_USERNAME` / `MCP_API_PASSWORD` 或预签发 `MCP_API_TOKEN` 接入。
4. 在反向代理层增加来源 IP 白名单与速率限制。
5. `.env` 已被 `.gitignore` 忽略，请勿将真实密钥提交到版本库。

## 10. 测试

```bash
npm run test:mcp
```

测试会启动独立的临时数据库与业务 API、MCP 服务，并使用 MCP 官方客户端验证：

- HTTP 客户端可以发现工具并按权限过滤；
- 只读工具可以正常调用并返回资产数据；
- 写入工具可以创建与删除资产；
- 无效 API Key 无法建立 MCP 连接；
- 非法参数、资源不存在等错误按统一格式返回；
- stdio 传输可以发现并调用工具。

## 11. 故障排查

| 现象 | 排查方向 |
| --- | --- |
| HTTP `401` | `MCP_API_KEYS` 中不存在该 Key，或请求头未携带 Bearer |
| `UPSTREAM_AUTH` | `MCP_API_USERNAME` / `MCP_API_PASSWORD` 错误，或服务账号被锁定 |
| `UPSTREAM_UNAVAILABLE` | 业务 API 未启动，或 `MCP_API_BASE_URL` 不可达 |
| `TIMEOUT` | 调大 `MCP_TOOL_TIMEOUT_MS`；资产扫描可检查 FOFA 网络与限流 |
| 业务 API 使用自签名 HTTPS | MCP 默认信任回环地址下的 `data/tls/cert.pem`；若证书路径不同，设置 `MCP_API_CA_FILE`，或仅在本地使用 `MCP_API_INSECURE_TLS=true` |
| 新接口未出现在工具清单 | 检查启动日志中的 `route_discovery` 告警，确认 `MCP_EXPOSE_UNREGISTERED` 未被关闭 |
