/**
 * PostgreSQL adapter (pg, loaded lazily).
 *
 * Mirrors MysqlAdapter: read-only session, statement timeout, row cap and no
 * write API. Multiple statements are rejected by the read-only gate and by
 * the driver (pg executes one statement per query call).
 */

import { LIMITS } from '../constants.js'
import { BaseAdapter, buildSsl, loadDriver } from './base-adapter.js'
import { postgresIdentifier, postgresTable } from './identifiers.js'
import { normalizeRows, serializeRow } from './adapter.js'

const loadPg = () =>
  loadDriver(
    'pg',
    '未找到 PostgreSQL 驱动 pg。请在插件包中安装依赖（npm install pg），或改用已随宿主安装 pg 的 DSH 配置。',
  )

export class PostgresAdapter extends BaseAdapter {
  get defaultDatabase() {
    return 'postgres'
  }

  get engine() {
    return 'postgres'
  }

  _acquire(pool) {
    return pool.connect()
  }

  _isTimeoutError(error) {
    return error?.code === '57014'
  }

  _pingQuery() {
    return { text: 'SELECT 1', query_timeout: LIMITS.connectTimeoutMs }
  }

  async _createPool() {
    const pg = await loadPg()
    const config = this.connection
    const pool = new pg.Pool({
      host: config.host,
      port: config.port,
      user: config.username,
      password: this.password,
      database: this.database,
      max: 3,
      idleTimeoutMillis: 60_000,
      connectionTimeoutMillis: LIMITS.connectTimeoutMs,
      statement_timeout: LIMITS.queryTimeoutMs,
      application_name: 'dsh-project-db',
      ssl: buildSsl(config.tls),
    })
    pool.on('error', (error) => {
      this.logger?.warn?.(`[dsh-project-db] PostgreSQL idle client error: ${error?.message || error}`)
    })
    return pool
  }

  async _applySession(client, timeoutMs) {
    const ms = Math.max(1_000, Math.min(LIMITS.queryTimeoutMs, Number(timeoutMs) || LIMITS.queryTimeoutMs))
    const statements = [
      'SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY',
      'SET default_transaction_read_only = on',
      `SET statement_timeout = ${Math.floor(ms)}`,
      `SET idle_in_transaction_session_timeout = ${Math.floor(ms)}`,
    ]
    for (const statement of statements) {
      try {
        await client.query(statement)
      } catch {
        this._warnOnce('readonly-session', 'PostgreSQL 会话只读/超时设置部分失败；仍依赖数据库账号权限与 SQL 只读校验。')
      }
    }
  }

  async listDatabases() {
    return this._withConnection(async (client) => {
      const { rows } = await client.query({
        text: `SELECT datname AS name FROM pg_database
                WHERE datistemplate = false
                  AND has_database_privilege(datname, 'CONNECT')
                ORDER BY datname`,
      })
      return rows.map((row) => ({ name: row.name }))
    })
  }

  async listSchemas() {
    return this._withConnection(async (client) => {
      const { rows } = await client.query({
        text: `SELECT nspname AS name FROM pg_namespace
                WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'
                ORDER BY nspname`,
      })
      return rows.map((row) => ({ name: row.name }))
    })
  }

  async listTables({ schema = 'public', search = '', limit = LIMITS.maxTables }) {
    return this._withConnection(async (client) => {
      const { rows } = await client.query({
        text: `SELECT t.table_schema AS schema, t.table_name AS name, t.table_type AS type,
                     obj_description(c.oid, 'pg_class') AS comment,
                     CASE WHEN c.reltuples >= 0 THEN c.reltuples::bigint::text ELSE NULL END AS "rowEstimate"
                FROM information_schema.tables t
                LEFT JOIN pg_namespace n ON n.nspname = t.table_schema
                LEFT JOIN pg_class c ON c.relname = t.table_name AND c.relnamespace = n.oid
               WHERE t.table_schema = $1
                 AND ($2 = '' OR t.table_name ILIKE '%' || $2 || '%')
               ORDER BY t.table_name
               LIMIT $3`,
        values: [schema || 'public', search, Math.min(limit, LIMITS.maxTables)],
      })
      return rows.map((row) => ({
        schema: row.schema,
        name: row.name,
        type: String(row.type || '').toLowerCase().includes('view') ? 'view' : 'table',
        rowEstimate: row.rowEstimate === null || row.rowEstimate === undefined ? null : Number(row.rowEstimate),
        comment: row.comment || '',
      }))
    })
  }

  async listColumns({ schema = 'public', table }) {
    return this._withConnection(async (client) => {
      const { rows } = await client.query({
        text: `SELECT c.column_name AS name, c.data_type AS "dataType", c.udt_name AS "udtName",
                     c.is_nullable AS nullable, c.column_default AS "defaultValue",
                     c.character_maximum_length AS "maxLength", c.ordinal_position AS position,
                     col_description(a.attrelid, a.attnum) AS comment
                FROM information_schema.columns c
                JOIN pg_namespace n ON n.nspname = c.table_schema
                JOIN pg_class cl ON cl.relname = c.table_name AND cl.relnamespace = n.oid
                JOIN pg_attribute a ON a.attrelid = cl.oid AND a.attnum = c.ordinal_position
               WHERE c.table_schema = $1 AND c.table_name = $2
               ORDER BY c.ordinal_position`,
        values: [schema || 'public', table],
      })
      return rows.map((row) => ({
        name: row.name,
        dataType: row.dataType + (row.udtName && row.udtName !== row.dataType ? ` (${row.udtName})` : ''),
        nullable: row.nullable === 'YES',
        key: '',
        defaultValue: row.defaultValue === undefined ? null : row.defaultValue,
        extra: row.maxLength ? `max ${row.maxLength}` : '',
        comment: row.comment || '',
        position: Number(row.position) || 0,
      }))
    })
  }

  /**
   * One-shot structural description for the analysis snapshot.
   *
   * Reads pg_class / pg_attribute / pg_index / pg_constraint once for the whole
   * schema, including comments and foreign keys (information_schema can do
   * neither cheaply). Row estimates come from pg_class.reltuples, which is an
   * estimate maintained by autovacuum — never an exact count.
   */
  async describeSchema({ schema = 'public' } = {}) {
    return this._withConnection(async (client) => {
      const target = schema || 'public'
      const { rows: tableRows } = await client.query({
        text: `SELECT c.relname AS name,
                      CASE c.relkind WHEN 'r' THEN 'table' WHEN 'p' THEN 'table'
                                     WHEN 'f' THEN 'table' ELSE 'view' END AS type,
                      c.relkind AS relkind,
                      obj_description(c.oid, 'pg_class') AS comment,
                      CASE WHEN c.reltuples >= 0 THEN c.reltuples::bigint::text ELSE NULL END AS "rowEstimate"
                 FROM pg_class c
                 JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
                ORDER BY c.relname`,
        values: [target],
      })
      const { rows: columnRows } = await client.query({
        text: `SELECT c.relname AS tbl, a.attname AS name,
                      format_type(a.atttypid, a.atttypmod) AS "dataType",
                      NOT a.attnotnull AS nullable,
                      pg_get_expr(d.adbin, d.adrelid) AS "defaultValue",
                      a.attnum AS position,
                      col_description(a.attrelid, a.attnum) AS comment,
                      CASE WHEN a.attidentity <> '' THEN 'identity'
                           WHEN a.attgenerated <> '' THEN 'generated' ELSE '' END AS extra
                 FROM pg_attribute a
                 JOIN pg_class c ON c.oid = a.attrelid
                 JOIN pg_namespace n ON n.oid = c.relnamespace
                 LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
                WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
                  AND a.attnum > 0 AND NOT a.attisdropped
                ORDER BY c.relname, a.attnum`,
        values: [target],
      })
      const { rows: indexRows } = await client.query({
        text: `SELECT c.relname AS tbl, i.relname AS name, ix.indisunique AS "unique",
                      ix.indisprimary AS "primary", am.amname AS type,
                      (SELECT string_agg(pg_get_indexdef(ix.indexrelid, k, true), ',')
                         FROM generate_series(1, GREATEST(ix.indnatts, 1)) AS k) AS columns
                 FROM pg_index ix
                 JOIN pg_class i ON i.oid = ix.indexrelid
                 JOIN pg_class c ON c.oid = ix.indrelid
                 JOIN pg_namespace n ON n.oid = c.relnamespace
                 JOIN pg_am am ON am.oid = i.relam
                WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'm')
                ORDER BY c.relname, i.relname`,
        values: [target],
      })
      const { rows: relationRows } = await client.query({
        text: `SELECT c.relname AS tbl, con.conname AS name,
                      (SELECT string_agg(a.attname, ',' ORDER BY k.ord)
                         FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
                         JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum) AS columns,
                      rc.relname AS "refTable",
                      rn.nspname AS "refSchema",
                      (SELECT string_agg(a.attname, ',' ORDER BY k.ord)
                         FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
                         JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum) AS "refColumns",
                      con.confdeltype AS "delType", con.confupdtype AS "updType"
                 FROM pg_constraint con
                 JOIN pg_class c ON c.oid = con.conrelid
                 JOIN pg_namespace n ON n.oid = c.relnamespace
                 JOIN pg_class rc ON rc.oid = con.confrelid
                 JOIN pg_namespace rn ON rn.oid = rc.relnamespace
                WHERE con.contype = 'f' AND n.nspname = $1
                ORDER BY c.relname, con.conname`,
        values: [target],
      })

      const tables = tableRows.map((row) => ({
        name: row.name,
        type: row.type === 'view' ? 'view' : 'table',
        comment: row.comment || '',
        rowEstimate: row.rowEstimate === null || row.rowEstimate === undefined ? null : Number(row.rowEstimate),
      }))

      const columns = {}
      for (const row of columnRows) {
        const list = columns[row.tbl] || (columns[row.tbl] = [])
        list.push({
          name: row.name,
          dataType: row.dataType || '',
          nullable: Boolean(row.nullable),
          key: '',
          defaultValue: row.defaultValue === undefined ? null : row.defaultValue,
          extra: row.extra || '',
          comment: row.comment || '',
          position: Number(row.position) || 0,
        })
      }

      const indexes = {}
      for (const row of indexRows) {
        const list = indexes[row.tbl] || (indexes[row.tbl] = [])
        const columnList = String(row.columns || '')
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
        list.push({
          name: row.name,
          unique: Boolean(row.unique),
          primary: Boolean(row.primary),
          type: String(row.type || '').toLowerCase(),
          columns: columnList,
        })
      }
      // Mark primary-key columns so the table block can name the key.
      for (const table of Object.keys(indexes)) {
        const primary = indexes[table].find((index) => index.primary)
        if (!primary) continue
        for (const column of columns[table] || []) {
          if (primary.columns.includes(column.name)) column.key = 'pk'
        }
      }

      const relations = {}
      const RULE = { a: 'NO ACTION', r: 'RESTRICT', c: 'CASCADE', n: 'SET NULL', d: 'SET DEFAULT' }
      for (const row of relationRows) {
        const list = relations[row.tbl] || (relations[row.tbl] = [])
        list.push({
          name: row.name,
          columns: String(row.columns || '').split(',').filter(Boolean),
          refTable: row.refTable,
          refSchema: row.refSchema,
          refColumns: String(row.refColumns || '').split(',').filter(Boolean),
          onDelete: RULE[row.delType] || '',
          onUpdate: RULE[row.updType] || '',
        })
      }

      return { database: this.database, schema: target, tables, columns, indexes, relations }
    })
  }

  async previewRows({ schema = 'public', table, orderBy, direction = 'asc', limit = LIMITS.previewRows, offset = 0 }) {
    const resolved = await this._resolveOrderBy({ schema }, table, orderBy)
    const ident = postgresTable(schema, table)
    const directionSql = String(direction).toLowerCase() === 'desc' ? 'DESC' : 'ASC'
    const orderSql = resolved ? ` ORDER BY ${postgresIdentifier(resolved)} ${directionSql}` : ''
    const safeLimit = Math.max(1, Math.min(LIMITS.previewRows, Number(limit) || LIMITS.previewRows))
    const safeOffset = Math.max(0, Math.min(1_000_000, Number(offset) || 0))
    return this._withConnection(async (client) => {
      const { rows, fields } = await client.query({
        text: `SELECT * FROM ${ident}${orderSql} LIMIT $1 OFFSET $2`,
        values: [safeLimit, safeOffset],
        rowMode: 'array',
      })
      const columns = (fields || []).map((field) => ({
        name: field.name,
        dataType: String(field.dataTypeID ?? ''),
      }))
      const total = await this._safeCount(client, ident)
      return {
        columns,
        rows: rows.map((row) => serializeRow(row)),
        limit: safeLimit,
        offset: safeOffset,
        total,
      }
    })
  }

  async _safeCount(client, ident) {
    try {
      const { rows } = await client.query({ text: `SELECT COUNT(*)::text AS total FROM ${ident}`, query_timeout: 8_000 })
      const raw = rows[0]?.total
      const value = Number(raw)
      return Number.isSafeInteger(value) ? value : null
    } catch {
      return null
    }
  }

  async execute({ sql, timeoutMs = LIMITS.queryTimeoutMs, maxRows = LIMITS.maxResultRows }) {
    return this._withConnection(async (client) => {
      const result = await client.query({ text: sql, rowMode: 'array', query_timeout: timeoutMs })
      const columns = (result.fields || []).map((field) => ({
        name: field.name,
        dataType: String(field.dataTypeID ?? ''),
        table: field.tableID ? String(field.tableID) : '',
      }))
      const { rows, truncated } = normalizeRows(result.rows || [], { maxRows })
      return { columns, rows: rows.map((row) => serializeRow(row)), truncated }
    }, { timeoutMs })
  }
}