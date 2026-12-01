/**
 * Path safety for the code-analysis feature.
 *
 * The user picks a code folder and a requirement file from the panel. Both are
 * untrusted strings: every path is resolved against the project root, checked
 * lexically and then checked segment by segment for symlinks/junctions before
 * it is used. Output files live under a host-created root and are never derived
 * from a manifest field without the same treatment.
 */

import fs from 'node:fs/promises'
import path from 'node:path'

import { LIMITS } from '../constants.js'
import { AppError } from '../errors.js'
import { isInside, sanitizeFilename } from '../utils.js'

const RESERVED_SEGMENTS = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
const INVALID_SEGMENT_CHARS = /[\u0000-\u001f\u007f<>:"|?*]/

export function toPosix(value) {
  return String(value ?? '')
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
}

export function normalizeRelPath(input, { allowEmpty = false, maxLength = 240 } = {}) {
  const raw = String(input ?? '').trim().replace(/\\/g, '/')
  if (raw === '') {
    if (allowEmpty) return ''
    throw new AppError('INVALID_INPUT', '路径不能为空。')
  }
  if (raw.length > maxLength) {
    throw new AppError('PATH_ESCAPE', '路径过长。', { details: { maxLength } })
  }
  if (raw.includes('\u0000')) {
    throw new AppError('PATH_ESCAPE', '路径包含非法字符。')
  }
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) {
    throw new AppError('PATH_ESCAPE', '相对路径不能是绝对路径。')
  }
  const segments = []
  for (const segment of raw.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') throw new AppError('PATH_ESCAPE', '路径不能包含 .. 片段。')
    if (INVALID_SEGMENT_CHARS.test(segment)) {
      throw new AppError('PATH_ESCAPE', '路径包含 Windows 不允许的字符。', { details: { segment } })
    }
    if (/[. ]$/.test(segment)) {
      throw new AppError('PATH_ESCAPE', '路径片段不能以点或空格结尾。', { details: { segment } })
    }
    if (RESERVED_SEGMENTS.test(segment)) {
      throw new AppError('PATH_ESCAPE', '路径片段是 Windows 保留名。', { details: { segment } })
    }
    segments.push(segment)
  }
  return segments.join('/')
}

export const insideOrEqual = (parent, child) => child === parent || isInside(parent, child)

export async function assertNoSymlink(root, relPath, { escapeCode = 'PATH_ESCAPE', allowMissingTail = false } = {}) {
  const realRoot = await fs.realpath(root)
  const rel = normalizeRelPath(relPath, { allowEmpty: true })
  if (rel === '') return { realPath: realRoot }
  const segments = rel.split('/').filter(Boolean)
  const last = segments[segments.length - 1]
  let cur = realRoot
  for (const segment of segments) {
    const next = path.join(cur, segment)
    let stat
    try {
      stat = await fs.lstat(next)
    } catch (error) {
      if (error?.code === 'ENOENT' && allowMissingTail) return { missingFrom: next, realPath: cur }
      if (error?.code === 'ENOENT') {
        throw new AppError('NOT_FOUND', '路径不存在。', { details: { path: rel } })
      }
      throw error
    }
    if (stat.isSymbolicLink()) {
      throw new AppError(escapeCode, '路径包含符号链接，已拒绝。', { details: { path: rel } })
    }
    if (!stat.isDirectory() && segment !== last) {
      throw new AppError('NOT_FOUND', '路径中的某一段不是目录。', { details: { path: rel } })
    }
    cur = next
  }
  return { realPath: cur }
}

export async function ensureDirChain(root, relPath) {
  const rel = normalizeRelPath(relPath, { allowEmpty: true })
  let cur = await fs.realpath(root)
  for (const segment of rel.split('/').filter(Boolean)) {
    const next = path.join(cur, segment)
    let stat
    try {
      stat = await fs.lstat(next)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      await fs.mkdir(next)
      stat = await fs.lstat(next)
    }
    if (stat.isSymbolicLink()) {
      throw new AppError('PATH_ESCAPE', '产物目录包含符号链接，已拒绝。', { details: { path: next } })
    }
    if (!stat.isDirectory()) {
      throw new AppError('PATH_ESCAPE', '产物目录路径被同名文件占用。', { details: { path: next } })
    }
    const real = await fs.realpath(next)
    if (real !== cur && !isInside(cur, real)) {
      throw new AppError('PATH_ESCAPE', '产物目录解析后越出代码目录。', { details: { path: next } })
    }
    cur = real
  }
  return cur
}

export async function resolveProjectInput(projectPath, input, { kind, allowProjectRoot = false } = {}) {
  const raw = typeof input === 'string' ? input.trim() : ''
  if (!raw) {
    if (kind === 'code') throw new AppError('CODE_ANALYSIS_INPUT_REQUIRED', '请选择代码文件夹。')
    throw new AppError('REQUIREMENT_FILE_INVALID', '请选择需求文件。', { details: { reason: 'empty-input' } })
  }
  let realProject
  try {
    realProject = await fs.realpath(projectPath)
  } catch {
    throw new AppError('NO_PROJECT_CONTEXT', '当前会话没有可用的项目目录。')
  }

  const lexical = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(realProject, raw)
  const within = allowProjectRoot ? insideOrEqual(realProject, lexical) : isInside(realProject, lexical)
  if (!within) {
    if (kind === 'code') {
      throw new AppError('CODE_FOLDER_OUTSIDE_PROJECT', '代码文件夹必须位于当前工作区项目内。', {
        details: { path: raw },
      })
    }
    throw new AppError('PATH_ESCAPE', '需求文件必须位于当前工作区项目内。', { details: { path: raw } })
  }

  const rel = normalizeRelPath(path.relative(realProject, lexical), { allowEmpty: true })
  await assertNoSymlink(realProject, rel, {
    escapeCode: kind === 'code' ? 'CODE_FOLDER_OUTSIDE_PROJECT' : 'PATH_ESCAPE',
  })

  let stat
  try {
    stat = await fs.lstat(lexical)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
    if (kind === 'code') {
      throw new AppError('CODE_FOLDER_NOT_FOUND', '代码文件夹不存在。', { details: { path: rel } })
    }
    if (kind === 'requirement') {
      throw new AppError('REQUIREMENT_FILE_INVALID', '需求文件不存在。', { details: { reason: 'not-found' } })
    }
    throw new AppError('NOT_FOUND', '目录不存在。', { details: { path: rel } })
  }

  if (kind === 'code' || kind === 'folder') {
    if (!stat.isDirectory()) {
      throw new AppError('CODE_FOLDER_NOT_DIR', '所选路径不是文件夹。', { details: { path: rel } })
    }
  } else if (!stat.isFile()) {
    throw new AppError('REQUIREMENT_FILE_INVALID', '需求文件不是普通文件。', { details: { reason: 'not-file' } })
  }

  return { abs: lexical, rel, stat }
}

export function slugifyRequirement(name) {
  const base = String(name ?? '').replace(/\.[^.]+$/, '')
  let slug = sanitizeFilename(base.normalize('NFKC'), '需求')
    .replace(/[. ]+$/g, '')
    .trim()
  if (!slug) slug = '需求'
  if (RESERVED_SEGMENTS.test(slug)) slug = `_${slug}`
  return Array.from(slug).slice(0, 40).join('')
}

export function formatLocalStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

async function createAttempt(baseAbs, name) {
  const target = path.join(baseAbs, name)
  try {
    await fs.mkdir(target)
  } catch (error) {
    if (error?.code === 'EEXIST') return null
    throw new AppError('OUTPUT_CREATE_FAILED', '无法创建分析产物目录，请检查写权限。', { cause: error })
  }
  const stat = await fs.lstat(target)
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new AppError('OUTPUT_CREATE_FAILED', '分析产物目录不是普通目录。')
  }
  const real = await fs.realpath(target)
  if (!isInside(baseAbs, real)) {
    throw new AppError('PATH_ESCAPE', '分析产物目录解析后越界。')
  }
  return { abs: real, name }
}

export async function createOutputRoot(codeRootAbs, requirementName, { now = new Date(), maxAttempts = 20 } = {}) {
  const stamp = formatLocalStamp(now)
  let slug = slugifyRequirement(requirementName)
  const baseAbs = await ensureDirChain(codeRootAbs, '代码分析')

  const attempt = async (candidateSlug) => {
    for (let index = 1; index <= maxAttempts; index += 1) {
      const name = index === 1 ? `${candidateSlug}-${stamp}` : `${candidateSlug}-${stamp}-${index}`
      if (path.join(baseAbs, name).length > 240) return null
      const created = await createAttempt(baseAbs, name)
      if (created) return { ...created, relFromCodeRoot: toPosix(path.join('代码分析', name)), slug: candidateSlug, stamp }
    }
    return null
  }

  let output = await attempt(slug)
  if (!output) {
    slug = Array.from(slug).slice(0, 20).join('')
    output = await attempt(slug)
  }
  if (!output) {
    throw new AppError('OUTPUT_CREATE_FAILED', '无法创建分析产物目录：路径过长或已有同名目录过多，请缩短需求文件名。')
  }
  return output
}

export async function resolveOutputFile(outputRoot, relPath, { maxBytes = LIMITS.codeAnalysisMaxReadBytes } = {}) {
  const rel = normalizeRelPath(relPath)
  if (rel === '') throw new AppError('INVALID_INPUT', '产物文件路径不能为空。')
  const abs = path.resolve(outputRoot, ...rel.split('/'))
  if (!isInside(outputRoot, abs)) {
    throw new AppError('PATH_ESCAPE', '产物文件越出分析目录。', { details: { path: rel } })
  }
  const walked = await assertNoSymlink(outputRoot, rel, { allowMissingTail: true })
  let stat
  try {
    stat = await fs.lstat(abs)
  } catch (error) {
    if (error?.code === 'ENOENT') return { abs, rel, exists: false }
    throw error
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new AppError('PATH_ESCAPE', '产物文件不是普通文件。', { details: { path: rel } })
  }
  if (stat.size > maxBytes) {
    throw new AppError('ANALYSIS_LIMIT_EXCEEDED', '产物文件超过读取上限。', {
      details: { path: rel, bytes: stat.size, maxBytes },
    })
  }
  return {
    abs: walked.realPath || abs,
    rel,
    exists: true,
    bytes: stat.size,
    mtime: stat.mtime.toISOString(),
    stat,
  }
}
