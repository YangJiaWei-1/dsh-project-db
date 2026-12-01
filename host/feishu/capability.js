/**
 * lark-cli capability probe.
 *
 * The plugin never talks to the Feishu OpenAPI directly and never touches the
 * user's token: every document operation is delegated to the local lark-cli
 * subprocess, which owns login state and token refresh. This module answers
 * three questions for the panel and the tools:
 *   1. is lark-cli installed, and where?
 *   2. is the current user identity logged in and usable?
 *   3. which of the optional scopes are missing (reported, never auto-granted)?
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { LIMITS } from '../constants.js'
import { AppError, safeErrorMessage } from '../errors.js'
import { runCapture } from '../git/process-runner.js'
import { extractLastJson } from './json.js'

export const INSTALL_HINT =
  '未检测到 lark-cli。请先安装：npm install -g @larksuite/cli，然后运行 lark-cli auth login 用飞书账号登录。安装后可在本面板“飞书文档”页重新检测。'

export const LOGIN_HINT =
  'lark-cli 尚未完成飞书账号登录。请在终端运行 lark-cli auth login（需要可访问飞书云文档的账号）后，回到本面板重新检测。'

const VERSION_PATTERN = /(\d+\.\d+\.\d+)/
const SEARCH_SCOPE = 'search:docs:read'
const DOC_READ_SCOPE = 'docs:document.content:read'

/** Where lark-cli's node entrypoint may live for the current platform. */
export function candidateCommands() {
  const candidates = []
  const npmRoots = []
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA
    if (appData) {
      npmRoots.push(path.join(appData, 'npm'))
      candidates.push({ kind: 'cmd', file: path.join(appData, 'npm', 'lark-cli.cmd') })
    }
    const localAppData = process.env.LOCALAPPDATA
    if (localAppData) npmRoots.push(path.join(localAppData, 'npm'))
  } else {
    npmRoots.push('/usr/local/lib', '/usr/lib', process.env.HOME ? path.join(process.env.HOME, '.npm-global') : '')
    candidates.push({ kind: 'command', command: 'lark-cli' })
  }
  for (const root of npmRoots) {
    if (!root) continue
    candidates.push({
      kind: 'nodescript',
      script: path.join(root, 'node_modules', '@larksuite', 'cli', 'scripts', 'run.js'),
    })
  }
  return candidates.filter((candidate) => (candidate.kind === 'command' ? true : existsSync(candidate.file || candidate.script)))
}

/**
 * Turn a candidate (or a user-supplied path) into a spawn-able target.
 * @returns {{command: string, prefixArgs: string[], label: string, kind: string}|null}
 */
export function resolveTarget(override) {
  if (override) {
    const file = String(override).trim()
    if (!file) return null
    if (!existsSync(file)) return null
    if (/\.(mjs|cjs|js)$/i.test(file)) {
      return { command: process.execPath, prefixArgs: [file], label: file, kind: 'nodescript' }
    }
    if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(file)) {
      return {
        command: process.env.ComSpec || 'cmd.exe',
        prefixArgs: ['/d', '/s', '/c', file],
        label: file,
        kind: 'cmd',
      }
    }
    return { command: file, prefixArgs: [], label: file, kind: 'command' }
  }

  for (const candidate of candidateCommands()) {
    if (candidate.kind === 'nodescript') {
      return { command: process.execPath, prefixArgs: [candidate.script], label: candidate.script, kind: 'nodescript' }
    }
    if (candidate.kind === 'cmd') {
      return {
        command: process.env.ComSpec || 'cmd.exe',
        prefixArgs: ['/d', '/s', '/c', candidate.file],
        label: candidate.file,
        kind: 'cmd',
      }
    }
    return { command: candidate.command, prefixArgs: [], label: candidate.command, kind: 'command' }
  }
  return null
}

function scopeList(user) {
  const raw = typeof user?.scope === 'string' ? user.scope : ''
  return raw.split(/\s+/).filter(Boolean)
}

function parseVersion(text) {
  const match = VERSION_PATTERN.exec(String(text || ''))
  return match ? match[1] : ''
}

export class FeishuCapability {
  constructor({ logger, override = '' } = {}) {
    this.logger = logger
    this.override = override
    this.cache = null
  }

  setOverride(value) {
    const next = typeof value === 'string' ? value.trim() : ''
    if (next !== this.override) {
      this.override = next
      this.cache = null
    }
  }

  /** Cached spawn target; throws FEISHU_CLI_MISSING when nothing is installed. */
  command() {
    const target = this.cache?.target ?? resolveTarget(this.override)
    if (!target) {
      throw new AppError('FEISHU_CLI_MISSING', INSTALL_HINT, {
        details: { installHint: 'npm install -g @larksuite/cli', loginHint: 'lark-cli auth login' },
      })
    }
    return target
  }

  /**
   * Probe once per minute (or when forced) and return a status object.
   * @param {{force?: boolean}} [options]
   */
  async check({ force = false } = {}) {
    const now = Date.now()
    if (!force && this.cache && now - this.cache.at < LIMITS.feishuCapabilityCacheMs) {
      return this.cache.value
    }

    const checkedAt = new Date(now).toISOString()
    const target = resolveTarget(this.override)
    if (!target) {
      const value = {
        available: false,
        checkedAt,
        command: '',
        commandLabel: '',
        commandKind: '',
        version: '',
        auth: { ready: false, identity: 'user', message: INSTALL_HINT, scopes: { count: 0, search: false, docRead: false }, missingScopes: [] },
        features: { search: false, docRead: false },
        message: INSTALL_HINT,
        hint: INSTALL_HINT,
      }
      this.cache = { at: now, value, target: null }
      return value
    }

    const versionRun = await runCapture({
      command: target.command,
      args: [...target.prefixArgs, '--version'],
      timeoutMs: 10_000,
      maxOutputBytes: 16 * 1024,
    })
    const version = parseVersion(`${versionRun.stdout}\n${versionRun.stderr}`)
    if (!version) {
      const detail = safeErrorMessage(versionRun.stderr || versionRun.stdout || 'lark-cli 无法执行')
      const value = {
        available: false,
        checkedAt,
        command: target.command,
        commandLabel: target.label,
        commandKind: target.kind,
        version: '',
        auth: { ready: false, identity: 'user', message: detail, scopes: { count: 0, search: false, docRead: false }, missingScopes: [] },
        features: { search: false, docRead: false },
        message: `lark-cli 无法执行：${detail}`,
        hint: INSTALL_HINT,
        detail,
      }
      this.cache = { at: now, value, target }
      return value
    }

    const authRun = await runCapture({
      command: target.command,
      args: [...target.prefixArgs, 'auth', 'status'],
      timeoutMs: 15_000,
      maxOutputBytes: 512 * 1024,
    })
    const parsed = extractLastJson(authRun.stdout)?.value ?? extractLastJson(authRun.stderr)?.value ?? null
    const payload = parsed && typeof parsed === 'object' ? (parsed.data ?? parsed) : null
    const user = payload?.identities?.user ?? null
    const bot = payload?.identities?.bot ?? null
    const scopes = scopeList(user)
    const missingScopes = []
    if (!scopes.some((scope) => scope.startsWith('search:docs'))) missingScopes.push(SEARCH_SCOPE)
    if (scopes.length > 0 && !scopes.includes(DOC_READ_SCOPE)) missingScopes.push(DOC_READ_SCOPE)

    const ready = Boolean(user && user.available)
    const userName = typeof user?.userName === 'string' ? user.userName : ''
    const openId = typeof user?.openId === 'string' ? user.openId : ''
    const tokenStatus = typeof user?.tokenStatus === 'string' ? user.tokenStatus : user?.status || ''
    const authMessage = ready ? '' : LOGIN_HINT

    const value = {
      available: true,
      checkedAt,
      command: target.command,
      commandLabel: target.label,
      commandKind: target.kind,
      version,
      auth: {
        ready,
        identity: 'user',
        brand: typeof payload?.brand === 'string' ? payload.brand : '',
        userName,
        openId,
        tokenStatus,
        status: typeof user?.status === 'string' ? user.status : '',
        message: authMessage || safeErrorMessage(authRun.stderr || '', '') || '用户身份可用',
        scopes: { count: scopes.length, search: scopes.some((scope) => scope.startsWith('search:docs')), docRead: scopes.includes(DOC_READ_SCOPE) },
        missingScopes,
        bot: bot ? { available: Boolean(bot.available), status: typeof bot.status === 'string' ? bot.status : '' } : null,
      },
      features: {
        search: scopes.length > 0 && scopes.some((scope) => scope.startsWith('search:docs')),
        docRead: scopes.length === 0 || scopes.includes(DOC_READ_SCOPE),
      },
      message: ready
        ? `lark-cli ${version} 就绪（${userName || openId || '用户身份'}）`
        : authMessage,
      hint: ready
        ? missingScopes.includes(SEARCH_SCOPE)
          ? '当前登录缺少 search:docs:read 权限，关键词检索不可用；插件不会自动申请额外权限。'
          : ''
        : LOGIN_HINT,
    }
    this.cache = { at: now, value, target }
    return value
  }

  /** Probe and throw a user-actionable error when unavailable. */
  async requireReady({ force = false } = {}) {
    const state = await this.check({ force })
    if (!state.available) {
      throw new AppError('FEISHU_CLI_MISSING', state.message || INSTALL_HINT, {
        details: { installHint: 'npm install -g @larksuite/cli', loginHint: 'lark-cli auth login', detail: state.detail },
      })
    }
    if (!state.auth.ready) {
      throw new AppError('FEISHU_AUTH_REQUIRED', LOGIN_HINT, {
        details: { loginHint: 'lark-cli auth login', version: state.version, command: state.commandLabel },
      })
    }
    return state
  }
}