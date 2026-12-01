/**
 * 项目助手（assistant）领域服务。
 *
 * 路线 B：助手不是宿主对话区的一部分，而是插件面板里的一个独立会话。服务通过
 * 宿主 `agents` 服务创建一个「隐藏 agent」——它与普通 DSH 会话同构（同样的工具、
 * 同样的模型路由），但只归本插件所有：生命周期跟着面板，历史不落盘（进程内内存
 * 态，面板关闭或宿主重启即消失）。
 *
 * 三条硬约束都在这里落实，而不是靠提示词：
 *  1. 只读：在 agent setup 阶段调用 scoped `tools.restrict({ allow })`，白名单之外的
 *     工具（写文件、执行命令、git clone、数据库导出/落盘分析）对模型根本不存在。
 *  2. 项目绑定：agent 的 cwd 就是面板当前项目目录，模型读文件相对路径天然落在这里。
 *  3. 可回收：每次 `open` 的 agent 都由本服务持有，`reset`/`dispose` 时统一取消并释放。
 *
 * 消息读取走 `session.deriveMessages()`（宿主公开的派生历史），因此流式 token 不需要
 * 单独订阅事件——面板按固定节奏轮询 `state()` 即可，天然不会有丢帧问题。
 */

import crypto from 'node:crypto'

import { AppError, safeErrorMessage } from '../errors.js'

/**
 * 助手工具策略：**按前缀从宿主真实注册的工具里挑**，而不是写死名字。
 *
 * 宿主的全局工具层在不同 profile / 版本里差别很大：实测桌面 profile 的全局层只有
 * 各插件在根上注册的工具（DatabaseManager、agent_teams_*、ego_* …），`read`、
 * `ops_grep`、`web_search` 这些是由 agent 预设挂在「agent 自己的 scope」里的，
 * 插件创建的裸 agent 看不到。写死名字必然触发
 * `tools.restrict() names unknown global tool ...`，整个限定就直接失效。
 *
 * 所以：
 *  1. 用 `tools.definitions()` 读宿主真实的全局工具名；
 *  2. 只保留本插件的只读工具（project_db_* / project_git_check / project_feishu_*）；
 *  3. 明确剔除会写盘的那几个（snapshot、analysis_doc_write、git_clone）。
 * 这样白名单天然是宿主已知名字的子集，不会再因为「名字不存在」而整段失效。
 */
export const ASSISTANT_TOOL_DENY = Object.freeze([
  'project_db_snapshot',
  'project_db_analysis_doc_write',
  'project_git_clone',
])

/** 助手闲置多久后在内存里回收（默认 2 小时）。 */
const ASSISTANT_IDLE_MS = 2 * 60 * 60 * 1000

/** 从一个工具名列表里挑出助手可用的只读工具（纯函数，便于单测）。 */
export function selectAssistantTools(knownNames) {
  const denied = new Set(ASSISTANT_TOOL_DENY)
  const picked = new Set()
  for (const raw of Array.isArray(knownNames) ? knownNames : []) {
    const name = typeof raw === 'string' ? raw.trim() : ''
    if (name === '' || denied.has(name)) continue
    const isReadOnly =
      name.startsWith('project_db_') ||
      name === 'project_git_check' ||
      name.startsWith('project_feishu_') ||
      name.startsWith('project_code_')
    if (isReadOnly) picked.add(name)
  }
  return [...picked].sort()
}

/** 助手系统提示词：角色 + 边界 + 输出风格。 */
const PERSONA_TEXT = [
  '你是「项目助手」，运行在本机 DSH 里、嵌在一个数据库与代码工作台面板中的中文助手。',
  '你的职责是帮用户看懂当前项目：数据库结构、表与数据、代码仓库、飞书文档与多维表格。',
  '',
  '工具情况：',
  '- 本插件提供四组只读工具：project_db_*（连接列表、表结构、预览、只读查询）、project_git_check（git 是否可用）、project_feishu_*（飞书状态、链接解析、搜索、文档正文、文档历史、多维表格表与记录）、project_code_tree / project_code_read（列项目目录结构、读某个源码文件）。',
  '- 除此之外你没有任何工具：不能执行命令、不能写文件、不能联网搜索、不能 git 克隆。用户要改代码或跑命令，让他在宿主对话里直接说；要落盘导出，引导他到面板对应标签页。',
  '- 你只被授予只读能力。写文件、执行命令、git 克隆、导出落盘这类操作对你不存在；如果用户要求写操作，直接说明「助手只做只读分析，写操作请在对应标签页里手动完成」，不要尝试绕过。',
  '',
  '工作方式：',
  '- 先看再答：需要表结构就先 project_db_schema，需要文档就先 project_feishu_doc_read，不要凭印象猜字段名。',
  '- 一次只调用必要的工具；拿到结果后用中文给结论，关键数字和字段名照实写。',
  '- 结论先行，再给依据；超过三行用短列表。不要复述工具的原始 JSON。',
  '- 如果用户问题与项目无关，照常回答，但仍不能做写操作。',
].join('\n')

/** 从 `tools.restrict()` 报错里解析宿主已知工具名（宿主会列出全部全局工具）。 */
function parseKnownTools(message) {
  const match = /known global tools:\s*([\s\S]*)$/.exec(String(message || ''))
  if (!match) return null
  const raw = match[1].trim()
  if (raw === '' || raw === '(none)') return []
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}

/**
 * 在 agent scope 上收紧工具集。
 *
 * 宿主 `restrict()` 对未知名字会抛错（不同版本存在的工具不同，插件不能写死），
 * 所以这里做「协商」：失败时读出宿主列出的已知工具，与白名单取交集重试。
 * 若最终仍拿不到限定，返回 restricted:false —— 面板必须如实告诉用户「未能限定」，
 * 绝不假装成功。
 */
/** 读宿主当前全局工具名（拿不到就返回空数组，绝不抛）。 */
export function knownToolNames(tools) {
  try {
    const defs = typeof tools?.definitions === 'function' ? tools.definitions() : []
    const names = []
    for (const def of Array.isArray(defs) ? defs : []) {
      const name = typeof def === 'string' ? def : def?.name
      if (typeof name === 'string' && name.trim() !== '') names.push(name.trim())
    }
    return names
  } catch {
    return []
  }
}

/**
 * 在 agent scope 上收紧工具集。
 *
 * 先用 `tools.definitions()` 拿宿主真实存在的全局工具名，按前缀算出只读白名单；
 * 万一宿主版本没有 `definitions()` 或名字集合有偏差，再按 `restrict()` 报错里列出的
 * 已知工具名重算一次。最终拿不到限定就返回 restricted:false —— 面板必须如实告诉
 * 用户「未能限定」，绝不假装成功。
 */
export function applyToolRestriction(agentCtx, logger) {
  const tools =
    (typeof agentCtx?.get === 'function' ? agentCtx.get('tools') : undefined) ?? agentCtx?.tools
  if (!tools || typeof tools.restrict !== 'function') {
    return { restricted: false, allow: [], reason: '当前宿主没有提供 tools.restrict()，无法强制限定工具范围。' }
  }
  let known = knownToolNames(tools)
  let allow = selectAssistantTools(known)
  let lastMessage = ''
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (allow.length === 0) {
      return {
        restricted: false,
        allow: [],
        reason:
          lastMessage ||
          `宿主已知的 ${known.length} 个全局工具里没有本插件的只读工具，无法限定范围。`,
      }
    }
    try {
      tools.restrict({ allow })
      logger?.info?.(`[dsh-project-db] assistant 工具已收紧到 ${allow.length} 个只读工具`)
      return { restricted: true, allow, reason: '' }
    } catch (error) {
      lastMessage = safeErrorMessage(error)
      const parsed = parseKnownTools(lastMessage)
      if (parsed === null) return { restricted: false, allow, reason: lastMessage }
      const retry = selectAssistantTools(parsed)
      const same = retry.length === allow.length && retry.every((name, index) => name === allow[index])
      if (same) return { restricted: false, allow: retry, reason: lastMessage }
      known = parsed
      allow = retry
      logger?.warn?.(`[dsh-project-db] assistant 工具白名单按宿主报错重算：${allow.length} 个`)
    }
  }
  return { restricted: false, allow, reason: lastMessage || '无法确定可用工具集合。' }
}

/** 把派生历史压成面板能直接渲染的结构（user 气泡 / assistant 气泡 + 工具折叠行）。 */
export function mapAssistantMessages(messages) {
  const items = []
  const toolParts = new Map()
  for (const message of Array.isArray(messages) ? messages : []) {
    const sourceKind = message?.source?.kind
    // 系统提示词不是对话内容，直接丢
    if (sourceKind === 'system-prompt') continue
    const blocks = Array.isArray(message?.content) ? message.content : []
    const role = message?.role
    if (role === 'user') {
      const text = blocks
        .filter((block) => block?.type === 'text')
        .map((block) => block.text)
        .join('')
        .trim()
      if (text) items.push({ id: String(message.id), role: 'user', text })
      continue
    }
    if (role === 'assistant') {
      const item = { id: String(message.id), role: 'assistant', text: '', reasoning: '', tools: [] }
      for (const block of blocks) {
        if (block?.type === 'text') item.text += block.text
        else if (block?.type === 'reasoning') item.reasoning += block.text
        else if (block?.type === 'tool-call') {
          const part = { id: String(block.id), name: String(block.name || ''), arguments: String(block.arguments || ''), result: '', isError: false }
          item.tools.push(part)
          toolParts.set(part.id, part)
        }
      }
      if (item.text.trim() || item.tools.length > 0 || item.reasoning.trim()) items.push(item)
      continue
    }
    if (role === 'tool') {
      const text = blocks
        .filter((block) => block?.type === 'text')
        .map((block) => block.text)
        .join('')
      const part = toolParts.get(String(message.toolCallId || ''))
      if (part) {
        part.result = text
        part.isError = Boolean(message.isError)
      } else if (text) {
        items.push({ id: String(message.id), role: 'tool', text, isError: Boolean(message.isError) })
      }
    }
  }
  return items
}

export class AssistantService {
  /**
   * @param {object} options
   * @param {object} options.ctx host plugin context（用于按需读取 agents / sessions / 模型路由）
   * @param {object} options.logger
   * @param {object} [options.config] 插件配置（可选 assistantProvider / assistantModel）
   */
  constructor({ ctx, logger, config = {} }) {
    this.ctx = ctx
    this.logger = logger
    this.config = config || {}
    this.records = new Map()
    this.disposed = false
  }

  #capability(name) {
    const service = typeof this.ctx?.get === 'function' ? this.ctx.get(name) : undefined
    if (!service) throw new AppError('UNSUPPORTED', `当前 DSH 没有提供 ${name} 服务，项目助手不可用。`, { status: 503 })
    return service
  }

  /** 模型路由：优先插件配置，其次跟随宿主当前默认选择。 */
  resolveRoute() {
    let selection = null
    try {
      const service = typeof this.ctx?.get === 'function' ? this.ctx.get('agentDefaultModel') : undefined
      selection = service?.currentSelection?.() ?? null
    } catch {
      selection = null
    }
    const provider = this.config.assistantProvider || selection?.provider
    const model = this.config.assistantModel || selection?.model
    if (!provider || !model) {
      throw new AppError(
        'UNSUPPORTED',
        '无法确定助手的模型：宿主没有默认模型（agentDefaultModel），插件配置里也没有 assistantProvider/assistantModel。',
        { status: 503 },
      )
    }
    return { provider, model, reasoningEffort: selection?.reasoningEffort }
  }

  /** 该 host session 已开的助手（一个面板会话一个）。 */
  #recordOf(assistantId, hostSessionId) {
    const record = this.records.get(String(assistantId || ''))
    if (!record) throw new AppError('NOT_FOUND', '助手会话不存在或已结束，请重新打开「助手」标签页。', { status: 404 })
    if (hostSessionId && record.hostSessionId && record.hostSessionId !== hostSessionId) {
      throw new AppError('FORBIDDEN', '不能访问其它会话的助手。', { status: 403 })
    }
    record.touchedAt = Date.now()
    return record
  }

  /** 同一 host session 已经开过就复用：面板重挂载（切页签、切面板）不丢对话。 */
  #recordForHostSession(hostSessionId, cwd) {
    const id = String(hostSessionId || '')
    if (!id) return null
    const wanted = typeof cwd === 'string' ? cwd.trim() : ''
    for (const record of this.records.values()) {
      if (record.hostSessionId !== id) continue
      // 换了项目目录就不再复用，否则 agent 还在旧目录里找文件。
      if (wanted && record.cwd && record.cwd !== wanted) continue
      record.touchedAt = Date.now()
      return record
    }
    return null
  }

  /** 回收长时间没人看的助手（只在内存里，避免 agent 泄漏）。 */
  #sweep(maxIdleMs = ASSISTANT_IDLE_MS) {
    const now = Date.now()
    for (const [key, record] of [...this.records]) {
      if (now - Number(record.touchedAt || 0) < maxIdleMs) continue
      this.records.delete(key)
      try {
        record?.handle?.agent?.cancel?.({ kind: 'disposed' })
      } catch {
        // 已结束的回合不用管
      }
      Promise.resolve(record?.handle?.dispose?.()).catch(() => {})
    }
  }

  #view(record) {
    let status = 'idle'
    try {
      status = record.handle?.agent?.status === 'running' ? 'running' : 'idle'
    } catch {
      status = 'idle'
    }
    let messages = []
    let sessionError = ''
    try {
      const session = this.#capability('sessions').get(record.sessionId)
      if (session) messages = mapAssistantMessages(session.deriveMessages())
      else sessionError = '宿主里找不到该会话（可能已被清理），请点「新对话」。'
    } catch (error) {
      sessionError = safeErrorMessage(error)
    }
    return {
      assistantId: record.assistantId,
      status,
      restriction: { restricted: record.restricted, allow: record.allow, reason: record.reason },
      messages,
      error: sessionError,
      createdAt: record.createdAt,
    }
  }

  /**
   * 打开（或复用）助手会话。
   * @param {object} params
   * @param {string} params.hostSessionId 面板所在 DSH 会话（用于隔离与审计）
   * @param {string} [params.cwd] 当前项目目录，作为 agent 的工作目录
   * @param {string} [params.assistantId] 已有助手 id，传入则直接返回现状
   */
  async open({ hostSessionId, cwd, assistantId }) {
    this.#sweep()
    if (assistantId) {
      const existing = this.records.get(String(assistantId))
      if (existing && (!hostSessionId || existing.hostSessionId === hostSessionId)) {
        existing.touchedAt = Date.now()
        return { ...this.#view(existing), reused: true }
      }
    }
    const reused = this.#recordForHostSession(hostSessionId, cwd)
    if (reused) return { ...this.#view(reused), reused: true }
    if (this.disposed) throw new AppError('UNSUPPORTED', '插件已停用，项目助手不可用。', { status: 503 })
    const agents = this.#capability('agents')
    if (typeof agents.create !== 'function') throw new AppError('UNSUPPORTED', '当前 DSH 的 agents 服务不支持创建 agent。', { status: 503 })

    const route = this.resolveRoute()
    const sessionId = crypto.randomUUID()
    const assistantKey = crypto.randomUUID()
    let restriction = { restricted: false, allow: [], reason: '尚未初始化' }

    const handle = await agents.create({
      sessionId,
      meta: {
        cwd: typeof cwd === 'string' && cwd.trim() !== '' ? cwd : undefined,
        origin: 'subagent',
      },
      agentOptions: route,
      setup: (agentCtx) => {
        restriction = applyToolRestriction(agentCtx, this.logger)
        if (!restriction.restricted) {
          this.logger?.warn?.(`[dsh-project-db] assistant 未能限定工具范围：${restriction.reason}`)
        }
        try {
          const systemPrompt =
            (typeof agentCtx?.get === 'function' ? agentCtx.get('systemPrompt') : undefined) ??
            agentCtx?.systemPrompt
          if (systemPrompt && typeof systemPrompt.section === 'function') {
            systemPrompt.section({ name: 'project-db-assistant:persona', order: 500, text: PERSONA_TEXT })
            systemPrompt.section({
              name: 'project-db-assistant:context',
              order: 900,
              text: () => {
                const lines = ['当前工作台上下文：']
                lines.push(`- 项目目录：${typeof cwd === 'string' && cwd ? cwd : '（未提供）'}`)
                lines.push('- 你只具备只读能力；需要写操作时提示用户到对应标签页手动完成。')
                return lines.join('\n')
              },
            })
          } else {
            this.logger?.warn?.('[dsh-project-db] assistant 拿不到 systemPrompt 服务，助手将没有中文人设说明。')
          }
        } catch (error) {
          this.logger?.warn?.(`[dsh-project-db] assistant 系统提示词注册失败：${safeErrorMessage(error)}`)
        }
      },
    })

    const record = {
      assistantId: assistantKey,
      sessionId,
      hostSessionId: hostSessionId || '',
      cwd: typeof cwd === 'string' ? cwd : '',
      handle,
      route,
      restricted: restriction.restricted,
      allow: restriction.allow,
      reason: restriction.reason,
      createdAt: new Date().toISOString(),
      touchedAt: Date.now(),
    }
    this.records.set(assistantKey, record)
    this.logger?.info?.(`[dsh-project-db] assistant opened ${assistantKey} (tools ${restriction.restricted ? 'restricted' : 'NOT restricted'})`)
    return { ...this.#view(record), reused: false }
  }

  /** 发一条用户消息（排队，不等待完成）。 */
  async send({ assistantId, hostSessionId, text }) {
    const record = this.#recordOf(assistantId, hostSessionId)
    const content = String(text || '').trim()
    if (content === '') throw new AppError('INVALID_INPUT', '消息内容不能为空。')
    if (content.length > 8000) throw new AppError('INVALID_INPUT', '单条消息不能超过 8000 字。')
    const agent = record.handle?.agent
    if (!agent || typeof agent.followup !== 'function') {
      throw new AppError('UNSUPPORTED', '当前 DSH 的 agent 不支持追加消息。', { status: 503 })
    }
    const session = this.#capability('sessions').get(record.sessionId)
    if (!session) throw new AppError('NOT_FOUND', '宿主里找不到该会话，请点「新对话」。', { status: 404 })
    agent.followup({
      id: crypto.randomUUID(),
      role: 'user',
      content: [{ type: 'text', text: content }],
      source: { kind: 'user' },
    })
    return { accepted: true }
  }

  /** 停止当前这一轮（保留后续队列）。 */
  async stop({ assistantId, hostSessionId }) {
    const record = this.#recordOf(assistantId, hostSessionId)
    const agent = record.handle?.agent
    if (agent && typeof agent.cancel === 'function') agent.cancel({ kind: 'user' })
    return { stopped: true }
  }

  /** 关闭一个助手：取消在跑的回合并释放 agent/session。 */
  async close({ assistantId, hostSessionId }) {
    const key = String(assistantId || '')
    const record = this.records.get(key)
    if (!record) return { closed: false }
    if (hostSessionId && record.hostSessionId && record.hostSessionId !== hostSessionId) {
      throw new AppError('FORBIDDEN', '不能关闭其它会话的助手。', { status: 403 })
    }
    this.records.delete(key)
    try {
      record.handle?.agent?.cancel?.({ kind: 'disposed' })
    } catch {
      // 已经结束的回合不用管
    }
    try {
      await record.handle?.dispose?.()
    } catch (error) {
      this.logger?.warn?.(`[dsh-project-db] assistant dispose 失败：${safeErrorMessage(error)}`)
    }
    return { closed: true }
  }

  /** 面板「新对话」：关掉旧的，开一个干净的。 */
  async reset({ assistantId, hostSessionId, cwd }) {
    if (assistantId) await this.close({ assistantId, hostSessionId }).catch(() => {})
    return this.open({ hostSessionId, cwd })
  }

  /** 面板侧轮询。 */
  state({ assistantId, hostSessionId }) {
    const record = this.#recordOf(assistantId, hostSessionId)
    return this.#view(record)
  }

  async dispose() {
    this.disposed = true
    const keys = [...this.records.keys()]
    for (const key of keys) {
      const record = this.records.get(key)
      this.records.delete(key)
      try {
        record?.handle?.agent?.cancel?.({ kind: 'disposed' })
      } catch {
        // ignore
      }
      try {
        await record?.handle?.dispose?.()
      } catch {
        // ignore
      }
    }
  }
}

export function isAssistantId(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
}
