# Docker Compose 部署指南

本文档说明如何在 Linux 服务器上以 Docker Compose 部署资产暴露面控制台与 MCP 服务。方案使用同一镜像启动两个独立容器，数据通过命名卷持久化。

## 1. 部署架构

```text
浏览器 ──HTTPS:8787──> api-edge ──> api 容器 ──> backend ──> postgres 容器 ──> postgres-data 卷
第三方 AI ──HTTP:8790──> mcp-edge ──> mcp 容器 ──> backend ──> api:8787
                                      │
                                      └──> aeyes-data 卷（只读，仅 CA 证书）
宿主机 psql ──5432──> db-edge ──> postgres 容器
```

| 服务 | 作用 | 对外端口 | 持久化 |
| --- | --- | --- | --- |
| `postgres` | PostgreSQL 16 业务数据库 | `5432`（默认仅本机） | `/var/lib/postgresql/data` |
| `api` | Web UI、REST API、自签名 TLS | `8787`（HTTPS） | `/app/data` 仅存证书 |
| `mcp` | MCP Streamable HTTP 服务 | `8790` | `/app/data` 只读，仅读取 CA 证书 |

`api` 与 `mcp` 使用同一镜像 `aeyes-exposure:${IMAGE_TAG}`，MCP 通过覆盖 command 启动。

## 2. 前置依赖

- Linux 服务器，x86_64 或 arm64；
- Docker Engine 24+；
- Docker Compose v2；
- 至少 2 核 CPU、2 GB 内存、10 GB 可用磁盘；
- 宿主机端口 `8787`、`8790`、`5432` 未被占用；
- 如需资产扫描，服务器需能访问 FOFA 或自建检索接口；
- 如使用 Windows / macOS 开发机，Docker Desktop 同样适用。

检查命令：

```bash
docker --version
docker compose version
docker info
ss -lntp | grep -E '8787|8790'
```

Windows PowerShell 检查端口：

```powershell
Test-NetConnection 127.0.0.1 -Port 8787
Test-NetConnection 127.0.0.1 -Port 8790
```

## 3. 配置

### 3.1 创建环境变量文件

```bash
cp .env.example .env
chmod 600 .env
```

`.env` 同时承担 Compose 变量替换和容器运行时环境变量，所有配置项及说明见 [.env.example](../.env.example)。

### 3.2 必填与建议修改项

| 变量 | 说明 | 是否必填 |
| --- | --- | --- |
| `POSTGRES_DB` / `POSTGRES_USER` | 数据库名与账号，默认 `aeyes` | 建议修改 |
| `POSTGRES_PASSWORD` | 数据库密码，仅首次初始化生效 | 必填，建议修改 |
| `POSTGRES_PORT` / `POSTGRES_BIND_ADDRESS` | 宿主机端口与监听地址，默认 `5432` / `127.0.0.1` | 端口冲突或远程访问时修改 |
| `PGUSER` / `PGPASSWORD` / `PGDATABASE` | API 连接数据库的凭据，必须与 `POSTGRES_*` 对应 | 必填 |
| `FOFA_EMAIL` / `FOFA_KEY` | FOFA 账号凭证，留空时扫描功能禁用 | 扫描场景必填 |
| `MCP_API_KEYS` | 第三方 AI 访问密钥，格式 `key:clientId:scopes` | 必填 |
| `MCP_API_PASSWORD` | MCP 调用业务 API 的服务账号密码 | 必填，建议修改 |
| `API_HTTPS_PORT` | 宿主机 HTTPS 端口，默认 `8787` | 端口冲突时修改 |
| `MCP_PORT` | 宿主机 MCP 端口，默认 `8790` | 端口冲突时修改 |
| `DATA_VOLUME_NAME` | 数据卷名称，多套环境需区分 | 建议修改 |
| `TZ` | 时区，默认 `Asia/Shanghai` | 可选 |
| `TLS_HOSTS` | 自签名证书额外 SAN，必须包含 `api` | 保持默认 |

生成 MCP API Key：

```bash
openssl rand -hex 24
```

Windows PowerShell：

```powershell
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
$bytes = New-Object byte[] 24
$rng.GetBytes($bytes)
-join ($bytes | ForEach-Object { $_.ToString('x2') })
```

配置示例：

```dotenv
POSTGRES_DB=aeyes
POSTGRES_USER=aeyes
POSTGRES_PASSWORD=请替换为强密码
POSTGRES_PORT=5432
PGUSER=aeyes
PGPASSWORD=请替换为强密码
PGDATABASE=aeyes

FOFA_EMAIL=your-fofa-email
FOFA_KEY=your-fofa-key
MCP_API_KEYS=9f2c4a7d1b8e6f03a5c9d2e7b4f81a6d:third-party-ai:read
MCP_API_PASSWORD=请替换为强密码
```

`MCP_API_KEYS` 规则：

- 每个第三方 AI 使用独立 Key；
- Key 至少 16 个字符，不能包含 `:` 或 `;`；
- `scopes` 可选 `read`、`write`、`scan`、`*`；
- 修改后需重启 MCP 容器。

### 3.3 校验配置

```bash
docker compose config --quiet && echo "compose config OK"
```

该命令可提前发现 YAML 语法、变量缺失和路径错误。

## 4. 启动与验证

### 4.1 一键启动

```bash
docker compose up -d --build
```

查看状态：

```bash
docker compose ps
```

预期三个服务均为 `healthy`（`data-init` 为 `Exited (0)`）。首次启动会：

1. 构建前端与运行镜像；
2. 创建命名卷 `aeyes-postgres-data` 与 `aeyes-data`；
3. 启动 PostgreSQL 并等待 `pg_isready` 通过；
4. 初始化表结构、默认管理员与内置演示数据；
5. 在 `/app/data/tls` 生成自签名证书；
6. API 健康后启动 MCP。

### 4.2 验证 API

```bash
curl -k https://127.0.0.1:8787/api/health
```

预期返回包含 `"ok": true`。

验证数据库：

```bash
docker compose exec postgres pg_isready -U aeyes -d aeyes
docker compose exec postgres psql -U aeyes -d aeyes -c '\dt'
docker compose exec postgres psql -U aeyes -d aeyes -c 'select count(*) from assets;'
```

浏览器访问：

```text
https://服务器IP:8787
```

自签名证书会提示风险，确认继续即可。默认管理员：

```text
用户名：admin
密码：Admin@12345
```

生产环境请尽快修改默认密码，见第 8.3 节。

### 4.3 验证 MCP

```bash
curl -s http://127.0.0.1:8790/health
```

预期返回 `"ok": true`，且 `upstream.ok` 为 `true`。

发现工具：

```bash
curl -s http://127.0.0.1:8790/mcp \
  -H "Authorization: Bearer 你的MCP_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

工具数量由权限决定：

- `read`：14 个只读工具；
- `read,write`：20 个；
- `read,write,scan`：27 个。

调用示例：

```bash
curl -s http://127.0.0.1:8790/mcp \
  -H "Authorization: Bearer 你的MCP_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"list_assets","arguments":{}}}'
```

详细客户端配置见 [MCP 第三方 AI 接入文档](mcp-integration.md)。

## 5. 数据持久化

### 5.1 持久化内容

| 命名卷 | 容器路径 | 内容 |
| --- | --- | --- |
| `aeyes-postgres-data` | `/var/lib/postgresql/data` | PostgreSQL 全部业务数据 |
| `aeyes-data` | `/app/data`（api 读写 / mcp 只读） | 自签名证书与私钥（`tls/`） |

`docker compose down` 只删除容器和网络，保留数据卷；`docker compose down -v` 会删除全部数据卷，属于危险操作。

```bash
docker volume inspect aeyes-postgres-data
docker volume inspect aeyes-data
docker compose exec postgres psql -U aeyes -d aeyes -c '\dt'
```

### 5.2 备份

逻辑备份（推荐）：

```bash
mkdir -p backups
docker compose exec -T postgres pg_dump -U aeyes -d aeyes -Fc \
  > backups/aeyes-$(date +%Y%m%d-%H%M%S).dump
```

卷级快照（需先停止写入）：

```bash
docker compose stop api mcp
docker run --rm \
  -v aeyes-postgres-data:/data:ro \
  -v "$PWD/backups":/backup \
  alpine sh -c 'tar czf /backup/postgres-$(date +%Y%m%d-%H%M%S).tar.gz -C /data .'
docker compose start api mcp
```

如果修改过 `POSTGRES_VOLUME_NAME`，请将命令中的 `aeyes-postgres-data` 替换为实际卷名。

### 5.3 恢复

```bash
docker compose stop api mcp
docker compose exec -T postgres pg_restore -U aeyes -d aeyes --clean --if-exists \
  < backups/aeyes-20260101-120000.dump
docker compose start api mcp
```

卷级恢复：

```bash
docker compose down
docker run --rm \
  -v aeyes-postgres-data:/data \
  -v "$PWD/backups":/backup \
  alpine sh -c 'rm -rf /data/* && tar xzf /backup/postgres-20260101-120000.tar.gz -C /data'
docker compose up -d
```

恢复后如证书卷权限错误，修正属主：

```bash
docker run --rm -v aeyes-data:/data alpine chown -R 1000:1000 /data
```

## 6. 网络隔离

| 网络 | 成员 | 是否可访问外网 | 用途 |
| --- | --- | --- | --- |
| `api-edge` | `api` | 是 | 浏览器访问 Web / REST API |
| `mcp-edge` | `mcp` | 是 | 第三方 AI 访问 MCP |
| `backend` | `api`、`mcp`、`postgres` | 否（internal） | API / MCP 与 PostgreSQL 内部通信 |
| `db-edge` | `postgres` | 是 | 仅用于向宿主机发布 `5432` 端口 |

关键规则：

- MCP 只通过 `https://api:8787` 走 `backend` 调用 API，不经过宿主机端口；
- API 通过 `postgres:5432` 走 `backend` 访问数据库；
- `backend` 设置为 `internal: true`，不提供外部网关；
- PostgreSQL 默认仅绑定宿主机 `127.0.0.1`，需要远程访问时显式设置 `POSTGRES_BIND_ADDRESS=0.0.0.0` 并配置防火墙；
- MCP 以只读方式挂载证书卷，无法修改数据库；
- MCP 根文件系统只读，`cap_drop: ALL`，并启用 `no-new-privileges`；
- API 与 MCP 分别使用独立对外网络，浏览器无法通过 `api-edge` 访问 MCP；
- 两个容器都丢弃 Linux capabilities，且不以 root 运行。

生产建议：

1. 防火墙只放行必要的 `8787` 与 `8790`；
2. 若第三方 AI 从公网接入，在 MCP 前增加 Nginx / Caddy TLS 反向代理；
3. 仅本机使用时，将 Compose 端口改为绑定回环地址：

```yaml
ports:
  - "127.0.0.1:${MCP_PORT:-8790}:8790"
```

4. 不要在公网直接暴露 `8790`，MCP 本身使用 HTTP。

Nginx TLS 反向代理示例：

```nginx
server {
    listen 443 ssl;
    server_name mcp.example.com;

    ssl_certificate     /etc/nginx/certs/fullchain.pem;
    ssl_certificate_key /etc/nginx/certs/privkey.pem;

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
}
```

## 7. 日常运维

### 7.1 启停

```bash
# 启动 / 更新
docker compose up -d

# 停止（保留容器与数据）
docker compose stop

# 重新启动
docker compose start

# 重启单个服务
docker compose restart mcp

# 停止并删除容器、网络（保留数据卷）
docker compose down
```

### 7.2 日志

```bash
# 实时查看两个服务
docker compose logs -f --tail=200 api mcp

# 查看最近 30 分钟 API 日志
docker compose logs --since 30m api

# 查看 MCP 启动与工具调用日志
docker compose logs --tail=100 mcp
```

Compose 已为每个服务配置 `json-file` 轮转：单文件 10 MB，最多 3 个。

### 7.3 版本升级

升级前先备份数据卷，然后：

```bash
docker compose build --pull
docker compose up -d --remove-orphans
docker compose ps
```

清理旧镜像：

```bash
docker image prune -f
```

回滚：

```bash
docker compose down
# 恢复上一版本代码或镜像标签
docker compose up -d --build
```

数据库结构由服务启动时自动建表；跨大版本升级前请先备份。

### 7.4 健康检查

```bash
docker compose ps
docker inspect --format '{{json .State.Health}}' aeyes-api
docker inspect --format '{{json .State.Health}}' aeyes-mcp
```

容器名默认以 `COMPOSE_PROJECT_NAME` 为前缀；若修改了项目名，请替换为实际名称。

## 8. 安全建议

### 8.1 保护环境变量

```bash
chmod 600 .env
```

`.env` 含 FOFA 凭证、MCP 密钥和业务账号密码，不要提交到 Git，也不要写入镜像。

### 8.2 最小权限

- 只读分析类 AI 仅分配 `read`；
- 资产维护类 AI 分配 `read,write`；
- 扫描编排类 AI 分配 `read,scan`；
- 为每个客户端使用独立 Key，支持单独吊销与轮换；
- 定期查看 MCP 日志中的 `clientId` 与调用记录。

### 8.3 修改默认管理员密码

默认账号仅用于首次初始化。直接通过 psql 更新管理员密码哈希：

```bash
# 1. 在项目根目录生成 bcrypt 哈希（使用镜像内已安装的 bcryptjs）
HASH=$(node --input-type=module -e "import bcrypt from 'bcryptjs'; console.log(bcrypt.hashSync(process.argv[1], 10));" '替换为强密码')

# 2. 写入 PostgreSQL
docker compose exec -T postgres psql -U aeyes -d aeyes \
  -c "UPDATE users SET password_hash = '${HASH}' WHERE username = 'admin';"
```

也可先进入交互式 psql：

```bash
docker compose exec postgres psql -U aeyes -d aeyes
# UPDATE users SET password_hash = '<bcrypt hash>' WHERE username = 'admin';
```

MCP 会在 API 恢复后自动通过健康检查，无需重建容器。

### 8.4 传输安全

- 浏览器访问 API 使用 HTTPS，自签名证书仅适合内网；
- 对外提供 MCP 时必须置于 TLS 反向代理之后；
- 自有证书需保证 SAN 包含 `api`，否则 MCP 内部调用会证书校验失败；
- 不要设置 `MCP_API_INSECURE_TLS=true` 作为长期方案。

## 9. 常见问题

### 9.1 容器一直 unhealthy

```bash
docker compose logs --tail=100 postgres
docker compose logs --tail=100 api
docker compose logs --tail=100 mcp
```

常见原因：

- 端口被占用：修改 `API_HTTPS_PORT` / `MCP_PORT` / `POSTGRES_PORT`；
- 数据库未就绪或认证失败：检查 `POSTGRES_*` 与 `PG*` 是否一致，见 README 8.2 / 8.18；
- 证书卷权限错误：执行第 5.3 节的 `chown`；
- TLS 证书生成失败：检查 `/app/data` 是否可写；
- MCP 启动早于 API：`depends_on` 已配置健康依赖，通常无需处理，重启 MCP 即可。

### 9.2 MCP 报上游证书错误

日志出现 `certificate`、`self-signed` 或 `hostname` 相关错误时：

1. 确认 API 证书由当前数据卷生成，且 SAN 包含 `api`；
2. 若数据卷来自旧版本，删除旧证书并重启 API：

```bash
docker compose stop api
docker run --rm -v aeyes-data:/app/data alpine \
  rm -f /app/data/tls/key.pem /app/data/tls/cert.pem
docker compose start api
docker compose restart mcp
```

3. 若使用自有证书，确保证书 SAN 包含 `api`，或调整 `MCP_API_BASE_URL` 为证书覆盖的域名。

### 9.3 MCP 返回 401

- 确认请求头为 `Authorization: Bearer <key>` 或 `X-API-Key: <key>`；
- 确认 Key 与 `MCP_API_KEYS` 完全一致；
- 确认 Key 长度不少于 16 且不含 `:`、`;`；
- 修改 `MCP_API_KEYS` 后执行 `docker compose restart mcp`。

### 9.4 工具数量少于预期

工具按 scope 过滤：

- 只有 `read` 的客户端看不到写工具和扫描工具；
- 直接调用未授权工具会返回工具不存在；
- 检查 `MCP_API_KEYS` 中对应条目的 scopes。

### 9.5 API 正常但扫描失败

```bash
docker compose exec api node -e "fetch('https://fofa.info').then(r=>console.log(r.status)).catch(e=>console.error(e.message))"
```

检查：

- 服务器是否能访问外网或 `FOFA_BASE_URL`；
- `FOFA_EMAIL` / `FOFA_KEY` 是否正确；
- 是否触发 FOFA 速率限制，可调大 `FOFA_MIN_INTERVAL_MS`；
- 扫描是否超出 `FOFA_MAX_RESULTS` 限制。

### 9.6 构建时拉取基础镜像失败

本方案基础镜像为 `node:24-alpine`。若服务器无法访问 Docker Hub：

- 配置可用的 registry mirror；
- 或提前在可联网机器执行 `docker pull node:24-alpine` 并导出导入；
- 确认服务器可访问 npm registry，`npm ci` 需要下载依赖。

### 9.7 Windows 下 `.env` 出现异常

确保 `.env` 为 UTF-8 无 BOM，并去除 CRLF：

```powershell
(Get-Content .env -Raw) -replace "`r", "" | Set-Content -Encoding utf8 .env
```

### 9.8 修改宿主机端口后 HTTP 重定向异常

容器内 HTTP 重定向固定指向容器 HTTPS 端口 `8787`。本方案默认只发布 HTTPS 端口，不发布 `8788`。如果自定义了 `API_HTTPS_PORT`，请直接访问自定义 HTTPS 端口，不要依赖 HTTP 重定向。

## 10. 可移植性说明

- 仅使用命名卷，不依赖宿主机绝对路径；
- 基础镜像支持 x86_64 / arm64；
- 所有环境差异集中在 `.env`，Compose 与 Dockerfile 无需修改；
- 时区通过 `TZ` 注入；
- 容器内路径固定为 `/app`、`/app/data`，与宿主机目录结构无关；
- 迁移到新机器时，复制代码与 `.env`，恢复数据卷后执行 `docker compose up -d --build` 即可。
