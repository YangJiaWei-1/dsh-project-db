# dsh-project-db

DSH（DeepSeek Harness）插件，实现「项目数据库」「代码拉取」「代码分析」「飞书文档」四个能力：

- **项目数据库**：MySQL / PostgreSQL 连接的增删改查、口令加密导入导出、**项目级只读授权**、库/Schema/表/列浏览、分页预览、只读 SQL 控制台、结果导出，以及 6 个对话工具（列表/结构/预览/只读查询/结构快照/详解文档写入）；「分析文档」按钮先在项目内文件夹生成整库 Markdown 结构快照（`<engine>-<slug>.md`，带结构指纹与可反复重生成的结构区间），然后打开一个新对话并预填任务卡，由那个会话里的 agent 读快照、抽查小样本，写出旁边的 `<engine>-<slug>-详解.md` 业务详解文档，供后续写分析代码、提需求时引用。
- **代码拉取**：校验仓库地址（GitHub / GitLab / 自建 / 标准 Git，HTTPS / SSH）、选择宿主可写父目录、预览最终路径、`git clone` 进度与取消、最近任务与残留目录提示。
- **代码分析**：在项目内选择代码文件夹与需求文件，由新对话 agent 生成 `<代码文件夹>/代码分析/<需求名>-<时间戳>/`：`00-代码结构分析.md`、`manifest.json`、`功能模块/业务功能模块|特殊功能模块/<子功能>/00-功能综述.md`。面板读取清单（损坏/缺失时回退目录扫描）列出子功能，逐个生成「接口分析」提示词并送入新对话，产物写在对应子功能目录的 `接口分析.md`；重复提交会提示覆盖已有文件。状态按接口文件、综述文件与会话回写实时派生，不轮询。
- **飞书文档**：通过本机 `lark-cli` 读取普通文档（整篇 / 大纲 / 小节 / 块区间 / 关键词）、wiki 链接自动解包、多维表格结构与记录浏览（粘贴带 `?table=` / `?view=` 的多维表格链接会直接加载该表首屏记录，大表落盘分页续读）、关键词检索；独立的「文档授权」写闸门、按修订号乐观锁的文档写入与一键还原、多维表格写前快照反写，以及 7 个只读对话工具。写工具默认不注册，写入只能在面板确认后执行。

刻意**不提供**写库、DDL、脚本执行、Git push/commit 能力；数据库访问必须先在当前项目授予只读权限。飞书写入必须单独授予「可写」并逐次确认，且不做富文本编辑、外发分享权限变更、双向同步或额外 OAuth scope。

## 安装

1. 获取并安装安装包，三选一：
   - **从 Release 下载（推荐）**：打开 <https://github.com/YangJiaWei-1/dsh-project-db/releases/latest>，下载 `dsh-project-db-<版本>.tgz`，在 DSH「插件管理」里以**本地 bundle / 本地包**方式安装。
   - **手动写 profile（等效）**：把 tgz 放到本机一个固定绝对路径，在 DSH profile 的 `package.json` 里加 `dependencies["dsh-project-db"] = "file:<绝对路径>.tgz"`，并在 `dsh.profile.bundles` 追加 `"dsh-project-db"`，然后在 profile 目录执行 `pnpm install`（装前先备份 `package.json`）。
   - **直接用目录（开发调试）**：把整个 `dsh-project-db/` 目录放进 profile 的插件位置。

   注意：tgz **不含** `node_modules`，`mysql2` / `pg` 需要在宿主 profile 内可解析（见下一条）。
2. 确认宿主 profile 内可解析 `mysql2` 与 `pg`（插件按需动态加载，缺失时返回 `DRIVER_MISSING` 而不是启动失败）。
3. 使用飞书文档需要本机安装并登录 `lark-cli`：`npm install -g @larksuite/cli`，然后 `lark-cli auth login`；插件只调用 CLI，不保存飞书 token，也不自动申请 scope（缺少 `search:docs:read` 时检索会给出可读提示）。
4. 重启 DSH（或重新加载插件）；左侧导航出现「项目数据库 / 代码拉取」入口，主面板内有「数据库」「代码拉取」「代码分析」「飞书文档」「助手」五个页签。

插件自带 `cordis.patch.yml`，只插入一行宿主插件记录，不修改其他插件；连接配置、口令、授权与审计全部存放在宿主侧数据目录（默认 `<DSH_HOME>/project-db`，可用 `DSH_PROJECT_DB_DIR` 覆盖），不会写入 profile 配置文件。

## 安全模型

- 口令以 AES-256-GCM 加密保存在 `secrets.json`，密钥 `secrets.key` 权限 0600，界面只返回脱敏字段。
- 项目上下文默认取当前会话的工作目录；面板页头是「项目」下拉，选项来自宿主 `workspaceRegistry`（用户的工作区项目），选中的路径会随每个请求以 `x-dsh-project-path` 发出。宿主只接受**精确等于会话目录或某个工作区项目**的路径（规范化后比较），其余返回 403 `PROJECT_NOT_ALLOWED` 并记拒绝审计；模型或请求体自报的路径不参与项目识别。授权按项目隔离，切项目即换一套授权。
- 每个数据操作都要通过「连接 + 当前项目」的只读授权；撤销后下一次请求立即失效。
- 只读是三层保障：未授权拒绝 → 插件 SQL 静态校验（整批预检，任一条非只读则全部不执行）→ 数据库会话级只读（MySQL `SET SESSION TRANSACTION READ ONLY`，PostgreSQL `default_transaction_read_only=on`）。
- 审计只记录项目、连接、动作、结果、拒绝原因与耗时，不记录明文口令、SQL 文本或结果数据。
- 飞书审计只记录文档类型、标题、token 后 6 位、动作、结果、拒绝原因与耗时；首次读取需确认，未授权/只读文档一律拒绝写入。
- 结构快照只写项目目录内（默认 `docs/db/`）：逐段 lstat 拒绝符号链接与目录逃逸，只替换 `snapshot` 标记区间，没有标记的手工文件直接 `CONFLICT` 拒绝覆盖。保存文件夹由宿主列出项目内的真实子目录供选择，面板不接受手填路径。
- 代码分析的代码文件夹与需求文件都必须位于当前项目内（realpath + 逐段 lstat，拒绝符号链接与 `..`/绝对路径）；产物固定写在 `<代码文件夹>/代码分析/`，同样逐段校验，路径逃逸返回 `PATH_ESCAPE`。需求文件支持 `.md/.txt/.docx/.pdf`（`.doc` 拒绝），代码扫描跳过 `.git/node_modules/dist/build` 等目录并设文件数/深度/1.5 秒上限；清单条目路径必须落在产物根内。
- 详解文档由面板新开的对话 agent 通过 `project_db_analysis_doc_write` 写入，同样限定项目目录、拒绝覆盖结构快照、单文件 4 MiB 上限并记审计；面板先 `sessions.create({ workspaceId })` 建一个**普通工作区会话**，再用 `sessions.using(..., { source: 'workspaceOperation' })` + `ISession.prompt(content, 'queue')` **直接把任务卡发进去**，并把它重命名成「数据库详解 · <连接名>」——全程**不切换视图**，面板留在原处，会话已经出现在侧栏里，你想跟进时点「打开该对话」即可（`uiWorkspace.openSession`）。发送被拒时退化为预填草稿；宿主连 `sessions` 都没有时降级为「只写快照 + 给一张可复制的任务卡」，不会假装成功。不跳转的代价是：若那一轮触发审批或提问，会话会停在等待状态，需要点「打开该对话」去应答。

## 开发

```bash
npm test          # node scripts/test.mjs（174 个用例，不依赖真实数据库、飞书账号或网络）
npm run release   # 自增 patch 版本 → 跑测试 → npm pack → 装进桌面 profile → 提示重启 DSH
```

发版脚本 `scripts/release.mjs`：同版本号重装时 npm 会沿用 package-lock 里的旧 integrity 而装回缓存旧包，脚本会同步改写 lock 的 resolved/integrity、先删旧目录再安装，并在结束后校验安装版本的版本号与关键文件，顺带清掉历史 tgz。

目录：`host/` 为宿主侧分层实现（config / context / audit / database / git / code-analysis / feishu / http / tools），`client.js` 为 Web 面板单文件实现（受 `window.__ModuleLoader__` 单文件加载约束），`test/fixtures/fake-lark-cli.js` 是测试用 CLI 桩，`docs/USAGE.md` 为面向使用者的操作手册，`docs/DETAIL.md` 为完整设计与接口说明，`docs/CODE_ANALYSIS.md` 为代码分析功能的接口与目录契约。

使用操作手册见 [docs/USAGE.md](docs/USAGE.md)，完整设计与接口说明见 [docs/DETAIL.md](docs/DETAIL.md)。