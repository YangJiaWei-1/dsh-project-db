/**
 * Structural analysis snapshot of one database / schema.
 *
 * What this is: a pure-introspection Markdown document (tables, columns, types,
 * nullability, defaults, keys, indexes, foreign keys, comments, row estimates)
 * that a coding agent can read before writing queries or requirements.
 *
 * What this is NOT: this service never samples rows and never calls a model.
 * Business semantics (why a table exists, enum meanings, canonical joins) are
 * written by a human or an agent into the `semantics` region of the same file;
 * that region is preserved verbatim when the snapshot is regenerated.
 *
 * The deep-dive document (`<engine>-<slug>-详解.md`) is written by the agent in
 * the conversation the panel opens: this service only prepares that task card,
 * reports whether the file exists yet, and offers the atomic writer tool.
 *
 * Safety: the only writes are Markdown files inside the session project
 * directory. Symlinked directories and files are refused, so a write can never
 * escape the project. The path comes from the panel body, the project root
 * comes from the host session header.
 */

import fs from 'node:fs/promises'
import path from 'node:path'

import { ACTIONS, ENGINE_LABELS, LIMITS } from '../constants.js'
import { AppError } from '../errors.js'
import { clampInt, isInside, nowIso, sanitizeFilename, sha256 } from '../utils.js'

export const SNAPSHOT_BEGIN = '<!-- dsh-project-db:snapshot:BEGIN -->'
export const SNAPSHOT_END = '<!-- dsh-project-db:snapshot:END -->'
export const SEMANTICS_BEGIN = '<!-- dsh-project-db:semantics:BEGIN -->'
export const SEMANTICS_END = '<!-- dsh-project-db:semantics:END -->'

const DEFAULT_DIR = 'docs/db'

/** Folders hidden from the panel's folder picker (dependencies, VCS, builds). */
const SKIPPED_FOLDERS = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  'coverage',
])

/* ============================== rendering helpers ============================== */

function cell(value, max = 240) {
  const text = value === null || value === undefined || value === '' ? '-' : String(value)
  return text.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').slice(0, max)
}

function code(value) {
  return `\`${String(value ?? '').replace(/`/g, "'")}\``
}

function formatNumber(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '-'
  return value.toLocaleString('en-US')
}

function byName(left, right) {
  const a = String(left?.name ?? '')
  const b = String(right?.name ?? '')
  return a < b ? -1 : a > b ? 1 : 0
}

/* ============================== fingerprint ============================== */

/**
 * Canonical structure, deliberately excluding row estimates and timestamps:
 * the fingerprint answers "did the schema shape change?", not "does it look
 * different today?".
 */
export function canonicalStructure({ engine, database, schema, tables }) {
  return {
    engine: String(engine || ''),
    database: String(database || ''),
    schema: String(schema || ''),
    tables: (tables || [])
      .map((table) => ({
        name: table.name,
        type: table.type || 'table',
        comment: table.comment || '',
        columns: (table.columns || []).map((column) => [
          column.name,
          column.dataType || '',
          Boolean(column.nullable),
          column.key || '',
          String(column.defaultValue ?? ''),
          column.comment || '',
        ]),
        indexes: (table.indexes || [])
          .map((index) => [index.name, Boolean(index.unique), Boolean(index.primary), (index.columns || []).join(',')])
          .sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : String(a[0]) > String(b[0]) ? 1 : 0)),
        relations: (table.relations || [])
          .map((relation) => [relation.name, (relation.columns || []).join(','), relation.refTable || '', (relation.refColumns || []).join(',')])
          .sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : String(a[0]) > String(b[0]) ? 1 : 0)),
      }))
      .sort(byName),
  }
}

export function buildStructureFingerprint(structure) {
  return `sha256:${sha256(JSON.stringify(canonicalStructure(structure)))}`
}

/* ============================== markdown ============================== */

function semanticsScaffold() {
  return [
    '## 业务语义（人工 / agent 维护）',
    '',
    '<!-- 快照区块之外的文字都会被保留：重新生成只会替换 snapshot 区块。 -->',
    '',
    SEMANTICS_BEGIN,
    '<!--',
    '  按表填写：这张表为什么存在、关键字段的口径与枚举、与其他表的业务关系、',
    '  典型查询口径、已知坑（软删除 / 多租户 / 冗余字段）。',
    '  建议每张表一个 "### 表名" 小节；留空也可以，结构部分能独立使用。',
    '-->',
    SEMANTICS_END,
    '',
  ].join('\n')
}

function tableBlock(table) {
  const lines = []
  const heading = `${code(table.name)}`
  const meta = [table.type === 'view' ? '视图' : '表']
  if (typeof table.rowEstimate === 'number') meta.push(`估算行数 ${formatNumber(table.rowEstimate)}`)
  meta.push(`字段 ${table.columns.length}`)
  lines.push(`### ${heading}`, '')
  lines.push(`- 类型：${meta.join(' · ')}`)
  if (table.comment) lines.push(`- 注释：${table.comment.replace(/\r?\n/g, ' ')}`)

  const primary = table.columns.filter((column) => column.key === 'pk').map((column) => code(column.name))
  if (primary.length) lines.push(`- 主键：${primary.join('、')}`)

  if (table.indexes.length) {
    const parts = table.indexes
      .filter((index) => !index.primary)
      .map((index) => `${code(index.name)}（${[index.unique ? '唯一' : '普通', index.type].filter(Boolean).join('、')}）：${(index.columns || []).map(code).join('、') || '-'}`)
    if (parts.length) lines.push(`- 索引：${parts.join('；')}`)
  }

  if (table.relations.length) {
    const parts = table.relations.map(
      (relation) =>
        `${code(relation.name)}：(${(relation.columns || []).map(code).join('、')}) → ${code(
          `${relation.refSchema && relation.refSchema !== 'public' ? `${relation.refSchema}.` : ''}${relation.refTable}`,
        )}(${(relation.refColumns || []).map(code).join('、')})${relation.onDelete && String(relation.onDelete).toUpperCase() !== 'NO ACTION' ? ` 删除 ${relation.onDelete}` : ''}`,
    )
    lines.push(`- 外键：${parts.join('；')}`)
  }

  lines.push('', '| # | 字段 | 类型 | 可空 | 默认 | 键 | 注释 |', '| --- | --- | --- | --- | --- | --- | --- |')
  for (const [index, column] of table.columns.entries()) {
    lines.push(
      `| ${index + 1} | ${code(column.name)} | ${cell(column.dataType)} | ${column.nullable ? '是' : '否'} | ${cell(column.defaultValue)} | ${
        column.key === 'pk' ? 'PK' : column.key === 'unique' ? 'UQ' : '-'
      } | ${cell(column.comment)} |`,
    )
  }
  if (!table.columns.length) lines.push('| - | - | - | - | - | - | 无字段信息（可能无权限） |')
  lines.push('')
  return lines.join('\n')
}

/**
 * Render the machine-owned snapshot block (markers included).
 * Deterministic for a given structure + generatedAt, so tests and diffs are
 * meaningful.
 */
export function renderSnapshot({
  connectionName = '',
  engine = '',
  database = '',
  schema = '',
  generatedAt = nowIso(),
  fingerprint = '',
  tables = [],
  truncated = false,
  maxTables = LIMITS.analysisMaxTables,
  includeViews = true,
}) {
  const viewCount = tables.filter((table) => table.type === 'view').length
  const tableCount = tables.length - viewCount
  const target = engine === 'postgres' ? `${database}.${schema || 'public'}` : database
  const lines = []

  lines.push(SNAPSHOT_BEGIN)
  lines.push('<!-- 本区块由 dsh-project-db 自动生成，重新生成会整体覆盖；人工内容请写在下面的“业务语义”区块。 -->')
  lines.push(`# 数据库结构快照 · ${connectionName || target}`, '')
  lines.push('| 项 | 值 |', '| --- | --- |')
  lines.push(`| 生成时间 | ${generatedAt} |`)
  lines.push(`| 连接 | ${cell(connectionName)}（${ENGINE_LABELS[engine] || engine}） |`)
  lines.push(`| 目标 | ${code(target)} |`)
  lines.push(`| 规模 | ${tableCount} 张表${includeViews ? `，${viewCount} 个视图` : ''} |`)
  lines.push(`| 结构指纹 | ${code(fingerprint)} |`)
  lines.push('| 生成方式 | 只读 information_schema / pg_catalog，未采样任何行数据 |')
  lines.push('')
  lines.push('> 结构指纹只随表 / 字段 / 索引 / 外键变化；行数与时间不参与指纹，可作为“文档是否过期”的判断依据。')
  if (truncated) lines.push(`> 该库表数量超过单文件上限 ${maxTables}，本文件只包含前 ${tables.length} 个（按表名排序）；可用“最大表数”参数分批生成。`)
  lines.push('')

  lines.push('## 总览', '')
  lines.push('| 表 | 类型 | 估算行数 | 字段数 | 注释 |', '| --- | --- | --- | --- | --- |')
  for (const table of tables) {
    lines.push(
      `| ${code(table.name)} | ${table.type === 'view' ? '视图' : '表'} | ${formatNumber(table.rowEstimate)} | ${table.columns.length} | ${cell(table.comment)} |`,
    )
  }
  lines.push('')

  lines.push('## 表结构', '')
  for (const table of tables) lines.push(tableBlock(table))

  const text = lines.join('\n').replace(/\n{3,}/g, '\n\n')
  return `${text}\n${SNAPSHOT_END}\n`
}

/**
 * Replace the snapshot region of an existing document and keep everything else
 * (business semantics, notes, extra headings) untouched.
 *
 * @throws AppError CONFLICT when the file exists but was not produced by this
 *   service — silently rewriting a hand-written document would lose it.
 */
export function mergeSnapshot(existingText, snapshotText) {
  const existing = String(existingText || '')
  if (existing.trim() === '') return `${snapshotText}\n${semanticsScaffold()}`
  const begin = existing.indexOf(SNAPSHOT_BEGIN)
  const end = existing.indexOf(SNAPSHOT_END)
  if (begin < 0 || end < begin) {
    throw new AppError(
      'CONFLICT',
      '目标文件已存在，但不是本插件生成的快照（缺少 snapshot 标记），为避免覆盖手工内容已停止。请换一个输出路径，或先备份并移走原文件。',
    )
  }
  const before = existing.slice(0, begin)
  const after = existing.slice(end + SNAPSHOT_END.length)
  let merged = `${before}${snapshotText}${after}`
  if (!merged.includes(SEMANTICS_BEGIN)) merged = `${merged.replace(/\s+$/, '')}\n\n${semanticsScaffold()}`
  return merged.endsWith('\n') ? merged : `${merged}\n`
}

/* ============================== path policy ============================== */

export function defaultSnapshotPath(connection) {
  const engine = connection?.engine === 'postgres' ? 'postgres' : 'mysql'
  const slug = sanitizeFilename(connection?.name || 'db').toLowerCase().slice(0, 48) || 'db'
  return `${DEFAULT_DIR}/${engine}-${slug}.md`
}

/**
 * Normalize a panel-supplied output path into a project-relative POSIX path.
 * Absolute paths, drive letters, `..` segments and Windows-invalid characters
 * are rejected; a missing `.md` extension is added.
 */
export function normalizeSnapshotPath(input, fallback = `${DEFAULT_DIR}/db-snapshot.md`) {
  const raw = typeof input === 'string' ? input.trim() : ''
  const source = raw === '' ? fallback : raw
  if (source.length > 200) throw new AppError('INVALID_INPUT', '输出路径超过 200 个字符。')
  const forward = source.replace(/\\/g, '/')
  if (forward.includes('\u0000')) throw new AppError('PATH_NOT_ALLOWED', '输出路径包含非法字符。')
  if (path.posix.isAbsolute(forward) || /^[a-zA-Z]:/.test(forward) || forward.startsWith('//')) {
    throw new AppError('PATH_NOT_ALLOWED', '输出路径必须是项目目录内的相对路径。')
  }
  const parts = forward.split('/').filter((part) => part !== '' && part !== '.')
  if (!parts.length) throw new AppError('INVALID_INPUT', '输出路径不能为空。')
  if (parts.some((part) => part === '..')) throw new AppError('PATH_NOT_ALLOWED', '输出路径不能包含 “..”。')
  for (const part of parts) {
    if (/[\u0000-\u001f<>:"|?*]/.test(part)) throw new AppError('PATH_NOT_ALLOWED', '输出路径包含文件名不允许的字符。')
  }
  const last = parts[parts.length - 1]
  if (!/\.md$/i.test(last)) parts[parts.length - 1] = `${last}.md`
  return parts.join('/')
}

/**
 * Normalize a project-relative folder chosen in the panel. `''` means the
 * project root. Absolute paths, drive letters and `..` are rejected.
 */
export function normalizeFolderPath(input) {
  const raw = typeof input === 'string' ? input.trim() : ''
  if (raw === '' || raw === '.' || raw === './') return ''
  if (raw.length > 200) throw new AppError('INVALID_INPUT', '保存文件夹路径超过 200 个字符。')
  const forward = raw.replace(/\\/g, '/')
  if (forward.includes('\u0000')) throw new AppError('PATH_NOT_ALLOWED', '保存文件夹包含非法字符。')
  if (path.posix.isAbsolute(forward) || /^[a-zA-Z]:/.test(forward) || forward.startsWith('//')) {
    throw new AppError('PATH_NOT_ALLOWED', '保存文件夹必须是项目目录内的相对路径。')
  }
  const parts = forward.split('/').filter((part) => part !== '' && part !== '.')
  if (parts.some((part) => part === '..')) throw new AppError('PATH_NOT_ALLOWED', '保存文件夹不能包含 “..”。')
  for (const part of parts) {
    if (/[\u0000-\u001f<>:"|?*]/.test(part)) throw new AppError('PATH_NOT_ALLOWED', '保存文件夹包含文件名不允许的字符。')
  }
  return parts.join('/')
}

/** `<engine>-<slug>.md`: the machine-generated structure snapshot. */
export function snapshotFileName(connection) {
  return path.posix.basename(defaultSnapshotPath(connection))
}

/** `<engine>-<slug>-详解.md`: the human-readable document written by a subagent. */
export function detailFileName(connection) {
  return snapshotFileName(connection).replace(/\.md$/i, '') + '-详解.md'
}

/* ============================== task card ============================== */

export function buildTaskCard({
  relPath = '',
  connectionName = '',
  engine = '',
  database = '',
  schema = '',
  tableCount = 0,
  viewCount = 0,
  fingerprint = '',
  generatedAt = '',
}) {
  const target = engine === 'postgres' ? `${database}.${schema || 'public'}` : database
  return [
    `请补全项目内数据库快照的业务语义：${relPath}`,
    '',
    '背景：',
    `- 结构快照文件：${relPath}（相对项目根目录，已生成于 ${generatedAt}，结构指纹 ${fingerprint}）。`,
    `- 数据库：${ENGINE_LABELS[engine] || engine} / ${target} / 连接「${connectionName}」，共 ${tableCount} 张表${viewCount ? `、${viewCount} 个视图` : ''}。`,
    '- 快照只包含结构（表、字段、类型、默认值、索引、外键、注释、行数估算），没有业务含义。',
    '',
    '要求：',
    '1. 先完整读一遍该文件，把其中的表与字段当作权威结构，不要凭表名猜字段或编造列。',
    '2. 逐表判断业务用途：结合表名、表/字段注释、索引与外键指向、以及被引用的表。',
    '3. 需要确认字段口径时，用只读工具做小样本抽查（project_db_preview 每表 LIMIT 20 行，尽量不超过每表 3 次）；对疑似枚举/状态的低基数字段，用 project_db_query_readonly 做 GROUP BY 统计取值分布。不要扫全表、不要 SELECT *。',
    '4. 只修改文件里 ' + SEMANTICS_BEGIN + ' 与 ' + SEMANTICS_END + ' 之间的内容；snapshot 区块和其它任何文字都不要动（下次重新生成只保留 snapshot 区块之外的文字，但改动 snapshot 区块会让指纹对不上）。',
    '5. 每张表写清楚：为什么存在（业务对象）；关键字段口径（状态/类型/金额/时间/枚举的实际取值）；与其他表的业务关系（谁引用谁、一对多还是多对多）；典型查询口径；已知坑（软删除、多租户隔离字段、冗余/缓存字段、单位与币种）。',
    '6. 不确定的写成 “待确认”，并列出需要向谁确认；宁缺勿编。',
    '7. 完成后回复：补了哪些表、哪些字段仍待确认、以及你看到的快照指纹。',
  ].join('\n')
}

/* ============================== detail document prompt ============================== */

export function buildDetailPrompt({
  snapshotRelPath = '',
  snapshotAbsPath = '',
  detailRelPath = '',
  connectionId = '',
  connectionName = '',
  engine = '',
  database = '',
  schema = '',
  tableCount = 0,
  viewCount = 0,
  fingerprint = '',
}) {
  const target = engine === 'postgres' ? `${database}.${schema || 'public'}` : database
  return [
    `任务：为项目数据库生成“数据库详细文档”，并写入 ${detailRelPath}。`,
    '',
    '输入（已由宿主生成，不要改动）：',
    `- 结构快照（权威结构事实）：${snapshotRelPath}（相对项目根目录）；绝对路径 ${snapshotAbsPath}。`,
    `- 数据库：${ENGINE_LABELS[engine] || engine} / ${target} / 连接「${connectionName}」，共 ${tableCount} 张表${viewCount ? `、${viewCount} 个视图` : ''}。`,
    `- 连接 id：${connectionId}（供 project_db_preview / project_db_query_readonly 使用）。`,
    `- 结构指纹：${fingerprint}。`,
    '',
    '步骤：',
    '1. 先完整读取结构快照，把里面的表、字段、索引、外键当作权威结构；禁止凭表名臆造字段。',
    '2. 逐表判断业务用途：结合表名、表/字段注释、索引与外键指向、被引用表。',
    '3. 需要确认字段口径时做小样本抽查：project_db_preview（每表 LIMIT 20 行以内，尽量每表不超过 3 次）；对疑似枚举/状态字段用 project_db_query_readonly 做 GROUP BY 统计取值分布。不要全表扫描，不要 SELECT *。',
    '4. 把结论写成 Markdown 详细文档，用工具 project_db_analysis_doc_write 写入：',
    `   - connection_id: ${connectionId}`,
    `   - path: ${detailRelPath}（相对项目根目录）`,
    '   - content: 文档正文',
    "   - 文档较大时可分多次调用：第一次 mode=write，之后 mode=append 追加。",
    '   如果这个工具不可用（例如当前会话没有项目上下文），就用你的文件写入工具直接写绝对路径 ' +
      `${snapshotAbsPath.replace(/[^/\\]+$/, '')}${detailRelPath.split('/').pop()}；` +
      '不要只在回复里贴出文档正文，必须真正写入文件。',
    '5. 不要修改结构快照文件本身（它是机器生成、可反复 diff 的基线）。',
    '',
    '详细文档结构（用二级标题分节）：',
    '- 概览：这个库/模式服务于什么业务，包含几张表、几个视图，数据量级。',
    '- 表关系图：用 Mermaid erDiagram 或文字描述主外键关系。',
    '- 表详解：每张表一节，写清 业务对象（为什么存在）、关键字段口径（状态/类型/金额/时间/枚举的实际取值与单位）、与其他表的关系（谁引用谁、一对多/多对多）、典型查询口径、已知坑（软删除、多租户隔离字段、冗余/缓存字段、单位与币种）。',
    '- 关键业务流程：从这些表可以还原的核心流程（下单、结算、审批等），按数据流向写。',
    '- 常用查询口径：3–8 条后续写分析代码时最可能用到的统计口径描述。',
    '- 数据质量与注意事项：空值率高的字段、疑似冗余、命名不一致、需要人工确认的点。',
    '- 待确认清单：无法从数据判断的问题，写明要问谁。',
    '',
    '规则：不确定的写“待确认”，宁缺勿编；不要输出与数据库无关的建议；不要包含任何口令、连接串或密钥。',
    '完成后回复简短总结：写入了哪些小节、抽查了哪些表、还有哪些待确认项，以及你对 ${detailRelPath} 的一句话描述。',
  ].join('\n')
}

/* ============================== service ============================== */

export class AnalysisService {
  constructor({ store, auth, audit, manager, logger = null }) {
    this.store = store
    this.auth = auth
    this.audit = audit
    this.manager = manager
    this.logger = logger
  }

  /**
   * @param {string} connectionId
   * @param {object} input {database, schema, path, maxTables, includeViews, write}
   *   maxTables is optional narrowing only (an agent may ask for a first page);
   *   when omitted the whole schema is exported.
   * @param {{projectKey: string, projectPath: string}} projectContext
   */
  async snapshot(connectionId, input = {}, projectContext = {}) {
    const { connection } = this.auth.requireGrant(connectionId, projectContext.projectKey)
    const engine = connection.engine
    const database =
      typeof input.database === 'string' && input.database.trim() !== '' ? input.database.trim() : connection.database || ''
    const schema =
      engine === 'postgres' ? (typeof input.schema === 'string' && input.schema.trim() !== '' ? input.schema.trim() : 'public') : ''
    if (!database) throw new AppError('INVALID_INPUT', '缺少目标数据库，请先在连接里选择数据库。')
    const includeViews = input.includeViews !== false
    const maxTables = clampInt(input.maxTables, 1, LIMITS.analysisMaxTables, LIMITS.analysisMaxTables)
    const write = input.write !== false
    const relPath = normalizeSnapshotPath(input.path, defaultSnapshotPath(connection))

    return this.audit.track(
      {
        action: ACTIONS.analysisSnapshot,
        project: projectContext.projectPath,
        connectionId,
        connectionName: connection.name,
        details: { engine, database, schema, write, maxTables },
      },
      async () => {
        const adapter = await this.manager.get(connection, { database: database || undefined })
        if (typeof adapter.describeSchema !== 'function') {
          throw new AppError('UNSUPPORTED', '当前数据库引擎不支持生成结构快照。')
        }
        // describeSchema already reads the whole catalog, so maxTables saves no
        // query cost: it only bounds the size of the produced document.
        const described = await adapter.describeSchema({ database, schema })
        const allTables = Array.isArray(described.tables) ? described.tables : []
        const visible = includeViews ? allTables : allTables.filter((table) => table.type !== 'view')
        const selected = visible.slice(0, maxTables)
        const truncated = visible.length > selected.length
        if (!selected.length) {
          throw new AppError('NOT_FOUND', '该库 / 模式下没有可分析的表；请确认账号是否有 information_schema / pg_catalog 的读取权限。')
        }
        const tables = selected.map((table) => ({
          name: table.name,
          type: table.type === 'view' ? 'view' : 'table',
          comment: table.comment || '',
          rowEstimate: typeof table.rowEstimate === 'number' ? table.rowEstimate : null,
          columns: (described.columns && described.columns[table.name]) || [],
          indexes: (described.indexes && described.indexes[table.name]) || [],
          relations: (described.relations && described.relations[table.name]) || [],
        }))

        const generatedAt = nowIso()
        const fingerprint = buildStructureFingerprint({ engine, database, schema, tables })
        const viewCount = tables.filter((table) => table.type === 'view').length
        const markdown = renderSnapshot({
          connectionName: connection.name,
          engine,
          database,
          schema,
          generatedAt,
          fingerprint,
          tables,
          truncated,
          maxTables,
          includeViews,
        })

        const base = {
          engine,
          connectionId,
          connectionName: connection.name,
          database,
          schema,
          target: engine === 'postgres' ? `${database}.${schema || 'public'}` : database,
          generatedAt,
          fingerprint,
          tableCount: tables.length - viewCount,
          viewCount,
          truncated,
          maxTables,
          tables: tables.map((table) => ({
            name: table.name,
            type: table.type,
            columnCount: table.columns.length,
            rowEstimate: table.rowEstimate,
          })),
          path: relPath,
          includeViews,
        }
        const taskCard = buildTaskCard({
          relPath,
          connectionName: connection.name,
          engine,
          database,
          schema,
          tableCount: base.tableCount,
          viewCount,
          fingerprint,
          generatedAt,
        })

        if (!write) {
          return { ...base, written: false, bytes: Buffer.byteLength(markdown, 'utf8'), markdown, taskCard }
        }

        const target = await this.#prepareTarget(projectContext.projectPath, relPath)
        const existing = target.exists ? await fs.readFile(target.file, 'utf8') : ''
        const merged = mergeSnapshot(existing, markdown)
        const bytes = Buffer.byteLength(merged, 'utf8')
        if (bytes > LIMITS.analysisMaxFileBytes) {
          throw new AppError(
            'ANALYSIS_LIMIT_EXCEEDED',
            `快照约 ${Math.round(bytes / 1024)} KiB，超过 ${Math.round(LIMITS.analysisMaxFileBytes / 1024)} KiB 上限。请用“最大表数”参数分批生成，或按 schema 分开导出。`,
          )
        }
        const tmp = path.join(path.dirname(target.file), `.${path.basename(target.file)}.${process.pid}.tmp`)
        await fs.writeFile(tmp, merged, { encoding: 'utf8', mode: 0o644 })
        await fs.rename(tmp, target.file)
        const preserved = target.exists ? existing.includes(SEMANTICS_BEGIN) : false

        return {
          ...base,
          written: true,
          created: !target.exists,
          preservedSemantics: preserved,
          absPath: target.file,
          bytes,
          markdown: merged,
          taskCard,
        }
      },
    )
  }

  /**
   * List the project sub-folders a user may pick as the analysis output folder.
   * Only real directories inside the project are returned: symlinks, hidden
   * entries and dependency/build folders are skipped.
   */
  async listFolders(input = {}, projectContext = {}) {
    const relPath = normalizeFolderPath(input.path)
    if (!projectContext.projectPath) throw new AppError('NO_PROJECT_CONTEXT', '当前会话没有项目目录。')
    let root
    try {
      root = await fs.realpath(projectContext.projectPath)
    } catch {
      throw new AppError('NOT_FOUND', `项目目录不存在：${projectContext.projectPath}`)
    }
    const dir = await this.#resolveDir(root, relPath)
    const dirents = await fs.readdir(dir, { withFileTypes: true })
    const entries = []
    for (const dirent of dirents) {
      if (!dirent.isDirectory() || dirent.isSymbolicLink()) continue
      const name = dirent.name
      if (name.startsWith('.')) continue
      if (SKIPPED_FOLDERS.has(name.toLowerCase())) continue
      entries.push({ name, path: relPath ? `${relPath}/${name}` : name })
    }
    entries.sort((left, right) => left.name.localeCompare(right.name, 'zh-Hans-CN'))
    const limit = LIMITS.analysisFolderEntries
    const truncated = entries.length > limit
    const visible = truncated ? entries.slice(0, limit) : entries
    return {
      path: relPath,
      parent: relPath ? relPath.split('/').slice(0, -1).join('/') : null,
      projectName: path.basename(root),
      entries: visible,
      truncated,
    }
  }

  /**
   * Write the structure snapshot into the chosen project folder and return the
   * task card the panel prefills into a new conversation. The detail document is
   * produced by that conversation's agent; this service never starts a subagent.
   */
  async prepare(connectionId, input = {}, projectContext = {}) {
    const { connection } = this.auth.requireGrant(connectionId, projectContext.projectKey)
    if (!projectContext.projectPath) throw new AppError('NO_PROJECT_CONTEXT', '当前会话没有项目目录，无法写入分析文档。')
    const folder = normalizeFolderPath(input.folder)
    const snapshotPath = folder ? `${folder}/${snapshotFileName(connection)}` : snapshotFileName(connection)
    const detailPath = folder ? `${folder}/${detailFileName(connection)}` : detailFileName(connection)

    return this.audit.track(
      {
        action: ACTIONS.analysisPrepare,
        project: projectContext.projectPath,
        connectionId,
        connectionName: connection.name,
        details: { folder, snapshotPath, detailPath },
      },
      async () => {
        const snapshot = await this.snapshot(
          connectionId,
          {
            database: input.database,
            schema: input.schema,
            includeViews: input.includeViews,
            path: snapshotPath,
            write: true,
          },
          projectContext,
        )

        const prompt = buildDetailPrompt({
          snapshotRelPath: snapshot.path,
          snapshotAbsPath: snapshot.absPath || '',
          detailRelPath: detailPath,
          connectionId,
          connectionName: snapshot.connectionName,
          engine: snapshot.engine,
          database: snapshot.database,
          schema: snapshot.schema,
          tableCount: snapshot.tableCount,
          viewCount: snapshot.viewCount,
          fingerprint: snapshot.fingerprint,
        })

        return {
          folder,
          snapshotPath: snapshot.path,
          snapshotAbsPath: snapshot.absPath || '',
          detailPath,
          detailAbsPath: path.resolve(projectContext.projectPath, detailPath),
          connectionId,
          connectionName: snapshot.connectionName,
          engine: snapshot.engine,
          database: snapshot.database,
          schema: snapshot.schema,
          generatedAt: snapshot.generatedAt,
          fingerprint: snapshot.fingerprint,
          tableCount: snapshot.tableCount,
          viewCount: snapshot.viewCount,
          truncated: snapshot.truncated,
          maxTables: snapshot.maxTables,
          bytes: snapshot.bytes,
          created: snapshot.created,
          preservedSemantics: snapshot.preservedSemantics,
          /** Prompt the panel puts into a new conversation's draft. */
          taskCard: prompt,
        }
      },
    )
  }

  /**
   * Report whether the detail document exists yet: the panel's "检查文件"
   * action, which replaces polling a subagent.
   */
  async docStatus(input = {}, projectContext = {}) {
    const connectionId = typeof input.connectionId === 'string' ? input.connectionId : ''
    const { connection } = this.auth.requireGrant(connectionId, projectContext.projectKey)
    const folder = normalizeFolderPath(input.folder)
    const snapshotPath = folder ? `${folder}/${snapshotFileName(connection)}` : snapshotFileName(connection)
    const detailPath = folder ? `${folder}/${detailFileName(connection)}` : detailFileName(connection)
    if (!projectContext.projectPath) throw new AppError('NO_PROJECT_CONTEXT', '当前会话没有项目目录。')

    // Resolve the chosen folder the same way the writer does, so a symlinked
    // directory cannot redirect this read outside the project. A folder that
    // does not exist yet simply reports "nothing here".
    let root
    try {
      root = await fs.realpath(projectContext.projectPath)
    } catch {
      throw new AppError('NOT_FOUND', `项目目录不存在：${projectContext.projectPath}`)
    }
    const dir = await this.#resolveDir(root, folder)

    const safeStat = async (name) => {
      const abs = path.join(dir, name)
      const stat = await fs.lstat(abs).catch(() => null)
      if (!stat) return { exists: false, bytes: 0 }
      if (stat.isSymbolicLink() || !stat.isFile()) return { exists: false, bytes: 0, refused: true }
      return { exists: true, bytes: stat.size, abs }
    }

    return this.audit.track(
      {
        action: ACTIONS.analysisCheck,
        project: projectContext.projectPath,
        connectionId,
        connectionName: connection.name,
        details: { folder, detailPath },
      },
      async () => {
        const snapshot = await safeStat(path.basename(snapshotPath))
        const detail = await safeStat(path.basename(detailPath))
        let preview = ''
        if (detail.exists) {
          try {
            const handle = await fs.open(detail.abs, 'r')
            try {
              const length = Math.min(detail.bytes, 64 * 1024)
              const buffer = Buffer.alloc(length)
              await handle.read(buffer, 0, length, 0)
              preview = buffer.toString('utf8').replace(/\u0000/g, '').slice(0, 4000)
            } finally {
              await handle.close()
            }
          } catch (error) {
            this.logger?.warn?.(`[dsh-project-db] analysis preview read failed: ${String(error?.message || error)}`)
          }
        }
        return {
          folder,
          snapshotPath,
          detailPath,
          connectionName: connection.name,
          engine: connection.engine,
          snapshotExists: snapshot.exists,
          snapshotBytes: snapshot.bytes,
          exists: detail.exists,
          refused: Boolean(detail.refused),
          bytes: detail.bytes,
          preview,
          checkedAt: nowIso(),
        }
      },
    )
  }

  /**
   * Write the detail document (used by the subagent through the
   * `project_db_analysis_doc_write` tool, and as the panel's fallback writer).
   */
  async writeDoc(connectionId, input = {}, projectContext = {}) {
    const { connection } = this.auth.requireGrant(connectionId, projectContext.projectKey)
    if (!projectContext.projectPath) throw new AppError('NO_PROJECT_CONTEXT', '当前会话没有项目目录，无法写入分析文档。')
    const relPath = normalizeSnapshotPath(input.path, '')
    const content = typeof input.content === 'string' ? input.content : ''
    if (!content.trim()) throw new AppError('INVALID_INPUT', '文档内容为空。')
    const mode = input.mode === 'append' ? 'append' : 'write'
    return this.audit.track(
      {
        action: ACTIONS.analysisDocWrite,
        project: projectContext.projectPath,
        connectionId,
        connectionName: connection.name,
        details: { path: relPath, mode },
      },
      async () => {
        const written = await this.#writeDocFile(projectContext.projectPath, relPath, content, { append: mode === 'append' })
        return { ...written, path: relPath, mode, connectionName: connection.name }
      },
    )
  }

  /** Shared atomic writer for the detail document. */
  async #writeDocFile(projectPath, relPath, content, { append = false } = {}) {
    if (Buffer.byteLength(content, 'utf8') > LIMITS.maxHttpBodyBytes) {
      throw new AppError('ANALYSIS_LIMIT_EXCEEDED', '单次写入内容超过 1 MiB，请拆成多次 append 写入。')
    }
    const target = await this.#prepareTarget(projectPath, relPath)
    let existing = ''
    if (target.exists) {
      existing = await fs.readFile(target.file, 'utf8')
      if (existing.includes(SNAPSHOT_BEGIN)) {
        throw new AppError('CONFLICT', '这是机器生成的结构快照文件，不能写入分析文档；请换一个文件名。')
      }
    }
    const next = append && existing.trim() ? `${existing.replace(/\s*$/, '')}\n\n${content.trim()}\n` : `${content.replace(/\s*$/, '')}\n`
    const bytes = Buffer.byteLength(next, 'utf8')
    if (bytes > LIMITS.analysisDocMaxFileBytes) {
      throw new AppError(
        'ANALYSIS_LIMIT_EXCEEDED',
        `分析文档约 ${Math.round(bytes / 1024)} KiB，超过 ${Math.round(LIMITS.analysisDocMaxFileBytes / 1024)} KiB 上限。请拆分到多个文件。`,
      )
    }
    const tmp = path.join(path.dirname(target.file), `.${path.basename(target.file)}.${process.pid}.tmp`)
    await fs.writeFile(tmp, next, { encoding: 'utf8', mode: 0o644 })
    await fs.rename(tmp, target.file)
    return {
      absPath: target.file,
      bytes,
      created: !target.exists,
      appended: append && Boolean(existing.trim()),
      previousBytes: Buffer.byteLength(existing, 'utf8'),
    }
  }

  /** Resolve an existing project sub-directory, refusing symlinks. */
  async #resolveDir(root, relPath) {
    let current = root
    for (const segment of relPath.split('/').filter(Boolean)) {
      current = path.join(current, segment)
      const stat = await fs.lstat(current).catch(() => null)
      if (!stat) throw new AppError('NOT_FOUND', `项目内没有这个文件夹：${current}`)
      if (stat.isSymbolicLink()) throw new AppError('PATH_NOT_ALLOWED', `文件夹包含符号链接，已拒绝：${current}`)
      if (!stat.isDirectory()) throw new AppError('NOT_FOUND', `路径不是文件夹：${current}`)
    }
    let real
    try {
      real = await fs.realpath(current)
    } catch {
      throw new AppError('NOT_FOUND', '文件夹无法解析。')
    }
    if (real !== root && !isInside(root, real)) {
      throw new AppError('PATH_NOT_ALLOWED', '文件夹解析后位于项目目录之外，已拒绝。')
    }
    return real
  }

  /**
   * Create the output directory inside the project and return the final file.
   * Every existing directory component is checked with lstat, so a symlink
   * planted in the project cannot redirect the write outside the project.
   */
  async #prepareTarget(projectPath, relPath) {
    if (!projectPath) throw new AppError('NO_PROJECT_CONTEXT', '当前会话没有项目目录，无法写入快照文件。')
    let realRoot
    try {
      realRoot = await fs.realpath(projectPath)
    } catch {
      throw new AppError('NOT_FOUND', `项目目录不存在：${projectPath}`)
    }
    const abs = path.resolve(realRoot, relPath)
    if (!isInside(realRoot, abs)) {
      throw new AppError('PATH_NOT_ALLOWED', '输出文件必须位于项目目录内。')
    }

    const dir = path.dirname(abs)
    const segments = path.relative(realRoot, dir).split(path.sep).filter(Boolean)
    let current = realRoot
    for (const segment of segments) {
      current = path.join(current, segment)
      const stat = await fs.lstat(current).catch(() => null)
      if (!stat) {
        await fs.mkdir(current)
        continue
      }
      if (stat.isSymbolicLink()) throw new AppError('PATH_NOT_ALLOWED', `输出目录包含符号链接，已拒绝写入：${current}`)
      if (!stat.isDirectory()) throw new AppError('PATH_NOT_ALLOWED', `输出路径的中间项不是目录：${current}`)
    }

    const realDir = await fs.realpath(dir)
    if (realDir !== realRoot && !isInside(realRoot, realDir)) {
      throw new AppError('PATH_NOT_ALLOWED', '输出目录解析后位于项目目录之外，已拒绝写入。')
    }
    const file = path.join(realDir, path.basename(abs))
    const stat = await fs.lstat(file).catch(() => null)
    if (stat) {
      if (stat.isSymbolicLink()) throw new AppError('PATH_NOT_ALLOWED', '目标文件是符号链接，已拒绝写入。')
      if (!stat.isFile()) throw new AppError('PATH_NOT_ALLOWED', `目标路径不是普通文件：${file}`)
      if (stat.size > LIMITS.analysisMaxFileBytes) {
        throw new AppError('ANALYSIS_LIMIT_EXCEEDED', '目标文件过大，拒绝覆盖。请换一个输出路径。')
      }
    }
    return { file, exists: Boolean(stat) }
  }
}