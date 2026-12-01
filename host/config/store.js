/**
 * Durable configuration store.
 *
 * Files (all under the host data directory, directory 0700 / files 0600):
 *   connections.json  - public connection metadata (no passwords)
 *   secrets.json      - AES-GCM sealed passwords
 *   secrets.key       - 32-byte key (0600, never leaves the host)
 *   grants.json       - project-level read-only grants
 *   query-history.json- per-project SQL console history (SQL text, capped)
 *
 * Writes are synchronous and atomic per file. The store deliberately re-reads
 * files on every call so external inspection/repair is reflected immediately
 * and a crashed partial write cannot poison an in-memory cache.
 */

import path from 'node:path'

import { LIMITS } from '../constants.js'
import { AppError } from '../errors.js'
import {
  ensurePrivateDir,
  hashProjectKey,
  nowIso,
  readJsonFile,
  writeJsonFileAtomic,
} from '../utils.js'
import { SecretBox } from './secrets-box.js'

const VERSION = 1

export class ConfigStore {
  constructor({ root }) {
    if (typeof root !== 'string' || root === '') throw new AppError('INTERNAL', '数据目录未配置。')
    this.root = path.resolve(root)
    this.connectionsFile = path.join(this.root, 'connections.json')
    this.secretsFile = path.join(this.root, 'secrets.json')
    this.grantsFile = path.join(this.root, 'grants.json')
    this.historyFile = path.join(this.root, 'query-history.json')
    this.auditFile = path.join(this.root, 'audit.jsonl')
    this.secretBox = new SecretBox({ keyFile: path.join(this.root, 'secrets.key') })
    ensurePrivateDir(this.root)
  }

  /* ------------------------------------------------------------------ *
   * Connections
   * ------------------------------------------------------------------ */

  #readConnections() {
    const data = readJsonFile(this.connectionsFile, { version: VERSION, connections: [] })
    if (!data || !Array.isArray(data.connections)) {
      throw new AppError('DATA_CORRUPT', 'connections.json 结构无效。')
    }
    return data.connections
  }

  #writeConnections(connections) {
    writeJsonFileAtomic(this.connectionsFile, { version: VERSION, connections })
  }

  listConnections() {
    return this.#readConnections()
  }

  getConnection(id) {
    if (typeof id !== 'string') return undefined
    return this.#readConnections().find((item) => item.id === id)
  }

  addConnection(connection, password) {
    const list = this.#readConnections()
    if (list.some((item) => item.id === connection.id)) {
      throw new AppError('CONFLICT', '连接 ID 已存在。')
    }
    const now = nowIso()
    const record = { ...connection, createdAt: now, updatedAt: now }
    const secrets = this.#readSecrets()
    if (typeof password === 'string') secrets.entries[record.id] = this.secretBox.seal(password)
    this.#writeConnections([...list, record])
    this.#writeSecrets(secrets)
    return record
  }

  /** Insert many records with a single write of each file (used by import). */
  addConnections(records) {
    const list = this.#readConnections()
    const secrets = this.#readSecrets()
    const now = nowIso()
    const created = []
    for (const record of records) {
      if (list.some((item) => item.id === record.connection.id)) {
        throw new AppError('CONFLICT', '连接 ID 已存在。')
      }
      const stored = { ...record.connection, createdAt: record.connection.createdAt || now, updatedAt: record.connection.updatedAt || now }
      list.push(stored)
      if (typeof record.password === 'string') {
        secrets.entries[stored.id] = this.secretBox.seal(record.password)
      }
      created.push(stored)
    }
    this.#writeConnections(list)
    this.#writeSecrets(secrets)
    return created
  }

  /**
   * Replace public metadata. `password` undefined keeps the existing secret;
   * a string (including '') replaces it.
   */
  updateConnection(connection, { password } = {}) {
    const list = this.#readConnections()
    const index = list.findIndex((item) => item.id === connection.id)
    if (index < 0) throw new AppError('NOT_FOUND', '连接不存在。')
    const previous = list[index]
    const updated = {
      ...connection,
      createdAt: previous.createdAt || nowIso(),
      updatedAt: nowIso(),
    }
    list[index] = updated
    this.#writeConnections(list)
    if (typeof password === 'string') {
      const secrets = this.#readSecrets()
      secrets.entries[updated.id] = this.secretBox.seal(password)
      this.#writeSecrets(secrets)
    }
    return updated
  }

  deleteConnection(id) {
    const list = this.#readConnections()
    const existing = list.find((item) => item.id === id)
    if (!existing) return false
    this.#writeConnections(list.filter((item) => item.id !== id))
    const secrets = this.#readSecrets()
    if (secrets.entries[id]) {
      delete secrets.entries[id]
      this.#writeSecrets(secrets)
    }
    const grants = this.#readGrants()
    if (grants.entries[id]) {
      delete grants.entries[id]
      this.#writeGrants(grants)
    }
    return true
  }

  /* ------------------------------------------------------------------ *
   * Secrets
   * ------------------------------------------------------------------ */

  #readSecrets() {
    const data = readJsonFile(this.secretsFile, { version: VERSION, entries: {} })
    if (!data || typeof data.entries !== 'object' || data.entries === null) {
      throw new AppError('DATA_CORRUPT', 'secrets.json 结构无效。')
    }
    return data
  }

  #writeSecrets(data) {
    writeJsonFileAtomic(this.secretsFile, { version: VERSION, entries: data.entries })
  }

  hasPassword(id) {
    const secrets = this.#readSecrets()
    return Boolean(secrets.entries[id])
  }

  getPassword(id) {
    const secrets = this.#readSecrets()
    const entry = secrets.entries[id]
    if (!entry) {
      throw new AppError('INVALID_CONFIG', '该连接没有保存的密码，请编辑连接重新填写。', {
        details: { connectionId: id },
      })
    }
    return this.secretBox.open(entry)
  }

  /* ------------------------------------------------------------------ *
   * Project grants
   * ------------------------------------------------------------------ */

  #readGrants() {
    const data = readJsonFile(this.grantsFile, { version: VERSION, entries: {} })
    if (!data || typeof data.entries !== 'object' || data.entries === null) {
      throw new AppError('DATA_CORRUPT', 'grants.json 结构无效。')
    }
    return data
  }

  #writeGrants(data) {
    writeJsonFileAtomic(this.grantsFile, { version: VERSION, entries: data.entries })
  }

  listGrants() {
    return this.#readGrants().entries
  }

  isGranted(connectionId, projectKey) {
    if (!connectionId || !projectKey) return false
    const entry = this.#readGrants().entries[connectionId]
    return Boolean(entry && Array.isArray(entry.projects) && entry.projects.includes(projectKey))
  }

  grant(connectionId, projectKey) {
    if (!this.getConnection(connectionId)) throw new AppError('NOT_FOUND', '连接不存在。')
    const grants = this.#readGrants()
    const entry = grants.entries[connectionId] || { projects: [], updatedAt: nowIso() }
    if (!entry.projects.includes(projectKey)) entry.projects.push(projectKey)
    entry.updatedAt = nowIso()
    grants.entries[connectionId] = entry
    this.#writeGrants(grants)
    return entry
  }

  revoke(connectionId, projectKey) {
    const grants = this.#readGrants()
    const entry = grants.entries[connectionId]
    if (!entry) return false
    const next = entry.projects.filter((item) => item !== projectKey)
    if (next.length === entry.projects.length) return false
    if (next.length === 0) delete grants.entries[connectionId]
    else grants.entries[connectionId] = { projects: next, updatedAt: nowIso() }
    this.#writeGrants(grants)
    return true
  }

  /* ------------------------------------------------------------------ *
   * SQL console history (per project, never used for audit)
   * ------------------------------------------------------------------ */

  #readHistory() {
    const data = readJsonFile(this.historyFile, { version: VERSION, projects: {} })
    if (!data || typeof data.projects !== 'object' || data.projects === null) {
      throw new AppError('DATA_CORRUPT', 'query-history.json 结构无效。')
    }
    return data
  }

  listHistory(projectKey, limit = LIMITS.maxHistoryEntries) {
    if (!projectKey) return []
    const data = this.#readHistory()
    const list = data.projects[hashProjectKey(projectKey)]
    if (!Array.isArray(list)) return []
    return list.slice(0, Math.min(limit, LIMITS.maxHistoryEntries))
  }

  appendHistory(projectKey, entry) {
    if (!projectKey) return
    const data = this.#readHistory()
    const key = hashProjectKey(projectKey)
    const list = Array.isArray(data.projects[key]) ? data.projects[key] : []
    list.unshift(entry)
    data.projects[key] = list.slice(0, LIMITS.maxHistoryEntries)
    writeJsonFileAtomic(this.historyFile, { version: VERSION, projects: data.projects })
  }

  clearHistory(projectKey) {
    if (!projectKey) return
    const data = this.#readHistory()
    delete data.projects[hashProjectKey(projectKey)]
    writeJsonFileAtomic(this.historyFile, { version: VERSION, projects: data.projects })
  }
}