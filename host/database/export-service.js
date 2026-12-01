/**
 * Export an already executed read-only result set as CSV or JSON.
 *
 * Exports happen from the stashed result, never by re-running SQL, so what the
 * user downloads is exactly what was displayed. Formula-looking cells are
 * neutralized in CSV to avoid spreadsheet injection.
 */

import { ACTIONS, LIMITS } from '../constants.js'
import { AppError } from '../errors.js'
import { nowIso, sanitizeFilename } from '../utils.js'

const EXPORT_CONTENT_TYPES = {
  csv: 'text/csv; charset=utf-8',
  json: 'application/json; charset=utf-8',
}

function csvCell(value) {
  if (value === null || value === undefined) return ''
  let text = typeof value === 'object' ? JSON.stringify(value) : String(value)
  // Neutralize spreadsheet formula injection: = + - @ and control prefixes.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  if (/[",\n\r]/.test(text)) text = `"${text.replace(/"/g, '""')}"`
  return text
}

export function buildCsv(columns, rows) {
  const header = columns.map((column) => csvCell(column.name || '')).join(',')
  const lines = [header]
  for (const row of rows) lines.push(row.map((cell) => csvCell(cell)).join(','))
  return `\ufeff${lines.join('\r\n')}\r\n`
}

export function buildJson(meta, columns, rows) {
  return JSON.stringify(
    {
      format: 'dsh-project-db.result',
      version: 1,
      exportedAt: nowIso(),
      ...meta,
      columns: columns.map((column) => ({ name: column.name, dataType: column.dataType })),
      rows,
    },
    null,
    2,
  )
}

export class ExportService {
  constructor({ store, auth, audit, resultStore }) {
    this.store = store
    this.auth = auth
    this.audit = audit
    this.resultStore = resultStore
  }

  export(connectionId, input, projectContext) {
    const format = input.format === 'json' ? 'json' : input.format === 'csv' ? 'csv' : ''
    if (!format) throw new AppError('INVALID_INPUT', '导出格式仅支持 csv 或 json。')
    if (!input.resultId || typeof input.resultId !== 'string') {
      throw new AppError('INVALID_INPUT', '缺少要导出的查询结果。')
    }
    const { connection } = this.auth.requireGrant(connectionId, projectContext.projectKey)
    const entry = this.resultStore.get(input.resultId, projectContext.projectKey)
    if (entry.connectionId !== connectionId) {
      throw new AppError('FORBIDDEN', '查询结果不属于所选连接。')
    }

    return this.audit.track(
      {
        action: ACTIONS.resultExport,
        project: projectContext.projectPath,
        connectionId,
        connectionName: connection.name,
        details: { format, rowCount: entry.rows.length },
      },
      async () => {
        const rows = entry.rows.slice(0, LIMITS.maxExportRows)
        const meta = {
          connectionId,
          connectionName: connection.name,
          truncated: entry.truncated || rows.length < entry.rows.length,
        }
        const content =
          format === 'csv' ? buildCsv(entry.columns, rows) : buildJson(meta, entry.columns, rows)
        const bytes = Buffer.byteLength(content, 'utf8')
        if (bytes > 32 * 1024 * 1024) {
          throw new AppError('EXPORT_LIMIT_EXCEEDED', '导出内容超过 32 MiB，请缩小查询范围后重试。')
        }
        const stamp = nowIso().replace(/[:.]/g, '-').slice(0, 19)
        const filename = sanitizeFilename(`dsh-${connection.name}-${stamp}.${format}`)
        return {
          filename,
          contentType: EXPORT_CONTENT_TYPES[format],
          content,
          bytes,
          rowCount: rows.length,
          truncated: meta.truncated,
          limitNotice: meta.truncated
            ? `导出已截断为前 ${LIMITS.maxExportRows} 行。`
            : `已导出 ${rows.length} 行，范围与页面结果一致。`,
        }
      },
    )
  }
}