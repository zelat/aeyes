# Microsoft Entra ID (AAD) 单点登录接入指南

本文档说明如何将 Aeyes 接入 Microsoft Entra ID（原 Azure Active Directory），实现 OAuth 2.0 Authorization Code + OpenID Connect 单点登录、服务端会话管理与单点登出。

---

## 1. 接入架构

```text
浏览器
  │ 1. GET /api/auth/aad/login
  ▼
Aeyes API ── 生成 state / nonce / PKCE code_verifier，写入 PostgreSQL（10 分钟有效）
  │ 2. 302 到 Entra ID authorize 端点
  ▼
Microsoft Entra ID ── 用户完成登录 / 复用已有 SSO 会话
  │ 3. 302 回调 /api/auth/aad/callback?code=...&state=...
  ▼
Aeyes API
  ├─ 校验 state（一次性）
  ├─ 使用 code + PKCE + client_secret 换取 token
  ├─ 校验 ID Token：RS256 签名、issuer、audience、exp/nbf、nonce、azp
  ├─ 校验 Access Token：RS256 签名、issuer、audience、exp/nbf
  ├─ 将 roles / groups 映射为 admin / analyst
  ├─ 自动创建或更新企业用户
  └─ 写入一次性登录码（HttpOnly Cookie，60 秒）
  │ 4. 302 到 /#/login?aad=1
  ▼
前端 Login 页 ── POST /api/auth/aad/exchange（携带 Cookie）
  │ 5. 创建服务端会话，签发系统 JWT
  ▼
进入控制台
```

设计要点：

- **不在 URL 中传递系统 JWT**，只传递一次性登录码，并通过 HttpOnly + Secure + SameSite=Lax Cookie 回传。
- 系统 JWT 包含 `sid`，每次请求都会校验服务端会话；会话注销后 JWT 立即失效，不再依赖纯无状态令牌。
- 本地账号登录与 Entra ID 登录并存，AAD 不可用时不影响本地管理员登录。

---

## 2. Entra ID 应用注册

以下操作由 Azure / Entra 管理员完成。

### 2.1 创建应用

1. 打开 [Microsoft Entra 管理中心](https://entra.microsoft.com/)。
2. 进入 **Identity → Applications → App registrations → New registration**。
3. 填写：
   - **Name**：`Aeyes Exposure Console`
   - **Supported account types**：`Accounts in this organizational directory only (Single tenant)`
   - **Redirect URI**：平台选择 `Web`，填写 `https://<你的域名或IP>:8787/api/auth/aad/callback`
4. 注册完成后记录：
   - **Application (client) ID** → `AAD_CLIENT_ID`
   - **Directory (tenant) ID** → `AAD_TENANT_ID`

> 回调地址必须与 `AAD_REDIRECT_URI` 完全一致，包括协议、端口、大小写和结尾斜杠。使用反向代理时，请填写公网 HTTPS 地址。

### 2.2 配置登出回调

在 **Authentication → Redirect URIs** 中追加：

```text
https://<你的域名或IP>/
```

该地址用于 Entra ID 单点登出后回跳，需与 `AAD_POST_LOGOUT_REDIRECT_URI` 完全一致。

如果门户提供 **Front-channel logout URL**，可填写：

```text
https://<你的域名或IP>/
```

### 2.3 创建客户端密钥

1. 进入 **Certificates & secrets → Client secrets → New client secret**。
2. 选择有效期并创建。
3. 立即复制 **Value**（不是 Secret ID），配置为 `AAD_CLIENT_SECRET`。

> 密钥过期会导致 `AADSTS7000222` / `AADSTS7000215`，请在到期前轮换并重启 API 容器。

### 2.4 配置 API 权限

进入 **API permissions → Add a permission → Microsoft Graph → Delegated permissions**，添加：

- `User.Read`

`openid`、`profile`、`email` 为 OIDC 协议范围，由系统登录请求自动携带，无需在门户单独添加。

如租户要求管理员审批，请点击 **Grant admin consent**。

### 2.5 配置角色映射（二选一）

#### 方式 A：应用角色（推荐）

1. 进入 **App roles → Create app role**，创建：
   - Display name：`Aeyes Admin`，Value：`Aeyes.Admin`，Allowed member types：`Users/Groups`
   - Display name：`Aeyes Analyst`，Value：`Aeyes.Analyst`，Allowed member types：`Users/Groups`
2. 进入 **Enterprise applications → Aeyes Exposure Console → Users and groups**，将用户或安全组分配到对应角色。
3. 登录令牌的 `roles` 声明会包含上述 Value。

对应配置：

```dotenv
AAD_ADMIN_ROLES=Aeyes.Admin
AAD_ANALYST_ROLES=Aeyes.Analyst
```

#### 方式 B：安全组

1. 进入 **Token configuration → Add groups claim**，选择 `Security groups`。
2. 如门户未生效，可在 **Manifest** 中确认：

```json
"groupMembershipClaims": "SecurityGroup"
```

3. 在 Entra 中复制安全组的 **Object ID**，配置：

```dotenv
AAD_ADMIN_GROUPS=<管理员组 Object ID>
AAD_ANALYST_GROUPS=<分析员组 Object ID>
AAD_ALLOWED_GROUPS=<允许登录组 Object ID>
```

> 用户所属组超过令牌声明上限（通常 200 个）时，令牌只返回 `_claim_names.groups`。此时应改用应用角色，或通过 Graph 查询组信息。系统会记录告警日志，但不会自动展开组。

### 2.6 中国区 Entra

由世纪互联运营的 Microsoft Entra 中国区使用不同登录域，请配置：

```dotenv
AAD_AUTHORITY=https://login.chinacloudapi.cn/<tenant-id>/v2.0
```

---

## 3. 系统配置

在 `.env` 中启用并配置：

```dotenv
AAD_ENABLED=true
AAD_TENANT_ID=<Directory tenant ID>
AAD_CLIENT_ID=<Application client ID>
AAD_CLIENT_SECRET=<Client secret Value>

# 必须与 Entra 应用注册中的 Web 回调地址一致
AAD_REDIRECT_URI=https://aeyes.example.com/api/auth/aad/callback

# 单点登出后回跳地址，需在 Entra 中登记
AAD_POST_LOGOUT_REDIRECT_URI=https://aeyes.example.com/

# 可选：角色 / 组映射
AAD_ADMIN_ROLES=Aeyes.Admin
AAD_ANALYST_ROLES=Aeyes.Analyst
# AAD_ADMIN_GROUPS=
# AAD_ANALYST_GROUPS=
# AAD_ALLOWED_GROUPS=
AAD_DEFAULT_ROLE=analyst
AAD_AUTO_PROVISION=true

# 可选：令牌校验
AAD_VALIDATE_ACCESS_TOKEN=true
AAD_ACCESS_TOKEN_AUDIENCE=https://graph.microsoft.com
# AAD_ACCESS_TOKEN_ISSUER=
AAD_CLOCK_TOLERANCE_SECONDS=60

# 反向代理终止 TLS 时开启，确保协议与 Secure Cookie 正确
TRUST_PROXY=1
```

### 3.1 配置项说明

| 变量 | 默认值 | 必填 | 说明 |
| --- | --- | --- | --- |
| `AAD_ENABLED` | `false` | 是 | 是否启用 Entra ID 登录 |
| `AAD_TENANT_ID` | 空 | 是 | 租户 ID，用于拼接默认 authority |
| `AAD_CLIENT_ID` | 空 | 是 | 应用（客户端）ID，同时作为 ID Token audience |
| `AAD_CLIENT_SECRET` | 空 | 建议 | 客户端密钥；公共客户端可留空并依赖 PKCE |
| `AAD_AUTHORITY` | `https://login.microsoftonline.com/<tenant>/v2.0` | 否 | OIDC authority，中国区需覆盖 |
| `AAD_REDIRECT_URI` | 自动推导 | 建议 | 必须与门户回调地址一致 |
| `AAD_POST_LOGOUT_REDIRECT_URI` | 空 | 单点登出必填 | 登出后回跳地址；留空仅注销本地会话 |
| `AAD_SCOPES` | `openid profile email User.Read` | 否 | 请求的 OAuth scope，空格或逗号分隔 |
| `AAD_ADMIN_ROLES` | 空 | 否 | 映射为管理员的 `roles` 值，逗号分隔 |
| `AAD_ANALYST_ROLES` | 空 | 否 | 映射为分析员的 `roles` 值 |
| `AAD_ADMIN_GROUPS` | 空 | 否 | 映射为管理员的安全组 Object ID |
| `AAD_ANALYST_GROUPS` | 空 | 否 | 映射为分析员的安全组 Object ID |
| `AAD_ALLOWED_GROUPS` | 空 | 否 | 仅允许这些组内用户登录，留空不限制 |
| `AAD_DEFAULT_ROLE` | `analyst` | 否 | `admin` / `analyst` / `none`；`none` 表示无匹配即拒绝 |
| `AAD_AUTO_PROVISION` | `true` | 否 | 首次登录自动创建本地用户记录 |
| `AAD_VALIDATE_ACCESS_TOKEN` | `true` | 否 | 是否强制校验 Access Token |
| `AAD_ACCESS_TOKEN_AUDIENCE` | `https://graph.microsoft.com` | 否 | Access Token 期望受众 |
| `AAD_ACCESS_TOKEN_ISSUER` | 自动 | 否 | 覆盖 Access Token issuer，默认 `https://sts.windows.net/<tid>/` |
| `AAD_CLOCK_TOLERANCE_SECONDS` | `60` | 否 | 时钟偏移容忍秒数 |
| `AAD_PROMPT` | 空 | 否 | 传给 authorize 的 prompt，例如 `select_account` |
| `AAD_UI_BASE_URL` | 自动推导 | 否 | 前端外部访问地址，用于回跳 |
| `AAD_COOKIE_SECURE` | `HTTPS != false` | 否 | 一次性登录码 Cookie 是否加 Secure |
| `TRUST_PROXY` | 空 | 反向代理时 | 设为 `1` 以信任 `X-Forwarded-*` |

### 3.2 角色映射优先级

1. `AAD_ALLOWED_GROUPS` 非空且用户不在其中 → 拒绝登录（`permission_denied`）。
2. 命中 `AAD_ADMIN_ROLES` 或 `AAD_ADMIN_GROUPS` → `admin`。
3. 命中 `AAD_ANALYST_ROLES` 或 `AAD_ANALYST_GROUPS` → `analyst`。
4. 未命中 → 使用 `AAD_DEFAULT_ROLE`；为 `none` 时拒绝登录。

角色每次登录重新计算，并在服务端会话中生效。修改 Entra 角色后，用户需重新登录或等待会话过期。

---

## 4. 部署与验证

### 4.1 应用配置并重启

```bash
cd /home/chaotan1/aeyes
vi .env
docker compose up -d --force-recreate api
docker compose logs -f --tail=100 api
```

### 4.2 检查登录方式

```bash
curl -sk https://127.0.0.1:8787/api/auth/providers
```

启用且配置完整时返回：

```json
{
  "local": true,
  "aad": {
    "enabled": true,
    "configured": true,
    "label": "Microsoft Entra ID"
  }
}
```

### 4.3 浏览器验证

1. 打开 `https://<host>:8787`，登录页出现 **使用 Microsoft Entra ID 登录**。
2. 跳转到 Microsoft 登录页，完成认证。
3. 回调成功后进入控制台，右上角显示用户名与 `Microsoft Entra ID`。
4. 点击退出登录，本地会话立即撤销，并跳转 Entra ID 登出页，随后回到登录页。

### 4.4 会话接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/auth/providers` | 获取可用登录方式，无需认证 |
| `GET` | `/api/auth/aad/login` | 发起 AAD 登录，302 到 Entra |
| `GET` | `/api/auth/aad/callback` | OIDC 回调，仅由 Entra 调用 |
| `POST` | `/api/auth/aad/exchange` | 使用 HttpOnly Cookie 一次性兑换系统 JWT |
| `POST` | `/api/auth/logout` | 撤销当前服务端会话，AAD 会话返回 `logoutUrl` |

---

## 5. 安全机制

| 风险 | 控制措施 |
| --- | --- |
| 伪造 ID Token | 使用 Entra JWKS 校验 RS256 签名，只接受 `RS256` |
| Token 重放 | 校验 `iss`、`aud`、`exp` / `nbf`、`nonce`、`azp` |
| CSRF / 登录伪造 | 一次性 `state`（10 分钟）+ 浏览器绑定 Cookie、PKCE S256、SameSite Cookie |
| Access Token 伪造 | 校验签名、issuer 与受众（默认 Microsoft Graph） |
| URL 泄露令牌 | 系统 JWT 不进入 URL；仅使用 60 秒一次性登录码 + HttpOnly Cookie |
| 会话劫持后长期有效 | 服务端会话可撤销，JWT 携带 `sid`，注销后立即失效 |
| 越权 | AAD 角色 / 组映射到最小系统角色，可选允许组白名单 |
| 密钥泄露 | `AAD_CLIENT_SECRET` 仅存于 `.env`，不进入前端、不写入日志 |

生产建议：

- 强制 HTTPS，`AAD_COOKIE_SECURE=true`。
- Entra 客户端密钥设置合理有效期并定期轮换。
- 为 Aeyes 单独创建企业应用，不要复用其他系统密钥。
- 仅授予 `User.Read`，不要授予 `Directory.Read.All` 等宽泛权限。
- 本地 `admin` 账号用于应急，生产环境请修改默认密码并限制访问来源。
- 如使用反向代理，务必设置 `TRUST_PROXY=1` 并只信任受控代理。

---

## 6. 常见异常

| 现象 / 错误码 | 原因 | 处理 |
| --- | --- | --- |
| 登录页没有 AAD 按钮 | `AAD_ENABLED=false` 或未重启 | 设为 `true` 后 `docker compose up -d --force-recreate api` |
| 提示 `AAD 登录尚未完成配置` | 缺少 tenant / client / authority | 检查 `AAD_TENANT_ID`、`AAD_CLIENT_ID`、`AAD_AUTHORITY` |
| `AADSTS50011` 回调地址不匹配 | `AAD_REDIRECT_URI` 与门户不一致 | 逐字符核对协议、端口、路径与结尾斜杠 |
| `AADSTS7000215` / `AADSTS7000222` | 客户端密钥错误或过期 | 重新生成 Secret Value 并更新 `.env` |
| `invalid_state` | state 过期（超过 10 分钟）、已使用或数据库被重置 | 重新发起登录，避免多标签页同时回调 |
| `invalid_token` | 租户、audience、签名或系统时间不匹配 | 检查 `AAD_TENANT_ID` / `AAD_CLIENT_ID`，校准服务器时间 |
| `invalid_access_token` | Access Token 非 JWT、受众不符或未返回 | 确认包含 `User.Read` scope，检查 `AAD_ACCESS_TOKEN_AUDIENCE` |
| `permission_denied` | 未命中角色/组，或不在 `AAD_ALLOWED_GROUPS` | 分配应用角色或安全组，或调整默认角色 |
| `user_not_provisioned` | 关闭了自动开户且本地无映射 | 开启 `AAD_AUTO_PROVISION` 或预先建立用户映射 |
| 登录后立即 401 | 数据库被重置、会话记录丢失、容器重建 | 重新登录；检查 PostgreSQL 数据卷是否持久化、`PG*` 连接是否正常 |
| 回调后仍停留在登录页 | Cookie 未写入（HTTPS/SameSite/代理） | 检查 `AAD_COOKIE_SECURE`、`TRUST_PROXY` 与浏览器 Cookie 设置 |
| 退出后未跳转 Entra | 未配置登出回调 | 配置 `AAD_POST_LOGOUT_REDIRECT_URI` 并在门户登记 |
| 组权限不生效 | 组声明超限或未配置 groups claim | 改用应用角色，或检查 `_claim_names.groups` 告警 |

查看日志：

```bash
docker compose logs -f --tail=200 api | grep -i aad
```

日志不会输出 ID Token、Access Token 或客户端密钥。

---

## 7. 测试

### 7.1 自动化测试

```bash
# 令牌校验与角色映射单元测试
npm run test:aad

# HTTP 集成测试：本地模拟 OIDC 提供方，跑通登录、回调、兑换、登出与权限不足
npm run test:aad:integration
```

覆盖场景：

- 正常登录：有效 ID Token + Access Token 通过校验，身份与管理员角色映射正确；HTTP 集成测试进一步验证回调、会话创建与单点登出。
- 无效令牌：过期、受众错误、签名密钥错误、nonce 重放、Access Token 受众错误。
- 权限不足：不在允许组、默认角色为 `none`。
- 角色映射：应用角色与安全组分别映射为管理员 / 分析员。
- 组声明超限识别。

测试使用本地生成的 RSA 密钥与模拟 OIDC 端点，不依赖真实租户；生产校验逻辑与测试一致。

### 7.2 真实租户验收清单

1. 未分配角色的用户登录 → 默认获得 `analyst`（或按配置拒绝）。
2. 分配 `Aeyes.Admin` 的用户登录 → 右上角显示管理员，可执行写操作。
3. 从 `AAD_ALLOWED_GROUPS` 移除用户 → 再次登录返回 `permission_denied`。
4. 修改 `AAD_CLIENT_ID` 为错误值 → 登录返回 `invalid_token`。
5. 使用过期客户端密钥 → 登录返回 `token_exchange_failed`。
6. 已登录 Entra 的浏览器再次访问 → 直接回跳，无需输入密码（SSO）。
7. 点击退出 → 本地会话失效，其他标签页同步退出，Entra 会话被注销（SLO）。
