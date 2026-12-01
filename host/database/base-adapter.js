/**
 * Shared plumbing for the MySQL and PostgreSQL adapters.
 *
 * Both drivers need the same lifecycle: a lazily created pool, one session per
 * query with read-only/timeout setup, driver-error mapping, a single order-by
 * resolver and a best-effort close. Dialect specifics (pool options, session
 * statements, placeholder syntax, identifier quoting) stay in the concrete
 * adapters.
 */

import { LIMITS } from '../constants.js'
import { AppError, mapDriverError } from '../errors.js'

const drivers = new Map()

/**
 * Lazily import an optional database driver and cache it for the process.
 *
 * @param {string} specifier
 * @param {string} hint user-facing message when the package is missing
 */
export async function loadDriver(specifier, hint) {
  const cached = drivers.get(specifier)
  if (cached) return cached
  try {
    const mod = await import(specifier)
    const driver = mod.default ?? mod
    drivers.set(specifier, driver)
    return driver
  } catch (error) {
    throw new AppError('DRIVER_MISSING', hint, { cause: error })
  }
}

/**
 * Map the plugin TLS settings to the node driver `ssl` option.
 */
export function buildSsl(tls) {
  if (!tls || !tls.mode || tls.mode === 'disable') return undefined
  if (tls.mode === 'require') return { rejectUnauthorized: false }
  const ssl = { rejectUnauthorized: true }
  if (tls.ca) ssl.ca = tls.ca
  if (tls.mode === 'verify-ca') ssl.checkServerIdentity = () => undefined
  return ssl
}

export class BaseAdapter {
  constructor({ connection, password, database, logger }) {
    this.connection = connection
    this.password = password
    this.database = database || connection.database || this.defaultDatabase
    this.logger = logger
    this.pool = null
    this.poolPromise = null
    this.warned = new Set()
  }

  /** Database used when neither the caller nor the connection names one. */
  get defaultDatabase() {
    return ''
  }

  /** Called by `_getPool`; dialect pool options live here. */
  _createPool() {
    throw new Error('_createPool() must be implemented by the adapter')
  }

  /** Take one connection from the pool. */
  _acquire() {
    throw new Error('_acquire() must be implemented by the adapter')
  }

  /** Apply the read-only/statement-timeout session settings. */
  _applySession() {
    throw new Error('_applySession() must be implemented by the adapter')
  }

  /** Driver-specific `SELECT 1` query object. */
  _pingQuery() {
    throw new Error('_pingQuery() must be implemented by the adapter')
  }

  /** Whether a driver error means the statement timed out. */
  _isTimeoutError() {
    return false
  }

  _warnOnce(key, message) {
    if (this.warned.has(key)) return
    this.warned.add(key)
    this.logger?.warn?.(`[dsh-project-db] ${message}`)
  }

  async _getPool() {
    if (this.pool) return this.pool
    if (!this.poolPromise) {
      this.poolPromise = this._createPool().catch((error) => {
        this.poolPromise = null
        throw error
      })
    }
    this.pool = await this.poolPromise
    return this.pool
  }

  async _withConnection(work, { timeoutMs = LIMITS.queryTimeoutMs } = {}) {
    const pool = await this._getPool()
    let conn
    try {
      conn = await this._acquire(pool)
    } catch (error) {
      throw mapDriverError(error, this.engine)
    }
    try {
      await this._applySession(conn, timeoutMs)
      return await work(conn)
    } catch (error) {
      throw mapDriverError(error, this.engine, { timeout: this._isTimeoutError(error) })
    } finally {
      conn.release()
    }
  }

  async _resolveOrderBy(scope, table, orderBy) {
    if (!orderBy) return null
    const columns = await this.listColumns({ ...scope, table })
    const match = columns.find((column) => column.name.toLowerCase() === String(orderBy).toLowerCase())
    if (!match) throw new AppError('INVALID_INPUT', `排序列不存在：${orderBy}`)
    return match.name
  }

  async ping() {
    const pool = await this._getPool()
    try {
      await pool.query(this._pingQuery())
    } catch (error) {
      throw mapDriverError(error, this.engine)
    }
  }

  async close() {
    if (!this.pool) return
    const pool = this.pool
    this.pool = null
    this.poolPromise = null
    try {
      await pool.end()
    } catch {
      // Pool already closed or broken; releasing is best effort.
    }
  }
}
