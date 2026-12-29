# Aeyes for DeepSeek Harness

DSH Web 左侧栏直接提供 **总览、资产清单、资产拓扑、资产扫描、漏洞扫描** 五个入口。云账号位于总览，资产详情归入资产清单。跨页面跳转会同步切换左侧栏选中项，并保留目标路径及查询条件。

五个面板随 DSH 切换浅色和深色主题，并根据面板宽度调整布局。点击标题区的放大镜可跨页面搜索资产，点击「更多操作」可查看探测范围或恢复初始资产数据。

插件沿用 DSH 的浏览器会话，通过 Node.js 内置 SQLite 保存业务数据。无需单独启动数据库或 Aeyes 服务。

## FOFA 凭证

在 DSH Web 选择 **插件（Plugins）→ dsh-plugin-aeyes**，在「FOFA 凭证」中填写账号邮箱和 API Key，点击「保存凭证」。邮箱和密钥作为一条记录保存在 DSH 凭证库中，仅宿主所有者能管理。插件不会把密钥存入业务数据库或回传给页面。

- 保存后新请求使用新凭证，无需重启。「已配置」仅表示本地已保存，保存时不会请求 FOFA 验证账号。
- 更换凭证时需要重新输入完整密钥。点击「清除凭证」并确认后会删除 DSH 中的记录。
- 如果 DSH 进程已有完整的环境变量凭证，插件会在未保存或清除凭证后使用它们。页面会标明来源。清除插件凭证不会修改环境变量。

## DSH 原生工具

插件向 DSH 注册以下只读工具，可在 DSH 对话中由模型直接调用。工具与面板共用同一个 SQLite 数据库，首次调用时也会惰性初始化数据文件，不会修改数据。

| 工具 | 作用 |
| --- | --- |
| `aeyes_list_assets` | 按关键词、类型、云厂商、风险等级、运行状态或负责人查询资产清单 |
| `aeyes_get_asset` | 按资产 ID 获取完整资产信息 |
| `aeyes_list_relations` | 查询资产拓扑关联关系，可按资产 ID 或关系类型过滤 |
| `aeyes_overview` | 获取资产与关联关系总数及类型、云厂商、风险等级、状态分布 |
| `aeyes_list_audit` | 查询最近的操作审计记录，可按操作类型过滤 |

## 从源码构建

使用 Node.js 24 或以上版本，在仓库根目录执行以下命令。

```sh
npm ci
npm test
npm run pack:dsh
```

`npm test` 会检查类型、构建插件并使用临时 SQLite 文件运行测试。`npm run pack:dsh` 将安装包输出到仓库根目录。只需构建时运行 `npm run build`。

## 安装

需要 Node.js 24 或以上、`dsh` 和 `pnpm`。

从发布包安装时，在安装包所在目录执行以下命令。

```sh
dsh plugin --profile web add "$PWD/dsh-plugin-aeyes-1.4.0.tgz"
```

从源码开发时，在 Aeyes 仓库根目录执行以下命令。链接安装需要保留仓库目录及其依赖。

```sh
npm ci
npm run build:dsh
dsh plugin --profile web add "$PWD/dsh"
```

## 源码目录

| 目录 | 内容 |
| --- | --- |
| [dsh/](dsh/) | DSH 插件清单、入口、宿主认证、SQLite、主题、构建和测试 |
| [src/](src/) | 五个面板、资产详情、组件、图标和数据类型 |
| [server/](server/) | 插件内部的业务路由、存储和业务逻辑 |

`dsh/lib/` 和安装包均由构建命令生成。源码链接安装需要保留 `node_modules/` 和 `dsh/lib/`，安装压缩包后可独立使用。

## 启动与数据

安装后只需启动 DSH Web。

```sh
dsh web
```

首次以 DSH 所有者身份访问面板时，插件自动创建 `~/.dsh/aeyes/aeyes.sqlite` 并初始化演示数据。后续启动沿用同一个文件，清空资产后也不会自动填回。遗留的运行中任务会标记为中断。

- 设置了 `DSH_HOME` 时，默认文件位于 `$DSH_HOME/aeyes/aeyes.sqlite`。可选环境变量 `AEYES_SQLITE_PATH` 可指定其他本地文件，建议使用绝对路径。运行 DSH 的用户需要目录和文件的读写权限。
- 备份时先关闭 DSH，再复制整个数据目录，包含可能存在的 `-wal` 和 `-shm` 文件。卸载或升级插件会保留数据。
- 若需同时移除 FOFA 凭证，请在卸载前先在插件详情页清除。

## 权限与会话

DSH 宿主在 `/aeyes/api` 校验每个请求，仅允许有效的 `owner` 身份访问，包括修改、删除和重置。默认 DSH 所有者身份不提供个人姓名，审计中的操作人记为 `DSH owner`。共用一个宿主所有者身份的操作无法按个人区分。插件只使用宿主会话。

遇到 401 时请重新打开已授权的 DSH Web 入口。403 表示当前身份或请求来源被拒绝。503 时请根据提示检查 DSH 凭证库或 SQLite 文件的访问权限。修改环境变量后需重启 DSH。

## 开发和卸载

- `npm run build:dsh` 对 TypeScript 源码做类型检查并生成 `dsh/lib`。宿主通过 Cordis 注册受保护路由，客户端通过 `sidebar.panellist` 与 `main` 插槽挂载 React 面板。面板复用宿主 React，使用内存路由和 Shadow DOM 隔离导航与样式。
- `npm run test:dsh` 使用临时 SQLite 文件与模拟凭证库验证导航、原生工具、身份边界、凭证管理、审计、并发事务和重启持久化。
- `npm run pack:dsh` 在仓库根目录生成可安装的压缩包。
- `dsh web --dump-config` 可确认 `dsh-plugin-aeyes` 已加载到配置。执行 `dsh plugin --profile web remove dsh-plugin-aeyes` 并重启 DSH 即可卸载，数据库会保留。

参考 [DeepSeek Harness 插件打包与安装](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/publish.zh.md)。
