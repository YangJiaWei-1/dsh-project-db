/**
 * Connection schema and validation.
 *
 * A stored connection is public metadata only: the password lives in the
 * sealed secret store and is never part of this object. `parseConnectionInput`
 * is the single entry point used by create/update/import so all three paths
 * accept exactly the same fields.
 */

import { DEFAULT_PORTS, ENGINES, TLS_MODES } from '../constants.js'
import { AppError } from '../errors.js'
import { isPlainObject, randomId } from '../utils.js'

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{5,63}$/
const HOST_PATTERN = /^[^\s/?#@]+$/
const SESSION_PATTERN = /^[A-Za-z0-9._:-]{1,200}$/
const MAX_CA_BYTES = 64 * 1024

function invalid(field, message) {
  throw new AppError('INVALID_CONFIG', `${field}${message}`, { details: { field } })
}

function optionalString(value, field, max) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') invalid(field, '必须是字符串。')
  const trimmed = value.trim()
  if (trimmed.length > max) invalid(field, `超过最大长度 ${max}。`)
  return trimmed
}

const ENGINE_ALIASES = Object.freeze({ postgresql: 'postgres', pg: 'postgres', mysql: 'mysql' })

export function normalizeEngine(value) {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : ''
  const engine = ENGINE_ALIASES[raw] || raw
  if (!ENGINES.includes(engine)) {
    throw new AppError('INVALID_CONFIG', `暂不支持数据库引擎“${value || ''}”，首版仅支持 MySQL 与 PostgreSQL。`, {
      details: { field: 'engine' },
    })
  }
  return engine
}

export function normalizeTls(value, field = 'TLS 配置') {
  if (value === undefined || value === null || value === '') return { mode: 'disable' }
  if (typeof value === 'string') {
    const mode = value.trim().toLowerCase()
    if (!TLS_MODES.includes(mode)) invalid(field, `模式无效，可选：${TLS_MODES.join(' / ')}。`)
    return { mode }
  }
  if (!isPlainObject(value)) invalid(field, '格式无效。')
  const mode = typeof value.mode === 'string' ? value.mode.trim().toLowerCase() : 'disable'
  if (!TLS_MODES.includes(mode)) invalid(field, `模式无效，可选：${TLS_MODES.join(' / ')}。`)
  let ca = ''
  if (value.ca !== undefined && value.ca !== null && value.ca !== '') {
    if (typeof value.ca !== 'string') invalid(`${field} CA`, '必须是 PEM 文本。')
    if (Buffer.byteLength(value.ca, 'utf8') > MAX_CA_BYTES) invalid(`${field} CA`, '超过 64 KiB 上限。')
    ca = value.ca.trim()
  }
  const tls = { mode }
  if (ca) tls.ca = ca
  return tls
}

/**
 * Validate and normalize connection input.
 * @param {unknown} input
 * @param {{requireId?: boolean, preserveTimestamps?: boolean}} [options]
 * @returns {{connection: object, password: string|undefined}}
 */
export function parseConnectionInput(input, options = {}) {
  if (!isPlainObject(input)) invalid('连接配置', '必须是对象。')

  const name = optionalString(input.name, '连接名称', 80)
  if (!name) invalid('连接名称', '不能为空。')

  const engine = normalizeEngine(input.engine)

  const host = optionalString(input.host, '主机地址', 255)
  if (!host) invalid('主机地址', '不能为空。')
  if (!HOST_PATTERN.test(host)) invalid('主机地址', '包含不允许的字符（空格、斜杠、@、? 或 #）。')

  const portDefault = DEFAULT_PORTS[engine]
  let port = portDefault
  if (input.port !== undefined && input.port !== null && input.port !== '') {
    const parsed = typeof input.port === 'number' ? input.port : Number.parseInt(String(input.port), 10)
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) invalid('端口', '必须是 1–65535 的整数。')
    port = parsed
  }

  const database = optionalString(input.database, '默认数据库', 128)
  const username = optionalString(input.username, '用户名', 128)
  if (!username) invalid('用户名', '不能为空。')

  let password
  if (input.password !== undefined && input.password !== null) {
    if (typeof input.password !== 'string') invalid('密码', '必须是字符串。')
    if (input.password.length > 512) invalid('密码', '超过 512 字符上限。')
    password = input.password
  }

  const tls = normalizeTls(input.tls)

  let id = randomId()
  if (input.id !== undefined && input.id !== null && input.id !== '') {
    if (options.requireId || options.preserveTimestamps) {
      if (typeof input.id !== 'string' || !ID_PATTERN.test(input.id)) {
        invalid('连接 ID', '格式无效。')
      }
      id = input.id
    } else if (typeof input.id === 'string' && ID_PATTERN.test(input.id)) {
      id = input.id
    }
  }

  const now = new Date().toISOString()
  const connection = {
    id,
    name,
    engine,
    host,
    port,
    database,
    username,
    tls,
  }
  if (options.preserveTimestamps) {
    connection.createdAt = typeof input.createdAt === 'string' ? input.createdAt : now
    connection.updatedAt = typeof input.updatedAt === 'string' ? input.updatedAt : now
  }

  return { connection, password }
}

export function validatePasswordForTest(password) {
  if (typeof password !== 'string' || password === '') {
    throw new AppError('INVALID_INPUT', '请先填写密码后再测试连接。', { details: { field: 'password' } })
  }
  return password
}

export function validateSessionId(value) {
  if (typeof value !== 'string' || !SESSION_PATTERN.test(value)) {
    throw new AppError('UNAUTHORIZED', '缺少有效的会话标识，无法确定项目上下文。')
  }
  return value
}

/** Public, password-free view of a stored connection. */
export function redactConnection(connection, extra = {}) {
  const tls = connection.tls && connection.tls.mode ? connection.tls : { mode: 'disable' }
  return {
    id: connection.id,
    name: connection.name,
    engine: connection.engine,
    host: connection.host,
    port: connection.port,
    database: connection.database || '',
    username: connection.username,
    tls: { mode: tls.mode, hasCa: Boolean(tls.ca) },
    createdAt: connection.createdAt,
    updatedAt: connection.updatedAt,
    ...extra,
  }
}
