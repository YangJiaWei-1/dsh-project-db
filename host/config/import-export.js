/**
 * Passphrase-encrypted export/import of connection definitions.
 *
 * Envelope: scrypt-derived key (N=16384, r=8, p=1) + AES-256-GCM.
 * The plaintext payload holds connection metadata plus passwords; the export
 * never contains grants, audit lines, query results or other project data.
 *
 * Import never overwrites: entries whose id already exists, whose connection
 * fingerprint already exists, or whose engine is unsupported are skipped and
 * reported. Grants are never created by import.
 */

import crypto from 'node:crypto'

import { ENGINES, EXPORT_FORMAT, IMPORT_SKIP_REASONS, LIMITS } from '../constants.js'
import { AppError } from '../errors.js'
import { redactConnection } from './schema.js'
import { isPlainObject, nowIso } from '../utils.js'

const ENVELOPE_VERSION = 1
const PAYLOAD_VERSION = 1
const KDF = Object.freeze({ name: 'scrypt', N: 16384, r: 8, p: 1, keylen: 32 })
const CIPHER = 'aes-256-gcm'

export function validatePassphrase(value) {
  if (typeof value !== 'string') {
    throw new AppError('INVALID_INPUT', '请填写导出/导入口令。', { details: { field: 'passphrase' } })
  }
  const passphrase = value
  if (passphrase.length < 8 || passphrase.length > 128) {
    throw new AppError('INVALID_INPUT', '口令长度必须为 8–128 个字符。', { details: { field: 'passphrase' } })
  }
  return passphrase
}

function deriveKey(passphrase, salt, params) {
  const N = params?.N || KDF.N
  const r = params?.r || KDF.r
  const p = params?.p || KDF.p
  if (!Number.isInteger(N) || ![8192, 16384, 32768, 65536].includes(N)) {
    throw new AppError('INVALID_INPUT', '导入文件中的 KDF 参数不受支持。')
  }
  if (!Number.isInteger(r) || r < 1 || r > 16 || !Number.isInteger(p) || p < 1 || p > 4) {
    throw new AppError('INVALID_INPUT', '导入文件中的 KDF 参数不受支持。')
  }
  try {
    return crypto.scryptSync(passphrase, salt, KDF.keylen, { N, r, p, maxmem: 256 * 1024 * 1024 })
  } catch (error) {
    throw new AppError('INVALID_INPUT', '口令派生失败，请检查文件或稍后重试。', { cause: error })
  }
}

function sealPayload(payloadText, passphrase) {
  const salt = crypto.randomBytes(16)
  const iv = crypto.randomBytes(12)
  const key = deriveKey(passphrase, salt)
  const cipher = crypto.createCipheriv(CIPHER, key, iv)
  const ciphertext = Buffer.concat([cipher.update(payloadText, 'utf8'), cipher.final()])
  return {
    format: EXPORT_FORMAT,
    version: ENVELOPE_VERSION,
    exportedAt: nowIso(),
    kdf: { name: 'scrypt', salt: salt.toString('base64'), N: KDF.N, r: KDF.r, p: KDF.p },
    cipher: { name: CIPHER, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64') },
    payload: ciphertext.toString('base64'),
  }
}

function openEnvelope(envelope, passphrase) {
  if (!isPlainObject(envelope) || envelope.format !== EXPORT_FORMAT) {
    throw new AppError('INVALID_INPUT', '文件不是本插件导出的连接文件（格式标识不匹配）。')
  }
  if (envelope.version !== ENVELOPE_VERSION) {
    throw new AppError(
      'INVALID_INPUT',
      `不支持的导出文件版本：${String(envelope.version)}。首版不兼容旧格式，请使用当前版本重新导出。`,
    )
  }
  if (!isPlainObject(envelope.kdf) || envelope.kdf.name !== 'scrypt' || typeof envelope.kdf.salt !== 'string') {
    throw new AppError('INVALID_INPUT', '导出文件的密钥派生信息无效。')
  }
  if (!isPlainObject(envelope.cipher) || envelope.cipher.name !== CIPHER) {
    throw new AppError('INVALID_INPUT', '导出文件的加密信息无效。')
  }
  if (typeof envelope.payload !== 'string') {
    throw new AppError('INVALID_INPUT', '导出文件缺少加密载荷。')
  }
  let key
  try {
    key = deriveKey(passphrase, Buffer.from(envelope.kdf.salt, 'base64'), envelope.kdf)
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError('INVALID_INPUT', '导出文件的 KDF 参数无效。', { cause: error })
  }
  try {
    const decipher = crypto.createDecipheriv(CIPHER, key, Buffer.from(envelope.cipher.iv, 'base64'))
    decipher.setAuthTag(Buffer.from(envelope.cipher.tag, 'base64'))
    const plain = Buffer.concat([decipher.update(Buffer.from(envelope.payload, 'base64')), decipher.final()])
    return plain.toString('utf8')
  } catch (error) {
    throw new AppError('INVALID_INPUT', '口令错误或文件已损坏，无法解密。', { cause: error })
  }
}

export function connectionFingerprint(connection) {
  return [
    connection.engine,
    String(connection.host).toLowerCase(),
    connection.port,
    connection.database || '',
    connection.username,
  ].join('|')
}

/**
 * @param {import('./store.js').ConfigStore} store
 * @param {string} passphrase
 * @param {{connectionIds?: string[]}} [options]
 */
export function exportConnections(store, passphrase, options = {}) {
  validatePassphrase(passphrase)
  const all = store.listConnections()
  const selected =
    Array.isArray(options.connectionIds) && options.connectionIds.length > 0
      ? all.filter((connection) => options.connectionIds.includes(connection.id))
      : all
  if (selected.length === 0) throw new AppError('INVALID_INPUT', '没有可导出的连接。')

  const missing = selected.filter((connection) => !store.hasPassword(connection.id))
  if (missing.length > 0) {
    throw new AppError(
      'INVALID_CONFIG',
      `以下连接缺少保存的口令，无法导出：${missing.map((item) => item.name).join('、')}。请先编辑补全。`,
    )
  }

  const payload = {
    version: PAYLOAD_VERSION,
    exportedAt: nowIso(),
    connections: selected.map((connection) => ({
      id: connection.id,
      name: connection.name,
      engine: connection.engine,
      host: connection.host,
      port: connection.port,
      database: connection.database || '',
      username: connection.username,
      tls: connection.tls || { mode: 'disable' },
      password: store.getPassword(connection.id),
      createdAt: connection.createdAt,
      updatedAt: connection.updatedAt,
    })),
  }

  const envelope = sealPayload(JSON.stringify(payload), passphrase)
  return {
    json: `${JSON.stringify(envelope, null, 2)}\n`,
    count: selected.length,
    suggestedFilename: `dsh-project-db-connections-${new Date().toISOString().slice(0, 10)}.json`,
  }
}

/**
 * Import connections. Throws only when the file/passphrase/format is unusable;
 * individual bad entries are reported in the summary.
 *
 * @param {import('./store.js').ConfigStore} store
 * @param {{text: string, passphrase: string, parseConnection: Function}} input
 */
export function importConnections(store, { text, passphrase, parseConnection }) {
  validatePassphrase(passphrase)
  if (typeof text !== 'string' || text.trim() === '') {
    throw new AppError('INVALID_INPUT', '导入文件为空。')
  }
  if (Buffer.byteLength(text, 'utf8') > 10 * 1024 * 1024) {
    throw new AppError('QUERY_LIMIT_EXCEEDED', '导入文件超过 10 MiB 上限。')
  }
  let envelope
  try {
    envelope = JSON.parse(text)
  } catch (error) {
    throw new AppError('INVALID_INPUT', '导入文件不是有效的 JSON。', { cause: error })
  }
  const plaintext = openEnvelope(envelope, passphrase)
  let payload
  try {
    payload = JSON.parse(plaintext)
  } catch (error) {
    throw new AppError('INVALID_INPUT', '导入载荷不是有效的 JSON。', { cause: error })
  }
  if (!isPlainObject(payload) || payload.version !== PAYLOAD_VERSION || !Array.isArray(payload.connections)) {
    throw new AppError('INVALID_INPUT', '导入载荷结构无效或版本不受支持。')
  }
  if (payload.connections.length > LIMITS.maxImportEntries) {
    throw new AppError('QUERY_LIMIT_EXCEEDED', `导入条目超过上限 ${LIMITS.maxImportEntries}。`)
  }

  const existing = store.listConnections()
  const existingIds = new Set(existing.map((item) => item.id))
  const existingFingerprints = new Set(existing.map(connectionFingerprint))
  const accepted = []
  const skipped = []
  const failed = []

  payload.connections.forEach((entry, index) => {
    const label = isPlainObject(entry) && typeof entry.name === 'string' && entry.name ? entry.name : `#${index + 1}`
    if (!isPlainObject(entry)) {
      failed.push({ index, name: label, reason: '条目不是对象' })
      return
    }
    const engine = typeof entry.engine === 'string' ? entry.engine.trim().toLowerCase() : ''
    if (!ENGINES.includes(engine)) {
      skipped.push({ index, name: label, reason: IMPORT_SKIP_REASONS.unsupportedEngine })
      return
    }
    if (typeof entry.id !== 'string' || entry.id === '') {
      failed.push({ index, name: label, reason: '缺少连接 ID' })
      return
    }
    if (existingIds.has(entry.id)) {
      skipped.push({ index, name: label, reason: IMPORT_SKIP_REASONS.duplicateId })
      return
    }
    if (typeof entry.password !== 'string') {
      failed.push({ index, name: label, reason: '缺少口令字段' })
      return
    }
    let parsed
    try {
      parsed = parseConnection(entry, { preserveTimestamps: true })
    } catch (error) {
      failed.push({ index, name: label, reason: error?.message || '配置无效' })
      return
    }
    const fingerprint = connectionFingerprint(parsed.connection)
    if (existingFingerprints.has(fingerprint)) {
      skipped.push({ index, name: label, reason: IMPORT_SKIP_REASONS.duplicateConnection })
      return
    }
    existingIds.add(parsed.connection.id)
    existingFingerprints.add(fingerprint)
    accepted.push({ connection: parsed.connection, password: entry.password })
  })

  const imported = accepted.length > 0 ? store.addConnections(accepted) : []
  return {
    summary: {
      total: payload.connections.length,
      success: imported.length,
      skipped: skipped.length,
      failed: failed.length,
      skippedEntries: skipped,
      failedEntries: failed,
      importedAt: nowIso(),
    },
    imported: imported.map((connection) => redactConnection(connection)),
  }
}