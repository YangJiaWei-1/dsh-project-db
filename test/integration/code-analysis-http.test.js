import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'

import * as plugin from '../../index.js'
import { API_PREFIX } from '../../host/constants.js'
import { mockRequest, mockResponse, SESSION_ID, tempDir } from '../helpers.js'

async function bootstrap() {
  const dataDir = await tempDir('pdb-ca-http-data-')
  const projectDir = await tempDir('pdb-ca-http-project-')
  await fs.mkdir(path.join(projectDir, 'src'), { recursive: true })
  await fs.mkdir(path.join(projectDir, 'requirements'), { recursive: true })
  await fs.writeFile(path.join(projectDir, 'src', 'Order.java'), 'class Order {}\n')
  await fs.writeFile(path.join(projectDir, 'requirements', '需求.md'), '# 需求\n')
  const capture = {}
  const ctx = {
    effect(fn) {
      const dispose = fn()
      return () => {
        if (typeof dispose === 'function') dispose()
      }
    },
    get() {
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
    tools: { register() {} },
    connection: { requestRejection() {} },
    logger: { info() {}, warn() {}, error() {} },
  }
  plugin.apply(ctx, { dataDir })
  const call = async ({ method = 'POST', route, body = {}, session = SESSION_ID } = {}) => {
    const req = mockRequest({
      method,
      url: `${API_PREFIX}${route}`,
      headers: session ? { 'x-dsh-session-id': session } : {},
      body,
    })
    const res = mockResponse()
    await capture.server.handler(req, res.res)
    return { status: res.state.statusCode, body: res.json }
  }
  return { projectDir, call }
}

test('code-analysis routes validate the project and browse the tree', async () => {
  const { call } = await bootstrap()
  const browse = await call({ route: '/code-analysis/browse', body: { path: '', mode: 'dir' } })
  assert.equal(browse.status, 200)
  assert.equal(browse.body.ok, true)
  const names = browse.body.entries.map((entry) => entry.name)
  assert.deepEqual(names, ['requirements', 'src'])

  const noProject = await call({ route: '/code-analysis/browse', body: {}, session: 'missing-session' })
  assert.equal(noProject.status, 409)
  assert.equal(noProject.body.error.code, 'NO_PROJECT_CONTEXT')

  const missingInput = await call({ route: '/code-analysis/inspect', body: { codeFolder: 'src', requirementFile: '' } })
  assert.equal(missingInput.status, 400)
  assert.equal(missingInput.body.error.code, 'CODE_ANALYSIS_INPUT_REQUIRED')
})

test('prepare -> state -> module-prompt -> tasks/session over HTTP', async () => {
  const { call, projectDir } = await bootstrap()
  const inputs = { codeFolder: 'src', requirementFile: 'requirements/需求.md' }

  const inspected = await call({ route: '/code-analysis/inspect', body: inputs })
  assert.equal(inspected.status, 200)
  assert.equal(inspected.body.codeFolder.rel, 'src')
  assert.equal(inspected.body.scan.files, 1)

  const prepared = await call({ route: '/code-analysis/prepare', body: inputs })
  assert.equal(prepared.status, 200)
  const task = prepared.body.task
  assert.match(task.taskId, /^ca-\d{8}-\d{6}-[a-z0-9]{4}$/)
  assert.equal(prepared.body.taskCard.includes(task.taskId), true)
  assert.equal(prepared.body.output.rel.includes('代码分析/'), true)

  const outputAbs = path.join(projectDir, ...prepared.body.output.rel.split('/'))
  const moduleAbs = path.join(outputAbs, '功能模块', '特殊功能模块', '每日对账')
  await fs.mkdir(moduleAbs, { recursive: true })
  await fs.writeFile(path.join(outputAbs, '00-代码结构分析.md'), '# 结构\n')
  await fs.writeFile(path.join(moduleAbs, '00-功能综述.md'), '# 每日对账\n')
  await fs.writeFile(path.join(moduleAbs, '接口分析.md'), '# 接口\n')
  await fs.writeFile(
    path.join(outputAbs, 'manifest.json'),
    JSON.stringify({
      schema: 'dsh-code-analysis.manifest/1',
      taskId: task.taskId,
      generatedAt: '2026-11-24T00:00:00.000Z',
      source: { codeFolder: 'src', requirementFile: 'requirements/需求.md' },
      structureFile: '00-代码结构分析.md',
      subfunctions: [
        {
          kind: 'special',
          specialKind: 'scheduled',
          name: '每日对账',
          dir: '功能模块/特殊功能模块/每日对账',
          match: 'matched',
          steps: [],
        },
      ],
    }),
  )

  const state = await call({ route: '/code-analysis/state', body: { taskId: task.taskId } })
  assert.equal(state.status, 200)
  assert.equal(state.body.mode, 'manifest')
  assert.equal(state.body.subfunctions[0].kind, 'special')
  assert.equal(state.body.subfunctions[0].status, 'done')

  const prompt = await call({
    route: '/code-analysis/module-prompt',
    body: { taskId: task.taskId, dir: '功能模块/特殊功能模块/每日对账' },
  })
  assert.equal(prompt.status, 200)
  assert.equal(prompt.body.existing, true)
  assert.equal(prompt.body.prompt.includes('{{'), false)
  assert.equal(prompt.body.prompt.includes('每日对账'), true)

  const recorded = await call({
    route: '/code-analysis/tasks/session',
    body: { taskId: task.taskId, scope: 'structure', sessionId: 'session-1', status: 'sent' },
  })
  assert.equal(recorded.status, 200)
  assert.equal(recorded.body.task.structureSessionStatus, 'submitted')

  const list = await call({ route: '/code-analysis/tasks', body: {} })
  assert.equal(list.status, 200)
  assert.equal(list.body.tasks.length, 1)
})

test('invalid task ids are rejected without touching the store', async () => {
  const { call } = await bootstrap()
  const bad = await call({ route: '/code-analysis/state', body: { taskId: '../x' } })
  assert.equal(bad.status, 400)
  assert.equal(bad.body.error.code, 'INVALID_INPUT')
})