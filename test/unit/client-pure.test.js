import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

/**
 * The client is a single-file `window.__ModuleLoader__` module, so the only way
 * to unit-test its pure helpers is to run the file with a stub loader and a
 * stub React. No DOM is required because only pure functions are exercised.
 */

class StubComponent {
  constructor(props) {
    this.props = props
    this.state = {}
  }

  setState(update) {
    this.state = { ...this.state, ...(typeof update === 'function' ? update(this.state) : update) }
  }
}

const ReactStub = {
  createElement: () => null,
  Fragment: 'fragment',
  Component: StubComponent,
  useCallback: (fn) => fn,
  useEffect: () => {},
  useMemo: (fn) => fn(),
  useRef: (value) => ({ current: value }),
  useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
}

function loadClient() {
  const source = fs.readFileSync(new URL('../../client.js', import.meta.url), 'utf8')
  let captured = null
  globalThis.window = { __ModuleLoader__: { load: (config) => { captured = config } } }
  try {
    vm.runInThisContext(source, { filename: 'client.js' })
  } finally {
    delete globalThis.window
  }
  assert.ok(captured, 'client.js must call window.__ModuleLoader__.load')
  assert.equal(captured.id, 'dsh-project-db')
  const module = captured.factory((id) => {
    assert.equal(id, 'react')
    return ReactStub
  })
  assert.equal(typeof module.apply, 'function')
  assert.ok(module.__pure)
  return module
}

const client = loadClient()
const { tokenizeSql, formatSql, sortRows, tsvFrom, cellText, formatDuration, connectionSubtitle, workspaceIdOfSession, recentWorkspaceId, startTaskCardConversation, openConversation, caPhaseLabel, caStatusLabel, caKindLabel, caCountsSummary, caFilterSubfunctions, caTaskTitle, caShortPath } = client.__pure

test('module identity and host registration contract', () => {
  assert.equal(typeof client.__components.PanelRoot, 'function')
  assert.equal(typeof client.__components.DatabaseTab, 'function')
  assert.equal(typeof client.__components.GitTab, 'function')
  assert.equal(typeof client.__components.CodeAnalysisTab, 'function')
  assert.ok(Array.isArray(client.inject))
})

test('tokenizer classifies keywords, strings, comments, numbers and functions', () => {
  const tokens = tokenizeSql("SELECT count(*), 'a;b' FROM t -- note\nWHERE id = 42")
  const types = tokens.map((token) => token.type)
  assert.ok(types.includes('keyword'))
  assert.ok(types.includes('function'))
  assert.ok(types.includes('string'))
  assert.ok(types.includes('comment'))
  assert.ok(types.includes('number'))
  assert.equal(tokens.find((token) => token.type === 'string').text, "'a;b'")
})

test('formatter puts major clauses on their own lines without changing tokens', () => {
  const formatted = formatSql('select a,b from t where x=1 order by a limit 10')
  assert.match(formatted, /\n/)
  assert.match(formatted, /SELECT/)
  assert.match(formatted, /FROM/)
  assert.match(formatted, /ORDER BY/)
  assert.equal(formatted.replace(/\s+/g, ' ').trim().toLowerCase(), 'select a, b from t where x = 1 order by a limit 10')
})

test('formatter is idempotent and tolerates incomplete input', () => {
  const formatted = formatSql('select * from t')
  assert.equal(formatSql(formatted), formatted)
  assert.doesNotThrow(() => formatSql('select * from'))
  assert.doesNotThrow(() => formatSql(''))
})

test('sortRows sorts numbers numerically and nulls last, without mutating input', () => {
  const rows = [[2], [10], [null], [1]]
  const asc = sortRows(rows, 0, 'asc')
  assert.deepEqual(asc, [[1], [2], [10], [null]])
  const desc = sortRows(rows, 0, 'desc')
  assert.deepEqual(desc, [[10], [2], [1], [null]])
  assert.deepEqual(rows, [[2], [10], [null], [1]])
})

test('cellText renders nulls and values consistently', () => {
  assert.equal(cellText(null), 'NULL')
  assert.equal(cellText(undefined), 'NULL')
  assert.equal(cellText(0), '0')
  assert.equal(cellText(false), 'false')
  assert.equal(cellText({ a: 1 }), '{"a":1}')
})

test('tsvFrom builds a header plus escaped rows', () => {
  const tsv = tsvFrom([{ name: 'id' }, { name: 'name' }], [[1, 'a\tb'], [2, 'line\nbreak']])
  assert.deepEqual(tsv.split('\n'), ['id\tname', '1\ta b', '2\tline break'])
})

test('formatDuration and connectionSubtitle are display-safe', () => {
  assert.equal(formatDuration(12), '12 ms')
  assert.equal(formatDuration(1500), '1.50 s')
  assert.equal(formatDuration(15000), '15.0 s')
  assert.equal(connectionSubtitle({ engine: 'mysql', host: 'h', port: 3306, database: 'db' }), 'h:3306/db')
  assert.equal(connectionSubtitle({ engine: 'postgres', host: 'h', port: 5432 }), 'h:5432')
})
test('apply registers the main panel and the sidebar entry, then cleans both up', () => {
  const registered = []
  const injected = []
  const released = []
  const slots = {
    inject(name, factory) {
      injected.push(name)
      factory()
      return () => released.push(name)
    },
    register(definition) {
      registered.push(definition)
      return () => {}
    },
  }
  let effectDispose
  const ctx = {
    effect(fn) {
      effectDispose = fn()
      return () => {}
    },
    get(key) {
      return key === 'slots' ? slots : undefined
    },
  }
  loadClient().apply(ctx)
  assert.ok(registered.some((item) => item.name === 'main' && item.key === 'dsh-project-db'))
  assert.ok(registered.some((item) => item.name === 'sidebar.panellist' && item.id === 'dsh-project-db'))
  assert.equal(typeof registered.find((item) => item.id === 'dsh-project-db').label(), 'string')
  assert.deepEqual(injected.sort(), ['main', 'sidebar.panellist'])
  effectDispose()
  assert.deepEqual(released.sort(), ['main', 'sidebar.panellist'])
})

test('workspaceIdOfSession maps the current session to its workspace', () => {
  const snapshot = {
    phase: 'ready',
    items: [
      { workspaceId: 'ws-a', sessionIds: ['s1', 's2'] },
      { workspaceId: 'ws-b', sessionIds: [] },
    ],
  }
  assert.equal(workspaceIdOfSession(snapshot, 's2'), 'ws-a')
  assert.equal(workspaceIdOfSession(snapshot, 'missing'), '')
  assert.equal(workspaceIdOfSession(snapshot, ''), '')
  assert.equal(workspaceIdOfSession(undefined, 's1'), '')
  assert.equal(workspaceIdOfSession({ items: [{ workspaceId: 7, sessionIds: ['s1'] }] }, 's1'), '')
})

test('recentWorkspaceId picks the workspace with the newest session', () => {
  const workspaces = {
    phase: 'ready',
    items: [
      { workspaceId: 'ws-a', createdAt: '2026-01-01T00:00:00.000Z', sessionIds: ['s1'] },
      { workspaceId: 'ws-b', createdAt: '2026-02-01T00:00:00.000Z', sessionIds: ['s2'] },
    ],
  }
  const sessions = { byId: { s1: { updatedAt: 100 }, s2: { updatedAt: 200 } } }
  assert.equal(recentWorkspaceId(workspaces, sessions), 'ws-b')
  // 会话时间相同时按 workspace 顺序稳定取前者；空 sessionIds 退回 createdAt。
  assert.equal(recentWorkspaceId(workspaces, { byId: { s1: { updatedAt: 5 }, s2: { updatedAt: 5 } } }), 'ws-a')
  assert.equal(recentWorkspaceId({ items: [{ workspaceId: 'ws-x', createdAt: '2026-03-01T00:00:00.000Z' }] }, undefined), 'ws-x')
  assert.equal(recentWorkspaceId({ items: [] }, undefined), '')
  assert.equal(recentWorkspaceId(undefined, undefined), '')
})

/**
 * The hand-off must create a normal Workspace session, submit the task card the way the
 * composer does on Enter, and never navigate: `uiWorkspace.startSession` always
 * `replaceMain(…, 'reveal')`, which would throw the user out of the plugin panel.
 */
function handoffCtx(overrides = {}) {
  const calls = { create: [], using: [], prompt: [], rename: [], draft: [], navigation: [] }
  const workspaceSnapshot = {
    items: [{ workspaceId: 'ws-1', path: 'C:/work/project', sessionIds: ['sess-current'], createdAt: '2026-01-01T00:00:00.000Z' }],
  }
  const ctx = {
    get(key) {
      if (key === 'sessions') {
        return {
          list: { getSnapshot: () => ({ ids: [], byId: {} }) },
          create: async (request) => {
            calls.create.push(request)
            return 'sess-new'
          },
          using: async (sessionId, options, operation) => {
            calls.using.push({ sessionId, source: options.source })
            return operation({
              ready: Promise.resolve({
                sessionId,
                session: {
                  rename: async (title) => { calls.rename.push(title) },
                  prompt: async (content, mode) => {
                    calls.prompt.push({ content, mode })
                    return overrides.promptResult ?? { ok: true, value: { accepted: true } }
                  },
                },
              }),
            })
          },
        }
      }
      if (key === 'workspaces') return { list: { getSnapshot: () => workspaceSnapshot } }
      if (key === 'conversation') {
        return {
          input: {
            requestDraftInitialization: (binding, options) => { calls.draft.push({ binding, options }) },
          },
        }
      }
      if (key === 'uiWorkspace') {
        return {
          startSession: () => { calls.navigation.push('startSession') },
          openSession: () => { calls.navigation.push('openSession') },
        }
      }
      return undefined
    },
  }
  return { ctx, calls }
}

test('startTaskCardConversation sends the task card into a new session without navigating', async () => {
  const { ctx, calls } = handoffCtx()
  const result = await startTaskCardConversation('任务卡', { currentSessionId: 'sess-current', title: '数据库详解 · app_db' }, ctx)
  assert.deepEqual(result, { status: 'sent', sessionId: 'sess-new' })
  assert.deepEqual(calls.create, [{ workspaceId: 'ws-1' }])
  assert.deepEqual(calls.using, [{ sessionId: 'sess-new', source: 'workspaceOperation' }])
  assert.deepEqual(calls.prompt, [{ content: [{ type: 'text', text: '任务卡' }], mode: 'queue' }])
  assert.deepEqual(calls.rename, ['数据库详解 · app_db'])
  assert.deepEqual(calls.navigation, [])
  assert.deepEqual(calls.draft, [])
})

test('startTaskCardConversation prefills the draft when the host refuses the prompt', async () => {
  const { ctx, calls } = handoffCtx({ promptResult: { ok: false, error: { code: 'session/busy', message: '会话正忙' } } })
  const result = await startTaskCardConversation('任务卡', { currentSessionId: 'sess-current' }, ctx)
  assert.deepEqual(result, { status: 'prefilled', sessionId: 'sess-new' })
  assert.equal(calls.draft.length, 1)
  assert.deepEqual(calls.draft[0].options, { prompt: '任务卡', whenDraftExists: 'append' })
  assert.deepEqual(calls.navigation, [])
})

test('startTaskCardConversation reports a host without session services', async () => {
  const result = await startTaskCardConversation('任务卡', {}, { get: () => undefined })
  assert.equal(result.status, 'failed')
  assert.match(result.reason, /会话服务/)
})

test('openConversation reveals an existing session only when asked', () => {
  const { ctx, calls } = handoffCtx()
  assert.equal(openConversation('sess-new', ctx), true)
  assert.deepEqual(calls.navigation, ['openSession'])
  assert.equal(openConversation('', ctx), false)
})

test('code analysis labels fall back safely for unknown values', () => {
  assert.equal(caPhaseLabel('ready'), '全部分析完成')
  assert.equal(caPhaseLabel('unknown'), '已创建产物目录，待提交结构分析')
  assert.equal(caStatusLabel('done'), '已完成')
  assert.equal(caStatusLabel('unknown'), '未分析')
  assert.equal(caKindLabel('business'), '业务功能')
  assert.equal(caKindLabel('special', 'scheduled'), '特殊 · 定时任务')
  assert.equal(caKindLabel('special', 'workflow'), '特殊 · 业务流程')
  assert.equal(caKindLabel('special'), '特殊 · 特殊功能')
})

test('code analysis counts and filters keep the tab scannable', () => {
  assert.equal(caCountsSummary({ total: 3, done: 1 }), '3 个子功能，1 个已完成')
  assert.equal(caCountsSummary({}), '暂无子功能')
  const list = [
    { name: '订单查询', kind: 'business', status: 'done', dir: '功能模块/业务功能模块/订单查询', domain: '订单' },
    { name: '每日对账', kind: 'special', status: 'pending', dir: '功能模块/特殊功能模块/每日对账', domain: '财务' },
    { name: '审批流程', kind: 'special', status: 'warning', dir: '功能模块/特殊功能模块/审批流程' },
  ]
  assert.equal(caFilterSubfunctions(list, { filter: 'business' }).length, 1)
  assert.equal(caFilterSubfunctions(list, { filter: 'special' }).length, 2)
  assert.deepEqual(caFilterSubfunctions(list, { filter: 'pending' }).map((item) => item.name), ['每日对账', '审批流程'])
  assert.deepEqual(caFilterSubfunctions(list, { filter: 'done' }).map((item) => item.name), ['订单查询'])
  assert.deepEqual(caFilterSubfunctions(list, { query: '财务' }).map((item) => item.name), ['每日对账'])
  assert.equal(caFilterSubfunctions(undefined).length, 0)
})

test('code analysis task title and short path stay display-safe', () => {
  assert.equal(caTaskTitle({ requirementName: '组织显示全路径', createdAt: '2026-11-24' }), '组织显示全路径 · 2026-11-24')
  assert.equal(caTaskTitle(null), '')
  assert.equal(caShortPath('src/main'), 'src/main')
  const long = 'D:/ProjectDocuments/公司项目/测试代码/payrollstandard/代码分析/组织显示全路径-20261124-143012'
  const short = caShortPath(long, 24)
  assert.equal(short.length <= 25, true)
  assert.equal(short.includes('…'), true)
  assert.equal(short.startsWith('D:/Project'), true)
})

/* ============================== assistant pure helpers ============================== */

test('assistant tool arguments render as pretty json when possible', () => {
  const { assistantArgsText } = loadClient().__pure
  assert.equal(assistantArgsText('{"a":1}'), '{\n  "a": 1\n}')
  assert.equal(assistantArgsText('not json'), 'not json')
  assert.equal(assistantArgsText(''), '（无参数）')
  assert.equal(assistantArgsText(undefined), '（无参数）')
})

test('assistant status label and tool summary stay short', () => {
  const pure = loadClient().__pure
  assert.equal(pure.assistantStatusLabel('running'), '正在回复')
  assert.equal(pure.assistantStatusLabel('idle'), '空闲')
  assert.equal(pure.assistantStatusLabel(undefined), '空闲')
  assert.equal(pure.assistantToolSummary({ name: 'project_db_schema', result: '' }), 'project_db_schema')
  assert.equal(pure.assistantToolSummary({ name: 'project_db_schema', result: 'x', isError: true }), 'project_db_schema（失败）')
  assert.equal(pure.assistantToolSummary(null), '')
  assert.equal(pure.ASSISTANT_EMPTY_HINTS.length >= 3, true)
})
