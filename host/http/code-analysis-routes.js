/**
 * HTTP routes for the code-analysis panel.
 *
 * All routes are project-scoped: the resolver refuses to guess a project from
 * a bare HTTP request. Validation here is deliberately shallow; path and
 * output-root safety lives in `state-service` / `safe-path`.
 */

import { AppError } from '../errors.js'
import { TASK_ID_PATTERN } from '../code-analysis/state-service.js'

const MAX_INPUT_LENGTH = 1024
const MAX_DIR_LENGTH = 300

function requireString(value, name, { max = MAX_INPUT_LENGTH, allowEmpty = false } = {}) {
  if (typeof value !== 'string') {
    throw new AppError('INVALID_INPUT', `${name} 必须是字符串。`)
  }
  const text = value.trim()
  if (!text && !allowEmpty) {
    throw new AppError('INVALID_INPUT', `${name} 不能为空。`)
  }
  if (text.length > max) {
    throw new AppError('INVALID_INPUT', `${name} 超过长度上限。`)
  }
  return text
}

function requireTaskId(value) {
  const taskId = requireString(value, 'taskId', { max: 64 })
  if (!TASK_ID_PATTERN.test(taskId)) {
    throw new AppError('INVALID_INPUT', 'taskId 格式非法。')
  }
  return taskId
}

function requireInput(value, name) {
  if (typeof value !== 'string') {
    throw new AppError('INVALID_INPUT', `${name} 必须是字符串。`)
  }
  const text = value.trim()
  if (!text) {
    throw new AppError('CODE_ANALYSIS_INPUT_REQUIRED', '请选择代码文件夹和需求详情文件。')
  }
  if (text.length > MAX_INPUT_LENGTH) {
    throw new AppError('INVALID_INPUT', `${name} 超过长度上限。`)
  }
  return text
}

function optionalString(value, name, options) {
  if (value === undefined || value === null) return ''
  return requireString(value, name, { ...options, allowEmpty: true })
}

export function createCodeAnalysisRoutes(services) {
  const service = services.codeAnalysis
  const requireProject = (requestContext) => services.resolver.requireContext(requestContext.context)

  return [
    {
      method: 'POST',
      path: '/code-analysis/browse',
      handler: async ({ body, requestContext }) => {
        requireProject(requestContext)
        const target = optionalString(body?.path, 'path', { max: MAX_INPUT_LENGTH })
        const mode = body?.mode === 'file' ? 'file' : 'dir'
        return service.browse({ path: target, mode }, requestContext.context)
      },
    },
    {
      method: 'POST',
      path: '/code-analysis/read',
      handler: async ({ body, requestContext }) => {
        requireProject(requestContext)
        return service.readFile(
          {
            path: requireString(body?.path, 'path', { max: MAX_INPUT_LENGTH }),
            maxBytes: body?.maxBytes,
          },
          requestContext.context,
        )
      },
    },
    {
      method: 'POST',
      path: '/code-analysis/inspect',
      handler: async ({ body, requestContext }) => {
        requireProject(requestContext)
        return service.inspect(
          {
            codeFolder: requireInput(body?.codeFolder, 'codeFolder'),
            requirementFile: requireInput(body?.requirementFile, 'requirementFile'),
          },
          requestContext.context,
        )
      },
    },
    {
      method: 'POST',
      path: '/code-analysis/prepare',
      handler: async ({ body, requestContext }) => {
        requireProject(requestContext)
        return service.prepare(
          {
            codeFolder: requireInput(body?.codeFolder, 'codeFolder'),
            requirementFile: requireInput(body?.requirementFile, 'requirementFile'),
          },
          requestContext.context,
        )
      },
    },
    {
      method: 'POST',
      path: '/code-analysis/state',
      handler: async ({ body, requestContext }) => {
        requireProject(requestContext)
        return service.state({ taskId: requireTaskId(body?.taskId) }, requestContext.context)
      },
    },
    {
      method: 'POST',
      path: '/code-analysis/module-prompt',
      handler: async ({ body, requestContext }) => {
        requireProject(requestContext)
        return service.modulePrompt(
          {
            taskId: requireTaskId(body?.taskId),
            dir: requireString(body?.dir, 'dir', { max: MAX_DIR_LENGTH }),
          },
          requestContext.context,
        )
      },
    },
    {
      method: 'POST',
      path: '/code-analysis/tasks',
      handler: async ({ requestContext }) => {
        requireProject(requestContext)
        return service.listTasks(requestContext.context)
      },
    },
    {
      method: 'POST',
      path: '/code-analysis/tasks/session',
      handler: async ({ body, requestContext }) => {
        requireProject(requestContext)
        const scope = body?.scope === 'module' ? 'module' : body?.scope === 'structure' ? 'structure' : ''
        if (!scope) throw new AppError('INVALID_INPUT', 'scope 必须是 structure 或 module。')
        const status = body?.status
        if (status !== undefined && !['submitted', 'sent', 'prefilled', 'failed'].includes(status)) {
          throw new AppError('INVALID_INPUT', 'status 非法。')
        }
        return service.recordSession(
          {
            taskId: requireTaskId(body?.taskId),
            scope,
            dir: scope === 'module' ? requireString(body?.dir, 'dir', { max: MAX_DIR_LENGTH }) : undefined,
            sessionId: requireString(body?.sessionId, 'sessionId', { max: 128 }),
            status,
          },
          requestContext.context,
        )
      },
    },
  ]
}