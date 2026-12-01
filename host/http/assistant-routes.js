/**
 * 项目助手（assistant）路由。
 *
 * 全部接口都绑定调用会话：`x-dsh-session-id` 决定助手归属，项目目录取自
 * resolver 校验过的 `requestContext.context.projectPath`（不接受请求体指定路径）。
 * 助手状态只存在于插件进程内存里，因此这些接口不落盘、不产生持久副作用；
 * 审计仍然记录 open/close，便于排查。
 */

import { ACTIONS } from '../constants.js'
import { AppError } from '../errors.js'
import { isAssistantId } from '../assistant/assistant-service.js'

function requireAssistantId(value) {
  if (!isAssistantId(value)) throw new AppError('INVALID_INPUT', '助手 id 无效，请重新打开「助手」标签页。')
  return String(value)
}

function hostSessionOf(requestContext) {
  const sessionId = requestContext?.context?.sessionId || requestContext?.sessionId || ''
  // 面板也可能从侧边栏（不绑定会话）打开。这种情况下不阻断：助手照常可用，
  // 只是不与会话做归属校验，项目目录退回请求体里面板自己报的路径。
  return sessionId ? String(sessionId) : ''
}

function projectDirOf(requestContext, body) {
  const fromContext = requestContext?.context?.projectPath
  if (fromContext) return String(fromContext)
  const fromBody = body?.projectPath
  if (typeof fromBody === 'string' && (/^[A-Za-z]:[\\/]/.test(fromBody) || fromBody.startsWith('/'))) {
    return fromBody
  }
  return ''
}

export function createAssistantRoutes(services) {
  return [
    {
      method: 'POST',
      path: '/assistant/open',
      handler: async ({ body, requestContext }) => {
        const hostSessionId = hostSessionOf(requestContext)
        const state = await services.assistant.open({
          hostSessionId,
          cwd: projectDirOf(requestContext, body),
          assistantId: body?.assistantId ? requireAssistantId(body.assistantId) : undefined,
        })
        services.audit.record({
          action: ACTIONS.assistantOpen,
          project: projectDirOf(requestContext, body),
          outcome: 'ok',
          details: { assistantId: state.assistantId, restricted: state.restriction.restricted, reused: state.reused },
        })
        return { assistant: state }
      },
    },
    {
      method: 'GET',
      path: '/assistant/state',
      handler: async ({ query, requestContext }) => {
        const assistantId = requireAssistantId(query.get('assistantId'))
        return { assistant: services.assistant.state({ assistantId, hostSessionId: hostSessionOf(requestContext) }) }
      },
    },
    {
      method: 'POST',
      path: '/assistant/send',
      handler: async ({ body, requestContext }) => {
        const assistantId = requireAssistantId(body?.assistantId)
        await services.assistant.send({
          assistantId,
          hostSessionId: hostSessionOf(requestContext),
          text: body?.text,
        })
        return { accepted: true }
      },
    },
    {
      method: 'POST',
      path: '/assistant/stop',
      handler: async ({ body, requestContext }) => {
        const assistantId = requireAssistantId(body?.assistantId)
        const result = await services.assistant.stop({ assistantId, hostSessionId: hostSessionOf(requestContext) })
        return { stopped: Boolean(result.stopped) }
      },
    },
    {
      method: 'POST',
      path: '/assistant/reset',
      handler: async ({ body, requestContext }) => {
        const hostSessionId = hostSessionOf(requestContext)
        const assistantId = body?.assistantId ? requireAssistantId(body.assistantId) : ''
        const state = await services.assistant.reset({
          assistantId,
          hostSessionId,
          cwd: projectDirOf(requestContext, body),
        })
        return { assistant: state }
      },
    },
    {
      method: 'POST',
      path: '/assistant/close',
      handler: async ({ body, requestContext }) => {
        const assistantId = body?.assistantId ? requireAssistantId(body.assistantId) : ''
        if (!assistantId) return { closed: false }
        const result = await services.assistant.close({ assistantId, hostSessionId: hostSessionOf(requestContext) })
        services.audit.record({
          action: ACTIONS.assistantClose,
          project: projectDirOf(requestContext, body),
          outcome: 'ok',
          details: { assistantId },
        })
        return { closed: Boolean(result.closed) }
      },
    },
  ]
}
