import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'

import { createOutputRoot, normalizeRelPath, slugifyRequirement } from '../../host/code-analysis/safe-path.js'
import { renderFirstPrompt, renderModulePrompt } from '../../host/code-analysis/prompt-builder.js'
import { readState, validateManifest } from '../../host/code-analysis/manifest.js'
import { CodeAnalysisStore } from '../../host/code-analysis/store.js'
import { tempDir } from '../helpers.js'

test('normalizeRelPath accepts posix subpaths and rejects escapes', () => {
  assert.equal(normalizeRelPath('src/main/java'), 'src/main/java')
  assert.equal(normalizeRelPath('src\\main\\java'), 'src/main/java')
  assert.equal(normalizeRelPath('./src//main/'), 'src/main')
  assert.equal(normalizeRelPath('', { allowEmpty: true }), '')
  for (const bad of ['../etc', 'src/../../x', '/abs/path', 'C:/Windows', 'src/aux', 'src/file./x', 'src/name /x']) {
    assert.throws(() => normalizeRelPath(bad), (error) => error?.code === 'PATH_ESCAPE', bad)
  }
})

test('slugifyRequirement keeps readable names and strips reserved characters', () => {
  assert.equal(slugifyRequirement('组织显示全路径'), '组织显示全路径')
  assert.equal(slugifyRequirement('a/b:c*?'), 'a_b_c')
  assert.equal(slugifyRequirement('CON'), '_CON')
  assert.equal(slugifyRequirement('  ...  '), '需求')
})

test('createOutputRoot creates 代码分析/<slug>-<stamp> and retries collisions', async () => {
  const root = await tempDir('pdb-ca-output-')
  const now = new Date('2026-11-24T14:30:12')
  const first = await createOutputRoot(root, '组织显示全路径', { now })
  assert.equal(first.relFromCodeRoot, '代码分析/组织显示全路径-20261124-143012')
  assert.equal((await fs.stat(first.abs)).isDirectory(), true)
  const second = await createOutputRoot(root, '组织显示全路径', { now })
  assert.equal(second.relFromCodeRoot, '代码分析/组织显示全路径-20261124-143012-2')
})

test('prompt builders replace every placeholder and fail closed', () => {
  const first = renderFirstPrompt({
    projectPath: 'D:/proj',
    codeFolder: 'src',
    requirementFile: 'req/需求.md',
    outputDir: 'src/代码分析/需求-20261124-143012',
    taskId: 'ca-20261124-143012-abcd',
  })
  assert.equal(first.text.includes('{{'), false)
  assert.equal(first.text.includes('D:/proj'), true)
  assert.equal(first.version, 'code-analysis.prompt/1')
  assert.throws(
    () => renderFirstPrompt({ projectPath: 'D:/proj' }),
    (error) => error?.code === 'PROMPT_RENDER_FAILED',
  )

  const modulePrompt = renderModulePrompt({
    projectPath: 'D:/proj',
    codeFolder: 'src',
    requirementFile: 'req/需求.md',
    outputDir: 'src/代码分析/需求-20261124-143012',
    taskId: 'ca-20261124-143012-abcd',
    moduleDir: '功能模块/特殊功能模块/每日对账',
    summaryFile: '功能模块/特殊功能模块/每日对账/00-功能综述.md',
    interfaceFile: '功能模块/特殊功能模块/每日对账/接口分析.md',
    baseline: 'HEAD abc123（工作区有未提交改动）',
  })
  assert.equal(modulePrompt.text.includes('{{'), false)
  assert.equal(modulePrompt.text.includes('每日对账'), true)
  assert.equal(modulePrompt.text.includes('HEAD abc123'), true)
})

test('manifest validation drops bad entries and falls back to directories', async () => {
  const outputRoot = await tempDir('pdb-ca-manifest-')
  const goodDir = '功能模块/业务功能模块/订单查询'
  const specialDir = '功能模块/特殊功能模块/每日对账'
  await fs.mkdir(path.join(outputRoot, ...goodDir.split('/')), { recursive: true })
  await fs.mkdir(path.join(outputRoot, ...specialDir.split('/')), { recursive: true })
  await fs.writeFile(path.join(outputRoot, ...goodDir.split('/'), '00-功能综述.md'), '# 订单查询\n')
  await fs.writeFile(path.join(outputRoot, ...specialDir.split('/'), '01-提交.md'), '# 提交\n')

  const manifestRaw = {
    schema: 'dsh-code-analysis.manifest/1',
    taskId: 'ca-20261124-143012-abcd',
    generatedAt: '2026-11-24T00:00:00.000Z',
    source: { codeFolder: 'src', requirementFile: 'req/需求.md' },
    structureFile: '00-代码结构分析.md',
    subfunctions: [
      {
        kind: 'business',
        name: '订单查询',
        dir: goodDir,
        match: 'matched',
        domain: '订单',
        requirementRefs: ['需求 1.1'],
        codeRefs: ['OrderController.java:20'],
        steps: [],
      },
      {
        kind: 'special',
        specialKind: 'workflow',
        name: '每日对账',
        dir: specialDir,
        match: 'matched',
        steps: [{ name: '提交', file: '01-提交.md' }],
      },
      { kind: 'business', name: '越界', dir: '../evil', match: 'matched' },
    ],
  }
  const valid = await validateManifest(manifestRaw, outputRoot)
  await fs.writeFile(path.join(outputRoot, 'manifest.json'), JSON.stringify(manifestRaw))
  assert.equal(valid.ok, true)
  assert.deepEqual(valid.entries.map((entry) => entry.name), ['订单查询', '每日对账'])
  assert.equal(valid.entries[1].steps[0].file, '01-提交.md')
  assert.equal(valid.warnings.length, 1)

  await fs.writeFile(path.join(outputRoot, ...specialDir.split('/'), '接口分析.md'), '# 接口\n')
  const state = await readState(outputRoot, { now: () => Date.now() })
  assert.equal(state.mode, 'manifest')
  assert.equal(state.subfunctions.length, 2)
  assert.equal(state.subfunctions.find((item) => item.name === '每日对账').status, 'done')
  assert.equal(state.subfunctions.find((item) => item.name === '订单查询').status, 'unanalyzed')

  await fs.rm(path.join(outputRoot, 'manifest.json'), { force: true })
  const directoryMode = await readState(outputRoot, { now: () => Date.now() })
  assert.equal(directoryMode.mode, 'directory')
  assert.equal(directoryMode.subfunctions.length, 2)
})

test('store partitions tasks by project and rejects unknown patches', async () => {
  const dir = await tempDir('pdb-ca-store-')
  const store = new CodeAnalysisStore({ file: path.join(dir, 'tasks.json') })
  const base = { schema: 'dsh-code-analysis.task/1', createdAt: '2026-11-24T00:00:00.000Z', updatedAt: '2026-11-24T00:00:00.000Z' }
  await store.create({ ...base, taskId: 'ca-20261124-143012-aaaa', projectKey: 'p1', requirementName: 'A' })
  await store.create({ ...base, taskId: 'ca-20261124-143012-bbbb', projectKey: 'p2', requirementName: 'B' })
  assert.equal((await store.list('p1')).length, 1)
  assert.equal((await store.list('p2'))[0].requirementName, 'B')
  const patched = await store.patch('p1', 'ca-20261124-143012-aaaa', (draft) => ({ structureSessionStatus: 'submitted' }))
  assert.equal(patched.structureSessionStatus, 'submitted')
  await assert.rejects(
    () => store.patch('p1', 'ca-20261124-143012-bbbb', () => ({})),
    (error) => error?.code === 'TASK_NOT_FOUND',
  )
})