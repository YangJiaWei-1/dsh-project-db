/**
 * Plumbing shared by every model tool.
 *
 * All tools return the same envelope to the host — `{ text, isError }` where
 * `text` is pretty-printed JSON — clip oversized output and record a refusal
 * in the audit log. Keeping it here means a fix (say, a different clipping
 * notice) lands once instead of once per tool group.
 */

import { isDeniedCode, publicError } from '../errors.js'

/** Default cap on the JSON text handed back to the model. */
const DEFAULT_TOOL_TEXT_LIMIT = 120_000
const DEFAULT_CLIP_HINT = '输出过大，已截断；请缩小范围，或用面板查看完整结果'

export function sessionIdOf(exec) {
  return exec?.agent?.session?.id || exec?.session?.id || ''
}

/**
 * Build the `ok`/`fail` pair for one tool group.
 *
 * @param {object} [options]
 * @param {number} [options.limit] text cap; `0` disables clipping
 * @param {string} [options.hint] text inside the closing parenthesis
 */
export function createToolResult({ limit = DEFAULT_TOOL_TEXT_LIMIT, hint = DEFAULT_CLIP_HINT } = {}) {
  const render = (payload) => {
    const text = JSON.stringify(payload, null, 2)
    if (limit <= 0 || text.length <= limit) return text
    return `${text.slice(0, limit)}\n…（${hint}）`
  }
  return {
    ok: (payload) => ({ text: render({ ok: true, ...payload }), isError: false }),
    fail: (error) => ({ text: render({ ok: false, error: publicError(error) }), isError: true }),
  }
}

/**
 * Record a failed tool call. Only refusals are logged by default; a tool that
 * wants every failure in the log (git clone) passes `deniedOnly: false`.
 *
 * Audit failures never change the tool result.
 */
export function auditToolFailure(services, error, { action, project = '', connectionId, deniedOnly = true } = {}) {
  try {
    const payload = publicError(error)
    if (deniedOnly && !isDeniedCode(payload.code)) return
    services.audit.record({
      action,
      project,
      connectionId: connectionId || undefined,
      outcome: deniedOnly ? 'denied' : 'error',
      category: payload.category,
      reason: payload.message,
      details: { source: 'tool' },
    })
  } catch {
    // auditing must never change the tool result
  }
}
