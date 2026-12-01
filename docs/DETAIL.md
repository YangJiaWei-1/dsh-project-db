# dsh-project-db 设计与接口说明

第一版实现依据 `DSH插件需求方案.md`（v0.2）与 `DSH插件代码框架实现文档.md`（v0.1）。

## 1. 目标与边界

| 范围 | 内容 |
| --- | --- |
| 项目数据库 | MySQL / PostgreSQL；连接管理、加密导入导出、项目级只读授权、结构浏览、预览、只读 SQL、结果导出、结构快照与 AI 详解文档（分析文档）、6 个对话工具 |
| 代码拉取 | Git 仓库地址校验、父目录/子目录选择、最终路径预览、clone 进度与取消、最近任务 |
| 代码分析 | 项目内代码文件夹 + 需求文件双输入；产物根固定 `<代码文件夹>/代码分析/<需求名>-<时间戳>/`；首次提示词生成结构分析与模块骨架，模块提示词逐个子功能生成 `接口分析.md`；清单/目录双轨发现子功能并派生状态；7 个 HTTP 接口，详见 [CODE_ANALYSIS.md](CODE_ANALYSIS.md) |
| 飞书文档 | 通过本机 `lark-cli` 读取普通文档（整篇/大纲/小节/块区间/关键词）、浏览多维表格（表/字段/视图/记录，大表落盘），关键词检索；独立的「文档授权」写闸门、按修订号乐观锁的文档写入与一键还原、多维表格写前快照反写；面板第三个页签与 7 个只读对话工具 |
| 明确不做 | 写库/DDL/写事务/脚本/搬运；Git push/commit/自动冲突/自动运行代码；仿制旧右侧栏；飞书富文本编辑器、外发分享权限变更、双向同步、额外 OAuth scope、离线全文索引、阻止用户在飞书客户端直接编辑 |

P1 项（已有仓库更新、最近仓库、远端分支列表、宿主打开目录；飞书收藏分组、批量读、写前差异预览、按项目归集、评论读写）未实现，界面与接口预留了扩展位置。

## 2. 安装与生命周期

- bundle 清单：`dsh.bundle.patch = ./cordis.patch.yml`，`cordis.patch.yml` 仅插入 `id: project-db / name: dsh-project-db`。
- 客户端声明：`dsh.client = { platform: 'web', immediately: true, inject: ['@deepseek-ai/dsh-client-ui-layout', '@deepseek-ai/dsh-client-ui-sidebar'] }`。
- 宿主入口 `index.js` 只导出 `name`、`inject = ['webServer','sessions','tools','connection']`、`apply(ctx, config)`；**没有 default export**（避免 loader 丢失 named inject）。
- HTTP 前缀路由在 `apply` 内通过 `ctx.effect(() => ctx.webServer.register({ kind:'prefix', path:'/api/dsh-project-db/v1', handler }) ?? (()=>{}))` 注册。
- 停用时依次：停止 clone 任务与子进程、清空结果缓存、关闭全部数据库连接池（`ctx.effect(() => async () => ...)`）。

数据目录：`config.dataDir` > `DSH_PROJECT_DB_DIR` > `<DSH_HOME>/project-db` > `~/.dsh/project-db`。

| 文件 | 用途 | 权限 |
| --- | --- | --- |
| `connections.json` | 连接配置（不含口令） | 0600 |
| `secrets.json` / `secrets.key` | AES-256-GCM 密文与 32 字节密钥 | 0600 |
| `grants.json` | (connectionId → projectKeys) 只读授权 | 0600 |
| `query-history.json` | 每项目最近 SQL 历史（最多 50 条） | 0600 |
| `feishu-settings.json` | 飞书开关、首次读取确认、整篇覆盖开关、密级阈值、`cliPath` | 0600 |
| `feishu-grants.json` | (docKey → level) 文档写授权池（含完整 token，仅供服务端使用） | 0600 |
| `feishu-docs.json` / `feishu-recent.json` | 文档元数据缓存与最近使用（界面只显示 token 后 6 位） | 0600 |
| `feishu-rollbacks.json` | 回滚凭据（文档修订号、多维表格快照路径） | 0600 |
| `feishu-artifacts/` | 多维表格记录落盘、写前快照、写临时内容文件（目录 0700） | 0700 |
| `audit.jsonl` | 审计流水（滚动到 `.1`，单文件上限 5 MiB） | 0600 |

目录以 0700 创建；所有写入使用临时文件 + rename 的原子替换。

## 3. 安全模型

1. **项目上下文只信宿主**：`ProjectContextResolver` 默认从 `ctx.sessions.get(sessionId).header.cwd`（兼容 `session.cwd`）取项目路径；面板可用 `x-dsh-project-path`（URL 编码）改选项目，但宿主要求该路径**精确等于当前会话目录或 `workspaceRegistry.list()` 里的某个工作区项目**（大小写/尾分隔符规范化后比较），其余一律 `PROJECT_NOT_ALLOWED`（403，记 `http.denied` 审计）。模型或 HTTP body 自报的路径从不参与项目识别。HTTP 请求用 `x-dsh-session-id`（或 `?sessionId=`）标识会话。
2. **只读授权**：`AuthorizationService.requireGrant(connectionId, projectKey)` 在每次结构/预览/查询/导出/工具调用前执行；授权是 (connectionId, projectKey) 二元组，撤销即时生效（无长缓存）。
3. **SQL 静态只读校验**：`assertReadonlySql` 用状态机切分语句（字符串、注释、反引号、PostgreSQL dollar-quote），逐条检查首关键字与禁词；**整批预检，任一条非只读则一条都不执行**，返回 `READONLY_VIOLATION` 与违规语句序号。拒绝：写/DDL/事务/授权语句、`SELECT ... FOR UPDATE|FOR SHARE|LOCK IN SHARE MODE`、MySQL `/*!` 可执行注释与 `INTO OUTFILE/DUMPFILE/@`、PostgreSQL `SELECT ... INTO`、系统函数（`pg_read_file`、`lo_import`、`dblink`、`load_file` 等）。
4. **会话级只读**：MySQL 每条连接先 `SET SESSION TRANSACTION READ ONLY`（失败回退 `tx_read_only=1`），PostgreSQL 设置 `default_transaction_read_only=on` + `statement_timeout`；连接池由插件独占，配置 `multipleStatements:false`。
5. **口令与日志**：口令只在服务端解密使用；错误统一经 `mapDriverError` 分类并抹除 URL userinfo / `password=`；审计不写口令、SQL 文本或结果数据。
6. **飞书不使用自有 OpenAPI 客户端**：插件不接触用户 token、不保存登录态，全部读写委托给本机 `lark-cli` 子进程（登录、token 刷新与 scope 由 CLI 自己负责），命令以 `shell:false` 的 argv 数组执行，不做字符串拼接。
7. **读闸门与写闸门分离**：首次读取某文档需用户确认（按 projectKey + docKey 记录，可全局关闭确认）；写入额外要求该文档在「文档授权」中为**可写**级别，并在每次写请求里显式确认；未授权/只读/未确认一律拒绝并记审计（`FEISHU_GRANT_REQUIRED` / `FEISHU_CONFIRM_REQUIRED` 等），撤销后下一次请求立即失效（授权每次请求重读文件，无内存缓存）。
8. **审计脱敏**：飞书记录动作、文档类型、标题（截 80 字）、token 后 6 位、结果、拒绝原因、耗时，绝不记录完整 token、正文、记录内容或快照内容。
9. **密级阈值 best-effort**：`lark-cli` 没有“按文档读取密级标签”的命令，插件只能校验本租户标签列表；读不到时按设置 `labelUnknownPolicy`（默认 allow）放行并在界面与审计标注 unknown，绝不再调用未授权的 OpenAPI。

## 4. HTTP API

统一前缀 `/api/dsh-project-db/v1`，响应 `{ ok: true, ... }` 或 `{ ok: false, error: { code, message, category, details? } }`；前缀路由在入口处调用 `ctx.connection?.requestRejection(req)`，非 0 时直接返回 401/403。

| Method | Path | 说明 |
| --- | --- | --- |
| GET | `/context` | 当前项目与连接列表（含 `hasPassword`、`granted`） |
| GET | `/projects` | 可选项目列表（`workspaceRegistry.list()`）：`projects[{title,path,workspaceId,current}]` 与 `current{path,key,hasProject,sessionPath,source,workspaceId}`；传 `x-dsh-project-path` 时 `current` 即所选项目 |
| GET | `/connections` | 同上（连接列表） |
| POST | `/connections` | 新建连接（口令单独加密） |
| PUT | `/connections/:id` | 更新；`password` 省略表示保留原口令 |
| DELETE | `/connections/:id` | 仅删除本地配置、口令与授权，不触碰数据库 |
| POST | `/connections/test` | 草稿连接测试（不必先保存） |
| POST | `/connections/:id/test` | 已保存连接测试，可覆盖口令 |
| POST | `/connections/batch-test` | 批量测试（可选 `ids`，并发 3） |
| POST | `/connections/export` | 口令加密导出（scrypt + AES-256-GCM） |
| POST | `/connections/import` | 导入并返回 success/skipped/failed 摘要；不覆盖、不自动授权 |
| POST | `/grants` | 为当前项目授予连接只读权限 |
| DELETE | `/grants/:connectionId` | 撤销当前项目的只读权限 |
| POST | `/metadata/list` | `level = databases/schemas/tables/columns`（省略时自动推断） |
| POST | `/metadata/preview` | 分页预览，`pageSize` 夹取到 1–50 |
| POST | `/query` | 只读 SQL（可多语句，上限 20 条 / 128 KiB） |
| GET | `/query/history?limit=` | 当前项目 SQL 历史 |
| DELETE | `/query/history` | 清空当前项目历史 |
| POST | `/results/export` | 从已执行结果导出 CSV/JSON（不重跑 SQL） |
| POST | `/analysis/snapshot` | 生成整库结构快照（表/字段/索引/外键）并可写入项目内 Markdown；`write: false` 只预览；只做结构 introspect，不采样行数据 |
| POST | `/analysis/folders` | 列出项目内的子文件夹（面包屑选择器用；拒绝符号链接与项目外路径，跳过 `node_modules`/`dist`/隐藏目录，单层最多 300 项） |
| POST | `/analysis/prepare` | 在所选文件夹写结构快照，并返回详解文档的任务卡（`taskCard`）与目标路径（`detailPath`）；**不启动任何代理** |
| POST | `/analysis/check` | 报告详解文档是否已落盘：`exists`/`bytes`/前 4,000 字符 `preview`/`refused`/`snapshotExists`/`checkedAt`（文件夹用与写盘相同的校验） |
| GET | `/git/capability?refresh=1` | 检测本机 git 与版本 |
| POST | `/git/preview` | 校验 URL、父目录并计算最终路径 |
| POST | `/git/clone` | 启动异步 clone 任务 |
| GET | `/git/tasks?limit=` | 最近 clone 任务 |
| GET | `/git/tasks/:id` | 单任务进度/结果 |
| POST | `/git/tasks/:id/cancel` | 取消任务（SIGTERM，5 秒后 SIGKILL） |
| GET | `/feishu/state` | 能力探测、设置、授权、最近使用、回滚凭据、最近飞书审计（无项目时只返回能力与设置） |
| POST | `/feishu/capability` | 强制重新探测 `lark-cli`（`{ force: true }`） |
| POST | `/feishu/settings` | 更新飞书设置（`{ patch }` 白名单 7 个字段） |
| GET | `/feishu/grants` | 当前项目的文档授权列表（不含完整 token） |
| POST | `/feishu/grants` | `{ input }` 或 `{ docKey }` + `level = read|write`，授予或升级授权 |
| POST | `/feishu/grants/remove` | `{ docKey }`，撤销授权（下一请求生效） |
| POST | `/feishu/inspect` | `{ input }` 解析链接/裸 token：类型、标题、真实 token、wiki 解包 |
| POST | `/feishu/search` | `{ query, pageSize?, pageToken?, docTypes? }` 关键词检索（≤30 字符、单页 ≤20） |
| POST | `/feishu/read` | `{ input|docKey, scope, detail?, format?, keyword?, startBlockId?, endBlockId?, revisionId?, confirm? }` 读取普通文档 |
| POST | `/feishu/read/confirm` | 为某文档记录“首次读取已确认” |
| GET/POST | `/feishu/doc/history` | 列出文档历史版本（可一键还原的 `historyVersionId`） |
| POST | `/feishu/write` | 普通文档写（`command` + `expectedRevisionId`；必须 `confirm:true`） |
| POST | `/feishu/doc/revert` | 按回滚凭据把文档还原到写入前修订 |
| POST | `/feishu/base/tables` / `/base/fields` / `/base/views` / `/base/records` | 多维表格结构、视图与记录（记录落盘 + 内联前 N 条） |
| POST | `/feishu/base/write` | `operation = create|update|delete|fieldCreate|fieldUpdate`（必须 `confirm:true`，写前取快照） |
| POST | `/feishu/base/rollback` | 按快照反向补丁修复多维表格 |
| GET | `/feishu/audit` | 最近飞书审计条目（前缀 `feishu.`） |

### 结构快照（分析文档）

`POST /analysis/snapshot` 与 `project_db_snapshot` 共用 `AnalysisService.snapshot()`：取一次已授权连接，调用适配器 `describeSchema()`（MySQL 4 条 `information_schema` 查询，PostgreSQL 4 条 `pg_catalog` 查询），渲染 Markdown 并可选写盘。

- 快照文件含两个标记区间：`<!-- dsh-project-db:snapshot:BEGIN/END -->` 是机器生成区（重生成时整体替换），`<!-- dsh-project-db:semantics:BEGIN/END -->` 是人工/agent 补的业务语义区（重生成时保留）。区间外的文字同样保留；文件存在却没有标记时返回 `CONFLICT`，不覆盖手工文档。
- 结构指纹 `sha256:<hex>` 只覆盖引擎/库/schema/表名/字段名与类型/可空/主键/索引/外键，忽略行数估算与生成时间，可用来判断「结构是否变了」。
- 路径必须相对项目目录（拒绝绝对路径、盘符、`..`、Windows 非法字符），逐段 lstat 拒绝符号链接；默认 `docs/db/<engine>-<slug>.md`。写入走临时文件 + rename，单文件上限 16 MiB。**默认导出全部表，没有用户可见的表数上限**；`max_tables` 只是可选的前 N 张（给 agent 分页用），内部 2,000 张表的安全上限仅在异常大的库上才会触发截断（文件里会注明）。
- 响应与工具结果都不含完整 Markdown（HTTP 预览前 4,000 字符、工具 2,000 字符），只回路径、表数、指纹与任务卡。

### 详解文档（AI 分析）

结构快照是机器生成的「有什么」，详解文档是业务语义的「为什么」。后者由对话里的 agent 写，面板只负责把活儿派出去：

1. 在「分析文档」里选好文件夹，点 **「生成快照并发送到新对话」**：`POST /analysis/prepare` 先把结构快照写到该文件夹（同上，机器生成、可反复重生成），再返回一份任务卡。
2. 面板 `sessions.create({ workspaceId })` **建一个普通工作区会话**（`workspaceId` 由 `workspaces.list` 快照按 `items[].sessionIds` 反查当前会话所属工作区，反查不到时用 `recentWorkspaceId` 兜底；`recentWorkspaceId` 是 `navigation.ts:579` 的忠实镜像），再用 `sessions.using(id, { source: 'workspaceOperation' }, ref => ref.binding.session.prompt([{ type: 'text', text: taskCard }], 'queue'))` **把任务卡直接发进去**——和你在输入框按回车是同一条契约（`ISession.prompt(content, 'queue')`，见 `api-catalog.ts:681`），同时顺手 `session.rename('数据库详解 · <连接名>')` 让它一眼可认。**全程不调 `openSession`，不切换视图**：面板仍停在「分析文档」对话框上，你继续点「检查文件」或改别的连接都不会被打断；那个会话已经在侧栏的会话列表里，是个可看、可打断、可应答审批的普通对话。
   - 为什么不用 `uiWorkspace.startSession`：它固定走 `connectBlank` → `replaceMain(sessionId, …, 'reveal')`（`navigation.ts:338`），一定会把视图切到新对话；用户从插件面板跳走后要再进插件、再选连接，等于强迫二次操作。
   - 为什么不用 `uiWorkspace.connectWorkspace`：它只在 `sessions.ids` 里找 `summary.blank && summary.cwd === workspace.path` 的「New Session 原型行」复用（`navigation.ts:236-250`），会把任务卡塞进用户正准备手写的那个草稿。
   - `source` 标签跨版本会变（本机 ui-workspace 自己用的是 `workspaceOperation`），代码按 `workspaceOperation → controllerOperation → gateway` 顺序重试；发送被拒（`RemoteResult.ok !== true`）时退化为 `conversation.input.requestDraftInitialization(binding, { prompt, whenDraftExists: 'append' })` 预填草稿，面板给「打开该对话」，你按回车即可。
3. agent 按任务卡读快照，对每张表做小样本抽查（`project_db_preview` LIMIT 20、`project_db_query_readonly` 低基数列 `GROUP BY` 计数），再用 `project_db_analysis_doc_write` 写 `<engine>-<slug>-详解.md`（分节：概览 / Mermaid 关系图 / 表详解 / 关键流程 / 常用查询口径 / 数据质量 / 待确认清单）。
4. 跑完回到面板点 **「检查文件」**：`POST /analysis/check` 报告详解文档是否存在、字节数与前 4,000 字符预览；文件夹按与写盘相同的 `#resolveDir` 校验，符号链接与项目外路径直接拒绝。
5. 若宿主的客户端没有 `sessions` 服务（例如非 Web 端），面板不报错，改为展示可复制的任务卡，由用户自己新建对话粘贴，结果等价。发送成功或预填成功时，面板都给 **「打开该对话」** 按钮（`uiWorkspace.openSession(sessionId)`）——只在你点击时才跳转。
6. 保存文件夹只能从 `POST /analysis/folders` 列出的项目内真实目录中选择，面板不接受手填路径。

`@@DOC@@` 兜底、子代理 provider 探测与任务轮询在 0.1.13 起已移除：现在只有「宿主写快照」和「会话里的 agent 写文档」两条清晰职责。

## 5. 对话工具

所有工具与 UI 共用项目解析、授权、只读校验与审计。

| 工具名 | 参数 | 行为 |
| --- | --- | --- |
| `project_db_list_connections` | 无 | 列连接（脱敏）与当前项目授权状态；无项目上下文时返回 `hasProject:false` 与提示（不报错） |
| `project_db_schema` | `connection_id`, `database?`, `schema?`, `table?`, `search?` | 自动按层返回库/Schema/表/列 |
| `project_db_preview` | `connection_id`, `table`, `database?`, `schema?`, `order_by?`, `direction?`, `page?` | 单页 ≤50 行 |
| `project_db_query_readonly` | `connection_id`, `sql`, `database?`, `timeout_ms?` | 只读校验后执行；返回给模型时每条语句最多 100 行、整体 ≤120 KiB |
| `project_db_snapshot` | `connection_id`, `database?`, `schema?`, `path?`, `max_tables?`, `include_views?`, `write?` | 生成结构快照；`write: true` 写入项目目录并回路径与任务卡，结果只带 2,000 字符预览 |
| `project_db_analysis_doc_write` | `connection_id`, `path`, `content`, `mode?` | 写详解文档（`mode = write|append`）：路径限定项目内、拒绝覆盖结构快照、总大小 ≤4 MiB、记审计；供面板打开的对话 agent 与人工补写使用 |
| `project_git_check` | 无 | git 可用性与版本 |
| `project_git_clone` | `url`, `parent_dir`, `repo_name?`, `branch?` | 启动 clone 任务并立即返回任务对象 |
| `project_feishu_status` | 无 | `lark-cli` 路径/版本/登录身份/缺失 scope 与当前项目设置（无项目时也可用） |
| `project_feishu_resolve` | `doc` | 解析链接或 docKey，返回类型、标题、token 后 6 位、wiki 解包 |
| `project_feishu_search` | `query`, `page_size?`, `page_token?`, `doc_types?` | 关键词检索（≤30 字符，单页 ≤20）；缺 `search:docs:read` 时返回可读的权限错误 |
| `project_feishu_doc_read` | `doc`, `scope?`, `detail?`, `format?`, `keyword?`, `start_block_id?`, `end_block_id?`, `confirm?` | 读普通文档：full / outline / section / range / keyword |
| `project_feishu_doc_history` | `doc`, `page_size?`, `page_token?` | 列文档历史版本 |
| `project_feishu_base_tables` | `doc` | 列多维表格的数据表 |
| `project_feishu_base_records` | `doc`, `table_id`, `view_id?`, `field_names?`, `filter?`, `sort?`, `offset?`, `limit?`, `confirm?` | 查记录：内联前 ≤200 条，全量落盘 |
| `project_code_tree` | `path?`, `depth?`, `max_entries?` | 列项目目录结构（只读，不含文件内容）：相对项目根、默认两层、默认 300 条、跳过 node_modules/dist/.git 等与符号链接 |
| `project_code_read` | `path`, `max_bytes?` | 读一个文本源码文件（只读）：限项目内、拒符号链接与依赖目录、默认 64 KiB（上限 256 KiB，超出标记 truncated）、二进制拒绝 |

写工具**故意不注册**：写入只能由用户在面板中勾选确认后执行。

工具结果均为 `{ text, isError }`，`text` 是 JSON 字符串。

## 6. 限额与错误

| 限额 | 值 |
| --- | --- |
| 预览单页 | 50 行 |
| 查询结果 | 2,000 行 / 4 MiB（超出截断） |
| 单次 SQL | 20 条语句 / 128 KiB |
| 查询超时 | 默认 30 s（可传 `timeout_ms`，1–30 s） |
| 导出 | 前 2,000 行，内容上限 32 MiB |
| 结构快照 | 默认全部表（安全上限 2,000 张表）；单文件 ≤16 MiB |
| 详解文档 | 单次写入 ≤1 MiB（同 HTTP 请求体），累计 ≤4 MiB |
| 文件夹选择器 | 单层最多 300 个子目录，跳过 `node_modules`/`dist`/隐藏目录与符号链接 |
| 代码树 / 读文件 | 树默认 300 条（上限 1,000）、深度 0–4；读文件默认 64 KiB，硬上限 256 KiB |
| HTTP 请求体 | 1 MiB |
| 历史 / 审计 | 50 条 / 5 MiB 滚动 |
| clone | 并发 2，超时 15 min，日志尾部 80 行 |
| 飞书命令超时 | 普通 30 s，长任务（fetch/record-list 落盘）90 s |
| 飞书输出上限 | 8 MiB stdout/stderr；文档正文内联 400,000 字符（超出截断并提示） |
| 飞书检索 | 关键词 ≤30 个 Unicode 码点；单页 1–20（默认 15） |
| 飞书记录 | 内联 ≤200 条；单页 ≤2,000 条；批量写 ≤200 条/次 |
| 飞书快照 / 落盘 | 单次快照 ≤5,000 条；落盘文件上限 32 MiB |
| 飞书回滚 / 审计 / 最近 | 回滚凭据 50 条；审计列表 100 条；最近文档 30 条 |

主要错误码：`INVALID_INPUT`、`INVALID_CONFIG`、`UNAUTHORIZED`、`FORBIDDEN`、`NO_PROJECT_CONTEXT`、`NOT_FOUND`、`CONFLICT`、`PATH_NOT_ALLOWED`、`PATH_NOT_EMPTY`、`DRIVER_MISSING`、`DB_CONNECT_FAILED`、`DB_AUTH_FAILED`、`DB_CERT_FAILED`、`DB_PERMISSION_DENIED`、`DB_TIMEOUT`、`DB_NETWORK`、`DB_ERROR`、`READONLY_VIOLATION`、`QUERY_LIMIT_EXCEEDED`、`EXPORT_LIMIT_EXCEEDED`、`ANALYSIS_LIMIT_EXCEEDED`、`UNSUPPORTED`、`GIT_MISSING`、`GIT_URL_INVALID`、`GIT_CLONE_FAILED`、`GIT_CANCELLED`、`CLONE_BUSY`、`DATA_CORRUPT`、`BUSY`、`INTERNAL`。

飞书错误码：`FEISHU_CLI_MISSING`（503，附安装/登录指引）、`FEISHU_CLI_FAILED`（502）、`FEISHU_OUTPUT_INVALID`（502）、`FEISHU_AUTH_REQUIRED`（401）、`FEISHU_SCOPE_MISSING`（403，含 `details.scope`）、`FEISHU_UNSUPPORTED`（400，类型不支持）、`FEISHU_CONFIRM_REQUIRED`（409，`details.kind = read-confirm|write-confirm`）、`FEISHU_GRANT_REQUIRED`（403）、`FEISHU_READ_DISABLED` / `FEISHU_WRITE_DISABLED`（403）、`FEISHU_REVISION_CONFLICT`（409，含期望/当前修订号）、`FEISHU_SECURE_LABEL_DENIED`（403）、`FEISHU_FIELD_TYPE_MISMATCH`（400，含未知字段/选项）、`FEISHU_SNAPSHOT_TOO_LARGE` / `FEISHU_ARTIFACT_TOO_LARGE`（413）、`FEISHU_ROLLBACK_UNAVAILABLE`（409）、`FEISHU_TIMEOUT`（504）。

`category` 用于界面配色与提示：network / authentication / certificate / permission / timeout / readonly / path / git / not_found / conflict / limit / cancelled / config / internal。

## 7. 代码拉取策略

- 支持 `https://`、`http://`（提示不安全）、`ssh://`、`git://`、`git@host:path`；拒绝本地路径、`file://`、`ext::` 与包含 `..` 的路径。
- HTTPS 地址带用户名/Token 时直接拒绝（不保存 Token）；Git 凭据复用系统 credential helper / SSH key，并设置 `GIT_TERMINAL_PROMPT=0`、`GCM_INTERACTIVE=Never`，不关闭 TLS/SSH 主机校验。
- 父目录必须存在且可写；子目录名保留中文与空格，拒绝路径分隔符与 Windows 非法字符；目标已存在且非空时返回 `PATH_NOT_EMPTY`（含 `.git` 时提示已是仓库），空目录允许 clone。
- 执行前展示最终绝对路径；clone 失败或取消**不删除**残留目录，只在任务中给出 `residualPath` 与说明。

## 8. 飞书文档读写与回滚语义

执行路径统一为：面板/工具 → 项目上下文（`session.header.cwd`）→ 飞书设置与授权闸门 → 单文档串行队列 → `lark-cli` 子进程 → 输出解析（取最后一个完整 JSON；错误信封从 stderr 解析）→ 审计。所有外部调用按 `docKey`（多维表格再加 `#tableId`）串行，避免同文档并发写。

**读取（FS-01/FS-02）**

| 读法 | `scope` | 说明 |
| --- | --- | --- |
| 整篇 | `full` | 返回 XML（默认）/Markdown 正文 + 大纲 + 修订号 |
| 大纲 | `outline` | 只返回标题层级，可 `maxDepth` 限制 |
| 按小节 | `section` | `keyword` 传标题关键词，返回 `<fragment><excerpt ...>` |
| 按块 | `range` | `startBlockId` / `endBlockId`（`-1` 为文末） |
| 关键词 | `keyword` | `keyword` 可 `a|b`，`contextBefore/After` 控制上下文 |

- wiki 链接先 `drive +inspect` 解包成真实对象（`wiki_node.obj_type/obj_token`），再按 docx/bitable 分流；不支持的资源类型返回 `FEISHU_UNSUPPORTED` 而不是猜测。
- 分流之后两侧都有类型闸门：文档接口（`/feishu/read`、`/feishu/write`、`/feishu/doc/history`）拿到多维表格 token 直接返回带可操作提示的 `FEISHU_UNSUPPORTED`，不会把 base token 送进 `docs` 子命令（否则只会得到 CLI 的 `Unsupported document type 'bitable'. Only docx is supported.` 原始错误）；`/feishu/base/*` 拿到文档 token 同理。面板解析链接后按类型自动切到对应子页，不匹配时在顶部给「去多维表格 / 去文档读取」的提示。
- 多维表格记录固定 `--format ndjson --output <artifact>` 落盘：面板/工具只内联前 200 条，其余给落盘路径、`recordCount`、`hasMore` 与 `nextOffset`；大表不会灌满上下文。
- 检索只能关键词（`drive +search`），**没有全量枚举接口**，界面不提供文档树；`query` 超 30 字符本地拒绝（服务端也只报错不截断），缺 `search:docs:read` 时把 CLI 的 `missing_scope` 翻译成可读的 403 提示，不自动申请 scope。

**写入（FS-04/FS-05/FS-06）**

| 命令 | 需要的参数 | 风险 |
| --- | --- | --- |
| `append` | `content` | 低 |
| `str_replace` | `pattern` + `content` | 低 |
| `block_replace` | `blockId` 或 `startBlockId/endBlockId` + `content` | 中 |
| `block_insert_after` | `blockId` + `content` | 低 |
| `block_copy_insert_after` | `blockId` + `srcBlockIds` | 中 |
| `block_move_after` | `blockId` + `srcBlockIds` | 中（必确认） |
| `block_delete` | `blockId` 或 `startBlockId/endBlockId` | 高（必确认） |
| `overwrite` | `content`（整篇） | 高，默认关闭，需设置开启 + 显式确认 |

- 写入前用一次 `outline` 小读取取当前 `revisionId`，与用户传入的 `expectedRevisionId` 不一致时返回 `FEISHU_REVISION_CONFLICT`（含期望/当前修订号），提示重新读取；本插件从不静默重试写命令。
- 内容通过临时文件（`feishu-artifacts/write-*.xml|md`，0600）以 `@file` 传给 CLI（子进程 runner 不喂 stdin），写后删除临时文件。
- 写入返回 `success|partial_success|failed`；非成功按 `FEISHU_CLI_FAILED` 报错并附 warnings。写后所有块 ID 视为变化，面板提示重新读取验证。
- 每次非预演的成功写都登记回滚凭据（写入前修订号 + 写入后修订号 + 命令），「写入与回滚」页可一键还原：按修订号翻页 `+history-list` 找 `historyVersionId` 后 `+history-revert`；找不到时给 `FEISHU_ROLLBACK_UNAVAILABLE` 并提示用历史版本手动回滚。

**多维表格写入与反向补丁（FS-07 不对称性）**

- 写前用 `+field-list` 建立字段索引，按字段类型转换值：文本/电话/链接需字符串（链接须 http(s)）；数字类转 Number；单选/多选按 `property.options` 名称校验（未知选项报 `FEISHU_FIELD_TYPE_MISMATCH` 并列出可选值）；日期接受 `YYYY-MM-DD HH:mm`/ISO/毫秒时间戳；复选框布尔；人员/群/关联转 `[{id}]`；地理位置 `{lng,lat}`；`null` 清空；公式、查找引用、附件、创建/修改时间等系统字段拒绝写入。
- `create` 登记新建记录 ID → 回滚时批量删除；`update`/`delete` 先 `+record-get` 取快照（`feishu-artifacts/snapshot-*.json`）→ 回滚时按快照反向补丁（仅可写字段，跳过并报告系统字段）；`fieldUpdate` 保存完整旧定义后 PUT 回去；`fieldCreate` 只能人工删除字段，回滚时明确返回不可自动回滚。
- 多维表格没有服务端一键回滚接口：不承诺还原到“某个时间点”，只保证“一次写入可按快照反写”。

**设置项（默认值）**：`enabled: true`、`requireReadConfirm: true`、`allowOverwrite: false`、`secureLabelEnabled: false`、`secureLabelMaxLevel: 0`、`labelUnknownPolicy: 'allow'`、`cliPath: ''`（留空自动探测；填了必须存在）。

## 9. 客户端

- `client.js` 必须单文件：`window.__ModuleLoader__.load({ id:'dsh-project-db', factory })`，id 等于包名。受此约束，内部按 `api / helpers / primitives / database / git / feishu / registration` 分区，样式统一 `.pdb-` 前缀并注入一次。
- 主面板五个页签：「数据库」「代码拉取」「代码分析」「飞书文档」「助手」，不新增左侧导航入口（仍是同一个 `sidebar.panellist` 项）。
- 「助手」页签是本插件内的对话入口：不走宿主对话区，不改 `conversation.*` 槽位。Host 侧 `AssistantService` 用 `agents.create({ sessionId: 随机 uuid, meta:{ origin:'subagent' }, agentOptions })` 借宿主 agent 跑一轮，再用 agent 作用域的 `tools.restrict({ allow })` 把工具收紧到本插件的只读工具（白名单从 `tools.definitions()` 动态推导：`project_db_list_connections` / `schema` / `preview` / `query_readonly`、`project_git_check`、`project_feishu_*`、`project_code_tree` / `project_code_read`），因此不具备写文件、执行命令、联网检索能力。历史只存在于 Host 内存：切页签用隐藏式常驻组件保住组件状态，重开面板则按 host 会话复用同一个助手（`open` 无 `assistantId` 时按会话查找），因此**不落盘但也不会因切页签/切面板丢失**；点「新对话」清空，闲置 2 小时、插件停用或 DSH 退出时回收。HTTP 走 `/assistant/open|state|send|stop|reset|close`，前端在 `status === 'running'` 时每 800 ms 轮询状态。
- 「飞书文档」页签四区域：能力卡（CLI 版本/登录身份/缺失 scope/不自动申请权限）、链接解析与关键词检索、文档授权列表（只读/可写/撤销）、内容预览与写操作区；子页签为 读取预览 / 多维表格 / 写入与回滚 / 设置与审计。预览正文用 `<pre>` 展示，大纲可点击跳转小节。
- 粘贴多维表格链接后按 URL 里的 `?table=` / `?view=` 预选数据表与视图并自动拉取首屏记录（切表、切视图也即时重查）；链接没带表参数时选第一张表并加载记录，不再需要先点「读取数据表」再点「查询记录」。
- 写操作必须勾选“我已确认”后才提交；删除块、移动块、整篇覆盖还要额外勾选风险确认；冲突时提示当前修订号并要求重新读取。
- 注册两个槽位：`main`（key = `dsh-project-db`）与 `sidebar.panellist`（id 相同、order 32、label 为标题）；`apply(ctx)` 优先 `ctx.get('slots')`，否则 `ctx.inject(['slots'])`，返回释放函数。
- 主面板从宿主 props 取 `sessionId`，所有请求带 `x-dsh-session-id`；目录选择用 `ctx.get('uiWorkspace')?.pickDirectory()`。
- 页头项目是下拉而非只读文本：首项「跟随当前会话」（不带头），其余项来自 `GET /projects`，选中后写入模块级 `apiProjectPath`，后续每个请求都带 URL 编码的 `x-dsh-project-path`（Windows 中文路径不是 Latin1，不能直接塞 HTTP 头）；切项目会让三个页签按 `project?.path` 重新拉取，`GitTab` 只在用户未手填时才替换父目录。
- 未授权时结构/预览/SQL 视图显示授权门；SQL 控制台支持选中执行、Ctrl+Enter、Ctrl+Space 补全、两种方言高亮与格式化、结果复制/CSV/JSON 导出。
- 视觉语言对齐 `dsh-mcp-connector`：`.pdb-root` 自带一套设计 token（`--pdb-brand` / `--pdb-page` / `--pdb-card` / `--pdb-line` / `--pdb-text*` / `--pdb-ok|warn|err` / `--pdb-radius` / `--pdb-shadow-*`），底色浅灰、内容白卡、强调色 indigo，**不直接消费 `--dsw-alias-*`**（宿主的 `brand-primary` 是近黑色，浅色主题下做不出层次）。页头分两层（品牌图标 + 标题/副标题 + 项目下拉 + 刷新；第二行分段 tabs + 右侧提示）；`.pdb-body` 内各页签根节点统一卡片化：`.pdb-body>.pdb-split`（数据库）、`.pdb-body>.pdb-pane`（代码拉取 / SQL 结果）、`.pdb-body>.pdb-feishu`（飞书，保持 row 布局）、`.pdb-ca`（代码分析，透明滚动容器）。CSS 源文件放在本地的 `.preview/new.css`（该目录为本地样式开发工作区，已 gitignore、不入库），改完用 `python .preview/splice.py` 拼回 `const CSS = \`…\`` 模板字符串再 `npm test`。

## 10. 测试

```bash
npm test     # node scripts/test.mjs（递归收集 test/ 下所有 *.test.js）
```

- `test/unit/`：只读 SQL 状态机、连接校验、导入导出信封、Git URL/路径策略、客户端纯函数（含 `startTaskCardConversation` 建正常会话 + `prompt(…, 'queue')` 直接发送且不触发任何导航、被拒时预填草稿、无会话服务时降级，以及点击才 `openSession`）与槽位注册、服务层（假 adapter 验证分页夹取、逐条停止、结果隔离、CSV 防公式注入）。
- `test/integration/http.test.js`：用 fake `ctx` + mock `req/res` 跑真实 HTTP 路由，覆盖连接 CRUD、口令不泄露、授权即时撤销、混合批次拒绝、导出导入、工具共享授权、连接栅栏与 404。
- `test/unit/analysis.test.js`：结构快照渲染/合并、指纹稳定性、标记区间保留、`CONFLICT` 拒覆盖、路径规范化与符号链接逃逸，以及文件夹枚举、`prepare`（写快照 + 返回任务卡 + 未授权拒绝）、`docStatus`（未生成/已生成/非文件/符号链接文件夹/文件夹不存在）、`writeDoc` 追加/拒快照/越界。
- `test/unit/feishu.test.js`：`test/fixtures/fake-lark-cli.js` 桩（版本、裸 JSON 登录态、成功/错误信封、ndjson 落盘与 manifest）驱动，覆盖 JSON 容错解析、链接解析、能力探测、wiki 解包、五种读法、首次读取确认、设置开关、检索 30 字符与缺 scope、写授权 + 逐次确认、修订冲突、整篇覆盖开关、文档一键还原、多维表格落盘/分页、类型校验、快照反写、字段创建不可自动回滚、状态接口不泄露 token，以及一条真实 HTTP 路由的端到端链路。
- 全部 124 个用例不依赖真实数据库、飞书账号或网络。
- 真实飞书联调（2026-11，lark-cli 1.0.100，用户身份）：wiki 链接解包、整篇读取、首次读取确认、缺 scope 报错、关键词检索、多维表格字段/视图/记录落盘分页已跑通；追加写入 + 一键还原在临时文档上闭环验证（rev3→4→5，正文回到写入前，二次还原被拒），临时文档随后删除。
- 真实公网调用偶发 `net/http: TLS handshake timeout`，插件按 FEISHU_TIMEOUT / FEISHU_CLI_FAILED 返回可读错误，不重试以免重复写入。

## 11. 已知限制

- 导入只支持本插件导出的信封格式；旧格式缺少真实样本，未做兼容。
- 详解文档依赖宿主客户端服务 `sessions`（`sessions.create` + `sessions.using(...).session.prompt(…, 'queue')`）与 `workspaces.list` 快照：它建的是一个普通工作区会话并直接发送任务卡，**不切换视图**；`sessions.create` 之后该会话可能要在下一次列表刷新才出现（面板同时给出会话 ID）。发送被拒时退化为预填草稿，宿主连 `sessions` 都没有（如非 Web 端）时降级为展示可复制的任务卡。因为不跳转，若那一轮触发审批或提问，会话会停在等待状态，需要点「打开该对话」去应答——这是「不打断当前视图」的代价。分析质量与耗时取决于该会话所选模型，且会把小样本行内容发给模型（可先「仅预览结构」再决定是否生成）。
- 结构浏览的列补全只覆盖当前已加载的表；跨表智能补全属于后续版本。
- 查询结果为只读快照，分页排序在客户端完成；超大结果以 4 MiB / 2,000 行截断。
- Git 仅 clone，不提供 pull/fetch/push、分支列表与冲突处理。
- 飞书检索依赖 `search:docs:read` scope，当前登录账号未授予时只能读取已粘贴链接的文档；插件不会自动申请 scope，也不提供“全部文档”列表。
- 飞书密级：`lark-cli` 无按文档读取标签的命令，`secureLabelEnabled` 打开且读不到标签时按 `labelUnknownPolicy` 处理（默认放行并标注 unknown），不能作为严格安全边界。
- 多维表格字段创建无法自动回滚，需在飞书界面手动删除；多维表格只支持按写前快照反写单次写入，不支持任意时间点还原。
- 评论读写、收藏分组、批量读、写前差异预览属于 P1，未实现。
- 文档写后用块 ID 会全部变化，需要重新读取；插件不缓存正文，不做离线全文索引。