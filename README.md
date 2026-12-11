# Aeyes 资产暴露面控制台（Exposure Console）

![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24-339933?logo=node.js&logoColor=white)
![React](https://img.shields.io/badge/React-18.3-61DAFB?logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Compose%20v2-2496ED?logo=docker&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-Streamable%20HTTP-6E56CF)

Aeyes 是一个面向多云环境的**资产暴露面管理与分析平台**。它将分散在华为云、Azure 中国云、腾讯云、AWS 中国云的对外资产统一纳管，提供资产台账、关系拓扑、FOFA 资产发现、影子资产识别、POC 漏洞扫描与审计留痕，并内置符合 Model Context Protocol 规范的 MCP 服务，供第三方 AI 安全分析。

---

## 目录

- [1. 项目概述](#1-项目概述)
- [2. 环境依赖](#2-环境依赖)
- [3. 安装与部署](#3-安装与部署)
- [4. 配置说明](#4-配置说明)
- [5. 目录结构](#5-目录结构)
- [6. 接口与服务](#6-接口与服务)
- [7. 数据持久化与备份](#7-数据持久化与备份)
- [8. 常见问题排查](#8-常见问题排查)
- [9. 开发与测试](#9-开发与测试)
- [10. 相关文档](#10-相关文档)
- [11. 安全与贡献](#11-安全与贡献)

---

## 1. 项目概述

### 1.1 核心功能

| 模块 | 说明 |
| --- | --- |
| 暴露面总览 | 统计资产总量、高危资产、互联网暴露端口、影子资产，展示云账号与风险 Top 榜 |
| 资产台账 | 九类资产（服务、主域名、子域名、IP、端口、云主机、堡垒机、防火墙、WAF）的增删改查、标签与属性管理 |
| 资产拓扑 | 基于关联关系（serves / resolves / binds / opens / protects / manages）的二维关系图与三维场景展示 |
| 资产扫描 | 对接 FOFA（兼容 FofaMap 检索接口），按主域名、子域名、IP 维度拉取资产，自动比对台账并将未收录资产标记为影子资产 |
| 漏洞扫描 | 基于资产指纹与内置 POC 目录进行异步漏洞匹配，支持暂停、恢复、终止、删除任务，结果持久化 |
| 云账号管理 | 华为云 / Azure 中国云 / 腾讯云 / AWS 中国云凭证探测与同步入口（适配器骨架，见 1.4 说明） |
| 审计日志 | 记录登录、资产增删改、关系变更、扫描、重置等操作及操作人 |
| 登录鉴权 | 本地账号 + Microsoft Entra ID (AAD) 单点登录、JWT 会话（默认 12 小时）、服务端会话撤销、bcrypt 密码哈希、登录失败限流（15 分钟 5 次） |
| MCP 服务 | 将 27 个 REST 能力封装为 MCP 工具，按 `read` / `write` / `scan` 权限动态过滤，支持 Streamable HTTP 与 stdio |

### 1.2 应用场景

- 安全运营团队统一维护多云资产台账与责任人信息。
- 攻防演练 / 红队视角的外部资产发现与影子资产收敛。
- 定期资产暴露面巡检、风险排序与漏洞任务编排。
- 将资产与漏洞数据通过 MCP 暴露给 AI Agent，实现自然语言查询、报表生成与自动化运维。

### 1.3 主要特性

- **前后端一体部署**：生产模式由 Express 同时提供 REST API 与构建后的静态前端（`dist`）。
- **PostgreSQL 持久化**：业务数据统一存入容器化 PostgreSQL 16，连接池复用、事务写入，支持标准备份恢复。
- **默认 HTTPS**：首次启动自动生成自签名开发证书并持久化，可替换为自有证书。
- **双进程架构**：业务 API 与 MCP 服务可独立启动、独立重启、独立扩容。
- **权限最小化**：MCP 工具按客户端 scope 注册，未授权工具在协议层不可见。
- **企业级 SSO**：支持 Microsoft Entra ID OAuth 2.0 / OIDC 登录，校验 ID Token 与 Access Token，映射 AAD 应用角色 / 安全组，并支持单点登出。
- **容器化交付**：同一镜像启动 `api` 与 `mcp` 两个容器，命名卷持久化，网络隔离，内置健康检查。

### 1.4 当前实现边界

- **云资产同步**：`server/adapters.ts` 目前仅完成凭证探测与调用骨架，未接入各云厂商 SDK；配置凭证后同步结果为 `pending`，不会真实拉取云资源。
- **漏洞扫描**：通过 FOFA 指纹与内置 POC 规则匹配，不执行真实 EXP 攻击流量。
- **资产扫描依赖 FOFA**：未配置 `FOFA_EMAIL` / `FOFA_KEY` 时，扫描按钮保持禁用，其余功能不受影响。

---

## 2. 环境依赖

### 2.1 操作系统

| 环境 | 要求 |
| --- | --- |
| 生产 / 服务器 | Linux x86_64 或 arm64（推荐 Ubuntu 22.04+ / Debian 12+ / Rocky Linux 9+） |
| 本地开发 | macOS 13+、Windows 10/11（建议 WSL2）、Linux |
| 容器运行 | 支持 Docker Desktop 的 Windows / macOS 亦可 |

### 2.2 运行时与工具链

| 依赖 | 版本要求 | 说明 |
| --- | --- | --- |
| Node.js | **>= 20.0.0** | 服务端与 MCP 运行时，与 `Dockerfile` 中 `node:24-alpine` 保持一致；推荐 Node 24 |
| npm | >= 10.0.0 | 随 Node 附带 |
| Docker Engine | >= 24.0 | 容器化部署 PostgreSQL 与业务服务 |
| Docker Compose | v2（`docker compose`） | 编排 PostgreSQL、api 与 mcp |
| PostgreSQL | 16.x | 由 Compose 自动拉取 `postgres:16-alpine`，无需手工安装 |
| 现代浏览器 | Chrome / Edge / Firefox / Safari 最近两个大版本 | 前端使用 ES2020 与 CSS 变量 |

### 2.3 硬件与网络

- 最低配置：2 核 CPU、2 GB 内存、5 GB 可用磁盘。
- 宿主机端口 `8787`、`8790` 未被占用；本地开发另需 `5173`、`8788`。
- 安装依赖需访问 npm registry；容器构建需访问 Docker Hub（或配置镜像加速）。
- 如需资产扫描，服务器需能访问 `FOFA_BASE_URL`（默认 `https://fofa.info`）。

### 2.4 主要第三方组件版本

| 组件 | 版本 | 用途 |
| --- | --- | --- |
| React / React DOM | 18.3.1 | 前端框架 |
| React Router DOM | 6.30.0 | 前端路由（HashRouter） |
| Vite | 6.0.7 | 开发服务器与前端构建 |
| TypeScript | 5.7.2 | 类型系统 |
| Express | 4.21.2 | 业务 API |
| tsx | 4.23.15 | 直接运行 TypeScript 服务端 |
| @modelcontextprotocol/sdk | 1.32.2 | MCP 服务端与传输 |
| zod | 4.6.7 | MCP 参数 Schema 与校验 |
| bcryptjs | 3.0.2 | 密码哈希 |
| pg | 8.23.x | PostgreSQL 连接池与查询 |
| jsonwebtoken | 9.0.2 | JWT 会话 |
| jose | 6.3.1 | OIDC / AAD 令牌签名与声明校验 |
| selfsigned | 5.5.0 | 自签名证书生成 |
| three | 0.187.0 | 三维资产拓扑 |
| lucide-react | 0.468.0 | 图标库 |

完整依赖及精确版本见 [`package.json`](package.json) 与 [`package-lock.json`](package-lock.json)。

---

## 3. 安装与部署

提供两种方式：**Docker Compose 部署（推荐生产使用）** 与 **本地源码运行（推荐开发调试）**。

### 3.1 获取代码

```bash
git clone <repository-url> aeyes
cd aeyes
```

### 3.2 方式一：Docker Compose 部署（推荐）

#### 步骤 1：检查环境

```bash
docker --version
docker compose version
ss -lntp | grep -E '8787|8790' || echo "ports free"
```

Windows PowerShell 检查端口：

```powershell
Test-NetConnection 127.0.0.1 -Port 8787
Test-NetConnection 127.0.0.1 -Port 8790
```

#### 步骤 2：创建配置文件

```bash
cp .env.example .env
chmod 600 .env
```

#### 步骤 3：修改必填项

编辑 `.env`，至少确认以下内容：

```dotenv
# PostgreSQL（首次启动时自动创建数据库与用户）
POSTGRES_DB=aeyes
POSTGRES_USER=aeyes
POSTGRES_PASSWORD=请替换为强密码
POSTGRES_PORT=5432

# FOFA 凭证（资产扫描必填，留空则扫描功能禁用）
FOFA_EMAIL=your-fofa-email
FOFA_KEY=your-fofa-key

# MCP 第三方客户端密钥，格式 key:clientId:scopes
MCP_API_KEYS=9f2c4a7d1b8e6f03a5c9d2e7b4f81a6d:third-party-ai:read

# MCP 调用业务 API 的服务账号密码（务必修改）
MCP_API_PASSWORD=请替换为强密码

# 端口冲突时修改
API_HTTPS_PORT=8787
MCP_PORT=8790
```

生成随机 MCP Key：

```bash
openssl rand -hex 24
```

> Docker 模式下 `MCP_API_BASE_URL=https://api:8787`、`TLS_HOSTS=api` 已由 Compose 适配容器网络，**不要改成 127.0.0.1**。`PGHOST` 由 Compose 固定为 `postgres`，本地运行时才使用 `127.0.0.1`。

#### 步骤 4：校验编排配置

```bash
docker compose config --quiet && echo "compose config OK"
```

#### 步骤 5：构建并启动

```bash
docker compose up -d --build
docker compose ps
```

首次启动会依次完成：构建镜像 → 创建命名卷 `aeyes-postgres-data` 与 `aeyes-data` → 启动 PostgreSQL 并等待健康 → 初始化表结构与默认管理员 → 生成自签名证书 → API 健康后启动 MCP。

#### 步骤 6：验证服务

```bash
# API 健康检查
curl -k https://127.0.0.1:8787/api/health

# MCP 健康检查
curl -s http://127.0.0.1:8790/health

# PostgreSQL 健康检查（容器内）
docker compose exec postgres pg_isready -U aeyes -d aeyes

# PostgreSQL 外部连接检查（从宿主机）
docker run --rm --network host -e PGPASSWORD=aeyes \
  postgres:16-alpine psql -h 127.0.0.1 -p 5432 -U aeyes -d aeyes -c 'select 1'

# 查看日志
docker compose logs -f --tail=200 postgres api mcp
```

浏览器访问 `https://<服务器IP>:8787`，自签名证书提示风险时选择继续。默认管理员：

```text
用户名：admin
密码：Admin@12345
```

> 生产环境请立即修改默认密码，操作见 [`docs/docker-deployment.md`](docs/docker-deployment.md) 第 8.3 节。

#### 步骤 7：停止与更新

```bash
# 停止（保留容器与数据）
docker compose stop

# 停止并删除容器/网络（保留数据卷）
docker compose down

# 更新代码后重新构建
docker compose build --pull
docker compose up -d --remove-orphans
```

### 3.3 方式二：本地源码运行（开发调试）

#### 步骤 1：确认 Node 版本

```bash
node -v    # 应 >= v24
npm -v     # 应 >= 10
```

#### 步骤 2：安装依赖

```bash
npm ci
```

如网络受限，可先切换 npm 镜像：

```bash
npm config set registry https://registry.npmmirror.com
npm ci
```

#### 步骤 3：准备环境变量

```bash
cp .env.example .env
chmod 600 .env
```

本地运行需要把数据库连接改为宿主机地址，并复用 Compose 中的 PostgreSQL：

```bash
# 仅启动 PostgreSQL 容器（不会启动 api / mcp）
docker compose up -d postgres
```

```dotenv
PGHOST=127.0.0.1
PGPORT=5432
PGUSER=aeyes
PGPASSWORD=aeyes
PGDATABASE=aeyes
MCP_API_BASE_URL=https://127.0.0.1:8787
MCP_API_CA_FILE=
FOFA_EMAIL=your-fofa-email
FOFA_KEY=your-fofa-key
MCP_API_KEYS=change-me-0123456789abcdef0123456789:local-ai:read,write,scan
```

> `PGUSER` / `PGPASSWORD` / `PGDATABASE` 必须与 `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` 保持一致。也可用 `DATABASE_URL=postgres://aeyes:aeyes@127.0.0.1:5432/aeyes` 代替上述 `PG*` 变量。

> 本地默认启用 HTTPS，证书自动生成到 `data/tls/`。仅内网调试可设置 `HTTPS=false`，此时需同步把 `MCP_API_BASE_URL` 改为 `http://127.0.0.1:8787`。

#### 步骤 4：启动开发环境

一次性启动前端、API 与 MCP：

```bash
npm run dev:all
```

或分别启动（便于独立看日志）：

```bash
# 终端 1：业务 API（https://127.0.0.1:8787）
npm run server

# 终端 2：前端开发服务器（http://127.0.0.1:5173，/api 已代理到 8787）
npm run dev

# 终端 3：MCP 服务（http://127.0.0.1:8790/mcp）
npm run mcp
```

访问 `http://127.0.0.1:5173`，使用默认管理员 `admin / Admin@12345` 登录。

#### 步骤 5：生产模式本地运行

```bash
npm run build      # 构建前端到 dist/
npm start          # 由 Express 同时提供 API 与静态前端
```

访问 `https://127.0.0.1:8787`（或 `HTTPS=false` 时的 `http://127.0.0.1:8787`）。

#### 常用脚本

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | 启动 Vite 前端开发服务器（5173） |
| `npm run server` | 以 watch 模式启动业务 API |
| `npm run dev:all` | 并行启动 web、api、mcp |
| `npm run build` | 类型检查并构建前端到 `dist/` |
| `npm start` | 生产模式启动业务 API |
| `npm run mcp` | 以 HTTP 模式启动 MCP 服务 |
| `npm run mcp:stdio` | 以 stdio 模式启动 MCP 服务 |
| `npm run typecheck:server` | 对 `server/` 做 TypeScript 类型检查 |
| `npm run test:mcp` | 运行 MCP 集成测试 |

---

## 4. 配置说明

所有配置集中在根目录 `.env`（由 [`.env.example`](.env.example) 复制而来）。`.env` 已被 `.gitignore` 忽略，**不要提交真实凭证**。

### 4.1 关键变量

| 变量 | 默认值 | 是否必填 | 说明 |
| --- | --- | --- | --- |
| `HOST` | `127.0.0.1` | 否 | API 监听地址；容器内由 Compose 覆盖为 `0.0.0.0` |
| `PORT` | `8787` | 否 | HTTPS API 端口（`HTTPS=false` 时为 HTTP 端口） |
| `HTTP_PORT` | `8788` | 否 | HTTP → HTTPS 重定向端口 |
| `HTTPS` | `true` | 否 | 设为 `false` 可关闭 HTTPS |
| `POSTGRES_DB` | `aeyes` | 否 | 容器首次初始化时创建的数据库名 |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` | `aeyes` / `aeyes` | 否 | 数据库账号密码；生产环境必须修改 |
| `POSTGRES_PORT` | `5432` | 否 | 宿主机映射端口 |
| `POSTGRES_BIND_ADDRESS` | `127.0.0.1` | 否 | 宿主机监听地址；远程连接改为 `0.0.0.0` |
| `POSTGRES_VOLUME_NAME` | `aeyes-postgres-data` | 否 | PostgreSQL 数据命名卷 |
| `PGHOST` | `127.0.0.1` | 否 | 业务 API 连接的数据库主机；Compose 中固定为 `postgres` |
| `PGPORT` | `5432` | 否 | 业务 API 连接的数据库端口 |
| `PGUSER` / `PGPASSWORD` / `PGDATABASE` | `aeyes` / `aeyes` / `aeyes` | 否 | 业务 API 连接凭据，需与 `POSTGRES_*` 对应 |
| `PGPOOL_MAX` | `10` | 否 | PostgreSQL 连接池上限 |
| `DATABASE_URL` | 空 | 否 | 设置后优先于 `PG*` 变量，例如 `postgres://user:pass@host:5432/db` |
| `DATA_VOLUME_NAME` | `aeyes-data` | 否 | 仅存放 TLS 证书的 Docker 命名卷 |
| `TLS_HOSTS` | 空 | 否 | 追加到自签名证书 SAN 的域名/IP，逗号分隔；Docker 下必须包含 `api` |
| `TLS_KEY` / `TLS_CERT` | 空 | 否 | 自有证书路径；配置后不再生成自签名证书 |
| `FOFA_EMAIL` | 空 | 扫描时必填 | FOFA 账号邮箱 |
| `FOFA_KEY` | 空 | 扫描时必填 | FOFA API Key |
| `FOFA_BASE_URL` | `https://fofa.info/api/v1/search/all` | 否 | 自定义兼容 FofaMap 的检索接口 |
| `FOFA_MAX_RESULTS` | `300` | 否 | 单次扫描最多拉取条数（1–3000） |
| `FOFA_MIN_INTERVAL_MS` | `1500` | 否 | 上游请求最小间隔，防止 429 |
| `MCP_TRANSPORT` | `http` | 否 | `http` 或 `stdio` |
| `MCP_HTTP_HOST` | `127.0.0.1` | 否 | MCP 监听地址 |
| `MCP_HTTP_PORT` | `8790` | 否 | MCP 监听端口 |
| `MCP_API_BASE_URL` | `https://127.0.0.1:8787` | 是 | MCP 调用的业务 API 地址 |
| `MCP_API_USERNAME` / `MCP_API_PASSWORD` | 空 | 是（或 Token） | MCP 调用业务 API 的服务账号 |
| `MCP_API_TOKEN` | 空 | 否 | 预签发 JWT，配置后优先于账号密码 |
| `MCP_API_KEYS` | 无 | **是** | 第三方客户端密钥，格式 `key:clientId:scopes` |
| `MCP_API_CA_FILE` | 自动探测 | 否 | 上游 HTTPS 的 CA 证书路径 |
| `MCP_API_INSECURE_TLS` | `false` | 否 | 跳过上游证书校验，仅限本地调试 |
| `MCP_LOG_LEVEL` | `info` | 否 | `debug` / `info` / `warn` / `error` |
| `MCP_LOG_FILE` | 空 | 否 | JSON Lines 日志文件；容器内建议留空走 stdout |

更多可选参数（超时、CORS、请求体上限、分页与重试等）见 [`.env.example`](.env.example) 注释。

### 4.2 MCP 客户端密钥规则

```dotenv
MCP_API_KEYS=key1:client-a:read;key2:client-b:read,write,scan
```

- 多个客户端用 `;` 或换行分隔；
- 单个条目为 `API Key:客户端ID:权限1,权限2`；
- API Key 至少 16 个字符，不能包含 `:` 或 `;`；
- 权限范围：`read`（只读）、`write`（资产维护）、`scan`（扫描编排）、`*`（全部）；
- 修改后需重启 MCP 服务（Docker：`docker compose restart mcp`）。

### 4.3 HTTPS 与证书

- 未配置 `TLS_KEY` / `TLS_CERT` 时，服务自动生成 825 天自签名证书到 `data/tls/`。
- 浏览器访问自签名证书会提示风险，属预期行为。
- Docker 模式下 MCP 通过 `https://api:8787` 调用 API，**证书 SAN 必须包含 `api`**（默认 `TLS_HOSTS=api` 已满足）。
- 使用自有证书时，同样需保证 SAN 覆盖 `api`，并将证书挂载到容器可读路径后配置 `TLS_KEY` / `TLS_CERT`。

### 4.4 端口一览

| 端口 | 场景 | 说明 |
| --- | --- | --- |
| `5173` | 本地开发 | Vite 前端，`/api` 代理到 8787 |
| `8787` | 所有模式 | 业务 API（默认 HTTPS） |
| `8788` | 所有模式 | HTTP → HTTPS 重定向（Docker 默认不对外发布） |
| `8790` | 所有模式 | MCP Streamable HTTP |
| `5432` | Docker / 本地 | PostgreSQL（默认仅绑定 `127.0.0.1`） |

### 4.5 Microsoft Entra ID 单点登录

AAD 登录默认关闭。启用时至少配置：

```dotenv
AAD_ENABLED=true
AAD_TENANT_ID=<租户 ID>
AAD_CLIENT_ID=<应用客户端 ID>
AAD_CLIENT_SECRET=<客户端密钥>
AAD_REDIRECT_URI=https://<host>:8787/api/auth/aad/callback
AAD_POST_LOGOUT_REDIRECT_URI=https://<host>/
AAD_ADMIN_ROLES=Aeyes.Admin
AAD_ANALYST_ROLES=Aeyes.Analyst
AAD_DEFAULT_ROLE=analyst
```

- 回调地址必须与 Entra 应用注册中的 Web 重定向 URI 完全一致；
- 系统校验 ID Token 的签名、issuer、audience、exp/nbf、nonce 与 azp，并校验 Access Token 的签名、issuer、audience 与有效期；
- 支持应用角色与安全组映射、允许组白名单、自动开户、服务端会话撤销与单点登出；
- 反向代理终止 TLS 时设置 `TRUST_PROXY=1`。

完整配置项、应用注册步骤与异常处理见 [AAD 单点登录接入指南](docs/aad-sso.md)。

---

## 5. 目录结构

```text
.
├── .env.example              # 环境变量模板（Docker / 本地共用）
├── Dockerfile                # 多阶段构建：依赖 → 构建 → 运行（node:24-alpine）
├── docker-compose.yml        # postgres + api + mcp 编排、持久化、健康检查与网络隔离
├── docker/
│   └── healthcheck.mjs       # 容器健康检查脚本（校验 HTTP 2xx 且 ok === true）
├── index.html                # Vite 入口 HTML
├── package.json              # 依赖与 npm scripts
├── package-lock.json         # 锁定依赖版本
├── tsconfig.json             # 前端 TypeScript 配置
├── tsconfig.server.json      # 服务端 TypeScript 配置
├── vite.config.ts            # Vite 配置（5173，/api → 8787）
├── strings.json              # 文本统计/字典数据，应用运行时不依赖
├── docs/
│   ├── docker-deployment.md  # Docker Compose 部署、备份、运维与安全指南
│   ├── aad-sso.md            # Microsoft Entra ID 应用注册、SSO 配置与异常处理
│   ├── mcp.md                # MCP 服务实现、工具清单与故障排查
│   └── mcp-integration.md    # 第三方 AI 接入配置与调用示例
├── src/                      # React 前端
│   ├── main.tsx              # 应用入口
│   ├── App.tsx               # 路由与登录守卫
│   ├── api/client.ts         # REST API 封装、Token 存取、401 处理
│   ├── assets/cloud/         # 云厂商与资产类型 SVG 图标
│   ├── components/
│   │   ├── Layout.tsx        # 侧边导航、全局搜索、重置数据
│   │   ├── AssetForm.tsx     # 资产录入/编辑表单
│   │   ├── AssetTopology.tsx # 二维关系拓扑
│   │   ├── DataCenterScene.tsx # 三维资产场景（three.js）
│   │   ├── AssetCascadeFilter.tsx # 资产级联筛选
│   │   ├── charts.tsx        # 图表组件
│   │   └── ui.tsx            # 通用 UI 组件
│   ├── pages/
│   │   ├── Dashboard.tsx     # 暴露面总览
│   │   ├── Assets.tsx        # 资产清单
│   │   ├── AssetDetail.tsx   # 资产详情与关系管理
│   │   ├── Topology.tsx      # 资产拓扑（二维 / 三维）
│   │   ├── Scan.tsx          # FOFA 资产扫描与影子资产处理
│   │   ├── VulnScan.tsx      # 漏洞扫描任务
│   │   ├── Accounts.tsx      # 云账号与同步
│   │   └── Login.tsx         # 登录页
│   ├── store/                # AuthContext / AssetsContext
│   ├── constants.ts          # 资产类型、云厂商、风险等级等元数据
│   ├── types.ts              # 前后端共享类型
│   └── styles.css            # 全局样式
├── server/                   # Express 业务 API 与 MCP 服务
│   ├── index.ts              # API 入口、路由注册、静态托管、HTTPS/端口启动
│   ├── db.ts                 # PostgreSQL 连接池、建表、CRUD、事务、种子数据与默认管理员
│   ├── auth.ts               # 本地登录、JWT 签发/校验、限流、服务端会话校验
│   ├── aad.ts                # AAD 登录、OIDC 回调、令牌校验、角色映射与单点登出
│   ├── aad-core.ts           # ID/Access Token 校验与 AAD 角色映射核心逻辑
│   ├── sessions.ts           # 服务端会话、AAD state/nonce 与一次性登录码存储
│   ├── tls.ts                # 证书加载与自签名证书生成
│   ├── fofa.ts               # FOFA 检索代理、节流、重试、错误映射
│   ├── scan-process.ts       # 扫描结果去重、影子资产入库、报告生成
│   ├── vuln-scan.ts          # 漏洞 POC 目录与异步扫描任务引擎
│   ├── targets.ts            # 扫描目标归一化（域名 / IP:端口）
│   ├── adapters.ts           # 云资产同步适配器（凭证探测骨架）
│   └── mcp/
│       ├── index.ts          # MCP 独立进程入口（http / stdio）
│       ├── config.ts         # 环境变量解析与 API Key 校验
│       ├── auth.ts           # 第三方 Key 鉴权与 scope 判断
│       ├── catalog.ts        # 工具描述、参数 Schema、权限与超时目录
│       ├── router.ts         # 扫描 server/index.ts 路由并生成工具清单
│       ├── validation.ts     # Zod 参数与业务语义校验
│       ├── upstream.ts       # 业务 API 登录、转发、超时与错误映射
│       ├── server.ts         # MCP 工具注册与调用处理
│       ├── http.ts           # Streamable HTTP 传输、鉴权、健康检查
│       ├── logger.ts         # JSON Lines 结构化日志
│       └── __tests__/        # MCP 集成测试
└── vendor/
    └── open-asm-meta/        # 上游 OASM 参考资料（不参与构建与运行）
```

> 业务数据存储在 PostgreSQL 命名卷 `aeyes-postgres-data`；`data/`（仅 TLS 证书）在首次启动时自动创建，已被 `.gitignore` 忽略；`dist/` 为前端构建产物。

---

## 6. 接口与服务

### 6.1 业务 API（默认 `https://127.0.0.1:8787`）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/health` | 健康检查（返回资产/关系数量、HTTPS 状态） |
| `POST` | `/api/auth/login` | 本地账号登录并获取 JWT |
| `GET` | `/api/auth/providers` | 获取可用登录方式（本地 / AAD） |
| `GET` | `/api/auth/aad/login` | 发起 Microsoft Entra ID 登录 |
| `GET` | `/api/auth/aad/callback` | AAD OIDC 回调（仅由 Entra 调用） |
| `POST` | `/api/auth/aad/exchange` | 使用一次性 Cookie 兑换系统 JWT |
| `GET` | `/api/auth/me` | 当前用户 |
| `POST` | `/api/auth/logout` | 注销服务端会话，AAD 会话返回单点登出地址 |
| `GET/POST` | `/api/assets` | 资产列表 / 新增 |
| `GET/PUT/DELETE` | `/api/assets/:id` | 资产详情 / 更新 / 删除 |
| `GET/POST` | `/api/relations` | 关联关系列表 / 新增 |
| `DELETE` | `/api/relations/:id` | 删除关系 |
| `GET` | `/api/audit?limit=` | 审计日志（最多 200 条） |
| `GET` | `/api/accounts` | 云账号列表 |
| `POST` | `/api/sync` | 触发云资产同步 |
| `POST` | `/api/reset` | 恢复内置演示数据（仅管理员） |
| `GET` | `/api/scan/status` | FOFA 配置状态 |
| `POST` | `/api/scan` | 执行资产扫描 |
| `POST` | `/api/scan/process` | 处理扫描结果、影子资产入库 |
| `GET` | `/api/scan/runs` | 最近扫描批次 |
| `GET` | `/api/scan/latest` | 最近一次扫描完整快照 |
| `GET` | `/api/vuln/catalog` | POC / EXP 目录 |
| `GET` | `/api/vuln/summary` | 漏洞统计 |
| `GET/POST` | `/api/vuln/tasks` | 漏洞任务列表 / 创建 |
| `GET/DELETE` | `/api/vuln/tasks/:id` | 任务详情 / 删除 |
| `POST` | `/api/vuln/tasks/:id/{pause,resume,stop}` | 暂停 / 恢复 / 终止任务 |

除 `/api/health`、`/api/auth/login`、`/api/auth/providers` 与 `/api/auth/aad/*` 外，所有接口均需 `Authorization: Bearer <JWT>`。系统 JWT 携带服务端会话 ID，注销后立即失效。

### 6.2 MCP 服务（默认 `http://127.0.0.1:8790`）

| 项目 | 值 |
| --- | --- |
| MCP 端点 | `POST /mcp` |
| 健康检查 | `GET /health` |
| 传输协议 | Streamable HTTP（无状态）或 stdio |
| 鉴权 | `Authorization: Bearer <MCP_API_KEY>` 或 `X-API-Key` |
| 工具数量 | 27 个，按 scope 动态过滤（`read` 14 / `write` 6 / `scan` 7） |

调用示例：

```bash
curl -s http://127.0.0.1:8790/mcp \
  -H "Authorization: Bearer <MCP_API_KEY>" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

客户端配置、工具清单与错误码详见 [`docs/mcp-integration.md`](docs/mcp-integration.md) 与 [`docs/mcp.md`](docs/mcp.md)。

---

## 7. 数据持久化与备份

### 7.1 Docker 模式

| 命名卷 | 容器路径 | 内容 |
| --- | --- | --- |
| `aeyes-postgres-data` | `/var/lib/postgresql/data` | PostgreSQL 业务数据（含表结构与全部资产、会话、审计、扫描记录） |
| `aeyes-data` | `/app/data` | 自签名证书与私钥（`tls/`） |

`docker compose down` 保留两个数据卷；`docker compose down -v` 会删除全部数据，属于危险操作。

```bash
docker volume inspect aeyes-postgres-data
docker volume inspect aeyes-data
docker compose exec postgres psql -U aeyes -d aeyes -c '\dt'
```

### 7.2 备份与恢复

逻辑备份（推荐，可跨 PostgreSQL 小版本恢复）：

```bash
mkdir -p backups
docker compose exec -T postgres pg_dump -U aeyes -d aeyes -Fc \
  > backups/aeyes-$(date +%Y%m%d-%H%M%S).dump

# 恢复前建议先停止 API，避免写入
docker compose stop api mcp
docker compose exec -T postgres pg_restore -U aeyes -d aeyes --clean --if-exists \
  < backups/aeyes-<时间戳>.dump
docker compose start api mcp
```

卷级快照（同版本、同环境恢复更快）：

```bash
docker compose stop api mcp
docker run --rm \
  -v aeyes-postgres-data:/data:ro \
  -v "$PWD/backups":/backup \
  alpine sh -c 'tar czf /backup/postgres-$(date +%Y%m%d-%H%M%S).tar.gz -C /data .'
docker compose start api mcp
```

TLS 证书单独备份 `aeyes-data` 卷即可；证书丢失后 API 会自动重新生成自签名证书。

### 7.3 本地模式

本地开发与 Compose 共用同一个 PostgreSQL 容器，直接通过 `PGHOST=127.0.0.1` 连接；不再存在多进程争抢数据库文件的限制。备份方式与 7.2 相同，也可直接 `pg_dump` 到本地文件。

---

## 8. 常见问题排查

### 8.1 启动报 `ERR_MODULE_NOT_FOUND`（模块缺失）

服务端由 TypeScript 源码直接运行，部署时必须保证 `server/` 与 `src/` 目录完整。若日志出现 `Cannot find module '/app/src/data/seed'` 或类似路径，说明构建上下文或运行镜像中的源码不完整：

```bash
docker compose exec api ls src/data server
```

确认 `src/data/seed.ts`、`src/types.ts`、`server/index.ts` 等文件存在后，重新构建：

```bash
docker compose up -d --build
```

不要通过删除 import 规避，否则资产、关系、云账号与审计数据无法初始化。

### 8.2 启动报 `无法连接 PostgreSQL`

```bash
docker compose ps postgres
docker compose logs --tail=100 postgres
docker compose exec postgres pg_isready -U aeyes -d aeyes
```

检查：

- PostgreSQL 容器是否为 `healthy`，API 已配置 `depends_on` 健康依赖；
- `.env` 中 `PGUSER` / `PGPASSWORD` / `PGDATABASE` 是否与 `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` 一致；
- 宿主机 `5432` 是否被占用，冲突时同时修改 `POSTGRES_PORT` 与 `PGPORT`；
- 本地直接运行 API 时是否已执行 `docker compose up -d postgres`；
- 需要远程连接时是否设置 `POSTGRES_BIND_ADDRESS=0.0.0.0` 并放行防火墙；
- 修改过密码但复用了旧数据卷，见 8.18。

### 8.3 端口被占用

```bash
ss -lntp | grep -E '5173|8787|8788|8790'
```

- Docker：修改 `.env` 中的 `API_HTTPS_PORT` / `MCP_PORT` 后执行 `docker compose up -d`。
- 本地：修改 `PORT` / `HTTP_PORT` / MCP 端口，或停止占用进程。

### 8.4 容器一直 `unhealthy`

```bash
docker compose logs --tail=200 api
docker compose logs --tail=200 mcp
docker compose ps
```

常见原因：

- 端口冲突；
- `/app/data` 权限错误（见 7.2 的 `chown`）；
- 数据卷中的旧证书 SAN 不含 `api`；
- MCP 启动早于 API：`depends_on` 已配置健康依赖，等待或执行 `docker compose restart mcp`。

### 8.5 浏览器提示证书不受信任

自签名证书属预期行为，确认继续即可。生产环境请替换自有证书，并保证证书 SAN 覆盖实际访问域名；Docker 模式下还需包含 `api`。

### 8.6 MCP 报上游证书错误

日志出现 `certificate`、`self-signed`、`hostname` 等关键字时：

```bash
# 删除旧证书并重启 API，让其按当前配置重新生成
docker compose stop api
docker run --rm -v aeyes-data:/app/data alpine \
  rm -f /app/data/tls/key.pem /app/data/tls/cert.pem
docker compose start api
docker compose restart mcp
```

若使用自有证书，请设置 `MCP_API_CA_FILE` 指向对应 CA，或调整 `MCP_API_BASE_URL` 为证书覆盖的域名。不要长期启用 `MCP_API_INSECURE_TLS=true`。

### 8.7 MCP 返回 401

- 确认请求头为 `Authorization: Bearer <key>` 或 `X-API-Key: <key>`；
- 确认 Key 与 `MCP_API_KEYS` 完全一致，长度 ≥ 16 且不含 `:`、`;`；
- 修改 `MCP_API_KEYS` 后执行 `docker compose restart mcp`（本地重启 `npm run mcp`）。

### 8.8 `tools/list` 返回的工具少于 27 个

工具按客户端 scope 过滤，属正常行为：

- `read`：14 个只读工具；
- `read,write`：20 个；
- `read,write,scan`：27 个。

检查 `MCP_API_KEYS` 中对应客户端的权限配置。

### 8.9 扫描按钮禁用或扫描失败

```bash
# 容器内测试外网连通性
docker compose exec api node -e "fetch('https://fofa.info').then(r=>console.log(r.status)).catch(e=>console.error(e.message))"
```

检查：

- `FOFA_EMAIL` / `FOFA_KEY` 是否正确配置并重启 API；
- 服务器能否访问 `FOFA_BASE_URL`；
- 是否触发 FOFA 限流（429），可调大 `FOFA_MIN_INTERVAL_MS`；
- 是否超出 `FOFA_MAX_RESULTS` 限制；
- 反向代理 / 防火墙是否拦截出站请求。

### 8.10 登录失败或提示频繁重试

- 默认账号为 `admin / Admin@12345`，首次启动自动创建；
- 同一 IP + 用户名 15 分钟内失败 5 次会被限流，等待窗口结束或重启 API 进程（内存计数会清零）；
- 修改管理员密码请参考 [`docs/docker-deployment.md`](docs/docker-deployment.md) 第 8.3 节。

### 8.11 `npm ci` 或 Docker 构建拉取依赖失败

- 切换 npm 镜像：`npm config set registry https://registry.npmmirror.com`；
- 为 Docker 配置 registry mirror，或提前 `docker pull node:24-alpine`；
- 确认服务器可访问 npm registry 与 Docker Hub；
- 清理缓存后重试：`npm cache clean --force`。

### 8.12 Windows 下 `.env` 解析异常

确保 `.env` 为 UTF-8 无 BOM，并去除 CRLF：

```powershell
(Get-Content .env -Raw) -replace "`r", "" | Set-Content -Encoding utf8 .env
```

### 8.13 修改宿主机端口后 HTTP 重定向异常

容器内 HTTP 重定向固定指向容器 HTTPS 端口 `8787`，Compose 默认只发布 HTTPS 端口。自定义 `API_HTTPS_PORT` 后请直接访问自定义 HTTPS 端口，不要依赖 `8788` 重定向。

### 8.14 漏洞扫描任务在重启后显示中断

服务启动时会调用 `recoverVulnTasks()` 将未完成的任务标记为中断，避免任务永久停留在运行态。重新创建任务即可；历史结果仍保存在 `vuln_scan_tasks` 表中。

### 8.15 AAD 登录按钮不显示或登录失败

- 确认 `AAD_ENABLED=true`，并执行 `docker compose up -d --force-recreate api` 让配置生效；
- `GET /api/auth/providers` 应返回 `aad.enabled=true`、`aad.configured=true`；
- 回调失败时登录页会显示错误码，常见原因包括回调地址不一致（`AADSTS50011`）、客户端密钥错误或过期、角色 / 组未映射；
- 完整排查表见 [AAD 单点登录接入指南](docs/aad-sso.md) 第 6 节。

### 8.16 启动报 `Cannot read package config /app/package.json: permission denied`

容器以非 root 用户 `node` 运行。如果宿主机上的 `package.json` 是 `600` 或 root 属主，Docker 构建时会保留该模式，导致容器内无法读取。

```bash
# 检查宿主机文件权限
stat -c '%a %U:%G %n' package.json package-lock.json

# 修正为当前用户可读写（不要使用 777）
sudo chown -R "$USER":"$USER" .
chmod -R u+rwX .
```

当前 Dockerfile 已使用 `COPY --chown=node:node` 并显式执行 `chmod a+rX`，正常情况下重新构建即可修复：

```bash
docker compose build --no-cache api
docker compose up -d --force-recreate api mcp
```

如果自定义了 `/app` 的 bind mount，请移除该挂载或确保挂载目录对 UID 1000 可读；SELinux 环境可追加 `:Z` 挂载选项。

### 8.17 启动报 `Cannot find module '/app/src/data/seed'`

`.dockerignore` 中的目录规则误排除了 `src/data/seed.ts`，常见于使用 `data` 而不是 `/data` 的写法。此时全新构建的镜像缺少种子模块，而旧镜像可能因缓存仍然正常。

```bash
# 确认规则只排除根目录 data
grep -n '^/data$' .dockerignore

# 清理缓存后重新构建，确保种子文件进入镜像
docker compose build --no-cache api
docker compose up -d --force-recreate api mcp
```

当前 Dockerfile 会增加 `src/data/seed.ts` 存在性校验，文件缺失时构建会直接失败并给出明确提示，而不是等到运行时才报错。

### 8.18 修改 `POSTGRES_PASSWORD` 后报认证失败

`POSTGRES_PASSWORD` 只在数据卷首次初始化时生效；已有数据卷不会因修改 `.env` 而更新密码。两种处理方式：

```bash
# 方式一：在数据库内修改密码（推荐，保留数据）
docker compose exec postgres psql -U aeyes -d aeyes \
  -c "ALTER USER aeyes WITH PASSWORD '新密码';"
```

随后同步更新 `.env` 中的 `POSTGRES_PASSWORD` 与 `PGPASSWORD`，并重建 API：

```bash
docker compose up -d --force-recreate api
```

```bash
# 方式二：清空数据卷重新初始化（会丢失全部业务数据）
docker compose down -v
docker compose up -d --build
```

### 8.19 PostgreSQL 数据卷重建或迁移

需要更换宿主机数据盘或重建数据库时，先做逻辑备份，再重建卷：

```bash
# 1. 备份
mkdir -p backups
docker compose exec -T postgres pg_dump -U aeyes -d aeyes -Fc \
  > backups/aeyes-$(date +%Y%m%d-%H%M%S).dump

# 2. 删除数据库卷并重新初始化
docker compose down
docker volume rm aeyes-postgres-data
docker compose up -d --build

# 3. 按需恢复
docker compose exec -T postgres pg_restore -U aeyes -d aeyes --clean --if-exists \
  < backups/aeyes-<时间戳>.dump
```

说明：

- PostgreSQL 数据卷应位于宿主机本地磁盘（`/var/lib/docker` 或独立数据盘），不要放在 NFS/CIFS/SMB 网络文件系统上；
- 如需把数据卷迁到独立磁盘，可先 `pg_dump` 备份，再通过 Docker 卷的 `local` 驱动 `device`/`o` 选项或 bind mount 指向新路径；
- `docker volume rm` 前务必确认备份文件可用，操作不可逆。

---

## 9. 开发与测试

```bash
# 测试前置：启动 PostgreSQL（测试库会自动创建，要求 PGUSER 具备 CREATEDB 权限）
docker compose up -d postgres

# 服务端类型检查
npm run typecheck:server

# 前端类型检查 + 构建
npm run build

# MCP 集成测试（会自动创建 aeyes_test_mcp 测试库并启动 API / MCP）
npm run test:mcp

# AAD 令牌校验、无效令牌与权限映射测试
npm run test:aad

# AAD HTTP 集成测试：模拟 OIDC 提供方，覆盖登录、回调、兑换、登出与权限不足
npm run test:aad:integration
```

测试通过 `PGHOST` / `PGPORT` / `PGUSER` / `PGPASSWORD` 连接 PostgreSQL。默认使用独立数据库：

- `aeyes_test_mcp`（MCP 集成测试）；
- `aeyes_test_aad`（AAD 集成测试）。

如需自定义库名，可设置 `TEST_PGDATABASE`。测试不会读取 `.env`，请通过环境变量传入连接信息。

开发约定：

- 前端与后端共享 `src/types.ts` 中的类型定义；
- 新增 REST 路由后，MCP 会在启动时自动发现；如需精细的权限、描述与超时，请在 `server/mcp/catalog.ts` 中登记；
- 资产、关系、扫描等写操作应同步写入审计日志；
- `.env`、`data/`、`dist/` 不提交到版本库。

---

## 10. 相关文档

- [Docker Compose 部署指南](docs/docker-deployment.md)：架构、配置、数据备份、网络隔离、安全加固与运维。
- [AAD 单点登录接入指南](docs/aad-sso.md)：Entra ID 应用注册、OIDC 流程、角色映射、单点登出与异常处理。
- [MCP 服务说明](docs/mcp.md)：模块职责、工具清单、自动发现、参数校验与故障排查。
- [第三方 AI 接入文档](docs/mcp-integration.md)：鉴权、客户端配置、调用示例与接入检查清单。
- [`.env.example`](.env.example)：全部环境变量及默认值。

---

## 11. 安全与贡献

### 11.1 安全建议

1. `.env` 使用 `chmod 600`，切勿提交到 Git 或写入镜像。
2. 立即修改默认管理员密码；为 MCP 使用独立的低权限服务账号。
3. 按最小权限分配 MCP scope，每个客户端使用独立 Key 并定期轮换。
4. 浏览器侧使用 HTTPS；MCP 对外暴露时必须置于 TLS 反向代理之后，并增加 IP 白名单与速率限制。
5. 防火墙仅放行必要的 `8787`、`8790`；仅本机使用时将端口绑定到 `127.0.0.1`。
6. 不要在公网直接暴露 MCP 的明文 HTTP 端口。
7. 启用 AAD 时强制 HTTPS，妥善保管客户端密钥并定期轮换；按最小权限分配应用角色或安全组，避免授予过宽的 Graph 权限。

### 11.2 贡献

- 提交前请执行 `npm run typecheck:server`、`npm run build` 与 `npm run test:mcp`。
- 保持现有代码风格：TypeScript、函数式组件、模块化路由与统一错误处理。
- 涉及安全边界的改动（鉴权、MCP 权限、TLS、扫描目标校验）请在 PR 中说明影响范围。

### 11.3 许可证

当前仓库未包含 `LICENSE` 文件。使用、分发或二次开发前，请与项目维护者确认授权方式。
