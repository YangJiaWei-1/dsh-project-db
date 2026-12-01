/**
 * lark-cli subprocess runner.
 *
 * Every Feishu operation goes through here: one process per call, bounded time
 * and output, tolerant envelope parsing, and a single place that turns CLI
 * failures into user-actionable AppErrors. No retries: retrying a write could
 * duplicate the effect, so callers decide what to do next.
 */

import { LIMITS } from '../constants.js'
import { AppError, safeErrorMessage } from '../errors.js'
import { runCapture } from '../git/process-runner.js'
import { extractLastJson } from './json.js'

const STDERR_TAIL = 800

function tail(text, size = STDERR_TAIL) {
  const value = String(text || '').trim()
  return value.length > size ? value.slice(value.length - size) : value
}

/** Map the lark-cli error envelope (or a bare exit) onto a Feishu AppError. */
function errorFromEnvelope(payload, fallbackDetail, durationMs) {
  const error = payload && typeof payload === 'object' ? payload.error : null
  if (error && typeof error === 'object') {
    const type = String(error.type || '')
    const subtype = String(error.subtype || '')
    const code = error.code ?? ''
    const message = String(error.message || '')
    const hint = String(error.hint || '')
    const logId = String(error.log_id || '')
    const details = { type, subtype, code, logId, hint: hint || undefined, durationMs }

    if (type === 'authorization' && /scope/i.test(subtype + message)) {
      const scopes = /missing required scope\(s\):\s*([^\s,)]+)/i.exec(message)?.[1] ?? ''
      return new AppError(
        'FEISHU_SCOPE_MISSING',
        scopes
          ? `当前飞书登录缺少权限：${scopes}。请按需在 lark-cli 登录时申请该权限（插件不会自动申请额外权限）。`
          : `飞书账号权限不足，无法执行该操作。${message}`,
        { details: { ...details, scope: scopes }, status: 403 },
      )
    }
    if (type === 'authentication' || subtype === 'unauthenticated' || subtype === 'token_expired') {
      return new AppError('FEISHU_AUTH_REQUIRED', '飞书登录状态不可用，请重新运行 lark-cli auth login。', {
        details: { ...details, message },
        status: 401,
      })
    }
    if (type === 'authorization') {
      return new AppError('FEISHU_SCOPE_MISSING', `飞书账号无权执行该操作：${message || subtype}`, {
        details: { ...details, message },
        status: 403,
      })
    }
    return new AppError('FEISHU_CLI_FAILED', message || `lark-cli 执行失败（${subtype || type || 'unknown'}）`, {
      details: { ...details, message },
    })
  }

  return new AppError('FEISHU_CLI_FAILED', `lark-cli 执行失败：${fallbackDetail || '未知错误'}`, {
    details: { detail: fallbackDetail, durationMs },
  })
}

export class FeishuRunner {
  constructor({ capability, logger } = {}) {
    this.capability = capability
    this.logger = logger
  }

  /**
   * Run one lark-cli invocation and return the parsed envelope.
   * @param {{args: string[], timeoutMs?: number, allowEmptyData?: boolean, cwd?: string}} options
   * @returns {Promise<{data: unknown, identity: string, raw: unknown, durationMs: number}>}
   */
  async run({ args, timeoutMs = LIMITS.feishuCommandTimeoutMs, allowEmptyData = false, cwd } = {}) {
    const list = Array.isArray(args) ? args.map((item) => String(item)) : []
    if (list.length === 0) {
      throw new AppError('INVALID_INPUT', '未提供 lark-cli 子命令。')
    }
    await this.capability.requireReady()
    const target = this.capability.command()

    const result = await runCapture({
      command: target.command,
      args: [...target.prefixArgs, ...list],
      cwd,
      timeoutMs,
      maxOutputBytes: LIMITS.feishuMaxOutputBytes,
    })

    if (result.timedOut) {
      throw new AppError('FEISHU_TIMEOUT', `飞书接口调用超时（${Math.round(timeoutMs / 1000)} 秒）。请稍后重试或缩小读取范围。`, {
        details: { args: list.slice(0, 8), timeoutMs },
        status: 504,
      })
    }

    const stdoutJson = extractLastJson(result.stdout)
    const stderrJson = extractLastJson(result.stderr)
    const envelope = stdoutJson?.value ?? stderrJson?.value ?? null
    const payload = envelope && typeof envelope === 'object' ? envelope : null

    if (payload && payload.ok === true) {
      const durationMs = result.durationMs
      return {
        data: payload.data ?? null,
        identity: typeof payload.identity === 'string' ? payload.identity : '',
        raw: payload,
        durationMs,
      }
    }

    // Some commands print a bare result object instead of the `{ok,data}` envelope
    // (`auth status`, `base +record-list --format ndjson` manifest). Treat those as
    // data so callers do not have to special-case every command.
    if (payload && typeof payload.ok === 'undefined' && result.code === 0) {
      return {
        data: payload,
        identity: typeof payload.identity === 'string' ? payload.identity : '',
        raw: payload,
        durationMs: result.durationMs,
      }
    }

    if (payload && payload.ok === false) {
      throw errorFromEnvelope(payload, tail(result.stderr || result.stdout), result.durationMs)
    }

    if (result.code !== 0) {
      const detail = tail(result.stderr || result.stdout)
      if (/not logged in|login required|auth login/i.test(detail)) {
        throw new AppError('FEISHU_AUTH_REQUIRED', '飞书登录状态不可用，请重新运行 lark-cli auth login。', {
          details: { detail },
          status: 401,
        })
      }
      throw new AppError('FEISHU_CLI_FAILED', `lark-cli 执行失败：${detail || `退出码 ${result.code}`}`, {
        details: { code: result.code, signal: result.signal, detail },
      })
    }

    if (!payload) {
      throw new AppError('FEISHU_OUTPUT_INVALID', 'lark-cli 输出无法解析为 JSON，可能是版本不兼容或输出被截断。', {
        details: { args: list.slice(0, 8), detail: tail(result.stdout) },
      })
    }

    if (allowEmptyData) {
      return { data: null, identity: typeof payload.identity === 'string' ? payload.identity : '', raw: payload, durationMs: result.durationMs }
    }
    throw new AppError('FEISHU_OUTPUT_INVALID', safeErrorMessage(new Error('lark-cli 返回了空数据。')), {
      details: { args: list.slice(0, 8) },
    })
  }

  /** Convenience wrapper returning `data` directly. */
  async runData(options) {
    const { data } = await this.run(options)
    const normalized = data ?? null
    return normalized
  }
}