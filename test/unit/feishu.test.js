import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import * as plugin from '../../index.js'
import { API_PREFIX } from '../../host/constants.js'
import { FeishuBase } from '../../host/feishu/base.js'
import { FeishuCapability } from '../../host/feishu/capability.js'
import { FeishuDocs } from '../../host/feishu/docs.js'
import { FeishuInspector } from '../../host/feishu/inspect.js'
import { extractLastJson, parseNdjson } from '../../host/feishu/json.js'
import { docKey, parseLocator, parseFeishuUrl, tokenSuffix } from '../../host/feishu/link.js'
import { FeishuRunner } from '../../host/feishu/runner.js'
import { FeishuService } from '../../host/feishu/service.js'
import { FeishuStore } from '../../host/feishu/store.js'
import { AuditService } from '../../host/audit/audit-service.js'
import { mockRequest, mockResponse, SESSION_ID, tempDir } from '../helpers.js'

const FIXTURE = fileURLToPath(new URL('../fixtures/fake-lark-cli.js', import.meta.url))
const PROJECT = { projectKey: 'test-project', projectPath: 'D:/demo/project', hasProject: true }
const DOCX_URL = 'https://example.feishu.cn/docx/doccnFakeDocToken'
const WIKI_URL = 'https://example.feishu.cn/wiki/wikcnFakeNodeToken'
const BASE_URL = 'https://example.feishu.cn/base/bascnFakeBaseToken'
const BASE_URL_WITH_TABLE = 'https://example.feishu.cn/base/bascnFakeBaseToken?table=tblFake1&view=vewFake1'
const SILENT_LOGGER = { info() {}, warn() {}, error() {}, debug() {} }

async function makeEnv({ scopes = '', revision = 41 } = {}) {
  const root = await tempDir('pdb-feishu-')
  const store = new FeishuStore({ root })
  await store.updateSettings({ cliPath: FIXTURE })
  const audit = new AuditService({ file: path.join(root, 'audit.jsonl'), logger: SILENT_LOGGER })
  const capability = new FeishuCapability({ logger: SILENT_LOGGER, override: FIXTURE })
  const runner = new FeishuRunner({ capability, logger: SILENT_LOGGER })
  const inspector = new FeishuInspector({ runner, logger: SILENT_LOGGER })
  const docs = new FeishuDocs({ runner, logger: SILENT_LOGGER })
  const base = new FeishuBase({ runner, logger: SILENT_LOGGER, artifactDir: store.artifactDir })
  const feishu = new FeishuService({ store, audit, capability, runner, inspector, docs, base, logger: SILENT_LOGGER })
  if (scopes !== '') process.env.FAKE_LARK_SCOPES = scopes
  else delete process.env.FAKE_LARK_SCOPES
  process.env.FAKE_LARK_REVISION = String(revision)
  return { root, store, audit, capability, runner, inspector, docs, base, feishu }
}

async function rejects(promise, code) {
  try {
    await promise
  } catch (error) {
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`)
    return error
  }
  assert.fail(`expected rejection with ${code}`)
}

test('json helpers recover the last real payload from chatty CLI output', () => {
  const text = [
    'info: resolved profile default',
    '{"ok":true,"data":{"step":1}}',
    'warn: retrying',
    '{"ok":false,"error":{"message":"boom"}}',
  ].join('\n')
  assert.deepEqual(extractLastJson(text).value, { ok: false, error: { message: 'boom' } })
  assert.equal(extractLastJson('no json here'), null)
  assert.deepEqual(parseNdjson('{"a":1}\nnot json\n{"b":2}\n'), [{ a: 1 }, { b: 2 }])
})

test('link helpers map Feishu URLs and bare tokens without trusting the input', () => {
  const docx = parseFeishuUrl(DOCX_URL)
  assert.equal(docx.type, 'docx')
  assert.equal(docx.token, 'doccnFakeDocToken')
  assert.equal(parseFeishuUrl(`${DOCX_URL}#share-abc`).fragment, 'share-abc')

  const locator = parseLocator('bascnFakeBaseToken', { bareTokenType: 'bitable' })
  assert.equal(locator.kind, 'token')
  assert.equal(docKey(locator.type, locator.token), 'bitable:bascnFakeBaseToken')
  assert.equal(tokenSuffix('doccnFakeDocToken'), 'DocToken'.slice(-6))

  assert.throws(() => parseLocator('https://example.com/docx/abc'), { code: 'FEISHU_UNSUPPORTED' })
  assert.throws(() => parseLocator('abc'), { code: 'INVALID_INPUT' })

  // A pasted Bitable link keeps its ?table=/?view= hints so the panel can open it directly.
  const hinted = parseLocator(BASE_URL_WITH_TABLE)
  assert.equal(hinted.type, 'bitable')
  assert.equal(hinted.token, 'bascnFakeBaseToken')
  assert.equal(hinted.tableId, 'tblFake1')
  assert.equal(hinted.viewId, 'vewFake1')
  const plain = parseLocator(BASE_URL)
  assert.equal(plain.tableId, '')
  assert.equal(plain.viewId, '')
  assert.equal(parseLocator(DOCX_URL).tableId, '')
})

test('capability reports CLI version, login identity and the missing search scope', async () => {
  const env = await makeEnv()
  const capability = await env.capability.check({ force: true })
  assert.equal(capability.available, true)
  assert.equal(capability.version, '1.0.100')
  assert.equal(capability.auth.ready, true)
  assert.equal(capability.auth.userName, '测试用户')
  assert.equal(capability.features.docRead, true)
  assert.equal(capability.features.search, false)
  assert.deepEqual(capability.auth.missingScopes, ['search:docs:read'])
})

test('inspect resolves docx metadata and unwraps wiki nodes to the real object', async () => {
  const env = await makeEnv()
  const doc = await env.feishu.inspect({ input: DOCX_URL })
  assert.equal(doc.type, 'docx')
  assert.equal(doc.flow, 'doc')
  assert.equal(doc.title, '测试文档')
  assert.equal(doc.docKey, 'docx:doccnFakeDocToken')
  assert.equal(doc.tokenSuffix.length, 6)
  assert.equal(doc.wiki, null)

  const wiki = await env.feishu.inspect({ input: WIKI_URL })
  assert.equal(wiki.rawType, 'wiki')
  assert.equal(wiki.type, 'bitable')
  assert.equal(wiki.flow, 'base')
  assert.equal(wiki.token, 'bascnFakeBaseToken')
  assert.equal(wiki.wiki.nodeToken, 'wikcnFakeNodeToken')
  assert.equal(wiki.docKey, 'bitable:bascnFakeBaseToken')
  assert.equal(wiki.tableId, '')

  // Bitable links carry table/view hints; the panel uses them to auto-open data.
  const hinted = await env.feishu.inspect({ input: BASE_URL_WITH_TABLE })
  assert.equal(hinted.flow, 'base')
  assert.equal(hinted.tableId, 'tblFake1')
  assert.equal(hinted.viewId, 'vewFake1')
  const plainBase = await env.feishu.inspect({ input: BASE_URL })
  assert.equal(plainBase.flow, 'base')
  assert.equal(plainBase.tableId, '')
  assert.equal(plainBase.viewId, '')
})

test('a Bitable link is rejected by the document surface with an actionable message', async () => {
  const env = await makeEnv({ scopes: 'docs:document.content:read' })
  await assert.rejects(
    env.feishu.readDoc({ project: PROJECT, input: BASE_URL, confirm: true }),
    (error) => error.code === 'FEISHU_UNSUPPORTED' && /多维表格/.test(error.message),
  )
  await assert.rejects(
    env.feishu.baseTables({ project: PROJECT, input: DOCX_URL }),
    (error) => error.code === 'FEISHU_UNSUPPORTED' && /文档读取/.test(error.message),
  )
})

test('reading a document requires a one-time confirmation then is remembered', async () => {
  const env = await makeEnv()
  const denied = await rejects(env.feishu.readDoc({ project: PROJECT, input: DOCX_URL }), 'FEISHU_CONFIRM_REQUIRED')
  assert.equal(denied.details.kind, 'read-confirm')

  const result = await env.feishu.readDoc({ project: PROJECT, input: DOCX_URL, confirm: true })
  assert.match(result.content, /项目背景正文/)
  assert.equal(result.revisionId, 41)
  assert.equal(result.doc.type, 'docx')
  assert.equal(result.doc.tokenSuffix.length, 6)
  assert.equal(result.contentLength > 0, true)

  const again = await env.feishu.readDoc({ project: PROJECT, docKey: result.doc.docKey })
  assert.equal(again.revisionId, 41)
  assert.match(again.content, /方案正文/)
})

test('outline / section scopes and history stay available to authorised readers', async () => {
  const env = await makeEnv()
  const outline = await env.feishu.readDoc({ project: PROJECT, input: DOCX_URL, scope: 'outline', confirm: true })
  assert.equal(outline.scope, 'outline')
  assert.ok(outline.outline.length >= 2)
  assert.match(outline.outline[0].text, /背景/)

  const section = await env.feishu.readDoc({ project: PROJECT, input: DOCX_URL, scope: 'section', keyword: '目标' })
  assert.match(section.content, /<excerpt/)
  assert.equal(section.revisionId, 41)

  const history = await env.feishu.docHistory({ project: PROJECT, input: DOCX_URL })
  assert.equal(history.entries.length, 1)
  assert.equal(history.entries[0].historyVersionId, '7000000000000001')
})

test('disabling the feature blocks reads and writes immediately', async () => {
  const env = await makeEnv()
  await env.feishu.updateSettings({ patch: { enabled: false } })
  await rejects(env.feishu.readDoc({ project: PROJECT, input: DOCX_URL, confirm: true }), 'FEISHU_READ_DISABLED')
  await rejects(
    env.feishu.writeDoc({ project: PROJECT, input: DOCX_URL, command: 'append', content: '<p>x</p>', confirm: true }),
    'FEISHU_WRITE_DISABLED',
  )
})

test('search enforces the 30 character limit and reports the missing scope', async () => {
  const env = await makeEnv()
  await rejects(env.feishu.search({ project: PROJECT, query: 'a'.repeat(31) }), 'INVALID_INPUT')
  const error = await rejects(env.feishu.search({ project: PROJECT, query: '周报' }), 'FEISHU_SCOPE_MISSING')
  assert.equal(error.details.scope, 'search:docs:read')

  const withScope = await makeEnv({ scopes: 'docs:document.content:read search:docs:read' })
  const result = await withScope.feishu.search({ project: PROJECT, query: '周报' })
  assert.equal(result.results.length, 2)
  assert.equal(result.hasMore, true)
  // Drive Search v2: result_meta + <h> highlights are normalised for the panel.
  const [doc, wiki] = result.results
  assert.equal(doc.title, '项目周报')
  assert.equal(doc.type, 'docx')
  assert.equal(doc.wiki, false)
  assert.equal(doc.editTime, '2026-03-24T10:00:00+08:00')
  assert.equal(doc.ownerId, 'ou_fake_user')
  assert.match(doc.url, /docx\/doccnFakeDocToken/)
  assert.equal(doc.summary, '本周进展与风险')
  assert.equal(wiki.wiki, true)
  assert.equal(wiki.type, 'bitable')
  assert.match(wiki.url, /wiki\/wikcnFakeNodeToken/)
})

test('dry-run previews the write request without touching the document', async () => {
  const env = await makeEnv({ scopes: 'docs:document.content:read search:docs:read' })
  await env.feishu.setGrant({ project: PROJECT, input: DOCX_URL, level: 'write' })
  await env.feishu.readDoc({ project: PROJECT, input: DOCX_URL, scope: 'outline', confirm: true })
  const preview = await env.feishu.writeDoc({
    project: PROJECT,
    input: DOCX_URL,
    command: 'append',
    content: '<p>预演</p>',
    confirm: true,
    dryRun: true,
  })
  assert.equal(preview.dryRun, true)
  assert.equal(preview.result, 'dry_run')
  assert.equal(preview.rollbackId, '')
  assert.equal(preview.request.length, 1)
  assert.match(preview.request[0].url, /documents\/doccnFakeDocToken/)
  assert.equal((await env.store.listRollbacks(PROJECT.projectKey)).length, 0)
})

test('document writes need a write grant plus a per-request confirmation', async () => {
  const env = await makeEnv()
  await rejects(
    env.feishu.writeDoc({ project: PROJECT, input: DOCX_URL, command: 'append', content: '<p>hi</p>', confirm: true }),
    'FEISHU_GRANT_REQUIRED',
  )

  const granted = await env.feishu.setGrant({ project: PROJECT, input: DOCX_URL, level: 'write' })
  assert.equal(granted.grant.level, 'write')
  assert.equal(granted.grant.hasToken, true)
  assert.equal(granted.grant.token, undefined)

  const confirm = await rejects(
    env.feishu.writeDoc({ project: PROJECT, input: DOCX_URL, command: 'append', content: '<p>hi</p>' }),
    'FEISHU_CONFIRM_REQUIRED',
  )
  assert.equal(confirm.details.kind, 'write-confirm')

  const written = await env.feishu.writeDoc({
    project: PROJECT,
    input: DOCX_URL,
    command: 'append',
    content: '<p>hi</p>',
    expectedRevisionId: 41,
    confirm: true,
  })
  assert.equal(written.result, 'success')
  assert.equal(written.previousRevisionId, 41)
  assert.equal(written.revisionId, 42)
  assert.ok(written.rollbackId)

  const rollbacks = await env.store.listRollbacks(PROJECT.projectKey)
  assert.equal(rollbacks.length, 1)
  assert.equal(rollbacks[0].command, 'append')
  assert.equal(rollbacks[0].status, 'available')

  const conflict = await rejects(
    env.feishu.writeDoc({ project: PROJECT, input: DOCX_URL, command: 'append', content: '<p>hi</p>', expectedRevisionId: 7, confirm: true }),
    'FEISHU_REVISION_CONFLICT',
  )
  assert.equal(conflict.details.currentRevisionId, 41)

  const auditText = JSON.stringify(await env.audit.readRecent({ limit: 50 }))
  assert.match(auditText, /feishu\.doc\.write/)
  assert.ok(!auditText.includes('doccnFakeDocToken'), 'audit must not store full tokens')
})

test('whole-document overwrite stays disabled until explicitly allowed', async () => {
  const env = await makeEnv()
  await env.feishu.setGrant({ project: PROJECT, input: DOCX_URL, level: 'write' })
  const error = await rejects(
    env.feishu.writeDoc({ project: PROJECT, input: DOCX_URL, command: 'overwrite', content: '<p>x</p>', confirm: true }),
    'FEISHU_WRITE_DISABLED',
  )
  assert.equal(error.details.command, 'overwrite')

  await env.feishu.updateSettings({ patch: { allowOverwrite: true } })
  const written = await env.feishu.writeDoc({ project: PROJECT, input: DOCX_URL, command: 'overwrite', content: '<p>x</p>', confirm: true })
  assert.equal(written.result, 'success')
})

test('a document write can be reverted through the recorded rollback credential', async () => {
  const env = await makeEnv()
  await env.feishu.setGrant({ project: PROJECT, input: DOCX_URL, level: 'write' })
  const written = await env.feishu.writeDoc({ project: PROJECT, input: DOCX_URL, command: 'append', content: '<p>hi</p>', confirm: true })
  const reverted = await env.feishu.revertDoc({ project: PROJECT, rollbackId: written.rollbackId, confirm: true })
  assert.equal(reverted.status, 'done')
  assert.equal(reverted.historyVersionId, '7000000000000001')

  const [record] = await env.store.listRollbacks(PROJECT.projectKey)
  assert.equal(record.status, 'reverted')
  await rejects(env.feishu.revertDoc({ project: PROJECT, rollbackId: written.rollbackId, confirm: true }), 'FEISHU_ROLLBACK_UNAVAILABLE')
})

test('a Bitable first read asks for confirmation, then the same link opens its data', async () => {
  const env = await makeEnv()
  await rejects(env.feishu.baseTables({ project: PROJECT, input: BASE_URL_WITH_TABLE }), 'FEISHU_CONFIRM_REQUIRED')
  const confirmed = await env.feishu.confirmRead({ project: PROJECT, input: BASE_URL_WITH_TABLE })
  assert.equal(confirmed.docKey, 'bitable:bascnFakeBaseToken')

  const tables = await env.feishu.baseTables({ project: PROJECT, input: BASE_URL_WITH_TABLE })
  assert.equal(tables.tables[0].tableId, 'tblFake1')
  const records = await env.feishu.baseRecords({ project: PROJECT, input: BASE_URL_WITH_TABLE, tableId: 'tblFake1' })
  assert.equal(records.records.length, 2)
})

test('bitable reads inline rows, expose artifacts and keep paging state', async () => {
  const env = await makeEnv()
  const tables = await env.feishu.baseTables({ project: PROJECT, input: BASE_URL, confirm: true })
  assert.equal(tables.tables[0].tableId, 'tblFake1')

  const fields = await env.feishu.baseFields({ project: PROJECT, input: BASE_URL, tableId: 'tblFake1' })
  assert.deepEqual(fields.fields.map((field) => field.name), ['任务', '状态', '计算列'])
  assert.equal(fields.fields[1].type, 'select')

  const records = await env.feishu.baseRecords({ project: PROJECT, input: BASE_URL, tableId: 'tblFake1', limit: 50 })
  assert.equal(records.records.length, 2)
  assert.equal(records.recordCount, 2)
  assert.deepEqual(records.fields.map((field) => field.name), ['任务', '状态', '计算列'])
  assert.equal(records.records[0].record_id, 'recFake1')
  const artifact = path.resolve(records.artifact.path)
  assert.ok(artifact.endsWith('.ndjson'))
})

test('bitable writes convert cell values, reject unknown options and snapshot for rollback', async () => {
  const env = await makeEnv()
  await env.feishu.setGrant({ project: PROJECT, input: BASE_URL, level: 'write' })

  await rejects(
    env.feishu.writeBase({ project: PROJECT, input: BASE_URL, tableId: 'tblFake1', operation: 'create', records: [{ 状态: 'Unknown' }], confirm: true }),
    'FEISHU_FIELD_TYPE_MISMATCH',
  )
  await rejects(
    env.feishu.writeBase({ project: PROJECT, input: BASE_URL, tableId: 'tblFake1', operation: 'create', records: [{ 不存在: 'x' }], confirm: true }),
    'FEISHU_FIELD_TYPE_MISMATCH',
  )

  const created = await env.feishu.writeBase({
    project: PROJECT,
    input: BASE_URL,
    tableId: 'tblFake1',
    operation: 'create',
    records: [{ 任务: '新任务', 状态: 'Todo' }],
    confirm: true,
  })
  assert.equal(created.created.length, 1)
  assert.ok(created.rollbackId)

  const updated = await env.feishu.writeBase({
    project: PROJECT,
    input: BASE_URL,
    tableId: 'tblFake1',
    operation: 'update',
    updates: { recFake1: { 状态: 'Done' } },
    confirm: true,
  })
  assert.ok(updated.rollbackId)
  const updatedRecord = await env.store.listRollbacks(PROJECT.projectKey)
  const snapshotRecord = updatedRecord.find((item) => item.id === updated.rollbackId)
  assert.equal(snapshotRecord.kind, 'base')
  assert.ok(snapshotRecord.snapshotFile, 'update writes must snapshot records first')

  const rolledBack = await env.feishu.rollbackBase({ project: PROJECT, rollbackId: updated.rollbackId, confirm: true })
  assert.equal(rolledBack.mode, 'restore-records')
  const [restored] = (await env.store.listRollbacks(PROJECT.projectKey)).filter((item) => item.id === updated.rollbackId)
  assert.equal(restored.status, 'reverted')

  const createdRollback = await env.feishu.rollbackBase({ project: PROJECT, rollbackId: created.rollbackId, confirm: true })
  assert.equal(createdRollback.mode, 'delete-created')
  assert.equal(createdRollback.count, 1)
})

test('field creation writes are reported as not auto-revertible', async () => {
  const env = await makeEnv()
  await env.feishu.setGrant({ project: PROJECT, input: BASE_URL, level: 'write' })
  const created = await env.feishu.writeBase({
    project: PROJECT,
    input: BASE_URL,
    tableId: 'tblFake1',
    operation: 'fieldCreate',
    field: { name: '备注', type: 'text' },
    confirm: true,
  })
  assert.ok(created.rollbackId)
  await rejects(env.feishu.rollbackBase({ project: PROJECT, rollbackId: created.rollbackId, confirm: true }), 'FEISHU_ROLLBACK_UNAVAILABLE')
})

test('settings and grants are exposed for the panel without leaking tokens', async () => {
  const env = await makeEnv()
  await env.feishu.setGrant({ project: PROJECT, input: DOCX_URL, level: 'read' })
  const state = await env.feishu.state({ project: PROJECT })
  assert.equal(state.settings.enabled, true)
  assert.equal(state.limits.searchQueryMax, 30)
  assert.ok(state.writeCommands.length >= 7)
  assert.equal(state.grants[0].level, 'read')
  assert.equal(state.grants[0].token, undefined)
  assert.equal(Object.prototype.hasOwnProperty.call(state.grants[0], 'token'), false)
  assert.ok(!JSON.stringify(state.rollbacks).includes('doccnFakeDocToken'))

  const updated = await env.feishu.updateSettings({ patch: { requireReadConfirm: false, secureLabelMaxLevel: 3 } })
  assert.equal(updated.requireReadConfirm, false)
  assert.equal(updated.secureLabelMaxLevel, 3)
  await rejects(env.feishu.updateSettings({ patch: { cliPath: path.join(env.root, 'missing-cli') } }), 'INVALID_CONFIG')
})

test('routes expose the Feishu panel API end to end with a stubbed CLI', async () => {
  const dataDir = await tempDir('pdb-feishu-http-')
  const projectDir = await tempDir('pdb-feishu-project-')
  delete process.env.FAKE_LARK_SCOPES
  const capture = { tools: [] }
  const ctx = {
    effect(fn) {
      const dispose = fn()
      return () => {
        if (typeof dispose === 'function') dispose()
      }
    },
    webServer: {
      register(options) {
        capture.server = options
        return () => {}
      },
    },
    sessions: { get: (id) => (id === SESSION_ID ? { header: { cwd: projectDir } } : undefined) },
    tools: { register: (tool) => capture.tools.push(tool) },
    connection: { requestRejection: () => undefined },
    logger: SILENT_LOGGER,
  }
  plugin.apply(ctx, { dataDir })
  const call = async ({ method = 'GET', path: routePath, body = null } = {}) => {
    const req = mockRequest({
      method,
      url: `${API_PREFIX}${routePath}`,
      headers: { 'x-dsh-session-id': SESSION_ID },
      body,
    })
    const res = mockResponse()
    await capture.server.handler(req, res.res)
    return { status: res.state.statusCode, body: res.json }
  }

  const settings = await call({ method: 'POST', path: '/feishu/settings', body: { patch: { cliPath: FIXTURE } } })
  assert.equal(settings.status, 200)
  assert.equal(settings.body.settings.cliPath, FIXTURE)

  const state = await call({ path: '/feishu/state' })
  assert.equal(state.status, 200)
  assert.equal(state.body.capability.version, '1.0.100')
  assert.equal(state.body.capability.features.search, false)

  const denied = await call({ method: 'POST', path: '/feishu/read', body: { input: DOCX_URL } })
  assert.equal(denied.status, 409)
  assert.equal(denied.body.error.code, 'FEISHU_CONFIRM_REQUIRED')

  const read = await call({ method: 'POST', path: '/feishu/read', body: { input: DOCX_URL, confirm: true } })
  assert.equal(read.status, 200)
  assert.match(read.body.content, /项目背景正文/)

  const audit = await call({ path: '/feishu/audit' })
  assert.equal(audit.status, 200)
  assert.ok(audit.body.entries.some((entry) => entry.action === 'feishu.doc.read'))
  assert.ok(!JSON.stringify(audit.body).includes('doccnFakeDocToken'))
  assert.ok(capture.tools.some((tool) => tool.name === 'project_feishu_doc_read'))
})