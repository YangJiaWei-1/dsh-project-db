import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'

import * as plugin from '../../index.js'
import { API_PREFIX } from '../../host/constants.js'
import { mockRequest, mockResponse, SESSION_ID, tempDir } from '../helpers.js'

async function bootstrap({ workspaces = [] } = {}) {
  const dataDir = await tempDir('pdb-http-data-')
  const projectDir = await tempDir('pdb-http-project-')
  const capture = { tools: [], rejection: undefined }
  const ctx = {
    effect(fn) {
      const dispose = fn()
      return () => {
        if (typeof dispose === 'function') dispose()
      }
    },
    // Optional host services: the workspace registry feeds the project picker.
    get(name) {
      if (name === 'workspaceRegistry' && workspaces.length) return { list: () => workspaces }
      return undefined
    },
    webServer: {
      register(options) {
        capture.server = options
        return () => {}
      },
    },
    sessions: {
      get(id) {
        return id === SESSION_ID ? { header: { cwd: projectDir } } : undefined
      },
    },
    tools: {
      register(tool) {
        capture.tools.push(tool)
      },
    },
    connection: {
      requestRejection() {
        return capture.rejection
      },
    },
    logger: { info() {}, warn() {}, error() {} },
  }
  plugin.apply(ctx, { dataDir })
  assert.ok(capture.server, 'webServer.register must be called')
  const call = async ({ method = 'GET', path: routePath, body = null, session = SESSION_ID, headers = {} } = {}) => {
    const req = mockRequest({
      method,
      url: `${API_PREFIX}${routePath}`,
      headers: { ...(session ? { 'x-dsh-session-id': session } : {}), ...headers },
      body,
    })
    const res = mockResponse()
    await capture.server.handler(req, res.res)
    return { status: res.state.statusCode, body: res.json }
  }
  return { dataDir, projectDir, capture, call }
}

function connectionBody(overrides = {}) {
  return {
    name: '测试 MySQL',
    engine: 'mysql',
    host: '127.0.0.1',
    port: 3306,
    database: 'app',
    username: 'reader',
    password: 'top-secret',
    ...overrides,
  }
}

test('plugin module exposes the loader contract without a default export', () => {
  assert.equal(plugin.name, 'dsh-project-db')
  assert.equal(plugin.default, undefined)
  assert.deepEqual(plugin.inject, ['webServer', 'sessions', 'tools', 'connection'])
})

test('registers the prefix route and all model tools once', async () => {
  const { capture } = await bootstrap()
  assert.equal(capture.server.kind, 'prefix')
  assert.equal(capture.server.path, API_PREFIX)
  assert.equal(typeof capture.server.handler, 'function')
  const names = capture.tools.map((tool) => tool.name).sort()
  assert.deepEqual(names, [
    'project_code_read',
    'project_code_tree',
    'project_db_analysis_doc_write',
    'project_db_list_connections',
    'project_db_preview',
    'project_db_query_readonly',
    'project_db_schema',
    'project_db_snapshot',
    'project_feishu_base_records',
    'project_feishu_base_tables',
    'project_feishu_doc_history',
    'project_feishu_doc_read',
    'project_feishu_resolve',
    'project_feishu_search',
    'project_feishu_status',
    'project_git_check',
    'project_git_clone',
  ])
  for (const tool of capture.tools) {
    assert.equal(tool.output?.schema?.properties?.text?.type, 'string')
    assert.equal(typeof tool.execute, 'function')
  }
})

test('connection CRUD never returns the stored password', async () => {
  const { call } = await bootstrap()
  const created = await call({ method: 'POST', path: '/connections', body: connectionBody() })
  assert.equal(created.status, 200)
  assert.equal(created.body.ok, true)
  const connection = created.body.connection
  assert.equal(connection.hasPassword, true)
  assert.equal(connection.granted, false)
  assert.equal(JSON.stringify(created.body).includes('top-secret'), false)

  const listed = await call({ path: '/connections' })
  assert.equal(listed.body.project.hasProject, true)
  assert.equal(path.isAbsolute(listed.body.project.path), true)
  assert.equal(listed.body.connections.length, 1)

  const renamed = await call({
    method: 'PUT',
    path: `/connections/${connection.id}`,
    body: { ...connectionBody(), name: '重命名连接', password: '' },
  })
  assert.equal(renamed.body.connection.name, '重命名连接')
  assert.equal(renamed.body.connection.hasPassword, true, 'empty password keeps the stored one')

  const removed = await call({ method: 'DELETE', path: `/connections/${connection.id}` })
  assert.equal(removed.body.deleted, true)
  const after = await call({ path: '/connections' })
  assert.equal(after.body.connections.length, 0)
})

test('rejects invalid connection input with a structured error', async () => {
  const { call } = await bootstrap()
  const response = await call({ method: 'POST', path: '/connections', body: connectionBody({ engine: 'oracle' }) })
  assert.equal(response.status, 400)
  assert.equal(response.body.ok, false)
  assert.equal(response.body.error.code, 'INVALID_CONFIG')
  assert.equal(response.body.error.category, 'config')
})

test('connection list works without a project context but marks it absent', async () => {
  const { call } = await bootstrap()
  const response = await call({ path: '/connections', session: null })
  assert.equal(response.body.ok, true)
  assert.equal(response.body.project.hasProject, false)
  assert.deepEqual(response.body.connections, [])
})

test('metadata is refused until the project is granted, and revoke is immediate', async () => {
  const { call } = await bootstrap()
  const { connection } = (await call({ method: 'POST', path: '/connections', body: connectionBody() })).body

  const denied = await call({ method: 'POST', path: '/metadata/list', body: { connectionId: connection.id, level: 'tables' } })
  assert.equal(denied.status, 403)
  assert.equal(denied.body.error.code, 'FORBIDDEN')
  assert.match(denied.body.error.message, /授予只读访问/)

  const granted = await call({ method: 'POST', path: '/grants', body: { connectionId: connection.id } })
  assert.equal(granted.body.granted, true)

  const listed = await call({ path: '/connections' })
  assert.equal(listed.body.connections[0].granted, true)

  const revoked = await call({ method: 'DELETE', path: `/grants/${connection.id}` })
  assert.equal(revoked.body.granted, false)

  const deniedAgain = await call({ method: 'POST', path: '/metadata/list', body: { connectionId: connection.id, level: 'tables' } })
  assert.equal(deniedAgain.body.error.code, 'FORBIDDEN')
})

test('analysis snapshot needs a grant and rejects paths outside the project', async () => {
  const { call } = await bootstrap()
  const { connection } = (await call({ method: 'POST', path: '/connections', body: connectionBody() })).body

  const denied = await call({ method: 'POST', path: '/analysis/snapshot', body: { connectionId: connection.id } })
  assert.equal(denied.status, 403)
  assert.equal(denied.body.error.code, 'FORBIDDEN')

  await call({ method: 'POST', path: '/grants', body: { connectionId: connection.id } })
  const escaped = await call({ method: 'POST', path: '/analysis/snapshot', body: { connectionId: connection.id, path: '../outside.md' } })
  assert.equal(escaped.status, 400)
  assert.equal(escaped.body.error.code, 'PATH_NOT_ALLOWED')
})

test('read-only SQL is rejected before any database connection is opened', async () => {
  const { call } = await bootstrap()
  const { connection } = (await call({ method: 'POST', path: '/connections', body: connectionBody() })).body
  await call({ method: 'POST', path: '/grants', body: { connectionId: connection.id } })

  const write = await call({
    method: 'POST',
    path: '/query',
    body: { connectionId: connection.id, sql: 'update t set a = 1' },
  })
  assert.equal(write.status, 400)
  assert.equal(write.body.error.code, 'READONLY_VIOLATION')

  const mixed = await call({
    method: 'POST',
    path: '/query',
    body: { connectionId: connection.id, sql: 'select 1; delete from t' },
  })
  assert.equal(mixed.body.error.code, 'READONLY_VIOLATION')
  assert.equal(mixed.body.error.details.statementIndex, 1)
})

test('query history starts empty and can be cleared', async () => {
  const { call } = await bootstrap()
  const listed = await call({ path: '/query/history' })
  assert.equal(listed.body.ok, true)
  assert.deepEqual(listed.body.entries, [])
  const cleared = await call({ method: 'DELETE', path: '/query/history' })
  assert.equal(cleared.body.cleared, true)
})

test('export/import round-trips through HTTP without auto-granting', async () => {
  const { call } = await bootstrap()
  const first = (await call({ method: 'POST', path: '/connections', body: connectionBody({ name: 'A' }) })).body.connection
  const second = (await call({ method: 'POST', path: '/connections', body: connectionBody({ name: 'B', port: 3307 }) })).body.connection

  const exported = await call({ method: 'POST', path: '/connections/export', body: { passphrase: 'a-good-passphrase' } })
  assert.equal(exported.body.ok, true)
  assert.equal(exported.body.count, 2)
  assert.equal(exported.body.content.includes('top-secret'), false)

  await call({ method: 'DELETE', path: `/connections/${first.id}` })

  const imported = await call({
    method: 'POST',
    path: '/connections/import',
    body: { text: exported.body.content, passphrase: 'a-good-passphrase' },
  })
  assert.equal(imported.body.summary.total, 2)
  assert.equal(imported.body.summary.success, 1)
  assert.equal(imported.body.summary.skipped, 1)
  assert.equal(imported.body.connections[0].granted, false)
  assert.equal(imported.body.connections[0].id, first.id)

  const listed = await call({ path: '/connections' })
  assert.equal(listed.body.connections.length, 2)
  assert.ok(listed.body.connections.every((item) => item.hasPassword === true))
  assert.ok(listed.body.connections.every((item) => item.granted === false))
  assert.equal(second.id.length > 0, true)
})

test('import rejects a wrong passphrase and a malformed file', async () => {
  const { call } = await bootstrap()
  const wrong = await call({ method: 'POST', path: '/connections/import', body: { text: '{"format":"x"}', passphrase: 'whatever-pass' } })
  assert.equal(wrong.status, 400)
  assert.equal(wrong.body.ok, false)
  const bad = await call({ method: 'POST', path: '/connections/import', body: { text: 'not json', passphrase: 'whatever-pass' } })
  assert.equal(bad.status, 400)
})

test('git preview computes the final path and refuses non-empty targets', async () => {
  const { call } = await bootstrap()
  const parent = await tempDir('pdb-git-parent-')

  const preview = await call({
    method: 'POST',
    path: '/git/preview',
    body: { url: 'https://github.com/octocat/Hello-World.git', parentDir: parent },
  })
  assert.equal(preview.body.ok, true)
  assert.equal(preview.body.repoName, 'Hello-World')
  assert.equal(preview.body.provider, 'github')
  assert.equal(preview.body.targetPath, path.join(preview.body.parentDir, 'Hello-World'))
  assert.equal(preview.body.exists, false)
  assert.ok(Array.isArray(preview.body.warnings))

  await fs.mkdir(path.join(parent, 'Hello-World'))
  await fs.writeFile(path.join(parent, 'Hello-World', 'user.txt'), 'keep me', 'utf8')
  const blocked = await call({
    method: 'POST',
    path: '/git/preview',
    body: { url: 'https://github.com/octocat/Hello-World.git', parentDir: parent },
  })
  assert.equal(blocked.status, 409)
  assert.equal(blocked.body.error.code, 'PATH_NOT_EMPTY')
  assert.match(blocked.body.error.message, /不会覆盖/)
})

test('git preview rejects local paths and credential-bearing URLs', async () => {
  const { call } = await bootstrap()
  const parent = await tempDir('pdb-git-parent2-')
  const local = await call({ method: 'POST', path: '/git/preview', body: { url: 'file:///tmp/repo', parentDir: parent } })
  assert.equal(local.body.error.code, 'GIT_URL_INVALID')
  const token = await call({
    method: 'POST',
    path: '/git/preview',
    body: { url: 'https://user:token@github.com/a/b.git', parentDir: parent },
  })
  assert.equal(token.body.error.code, 'GIT_URL_INVALID')
})

test('git capability reports a boolean and never throws when git is absent', async () => {
  const { call } = await bootstrap()
  const response = await call({ path: '/git/capability' })
  assert.equal(response.body.ok, true)
  assert.equal(typeof response.body.git.available, 'boolean')
  if (response.body.git.available) assert.match(response.body.git.version, /\d+\.\d+/)
})

test('model tools share the grant gate and read-only guard', async () => {
  const { capture, call } = await bootstrap()
  const { connection } = (await call({ method: 'POST', path: '/connections', body: connectionBody() })).body
  const execute = (toolName, args, exec = { agent: { session: { id: SESSION_ID } } }) => {
    const tool = capture.tools.find((item) => item.name === toolName)
    assert.ok(tool, toolName)
    return tool.execute(args, exec)
  }

  const noSession = await execute('project_db_list_connections', {}, {})
  assert.equal(noSession.isError, false)
  const noSessionPayload = JSON.parse(noSession.text)
  assert.equal(noSessionPayload.ok, true)
  assert.equal(noSessionPayload.project.hasProject, false)
  assert.match(noSessionPayload.note, /没有项目目录/)

  const ungranted = await execute('project_db_schema', { connection_id: connection.id, level: 'tables' })
  assert.equal(ungranted.isError, true)
  assert.equal(JSON.parse(ungranted.text).error.code, 'FORBIDDEN')

  await call({ method: 'POST', path: '/grants', body: { connectionId: connection.id } })

  const write = await execute('project_db_query_readonly', { connection_id: connection.id, sql: 'delete from t' })
  assert.equal(write.isError, true)
  assert.equal(JSON.parse(write.text).error.code, 'READONLY_VIOLATION')

  const listed = await execute('project_db_list_connections', {})
  assert.equal(listed.isError, false)
  const payload = JSON.parse(listed.text)
  assert.equal(payload.ok, true)
  assert.equal(JSON.stringify(payload).includes('top-secret'), false)
})

test('the host connection fence is enforced before routing', async () => {
  const { capture, call } = await bootstrap()
  capture.rejection = 401
  const response = await call({ path: '/connections' })
  assert.equal(response.status, 401)
  assert.equal(response.body.ok, false)
  capture.rejection = 403
  assert.equal((await call({ path: '/connections' })).status, 403)
})

test('unknown routes return a JSON 404', async () => {
  const { call } = await bootstrap()
  const response = await call({ path: '/nope' })
  assert.equal(response.status, 404)
  assert.equal(response.body.error.code, 'NOT_FOUND')
})

test('projects endpoint lists workspace choices and follows the session by default', async () => {
  const workspaceDir = await tempDir('pdb-http-ws-')
  const otherDir = await tempDir('pdb-http-ws-other-')
  const { projectDir, call } = await bootstrap({
    workspaces: [
      { id: 'ws-1', path: workspaceDir, title: '工作区一' },
      { id: 'ws-2', path: otherDir, title: '工作区二' },
    ],
  })
  const response = await call({ path: '/projects' })
  assert.equal(response.body.ok, true)
  assert.equal(response.body.projects.length, 2)
  assert.deepEqual(
    response.body.projects.map((item) => [item.title, item.path, item.workspaceId]),
    [
      ['工作区一', workspaceDir, 'ws-1'],
      ['工作区二', otherDir, 'ws-2'],
    ],
  )
  assert.equal(response.body.current.path, projectDir)
  assert.equal(response.body.current.source, 'session')
  assert.equal(response.body.current.sessionPath, projectDir)
  assert.equal(response.body.projects.some((item) => item.current), false)
})

test('a workspace project selected in the panel scopes grants and context', async () => {
  const workspaceDir = await tempDir('pdb-http-picked-')
  const { projectDir, call } = await bootstrap({
    workspaces: [{ id: 'ws-pick', path: workspaceDir, title: '被选项目' }],
  })
  const pick = { 'x-dsh-project-path': encodeURIComponent(workspaceDir) }

  const scoped = await call({ path: '/context', headers: pick })
  assert.equal(scoped.body.project.path, workspaceDir)
  assert.equal(scoped.body.project.source, 'workspace')
  assert.equal(scoped.body.project.workspaceId, 'ws-pick')
  assert.equal(scoped.body.project.sessionPath, projectDir)

  const { connection } = (await call({ method: 'POST', path: '/connections', body: connectionBody() })).body
  await call({ method: 'POST', path: '/grants', body: { connectionId: connection.id }, headers: pick })
  const granted = await call({ path: '/connections', headers: pick })
  assert.equal(granted.body.connections[0].granted, true)
  // The same connection stays ungranted for the session project.
  const sessionSide = await call({ path: '/connections' })
  assert.equal(sessionSide.body.connections[0].granted, false)
})

test('a project path outside the allow-list is refused before any work happens', async () => {
  const { projectDir, call } = await bootstrap()
  const outsider = await tempDir('pdb-http-outsider-')
  const response = await call({
    path: '/connections',
    headers: { 'x-dsh-project-path': encodeURIComponent(outsider) },
  })
  assert.equal(response.status, 403)
  assert.equal(response.body.error.code, 'PROJECT_NOT_ALLOWED')

  // The session directory itself is always allowed.
  const accepted = await call({
    path: '/context',
    headers: { 'x-dsh-project-path': encodeURIComponent(projectDir) },
  })
  assert.equal(accepted.body.ok, true)
  assert.equal(accepted.body.project.path, projectDir)
})