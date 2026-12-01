#!/usr/bin/env node
/**
 * Fake lark-cli used by unit tests.
 *
 * It implements only the small command surface the plugin uses and returns
 * canned envelopes so tests never touch the real Feishu API. Behaviour knobs:
 *
 * - FAKE_LARK_SCOPES      space separated scope list reported by `auth status`
 * - FAKE_LARK_REVISION    revision id returned by `docs +fetch`
 */
import fs from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const joined = args.join(' ')

const scopes = process.env.FAKE_LARK_SCOPES
  ?? 'docs:document.content:read docs:document.copy docs:secure_label:readonly'
const revision = Number(process.env.FAKE_LARK_REVISION ?? 41)

function out(value, code = 0, stream = 'stdout') {
  process[stream].write(`${typeof value === 'string' ? value : JSON.stringify(value)}\n`)
  process.exit(code)
}

function envelope(data) {
  return { ok: true, identity: 'user', data }
}

function failure(error, code = 1) {
  return { ok: false, identity: 'user', error }
}

function flagValue(name) {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}

function flagValues(name) {
  const values = []
  args.forEach((arg, index) => {
    if (arg === name && args[index + 1] !== undefined) values.push(args[index + 1])
  })
  return values
}

if (args.includes('--version')) out('lark-cli version 1.0.100')

if (joined === 'auth status') {
  out({
    brand: 'feishu',
    credentialSource: 'keychain',
    dpopMode: 'auto',
    identities: {
      user: {
        status: 'ready',
        available: true,
        message: '',
        openId: 'ou_fake_user',
        userName: '测试用户',
        tokenStatus: 'valid',
        scope: scopes,
      },
      bot: { status: 'ready', available: true, message: '' },
    },
  })
}

if (joined.includes('noscope')) {
  out(failure({
    type: 'authorization',
    subtype: 'missing_scope',
    message: 'missing required scope(s): search:docs:read',
  }), 3, 'stderr')
}

if (joined.includes('badtoken')) {
  out(failure({
    type: 'api',
    subtype: 'not_found',
    code: 3380002,
    message: 'Invalid document_id or document not found.',
  }), 1, 'stderr')
}

if (joined.includes('slowcli')) {
  // Simulate a CLI that never answers within the runner timeout.
  setTimeout(() => out(envelope({})), 5_000)
}

if (args[0] === 'drive' && args[1] === '+inspect') {
  const url = String(flagValue('--url') || '')
  const type = flagValue('--type') || ''
  if (url.includes('/wiki/')) {
    out(envelope({
      input_url: url,
      type: 'wiki',
      title: '知识库节点',
      token: 'wikcnFakeNodeToken',
      url,
      wiki_node: {
        space_id: '7100000000000001',
        node_token: 'wikcnFakeNodeToken',
        obj_token: 'bascnFakeBaseToken',
        obj_type: 'bitable',
      },
    }))
  }
  const effective = type || (url.includes('/base/') ? 'bitable' : url.includes('/docx/') ? 'docx' : 'docx')
  out(envelope({
    input_url: url,
    type: effective,
    title: effective === 'bitable' ? '项目任务表' : '测试文档',
    token: effective === 'bitable' ? 'bascnFakeBaseToken' : 'doccnFakeDocToken',
    url: url || `https://example.feishu.cn/${effective === 'bitable' ? 'base' : 'docx'}/fake`,
    wiki_node: null,
  }))
}

if (args[0] === 'drive' && args[1] === '+search') {
  // Drive Search v2 shape: results[] + result_meta + <h> highlights.
  out(envelope({
    has_more: true,
    page_token: 'next-page',
    results: [
      {
        entity_type: 'DOC',
        result_meta: {
          token: 'doccnFakeDocToken',
          doc_types: 'DOCX',
          url: 'https://example.feishu.cn/docx/doccnFakeDocToken',
          owner_id: 'ou_fake_user',
          update_time_iso: '2026-03-24T10:00:00+08:00',
        },
        title_highlighted: '项目<h>周报</h>',
        summary_highlighted: '本周<h>进展</h>与风险',
      },
      {
        entity_type: 'WIKI',
        result_meta: {
          token: 'wikcnFakeNodeToken',
          doc_types: 'BITABLE',
          url: 'https://example.feishu.cn/wiki/wikcnFakeNodeToken',
        },
        title_highlighted: '项目任务表',
      },
    ],
  }))
}

if (args[0] === 'docs' && args[1] === '+fetch') {
  const scope = String(flagValue('--scope') || 'full')
  const content = scope === 'outline'
    ? '<fragment><h1 id="h1">背景</h1><h2>目标</h2><h1>方案</h1></fragment>'
    : scope === 'section' || scope === 'range' || scope === 'keyword'
      ? '<fragment><excerpt top-block-id="blk1" parent-block-path="文档根"><h1>目标</h1><p>正文片段</p></excerpt></fragment>'
      : '<h1>背景</h1><p>项目背景正文</p><h1>方案</h1><p>方案正文</p>'
  out(envelope({
    document: {
      document_id: 'doccnFakeDocToken',
      revision_id: revision,
      content,
      reference_map: {},
      tips: [],
    },
  }))
}

if (args[0] === 'docs' && args[1] === '+history-list') {
  out(envelope({
    entries: [
      {
        revision_id: revision,
        history_version_id: '7000000000000001',
        edit_time: '2026-03-24T09:00:00+08:00',
        type: 'edit',
        name: '修改正文',
        description: '',
        editor_ids: ['ou_fake_user'],
      },
    ],
    has_more: false,
    page_token: '',
  }))
}

if (args[0] === 'docs' && args[1] === '+update' && args.includes('--dry-run')) {
  // --dry-run echoes the OpenAPI request instead of a write result.
  out({
    ok: true,
    identity: 'user',
    dry_run: true,
    data: {
      api: [
        {
          desc: 'OpenAPI: update document',
          method: 'PUT',
          url: '/open-apis/docs_ai/v1/documents/doccnFakeDocToken',
          body: { command: flagValue('--command') || 'append' },
        },
      ],
      context: { app_id: 'cli_fake', user_open_id: 'ou_fake_user' },
      document_id: 'doccnFakeDocToken',
    },
  })
}

if (args[0] === 'docs' && args[1] === '+update') {
  const command = String(flagValue('--command') || 'append')
  if (joined.includes('failcmd')) {
    out(envelope({ result: 'failed', updated_blocks_count: 0, warnings: ['block not found'], tips: [], document: { revision_id: revision, new_blocks: [] } }))
  }
  out(envelope({
    document: {
      revision_id: revision + 1,
      new_blocks: [{ block_id: `blk-${command}`, block_type: 'text', block_token: 'doxcnFakeBlock' }],
    },
    result: 'success',
    updated_blocks_count: 1,
    warnings: [],
    tips: [],
  }))
}

if (args[0] === 'docs' && args[1] === '+history-revert') {
  out(envelope({
    task_id: 'task-fake-1',
    status: 'done',
    history_version_id: String(flagValue('--history-version-id') || ''),
    poll_after_ms: 0,
  }))
}

if (args[0] === 'docs' && args[1] === '+history-revert-status') {
  out(envelope({ task_id: 'task-fake-1', status: 'done' }))
}

if (args[0] === 'base' && args[1] === '+table-list') {
  out(envelope({ tables: [{ id: 'tblFake1', name: '任务表', records_count: 2, rev: 3 }], total: 1 }))
}

if (args[0] === 'base' && args[1] === '+field-list') {
  out(envelope({
    fields: [
      { id: 'fldText', name: '任务', type: 1, is_primary: true },
      { id: 'fldStatus', name: '状态', type: 3, multiple: false, options: [{ name: 'Todo' }, { name: 'Done' }] },
      { id: 'fldFormula', name: '计算列', type: 20 },
    ],
    total: 3,
  }))
}

if (args[0] === 'base' && args[1] === '+view-list') {
  out(envelope({ views: [{ id: 'vewFake1', name: '表格视图', type: 'grid' }], total: 1 }))
}

if (args[0] === 'base' && args[1] === '+record-list') {
  const output = flagValue('--output')
  const rows = [
    { record_id: 'recFake1', 任务: '写文档', 状态: ['Todo'] },
    { record_id: 'recFake2', 任务: '评审', 状态: ['Done'] },
  ]
  if (output) {
    fs.writeFileSync(output, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8')
    fs.writeFileSync(`${output}.manifest.json`, JSON.stringify({
      records_count: rows.length,
      has_more: false,
      next_offset: 0,
      columns: ['任务', '状态'],
      timezone: 'Asia/Shanghai',
    }), 'utf8')
  }
  out(envelope({
    records_count: rows.length,
    has_more: false,
    next_offset: 0,
    output_path: output ? path.basename(output) : '',
  }))
}

if (args[0] === 'base' && args[1] === '+record-get') {
  const ids = flagValues('--record-id')
  out(envelope({
    items: ids.map((id) => ({ record_id: id, fields: { 任务: '写文档', 状态: ['Todo'] } })),
  }))
}

if (args[0] === 'base' && args[1] === '+record-batch-create') {
  const payload = JSON.parse(String(flagValue('--json') || '{"create_records":[]}'))
  out(envelope({
    items: payload.create_records.map((record, index) => ({ record_id: `recNew${index + 1}`, fields: record })),
    created_count: payload.create_records.length,
    ignored_fields: [],
  }))
}

if (args[0] === 'base' && args[1] === '+record-batch-update') {
  out(envelope({ ignored_fields: [] }))
}

if (args[0] === 'base' && args[1] === '+record-delete') {
  out(envelope({ deleted_records: flagValue('--json') ? JSON.parse(String(flagValue('--json'))).record_id_list : [] }))
}

if (args[0] === 'base' && args[1] === '+field-create') {
  out(envelope({ field: { field_id: 'fldNew', field_name: '新字段', type: 1 } }))
}

if (args[0] === 'base' && args[1] === '+field-update') {
  out(envelope({ field_id: flagValue('--field-id') }))
}

if (args[0] === 'base' && args[1] === '+record-history-list') {
  out(envelope({ items: [{ record_id: flagValue('--record-id'), versions: [] }], has_more: false }))
}

out(failure({
  type: 'usage',
  subtype: 'unknown_command',
  message: `fake lark-cli: unsupported command ${args.slice(0, 2).join(' ')}`,
}), 2, 'stderr')