/**
 * Service-level tests with a fake adapter: paging clamps, the "stop at the
 * first failing statement" contract, cross-project result isolation and CSV
 * formula-injection neutralization. No database is contacted.
 */

import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'

import { ConfigStore } from '../../host/config/store.js'
import { AuthorizationService } from '../../host/context/authorization.js'
import { AppError } from '../../host/errors.js'
import { MetadataService } from '../../host/database/metadata.js'
import { QueryService, ResultStore } from '../../host/database/query-service.js'
import { ExportService, buildCsv, buildJson } from '../../host/database/export-service.js'
import { tempDir } from '../helpers.js'

const PROJECT = { projectKey: 'C:/work/project', projectPath: 'C:/work/project', sessionId: 'test-session-0001' }

const audit = {
  record() {},
  async track(_base, operation) {
    return operation()
  },
}

function fakeAdapter(overrides = {}) {
  const calls = { preview: [], execute: [] }
  const adapter = {
    calls,
    async listDatabases() {
      return [{ name: 'app' }]
    },
    async listSchemas() {
      return [{ name: 'public' }]
    },
    async listTables({ search }) {
      return [{ schema: 'public', name: search ? `t_${search}` : 't_one' }]
    },
    async listColumns() {
      return [{ name: 'id', dataType: 'int' }]
    },
    async previewRows(params) {
      calls.preview.push(params)
      return {
        columns: [{ name: 'id', dataType: 'int' }, { name: 'name', dataType: 'text' }],
        rows: [[1, 'a'], [2, 'b']],
        total: 7,
      }
    },
    async execute({ sql }) {
      calls.execute.push(sql)
      if (sql.includes('boom')) throw new AppError('DB_ERROR', 'boom')
      return { columns: [{ name: 'n', dataType: 'int' }], rows: [[1]], truncated: false }
    },
    ...overrides,
  }
  return adapter
}

async function fixture({ engine = 'mysql', adapter } = {}) {
  const root = await tempDir('pdb-services-')
  const store = new ConfigStore({ root })
  const auth = new AuthorizationService(store)
  const connection = store.addConnection(
    {
      id: `conn-${engine}-0001`,
      name: 'App DB',
      engine,
      host: '127.0.0.1',
      port: engine === 'postgres' ? 5432 : 3306,
      database: engine === 'postgres' ? 'app' : 'app',
      username: 'reader',
      tls: { mode: 'disable' },
    },
    'secret',
  )
  auth.grant(connection.id, PROJECT.projectKey)
  const active = adapter || fakeAdapter()
  const resultStore = new ResultStore()
  const manager = {
    get: async () => active,
    invalidate() {},
    async dispose() {},
  }
  return {
    root,
    store,
    auth,
    connection,
    manager,
    adapter: active,
    metadata: new MetadataService({ store, auth, audit, manager }),
    query: new QueryService({ store, auth, audit, manager, resultStore }),
    resultStore,
    exportService: new ExportService({ store, auth, audit, resultStore }),
  }
}

test('metadata requireGrant refuses a connection that is not granted', async () => {
  const f = await fixture()
  const other = { projectKey: 'C:/work/other', projectPath: 'C:/work/other' }
  await assert.rejects(f.metadata.list(f.connection.id, { level: 'tables' }, other), (error) => {
    assert.equal(error.code, 'FORBIDDEN')
    return true
  })
  assert.equal(f.adapter.calls.preview.length, 0)
})

test('preview clamps the page size to the 50-row limit and computes the offset', async () => {
  const f = await fixture()
  const result = await f.metadata.preview(
    f.connection.id,
    { table: 'users', pageSize: 500, page: 3, orderBy: 'name', direction: 'desc' },
    PROJECT,
  )
  assert.equal(result.pageSize, 50)
  assert.equal(result.page, 3)
  assert.equal(result.offset, 100)
  assert.equal(result.hasMore, false)
  assert.equal(f.adapter.calls.preview[0].limit, 50)
  assert.equal(f.adapter.calls.preview[0].offset, 100)
  assert.equal(f.adapter.calls.preview[0].orderBy, 'name')
  assert.equal(f.adapter.calls.preview[0].direction, 'desc')
  assert.match(result.limitNotice, /最多 50 行/)
})

test('preview defaults to page 1 and the maximum page size', async () => {
  const f = await fixture()
  const result = await f.metadata.preview(f.connection.id, { table: 'users' }, PROJECT)
  assert.equal(result.page, 1)
  assert.equal(result.pageSize, 50)
  assert.equal(result.offset, 0)
})

test('query rejects the whole batch before executing when one statement writes', async () => {
  const f = await fixture()
  await assert.rejects(
    f.query.run(f.connection.id, { sql: 'select 1; delete from users; select 3' }, PROJECT),
    (error) => {
      assert.equal(error.code, 'READONLY_VIOLATION')
      return true
    },
  )
  assert.deepEqual(f.adapter.calls.execute, [])
})

test('query stops at the first failing statement and keeps earlier results', async () => {
  const f = await fixture()
  const result = await f.query.run(
    f.connection.id,
    { sql: 'select 1; select boom; select 3' },
    PROJECT,
  )
  assert.equal(result.stopped, true)
  assert.equal(result.executedCount, 2)
  assert.equal(result.statements[0].ok, true)
  assert.equal(result.statements[1].ok, false)
  assert.equal(result.statements[1].error.code, 'DB_ERROR')
  assert.equal(result.statementCount, 3)
  assert.deepEqual(f.adapter.calls.execute, ['select 1', 'select boom'])
  assert.equal(result.resultIds.length, 1)
})

test('query results are isolated per project and expire', async () => {
  const store = new ResultStore({ ttlMs: 20 })
  const id = store.put('C:/work/project', { connectionId: 'c', columns: [], rows: [] })
  assert.throws(() => store.get(id, 'C:/work/other'), (error) => error.code === 'FORBIDDEN')
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.throws(() => store.get(id, 'C:/work/project'), (error) => error.code === 'NOT_FOUND')
})

test('CSV export neutralizes formula cells and prefixes a UTF-8 BOM', async () => {
  const f = await fixture()
  const id = f.resultStore.put(PROJECT.projectKey, {
    connectionId: f.connection.id,
    connectionName: f.connection.name,
    columns: [{ name: 'name', dataType: 'text' }, { name: 'note', dataType: 'text' }],
    rows: [['=cmd|calc', 'a,b'], ['plain', null]],
    truncated: false,
  })
  const exported = await f.exportService.export(f.connection.id, { resultId: id, format: 'csv' }, PROJECT)
  assert.equal(exported.rowCount, 2)
  assert.ok(exported.content.startsWith('\ufeff'))
  assert.match(exported.content, /'=cmd\|calc/)
  assert.match(exported.content, /"a,b"/)
  assert.match(exported.filename, /\.csv$/)
})

test('JSON export keeps column metadata and rows', async () => {
  const f = await fixture()
  const id = f.resultStore.put(PROJECT.projectKey, {
    connectionId: f.connection.id,
    connectionName: f.connection.name,
    columns: [{ name: 'n', dataType: 'int' }],
    rows: [[1]],
    truncated: false,
  })
  const exported = await f.exportService.export(f.connection.id, { resultId: id, format: 'json' }, PROJECT)
  const parsed = JSON.parse(exported.content)
  assert.equal(parsed.connectionId, f.connection.id)
  assert.deepEqual(parsed.columns, [{ name: 'n', dataType: 'int' }])
  assert.deepEqual(parsed.rows, [[1]])
})

test('export refuses a result that belongs to another connection', async () => {
  const f = await fixture()
  const id = f.resultStore.put(PROJECT.projectKey, {
    connectionId: 'someone-else',
    connectionName: 'Other',
    columns: [],
    rows: [],
    truncated: false,
  })
  assert.throws(
    () => f.exportService.export(f.connection.id, { resultId: id, format: 'csv' }, PROJECT),
    (error) => error.code === 'FORBIDDEN',
  )
})

test('CSV builder quotes separators and keeps NULL as an empty cell', () => {
  const csv = buildCsv([{ name: 'a' }, { name: 'b' }], [['x"y', null]])
  assert.equal(csv, '\ufeffa,b\r\n"x""y",\r\n')
})

test('JSON builder stamps a format and version', () => {
  const json = buildJson({ connectionName: 'App' }, [{ name: 'a' }], [[1]])
  const parsed = JSON.parse(json)
  assert.equal(parsed.format, 'dsh-project-db.result')
  assert.equal(parsed.version, 1)
  assert.equal(parsed.connectionName, 'App')
})

test('metadata list returns the shape the client expects at every level', async () => {
  const f = await fixture()
  const databases = await f.metadata.list(f.connection.id, { level: 'databases' }, PROJECT)
  assert.equal(databases.level, 'databases')
  assert.ok(Array.isArray(databases.databases))
  const tables = await f.metadata.list(f.connection.id, { level: 'tables', database: 'app' }, PROJECT)
  assert.equal(tables.level, 'tables')
  assert.ok(Array.isArray(tables.tables))
  const columns = await f.metadata.list(
    f.connection.id,
    { level: 'columns', database: 'app', table: 't_one' },
    PROJECT,
  )
  assert.equal(columns.level, 'columns')
  assert.ok(Array.isArray(columns.columns))
  assert.equal(path.isAbsolute(f.root), true)
})