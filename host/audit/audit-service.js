/**
 * Append-only audit log (JSONL).
 *
 * Recorded: timestamp, project, connection id/name, action, outcome, coarse
 * category, rejection reason and duration. Never recorded: passwords, SQL
 * text, SQL parameters, result rows or exported file content.
 */

import fs from 'node:fs'
import path from 'node:path'

import { LIMITS } from '../constants.js'
import { isDeniedCode, safeErrorMessage } from '../errors.js'
import { appendJsonLine, ensurePrivateDir, nowIso, rotateIfLarge } from '../utils.js'

const OUTCOMES = new Set(['ok', 'denied', 'error', 'cancelled'])

export class AuditService {
  constructor({ file, logger }) {
    this.file = file
    this.logger = logger
  }

  /**
   * @param {object} entry
   * @param {string} entry.action
   * @param {string} [entry.project]
   * @param {string} [entry.connectionId]
   * @param {string} [entry.connectionName]
   * @param {'ok'|'denied'|'error'|'cancelled'} entry.outcome
   * @param {string} [entry.reason]
   * @param {string} [entry.category]
   * @param {number} [entry.durationMs]
   * @param {object} [entry.details] non-sensitive small values only
   */
  record(entry) {
    const line = {
      ts: nowIso(),
      action: String(entry.action || 'unknown'),
      outcome: OUTCOMES.has(entry.outcome) ? entry.outcome : 'error',
      ...(entry.project ? { project: entry.project } : {}),
      ...(entry.connectionId ? { connectionId: entry.connectionId } : {}),
      ...(entry.connectionName ? { connectionName: entry.connectionName } : {}),
      ...(entry.category ? { category: entry.category } : {}),
      ...(entry.reason ? { reason: safeErrorMessage(entry.reason) } : {}),
      ...(typeof entry.durationMs === 'number' ? { durationMs: Math.round(entry.durationMs) } : {}),
      ...(entry.details && typeof entry.details === 'object' ? { details: entry.details } : {}),
    }
    try {
      ensurePrivateDir(path.dirname(this.file))
      appendJsonLine(this.file, line)
      rotateIfLarge(this.file, LIMITS.maxAuditBytes)
    } catch (error) {
      // Auditing must never break the user operation; surface it to the host log.
      this.logger?.warn?.(`[dsh-project-db] audit write failed: ${safeErrorMessage(error)}`)
    }
    return line
  }

  /** Convenience: run an operation and record one audit line with duration. */
  async track(base, operation) {
    const startedAt = Date.now()
    try {
      const result = await operation()
      this.record({ ...base, outcome: 'ok', durationMs: Date.now() - startedAt })
      return result
    } catch (error) {
      const denied = isDeniedCode(error?.code) || error?.status === 401 || error?.status === 403
      const outcome = denied ? 'denied' : 'error'
      this.record({
        ...base,
        outcome,
        category: error?.category,
        reason: error?.message,
        durationMs: Date.now() - startedAt,
      })
      throw error
    }
  }

  /**
   * Read the most recent audit lines (newest first) and optionally filter by
   * action prefix, e.g. `feishu.` for the Feishu panel.
   * @param {{limit?:number, prefix?:string, project?:string}} options
   */
  readRecent({ limit = 50, prefix = '', project = '' } = {}) {
    const capped = Math.min(Math.max(1, Number(limit) || 50), LIMITS.feishuAuditListMax || 100)
    const sources = [this.file, `${this.file}.1`]
    const entries = []
    for (const file of sources) {
      let text = ''
      try {
        text = fs.readFileSync(file, 'utf8')
      } catch {
        continue
      }
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed) continue
        let entry
        try {
          entry = JSON.parse(trimmed)
        } catch {
          continue
        }
        if (prefix && !String(entry?.action || '').startsWith(prefix)) continue
        if (project && entry?.project !== project) continue
        entries.push(entry)
      }
      if (entries.length >= capped) break
    }
    entries.sort((left, right) => String(right.ts || '').localeCompare(String(left.ts || '')))
    return entries.slice(0, capped)
  }
}