/**
 * Database tools exposed to the model. They share the exact same services as
 * the panel: project grant, read-only validation, result limits and audit.
 */

import { TOOL_NAMES, DB_TOOL_DEFINITIONS, TOOL_OUTPUT } from './definitions.js'
import { auditToolFailure, createToolResult, sessionIdOf } from './result.js'

const { ok, fail } = createToolResult({
  limit: 120_000,
  hint: '输出过大，已截断；请缩小查询范围或使用面板查看',
})

function compactQueryResult(result) {
  const maxRows = 100
  return {
    connectionId: result.connectionId,
    connectionName: result.connectionName,
    engine: result.engine,
    database: result.database,
    statementCount: result.statementCount,
    executedCount: result.executedCount,
    stopped: result.stopped,
    durationMs: result.durationMs,
    statements: result.statements.map((statement) =>
      statement.ok
        ? {
            index: statement.index,
            ok: true,
            columns: statement.columns,
            rowCount: statement.rowCount,
            rows: statement.rows.slice(0, maxRows),
            rowsShown: Math.min(maxRows, statement.rows.length),
            truncated: Boolean(statement.truncated) || statement.rows.length > maxRows,
            durationMs: statement.durationMs,
          }
        : {
            index: statement.index,
            ok: false,
            error: statement.error,
            statementPreview: statement.statement.slice(0, 300),
            durationMs: statement.durationMs,
          },
    ),
    limits: result.limits,
  }
}

function dbContext(services, exec, action, connectionId) {
  const sessionId = sessionIdOf(exec)
  const context = services.resolver.resolve(sessionId)
  try {
    return services.resolver.require(sessionId)
  } catch (error) {
    auditToolFailure(services, error, { action, project: context.projectPath, connectionId })
    throw error
  }
}

export function registerDbTools(ctx, services) {
  const handlers = {
    [TOOL_NAMES.listConnections]: async (_args, exec) => {
      try {
        const context = services.resolver.resolve(sessionIdOf(exec))
        const connections = services.store.listConnections().map((connection) => ({
          id: connection.id,
          name: connection.name,
          engine: connection.engine,
          host: connection.host,
          port: connection.port,
          database: connection.database || '',
          username: connection.username,
          tls: connection.tls?.mode || 'disable',
          hasPassword: services.store.hasPassword(connection.id),
          granted: context.projectKey ? services.auth.isGranted(connection.id, context.projectKey) : false,
        }))
        return ok({
          project: { path: context.projectPath, hasProject: context.hasProject },
          connections,
          note: context.hasProject
            ? 'granted=true 才可浏览结构、预览与查询。授权在面板“授权”页管理。'
            : '当前会话没有项目目录，无法进行项目级数据访问。',
        })
      } catch (error) {
        return fail(error)
      }
    },

    [TOOL_NAMES.schema]: async (args, exec) => {
      const connectionId = args.connection_id
      try {
        const context = dbContext(services, exec, 'metadata.list', connectionId)
        const result = await services.metadata.list(
          connectionId,
          {
            database: args.database,
            schema: args.schema,
            table: args.table,
            search: args.search,
          },
          context,
        )
        return ok(result)
      } catch (error) {
        return fail(error)
      }
    },

    [TOOL_NAMES.preview]: async (args, exec) => {
      const connectionId = args.connection_id
      try {
        const context = dbContext(services, exec, 'preview.rows', connectionId)
        const result = await services.metadata.preview(
          connectionId,
          {
            table: args.table,
            database: args.database,
            schema: args.schema,
            orderBy: args.order_by,
            direction: args.direction,
            page: args.page,
          },
          context,
        )
        return ok(result)
      } catch (error) {
        return fail(error)
      }
    },

    [TOOL_NAMES.queryReadonly]: async (args, exec) => {
      const connectionId = args.connection_id
      try {
        const context = dbContext(services, exec, 'query.readonly', connectionId)
        const result = await services.query.run(
          connectionId,
          { sql: args.sql, database: args.database, timeoutMs: args.timeout_ms },
          context,
        )
        return ok(compactQueryResult(result))
      } catch (error) {
        return fail(error)
      }
    },

    [TOOL_NAMES.snapshot]: async (args, exec) => {
      const connectionId = args.connection_id
      try {
        const context = dbContext(services, exec, 'analysis.snapshot', connectionId)
        const { markdown, ...result } = await services.analysis.snapshot(
          connectionId,
          {
            database: args.database,
            schema: args.schema,
            path: args.path,
            maxTables: args.max_tables,
            includeViews: args.include_views,
            write: args.write,
          },
          context,
        )
        return ok({ ...result, preview: typeof markdown === 'string' ? markdown.slice(0, 2000) : '' })
      } catch (error) {
        return fail(error)
      }
    },

    [TOOL_NAMES.analysisDocWrite]: async (args, exec) => {
      const connectionId = args.connection_id
      try {
        const context = dbContext(services, exec, 'analysis.doc.write', connectionId)
        const result = await services.analysis.writeDoc(
          connectionId,
          { path: args.path, content: args.content, mode: args.mode },
          context,
        )
        return ok(result)
      } catch (error) {
        return fail(error)
      }
    },
  }

  for (const definition of DB_TOOL_DEFINITIONS) {
    ctx.tools?.register({
      ...definition,
      output: TOOL_OUTPUT,
      execute: handlers[definition.name],
    })
  }
}