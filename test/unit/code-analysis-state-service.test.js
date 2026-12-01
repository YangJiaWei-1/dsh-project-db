/**
 * End-to-end service tests for the code-analysis host: a temporary project is
 * inspected, prepared, then filled with the artifacts the prompt would write.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { CodeAnalysisService } from '../../host/code-analysis/state-service.js'

async function project() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-code-analysis-'))
  await fs.mkdir(path.join(root, 'src', 'app'), { recursive: true })
  await fs.mkdir(path.join(root, 'requirements'), { recursive: true })
  await fs.mkdir(path.join(root, 'node_modules', 'junk'), { recursive: true })
  await fs.writeFile(path.join(root, 'src', 'app', 'Order.java'), 'class Order {}\n')
  await fs.writeFile(path.join(root, 'src', 'app', 'OrderService.java'), 'class OrderService {}\n')
  await fs.writeFile(path.join(root, 'node_modules', 'junk', 'x.js'), 'x\n')
  await fs.writeFile(path.join(root, 'requirements', '订单需求.md'), '# 订单\n创建订单。\n')
  return root
}

function service(dataDir) {
  const audit = {
    records: [],
    async track(base, operation) {
      this.records.push(base)
      return operation()
    },
  }
  const logger = { info() {}, warn() {}, error() {} }
  return { service: new CodeAnalysisService({ dataDir, audit, logger }), audit }
}

test('inspect rejects a missing input pair', async () => {
  const root = await project()
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-code-analysis-data-'))
  const { service: svc } = service(dataDir)
  await assert.rejects(
    () => svc.inspect({ codeFolder: '', requirementFile: '' }, { projectPath: root, projectKey: 'p1' }),
    (error) => error.code === 'CODE_ANALYSIS_INPUT_REQUIRED',
  )
  await assert.rejects(
    () => svc.inspect({ codeFolder: 'src', requirementFile: '' }, { projectPath: root, projectKey: 'p1' }),
    (error) => error.code === 'CODE_ANALYSIS_INPUT_REQUIRED',
  )
  await assert.rejects(
    () => svc.inspect({ codeFolder: '', requirementFile: 'requirements/订单需求.md' }, { projectPath: root, projectKey: 'p1' }),
    (error) => error.code === 'CODE_ANALYSIS_INPUT_REQUIRED',
  )
})

test('inspect scans source without node_modules and returns a Git baseline', async () => {
  const root = await project()
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-code-analysis-data-'))
  const { service: svc, audit } = service(dataDir)
  const result = await svc.inspect(
    { codeFolder: 'src', requirementFile: 'requirements/订单需求.md' },
    { projectPath: root, projectKey: 'p1' },
  )
  assert.equal(result.codeFolder.rel, 'src')
  assert.equal(result.requirementFile.rel, 'requirements/订单需求.md')
  assert.equal(result.scan.files, 2)
  assert.equal(result.scan.bytes > 0, true)
  assert.equal(result.git.git, false)
  assert.deepEqual(result.outputs, [])
  assert.equal(audit.records[0].action, 'codeAnalysis.inspect')
})

test('prepare creates a task, then state follows the generated manifest', async () => {
  const root = await project()
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-code-analysis-data-'))
  const { service: svc } = service(dataDir)
  const ctx = { projectPath: root, projectKey: 'p1' }
  const prepared = await svc.prepare(
    { codeFolder: 'src', requirementFile: 'requirements/订单需求.md' },
    ctx,
  )
  assert.match(prepared.task.taskId, /^ca-\d{8}-\d{6}-[a-z0-9]{4}$/)
  assert.equal(prepared.output.rel.includes('代码分析/订单需求-'), true)
  assert.equal(prepared.taskCard.includes(prepared.task.taskId), true)
  await fs.access(prepared.output.abs)

  const empty = await svc.state({ taskId: prepared.task.taskId }, ctx)
  assert.equal(empty.phase, 'idle')
  assert.equal(empty.mode, 'none')
  assert.equal(empty.subfunctions.length, 0)

  const moduleDir = path.join(prepared.output.abs, '功能模块', '业务功能模块', '订单创建')
  await fs.writeFile(path.join(prepared.output.abs, '00-代码结构分析.md'), '# 结构\n')
  await fs.mkdir(moduleDir, { recursive: true })
  await fs.writeFile(path.join(moduleDir, '00-功能综述.md'), '# 订单创建\n')
  await fs.writeFile(path.join(moduleDir, '接口分析.md'), '# 接口\n')
  await fs.writeFile(path.join(moduleDir, '01-创建.md'), '# 步骤\n')
  await fs.writeFile(
    path.join(prepared.output.abs, 'manifest.json'),
    JSON.stringify({
      schema: 'dsh-code-analysis.manifest/1',
      taskId: prepared.task.taskId,
      generatedAt: '2026-11-24T00:00:00.000Z',
      source: { codeFolder: 'src', requirementFile: 'requirements/订单需求.md' },
      structureFile: '00-代码结构分析.md',
      subfunctions: [
        {
          kind: 'business',
          name: '订单创建',
          dir: '功能模块/业务功能模块/订单创建',
          domain: '订单',
          description: '创建订单',
          requirementRefs: ['订单需求'],
          codeRefs: ['src/app/OrderService.java'],
          match: 'matched',
          steps: [{ name: '创建', file: '01-创建.md' }],
        },
      ],
    }),
  )

  const ready = await svc.state({ taskId: prepared.task.taskId }, ctx)
  assert.equal(ready.mode, 'manifest')
  assert.equal(ready.phase, 'ready')
  assert.equal(ready.counts.total, 1)
  assert.equal(ready.subfunctions[0].status, 'done')
  assert.equal(ready.subfunctions[0].steps[0].file, '01-创建.md')
  assert.equal(ready.subfunctions[0].steps[0].exists, true)

  const prompt = await svc.modulePrompt(
    { taskId: prepared.task.taskId, dir: '功能模块/业务功能模块/订单创建' },
    ctx,
  )
  assert.equal(prompt.prompt.includes('订单创建'), true)
  assert.equal(prompt.prompt.includes('{{'), false)
  assert.equal(prompt.outputFile.rel.endsWith('接口分析.md'), true)
  assert.equal(prompt.existing, true)
})

test('recordSession normalises sent and stores module sessions', async () => {
  const root = await project()
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-code-analysis-data-'))
  const { service: svc } = service(dataDir)
  const ctx = { projectPath: root, projectKey: 'p1' }
  const prepared = await svc.prepare(
    { codeFolder: 'src', requirementFile: 'requirements/订单需求.md' },
    ctx,
  )
  await svc.recordSession(
    { taskId: prepared.task.taskId, scope: 'structure', sessionId: 'session-structure', status: 'sent' },
    ctx,
  )
  await svc.recordSession(
    {
      taskId: prepared.task.taskId,
      scope: 'module',
      dir: '功能模块/业务功能模块/订单创建',
      sessionId: 'session-module',
      status: 'prefilled',
    },
    ctx,
  )
  const stored = await svc.state({ taskId: prepared.task.taskId }, ctx)
  assert.equal(stored.task.structureSessionStatus, 'submitted')
  const list = await svc.listTasks(ctx)
  assert.equal(list.tasks.length, 1)
})

test('a path outside the project is rejected', async () => {
  const root = await project()
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'outside-project-'))
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-code-analysis-data-'))
  const { service: svc } = service(dataDir)
  await assert.rejects(
    () => svc.inspect({ codeFolder: 'src', requirementFile: path.join(outside, 'x.md') }, { projectPath: root, projectKey: 'p1' }),
    (error) => error.code === 'CODE_FOLDER_OUTSIDE_PROJECT' || error.code === 'PATH_ESCAPE' || error.code === 'REQUIREMENT_FILE_INVALID',
  )
})