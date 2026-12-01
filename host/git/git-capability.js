/**
 * Detect the local git executable. The plugin reuses the user's git and its
 * credential helper / SSH configuration; it never bundles or configures one.
 */

import fs from 'node:fs'
import path from 'node:path'

import { AppError } from '../errors.js'
import { runCapture } from './process-runner.js'

const CACHE_TTL_MS = 60_000

function candidateCommands() {
  if (process.platform !== 'win32') return ['git']
  const candidates = ['git']
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files'
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
  const localAppData = process.env.LOCALAPPDATA || ''
  candidates.push(path.join(programFiles, 'Git', 'cmd', 'git.exe'))
  candidates.push(path.join(programFilesX86, 'Git', 'cmd', 'git.exe'))
  if (localAppData) candidates.push(path.join(localAppData, 'Programs', 'Git', 'cmd', 'git.exe'))
  return candidates
}

function parseVersion(text) {
  const match = /git version ([\w.+-]+)/i.exec(text)
  return match ? match[1] : ''
}

export class GitCapability {
  constructor({ logger } = {}) {
    this.logger = logger
    this.cache = null
    this.cacheAt = 0
    this.command = 'git'
  }

  async check({ force = false } = {}) {
    if (!force && this.cache && Date.now() - this.cacheAt < CACHE_TTL_MS) return this.cache
    const candidates = candidateCommands()
    let lastError = ''
    for (const command of candidates) {
      if (path.isAbsolute(command) && !fs.existsSync(command)) continue
      const result = await runCapture({
        command,
        args: ['--version'],
        timeoutMs: 8_000,
        env: { GIT_TERMINAL_PROMPT: '0' },
      })
      if (result.ok) {
        const version = parseVersion(`${result.stdout}\n${result.stderr}`)
        this.command = command
        this.cache = {
          available: true,
          command,
          version: version || 'unknown',
          message: `已检测到 Git ${version || ''}`.trim(),
          checkedAt: new Date().toISOString(),
        }
        this.cacheAt = Date.now()
        return this.cache
      }
      lastError = (result.stderr || result.stdout || `exit ${result.code}`).trim()
    }
    this.cache = {
      available: false,
      command: '',
      version: '',
      message: '未检测到 Git。请先安装 Git for Windows 并确保 git 在 PATH 中。',
      detail: lastError.slice(0, 500),
      checkedAt: new Date().toISOString(),
    }
    this.cacheAt = Date.now()
    this.logger?.warn?.('[dsh-project-db] git not found: %s', lastError)
    return this.cache
  }

  async require() {
    const state = await this.check()
    if (!state.available) {
      throw new AppError('GIT_MISSING', state.message, { details: { detail: state.detail } })
    }
    return state
  }
}