/**
 * Database panel routes: connections, grants, metadata, read-only query and
 * result export. All project-scoped routes resolve the project from the host
 * session and every read path goes through the grant check in its service.
 */

import { ACTIONS, LIMITS } from '../constants.js'
import { AppError, publicError } from '../errors.js'
import {
  parseConnectionInput,
  redactConnection,
  validatePasswordForTest,
} from '../config/schema.js'
import { exportConnections, importConnections, validatePassphrase } from '../config/import-export.js'
import { normalizeProjectKey } from '../utils.js'
import { testConnection } from '../database/adapter.js'

function publicConnection(services, connection, projectKey) {
  const granted = projectKey ? services.auth.isGranted(connection.id, projectKey) : false
  return redactConnection(connection, {
    hasPassword: services.store.hasPassword(connection.id),
    granted,
  })
}

function projectView(services, context) {
  return {
    project: {
      path: context.projectPath,
      key: context.projectKey,
      hasProject: context.hasProject,
      sessionId: context.sessionId,
      sessionPath: context.sessionPath || '',
      source: context.projectSource || 'session',
      workspaceId: context.workspaceId || '',
    },
    connections: services.store
      .listConnections()
      .map((connection) => publicConnection(services, connection, context.projectKey)),
  }
}

async function mapLimit(items, limit, operation) {
  const results = new Array(items.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      results[index] = await operation(items[index], index)
    }
  })
  await Promise.all(workers)
  return results
}

async function runTest(services, connection, password, database) {
  const startedAt = Date.now()
  try {
    const result = await testConnection({ connection, password, database, logger: services.logger })
    return { ok: true, engine: connection.engine, durationMs: result.durationMs }
  } catch (error) {
    return {
      ok: false,
      engine: connection.engine,
      durationMs: Date.now() - startedAt,
      error: publicError(error),
    }
  }
}

export function createDbRoutes(services) {
  const requireProject = (requestContext) => services.resolver.requireContext(requestContext.context)

  return [
    {
      method: 'GET',
      path: '/context',
      handler: async ({ requestContext }) => projectView(services, requestContext.context),
    },
    {
      // Project picker options: the user's workspace projects, so the panel can
      // switch away from the session directory without inventing a new path.
      method: 'GET',
      path: '/projects',
      handler: async ({ requestContext }) => {
        const context = requestContext.context
        const projects = services.resolver.projects().map((row) => ({
          title: row.title,
          path: row.path,
          workspaceId: row.workspaceId,
          current: normalizeProjectKey(row.path) === context.projectKey,
        }))
        return {
          projects,
          current: {
            path: context.projectPath,
            key: context.projectKey,
            hasProject: context.hasProject,
            sessionId: context.sessionId,
            sessionPath: context.sessionPath || '',
            source: context.projectSource || 'session',
            workspaceId: context.workspaceId || '',
          },
        }
      },
    },
    {
      method: 'GET',
      path: '/connections',
      handler: async ({ requestContext }) => projectView(services, requestContext.context),
    },
    {
      method: 'POST',
      path: '/connections',
      action: ACTIONS.connectionCreate,
      handler: async ({ body, requestContext }) => {
        const { connection, password } = parseConnectionInput(body)
        const created = await services.audit.track(
          {
            action: ACTIONS.connectionCreate,
            project: requestContext.context.projectPath,
            connectionName: connection.name,
            details: { engine: connection.engine, host: connection.host, port: connection.port },
          },
          async () => services.store.addConnection(connection, password ?? ''),
        )
        return { connection: publicConnection(services, created, requestContext.context.projectKey) }
      },
    },
    {
      method: 'PUT',
      path: '/connections/:id',
      action: ACTIONS.connectionUpdate,
      handler: async ({ body, params, requestContext }) => {
        const existing = services.store.getConnection(params.id)
        if (!existing) throw new AppError('NOT_FOUND', '连接不存在。')
        const { connection, password } = parseConnectionInput(
          { ...body, id: params.id },
          { preserveTimestamps: true },
        )
        const updated = await services.audit.track(
          {
            action: ACTIONS.connectionUpdate,
            project: requestContext.context.projectPath,
            connectionId: params.id,
            connectionName: connection.name,
            details: { engine: connection.engine, passwordChanged: typeof password === 'string' },
          },
          async () => {
            const record = services.store.updateConnection(connection, { password })
            await services.manager.invalidate(params.id)
            return record
          },
        )
        return { connection: publicConnection(services, updated, requestContext.context.projectKey) }
      },
    },
    {
      method: 'DELETE',
      path: '/connections/:id',
      action: ACTIONS.connectionDelete,
      handler: async ({ params, requestContext }) => {
        const existing = services.store.getConnection(params.id)
        if (!existing) throw new AppError('NOT_FOUND', '连接不存在。')
        await services.audit.track(
          {
            action: ACTIONS.connectionDelete,
            project: requestContext.context.projectPath,
            connectionId: existing.id,
            connectionName: existing.name,
            details: { engine: existing.engine },
          },
          async () => {
            services.store.deleteConnection(existing.id)
            await services.manager.invalidate(existing.id)
            return true
          },
        )
        return {
          deleted: true,
          connectionId: existing.id,
          note: '仅删除了本地配置、口令与授权；未对数据库做任何操作。',
        }
      },
    },
    {
      method: 'POST',
      path: '/connections/test',
      action: ACTIONS.connectionTest,
      handler: async ({ body, requestContext }) => {
        const { connection, password } = parseConnectionInput(body)
        validatePasswordForTest(password)
        const result = await runTest(services, connection, password, body.database)
        services.audit.record({
          action: ACTIONS.connectionTest,
          project: requestContext.context.projectPath,
          connectionName: connection.name,
          outcome: result.ok ? 'ok' : 'error',
          category: result.error?.category,
          reason: result.error?.message,
          durationMs: result.durationMs,
          details: { engine: connection.engine, draft: true },
        })
        return { result }
      },
    },
    {
      method: 'POST',
      path: '/connections/:id/test',
      action: ACTIONS.connectionTest,
      handler: async ({ body, params, requestContext }) => {
        const connection = services.store.getConnection(params.id)
        if (!connection) throw new AppError('NOT_FOUND', '连接不存在。')
        const supplied = typeof body.password === 'string' && body.password !== '' ? body.password : undefined
        const password = supplied ?? services.store.getPassword(connection.id)
        if (!password) {
          throw new AppError('INVALID_INPUT', '该连接尚未保存口令，请输入口令后再测试。', { details: { field: 'password' } })
        }
        const result = await runTest(services, connection, password, body.database)
        services.audit.record({
          action: ACTIONS.connectionTest,
          project: requestContext.context.projectPath,
          connectionId: connection.id,
          connectionName: connection.name,
          outcome: result.ok ? 'ok' : 'error',
          category: result.error?.category,
          reason: result.error?.message,
          durationMs: result.durationMs,
          details: { engine: connection.engine },
        })
        return { result }
      },
    },
    {
      method: 'POST',
      path: '/connections/batch-test',
      action: ACTIONS.connectionBatchTest,
      handler: async ({ body, requestContext }) => {
        const all = services.store.listConnections()
        let targets = all
        if (Array.isArray(body.ids) && body.ids.length > 0) {
          const wanted = new Set(body.ids.slice(0, 50))
          targets = all.filter((connection) => wanted.has(connection.id))
        }
        if (targets.length === 0) throw new AppError('NOT_FOUND', '没有可测试的连接。')
        const startedAt = Date.now()
        const results = await mapLimit(targets, 3, async (connection) => {
          const password = services.store.getPassword(connection.id)
          if (!password) {
            return {
              id: connection.id,
              name: connection.name,
              engine: connection.engine,
              ok: false,
              error: { code: 'INVALID_INPUT', message: '尚未保存口令。', category: 'config' },
              durationMs: 0,
            }
          }
          return { id: connection.id, name: connection.name, ...(await runTest(services, connection, password)) }
        })
        const failed = results.filter((item) => !item.ok).length
        services.audit.record({
          action: ACTIONS.connectionBatchTest,
          project: requestContext.context.projectPath,
          outcome: failed === 0 ? 'ok' : 'error',
          reason: failed === 0 ? '' : `${failed} 个连接测试失败`,
          durationMs: Date.now() - startedAt,
          details: { total: results.length, failed },
        })
        return { results, total: results.length, failed }
      },
    },
    {
      method: 'POST',
      path: '/connections/export',
      action: ACTIONS.connectionsExport,
      handler: async ({ body, requestContext }) => {
        const passphrase = validatePassphrase(body.passphrase)
        const ids = Array.isArray(body.ids) && body.ids.length > 0 ? body.ids : undefined
        return services.audit.track(
          {
            action: ACTIONS.connectionsExport,
            project: requestContext.context.projectPath,
            details: { count: ids?.length },
          },
          async () => {
            const exported = exportConnections(services.store, passphrase, { connectionIds: ids })
            return {
              filename: exported.suggestedFilename,
              content: exported.json,
              count: exported.count,
              note: '导出文件已使用口令加密，请与口令分开保存。',
            }
          },
        )
      },
    },
    {
      method: 'POST',
      path: '/connections/import',
      action: ACTIONS.connectionsImport,
      handler: async ({ body, requestContext }) => {
        const passphrase = validatePassphrase(body.passphrase)
        const text = typeof body.text === 'string' ? body.text : ''
        if (!text) throw new AppError('INVALID_INPUT', '请选择要导入的导出文件。')
        return services.audit.track(
          {
            action: ACTIONS.connectionsImport,
            project: requestContext.context.projectPath,
          },
          async () => {
            const result = importConnections(services.store, {
              text,
              passphrase,
              parseConnection: parseConnectionInput,
            })
            return {
              summary: result.summary,
              connections: result.imported.map((connection) =>
                publicConnection(services, connection, requestContext.context.projectKey),
              ),
              note: '导入不会覆盖已有连接，也不会自动授予项目只读权限。',
            }
          },
        )
      },
    },
    {
      method: 'POST',
      path: '/grants',
      action: ACTIONS.grantCreate,
      handler: async ({ body, requestContext }) => {
        const context = requireProject(requestContext)
        const connection = services.store.getConnection(body.connectionId)
        if (!connection) throw new AppError('NOT_FOUND', '连接不存在。')
        await services.audit.track(
          {
            action: ACTIONS.grantCreate,
            project: context.projectPath,
            connectionId: connection.id,
            connectionName: connection.name,
            details: { projectKey: context.projectKey },
          },
          async () => services.auth.grant(connection.id, context.projectKey),
        )
        return { granted: true, connectionId: connection.id, projectKey: context.projectKey }
      },
    },
    {
      method: 'DELETE',
      path: '/grants/:connectionId',
      action: ACTIONS.grantRevoke,
      handler: async ({ params, requestContext }) => {
        const context = requireProject(requestContext)
        const connection = services.store.getConnection(params.connectionId)
        if (!connection) throw new AppError('NOT_FOUND', '连接不存在。')
        await services.audit.track(
          {
            action: ACTIONS.grantRevoke,
            project: context.projectPath,
            connectionId: connection.id,
            connectionName: connection.name,
            details: { projectKey: context.projectKey },
          },
          async () => services.auth.revoke(connection.id, context.projectKey),
        )
        return { granted: false, connectionId: connection.id, projectKey: context.projectKey }
      },
    },
    {
      method: 'POST',
      path: '/metadata/list',
      action: ACTIONS.metadataList,
      handler: async ({ body, requestContext }) => {
        const context = requireProject(requestContext)
        return services.metadata.list(body.connectionId, body, context)
      },
    },
    {
      method: 'POST',
      path: '/metadata/preview',
      action: ACTIONS.previewRows,
      handler: async ({ body, requestContext }) => {
        const context = requireProject(requestContext)
        return services.metadata.preview(body.connectionId, body, context)
      },
    },
    {
      method: 'POST',
      path: '/query',
      action: ACTIONS.queryReadonly,
      handler: async ({ body, requestContext }) => {
        const context = requireProject(requestContext)
        return services.query.run(body.connectionId, body, context)
      },
    },
    {
      method: 'GET',
      path: '/query/history',
      action: ACTIONS.queryReadonly,
      handler: async ({ requestContext, query }) => {
        const context = requireProject(requestContext)
        const limit = Math.max(1, Math.min(LIMITS.maxHistoryEntries, Number(query.get('limit')) || 20))
        return { entries: services.query.listHistory(context, limit) }
      },
    },
    {
      method: 'DELETE',
      path: '/query/history',
      handler: async ({ requestContext }) => {
        const context = requireProject(requestContext)
        services.query.clearHistory(context)
        return { cleared: true }
      },
    },
    {
      method: 'POST',
      path: '/results/export',
      action: ACTIONS.resultExport,
      handler: async ({ body, requestContext }) => {
        const context = requireProject(requestContext)
        return services.exporter.export(body.connectionId, body, context)
      },
    },
    {
      method: 'POST',
      path: '/analysis/snapshot',
      action: ACTIONS.analysisSnapshot,
      handler: async ({ body, requestContext }) => {
        const context = requireProject(requestContext)
        const { markdown, ...result } = await services.analysis.snapshot(body.connectionId, body, context)
        // The full document can be hundreds of KiB; the panel only needs a taste
        // of it plus the path and the task card.
        return { ...result, preview: typeof markdown === 'string' ? markdown.slice(0, 4000) : '' }
      },
    },
    {
      method: 'POST',
      path: '/analysis/folders',
      action: ACTIONS.analysisFolders,
      handler: async ({ body, requestContext }) => {
        const context = requireProject(requestContext)
        return services.analysis.listFolders(body, context)
      },
    },
    {
      method: 'POST',
      path: '/analysis/prepare',
      action: ACTIONS.analysisPrepare,
      handler: async ({ body, requestContext }) => {
        const context = requireProject(requestContext)
        return services.analysis.prepare(body.connectionId, body, context)
      },
    },
    {
      method: 'POST',
      path: '/analysis/check',
      action: ACTIONS.analysisCheck,
      handler: async ({ body, requestContext }) => {
        const context = requireProject(requestContext)
        return services.analysis.docStatus(body, context)
      },
    },
  ]
}