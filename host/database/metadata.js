/**
 * Metadata browsing (databases / schemas / tables / columns) and paged
 * table preview. Both are project-granted, read-only operations and both are
 * audited. Sorting is limited to columns that actually exist in the table.
 */

import { ACTIONS, LIMITS } from '../constants.js'
import { AppError } from '../errors.js'

export class MetadataService {
  constructor({ store, auth, audit, manager }) {
    this.store = store
    this.auth = auth
    this.audit = audit
    this.manager = manager
  }

  async #require(connectionId, projectContext) {
    const { connection } = this.auth.requireGrant(connectionId, projectContext.projectKey)
    return connection
  }

  /**
   * @param {object} input
   * @param {'databases'|'schemas'|'tables'|'columns'} input.level
   */
  async list(connectionId, input, projectContext) {
    const connection = await this.#require(connectionId, projectContext)
    const engine = connection.engine
    const database = typeof input.database === 'string' && input.database !== '' ? input.database : connection.database || ''
    const schema = typeof input.schema === 'string' && input.schema !== '' ? input.schema : ''
    const table = typeof input.table === 'string' && input.table !== '' ? input.table : ''
    const search = typeof input.search === 'string' ? input.search.trim().slice(0, 100) : ''
    const requestedLevel = ['databases', 'schemas', 'tables', 'columns'].includes(input.level) ? input.level : ''

    return this.audit.track(
      { action: ACTIONS.metadataList, project: projectContext.projectPath, connectionId, connectionName: connection.name, details: { level: requestedLevel || 'auto' } },
      async () => {
        const adapter = await this.manager.get(connection, { database: database || undefined })

        if (requestedLevel === 'databases' || (!database && !schema && !table)) {
          const databases = await adapter.listDatabases()
          return { engine, level: 'databases', connectionId, database: '', schema: '', databases }
        }

        if (engine === 'postgres' && (requestedLevel === 'schemas' || (!schema && !table))) {
          const schemas = await adapter.listSchemas({ database })
          return { engine, level: 'schemas', connectionId, database, schema: '', schemas }
        }

        if (!table) {
          const tables = await adapter.listTables({ database, schema, search, limit: LIMITS.maxTables })
          return {
            engine,
            level: 'tables',
            connectionId,
            database,
            schema: engine === 'postgres' ? schema || 'public' : '',
            tables,
            tableCount: tables.length,
            search,
          }
        }

        const columns = await adapter.listColumns({ database, schema, table })
        if (columns.length === 0) {
          throw new AppError('NOT_FOUND', `未找到表或视图：${table}（可能不存在或无访问权限）。`)
        }
        return {
          engine,
          level: 'columns',
          connectionId,
          database,
          schema: engine === 'postgres' ? schema || 'public' : '',
          table,
          columns,
        }
      },
    )
  }

  async preview(connectionId, input, projectContext) {
    const connection = await this.#require(connectionId, projectContext)
    const table = typeof input.table === 'string' ? input.table.trim() : ''
    if (!table) throw new AppError('INVALID_INPUT', '请选择要预览的表。')
    const database = typeof input.database === 'string' && input.database !== '' ? input.database : connection.database || ''
    const schema = typeof input.schema === 'string' && input.schema !== '' ? input.schema : ''
    const direction = input.direction === 'desc' ? 'desc' : 'asc'
    const pageSize = Math.max(1, Math.min(LIMITS.previewRows, Number(input.pageSize) || LIMITS.previewRows))
    const page = Math.max(1, Math.min(100_000, Number(input.page) || 1))
    const offset = (page - 1) * pageSize

    return this.audit.track(
      {
        action: ACTIONS.previewRows,
        project: projectContext.projectPath,
        connectionId,
        connectionName: connection.name,
        details: { table, page, pageSize },
      },
      async () => {
        const adapter = await this.manager.get(connection, { database: database || undefined })
        const result = await adapter.previewRows({
          database,
          schema,
          table,
          orderBy: input.orderBy ? String(input.orderBy) : undefined,
          direction,
          limit: pageSize,
          offset,
        })
        const total = typeof result.total === 'number' ? result.total : null
        return {
          engine: connection.engine,
          connectionId,
          database,
          schema: connection.engine === 'postgres' ? schema || 'public' : '',
          table,
          columns: result.columns,
          rows: result.rows,
          page,
          pageSize,
          offset,
          total,
          hasMore: total === null ? result.rows.length === pageSize : offset + result.rows.length < total,
          orderBy: input.orderBy || '',
          direction,
          limitNotice: `单页最多 ${LIMITS.previewRows} 行；如需更多数据请使用 SQL 控制台（上限 ${LIMITS.maxResultRows} 行）。`,
        }
      },
    )
  }
}