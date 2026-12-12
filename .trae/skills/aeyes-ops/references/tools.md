# aeyes MCP 工具全表（27 个）

参数前缀 `*` 表示必填。所有工具通过 `tools/call` 调用，`arguments` 为该工具的参数对象。

## 只读（scope: read，14 个）

| 工具 | 上游接口 | 参数 | 说明 |
| --- | --- | --- | --- |
| `get_health` | `GET /api/health` | 无 | 业务 API 健康状态 |
| `get_current_user` | `GET /api/auth/me` | 无 | 当前 MCP 服务账号信息 |
| `list_assets` | `GET /api/assets` | 无 | 资产台账全量列表 |
| `get_asset` | `GET /api/assets/:id` | `*id` | 单个资产详情，不存在返回 404 |
| `list_relations` | `GET /api/relations` | 无 | 资产关系列表 |
| `list_audit_logs` | `GET /api/audit` | `limit` 1-200，默认 50 | 审计日志，时间倒序 |
| `list_cloud_accounts` | `GET /api/cloud/accounts` | 无 | 云账号列表 |
| `get_scan_status` | `GET /api/scan/status` | 无 | FOFA/FofaMap 凭证与上游状态 |
| `list_scan_runs` | `GET /api/scan/runs` | 无 | 历史扫描记录 |
| `get_latest_scan` | `GET /api/scan/latest` | 无 | 最近一次扫描结果 |
| `get_vuln_catalog` | `GET /api/vuln/catalog` | 无 | POC 目录，取 `pocIds` |
| `get_vuln_summary` | `GET /api/vuln/summary` | 无 | 漏洞统计汇总 |
| `list_vuln_tasks` | `GET /api/vuln/tasks` | 无 | 漏洞任务列表 |
| `get_vuln_task` | `GET /api/vuln/tasks/:id` | `*id` | 单个任务进度与结果 |

## 写入（scope: write，6 个）

| 工具 | 上游接口 | 参数 | 说明 |
| --- | --- | --- | --- |
| `create_asset` | `POST /api/assets` | `*name` `*type` `*cloud` `*status` `region` `owner` `tags` `attributes` `risk` | 新增资产；端口资产需 `attributes.ip` 对应的 IP 资产已存在 |
| `update_asset` | `PUT /api/assets/:id` | `*id` `*name` `*type` `*cloud` `*status` `*risk` `region` `owner` `tags` `attributes` | 覆盖式更新 |
| `delete_asset` | `DELETE /api/assets/:id` | `*id` | 删除资产 |
| `create_relation` | `POST /api/relations` | `*sourceId` `*targetId` `*type` `note` | 两端资产需已存在，重复返回 409 |
| `delete_relation` | `DELETE /api/relations/:id` | `*id` | 删除关系 |
| `sync_cloud_accounts` | `POST /api/cloud/sync` | 无 | 同步云账号资产 |

枚举：

- `type`：`root-domain` `sub-domain` `ip` `port` `host` `bastion` `firewall` `waf`
- `cloud`：`huawei` `azure-cn` `tencent` `aws-cn` `unknown`
- `status`：`online` `offline` `unknown`
- `risk`：`critical` `high` `medium` `low`
- 关系 `type`：`resolves` `binds` `protects` `manages`（端口仅允许 `IP --binds--> 端口`）

## 扫描与漏洞（scope: scan，7 个）

| 工具 | 上游接口 | 参数 | 说明 |
| --- | --- | --- | --- |
| `scan_assets` | `POST /api/scan` | `*dimension` `target` `ip` `port` | 调 FOFA 探测，默认超时 120 秒；`dimension` 取 `root-domain` `sub-domain` `ip-port` |
| `process_scan_results` | `POST /api/scan/process` | `*results` `query` `scope` `startedAt` `fetchedAt` `total` `limited` | 比对台账，影子资产入库并标高危 |
| `create_vuln_task` | `POST /api/vuln/tasks` | `*assetIds` `*pocIds` `threads` `timeoutMs` | 异步任务，`threads` 1-20 默认 4，`timeoutMs` 默认 8000 |
| `pause_vuln_task` | `POST /api/vuln/tasks/:id/pause` | `*id` | 暂停 |
| `resume_vuln_task` | `POST /api/vuln/tasks/:id/resume` | `*id` | 恢复 |
| `stop_vuln_task` | `POST /api/vuln/tasks/:id/stop` | `*id` | 终止 |
| `delete_vuln_task` | `DELETE /api/vuln/tasks/:id` | `*id` | 删除任务 |

`results` 为对象数组，单条至少包含 `host` / `ip` / `port` 之一。漏洞任务仅接受完整域名或 `IP:端口` 资产。

## 调用示例

```bash
export MCP_URL=http://10.65.100.34:8790/mcp
export MCP_KEY=<key>

# 新增 IP 资产
scripts/mcp-call.sh tools/call '{"name":"create_asset","arguments":{"name":"203.0.113.10","type":"ip","cloud":"unknown","status":"online","risk":"low","attributes":{"address":"203.0.113.10"}}}'

# 再挂端口
scripts/mcp-call.sh tools/call '{"name":"create_asset","arguments":{"name":"203.0.113.10:443","type":"port","cloud":"unknown","status":"online","attributes":{"ip":"203.0.113.10","number":"443","protocol":"TCP"}}}'

# 扫描主域名
scripts/mcp-call.sh tools/call '{"name":"scan_assets","arguments":{"dimension":"root-domain","target":"example.com"}}'
```
