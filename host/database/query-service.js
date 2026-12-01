/**
 * Read-only SQL execution service.
 *
 * Pipeline: project grant -> full read-only validation of every statement ->
 * sequential execution -> per-statement result objects (stashed for export) ->
 * history + audit. Any non-read-only statement rejects the whole batch before
 * anything executes, so a mistyped paste can never half-run a write.
 */

import crypto from 'node:crypto'

import { ACTIONS, LIMITS } from '../constants.js'
import { AppError, publicError } from '../errors.js'
import { assertReadonlySql } from './readonly.js'
import { estimateRowsBytes } from './adapter.js'

const STATEMENT_ECHO_LIMIT = 8 * 1024

export class ResultStore {
  constructor({ ttlMs = 30 * 60 * 1000, maxEntries = 40 } = {}) {
    this.ttlMs = ttlMs
    this.maxEntries = maxEntries
    this.entries = new Map()
  }

  #prune() {
    const now = Date.now()
    for (const [id, entry] of this.entries) {
      if (now - entry.createdAt > this.ttlMs) this.entries.delete(id)
    }
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value
      this.entries.delete(oldest)
    }
  }

  put(projectKey, payload) {
    this.#prune()
    const id = crypto.randomUUID()
    this.entries.set(id, { ...payload, projectKey, createdAt: Date.now() })
    return id
  }

  get(id, projectKey) {
    this.#prune()
    const entry = this.entries.get(id)
    if (!entry) {
      throw new AppError('NOT_FOUND', '查询结果已过期或不存在，请重新执行查询。')
    }
    if (entry.projectKey !== projectKey) {
      throw new AppError('FORBIDDEN', '查询结果不属于当前项目。')
    }
    return entry
  }

  delete(id) {
    this.entries.delete(id)
  }

  clear() {
    this.entries.clear()
  }
}

export class QueryService {
  constructor({ store, auth, audit, manager, resultStore }) {
    this.store = store
    this.auth = auth
    this.audit = audit
    this.manager = manager
    this.resultStore = resultStore
  }

  async run(connectionId, input, projectContext) {
    const { connection } = this.auth.requireGrant(connectionId, projectContext.projectKey)
    const sql = typeof input.sql === 'string' ? input.sql : ''
    if (sql.trim() === '') throw new AppError('INVALID_INPUT', '请先输入 SQL。')
    const engine = connection.engine
    const { statements, count } = assertReadonlySql(sql, engine)
    const timeoutMs = Math.max(1_000, Math.min(LIMITS.queryTimeoutMs, Number(input.timeoutMs) || LIMITS.queryTimeoutMs))
    const database = typeof input.database === 'string' && input.database !== '' ? input.database : connection.database || ''

    const startedAt = Date.now()
    const results = []
    const resultIds = []
    let stopped = false

    return this.audit.track(
      {
        action: ACTIONS.queryReadonly,
        project: projectContext.projectPath,
        connectionId,
        connectionName: connection.name,
        details: { statementCount: count, database: database || undefined },
      },
      async () => {
        const adapter = await this.manager.get(connection, { database: database || undefined })
        for (let index = 0; index < statements.length; index += 1) {
          const statement = statements[index]
          const statementStartedAt = Date.now()
          try {
            const executed = await adapter.execute({ sql: statement, timeoutMs })
            const bytes = estimateRowsBytes(executed.columns, executed.rows)
            const truncated = executed.truncated || bytes > LIMITS.maxResultBytes
            const resultId = this.resultStore.put(projectContext.projectKey, {
              connectionId,
              connectionName: connection.name,
              columns: executed.columns,
              rows: executed.rows,
              truncated,
            })
            resultIds.push(resultId)
            results.push({
              index,
              ok: true,
              statement: statement.slice(0, STATEMENT_ECHO_LIMIT),
              columns: executed.columns,
              rows: executed.rows,
              rowCount: executed.rows.length,
              truncated: truncated && !executed.truncated ? `结果超过 ${Math.round(LIMITS.maxResultBytes / 1024 / 1024)} MiB，已截断导出/展示范围。` : executed.truncated ? `结果超过 ${LIMITS.maxResultRows} 行，已截断。` : '',
              durationMs: Date.now() - statementStartedAt,
              resultId,
            })
          } catch (error) {
            const mapped = publicError(error)
            results.push({
              index,
              ok: false,
              statement: statement.slice(0, STATEMENT_ECHO_LIMIT),
              error: mapped,
              durationMs: Date.now() - statementStartedAt,
            })
            stopped = true
            break
          }
        }

        const durationMs = Date.now() - startedAt
        const anyOk = results.some((item) => item.ok)
        const historyEntry = {
          id: crypto.randomUUID(),
          ts: new Date().toISOString(),
          connectionId,
          connectionName: connection.name,
          sql,
          statementCount: count,
          ok: anyOk && !stopped,
          durationMs,
        }
        try {
          this.store.appendHistory(projectContext.projectKey, historyEntry)
        } catch {
          // History is a convenience; failing to persist it must not fail the query.
        }

        return {
          connectionId,
          connectionName: connection.name,
          engine,
          database,
          statements: results,
          resultIds,
          statementCount: count,
          executedCount: results.length,
          stopped,
          durationMs,
          limits: {
            maxStatements: LIMITS.maxStatements,
            maxResultRows: LIMITS.maxResultRows,
            maxResultBytes: LIMITS.maxResultBytes,
            timeoutMs,
            exportFormats: ['csv', 'json'],
          },
          historyId: historyEntry.id,
        }
      },
    )
  }

  listHistory(projectContext, limit) {
    const { projectKey, projectPath } = projectContext
    return this.store.listHistory(projectKey, limit).map((entry) => ({
      id: entry.id,
      ts: entry.ts,
      connectionId: entry.connectionId,
      connectionName: entry.connectionName,
      sql: entry.sql,
      statementCount: entry.statementCount,
      ok: entry.ok,
      durationMs: entry.durationMs,
      project: projectPath,
    }))
  }

  clearHistory(projectContext) {
    this.store.clearHistory(projectContext.projectKey)
  }
}