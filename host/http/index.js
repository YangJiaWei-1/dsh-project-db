/**
 * HTTP entry point for the panel.
 *
 * The host does not authenticate plugin prefix routes, so every request first
 * passes through the host Connection fence (`ctx.connection.requestRejection`).
 * The project identity defaults to the host session header. A panel may send
 * `x-dsh-project-path` (URL-encoded) to pick another project, but only one that
 * the resolver accepts: the session directory itself or a workspace project.
 * Nothing in the request body can select a project.
 */

import { API_PREFIX, LIMITS } from '../constants.js'
import { AppError, isDeniedCode, publicError, safeErrorMessage } from '../errors.js'
import { validateSessionId } from '../config/schema.js'
import { createAssistantRoutes } from './assistant-routes.js'
import { createDbRoutes } from './db-routes.js'
import { createCodeAnalysisRoutes } from './code-analysis-routes.js'
import { createFeishuRoutes } from './feishu-routes.js'
import { createGitRoutes } from './git-routes.js'

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

function sendJson(res, status, payload) {
  if (res.headersSent) return
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(payload))
}

function compileRoute(route) {
  const keys = []
  const pattern = route.path
    .split('/')
    .map((segment) => {
      if (!segment.startsWith(':')) return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      keys.push(segment.slice(1))
      return '([^/]+)'
    })
    .join('/')
  return { ...route, regex: new RegExp(`^${pattern}$`), keys }
}

async function readJsonBody(req) {
  const method = (req.method || 'GET').toUpperCase()
  if (!BODY_METHODS.has(method)) return {}
  const declared = Number(req.headers['content-length'])
  if (Number.isFinite(declared) && declared > LIMITS.maxHttpBodyBytes) {
    throw new AppError('QUERY_LIMIT_EXCEEDED', `请求体超过 ${Math.round(LIMITS.maxHttpBodyBytes / 1024)} KiB 上限。`, {
      status: 413,
    })
  }
  const chunks = []
  let size = 0
  let tooLarge = false
  for await (const chunk of req) {
    size += chunk.length
    if (size > LIMITS.maxHttpBodyBytes) {
      tooLarge = true
      continue
    }
    chunks.push(chunk)
  }
  if (tooLarge) {
    throw new AppError('QUERY_LIMIT_EXCEEDED', `请求体超过 ${Math.round(LIMITS.maxHttpBodyBytes / 1024)} KiB 上限。`, {
      status: 413,
    })
  }
  if (size === 0) return {}
  let parsed
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new AppError('INVALID_INPUT', '请求体不是合法 JSON。')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AppError('INVALID_INPUT', '请求体必须是 JSON 对象。')
  }
  return parsed
}

function resolveSessionId(req, url) {
  const header = req.headers['x-dsh-session-id']
  const raw = Array.isArray(header) ? header[0] : header || url.searchParams.get('sessionId') || ''
  if (!raw) return ''
  return validateSessionId(String(raw))
}

/**
 * Optional project pick from the panel. The header is URL-encoded because
 * Windows paths may contain non-Latin1 characters, which HTTP headers reject.
 * The value is untrusted until the resolver matches it against the allow-list.
 */
function resolveProjectPath(req) {
  const header = req.headers['x-dsh-project-path']
  const raw = Array.isArray(header) ? header[0] : header
  if (typeof raw !== 'string' || raw.trim() === '') return ''
  try {
    return decodeURIComponent(raw).trim()
  } catch {
    throw new AppError('INVALID_INPUT', '项目路径请求头编码无效。')
  }
}

/**
 * @param {object} options
 * @param {object} options.ctx host plugin context
 * @param {object} options.services assembled services
 * @param {object} options.logger
 */
export function createHttpRouter({ ctx, services, logger }) {
  const routes = [
    ...createDbRoutes(services),
    ...createGitRoutes(services),
    ...createCodeAnalysisRoutes(services),
    ...createFeishuRoutes(services),
    ...createAssistantRoutes(services),
  ].map(compileRoute)

  return async function handleProjectDbRequest(req, res) {
    try {
      const rejection = ctx.connection?.requestRejection?.(req)
      if (typeof rejection === 'number') {
        sendJson(res, rejection, {
          ok: false,
          error: {
            code: rejection === 401 ? 'UNAUTHORIZED' : 'FORBIDDEN',
            message: rejection === 401 ? '需要浏览器认证。' : '请求来源不受信任。',
            category: 'authentication',
          },
        })
        return
      }

      const url = new URL(req.url || '/', 'http://localhost')
      const pathname = url.pathname.startsWith(API_PREFIX) ? url.pathname.slice(API_PREFIX.length) || '/' : url.pathname
      const method = (req.method || 'GET').toUpperCase()
      const route = routes.find((candidate) => candidate.method === method && candidate.regex.test(pathname))
      if (!route) {
        sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: `未知接口：${method} ${pathname}`, category: 'not_found' } })
        return
      }

      const match = route.regex.exec(pathname)
      const params = {}
      route.keys.forEach((key, index) => {
        try {
          params[key] = decodeURIComponent(match[index + 1])
        } catch {
          throw new AppError('INVALID_INPUT', `路径参数 ${key} 编码无效。`)
        }
      })

      const body = await readJsonBody(req)
      const sessionId = resolveSessionId(req, url)
      const projectPath = resolveProjectPath(req)
      const context = services.resolver.resolve(sessionId, projectPath)
      const requestContext = { sessionId, context, projectPath, query: url.searchParams, logger }

      const result = await route.handler({
        req,
        res,
        body,
        params,
        url,
        query: url.searchParams,
        services,
        requestContext,
      })
      if (result !== undefined && !res.headersSent) {
        sendJson(res, result.__status || 200, { ok: true, ...result })
      }
    } catch (error) {
      const payload = publicError(error)
      if (!(error instanceof AppError)) {
        logger?.error?.(`[dsh-project-db] http error: ${safeErrorMessage(error)}`)
      }
      try {
        if (isDeniedCode(payload.code)) {
          services.audit.record({
            action: 'http.denied',
            project: '',
            outcome: 'denied',
            reason: payload.message,
            category: payload.category,
          })
        }
      } catch {
        // never mask the original error
      }
      sendJson(res, error instanceof AppError ? error.status : 500, { ok: false, error: payload })
    }
  }
}