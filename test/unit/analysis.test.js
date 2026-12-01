/**
 * Analysis snapshot tests: deterministic rendering, fingerprint semantics,
 * merge behaviour (never clobber hand-written content), path policy and the
 * project-directory write. No database is contacted.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'

import { ConfigStore } from '../../host/config/store.js'
import { AuthorizationService } from '../../host/context/authorization.js'
import {
  AnalysisService,
  SEMANTICS_BEGIN,
  SEMANTICS_END,
  SNAPSHOT_BEGIN,
  SNAPSHOT_END,
  buildStructureFingerprint,
  mergeSnapshot,
  normalizeSnapshotPath,
  renderSnapshot,
  detailFileName,
  normalizeFolderPath,
  snapshotFileName,
} from '../../host/database/analysis-service.js'
import { AppError } from '../../host/errors.js'
import { tempDir } from '../helpers.js'

const audit = {
  record() {},
  async track(_base, operation) {
    return operation()
  },
}

const DESCRIBED = {
  database: 'app',
  tables: [
    { name: 'orders', type: 'table', comment: '订单', rowEstimate: 1200 },
    { name: 'users', type: 'table', comment: '用户', rowEstimate: 30 },
    { name: 'v_order_summary', type: 'view', comment: '', rowEstimate: null },
  ],
  columns: {
    orders: [
      { name: 'id', dataType: 'bigint', nullable: false, key: 'pk', defaultValue: null, comment: '主键' },
      { name: 'user_id', dataType: 'bigint', nullable: false, key: '', defaultValue: null, comment: '' },
      { name: 'status', dataType: 'varchar(16)', nullable: false, key: '', defaultValue: 'pending', comment: '订单状态' },
    ],
    users: [
      { name: 'id', dataType: 'bigint', nullable: false, key: 'pk', defaultValue: null, comment: '' },
      { name: 'email', dataType: 'varchar(255)', nullable: false, key: 'unique', defaultValue: null, comment: '' },
    ],
    v_order_summary: [{ name: 'total', dataType: 'decimal', nullable: true, key: '', defaultValue: null, comment: '' }],
  },
  indexes: {
    orders: [
      { name: 'PRIMARY', unique: true, primary: true, type: 'BTREE', columns: ['id'] },
      { name: 'idx_orders_user', unique: false, primary: false, type: 'BTREE', columns: ['user_id'] },
    ],
    users: [{ name: 'PRIMARY', unique: true, primary: true, type: 'BTREE', columns: ['id'] }],
    v_order_summary: [],
  },
  relations: {
    orders: [
      { name: 'fk_orders_user', columns: ['user_id'], refTable: 'users', refColumns: ['id'], onDelete: 'CASCADE', onUpdate: 'RESTRICT' },
    ],
    users: [],
    v_order_summary: [],
  },
}

async function fixture({ described = DESCRIBED, engine = 'mysql' } = {}) {
  const root = await tempDir('pdb-analysis-data-')
  const projectDir = await tempDir('pdb-analysis-project-')
  const store = new ConfigStore({ root })
  const auth = new AuthorizationService(store)
  const connection = store.addConnection(
    {
      id: `conn-${engine}-analysis`,
      name: 'App DB',
      engine,
      host: '127.0.0.1',
      port: engine === 'postgres' ? 5432 : 3306,
      database: 'app',
      username: 'reader',
      tls: { mode: 'disable' },
    },
    'secret',
  )
  auth.grant(connection.id, projectDir)
  const active = { describeSchema: async () => described }
  const manager = { get: async () => active, invalidate() {}, async dispose() {} }
  const service = new AnalysisService({ store, auth, audit, manager })
  return {
    root,
    projectDir,
    store,
    auth,
    connection,
    service,
    project: { projectKey: projectDir, projectPath: projectDir, sessionId: 'test-session-0001' },
  }
}

test('snapshot writes a marked Markdown document into the project', async () => {
  const f = await fixture()
  const result = await f.service.snapshot(f.connection.id, {}, f.project)

  assert.equal(result.written, true)
  assert.equal(result.created, true)
  assert.equal(result.preservedSemantics, false)
  assert.equal(result.tableCount, 2)
  assert.equal(result.viewCount, 1)
  assert.equal(result.path, 'docs/db/mysql-app_db.md')
  assert.match(result.fingerprint, /^sha256:[0-9a-f]{64}$/)
  assert.equal(result.absPath, path.join(f.projectDir, 'docs', 'db', 'mysql-app_db.md'))
  assert.match(result.taskCard, /docs\/db\/mysql-app_db\.md/)

  const text = await fs.readFile(result.absPath, 'utf8')
  assert.equal(Buffer.byteLength(text, 'utf8'), result.bytes)
  assert.ok(text.includes(SNAPSHOT_BEGIN))
  assert.ok(text.includes(SNAPSHOT_END))
  assert.ok(text.includes(SEMANTICS_BEGIN))
  assert.ok(text.includes(SEMANTICS_END))
  assert.ok(text.includes('# 数据库结构快照 · App DB'))
  assert.ok(text.includes('### `orders`'))
  assert.ok(text.includes('| 订单状态 |'))
  assert.ok(text.includes('idx_orders_user'))
  assert.ok(text.includes('fk_orders_user'))
  assert.ok(text.includes('CASCADE'))
  assert.ok(text.includes('### `v_order_summary`'))
})

test('the fingerprint tracks structure but ignores row estimates', () => {
  const base = { engine: 'mysql', database: 'app', schema: '', tables: DESCRIBED.tables.slice(0, 2).map((table) => ({ ...table, columns: DESCRIBED.columns[table.name], indexes: DESCRIBED.indexes[table.name], relations: DESCRIBED.relations[table.name] })) }
  const before = buildStructureFingerprint(base)
  const withRows = { ...base, tables: base.tables.map((table) => ({ ...table, rowEstimate: 999999 })) }
  assert.equal(buildStructureFingerprint(withRows), before)

  const wider = {
    ...base,
    tables: base.tables.map((table) =>
      table.name === 'orders'
        ? { ...table, columns: [...table.columns, { name: 'note', dataType: 'text', nullable: true, key: '', defaultValue: null, comment: '' }] }
        : table,
    ),
  }
  assert.notEqual(buildStructureFingerprint(wider), before)
})

test('regenerating replaces the snapshot block and keeps hand-written content', async () => {
  const f = await fixture()
  const first = await f.service.snapshot(f.connection.id, {}, f.project)
  const edited = (await fs.readFile(first.absPath, 'utf8'))
    .replace(SEMANTICS_END, `### \`orders\`\n\n- 手工写入的业务说明：订单来自小程序与门店。\n\n${SEMANTICS_END}`)
    .concat('\n## 我的备注\n\n手写内容必须保留。\n')
  await fs.writeFile(first.absPath, edited, 'utf8')

  const described = { ...DESCRIBED, tables: DESCRIBED.tables.map((table) => (table.name === 'orders' ? { ...table, comment: '订单（已含门店）' } : table)) }
  const rerun = new AnalysisService({
    store: f.store,
    auth: f.auth,
    audit,
    manager: { get: async () => ({ describeSchema: async () => described }), invalidate() {}, async dispose() {} },
  })
  const updated = await rerun.snapshot(f.connection.id, {}, f.project)

  assert.equal(updated.written, true)
  assert.equal(updated.created, false)
  assert.equal(updated.preservedSemantics, true)

  const text = await fs.readFile(updated.absPath, 'utf8')
  assert.ok(text.includes('手工写入的业务说明'), 'semantics region must survive regeneration')
  assert.ok(text.includes('手写内容必须保留。'), 'text outside the markers must survive')
  assert.ok(text.includes('订单（已含门店）'), 'snapshot content must be refreshed')
  assert.equal(text.split(SNAPSHOT_BEGIN).length - 1, 1, 'exactly one snapshot block')
})

test('a foreign file at the target path is refused instead of overwritten', async () => {
  const f = await fixture()
  const target = path.join(f.projectDir, 'docs', 'db', 'mysql-app_db.md')
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(target, '# 我自己的数据库文档\n\n不要动。\n', 'utf8')

  await assert.rejects(f.service.snapshot(f.connection.id, {}, f.project), (error) => {
    assert.equal(error.code, 'CONFLICT')
    return true
  })
  assert.equal(await fs.readFile(target, 'utf8'), '# 我自己的数据库文档\n\n不要动。\n')
})

test('write=false returns the document without touching the project', async () => {
  const f = await fixture()
  const result = await f.service.snapshot(f.connection.id, { write: false }, f.project)
  assert.equal(result.written, false)
  assert.equal(result.markdown.includes(SNAPSHOT_BEGIN), true)
  assert.ok(result.bytes > 0)
  await assert.rejects(fs.stat(path.join(f.projectDir, 'docs')), /ENOENT/)
})

test('maxTables truncates and reports it', async () => {
  const f = await fixture()
  const result = await f.service.snapshot(f.connection.id, { maxTables: 1, write: false }, f.project)
  assert.equal(result.truncated, true)
  assert.equal(result.maxTables, 1)
  assert.equal(result.tables.length, 1)
  assert.ok(result.markdown.includes('超过单文件上限 1'))
})

test('omitting maxTables exports every table', async () => {
  const f = await fixture()
  const result = await f.service.snapshot(f.connection.id, { write: false }, f.project)
  assert.equal(result.truncated, false)
  assert.equal(result.tables.length, 3)
  assert.deepEqual(
    result.tables.map((table) => table.name),
    ['orders', 'users', 'v_order_summary'],
  )
  assert.ok(result.markdown.includes('### `v_order_summary`'))
})

test('includeViews=false drops views', async () => {
  const f = await fixture()
  const result = await f.service.snapshot(f.connection.id, { includeViews: false, write: false }, f.project)
  assert.equal(result.viewCount, 0)
  assert.equal(result.tableCount, 2)
  assert.ok(!result.markdown.includes('### `v_order_summary`'))
})

test('ungranted connections are refused before any introspection', async () => {
  const f = await fixture()
  let described = 0
  const service = new AnalysisService({
    store: f.store,
    auth: f.auth,
    audit,
    manager: { get: async () => ({ describeSchema: async () => { described += 1 } }), invalidate() {}, async dispose() {} },
  })
  await assert.rejects(service.snapshot(f.connection.id, {}, { projectKey: 'C:/work/other', projectPath: 'C:/work/other' }), (error) => {
    assert.equal(error.code, 'FORBIDDEN')
    return true
  })
  assert.equal(described, 0)
})

test('normalizeSnapshotPath keeps paths relative and forces the .md extension', () => {
  assert.equal(normalizeSnapshotPath('', 'docs/db/db-snapshot.md'), 'docs/db/db-snapshot.md')
  assert.equal(normalizeSnapshotPath('docs/db/report'), 'docs/db/report.md')
  assert.equal(normalizeSnapshotPath('docs\\db\\report.MD'), 'docs/db/report.MD')
  assert.equal(normalizeSnapshotPath('./docs/db/x.md'), 'docs/db/x.md')

  for (const bad of ['/etc/passwd.md', 'C:\\temp\\x.md', 'c:/temp/x.md', '../x.md', 'docs/../../x.md', 'docs/\u0000x.md', 'docs/a<b>.md']) {
    assert.throws(() => normalizeSnapshotPath(bad), (error) => error.code === 'PATH_NOT_ALLOWED' || error.code === 'INVALID_INPUT', bad)
  }
})

test('a linked directory inside the project cannot redirect the write outside', async () => {
  const f = await fixture()
  const outside = await tempDir('pdb-analysis-outside-')
  await fs.mkdir(path.join(f.projectDir, 'docs'), { recursive: true })
  const link = path.join(f.projectDir, 'docs', 'db')
  try {
    await fs.symlink(outside, link, 'junction')
  } catch (error) {
    if (process.platform !== 'win32' && error.code === 'EPERM') return
    throw error
  }
  await assert.rejects(f.service.snapshot(f.connection.id, { path: 'docs/db/escape.md' }, f.project), (error) => {
    assert.equal(error.code, 'PATH_NOT_ALLOWED')
    return true
  })
  await assert.rejects(fs.stat(path.join(outside, 'escape.md')), /ENOENT/)
})

test('renderSnapshot and mergeSnapshot agree on the marker contract', () => {
  const tables = DESCRIBED.tables.map((table) => ({
    ...table,
    columns: DESCRIBED.columns[table.name] || [],
    indexes: DESCRIBED.indexes[table.name] || [],
    relations: DESCRIBED.relations[table.name] || [],
  }))
  const snapshotText = renderSnapshot({
    connectionName: 'App DB',
    engine: 'mysql',
    database: 'app',
    generatedAt: '2026-01-01T00:00:00.000Z',
    fingerprint: 'sha256:abc',
    tables,
  })
  const empty = mergeSnapshot('', snapshotText)
  assert.ok(empty.startsWith(SNAPSHOT_BEGIN))
  assert.ok(empty.includes(SEMANTICS_BEGIN))

  const regenerated = mergeSnapshot(empty.replace(SEMANTICS_BEGIN, '手工追加\n\n' + SEMANTICS_BEGIN), snapshotText)
  assert.ok(regenerated.includes('手工追加'))
  assert.equal(regenerated.split(SNAPSHOT_BEGIN).length - 1, 1)
})

test('analysis error codes keep a usable status and category', () => {
  const limit = new AppError('ANALYSIS_LIMIT_EXCEEDED', '快照超过上限')
  assert.equal(limit.status, 413)
  assert.equal(limit.category, 'limit')

  const unsupported = new AppError('UNSUPPORTED', '当前数据库不支持结构描述')
  assert.equal(unsupported.status, 400)
  assert.equal(unsupported.category, 'config')
})

/* ============================== folder picker + detail document ============================== */

test('normalizeFolderPath keeps project-relative folders and rejects escapes', () => {
  assert.equal(normalizeFolderPath(''), '')
  assert.equal(normalizeFolderPath('.'), '')
  assert.equal(normalizeFolderPath('docs'), 'docs')
  assert.equal(normalizeFolderPath('docs/db/'), 'docs/db')
  assert.equal(normalizeFolderPath('docs\\db'), 'docs/db')
  for (const bad of ['/etc', 'C:/temp', 'c:\\temp', '..', '../x', 'docs/../../x', 'a\u0000b', 'a<b>']) {
    assert.throws(
      () => normalizeFolderPath(bad),
      (error) => error.code === 'PATH_NOT_ALLOWED' || error.code === 'INVALID_INPUT',
      bad,
    )
  }
})

test('snapshot and detail documents sit next to each other with distinct names', () => {
  assert.equal(snapshotFileName({ engine: 'mysql', name: 'App DB' }), 'mysql-app_db.md')
  assert.equal(detailFileName({ engine: 'mysql', name: 'App DB' }), 'mysql-app_db-详解.md')
  assert.equal(snapshotFileName({ engine: 'postgres', name: 'Billing' }), 'postgres-billing.md')
})

test('listFolders only exposes real project sub-folders', async () => {
  const f = await fixture()
  for (const name of ['docs', 'src', 'node_modules', '.git', 'target', 'Docs2']) {
    await fs.mkdir(path.join(f.projectDir, name))
  }
  await fs.mkdir(path.join(f.projectDir, 'docs', 'db'))
  const outside = await tempDir('pdb-analysis-outside-')
  await fs.symlink(outside, path.join(f.projectDir, 'linked'), 'junction')

  const root = await f.service.listFolders({}, f.project)
  assert.equal(root.path, '')
  assert.equal(root.parent, null)
  assert.deepEqual(root.entries.map((entry) => entry.name).sort(), ['Docs2', 'docs', 'src'])
  assert.deepEqual(root.entries.find((entry) => entry.name === 'docs'), { name: 'docs', path: 'docs' })

  const docs = await f.service.listFolders({ path: 'docs' }, f.project)
  assert.equal(docs.parent, '')
  assert.deepEqual(docs.entries, [{ name: 'db', path: 'docs/db' }])

  await assert.rejects(f.service.listFolders({ path: 'linked' }, f.project), (error) => error.code === 'PATH_NOT_ALLOWED')
  await assert.rejects(f.service.listFolders({ path: 'missing' }, f.project), (error) => error.code === 'NOT_FOUND')
})

test('prepare writes the snapshot and returns a task card for a new conversation', async () => {
  const f = await fixture()
  await fs.mkdir(path.join(f.projectDir, 'docs'), { recursive: true })
  const result = await f.service.prepare(f.connection.id, { folder: 'docs' }, f.project)

  assert.equal(result.folder, 'docs')
  assert.equal(result.snapshotPath, 'docs/mysql-app_db.md')
  assert.equal(result.detailPath, 'docs/mysql-app_db-详解.md')
  assert.equal(result.detailAbsPath, path.join(f.projectDir, 'docs', 'mysql-app_db-详解.md'))
  assert.equal(result.tableCount, 2)
  assert.equal(result.taskCard, result.taskCard.trim())
  assert.match(result.taskCard, /docs\/mysql-app_db-详解\.md/)
  assert.match(result.taskCard, /project_db_analysis_doc_write/)
  assert.match(result.taskCard, /不要只在回复里贴出文档正文/)
  assert.ok(!result.taskCard.includes('@@DOC@@'))
  const snapshot = await fs.readFile(path.join(f.projectDir, 'docs', 'mysql-app_db.md'), 'utf8')
  assert.ok(snapshot.includes(SNAPSHOT_BEGIN))
})

test('prepare writes at the project root when no folder is chosen', async () => {
  const f = await fixture()
  const result = await f.service.prepare(f.connection.id, {}, f.project)
  assert.equal(result.folder, '')
  assert.equal(result.snapshotPath, 'mysql-app_db.md')
  assert.equal(result.detailPath, 'mysql-app_db-详解.md')
  assert.ok(await fs.readFile(path.join(f.projectDir, 'mysql-app_db.md'), 'utf8'))
})

test('prepare is refused without a project grant', async () => {
  const f = await fixture()
  await assert.rejects(
    f.service.prepare(f.connection.id, {}, { projectKey: 'C:/other', projectPath: 'C:/other', sessionId: 's' }),
    (error) => error.code === 'FORBIDDEN',
  )
})

test('docStatus reports the detail document once the agent writes it', async () => {
  const f = await fixture()
  await f.service.prepare(f.connection.id, {}, f.project)

  const pending = await f.service.docStatus({ connectionId: f.connection.id }, f.project)
  assert.equal(pending.exists, false)
  assert.equal(pending.bytes, 0)
  assert.equal(pending.preview, '')
  assert.equal(pending.snapshotExists, true)
  assert.equal(pending.snapshotBytes, Buffer.byteLength(await fs.readFile(path.join(f.projectDir, 'mysql-app_db.md'), 'utf8')))

  await f.service.writeDoc(f.connection.id, { path: pending.detailPath, content: '# 详解\n\n正文内容。' }, f.project)
  const done = await f.service.docStatus({ connectionId: f.connection.id }, f.project)
  assert.equal(done.exists, true)
  assert.equal(done.detailPath, 'mysql-app_db-详解.md')
  assert.ok(done.bytes > 0)
  assert.ok(done.preview.startsWith('# 详解'), `preview should start with the document head: ${done.preview}`)
  assert.match(done.checkedAt, /^\d{4}-\d{2}-\d{2}T/)
})

test('docStatus refuses a non-file target and a symlinked folder', async () => {
  const f = await fixture()
  // A directory sitting where the document should be is not a readable file.
  await fs.mkdir(path.join(f.projectDir, 'mysql-app_db-详解.md'))
  const notFile = await f.service.docStatus({ connectionId: f.connection.id }, f.project)
  assert.equal(notFile.exists, false)
  assert.equal(notFile.refused, true)
  assert.equal(notFile.preview, '')

  // A junction for the chosen folder must not redirect the read outside the project.
  const outside = await tempDir('pdb-analysis-outside-')
  await fs.writeFile(path.join(outside, 'mysql-app_db-详解.md'), '# 外部文件', 'utf8')
  await fs.symlink(outside, path.join(f.projectDir, 'linked'), 'junction')
  await assert.rejects(
    f.service.docStatus({ connectionId: f.connection.id, folder: 'linked' }, f.project),
    (error) => error.code === 'PATH_NOT_ALLOWED',
  )

  await assert.rejects(
    f.service.docStatus({ connectionId: f.connection.id, folder: 'missing' }, f.project),
    (error) => error.code === 'NOT_FOUND',
  )
})

test('writeDoc appends, refuses the snapshot file and stays inside the project', async () => {
  const f = await fixture()
  const first = await f.service.writeDoc(f.connection.id, { path: 'docs/db/detail.md', content: '# 第一段' }, f.project)
  assert.equal(first.created, true)
  const second = await f.service.writeDoc(
    f.connection.id,
    { path: 'docs/db/detail.md', content: '## 第二段', mode: 'append' },
    f.project,
  )
  assert.equal(second.appended, true)
  const text = await fs.readFile(path.join(f.projectDir, 'docs', 'db', 'detail.md'), 'utf8')
  assert.ok(text.indexOf('# 第一段') === 0)
  assert.ok(text.indexOf('## 第二段') > text.indexOf('# 第一段'))

  await f.service.snapshot(f.connection.id, {}, f.project)
  await assert.rejects(
    f.service.writeDoc(f.connection.id, { path: 'docs/db/mysql-app_db.md', content: '覆盖' }, f.project),
    (error) => error.code === 'CONFLICT',
  )
  await assert.rejects(
    f.service.writeDoc(f.connection.id, { path: 'docs/db/empty.md', content: '   ' }, f.project),
    (error) => error.code === 'INVALID_INPUT',
  )
  await assert.rejects(
    f.service.writeDoc(f.connection.id, { path: '../outside.md', content: 'x' }, f.project),
    (error) => error.code === 'PATH_NOT_ALLOWED',
  )
})
