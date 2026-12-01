import assert from 'node:assert/strict'
import test from 'node:test'

import {
  AssistantService,
  applyToolRestriction,
  isAssistantId,
  mapAssistantMessages,
  selectAssistantTools,
} from '../../host/assistant/assistant-service.js'

/* ============================== mapAssistantMessages ============================== */

test('assistant message mapping drops system prompts and keeps user/assistant text', () => {
  const items = mapAssistantMessages([
    { id: 's1', role: 'system', source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 'system!' }] },
    { id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '这个库有哪些表？' }] },
    { id: 'a1', role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '一共 12 张表。' }] },
  ])
  assert.deepEqual(
    items.map((item) => [item.role, item.text]),
    [
      ['user', '这个库有哪些表？'],
      ['assistant', '一共 12 张表。'],
    ],
  )
})

test('assistant message mapping folds tool results into their tool call', () => {
  const items = mapAssistantMessages([
    { id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '看下表结构' }] },
    {
      id: 'a1',
      role: 'assistant',
      source: { kind: 'model' },
      content: [
        { type: 'reasoning', text: '先调 schema' },
        { type: 'text', text: '我查一下。' },
        { type: 'tool-call', id: 'call-1', name: 'project_db_schema', arguments: '{"table":"orders"}' },
      ],
    },
    {
      id: 't1',
      role: 'tool',
      source: { kind: 'tool', callId: 'call-1' },
      toolCallId: 'call-1',
      content: [{ type: 'text', text: '列：id, amount' }],
    },
    { id: 'a2', role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: 'orders 有 id 和 amount。' }] },
  ])
  assert.equal(items.length, 3)
  const assistant = items[1]
  assert.equal(assistant.role, 'assistant')
  assert.equal(assistant.text, '我查一下。')
  assert.equal(assistant.reasoning, '先调 schema')
  assert.equal(assistant.tools.length, 1)
  assert.equal(assistant.tools[0].name, 'project_db_schema')
  assert.equal(assistant.tools[0].arguments, '{"table":"orders"}')
  assert.equal(assistant.tools[0].result, '列：id, amount')
  assert.equal(assistant.tools[0].isError, false)
})

test('assistant message mapping marks failed tools and tolerates junk input', () => {
  const items = mapAssistantMessages([
    {
      id: 'a1',
      role: 'assistant',
      source: { kind: 'model' },
      content: [{ type: 'tool-call', id: 'c1', name: 'project_git_check', arguments: '' }],
    },
    {
      id: 't1',
      role: 'tool',
      source: { kind: 'tool', callId: 'c1' },
      toolCallId: 'c1',
      isError: true,
      content: [{ type: 'text', text: 'git 不可用' }],
    },
  ])
  assert.equal(items[0].tools[0].isError, true)
  assert.equal(items[0].tools[0].result, 'git 不可用')
  assert.deepEqual(mapAssistantMessages(null), [])
  assert.deepEqual(mapAssistantMessages([{ role: 'user', content: [{ type: 'text', text: '   ' }] }]), [])
})

/* ============================== 只读工具白名单 ============================== */

test('selectAssistantTools keeps only project read-only tools', () => {
  const picked = selectAssistantTools([
    'project_db_list_connections',
    'project_db_schema',
    'project_db_preview',
    'project_db_query_readonly',
    'project_db_snapshot',
    'project_db_analysis_doc_write',
    'project_git_check',
    'project_git_clone',
    'project_feishu_doc_read',
    'project_code_tree',
    'project_code_read',
    'DatabaseManager',
    'agent_teams_create',
    'ego_browser_click',
    'read',
    '',
    null,
  ])
  assert.deepEqual(picked, [
    'project_code_read',
    'project_code_tree',
    'project_db_list_connections',
    'project_db_preview',
    'project_db_query_readonly',
    'project_db_schema',
    'project_feishu_doc_read',
    'project_git_check',
  ])
  assert.deepEqual(selectAssistantTools([]), [])
  assert.deepEqual(selectAssistantTools(undefined), [])
})

test('applyToolRestriction derives the allow list from the host tool registry', () => {
  const calls = []
  const ctx = {
    get(name) {
      if (name !== 'tools') return undefined
      return {
        definitions: () => [
          { name: 'project_db_schema' },
          { name: 'project_db_snapshot' },
          { name: 'project_git_check' },
          { name: 'DatabaseManager' },
          { name: 'ego_browser_click' },
        ],
        restrict(filter) {
          calls.push(filter)
          return () => {}
        },
      }
    },
  }
  const result = applyToolRestriction(ctx, null)
  assert.equal(result.restricted, true)
  assert.deepEqual(result.allow, ['project_db_schema', 'project_git_check'])
  assert.deepEqual(calls, [{ allow: ['project_db_schema', 'project_git_check'] }])
})

test('applyToolRestriction recomputes when the host view drifts', () => {
  const calls = []
  const ctx = {
    tools: {
      definitions: () => [{ name: 'project_db_schema' }, { name: 'project_db_preview' }],
      restrict(filter) {
        calls.push(filter)
        if (calls.length === 1) {
          throw new Error(
            'tools.restrict() names unknown global tool "project_db_preview"; known global tools: project_db_schema, DatabaseManager',
          )
        }
        return () => {}
      },
    },
  }
  const result = applyToolRestriction(ctx, null)
  assert.equal(result.restricted, true)
  assert.deepEqual(result.allow, ['project_db_schema'])
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1], { allow: ['project_db_schema'] })
})

test('applyToolRestriction reports failure instead of pretending', () => {
  assert.equal(applyToolRestriction({}, null).restricted, false)
  // 宿主没有工具清单 → 拼不出白名单，如实失败
  const noCatalog = { tools: { restrict: () => {} } }
  const missing = applyToolRestriction(noCatalog, null)
  assert.equal(missing.restricted, false)
  assert.match(missing.reason, /全局工具/)
  // 宿主拒绝 scoped restrict → 如实失败
  const boom = {
    tools: {
      definitions: () => [{ name: 'project_db_schema' }],
      restrict() {
        throw new Error('tools.restrict() requires a scoped context (agent.ctx)')
      },
    },
  }
  const failed = applyToolRestriction(boom, null)
  assert.equal(failed.restricted, false)
  assert.match(failed.reason, /scoped context/)
})

test('assistant id guard accepts uuid only', () => {
  assert.equal(isAssistantId('3f2a1b4c-5d6e-7f80-9a1b-2c3d4e5f6071'), true)
  assert.equal(isAssistantId('../../etc/passwd'), false)
  assert.equal(isAssistantId(''), false)
  assert.equal(isAssistantId(undefined), false)
})

/* ============================== AssistantService 会话复用 ============================== */

function fakeHostContext({ messages = [], tools = ['project_db_schema'] } = {}) {
  const created = []
  const ctx = {
    get(name) {
      if (name === 'agents') {
        return {
          async create(options) {
            created.push(options)
            const agentCtx = {
              get: (key) =>
                key === 'tools'
                  ? {
                      definitions: () => tools.map((tool) => ({ name: tool })),
                      restrict: () => () => {},
                    }
                  : key === 'systemPrompt'
                    ? { section: () => () => {} }
                    : undefined,
            }
            options.setup?.(agentCtx)
            return { agent: { followup() {}, cancel() {}, status: 'idle' }, async dispose() {} }
          },
        }
      }
      if (name === 'sessions') return { get: () => ({ deriveMessages: () => messages }) }
      if (name === 'agentDefaultModel') {
        return { currentSelection: () => ({ provider: 'p', model: 'm', reasoningEffort: 'max' }) }
      }
      return undefined
    },
  }
  return { ctx, created }
}

test('assistant service reuses the open assistant when the panel remounts', async () => {
  const { ctx, created } = fakeHostContext()
  const service = new AssistantService({ ctx, logger: null, config: {} })
  const first = await service.open({ hostSessionId: 'hs-1', cwd: 'D:/proj' })
  // 面板重挂载：客户端丢了 assistantId，只带同一个会话
  const again = await service.open({ hostSessionId: 'hs-1', cwd: 'D:/proj' })
  assert.equal(again.assistantId, first.assistantId)
  assert.equal(again.reused, true)
  assert.equal(created.length, 1, '不应重复创建 agent')
  await service.dispose()
})

test('assistant service opens a fresh assistant when the project changes', async () => {
  const { ctx, created } = fakeHostContext()
  const service = new AssistantService({ ctx, logger: null, config: {} })
  const first = await service.open({ hostSessionId: 'hs-2', cwd: 'D:/a' })
  const other = await service.open({ hostSessionId: 'hs-2', cwd: 'D:/b' })
  assert.notEqual(other.assistantId, first.assistantId)
  assert.equal(created.length, 2)
  await service.dispose()
})

test('assistant service keeps hosts isolated and reset clears history', async () => {
  const { ctx } = fakeHostContext()
  const service = new AssistantService({ ctx, logger: null, config: {} })
  const mine = await service.open({ hostSessionId: 'hs-3', cwd: 'D:/proj' })
  // 另一个宿主会话拿同一个 assistantId 应当被拒
  assert.throws(() => service.state({ assistantId: mine.assistantId, hostSessionId: 'hs-other' }), /不能访问其它会话/)
  const fresh = await service.reset({ assistantId: mine.assistantId, hostSessionId: 'hs-3', cwd: 'D:/proj' })
  assert.notEqual(fresh.assistantId, mine.assistantId)
  await service.dispose()
})
