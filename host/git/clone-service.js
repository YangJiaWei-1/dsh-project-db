/**
 * Clone orchestration.
 *
 * The renderer only gets sanitized task views; raw URLs never contain
 * credentials (they are rejected upstream). Progress is parsed from git's
 * stderr, cancellation kills the git process, and a failed/cancelled clone is
 * reported with the possibly-leftover directory instead of deleting anything.
 */

import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'

import { ACTIONS, LIMITS } from '../constants.js'
import { AppError } from '../errors.js'
import { nowIso } from '../utils.js'
import { parseRepoUrl, sanitizeUrlForDisplay } from './url.js'
import { resolveCloneTarget } from './path-policy.js'
import { startTrackedProcess } from './process-runner.js'

const TASK_RETENTION_MS = 60 * 60 * 1000
const PROGRESS_PATTERN = /(\d{1,3})%/
const PHASE_PATTERN = /^([A-Za-z][A-Za-z ]+):/

function normalizeBranch(branch) {
  if (branch === undefined || branch === null || branch === '') return ''
  const value = String(branch).trim()
  if (value === '') return ''
  if (value.length > 200) throw new AppError('INVALID_INPUT', '分支名过长。')
  if (/[\s~^:?*[\\\u0000-\u001f]/.test(value) || value.startsWith('-') || value.includes('..') || value.startsWith('/') || value.endsWith('/') || value.endsWith('.lock')) {
    throw new AppError('INVALID_INPUT', '分支名不合法。')
  }
  return value
}

export class CloneService {
  constructor({ audit, gitCapability, logger }) {
    this.audit = audit
    this.git = gitCapability
    this.logger = logger
    this.tasks = new Map()
    this.running = new Set()
    this.disposed = false
  }

  #prune() {
    const cutoff = Date.now() - TASK_RETENTION_MS
    for (const [id, task] of this.tasks) {
      if (task.finishedAtMs && task.finishedAtMs < cutoff && !this.running.has(id)) this.tasks.delete(id)
    }
  }

  #publicTask(task) {
    return {
      id: task.id,
      status: task.status,
      url: task.displayUrl,
      protocol: task.protocol,
      provider: task.provider,
      branch: task.branch,
      parentDir: task.parentDir,
      repoName: task.repoName,
      targetPath: task.targetPath,
      startedAt: task.startedAt,
      finishedAt: task.finishedAt,
      progress: { percent: task.percent, phase: task.phase },
      logTail: task.logTail.slice(),
      residualPath: task.residualPath,
      message: task.message,
      error: task.error,
      durationMs: task.finishedAtMs ? task.finishedAtMs - task.startedAtMs : Date.now() - task.startedAtMs,
    }
  }

  async preview(input) {
    const parsed = parseRepoUrl(input?.url)
    const branch = normalizeBranch(input?.branch)
    const repoName = input?.repoName ? String(input.repoName) : parsed.repoName
    const target = await resolveCloneTarget({ parentDir: input?.parentDir, repoName })
    return {
      url: parsed.displayUrl,
      protocol: parsed.protocol,
      provider: parsed.provider,
      insecure: parsed.insecure,
      branch,
      ...target,
      warnings: [
        parsed.insecure ? '该地址使用非加密协议，凭据与代码可能被窃听。建议改用 HTTPS 或 SSH。' : '',
        target.longPathWarning,
      ].filter(Boolean),
    }
  }

  async start(input, projectContext) {
    this.#prune()
    if (this.disposed) throw new AppError('GIT_MISSING', '插件正在停用，无法启动克隆。')
    const gitState = await this.git.require()
    if (this.running.size >= LIMITS.gitMaxConcurrent) {
      throw new AppError('CLONE_BUSY', `同时最多进行 ${LIMITS.gitMaxConcurrent} 个克隆任务，请等待现有任务结束。`)
    }

    const parsed = parseRepoUrl(input?.url)
    const branch = normalizeBranch(input?.branch)
    const repoName = input?.repoName ? String(input.repoName) : parsed.repoName
    // Re-validate at execution time: the preview may be stale.
    const target = await resolveCloneTarget({ parentDir: input?.parentDir, repoName })

    const id = crypto.randomUUID()
    const startedAt = nowIso()
    const task = {
      id,
      projectKey: projectContext.projectKey,
      projectPath: projectContext.projectPath,
      status: 'running',
      displayUrl: parsed.displayUrl,
      protocol: parsed.protocol,
      provider: parsed.provider,
      branch,
      parentDir: target.parentDir,
      repoName: target.repoName,
      targetPath: target.targetPath,
      startedAt,
      startedAtMs: Date.now(),
      finishedAt: '',
      finishedAtMs: 0,
      percent: 0,
      phase: '准备中',
      logTail: [],
      residualPath: false,
      message: '',
      error: null,
    }
    this.tasks.set(id, task)
    this.running.add(id)

    const args = ['clone', '--progress']
    if (branch) args.push('--branch', branch)
    args.push('--', parsed.url, target.targetPath)

    let handle
    try {
      handle = startTrackedProcess({
        command: gitState.command,
        args,
        cwd: target.parentDir,
        env: {
          GIT_TERMINAL_PROMPT: '0',
          GCM_INTERACTIVE: 'Never',
          GIT_OPTIONAL_LOCKS: '1',
        },
        onStderr: (line) => this.#trackLine(task, line),
        onStdout: (line) => this.#trackLine(task, line),
      })
    } catch (error) {
      this.running.delete(id)
      task.status = 'failed'
      task.finishedAt = nowIso()
      task.finishedAtMs = Date.now()
      task.error = { code: 'GIT_MISSING', message: String(error?.message || error) }
      this.#record(task, 'error', task.error.message)
      throw error
    }
    task.pid = handle.pid
    task.handle = handle

    handle.done
      .then(async (result) => {
        await this.#finish(task, result)
      })
      .catch(async (error) => {
        await this.#finish(task, { code: null, cancelled: false, errorMessage: String(error?.message || error) })
      })

    return this.#publicTask(task)
  }

  #trackLine(task, line) {
    const clean = String(line).replace(/\u001b\[[0-9;]*m/g, '').trimEnd()
    if (!clean) return
    task.logTail.push(clean.slice(0, 500))
    if (task.logTail.length > LIMITS.gitLogTailLines) task.logTail.splice(0, task.logTail.length - LIMITS.gitLogTailLines)
    const percentMatch = PROGRESS_PATTERN.exec(clean)
    if (percentMatch) task.percent = Math.min(100, Number(percentMatch[1]))
    const phaseMatch = PHASE_PATTERN.exec(clean)
    if (phaseMatch) task.phase = phaseMatch[1].trim()
    else if (/Cloning into/i.test(clean)) task.phase = '创建目录'
    else if (/remote:/i.test(clean)) task.phase = '获取远端信息'
  }

  async #finish(task, result) {
    this.running.delete(task.id)
    task.finishedAtMs = Date.now()
    task.finishedAt = nowIso()
    task.percent = result.cancelled ? task.percent : 100

    if (result.cancelled) {
      task.status = 'cancelled'
      task.percent = 0
      task.message = `克隆已取消。目标目录可能残留不完整内容：${task.targetPath}`
      task.residualPath = await this.#exists(task.targetPath)
      this.#record(task, 'cancelled', '用户取消克隆')
      return
    }

    if (result.code === 0 && !result.errorMessage) {
      const ok = await this.#looksLikeRepo(task.targetPath)
      if (ok) {
        task.status = 'succeeded'
        task.message = `克隆完成：${task.targetPath}`
        this.#record(task, 'ok', '')
        return
      }
      task.status = 'failed'
      task.error = { code: 'GIT_CLONE_FAILED', message: 'git 返回成功，但目标目录中没有 .git，克隆可能未完成。' }
      task.residualPath = await this.#exists(task.targetPath)
      this.#record(task, 'error', task.error.message)
      return
    }

    task.status = 'failed'
    const detail = (result.stderr || result.errorMessage || '').trim().split(/\r?\n/).slice(-6).join('\n')
    task.error = {
      code: result.timedOut ? 'GIT_CLONE_FAILED' : 'GIT_CLONE_FAILED',
      message: summarizeGitFailure(detail, result.code),
      detail: detail.slice(0, 2000),
    }
    task.residualPath = await this.#exists(task.targetPath)
    task.message = task.residualPath
      ? `克隆失败，目标目录可能有残留内容：${task.targetPath}（插件不会删除它）`
      : '克隆失败，未创建目标目录。'
    this.#record(task, 'error', task.error.message)
  }

  async #exists(targetPath) {
    try {
      await fs.access(targetPath)
      return true
    } catch {
      return false
    }
  }

  async #looksLikeRepo(targetPath) {
    try {
      const stat = await fs.stat(path.join(targetPath, '.git'))
      return stat.isDirectory() || stat.isFile()
    } catch {
      return false
    }
  }

  #record(task, outcome, reason) {
    try {
      this.audit.record({
        action: ACTIONS.gitCloneStart,
        project: task.projectPath,
        outcome,
        reason,
        durationMs: task.finishedAtMs - task.startedAtMs,
        details: {
          taskId: task.id,
          targetPath: task.targetPath,
          branch: task.branch || '(default)',
          url: sanitizeUrlForDisplay(task.displayUrl),
        },
      })
    } catch {
      // Audit must never break a clone.
    }
  }

  getStatus(taskId, projectKey) {
    this.#prune()
    const task = this.tasks.get(taskId)
    if (!task) throw new AppError('NOT_FOUND', '克隆任务不存在或已过期。')
    if (task.projectKey !== projectKey) throw new AppError('FORBIDDEN', '克隆任务不属于当前项目。')
    return this.#publicTask(task)
  }

  list(projectKey, limit = 10) {
    this.#prune()
    return [...this.tasks.values()]
      .filter((task) => task.projectKey === projectKey)
      .sort((a, b) => b.startedAtMs - a.startedAtMs)
      .slice(0, Math.max(1, Math.min(50, limit)))
      .map((task) => this.#publicTask(task))
  }

  cancel(taskId, projectKey) {
    const task = this.tasks.get(taskId)
    if (!task) throw new AppError('NOT_FOUND', '克隆任务不存在或已过期。')
    if (task.projectKey !== projectKey) throw new AppError('FORBIDDEN', '克隆任务不属于当前项目。')
    if (task.status !== 'running' || !task.handle?.cancel) {
      throw new AppError('INVALID_INPUT', '该任务已经结束，无法取消。')
    }
    task.handle.cancel()
    task.message = '正在取消……'
    try {
      this.audit.record({
        action: ACTIONS.gitCloneCancel,
        project: task.projectPath,
        outcome: 'ok',
        reason: '用户取消克隆',
        durationMs: Date.now() - task.startedAtMs,
        details: { taskId: task.id, targetPath: task.targetPath },
      })
    } catch {
      // ignore audit failures
    }
    return this.#publicTask(task)
  }

  dispose() {
    this.disposed = true
    for (const task of this.tasks.values()) {
      if (task.status === 'running') task.handle?.cancel()
    }
    this.running.clear()
  }
}

function summarizeGitFailure(detail, code) {
  if (/could not read Username|terminal prompts disabled|Authentication failed|Permission denied \(publickey\)/i.test(detail)) {
    return '认证失败：请先在系统 Git 中配置 credential helper（HTTPS）或 SSH Key，或确认当前账号有仓库访问权限。'
  }
  if (/Repository not found|repository .* not found/i.test(detail)) return '仓库不存在，或当前账号无权访问。'
  if (/Could not resolve host|getaddrinfo|network is unreachable/i.test(detail)) return '无法解析或连接主机，请检查网络与地址。'
  if (/destination path .* already exists/i.test(detail)) return '目标目录已存在且非空，未覆盖。'
  if (/Remote branch .* not found/i.test(detail)) return '指定的远端分支不存在。'
  return `git clone 失败（退出码 ${code ?? 'null'}）。`
}