/**
 * Host-side Feishu persistence.
 *
 * Everything lives inside the plugin data directory (0700) next to the
 * database/Git state:
 *   feishu-settings.json   global gate, read-confirmations, CLI path override
 *   feishu-grants.json     per-project document grants (read / write)
 *   feishu-recent.json     recently used documents (titles only, no content)
 *   feishu-docs.json       last known title + revision per document
 *   feishu-rollbacks.json  rollback credentials from successful writes
 *   feishu-artifacts/      NDJSON record dumps and Bitable snapshots
 *
 * No document body is ever stored here: only identifiers, titles and the
 * minimum state needed to honour grants and roll back a write.
 */

import path from 'node:path'

import { LIMITS } from '../constants.js'
import { AppError } from '../errors.js'
import { ensurePrivateDir, nowIso, readJsonFile, writeJsonFileAtomic } from '../utils.js'

export const SETTINGS_DEFAULTS = Object.freeze({
  enabled: true,
  requireReadConfirm: true,
  allowOverwrite: false,
  secureLabelEnabled: false,
  secureLabelMaxLevel: 0,
  labelUnknownPolicy: 'allow',
  cliPath: '',
})

const VERSION = 1

function emptyGrants() {
  return { version: VERSION, projects: {} }
}

export class FeishuStore {
  constructor({ root } = {}) {
    this.root = root
    this.settingsFile = path.join(root, 'feishu-settings.json')
    this.grantsFile = path.join(root, 'feishu-grants.json')
    this.recentFile = path.join(root, 'feishu-recent.json')
    this.docsFile = path.join(root, 'feishu-docs.json')
    this.rollbacksFile = path.join(root, 'feishu-rollbacks.json')
    this.artifactDir = path.join(root, 'feishu-artifacts')
    ensurePrivateDir(this.artifactDir)
  }

  // ---------------------------------------------------------------- settings

  async settings() {
    const file = await readJsonFile(this.settingsFile, { version: VERSION, settings: {}, confirmed: {} })
    return {
      ...SETTINGS_DEFAULTS,
      ...(file.settings && typeof file.settings === 'object' ? file.settings : {}),
    }
  }

  async updateSettings(patch = {}) {
    const file = await readJsonFile(this.settingsFile, { version: VERSION, settings: {}, confirmed: {} })
    const next = { ...SETTINGS_DEFAULTS, ...(file.settings || {}), ...(patch || {}) }
    next.enabled = next.enabled !== false
    next.requireReadConfirm = next.requireReadConfirm !== false
    next.allowOverwrite = next.allowOverwrite === true
    next.secureLabelEnabled = next.secureLabelEnabled === true
    next.secureLabelMaxLevel = Number.isFinite(Number(next.secureLabelMaxLevel)) ? Math.max(0, Math.trunc(Number(next.secureLabelMaxLevel))) : 0
    next.labelUnknownPolicy = next.labelUnknownPolicy === 'deny' ? 'deny' : 'allow'
    await writeJsonFileAtomic(this.settingsFile, { ...file, version: VERSION, settings: next })
    return next
  }

  async isReadConfirmed(projectKey, docKey) {
    const file = await readJsonFile(this.settingsFile, { version: VERSION, settings: {}, confirmed: {} })
    return Boolean(file.confirmed?.[projectKey]?.[docKey])
  }

  async confirmRead(projectKey, docKey) {
    const file = await readJsonFile(this.settingsFile, { version: VERSION, settings: {}, confirmed: {} })
    file.confirmed = file.confirmed && typeof file.confirmed === 'object' ? file.confirmed : {}
    file.confirmed[projectKey] = file.confirmed[projectKey] || {}
    file.confirmed[projectKey][docKey] = nowIso()
    await writeJsonFileAtomic(this.settingsFile, { ...file, version: VERSION })
    return file.confirmed[projectKey][docKey]
  }

  // ------------------------------------------------------------------ grants

  async grantsFileValue() {
    const file = await readJsonFile(this.grantsFile, emptyGrants())
    if (!file.projects || typeof file.projects !== 'object') file.projects = {}
    return { ...emptyGrants(), ...file }
  }

  /** @returns {Promise<Array<{docKey:string, level:string, title:string, type:string, tokenSuffix:string, addedAt:string, updatedAt:string}>>} */
  async listGrants(projectKey) {
    const file = await this.grantsFileValue()
    const entries = file.projects[projectKey]?.entries || {}
    return Object.values(entries)
      .sort((left, right) => String(right.updatedAt || '').localeCompare(String(left.updatedAt || '')))
      .map((entry) => {
        const { token, ...rest } = entry
        return { ...rest, hasToken: Boolean(token) }
      })
  }

  async getGrant(projectKey, docKey) {
    const file = await this.grantsFileValue()
    return file.projects[projectKey]?.entries?.[docKey] ?? null
  }

  async upsertGrant(projectKey, entry) {
    const file = await this.grantsFileValue()
    file.projects[projectKey] = file.projects[projectKey] || { entries: {} }
    file.projects[projectKey].entries = file.projects[projectKey].entries || {}
    const now = nowIso()
    const previous = file.projects[projectKey].entries[entry.docKey] || {}
    file.projects[projectKey].entries[entry.docKey] = {
      docKey: entry.docKey,
      type: entry.type,
      title: entry.title || previous.title || '',
      token: entry.token || previous.token || '',
      tokenSuffix: entry.tokenSuffix || previous.tokenSuffix || '',
      level: entry.level === 'write' ? 'write' : 'read',
      addedAt: previous.addedAt || now,
      updatedAt: now,
    }
    await writeJsonFileAtomic(this.grantsFile, { ...file, version: VERSION })
    return file.projects[projectKey].entries[entry.docKey]
  }

  async removeGrant(projectKey, docKey) {
    const file = await this.grantsFileValue()
    const entries = file.projects[projectKey]?.entries
    if (!entries?.[docKey]) return false
    delete entries[docKey]
    await writeJsonFileAtomic(this.grantsFile, { ...file, version: VERSION })
    return true
  }

  // ------------------------------------------------------------------ recent

  async listRecent(limit = LIMITS.feishuRecentDocsMax) {
    const file = await readJsonFile(this.recentFile, { version: VERSION, items: [] })
    const items = Array.isArray(file.items) ? file.items : []
    return items.slice(0, limit)
  }

  async touchRecent(entry) {
    const file = await readJsonFile(this.recentFile, { version: VERSION, items: [] })
    const items = Array.isArray(file.items) ? file.items.filter((item) => item.docKey !== entry.docKey) : []
    items.unshift({
      docKey: entry.docKey,
      type: entry.type,
      title: entry.title || '',
      tokenSuffix: entry.tokenSuffix || '',
      url: entry.url || '',
      projectKey: entry.projectKey || '',
      lastAt: nowIso(),
    })
    await writeJsonFileAtomic(this.recentFile, { ...file, version: VERSION, items: items.slice(0, LIMITS.feishuRecentDocsMax) })
  }

  // -------------------------------------------------------------- doc metadata

  async docMeta(docKey) {
    const file = await readJsonFile(this.docsFile, { version: VERSION, docs: {} })
    return file.docs?.[docKey] ?? null
  }

  async touchDoc(docKey, patch = {}) {
    const file = await readJsonFile(this.docsFile, { version: VERSION, docs: {} })
    file.docs = file.docs && typeof file.docs === 'object' ? file.docs : {}
    file.docs[docKey] = { ...(file.docs[docKey] || {}), ...patch, docKey, updatedAt: nowIso() }
    await writeJsonFileAtomic(this.docsFile, { ...file, version: VERSION })
    return file.docs[docKey]
  }

  // ---------------------------------------------------------------- rollbacks

  async appendRollback(record) {
    const file = await readJsonFile(this.rollbacksFile, { version: VERSION, records: [] })
    const records = Array.isArray(file.records) ? file.records : []
    records.unshift(record)
    await writeJsonFileAtomic(this.rollbacksFile, { ...file, version: VERSION, records: records.slice(0, LIMITS.feishuRollbackHistory) })
    return record
  }

  async updateRollback(id, patch) {
    const file = await readJsonFile(this.rollbacksFile, { version: VERSION, records: [] })
    const records = Array.isArray(file.records) ? file.records : []
    const index = records.findIndex((item) => item.id === id)
    if (index === -1) {
      throw new AppError('NOT_FOUND', '未找到对应的回滚凭据，可能已被清理。', { status: 404, details: { id } })
    }
    records[index] = { ...records[index], ...patch }
    await writeJsonFileAtomic(this.rollbacksFile, { ...file, version: VERSION, records })
    return records[index]
  }

  async listRollbacks(projectKey, limit = LIMITS.feishuRollbackHistory) {
    const file = await readJsonFile(this.rollbacksFile, { version: VERSION, records: [] })
    const records = Array.isArray(file.records) ? file.records : []
    return records
      .filter((record) => !projectKey || record.projectKey === projectKey)
      .slice(0, limit)
  }

  async getRollback(id) {
    const file = await readJsonFile(this.rollbacksFile, { version: VERSION, records: [] })
    const records = Array.isArray(file.records) ? file.records : []
    return records.find((record) => record.id === id) ?? null
  }
}