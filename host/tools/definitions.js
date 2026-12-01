/**
 * Model-facing tool definitions. Names are prefixed with `project_db_` so they
 * cannot collide with the existing DatabaseManager / db-tool tools.
 */

export const TOOL_NAMES = Object.freeze({
  listConnections: 'project_db_list_connections',
  schema: 'project_db_schema',
  preview: 'project_db_preview',
  queryReadonly: 'project_db_query_readonly',
  snapshot: 'project_db_snapshot',
  analysisDocWrite: 'project_db_analysis_doc_write',
  gitCheck: 'project_git_check',
  gitClone: 'project_git_clone',
  feishuStatus: 'project_feishu_status',
  feishuResolve: 'project_feishu_resolve',
  feishuSearch: 'project_feishu_search',
  feishuDocRead: 'project_feishu_doc_read',
  feishuDocHistory: 'project_feishu_doc_history',
  feishuBaseTables: 'project_feishu_base_tables',
  feishuBaseRecords: 'project_feishu_base_records',
  codeTree: 'project_code_tree',
  codeRead: 'project_code_read',
})

const string = (description) => ({ type: 'string', description })
const optionalString = (description) => ({ type: 'string', description })

export const TOOL_OUTPUT = Object.freeze({
  schema: {
    type: 'object',
    properties: {
      text: { type: 'string', description: 'JSON 结果文本' },
      isError: { type: 'boolean', description: 'true 表示操作被拒或失败' },
    },
    required: ['text'],
  },
  render: (_args, value) => [{ type: 'text', text: value.text }],
})

const CONNECTION_ID = string('连接 id，来自 project_db_list_connections')

export const DB_TOOL_DEFINITIONS = Object.freeze([
  {
    name: TOOL_NAMES.listConnections,
    timeoutMs: 15_000,
    description:
      '列出当前用户在本机保存的数据库连接（MySQL / PostgreSQL），并标明每个连接是否已授权给当前项目只读访问。不返回口令。需要浏览数据前先调用此工具获取 connection_id 和授权状态。',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: TOOL_NAMES.schema,
    timeoutMs: 30_000,
    description:
      '浏览已授权给当前项目的数据库结构：不传 database 列出库；PostgreSQL 传 database 不传 schema 列出 schema；传 database（MySQL）或 database+schema（PostgreSQL）列出表，可用 search 按表名过滤；再传 table 列出列。',
    parameters: {
      type: 'object',
      properties: {
        connection_id: CONNECTION_ID,
        database: optionalString('库名（可选；不传则列出所有库）'),
        schema: optionalString('PostgreSQL schema（可选，默认 public）'),
        table: optionalString('表名（可选；传入则返回列信息）'),
        search: optionalString('按表名模糊搜索（可选，最长 100 字符）'),
      },
      required: ['connection_id'],
    },
  },
  {
    name: TOOL_NAMES.preview,
    timeoutMs: 30_000,
    description:
      '分页预览已授权表的前 50 行（只读）。支持按某一列排序，返回列、行、总数与是否还有下一页。',
    parameters: {
      type: 'object',
      properties: {
        connection_id: CONNECTION_ID,
        table: string('表名'),
        database: optionalString('库名（可选，默认连接配置中的库）'),
        schema: optionalString('PostgreSQL schema（可选，默认 public）'),
        order_by: optionalString('排序列名（可选）'),
        direction: { type: 'string', enum: ['asc', 'desc'], description: '排序方向，默认 asc' },
        page: { type: 'number', description: '页码，从 1 开始，默认 1' },
      },
      required: ['connection_id', 'table'],
    },
  },
  {
    name: TOOL_NAMES.queryReadonly,
    timeoutMs: 60_000,
    description:
      '在已授权连接上执行只读 SQL（SELECT / WITH / SHOW / EXPLAIN 等）。多语句按顺序执行，任一语句非只读则整批拒绝；单次最多 20 条、128 KiB，结果最多 2000 行 / 4 MiB。可用于回答数据问题，但不能修改数据。',
    parameters: {
      type: 'object',
      properties: {
        connection_id: CONNECTION_ID,
        sql: string('只读 SQL 文本，可包含多条以分号分隔的语句'),
        database: optionalString('目标库（可选）'),
        timeout_ms: { type: 'number', description: '单条语句超时（毫秒，1000–30000，默认 30000）' },
      },
      required: ['connection_id', 'sql'],
    },
  },
  {
    name: TOOL_NAMES.snapshot,
    timeoutMs: 60_000,
    description:
      '把已授权连接的结构导出成项目内的 Markdown 快照（表、字段、类型、可空、默认值、主键 / 索引、外键、注释、行数估算），写入项目目录（默认 docs/db/<engine>-<连接名>.md），返回相对路径、结构指纹与“补全业务语义”的任务说明。只读 information_schema / pg_catalog，不采样行数据；重新生成只替换 snapshot 区块，保留人工写的业务语义。适合在写分析代码或提需求前先确认表结构。',
    parameters: {
      type: 'object',
      properties: {
        connection_id: CONNECTION_ID,
        database: optionalString('目标库（可选，默认连接配置中的库）'),
        schema: optionalString('PostgreSQL schema（可选，默认 public）'),
        path: optionalString('输出路径（可选，项目内相对路径，默认 docs/db/<engine>-<连接名>.md）'),
        max_tables: { type: 'number', description: '可选：只导出前 N 张表（默认全部；单个文件最多 2000 张表）' },
        include_views: { type: 'boolean', description: '是否包含视图，默认 true' },
        write: { type: 'boolean', description: '是否写入文件（默认 true）；false 只返回文档预览，不落盘' },
      },
      required: ['connection_id'],
    },
  },
  {
    name: TOOL_NAMES.analysisDocWrite,
    timeoutMs: 30_000,
    description:
      '把数据库详细分析文档（Markdown）写入项目目录内的指定路径。只允许项目内的 .md 文件，不能覆盖机器生成的结构快照区块；单次内容上限 1 MiB，文档较大时用 mode=append 分段追加。写入会进入审计。',
    parameters: {
      type: 'object',
      properties: {
        connection_id: CONNECTION_ID,
        path: string('相对项目根目录的输出路径，例如 docs/db/mysql-app-详解.md'),
        content: string('Markdown 正文'),
        mode: { type: 'string', enum: ['write', 'append'], description: 'write 覆盖（默认），append 追加到已有文档末尾' },
      },
      required: ['connection_id', 'path', 'content'],
    },
  },
])

export const GIT_TOOL_DEFINITIONS = Object.freeze([
  {
    name: TOOL_NAMES.gitCheck,
    timeoutMs: 15_000,
    description: '检查本机是否安装了 git，并返回版本。克隆前可先调用。',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: TOOL_NAMES.gitClone,
    timeoutMs: 60_000,
    description:
      '把 HTTPS 或 SSH 仓库克隆到指定父目录。仅允许创建新目录或空目录，不覆盖非空目录、绝不删除文件。任务异步执行，返回 task_id；请让用户在“代码拉取”面板查看进度。Git 认证复用系统 credential helper / SSH Key，本插件不保存凭据。',
    parameters: {
      type: 'object',
      properties: {
        url: string('HTTPS 或 SSH 仓库地址，不能包含账号/令牌'),
        parent_dir: string('已存在的可写父目录绝对路径'),
        repo_name: optionalString('仓库子目录名（可选，默认取仓库名）'),
        branch: optionalString('分支名（可选，默认远端默认分支）'),
      },
      required: ['url', 'parent_dir'],
    },
  },
])

const DOC_REFERENCE = optionalString('飞书文档链接（docx / 旧版 doc / wiki / base）或已读取过的 docKey')

export const FEISHU_TOOL_DEFINITIONS = Object.freeze([
  {
    name: TOOL_NAMES.feishuStatus,
    timeoutMs: 20_000,
    description:
      '检查本机 lark-cli 是否可用、当前飞书账号是否已登录，并列出当前项目的文档授权。写入类工具默认不注册：飞书写操作只能由用户在面板「飞书文档」页确认后进行。',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: TOOL_NAMES.feishuResolve,
    timeoutMs: 30_000,
    description:
      '解析飞书链接：返回文档类型、标题、真实 token（界面只显示后 6 位）以及知识库（wiki）解包后的目标对象。读取正文或表格前先用它确认链接目标。',
    parameters: {
      type: 'object',
      properties: {
        url: string('飞书文档链接，或纯 token（此时必须同时提供 doc_type）'),
        doc_type: { type: 'string', enum: ['docx', 'doc', 'bitable', 'wiki'], description: '纯 token 时的文档类型' },
      },
      required: ['url'],
    },
  },
  {
    name: TOOL_NAMES.feishuSearch,
    timeoutMs: 40_000,
    description:
      '按关键词检索飞书云文档（Search v2）。关键词最多 30 个字符，单页最多 20 条；不承诺枚举全部文档。当前账号缺少 search:docs:read 权限时返回可读的失败原因。',
    parameters: {
      type: 'object',
      properties: {
        query: string('检索关键词，最多 30 个字符'),
        page_size: { type: 'number', description: '单页条数 1–20（默认 15）' },
        page_token: optionalString('翻页 token'),
      },
      required: ['query'],
    },
  },
  {
    name: TOOL_NAMES.feishuDocRead,
    timeoutMs: 90_000,
    description:
      '读取飞书普通文档正文，支持整篇、大纲、按标题小节、按块区间、按关键词五种读法；返回服务端修订号（写操作用它做乐观锁）。首次读取某个文档需要用户在面板确认（confirm=true 表示用户已确认）。',
    parameters: {
      type: 'object',
      properties: {
        doc: DOC_REFERENCE,
        scope: { type: 'string', enum: ['full', 'outline', 'section', 'range', 'keyword'], description: '读取方式，默认 full' },
        detail: { type: 'string', enum: ['simple', 'with-ids', 'full'], description: '块 ID 详细程度' },
        format: { type: 'string', enum: ['xml', 'markdown'], description: '返回格式，默认 xml' },
        keyword: optionalString('scope=section 时的标题关键词，或 scope=keyword 时的关键词'),
        start_block_id: optionalString('scope=range 的起始块 ID'),
        end_block_id: optionalString('scope=range 的结束块 ID（默认 -1 表示文档末尾）'),
        confirm: { type: 'boolean', description: '用户已确认首次读取该文档（仅当用户明确同意时传 true）' },
      },
      required: ['doc'],
    },
  },
  {
    name: TOOL_NAMES.feishuDocHistory,
    timeoutMs: 40_000,
    description: '列出飞书文档的服务端历史版本（revision_id / history_version_id / 编辑时间），用于人工选择回滚点。',
    parameters: {
      type: 'object',
      properties: {
        doc: DOC_REFERENCE,
        page_size: { type: 'number', description: '每页 1–20（默认 20）' },
        page_token: optionalString('翻页 token'),
      },
      required: ['doc'],
    },
  },
  {
    name: TOOL_NAMES.feishuBaseTables,
    timeoutMs: 40_000,
    description: '列出一个飞书多维表格（bitable）中的数据表，返回 table_id 与名称。',
    parameters: {
      type: 'object',
      properties: { doc: DOC_REFERENCE, confirm: { type: 'boolean', description: '用户已确认首次读取该文档' } },
      required: ['doc'],
    },
  },
  {
    name: TOOL_NAMES.feishuBaseRecords,
    timeoutMs: 90_000,
    description:
      '查询多维表格记录：支持分页、排序、字段投影与条件筛选。大表会把完整结果写入宿主侧 ndjson 文件（界面可见路径），只在对话里返回首页记录，避免灌满上下文。',
    parameters: {
      type: 'object',
      properties: {
        doc: DOC_REFERENCE,
        table_id: string('数据表 id，来自 project_feishu_base_tables'),
        view_id: optionalString('视图 id（可选）'),
        field_names: { type: 'array', items: { type: 'string' }, description: '字段投影（可选）' },
        filter: { type: 'object', description: '筛选条件（飞书 filter 结构，可选）' },
        sort: { type: 'array', items: { type: 'object' }, description: '排序条件，例如 [{field:"Updated", desc:true}]' },
        offset: { type: 'number', description: '偏移，默认 0' },
        limit: { type: 'number', description: '本次最多读取记录数（≤2000，默认 200）' },
        confirm: { type: 'boolean', description: '用户已确认首次读取该文档' },
      },
      required: ['doc', 'table_id'],
    },
  },
])

export const CODE_TOOL_DEFINITIONS = Object.freeze([
  {
    name: TOOL_NAMES.codeTree,
    timeoutMs: 20_000,
    description:
      '列出当前项目里的代码目录结构（只读，不返回文件内容）。路径相对项目根目录，可逐层下钻；默认往下两层，单次最多几百条，自动跳过 node_modules/.git/dist 等依赖与产物目录。看某个文件的内容用 project_code_read。',
    parameters: {
      type: 'object',
      properties: {
        path: optionalString('相对项目根目录的目录路径；留空表示项目根目录'),
        depth: { type: 'number', description: '往下遍历的层数，0–4，默认 2' },
        max_entries: { type: 'number', description: '本次最多返回的条目数，默认 300，上限 1000' },
      },
    },
  },
  {
    name: TOOL_NAMES.codeRead,
    timeoutMs: 20_000,
    description:
      '读取当前项目里一个文本源码文件的内容（只读）。路径相对项目根目录，必须位于项目内、不能穿越符号链接、不能在 node_modules 等依赖目录里；默认最多读 64 KiB，超出会截断并标记 truncated。二进制文件会被拒绝。',
    parameters: {
      type: 'object',
      properties: {
        path: string('相对项目根目录的文件路径，例如 src/index.js'),
        max_bytes: { type: 'number', description: '最多读取字节数，默认 65536，上限 262144' },
      },
      required: ['path'],
    },
  },
])