/**
 * Git routes. Git work is not project-granted, but it is still tied to the
 * calling session for audit and for task ownership: one session cannot read or
 * cancel another session's clone task.
 */

import { ACTIONS } from '../constants.js'
import { AppError } from '../errors.js'

function gitContext(requestContext) {
  const { context } = requestContext
  if (!context.sessionId) {
    throw new AppError('UNAUTHORIZED', '缺少会话标识，无法启动或查看克隆任务。')
  }
  if (context.hasProject) return context
  return {
    ...context,
    projectPath: '',
    projectKey: `session:${context.sessionId}`,
    hasProject: false,
  }
}

export function createGitRoutes(services) {
  return [
    {
      method: 'GET',
      path: '/git/capability',
      action: ACTIONS.gitCheck,
      handler: async ({ requestContext, query }) => {
        const state = await services.gitCapability.check({ force: query.get('refresh') === '1' })
        services.audit.record({
          action: ACTIONS.gitCheck,
          project: requestContext.context.projectPath,
          outcome: state.available ? 'ok' : 'error',
          reason: state.available ? '' : state.message,
          category: state.available ? undefined : 'git',
          details: { version: state.version },
        })
        return { git: state }
      },
    },
    {
      method: 'POST',
      path: '/git/preview',
      handler: async ({ body, requestContext }) => {
        gitContext(requestContext)
        return services.clone.preview(body)
      },
    },
    {
      method: 'POST',
      path: '/git/clone',
      action: ACTIONS.gitCloneStart,
      handler: async ({ body, requestContext }) => {
        const context = gitContext(requestContext)
        const task = await services.clone.start(body, context)
        return { task }
      },
    },
    {
      method: 'GET',
      path: '/git/tasks',
      handler: async ({ requestContext, query }) => {
        const context = gitContext(requestContext)
        const limit = Math.max(1, Math.min(50, Number(query.get('limit')) || 10))
        return { tasks: services.clone.list(context.projectKey, limit) }
      },
    },
    {
      method: 'GET',
      path: '/git/tasks/:id',
      handler: async ({ params, requestContext }) => {
        const context = gitContext(requestContext)
        return { task: services.clone.getStatus(params.id, context.projectKey) }
      },
    },
    {
      method: 'POST',
      path: '/git/tasks/:id/cancel',
      action: ACTIONS.gitCloneCancel,
      handler: async ({ params, requestContext }) => {
        const context = gitContext(requestContext)
        return { task: services.clone.cancel(params.id, context.projectKey) }
      },
    },
  ]
}