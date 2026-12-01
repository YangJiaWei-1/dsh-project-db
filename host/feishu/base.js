/**
 * Feishu Bitable (多维表格) through `lark-cli base`.
 *
 * Reads: tables, fields, views, records. Records are always fetched into an
 * ndjson artifact inside the plugin data dir and only the first page is inlined
 * into the response, so a 2000-row table cannot flood the conversation context.
 *
 * Writes: batch create / update / delete records and field create / update.
 * Every write is preceded by a snapshot (see `snapshotRecords`) because Bitable
 * has no server-side "revert to version" for records — rollback is our own
 * reverse patch. Cell values are converted per field type and rejected on
 * mismatch instead of being sent as-is.
 */

import fs from 'node:fs'
import path from 'node:path'

import { LIMITS } from '../constants.js'
import { AppError, toAppError } from '../errors.js'
import { parseNdjson } from './json.js'
import { nowIso, randomId, sanitizeFilename, truncate } from '../utils.js'

/** Field types that can be written as plain cell values. */
const WRITABLE_TYPES = new Set([
  'text',
  'phone',
  'url',
  'number',
  'currency',
  'percent',
  'rating',
  'select',
  'multiSelect',
  'datetime',
  'checkbox',
  'user',
  'group',
  'link',
  'location',
])

const READ_ONLY_TYPE_PATTERN = /(formula|lookup|attachment|createdTime|createdBy|modifiedTime|modifiedBy|autoNumber|createdUser|modifiedUser|progress)/i

function fieldTypeName(field) {
  const raw = field?.type
  if (typeof raw === 'string') return raw
  const numeric = {
    1: 'text',
    2: 'number',
    3: 'select',
    4: 'multiSelect',
    5: 'datetime',
    7: 'checkbox',
    11: 'user',
    13: 'phone',
    15: 'url',
    17: 'attachment',
    18: 'link',
    19: 'lookup',
    20: 'formula',
    21: 'double',
    22: 'location',
    23: 'group',
    1001: 'createdTime',
    1002: 'modifiedTime',
    1003: 'createdUser',
    1004: 'modifiedUser',
    1005: 'autoNumber',
  }
  return numeric[Number(raw)] || String(raw || '')
}

function fieldOptionNames(field) {
  const options = Array.isArray(field?.options) ? field.options : field?.property?.options
  if (!Array.isArray(options)) return null
  return options.map((option) => String(option?.name ?? option?.id ?? '')).filter(Boolean)
}

// Real `base +table-list` / `+field-list` / `+view-list` return rows under a
// domain key (`tables` / `fields` / `views`); older builds return `items`.
// Accept both so a CLI upgrade cannot silently empty the lists.
function listOf(data, key) {
  if (Array.isArray(data?.[key])) return data[key]
  if (Array.isArray(data?.items)) return data.items
  return Array.isArray(data) ? data : []
}

function formatDateTimeValue(value) {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (/^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2})?)?$/.test(trimmed)) return trimmed.replace('T', ' ')
    const parsed = Date.parse(trimmed)
    if (Number.isFinite(parsed)) return formatEpoch(parsed)
    throw new AppError('FEISHU_FIELD_TYPE_MISMATCH', `日期字段的值无法识别：${truncate(trimmed, 40)}（示例：2026-03-24 10:00）。`, { status: 400 })
  }
  if (typeof value === 'number' && Number.isFinite(value)) return formatEpoch(value)
  throw new AppError('FEISHU_FIELD_TYPE_MISMATCH', '日期字段需要 "YYYY-MM-DD HH:mm" 格式的字符串或毫秒时间戳。', { status: 400 })
}

function formatEpoch(ms) {
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) {
    throw new AppError('FEISHU_FIELD_TYPE_MISMATCH', '日期字段的时间戳无效。', { status: 400 })
  }
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * Convert one user-supplied cell value to the shape lark-cli expects.
 * Throws FEISHU_FIELD_TYPE_MISMATCH rather than sending a wrong-typed value.
 */
export function convertCellValue(field, value, fieldName) {
  const name = fieldName || field?.name || '(未命名字段)'
  const type = fieldTypeName(field)
  if (READ_ONLY_TYPE_PATTERN.test(type) || !WRITABLE_TYPES.has(type)) {
    throw new AppError('FEISHU_FIELD_TYPE_MISMATCH', `字段“${name}”是${type || '系统'}类型，不能直接写入。`, {
      status: 400,
      details: { field: name, type },
    })
  }
  if (value === null) return null

  const mismatch = (expected) =>
    new AppError('FEISHU_FIELD_TYPE_MISMATCH', `字段“${name}”需要${expected}，收到 ${describeValue(value)}。`, {
      status: 400,
      details: { field: name, type, expected },
    })

  switch (type) {
    case 'text':
    case 'phone':
    case 'url':
      if (typeof value !== 'string') throw mismatch('字符串')
      if (type === 'url' && value !== '' && !/^https?:\/\//i.test(value)) throw mismatch('以 http(s):// 开头的链接')
      return value
    case 'number':
    case 'currency':
    case 'percent':
    case 'rating': {
      const numeric = typeof value === 'number' ? value : Number(String(value).trim())
      if (!Number.isFinite(numeric)) throw mismatch('数字')
      return numeric
    }
    case 'select':
    case 'multiSelect': {
      const values = Array.isArray(value) ? value : [value]
      if (values.some((item) => typeof item !== 'string' || item.trim() === '')) throw mismatch('选项名称字符串或字符串数组')
      const names = values.map((item) => item.trim())
      const allowed = fieldOptionNames(field)
      if (allowed && allowed.length > 0) {
        const unknown = names.filter((item) => !allowed.includes(item))
        if (unknown.length > 0) {
          throw new AppError('FEISHU_FIELD_TYPE_MISMATCH', `字段“${name}”没有选项：${unknown.join('、')}。可选：${allowed.slice(0, 20).join('、')}。`, {
            status: 400,
            details: { field: name, type, unknown, allowed: allowed.slice(0, 50) },
          })
        }
      }
      return type === 'select' ? [names[0]] : names
    }
    case 'datetime':
      return formatDateTimeValue(value)
    case 'checkbox':
      if (typeof value !== 'boolean') throw mismatch('true / false')
      return value
    case 'user':
    case 'group':
    case 'link': {
      const list = Array.isArray(value) ? value : [value]
      const ids = list.map((item) => {
        if (typeof item === 'string' && item.trim() !== '') return { id: item.trim() }
        if (item && typeof item === 'object' && typeof item.id === 'string' && item.id.trim() !== '') return { id: item.id.trim() }
        throw mismatch('id 字符串或 {id} 数组')
      })
      return ids
    }
    case 'location': {
      if (!value || typeof value !== 'object') throw mismatch('{lng, lat} 对象')
      const lng = Number(value.lng)
      const lat = Number(value.lat)
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) throw mismatch('{lng, lat} 数字对象')
      return { lng, lat }
    }
    default:
      throw new AppError('FEISHU_FIELD_TYPE_MISMATCH', `字段“${name}”的类型 ${type} 暂不支持写入。`, { status: 400 })
  }
}

function describeValue(value) {
  if (Array.isArray(value)) return `数组(${value.length})`
  if (value === null) return 'null'
  return `${typeof value} ${truncate(String(value), 30)}`
}

/** Build a field-name / field-id lookup from `base +field-list` output. */
export function indexFields(items) {
  const byName = new Map()
  const byId = new Map()
  const list = Array.isArray(items) ? items : []
  for (const item of list) {
    const name = String(item?.field_name ?? item?.name ?? '')
    const id = String(item?.field_id ?? item?.id ?? '')
    const record = { id, name, type: fieldTypeName(item), raw: item }
    if (name) byName.set(name, record)
    if (id) byId.set(id, record)
  }
  return { list: list.map((item) => ({
    id: String(item?.field_id ?? item?.id ?? ''),
    name: String(item?.field_name ?? item?.name ?? ''),
    type: fieldTypeName(item),
    isPrimary: Boolean(item?.is_primary ?? item?.primary ?? item?.isPrimary),
    options: fieldOptionNames(item),
    property: item?.property ?? null,
  })), byName, byId }
}

/** Normalize `{fields: {name: value}}` for batch create/update payloads. */
export function convertRecordFields(scope, rawFields) {
  if (!rawFields || typeof rawFields !== 'object' || Array.isArray(rawFields)) {
    throw new AppError('INVALID_INPUT', '记录字段必须是 {字段名: 值} 对象。', { status: 400 })
  }
  const converted = {}
  const ignored = []
  for (const [key, value] of Object.entries(rawFields)) {
    const field = scope.byName.get(key) || scope.byId.get(key)
    if (!field) {
      ignored.push(key)
      continue
    }
    converted[field.name] = convertCellValue(field.raw, value, field.name)
  }
  if (ignored.length > 0) {
    const names = ignored.slice(0, 10).join('、')
    throw new AppError('FEISHU_FIELD_TYPE_MISMATCH', `这些字段不存在，无法写入：${names}${ignored.length > 10 ? ' 等' : ''}。请先刷新字段列表。`, {
      status: 400,
      details: { unknownFields: ignored.slice(0, 50) },
    })
  }
  return converted
}

export class FeishuBase {
  constructor({ runner, logger, artifactDir } = {}) {
    this.runner = runner
    this.logger = logger
    this.artifactDir = artifactDir
  }

  artifactPath(prefix, extension = 'ndjson') {
    const name = `${sanitizeFilename(prefix, 'feishu')}-${Date.now()}-${randomId().slice(0, 8)}.${extension}`
    return path.join(this.artifactDir, name)
  }

  async tables({ token }) {
    const data = await this.runner.runData({ args: ['base', '+table-list', '--base-token', String(token)] })
    const items = listOf(data, 'tables')
    return {
      tables: items.map((item) => ({
        tableId: String(item?.table_id ?? item?.tableId ?? item?.id ?? ''),
        name: String(item?.name ?? ''),
        recordCount: Number.isFinite(Number(item?.records_count)) ? Number(item.records_count) : undefined,
      })).filter((item) => item.tableId),
      hasMore: Boolean(data?.has_more),
      pageToken: String(data?.page_token || ''),
    }
  }

  async fields({ token, tableId }) {
    const data = await this.runner.runData({
      args: ['base', '+field-list', '--base-token', String(token), '--table-id', String(tableId)],
    })
    return indexFields(listOf(data, 'fields'))
  }

  async views({ token, tableId, limit = 100, offset = 0 }) {
    const data = await this.runner.runData({
      args: ['base', '+view-list', '--base-token', String(token), '--table-id', String(tableId), '--limit', String(limit), '--offset', String(offset)],
    })
    const items = listOf(data, 'views')
    return {
      views: items.map((item) => ({
        viewId: String(item?.view_id ?? item?.viewId ?? item?.id ?? ''),
        name: String(item?.name ?? ''),
        type: String(item?.type ?? ''),
      })).filter((item) => item.viewId),
      hasMore: Boolean(data?.has_more),
    }
  }

  /**
   * Fetch records into an ndjson artifact; inline at most `inlineLimit` rows.
   * @param {{token:string, tableId:string, viewId?:string, filter?:object,
   *          sort?:Array<object>, fieldNames?:string[], offset?:number,
   *          limit?:number, inlineLimit?:number}} request
   */
  async records(request = {}) {
    const limit = clampNumber(request.limit, 1, LIMITS.feishuRecordPageMax, LIMITS.feishuRecordInlineMax)
    const offset = clampNumber(request.offset, 0, Number.MAX_SAFE_INTEGER, 0)
    const inlineLimit = Math.min(clampNumber(request.inlineLimit, 1, LIMITS.feishuRecordInlineMax, LIMITS.feishuRecordInlineMax), limit)
    const artifact = this.artifactPath(`records-${request.tableId}`)

    const args = [
      'base',
      '+record-list',
      '--base-token',
      String(request.token),
      '--table-id',
      String(request.tableId),
      '--format',
      'ndjson',
      '--limit',
      String(limit),
      '--offset',
      String(offset),
      '--output',
      path.basename(artifact),
      '--overwrite',
    ]
    if (request.viewId) args.push('--view-id', String(request.viewId))
    if (request.filter !== undefined && request.filter !== null) args.push('--filter-json', stableJson(request.filter))
    if (Array.isArray(request.sort) && request.sort.length > 0) args.push('--sort-json', stableJson(request.sort))
    if (Array.isArray(request.fieldNames) && request.fieldNames.length > 0) {
      for (const field of request.fieldNames) args.push('--field-id', String(field))
    }

    let data
    try {
      // lark-cli only accepts relative paths for --output, so run the child in the
      // artifact dir and hand it a bare file name.
      data = await this.runner.runData({
        args,
        cwd: this.artifactDir,
        timeoutMs: LIMITS.feishuLongTimeoutMs,
      })
    } catch (error) {
      throw toAppError(error, 'FEISHU_CLI_FAILED')
    }

    const manifest = readManifest(artifact) || (typeof data?.manifest_file === 'string' ? readManifest(data.manifest_file) : null)
    const rows = parseNdjson(safeRead(artifact), 10_000)
    const recordCount = Number(data?.records_count) || Number(manifest?.records_count) || rows.length
    const hasMore = data?.has_more === true || manifest?.has_more === true
    const nextOffset = Number(data?.next_offset ?? manifest?.next_offset) || (hasMore ? offset + rows.length : 0)
    // Real CLI reports `columns` as `{name: {type, ...}}`; older shapes use an array.
    const columns = manifest?.columns ?? data?.columns
    const fields = Array.isArray(columns)
      ? columns.map((column) =>
          typeof column === 'string'
            ? { name: column, type: '' }
            : { name: String(column?.name ?? ''), type: String(column?.type ?? '') },
        ).filter((field) => field.name)
      : columns && typeof columns === 'object'
        ? Object.entries(columns).map(([name, meta]) => ({ name, type: String(meta?.type ?? '') }))
        : []

    return {
      records: rows.slice(0, inlineLimit),
      inlineCount: Math.min(rows.length, inlineLimit),
      recordCount,
      totalFetched: rows.length,
      hasMore,
      nextOffset,
      offset,
      limit,
      fields,
      artifact: artifactInfo(artifact),
      manifest: manifest ? { columns: fields, timezone: manifest.timezone || '' } : null,
    }
  }

  /** Fetch a single record (used before update / delete so we can snapshot it). */
  async record({ token, tableId, recordId, fields }) {
    const args = ['base', '+record-get', '--base-token', String(token), '--table-id', String(tableId), '--record-id', String(recordId), '--format', 'json']
    if (Array.isArray(fields) && fields.length > 0) {
      for (const field of fields) args.push('--field-id', String(field))
    }
    const data = await this.runner.runData({ args })
    const item = Array.isArray(data?.items) ? data.items[0] : data?.item ?? data
    return { recordId: String(item?.record_id || recordId), fields: item?.fields ?? {} }
  }

  /**
   * Read records by id and persist a snapshot file for later reverse patching.
   * @returns {Promise<{snapshotId:string, file:string, records:Array<{recordId:string, fields:object}>, tableId:string}>}
   */
  async snapshotRecords({ token, tableId, recordIds, fields }) {
    const ids = Array.from(new Set((Array.isArray(recordIds) ? recordIds : []).map((id) => String(id || '').trim()).filter(Boolean)))
    if (ids.length === 0) {
      throw new AppError('INVALID_INPUT', '写前快照需要至少一个记录 ID。', { status: 400 })
    }
    if (ids.length > LIMITS.feishuSnapshotMaxRecords) {
      throw new AppError('FEISHU_SNAPSHOT_TOO_LARGE', `一次快照最多 ${LIMITS.feishuSnapshotMaxRecords} 条记录，本次 ${ids.length} 条。请分批写入。`, { status: 413 })
    }
    const records = []
    for (let index = 0; index < ids.length; index += LIMITS.feishuBatchWriteMax) {
      const chunk = ids.slice(index, index + LIMITS.feishuBatchWriteMax)
      const args = ['base', '+record-get', '--base-token', String(token), '--table-id', String(tableId), '--format', 'json']
      for (const id of chunk) args.push('--record-id', id)
      if (Array.isArray(fields) && fields.length > 0) {
        for (const field of fields) args.push('--field-id', String(field))
      }
      const data = await this.runner.runData({ args })
      const items = Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : []
      for (const item of items) {
        records.push({ recordId: String(item?.record_id || ''), fields: item?.fields ?? {} })
      }
    }
    const snapshotId = randomId()
    const file = this.artifactPath(`snapshot-${tableId}`, 'json')
    fs.writeFileSync(file, `${JSON.stringify({ snapshotId, tableId, createdAt: nowIso(), records }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    return { snapshotId, file, records, tableId }
  }

  async readSnapshot(file) {
    try {
      const raw = fs.readFileSync(file, 'utf8')
      return JSON.parse(raw)
    } catch (error) {
      throw new AppError('DATA_CORRUPT', '写前快照文件无法读取，无法按快照还原。', { cause: error, status: 500 })
    }
  }

  async batchCreate({ token, tableId, records }) {
    validateBatch(records, 'create')
    const payload = { create_records: records }
    const data = await this.runner.runData({ args: ['base', '+record-batch-create', '--base-token', String(token), '--table-id', String(tableId), '--json', JSON.stringify(payload)] })
    return {
      created: Array.isArray(data?.items) ? data.items.map((item) => ({ recordId: String(item?.record_id || ''), fields: item?.fields ?? {} })) : [],
      count: Number(data?.created_count ?? (Array.isArray(data?.items) ? data.items.length : 0)) || 0,
      ignoredFields: Array.isArray(data?.ignored_fields) ? data.ignored_fields : [],
    }
  }

  async batchUpdate({ token, tableId, updates }) {
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
      throw new AppError('INVALID_INPUT', '批量更新需要 {记录ID: {字段: 值}} 对象。', { status: 400 })
    }
    const entries = Object.entries(updates).filter(([, value]) => value && typeof value === 'object')
    if (entries.length === 0) throw new AppError('INVALID_INPUT', '没有需要更新的记录。', { status: 400 })
    validateBatch(entries, 'update')
    const payload = { update_records: Object.fromEntries(entries) }
    const data = await this.runner.runData({ args: ['base', '+record-batch-update', '--base-token', String(token), '--table-id', String(tableId), '--json', JSON.stringify(payload)] })
    return {
      count: entries.length,
      ignoredFields: Array.isArray(data?.ignored_fields) ? data.ignored_fields : [],
    }
  }

  async deleteRecords({ token, tableId, recordIds }) {
    const ids = (Array.isArray(recordIds) ? recordIds : []).map((id) => String(id || '').trim()).filter(Boolean)
    if (ids.length === 0) throw new AppError('INVALID_INPUT', '删除记录需要提供记录 ID。', { status: 400 })
    if (ids.length > LIMITS.feishuBatchWriteMax) {
      throw new AppError('INVALID_INPUT', `一次最多删除 ${LIMITS.feishuBatchWriteMax} 条记录，本次 ${ids.length} 条。`, { status: 400 })
    }
    const data = await this.runner.runData({ args: ['base', '+record-delete', '--base-token', String(token), '--table-id', String(tableId), '--json', JSON.stringify({ record_id_list: ids }), '--yes'] })
    return { count: ids.length, deleted: Array.isArray(data?.deleted_records) ? data.deleted_records : ids, ignored: data ?? null }
  }

  async createField({ token, tableId, field }) {
    const payload = sanitizeFieldDefinition(field, { requireType: true })
    const data = await this.runner.runData({ args: ['base', '+field-create', '--base-token', String(token), '--table-id', String(tableId), '--json', JSON.stringify(payload)] })
    return { field: data?.field ?? data ?? null }
  }

  async updateField({ token, tableId, fieldId, field, currentFields }) {
    const base = currentFields?.byId?.get(String(fieldId))?.raw
    if (!base) {
      throw new AppError('NOT_FOUND', '未找到要更新的字段，请先刷新字段列表。', { status: 404, details: { fieldId } })
    }
    const merged = { ...base, ...sanitizeFieldDefinition(field, { requireType: false }) }
    const payload = sanitizeFieldDefinition(merged, { requireType: true })
    const data = await this.runner.runData({ args: ['base', '+field-update', '--base-token', String(token), '--table-id', String(tableId), '--field-id', String(fieldId), '--json', JSON.stringify(payload), '--yes'] })
    return { field: data?.field ?? data ?? null }
  }
}

function clampNumber(value, min, max, fallback) {
  const parsed = Number.parseInt(value, 10)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

function stableJson(value) {
  if (typeof value === 'string') return value
  return JSON.stringify(value)
}

function validateBatch(items, kind) {
  const list = Array.isArray(items) ? items : []
  if (list.length === 0) throw new AppError('INVALID_INPUT', `没有需要${kind === 'create' ? '新建' : '更新'}的记录。`, { status: 400 })
  if (list.length > LIMITS.feishuBatchWriteMax) {
    throw new AppError('INVALID_INPUT', `单次最多写入 ${LIMITS.feishuBatchWriteMax} 条记录，本次 ${list.length} 条。`, { status: 400 })
  }
}

function sanitizeFieldDefinition(field, { requireType }) {
  if (!field || typeof field !== 'object' || Array.isArray(field)) {
    throw new AppError('INVALID_INPUT', '字段定义必须是对象，包含 name 与 type。', { status: 400 })
  }
  const name = String(field.name ?? field.field_name ?? '').trim()
  const type = field.type ?? field.field_type
  if (requireType && !name) throw new AppError('INVALID_INPUT', '字段定义缺少 name。', { status: 400 })
  if (requireType && type === undefined) throw new AppError('INVALID_INPUT', '字段定义缺少 type。', { status: 400 })
  const payload = { ...field }
  if (name) payload.name = name
  if (type !== undefined) payload.type = type
  delete payload.field_id
  delete payload.field_name
  delete payload.field_type
  return payload
}

function safeRead(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

function readManifest(artifact) {
  const direct = `${artifact}.manifest.json`
  const candidates = [direct, artifact.replace(/\.ndjson$/i, '.manifest.json')]
  for (const file of candidates) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch {
      // try next candidate
    }
  }
  return null
}

function artifactInfo(file) {
  let size = 0
  try {
    size = fs.statSync(file).size
  } catch {
    size = 0
  }
  return { path: file, name: path.basename(file), bytes: size, tooLarge: size > LIMITS.feishuArtifactMaxBytes }
}