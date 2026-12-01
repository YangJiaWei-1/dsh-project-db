/**
 * Database adapter factory and connection cache.
 *
 * Adapters are engine specific (mysql.js / postgres.js) but expose one
 * interface so services never branch on engine except for display labels.
 * Pools are created lazily and keyed by connection id + database + updatedAt;
 * editing a connection invalidates its old pools.
 */

import { LIMITS } from '../constants.js'
import { AppError, mapDriverError } from '../errors.js'

/**
 * Convert a driver cell value into a JSON-safe, size-bounded value.
 * Binary payloads are represented by size only; long text is truncated.
 */
export function serializeCell(value, depth = 0) {
  if (value === null || value === undefined) return null
  const type = typeof value
  if (type === 'string') return value.length > 20_000 ? `${value.slice(0, 20_000)}…` : value
  if (type === 'number') return Number.isFinite(value) ? value : String(value)
  if (type === 'boolean') return value
  if (type === 'bigint') return value.toString()
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString()
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) return `<binary ${value.length} bytes>`
  if (type === 'object') {
    if (depth >= 3) return '[nested]'
    try {
      const text = JSON.stringify(value, (_key, item) =>
        typeof item === 'bigint' ? item.toString() : Buffer.isBuffer(item) ? `<binary ${item.length} bytes>` : item,
      )
      return text.length > 20_000 ? `${text.slice(0, 20_000)}…` : JSON.parse(text)
    } catch {
      return String(value)
    }
  }
  return String(value)
}

export function serializeRow(row) {
  return Array.isArray(row) ? row.map((cell) => serializeCell(cell)) : Object.values(row).map((cell) => serializeCell(cell))
}

/** Estimate the serialized size of rows to enforce the result byte budget. */
export function estimateRowsBytes(columns, rows) {
  let bytes = 0
  for (const row of rows) {
    bytes += 8
    for (const cell of row) {
      if (cell === null || cell === undefined) bytes += 4
      else if (typeof cell === 'string') bytes += Buffer.byteLength(cell, 'utf8') + 2
      else if (typeof cell === 'number' || typeof cell === 'boolean') bytes += 8
      else bytes += Buffer.byteLength(JSON.stringify(cell) || '', 'utf8')
    }
  }
  return bytes + columns.length * 16
}

export function asArrayRows(rows) {
  if (!Array.isArray(rows)) return []
  return rows.map((row) => (Array.isArray(row) ? row : Object.values(row)))
}

export class ConnectionManager {
  constructor({ store, logger }) {
    this.store = store
    this.logger = logger
    this.entries = new Map()
  }

  async get(connection, { database } = {}) {
    const db = database || connection.database || ''
    const key = `${connection.id}|${db}|${connection.updatedAt || ''}`
    let entry = this.entries.get(key)
    if (!entry) {
      const password = this.store.getPassword(connection.id)
      const adapter = await createAdapter({ connection, password, database: db, logger: this.logger })
      entry = { adapter, connectionId: connection.id }
      this.entries.set(key, entry)
    }
    return entry.adapter
  }

  invalidate(connectionId) {
    const closing = []
    for (const [key, entry] of this.entries) {
      if (entry.connectionId === connectionId) {
        this.entries.delete(key)
        closing.push(entry.adapter.close())
      }
    }
    return Promise.allSettled(closing)
  }

  async dispose() {
    const closing = []
    for (const entry of this.entries.values()) closing.push(entry.adapter.close())
    this.entries.clear()
    await Promise.allSettled(closing)
  }
}

export async function createAdapter({ connection, password, database, logger }) {
  if (connection.engine === 'mysql') {
    const { MysqlAdapter } = await import('./mysql.js')
    return new MysqlAdapter({ connection, password, database, logger })
  }
  if (connection.engine === 'postgres') {
    const { PostgresAdapter } = await import('./postgres.js')
    return new PostgresAdapter({ connection, password, database, logger })
  }
  throw new AppError('INVALID_CONFIG', `不支持的数据库引擎：${connection.engine}`)
}

/** One-off connectivity test; always closes the pool it creates. */
export async function testConnection({ connection, password, database, logger }) {
  const adapter = await createAdapter({ connection, password, database, logger })
  const startedAt = Date.now()
  try {
    await adapter.ping()
    return { ok: true, durationMs: Date.now() - startedAt, engine: connection.engine }
  } catch (error) {
    throw mapDriverError(error, connection.engine)
  } finally {
    await adapter.close().catch(() => {})
  }
}

export function normalizeRows(rows, { maxRows = LIMITS.maxResultRows } = {}) {
  const list = asArrayRows(rows)
  if (list.length > maxRows) return { rows: list.slice(0, maxRows), truncated: true }
  return { rows: list, truncated: false }
}