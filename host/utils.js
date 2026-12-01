/**
 * Small, dependency-free helpers: paths, JSON persistence, hashing and text.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

import { AppError } from './errors.js'

export function nowIso() {
  return new Date().toISOString()
}

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Normalize a project directory into a stable, case-insensitive key. */
export function normalizeProjectKey(cwd) {
  if (typeof cwd !== 'string' || cwd.trim() === '') return ''
  const resolved = path.resolve(cwd)
  const forward = resolved.split(path.sep).join('/')
  return process.platform === 'win32' ? forward.toLowerCase() : forward
}

/** Short non-reversible fingerprint used in audit lines instead of raw paths. */
export function hashProjectKey(projectKey) {
  if (!projectKey) return ''
  return crypto.createHash('sha256').update(projectKey).digest('hex').slice(0, 16)
}

export function randomId() {
  return crypto.randomUUID()
}

export function sha256(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex')
}

export function ensurePrivateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    fs.chmodSync(dir, 0o700)
  } catch {
    // Windows ignores POSIX modes; the ACL remains the effective boundary.
  }
  return dir
}

export function readJsonFile(file, fallback) {
  let raw
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT') return fallback
    throw new AppError('DATA_CORRUPT', `无法读取数据文件 ${path.basename(file)}。`, { cause: error })
  }
  if (raw.trim() === '') return fallback
  try {
    return JSON.parse(raw)
  } catch (error) {
    throw new AppError(
      'DATA_CORRUPT',
      `数据文件 ${path.basename(file)} 不是有效的 JSON，已保留原文件；请检查或恢复该文件。`,
      { cause: error },
    )
  }
}

/** Write JSON through a temp file in the same directory, then rename. */
export function writeJsonFileAtomic(file, value, mode = 0o600) {
  const dir = path.dirname(file)
  ensurePrivateDir(dir)
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`)
  const text = `${JSON.stringify(value, null, 2)}\n`
  fs.writeFileSync(tmp, text, { encoding: 'utf8', mode })
  try {
    fs.chmodSync(tmp, mode)
  } catch {
    // ignore
  }
  fs.renameSync(tmp, file)
  try {
    fs.chmodSync(file, mode)
  } catch {
    // ignore
  }
}

export function appendJsonLine(file, value, mode = 0o600) {
  ensurePrivateDir(path.dirname(file))
  fs.appendFileSync(file, `${JSON.stringify(value)}\n`, { encoding: 'utf8', mode })
}

export function fileSize(file) {
  try {
    return fs.statSync(file).size
  } catch {
    return 0
  }
}

/** Rotate a log file once it exceeds `limit` bytes. Keeps one backup. */
export function rotateIfLarge(file, limit) {
  const size = fileSize(file)
  if (size < limit) return false
  const backup = `${file}.1`
  try {
    fs.rmSync(backup, { force: true })
    fs.renameSync(file, backup)
    return true
  } catch {
    return false
  }
}

/**
 * Resolve the host data directory.
 * Priority: DSH_PROJECT_DB_DIR > DSH_HOME/project-db > ~/.dsh/project-db.
 */
export function resolveDataDir(env = process.env) {
  const override = env.DSH_PROJECT_DB_DIR
  if (typeof override === 'string' && override.trim() !== '') return path.resolve(override.trim())
  const home = env.DSH_HOME && env.DSH_HOME.trim() !== '' ? env.DSH_HOME.trim() : path.join(os.homedir(), '.dsh')
  return path.join(path.resolve(home), 'project-db')
}

export function sanitizeFilename(name, fallback = 'result') {
  const cleaned = String(name || '')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/^[._]+|[._]+$/g, '')
    .slice(0, 80)
  return cleaned || fallback
}

/** Return true when `child` is strictly inside `parent`. */
export function isInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child))
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

export function truncate(text, max) {
  const value = String(text || '')
  return value.length <= max ? value : `${value.slice(0, max)}…`
}

export function clampInt(value, min, max, fallback) {
  const parsed = Number.parseInt(value, 10)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}
