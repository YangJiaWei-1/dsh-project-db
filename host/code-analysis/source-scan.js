/**
 * Cheap, read-only inspection of a code folder.
 *
 * The scan is deliberately bounded: it feeds a UI summary and the prompt, not a
 * full repository index. It never follows symlinks, never reads file contents
 * (only names/sizes) and stops on a file, depth or wall-clock budget.
 */

import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'

import { LIMITS } from '../constants.js'
import { AppError } from '../errors.js'

export const EXCLUDED_DIRS = Object.freeze([
  '.git',
  '.svn',
  '.hg',
  '.idea',
  '.vscode',
  '.vs',
  '.cache',
  '.gradle',
  '.mvn',
  'node_modules',
  'bower_components',
  'vendor',
  'dist',
  'build',
  'out',
  'target',
  'bin',
  'obj',
  'coverage',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.turbo',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  'venv',
  '.venv',
  'env',
])

const EXCLUDED = new Set(EXCLUDED_DIRS)
const REQUIREMENT_EXTENSIONS = new Set(['.md', '.txt', '.docx', '.pdf'])

const LANGUAGE_BY_EXT = Object.freeze({
  '.java': 'Java',
  '.kt': 'Kotlin',
  '.xml': 'XML',
  '.js': 'JavaScript',
  '.mjs': 'JavaScript',
  '.cjs': 'JavaScript',
  '.ts': 'TypeScript',
  '.tsx': 'TypeScript',
  '.jsx': 'JavaScript',
  '.vue': 'Vue',
  '.py': 'Python',
  '.go': 'Go',
  '.cs': 'C#',
  '.php': 'PHP',
  '.rb': 'Ruby',
  '.rs': 'Rust',
  '.sql': 'SQL',
  '.yml': 'YAML',
  '.yaml': 'YAML',
  '.json': 'JSON',
  '.md': 'Markdown',
  '.html': 'HTML',
  '.css': 'CSS',
  '.scss': 'SCSS',
  '.sh': 'Shell',
})

export function languageOf(name) {
  return LANGUAGE_BY_EXT[path.extname(name).toLowerCase()] || '其他'
}

/**
 * @param {string} root absolute code root
 * @param {{ maxFiles?: number, maxMs?: number, maxDepth?: number, now?: () => number }} options
 */
export async function scanCodeFolder(root, options = {}) {
  const maxFiles = options.maxFiles ?? LIMITS.codeAnalysisScanMaxFiles
  const maxMs = options.maxMs ?? LIMITS.codeAnalysisScanMaxMs
  const maxDepth = options.maxDepth ?? LIMITS.codeAnalysisScanMaxDepth
  const now = options.now ?? (() => Date.now())
  const startedAt = now()
  const warnings = []
  const languages = new Map()
  const skipped = { dirs: 0, files: 0, symlinks: 0, depth: 0 }
  let files = 0
  let bytes = 0
  let capped = false
  let timedOut = false

  const stack = [{ dir: root, depth: 0 }]
  while (stack.length) {
    if (now() - startedAt > maxMs) {
      timedOut = true
      break
    }
    const current = stack.pop()
    let entries
    try {
      entries = await fs.readdir(current.dir, { withFileTypes: true })
    } catch {
      skipped.dirs += 1
      continue
    }
    for (const entry of entries) {
      if (files >= maxFiles) {
        capped = true
        break
      }
      if (now() - startedAt > maxMs) {
        timedOut = true
        break
      }
      const name = entry.name
      if (entry.isSymbolicLink()) {
        skipped.symlinks += 1
        continue
      }
      if (entry.isDirectory()) {
        if (name.startsWith('.') || EXCLUDED.has(name)) {
          skipped.dirs += 1
          continue
        }
        if (current.depth === 0 && name === '代码分析') {
          skipped.dirs += 1
          continue
        }
        if (current.depth + 1 > maxDepth) {
          skipped.depth += 1
          continue
        }
        stack.push({ dir: path.join(current.dir, name), depth: current.depth + 1 })
        continue
      }
      if (!entry.isFile()) {
        skipped.files += 1
        continue
      }
      let stat
      try {
        stat = await fs.lstat(path.join(current.dir, name))
      } catch {
        skipped.files += 1
        continue
      }
      if (stat.isSymbolicLink() || !stat.isFile()) {
        skipped.symlinks += 1
        continue
      }
      files += 1
      bytes += stat.size
      const language = languageOf(name)
      languages.set(language, (languages.get(language) || 0) + 1)
    }
    if (capped || timedOut) break
  }

  if (capped) {
    warnings.push({
      code: 'SCAN_FILE_CAP',
      level: 'warn',
      message: `文件数超过 ${maxFiles}，扫描结果已截断。`,
      dir: null,
      file: null,
    })
  }
  if (timedOut) {
    warnings.push({
      code: 'SCAN_TIME_CAP',
      level: 'warn',
      message: `扫描超过 ${maxMs} ms，结果可能不完整。`,
      dir: null,
      file: null,
    })
  }
  if (skipped.depth) {
    warnings.push({
      code: 'SCAN_DEPTH_CAP',
      level: 'warn',
      message: `目录层级超过 ${maxDepth}，较深层级已跳过。`,
      dir: null,
      file: null,
    })
  }

  return {
    files,
    bytes,
    capped,
    timedOut,
    elapsedMs: now() - startedAt,
    languages: [...languages.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((left, right) => right.count - left.count)
      .slice(0, 12),
    skipped,
    warnings,
  }
}

export async function inspectRequirementFile(abs, options = {}) {
  let stat
  try {
    stat = await fs.lstat(abs)
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new AppError('REQUIREMENT_FILE_INVALID', '需求文件不存在。', { details: { reason: 'not-found' } })
    }
    throw error
  }
  if (stat.isSymbolicLink()) {
    throw new AppError('REQUIREMENT_FILE_INVALID', '需求文件不能是符号链接。', { details: { reason: 'symlink' } })
  }
  if (!stat.isFile()) {
    throw new AppError('REQUIREMENT_FILE_INVALID', '需求文件不是普通文件。', { details: { reason: 'not-file' } })
  }
  const name = path.basename(abs)
  const ext = path.extname(name).toLowerCase()
  if (ext === '.doc') {
    throw new AppError('REQUIREMENT_FILE_INVALID', '请把 .doc 另存为 .docx 或 .md 后再分析。', {
      details: { reason: 'legacy-doc' },
    })
  }
  if (!REQUIREMENT_EXTENSIONS.has(ext)) {
    throw new AppError('REQUIREMENT_FILE_INVALID', '需求文件只支持 .md/.txt/.docx/.pdf。', {
      details: { reason: 'extension', ext },
    })
  }
  if (stat.size === 0) {
    throw new AppError('REQUIREMENT_FILE_INVALID', '需求文件是空文件。', { details: { reason: 'empty' } })
  }
  const maxBytes = options.maxBytes ?? LIMITS.codeAnalysisMaxRequirementBytes
  if (stat.size > maxBytes) {
    throw new AppError('REQUIREMENT_TOO_LARGE', `需求文件超过 ${Math.floor(maxBytes / (1024 * 1024))} MiB 上限。`, {
      details: { bytes: stat.size, maxBytes },
    })
  }
  return { name, ext, bytes: stat.size, mtime: stat.mtime.toISOString() }
}

function runProcess(command, args, { cwd, timeoutMs, maxBytes }) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(command, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      resolve({ ok: false, stdout: '', stderr: String(error?.message || error), timedOut: false })
      return
    }
    const chunks = []
    let size = 0
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
    }, timeoutMs)
    child.stdout.on('data', (chunk) => {
      if (size >= maxBytes) return
      const remaining = maxBytes - size
      const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk
      chunks.push(slice)
      size += slice.length
    })
    child.stderr.resume()
    child.on('error', (error) => {
      clearTimeout(timer)
      resolve({ ok: false, stdout: Buffer.concat(chunks).toString('utf8'), stderr: String(error?.message || error), timedOut })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ ok: code === 0, code, stdout: Buffer.concat(chunks).toString('utf8'), stderr: '', timedOut })
    })
  })
}

export async function gitBaseline(root, options = {}) {
  const timeoutMs = options.timeoutMs ?? LIMITS.codeAnalysisGitTimeoutMs
  const maxBytes = options.maxBytes ?? LIMITS.codeAnalysisGitMaxBytes
  const runGit = options.runGit ?? ((args, cwd) => runProcess('git', args, { cwd, timeoutMs, maxBytes }))
  const warnings = []
  try {
    const inside = await runGit(['rev-parse', '--is-inside-work-tree'], root)
    if (!inside.ok || inside.stdout.trim() !== 'true') {
      return { git: false, head: null, branch: null, dirty: false, warnings }
    }
    const headResult = await runGit(['rev-parse', '--short', 'HEAD'], root)
    const branchResult = await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], root)
    const statusResult = await runGit(['status', '--porcelain', '--untracked-files=no'], root)
    const head = headResult.ok ? headResult.stdout.trim() || null : null
    const branch = branchResult.ok ? branchResult.stdout.trim() || null : null
    const dirty = statusResult.ok ? statusResult.stdout.trim().length > 0 : false
    if (!head) {
      warnings.push({
        code: 'GIT_NO_HEAD',
        level: 'warn',
        message: '代码目录是 Git 仓库，但没有可用的 HEAD（可能是空仓库）。',
        dir: null,
        file: null,
      })
    }
    return { git: true, head, branch, dirty, warnings }
  } catch {
    return { git: false, head: null, branch: null, dirty: false, warnings }
  }
}