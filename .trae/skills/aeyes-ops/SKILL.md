---
name: aeyes-ops
description: Operate the aeyes asset exposure platform via its MCP server or HTTP API — asset CRUD, relations, cloud accounts, FOFA scans and vulnerability tasks. Use when asked to query or change aeyes assets, run scans, or manage vuln tasks.
---

# aeyes 资产暴露面操作

通过 aeyes 的 MCP 服务（默认 `http://127.0.0.1:8790/mcp`）操作资产台账、关系、云账号、FOFA 扫描与漏洞任务。MCP 已封装全部后端 API，**优先走 MCP，不要直接调业务 API**。

## 1. 连接参数

- 端点 `MCP_URL`：默认 `http://127.0.0.1:8790/mcp`；跨主机用宿主机 IP，例如 `http://10.65.100.34:8790/mcp`。路径必须是 `/mcp`，协议是 **http**（8790 无 TLS）。
- 密钥 `MCP_KEY`：取项目 `.env` 中 `MCP_API_KEYS` 第一段冒号前的内容。格式是 `key:clientId:scopes`，**只取 key 本体**，带上 `:clientId:read` 一定 401。
- 固定请求头：`Authorization: Bearer <key>` 与 `Accept: application/json, text/event-stream`（缺 Accept 会 406）。
- 传输类型在客户端里选 `streamable-http`（或 `http`），不要选 `sse`。
- Agent 跑在容器里时不能用 `127.0.0.1`，改用宿主 IP 或 `host.docker.internal`。
- 动手前先探活：`curl -s {origin}/health`，返回 `"ok":true` 且 `upstream.ok:true` 才继续。

## 2. 调用方式

客户端配置（Cursor / VS Code / DSH / 自研 Agent）：

```json
{
  "mcpServers": {
    "aeyes-exposure": {
      "url": "http://10.65.100.34:8790/mcp",
      "headers": { "Authorization": "Bearer <MCP_KEY>" }
    }
  }
}
```

命令行统一用 [scripts/mcp-call.sh](scripts/mcp-call.sh)，避免手写 header 出错：

```bash
export MCP_URL=http://10.65.100.34:8790/mcp
export MCP_KEY=<key>

scripts/mcp-call.sh tools/list
scripts/mcp-call.sh tools/call '{"name":"list_assets","arguments":{}}'
scripts/mcp-call.sh tools/call '{"name":"get_asset","arguments":{"id":"asset-1"}}'
```

服务返回 `result.content[0].text` 是业务数据的 JSON 字符串；`result.isError:true` 时文本里带错误码。

## 3. 权限与工具

Key 的 scope 决定可见工具，未授权工具不会出现在 `tools/list`。完整参数见 [references/tools.md](references/tools.md)。

| 权限 | 工具 |
| --- | --- |
| `read`（14） | `get_health` `get_current_user` `list_assets` `get_asset` `list_relations` `list_audit_logs` `list_cloud_accounts` `get_scan_status` `list_scan_runs` `get_latest_scan` `get_vuln_catalog` `get_vuln_summary` `list_vuln_tasks` `get_vuln_task` |
| `write`（6） | `create_asset` `update_asset` `delete_asset` `create_relation` `delete_relation` `sync_cloud_accounts` |
| `scan`（7） | `scan_assets` `process_scan_results` `create_vuln_task` `pause_vuln_task` `resume_vuln_task` `stop_vuln_task` `delete_vuln_task` |

## 4. 标准工作流

### 查询资产

先 `list_assets` 拿全量再筛选，避免盲猜 ID；详情用 `get_asset`，ID 不存在返回 404。

### 新增 / 更新资产

- `create_asset` 必填 `name`、`type`、`cloud`、`status`；`type` 取 `root-domain|sub-domain|ip|port|host|bastion|firewall|waf`，`cloud` 取 `huawei|azure-cn|tencent|aws-cn|unknown`，`status` 取 `online|offline|unknown`，`risk` 取 `critical|high|medium|low`。
- **端口资产必须先有对应 IP 资产**：`type=port` 时 `attributes.ip` 必填且该 IP 已录入，`attributes.number` 填端口号。
- `update_asset` 是覆盖式更新，必须带齐 `id`、`name`、`type`、`cloud`、`status`、`risk`，先 `get_asset` 取当前值再改。

### 关系维护

`create_relation` 的 `type` 取 `resolves|binds|protects|manages`，两端资产都必须已存在，重复关系返回 409。端口资产只能与 IP 建立 `binds` 关联（源为 IP、目标为端口），其他组合一律拒绝。删除用 `delete_relation`。

### FOFA 扫描

按 `get_scan_status` → `scan_assets` → `process_scan_results` 顺序执行：

- `scan_assets`：`dimension` 取 `root-domain|sub-domain|ip-port`；域名维度填 `target`，IP 维度填 `ip`（可带 `port`）。会真实调用上游 FOFA，默认超时 120 秒，不要并发刷。
- `process_scan_results`：把扫描结果与台账比对，缺失的域名/IP/端口作为影子资产入库并标记高危；单条结果至少含 `host`/`ip`/`port` 之一。

### 漏洞任务

`get_vuln_catalog` 取 POC ID → `create_vuln_task`（`assetIds` + `pocIds`，可选 `threads` 1-20、`timeoutMs`）→ 用 `get_vuln_task` 轮询进度，必要时 `pause_vuln_task` / `resume_vuln_task` / `stop_vuln_task` / `delete_vuln_task`。只有完整域名或 `IP:端口` 资产能作为目标。

## 5. 错误处理

工具失败返回 `isError:true`，文本里带错误码：

| 错误码 | 处理 |
| --- | --- |
| `INVALID_ARGUMENTS` | 按报错字段修正参数 |
| `UPSTREAM_REJECTED` | 业务 API 400/404/409/422，检查资源 ID、重复关系、枚举取值 |
| `UPSTREAM_AUTH` | 服务账号或上游凭证失效，检查 `MCP_API_USERNAME`/`MCP_API_PASSWORD`/`MCP_API_TOKEN` |
| `UPSTREAM_ERROR` | 上游 429/5xx，退避重试 |
| `UPSTREAM_UNAVAILABLE` | 业务 API 未运行或 `MCP_API_BASE_URL` 错误 |
| `TIMEOUT` | 调大 `MCP_TOOL_TIMEOUT_MS`，扫描类检查上游网络 |

HTTP 层 `401` 是 Key 错误（或容器里没有该变量），`406` 是缺 Accept 头，`404` 是 URL 少了 `/mcp` 或走了 https。

## 6. 安全与操作约束

- 删除类（`delete_asset`、`delete_relation`、`delete_vuln_task`）和覆盖类（`update_asset`）先向用户确认目标 ID。
- `scan_assets` 会消耗上游 FOFA 配额并可能写入影子资产；`sync_cloud_accounts` 会拉取云资产，均需用户明确同意后再执行。
- 遵循最小权限：只查询就用 `read` Key；不要为了省事把 `*` 权限 Key 分发给分析类 Agent。
- 不要在输出里回显 `MCP_API_KEYS`、`POSTGRES_PASSWORD` 等凭据原值。

## 7. 部署排障

- 改了 `.env` 必须 `docker compose up -d --force-recreate mcp`；`restart` 不会重新注入环境变量。确认方式：`docker exec aeyes-mcp printenv MCP_API_KEYS`。
- `docker compose config` 不展开 `env_file`，看不到真实环境变量。
- CentOS 7 / 内核 4.19 上 postgres 初始化报 `could not write to file "postmaster.pid": Operation not permitted` 时，是默认 seccomp 拦截，给 postgres 加 `security_opt: [seccomp:unconfined]`，与卷权限无关。
- MCP 端口发布在宿主 `0.0.0.0:8790`；跨机不通先查 `ss -lntp`、firewalld 与安全组，公网接入必须走 TLS 反向代理。
