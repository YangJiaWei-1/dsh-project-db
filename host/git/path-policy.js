/**
 * Clone target path policy.
 *
 * A clone may only write a brand-new directory (or an existing empty one)
 * below an existing, writable parent chosen by the user. This module never
 * deletes or moves anything; it only answers "may git create here?".
 */

import fs from 'node:fs/promises'
import path from 'node:path'

import { AppError } from '../errors.js'
import { isInside } from '../utils.js'

const RESERVED_WINDOWS_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

export function normalizeRepoName(input) {
  const raw = String(input ?? '').trim()
  if (raw === '') throw new AppError('PATH_NOT_ALLOWED', '仓库目录名不能为空。')
  if (raw.includes('/') || raw.includes('\\')) {
    throw new AppError('PATH_NOT_ALLOWED', '仓库目录名不能包含路径分隔符。')
  }
  if (raw === '.' || raw === '..') throw new AppError('PATH_NOT_ALLOWED', '仓库目录名不合法。')
  if (/[\u0000-\u001f<>:"|?*]/.test(raw)) {
    throw new AppError('PATH_NOT_ALLOWED', '仓库目录名包含 Windows 不允许的字符。')
  }
  let name = raw.replace(/^\.+/, '').replace(/[.\s]+$/g, '')
  if (name === '') throw new AppError('PATH_NOT_ALLOWED', '仓库目录名不合法。')
  if (RESERVED_WINDOWS_NAMES.test(name)) name = `${name}-repo`
  if (name.length > 80) name = name.slice(0, 80)
  return name
}

export async function validateParentDir(parentDir) {
  if (typeof parentDir !== 'string' || parentDir.trim() === '') {
    throw new AppError('PATH_NOT_ALLOWED', '请选择克隆的父目录。')
  }
  if (parentDir.includes('\u0000')) throw new AppError('PATH_NOT_ALLOWED', '父目录路径不合法。')
  if (!path.isAbsolute(parentDir)) {
    throw new AppError('PATH_NOT_ALLOWED', '父目录必须是绝对路径。')
  }
  let real
  try {
    real = await fs.realpath(parentDir)
  } catch {
    throw new AppError('NOT_FOUND', `父目录不存在：${parentDir}`)
  }
  const stat = await fs.stat(real).catch(() => null)
  if (!stat || !stat.isDirectory()) {
    throw new AppError('PATH_NOT_ALLOWED', `父路径不是目录：${parentDir}`)
  }
  try {
    await fs.access(real, fs.constants.W_OK)
  } catch {
    throw new AppError('PATH_NOT_ALLOWED', `父目录不可写：${real}`)
  }
  return real
}

export async function resolveCloneTarget({ parentDir, repoName }) {
  const realParent = await validateParentDir(parentDir)
  const name = normalizeRepoName(repoName)
  const targetPath = path.resolve(realParent, name)
  if (!isInside(realParent, targetPath) || path.dirname(targetPath) !== realParent) {
    throw new AppError('PATH_NOT_ALLOWED', '目标目录必须直接位于所选父目录下。')
  }

  let exists = false
  let empty = false
  try {
    const stat = await fs.lstat(targetPath)
    exists = true
    if (!stat.isDirectory()) {
      throw new AppError('CONFLICT', `目标路径已存在且不是目录：${targetPath}`)
    }
    const entries = await fs.readdir(targetPath)
    empty = entries.length === 0
    if (!empty) {
      const hasGit = entries.includes('.git')
      throw new AppError(
        'PATH_NOT_EMPTY',
        hasGit
          ? `目标目录已是一个 Git 仓库：${targetPath}。请换一个目录名，或使用“更新已有仓库”（后续版本）。`
          : `目标目录非空，不会覆盖：${targetPath}。请换一个目录名。`,
      )
    }
  } catch (error) {
    if (error instanceof AppError) throw error
    if (error?.code !== 'ENOENT') {
      throw new AppError('PATH_NOT_ALLOWED', `无法检查目标目录：${targetPath}`)
    }
  }

  return {
    parentDir: realParent,
    targetPath,
    repoName: name,
    exists,
    empty,
    displayPath: targetPath,
    longPathWarning: targetPath.length > 240 ? '目标路径较长，Windows 下可能受路径长度限制。' : '',
  }
}