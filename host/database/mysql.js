/**
 * MySQL adapter (mysql2/promise, loaded lazily).
 *
 * Safety layers: app-level read-only validation, a read-only session on every
 * pooled connection, disabled multi-statements and a small pool. The adapter
 * never exposes a write API; `execute` is only ever called with SQL that has
 * already passed the read-only gate.
 */

import { LIMITS } from '../constants.js'
import { AppError } from '../errors.js'
import { BaseAdapter, buildSsl, loadDriver } from './base-adapter.js'
import { mysqlIdentifier } from './identifiers.js'
import { normalizeRows, serializeRow } from './adapter.js'

const loadMysql = () =>
  loadDriver(
    'mysql2/promise',
    '未找到 MySQL 驱动 mysql2。请在插件包中安装依赖（npm install mysql2），或改用已随宿主安装 mysql2 的 DSH 配置。',
  )

export class MysqlAdapter extends BaseAdapter {
  get defaultDatabase() {
    return ''
  }

  get engine() {
    return 'mysql'
  }

  _acquire(pool) {
    return pool.getConnection()
  }

  _isTimeoutError(error) {
    return error?.code === 'PROTOCOL_SEQUENCE_TIMEOUT'
  }

  _pingQuery() {
    return { sql: 'SELECT 1', timeout: LIMITS.connectTimeoutMs }
  }

  async _createPool() {
    const mysql = await loadMysql()
    const config = this.connection
    const pool = mysql.createPool({
      host: config.host,
      port: config.port,
      user: config.username,
      password: this.password,
      ...(this.database ? { database: this.database } : {}),
      waitForConnections: true,
      connectionLimit: 3,
      maxIdle: 3,
      idleTimeout: 60_000,
      queueLimit: 8,
      connectTimeout: LIMITS.connectTimeoutMs,
      enableKeepAlive: true,
      keepAliveInitialDelay: 10_000,
      charset: 'utf8mb4',
      multipleStatements: false,
      namedPlaceholders: false,
      rowsAsArray: false,
      supportBigNumbers: true,
      bigNumberStrings: true,
      dateStrings: false,
      ssl: buildSsl(config.tls),
    })
    return pool
  }

  async _applySession(conn, timeoutMs) {
    try {
      await conn.query({ sql: 'SET SESSION TRANSACTION READ ONLY', timeout: 5_000 })
    } catch {
      try {
        await conn.query({ sql: 'SET SESSION tx_read_only = 1', timeout: 5_000 })
      } catch {
        this._warnOnce('readonly-session', 'MySQL 会话只读设置失败；仍依赖数据库账号权限与 SQL 只读校验。')
      }
    }
    const ms = Math.max(1_000, Math.min(LIMITS.queryTimeoutMs, Number(timeoutMs) || LIMITS.queryTimeoutMs))
    try {
      await conn.query({ sql: `SET SESSION MAX_EXECUTION_TIME = ${Math.floor(ms)}`, timeout: 5_000 })
    } catch {
      this._warnOnce('max-execution-time', 'MySQL 不支持会话级 MAX_EXECUTION_TIME；查询超时依赖驱动侧取消。')
    }
  }

  async listDatabases() {
    return this._withConnection(async (conn) => {
      const [rows] = await conn.query('SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA ORDER BY SCHEMA_NAME')
      return rows.map((row) => ({ name: row.name }))
    })
  }

  async listSchemas() {
    return this.listDatabases()
  }

  async listTables({ database, search = '', limit = LIMITS.maxTables }) {
    const db = database || this.database
    if (!db) throw new AppError('INVALID_INPUT', '请先选择数据库。')
    return this._withConnection(async (conn) => {
      const [rows] = await conn.query(
        `SELECT TABLE_SCHEMA AS db, TABLE_NAME AS name, TABLE_TYPE AS type,
                TABLE_ROWS AS rowEstimate, TABLE_COMMENT AS comment
           FROM information_schema.TABLES
          WHERE TABLE_SCHEMA = ?
            AND (? = '' OR TABLE_NAME LIKE CONCAT('%', ?, '%'))
          ORDER BY TABLE_NAME
          LIMIT ?`,
        [db, search, search, Math.min(limit, LIMITS.maxTables)],
      )
      return rows.map((row) => ({
        database: row.db,
        name: row.name,
        type: String(row.type || '').toLowerCase().includes('view') ? 'view' : 'table',
        rowEstimate: row.rowEstimate === null || row.rowEstimate === undefined ? null : Number(row.rowEstimate),
        comment: row.comment || '',
      }))
    })
  }

  async listColumns({ database, table }) {
    const db = database || this.database
    if (!db) throw new AppError('INVALID_INPUT', '请先选择数据库。')
    return this._withConnection(async (conn) => {
      const [rows] = await conn.query(
        `SELECT COLUMN_NAME AS name, DATA_TYPE AS dataType, COLUMN_TYPE AS columnType,
                IS_NULLABLE AS nullable, COLUMN_KEY AS columnKey, COLUMN_DEFAULT AS defaultValue,
                EXTRA AS extra, COLUMN_COMMENT AS comment, ORDINAL_POSITION AS position
           FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
          ORDER BY ORDINAL_POSITION`,
        [db, table],
      )
      return rows.map((row) => ({
        name: row.name,
        dataType: row.columnType || row.dataType,
        nullable: String(row.nullable || '').toUpperCase() === 'YES',
        key: row.columnKey || '',
        defaultValue: row.defaultValue === undefined ? null : serializeRow([row.defaultValue])[0],
        extra: row.extra || '',
        comment: row.comment || '',
        position: Number(row.position) || 0,
      }))
    })
  }

  /**
   * One-shot structural description for the analysis snapshot.
   *
   * Four information_schema reads cover every table in the schema, so a
   * 500-table database costs a constant number of round trips instead of
   * three per table. No row data is read here.
   *
   * @returns {Promise<{tables: object[], columns: object, indexes: object, relations: object}>}
   */
  async describeSchema({ database } = {}) {
    const db = database || this.database
    if (!db) throw new AppError('INVALID_INPUT', '请先选择数据库。')
    return this._withConnection(async (conn) => {
      const [tableRows] = await conn.query(
        `SELECT TABLE_NAME AS name, TABLE_TYPE AS type, TABLE_ROWS AS rowEstimate, TABLE_COMMENT AS comment
           FROM information_schema.TABLES
          WHERE TABLE_SCHEMA = ?
          ORDER BY TABLE_NAME`,
        [db],
      )
      const [columnRows] = await conn.query(
        `SELECT TABLE_NAME AS tbl, COLUMN_NAME AS name, COLUMN_TYPE AS dataType,
                IS_NULLABLE AS nullable, COLUMN_KEY AS columnKey, COLUMN_DEFAULT AS defaultValue,
                EXTRA AS extra, COLUMN_COMMENT AS comment, ORDINAL_POSITION AS position
           FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = ?
          ORDER BY TABLE_NAME, ORDINAL_POSITION`,
        [db],
      )
      const [indexRows] = await conn.query(
        `SELECT TABLE_NAME AS tbl, INDEX_NAME AS name, NON_UNIQUE AS nonUnique, INDEX_TYPE AS type,
                COLUMN_NAME AS columnName, SEQ_IN_INDEX AS position
           FROM information_schema.STATISTICS
          WHERE TABLE_SCHEMA = ?
          ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`,
        [db],
      )
      const [relationRows] = await conn.query(
        `SELECT k.TABLE_NAME AS tbl, k.CONSTRAINT_NAME AS name, k.COLUMN_NAME AS columnName,
                k.REFERENCED_TABLE_NAME AS refTable, k.REFERENCED_COLUMN_NAME AS refColumn,
                k.ORDINAL_POSITION AS position, r.DELETE_RULE AS onDelete, r.UPDATE_RULE AS onUpdate
           FROM information_schema.KEY_COLUMN_USAGE k
           LEFT JOIN information_schema.REFERENTIAL_CONSTRAINTS r
             ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA
            AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
            AND r.TABLE_NAME = k.TABLE_NAME
          WHERE k.TABLE_SCHEMA = ? AND k.REFERENCED_TABLE_NAME IS NOT NULL
          ORDER BY k.TABLE_NAME, k.CONSTRAINT_NAME, k.ORDINAL_POSITION`,
        [db],
      )

      const tables = tableRows.map((row) => ({
        name: row.name,
        type: String(row.type || '').toLowerCase().includes('view') ? 'view' : 'table',
        comment: row.comment || '',
        rowEstimate: row.rowEstimate === null || row.rowEstimate === undefined ? null : Number(row.rowEstimate),
      }))

      const columns = {}
      for (const row of columnRows) {
        const list = columns[row.tbl] || (columns[row.tbl] = [])
        list.push({
          name: row.name,
          dataType: row.dataType || '',
          nullable: String(row.nullable || '').toUpperCase() === 'YES',
          key: row.columnKey === 'PRI' ? 'pk' : row.columnKey === 'UNI' ? 'unique' : '',
          defaultValue: row.defaultValue === undefined ? null : serializeRow([row.defaultValue])[0],
          extra: row.extra || '',
          comment: row.comment || '',
          position: Number(row.position) || 0,
        })
      }

      const indexes = {}
      for (const row of indexRows) {
        const list = indexes[row.tbl] || (indexes[row.tbl] = [])
        let entry = list.find((item) => item.name === row.name)
        if (!entry) {
          entry = {
            name: row.name,
            unique: Number(row.nonUnique) === 0,
            primary: row.name === 'PRIMARY',
            type: String(row.type || '').toLowerCase(),
            columns: [],
          }
          list.push(entry)
        }
        if (row.columnName !== null && row.columnName !== undefined) entry.columns.push(row.columnName)
      }

      const relations = {}
      for (const row of relationRows) {
        const list = relations[row.tbl] || (relations[row.tbl] = [])
        let entry = list.find((item) => item.name === row.name)
        if (!entry) {
          entry = {
            name: row.name,
            columns: [],
            refTable: row.refTable,
            refColumns: [],
            onDelete: row.onDelete || '',
            onUpdate: row.onUpdate || '',
          }
          list.push(entry)
        }
        entry.columns.push(row.columnName)
        entry.refColumns.push(row.refColumn)
      }

      return { database: db, tables, columns, indexes, relations }
    })
  }

  async previewRows({ database, table, orderBy, direction = 'asc', limit = LIMITS.previewRows, offset = 0 }) {
    const db = database || this.database
    if (!db) throw new AppError('INVALID_INPUT', '请先选择数据库。')
    const resolved = await this._resolveOrderBy({ database: db }, table, orderBy)
    const dbIdent = mysqlIdentifier(db)
    const tableIdent = mysqlIdentifier(table)
    const directionSql = String(direction).toLowerCase() === 'desc' ? 'DESC' : 'ASC'
    const orderSql = resolved ? ` ORDER BY ${mysqlIdentifier(resolved)} ${directionSql}` : ''
    const safeLimit = Math.max(1, Math.min(LIMITS.previewRows, Number(limit) || LIMITS.previewRows))
    const safeOffset = Math.max(0, Math.min(1_000_000, Number(offset) || 0))
    return this._withConnection(async (conn) => {
      const [rows, fields] = await conn.query({
        sql: `SELECT * FROM ${dbIdent}.${tableIdent}${orderSql} LIMIT ? OFFSET ?`,
        values: [safeLimit, safeOffset],
        timeout: LIMITS.queryTimeoutMs,
        rowsAsArray: true,
      })
      const columns = (fields || []).map((field) => ({
        name: field.name,
        dataType: String(field.columnType ?? ''),
      }))
      return {
        columns,
        rows: rows.map((row) => serializeRow(row)),
        limit: safeLimit,
        offset: safeOffset,
        total: await this._safeCount(conn, dbIdent, tableIdent),
      }
    })
  }

  async _safeCount(conn, dbIdent, tableIdent) {
    try {
      const [rows] = await conn.query({ sql: `SELECT COUNT(*) AS total FROM ${dbIdent}.${tableIdent}`, timeout: 8_000 })
      const value = rows[0]?.total
      return value === undefined ? null : Number(value)
    } catch {
      return null
    }
  }

  async execute({ sql, timeoutMs = LIMITS.queryTimeoutMs, maxRows = LIMITS.maxResultRows }) {
    return this._withConnection(async (conn) => {
      const [rows, fields] = await conn.query({ sql, timeout: timeoutMs, rowsAsArray: true })
      const columns = (fields || []).map((field) => ({
        name: field.name,
        dataType: String(field.columnType ?? ''),
        table: field.table || '',
      }))
      const { rows: normalized, truncated } = normalizeRows(rows, { maxRows })
      return { columns, rows: normalized.map((row) => serializeRow(row)), truncated }
    })
  }
}