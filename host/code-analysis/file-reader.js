/**
 * Read-only access to source files inside the current project.
 *
 * This is the only place that hands file *contents* to the model, so it is
 * deliberately strict: the path must stay inside the project root, may not
 * walk through symlinks/junctions, may not sit inside an excluded dependency
 * directory, must be a regular file, and the payload is capped by bytes and
 * rejected when it looks binary. Nothing here writes, creates or deletes.
 */

import fs from 'node:fs/promises'
import path from 'node:path'

import { LIMITS } from '../constants.js'
import { AppError } from '../errors.js'
import { EXCLUDED_DIRS, languageOf } from './source-scan.js'
import { assertNoSymlink, normalizeRelPath, toPosix } from './safe-path.js'

const EXCLUDED = new Set(EXCLUDED_DIRS)
const BINARY_PROBE_BYTES = 8192
const OUTPUT_DIR_NAME = '代码分析'

function projectRootOf(projectPath) {
  const raw = typeof projectPath === 'string' ? projectPath.trim() : ''
  if (!raw) throw new AppError('NO_PROJECT_CONTEXT', '当前会话没有可用的项目目录。')
  return fs.realpath(raw).catch(() => {
    throw new AppError('NO_PROJECT_CONTEXT', '当前会话没有可用的项目目录。')
  })
}

function excludedSegment(relPath) {
  return relPath.split('/').some((segment) => EXCLUDED.has(segment))
}

function joinRel(parent, name) {
  return parent ? `${parent}/${name}` : name
}

/**
 * Bounded, read-only directory listing (no file contents).
 *
 * @param {object} params
 * @param {string} params.projectPath
 * @param {string} [params.relPath] project-relative directory ('' = project root)
 * @param {number} [params.depth] how many levels below relPath to walk (0 = one level)
 * @param {number} [params.maxEntries]
 * @returns {Promise<{path: string, depth: number, entries: Array<object>, truncated: boolean,
 *   dirs: number, files: number, elapsedMs: number}>}
 */
export async function listProjectTree({ projectPath, relPath, depth, maxEntries } = {}) {
  const startedAt = Date.now()
  const root = await projectRootOf(projectPath)
  const rel = normalizeRelPath(relPath, { allowEmpty: true, maxLength: 400 })
  if (excludedSegment(rel)) {
    throw new AppError('PATH_ESCAPE', '该路径在依赖或产物目录里，已拒绝列出。', { details: { path: rel } })
  }
  const walked = await assertNoSymlink(root, rel, { allowEmpty: true })
  const baseAbs = walked.realPath

  let baseStat
  try {
    baseStat = await fs.lstat(baseAbs)
  } catch {
    throw new AppError('NOT_FOUND', '目录不存在。', { details: { path: rel } })
  }
  if (baseStat.isSymbolicLink() || !baseStat.isDirectory()) {
    throw new AppError('CODE_FOLDER_NOT_DIR', '该路径不是文件夹。', { details: { path: rel } })
  }

  const levels = Number.isFinite(depth) ? Math.max(0, Math.min(Math.floor(depth), 4)) : 2
  const cap = Number.isFinite(maxEntries)
    ? Math.max(1, Math.min(Math.floor(maxEntries), 1000))
    : LIMITS.codeAnalysisBrowseEntries

  const entries = []
  let truncated = false
  let dirs = 0
  let files = 0
  const queue = [{ abs: baseAbs, rel, level: 0 }]

  while (queue.length > 0) {
    const current = queue.shift()
    let dirents
    try {
      dirents = await fs.readdir(current.abs, { withFileTypes: true })
    } catch {
      continue
    }
    const sorted = dirents
      .filter((entry) => !entry.isSymbolicLink() && !entry.name.startsWith('.'))
      .filter((entry) => !(entry.isDirectory() && (EXCLUDED.has(entry.name) || entry.name === OUTPUT_DIR_NAME)))
      .sort((left, right) => {
        if (left.isDirectory() !== right.isDirectory()) return left.isDirectory() ? -1 : 1
        return left.name.localeCompare(right.name, 'zh-Hans-CN', { numeric: true })
      })

    for (const entry of sorted) {
      if (entries.length >= cap) {
        truncated = true
        break
      }
      const entryRel = joinRel(current.rel, entry.name)
      if (entry.isDirectory()) {
        dirs += 1
        entries.push({ path: entryRel, kind: 'dir', level: current.level })
        if (current.level + 1 < levels) {
          queue.push({ abs: path.join(current.abs, entry.name), rel: entryRel, level: current.level + 1 })
        }
        continue
      }
      if (!entry.isFile()) continue
      files += 1
      let bytes = null
      try {
        bytes = (await fs.lstat(path.join(current.abs, entry.name))).size
      } catch {
        bytes = null
      }
      entries.push({
        path: entryRel,
        kind: 'file',
        level: current.level,
        bytes,
        language: languageOf(entry.name),
      })
    }
    if (entries.length >= cap) {
      truncated = true
      break
    }
  }

  return { path: rel, depth: levels, entries, truncated, dirs, files, elapsedMs: Date.now() - startedAt }
}

/**
 * @param {object} params
 * @param {string} params.projectPath trusted project directory
 * @param {string} params.relPath project-relative file path
 * @param {number} [params.maxBytes]
 * @returns {Promise<{path: string, bytes: number, readBytes: number, truncated: boolean,
 *   language: string, lines: number, mtime: string, text: string}>}
 */
export async function readProjectTextFile({ projectPath, relPath, maxBytes } = {}) {
  const root = await projectRootOf(projectPath)
  const rel = normalizeRelPath(relPath, { maxLength: 400 })
  if (rel === '') throw new AppError('INVALID_INPUT', '请提供文件路径。')
  if (excludedSegment(rel)) {
    throw new AppError('PATH_ESCAPE', '该路径在依赖或产物目录里，已拒绝读取。', { details: { path: rel } })
  }

  const walked = await assertNoSymlink(root, rel)
  const abs = walked.realPath

  let stat
  try {
    stat = await fs.lstat(abs)
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new AppError('NOT_FOUND', '文件不存在。', { details: { path: rel } })
    }
    throw error
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new AppError('PATH_ESCAPE', '该路径不是普通文件。', { details: { path: rel } })
  }

  const hardMax = LIMITS.codeReadHardMaxBytes
  const wanted = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.floor(maxBytes) : LIMITS.codeReadMaxBytes
  const cap = Math.min(wanted, hardMax)
  if (stat.size > hardMax * 4) {
    throw new AppError('ANALYSIS_LIMIT_EXCEEDED', `文件过大（${stat.size} 字节），请改用「代码分析」标签页处理。`, {
      details: { path: rel, bytes: stat.size, maxBytes: cap },
    })
  }

  const handle = await fs.open(abs, 'r')
  let buffer
  try {
    const length = Math.min(stat.size, cap)
    buffer = Buffer.alloc(length)
    if (length > 0) await handle.read(buffer, 0, length, 0)
  } finally {
    await handle.close()
  }

  const probe = buffer.subarray(0, Math.min(buffer.length, BINARY_PROBE_BYTES))
  if (probe.includes(0)) {
    throw new AppError('UNSUPPORTED', '这是二进制文件，助手只能读文本源码。', { details: { path: rel } })
  }

  let text = buffer.toString('utf8')
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  const truncated = stat.size > buffer.length

  return {
    path: toPosix(rel),
    bytes: stat.size,
    readBytes: buffer.length,
    truncated,
    language: languageOf(path.posix.basename(rel)),
    lines: text === '' ? 0 : text.split('\n').length,
    mtime: stat.mtime.toISOString(),
    text,
  }
}
