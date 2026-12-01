/**
 * Reads the analysis output root.
 *
 * Directory structure is the source of truth; `manifest.json` only enriches
 * it. A missing/corrupt manifest must never make the panel unusable, so every
 * manifest problem degrades to directory mode with a warning.
 */

import fs from 'node:fs/promises'
import path from 'node:path'

import { LIMITS } from '../constants.js'
import { normalizeRelPath } from './safe-path.js'

export const MANIFEST_SCHEMA = 'dsh-code-analysis.manifest/1'
export const STRUCTURE_FILE = '00-代码结构分析.md'
export const SUMMARY_FILE = '00-功能综述.md'
export const INTERFACE_FILE = '接口分析.md'
export const MODULE_PARENTS = Object.freeze({
  business: '功能模块/业务功能模块',
  special: '功能模块/特殊功能模块',
})
export const SPECIAL_KINDS = Object.freeze(['scheduled', 'workflow', 'mq', 'batch', 'other'])
export const MATCH_VALUES = Object.freeze(['matched', 'requirement_only', 'code_only'])

const DIR_PATTERN = /^功能模块\/(业务功能模块|特殊功能模块)\/[^/]+$/

function warning(code, message, { dir = null, file = null, level = 'warn' } = {}) {
  return { code, message, dir, file, level }
}

export function parseManifest(text) {
  try {
    return { ok: true, raw: JSON.parse(String(text)) }
  } catch {
    return { ok: false, code: 'MANIFEST_INVALID_JSON' }
  }
}

function trimTo(value, length) {
  const text = typeof value === 'string' ? value : ''
  return text.length > length ? text.slice(0, length) : text
}

function stringArray(value, max = 20, maxLength = 200) {
  if (!Array.isArray(value)) return []
  return value
    .filter((item) => typeof item === 'string' && item.trim() !== '')
    .map((item) => trimTo(item.trim(), maxLength))
    .slice(0, max)
}

async function lstatSafe(abs) {
  try {
    return await fs.lstat(abs)
  } catch {
    return null
  }
}

async function inspectFile(outputRoot, rel, warnings, dir) {
  let normalized
  try {
    normalized = normalizeRelPath(rel)
  } catch {
    warnings.push(warning('PATH_ESCAPE', '产物文件路径越界，已忽略。', { dir, file: rel }))
    return { file: rel, exists: false, bytes: 0, mtime: null }
  }
  const abs = path.resolve(outputRoot, ...normalized.split('/'))
  const stat = await lstatSafe(abs)
  if (!stat) return { file: normalized, exists: false, bytes: 0, mtime: null }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    warnings.push(warning('PATH_ESCAPE', '产物文件不是普通文件，已忽略。', { dir, file: normalized }))
    return { file: normalized, exists: false, bytes: 0, mtime: null }
  }
  return { file: normalized, exists: true, bytes: stat.size, mtime: stat.mtime.toISOString() }
}

function normalizeKind(value) {
  return value === 'business' || value === 'special' ? value : null
}

function normalizeSpecialKind(kind, value) {
  if (kind !== 'special') return null
  return SPECIAL_KINDS.includes(value) ? value : 'other'
}

function normalizeMatch(value) {
  return MATCH_VALUES.includes(value) ? value : 'matched'
}

function validateEntry(raw, index, warnings) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    warnings.push(warning('MANIFEST_ENTRY_INVALID', `第 ${index + 1} 条不是对象，已丢弃。`))
    return null
  }
  const kind = normalizeKind(raw.kind)
  if (!kind) {
    warnings.push(warning('MANIFEST_ENTRY_INVALID', `第 ${index + 1} 条 kind 非法，已丢弃。`))
    return null
  }
  let dir
  try {
    dir = normalizeRelPath(raw.dir, { allowEmpty: false, maxLength: 240 })
  } catch {
    warnings.push(warning('MANIFEST_ENTRY_INVALID', `第 ${index + 1} 条 dir 非法，已丢弃。`))
    return null
  }
  if (!DIR_PATTERN.test(dir)) {
    warnings.push(warning('MANIFEST_ENTRY_INVALID', `第 ${index + 1} 条 dir 不符合目录契约，已丢弃。`, { dir }))
    return null
  }
  const parent = dir.split('/').slice(0, 2).join('/')
  if (parent !== MODULE_PARENTS[kind]) {
    warnings.push(warning('MANIFEST_KIND_MISMATCH', `第 ${index + 1} 条 kind 与父目录不一致，已丢弃。`, { dir }))
    return null
  }
  const name = trimTo(typeof raw.name === 'string' ? raw.name.trim() : '', 60)
  if (!name) {
    warnings.push(warning('MANIFEST_ENTRY_INVALID', `第 ${index + 1} 条缺少 name，已丢弃。`, { dir }))
    return null
  }
  const steps = []
  if (Array.isArray(raw.steps)) {
    for (const step of raw.steps.slice(0, LIMITS.codeAnalysisMaxSteps)) {
      if (!step || typeof step !== 'object') continue
      const stepName = trimTo(typeof step.name === 'string' ? step.name.trim() : '', 60)
      let stepFile = typeof step.file === 'string' ? step.file.trim() : ''
      try {
        stepFile = normalizeRelPath(stepFile)
      } catch {
        continue
      }
      if (!stepName || stepFile.includes('/') || !/\.md$/i.test(stepFile)) continue
      steps.push({ name: stepName, file: stepFile })
    }
    if (raw.steps.length > LIMITS.codeAnalysisMaxSteps) {
      warnings.push(warning('MANIFEST_TRUNCATED', `steps 超过 ${LIMITS.codeAnalysisMaxSteps} 项，已截断。`, { dir }))
    }
  }
  const summaryRel = `${dir}/${SUMMARY_FILE}`
  const interfaceRel = `${dir}/${INTERFACE_FILE}`
  return {
    kind,
    specialKind: normalizeSpecialKind(kind, raw.specialKind),
    name,
    dir,
    domain: trimTo(raw.domain, 200),
    description: trimTo(raw.description, 500),
    requirementRefs: stringArray(raw.requirementRefs),
    codeRefs: stringArray(raw.codeRefs),
    match: normalizeMatch(raw.match),
    steps,
    summaryFile: summaryRel,
    interfaceFile: interfaceRel,
  }
}

export async function validateManifest(raw, outputRoot, options = {}) {
  const warnings = []
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, code: 'MANIFEST_INVALID', warnings, entries: [] }
  }
  if (raw.schema !== MANIFEST_SCHEMA) {
    return { ok: false, code: 'MANIFEST_SCHEMA', warnings, entries: [] }
  }
  if (!Array.isArray(raw.subfunctions)) {
    return { ok: false, code: 'MANIFEST_SUBFUNCTIONS', warnings, entries: [] }
  }
  const max = options.maxSubfunctions ?? LIMITS.codeAnalysisMaxSubfunctions
  const truncated = raw.subfunctions.length > max
  if (truncated) {
    warnings.push(warning('MANIFEST_TRUNCATED', `子功能超过 ${max} 条，已截断。`))
  }
  const seen = new Set()
  const entries = []
  for (let index = 0; index < Math.min(raw.subfunctions.length, max); index += 1) {
    const entry = validateEntry(raw.subfunctions[index], index, warnings)
    if (!entry) continue
    if (seen.has(entry.dir)) {
      warnings.push(warning('MANIFEST_ENTRY_DUPLICATE', '同一目录重复出现，保留第一条。', { dir: entry.dir }))
      continue
    }
    const abs = path.resolve(outputRoot, ...entry.dir.split('/'))
    const stat = await lstatSafe(abs)
    if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) {
      warnings.push(warning('MANIFEST_ENTRY_DIR_INVALID', '清单条目对应的目录不存在或不可用，已丢弃。', { dir: entry.dir }))
      continue
    }
    seen.add(entry.dir)
    entries.push(entry)
  }
  const meta = {
    schema: raw.schema,
    generatedAt: typeof raw.generatedAt === 'string' ? raw.generatedAt : null,
    structureFile: STRUCTURE_FILE,
  }
  return { ok: true, entries, warnings, truncated, meta }
}

export async function scanDirectoryMode(outputRoot) {
  const entries = []
  let truncated = false
  for (const [kind, parent] of Object.entries(MODULE_PARENTS)) {
    const dirAbs = path.join(outputRoot, ...parent.split('/'))
    let dirents
    try {
      dirents = await fs.readdir(dirAbs, { withFileTypes: true })
    } catch (error) {
      if (error?.code === 'ENOENT') continue
      throw error
    }
    dirents = dirents
      .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink() && !entry.name.startsWith('.'))
      .sort((left, right) => left.name.localeCompare(right.name, 'zh-Hans-CN'))
    for (const entry of dirents) {
      if (entries.length >= LIMITS.codeAnalysisMaxSubfunctions) {
        truncated = true
        break
      }
      const dir = `${parent}/${entry.name}`
      const files = await fs.readdir(path.join(dirAbs, entry.name), { withFileTypes: true }).catch(() => [])
      const steps = files
        .filter((file) => file.isFile() && !file.isSymbolicLink() && /^\d{2}-.+\.md$/i.test(file.name) && file.name !== SUMMARY_FILE)
        .sort((left, right) => left.name.localeCompare(right.name, 'zh-Hans-CN'))
        .slice(0, LIMITS.codeAnalysisMaxSteps)
        .map((file) => ({ name: file.name.replace(/^\d{2}-/, '').replace(/\.md$/i, ''), file: file.name }))
      entries.push({
        kind,
        specialKind: null,
        name: entry.name,
        dir,
        domain: '',
        description: '',
        requirementRefs: [],
        codeRefs: [],
        match: 'code_only',
        steps,
        summaryFile: `${dir}/${SUMMARY_FILE}`,
        interfaceFile: `${dir}/${INTERFACE_FILE}`,
      })
    }
  }
  return { entries, truncated }
}

export function deriveSubfunctionStatus(view, session, now = Date.now()) {
  if (view.interface?.exists && view.interface.bytes > 0) return 'done'
  if (view.interface?.exists) return 'warning'
  if (!view.summary?.exists) return 'warning'
  if (session && (session.status === 'submitted' || session.status === 'prefilled')) {
    const submittedAt = Date.parse(session.submittedAt || session.updatedAt || '')
    if (Number.isFinite(submittedAt) && now - submittedAt < LIMITS.codeAnalysisSessionStaleMs) return 'pending'
    return 'stalled'
  }
  if (session && session.status === 'failed') return 'stalled'
  return 'unanalyzed'
}

export async function readState(outputRoot, options = {}) {
  const warnings = []
  const sessionFor = typeof options.sessionFor === 'function' ? options.sessionFor : () => null
  const now = options.now ?? Date.now()
  let rootStat = await lstatSafe(outputRoot)
  if (!rootStat || !rootStat.isDirectory()) {
    return {
      mode: 'none',
      manifest: { present: false, valid: false, schema: null, generatedAt: null, error: null },
      structure: { file: STRUCTURE_FILE, exists: false, bytes: 0, mtime: null },
      subfunctions: [],
      warnings,
      truncated: false,
    }
  }

  let manifestText = null
  let manifestPresent = false
  let manifestError = null
  const manifestAbs = path.join(outputRoot, 'manifest.json')
  const manifestStat = await lstatSafe(manifestAbs)
  let manifestValid = false
  let manifestSchema = null
  let manifestGeneratedAt = null
  let manifestEntries = []
  let manifestTruncated = false

  if (manifestStat && manifestStat.isFile() && !manifestStat.isSymbolicLink()) {
    manifestPresent = true
    if (manifestStat.size > LIMITS.codeAnalysisMaxManifestBytes) {
      manifestError = { code: 'MANIFEST_TOO_LARGE', message: '清单文件超过 2 MiB，已按目录结构展示。' }
      warnings.push(warning(manifestError.code, manifestError.message, { file: 'manifest.json' }))
    } else {
      try {
        manifestText = await fs.readFile(manifestAbs, 'utf8')
      } catch {
        manifestError = { code: 'MANIFEST_READ_FAILED', message: '清单文件读取失败，已按目录结构展示。' }
      }
      if (manifestText !== null) {
        const parsed = parseManifest(manifestText)
        if (!parsed.ok) {
          manifestError = { code: parsed.code, message: '清单不是合法 JSON，已按目录结构展示。' }
          warnings.push(warning(parsed.code, manifestError.message, { file: 'manifest.json' }))
        } else {
          const validated = await validateManifest(parsed.raw, outputRoot, options)
          if (!validated.ok) {
            manifestError = { code: validated.code, message: '清单 schema 不符合约定，已按目录结构展示。' }
            warnings.push(warning(validated.code, manifestError.message, { file: 'manifest.json' }))
          } else {
            manifestValid = true
            manifestSchema = validated.meta.schema
            manifestGeneratedAt = validated.meta.generatedAt
            manifestEntries = validated.entries
            manifestTruncated = validated.truncated
            warnings.push(...validated.warnings)
          }
        }
      }
    }
  }

  const scanned = await scanDirectoryMode(outputRoot)
  const byDir = new Map(scanned.entries.map((entry) => [entry.dir, entry]))
  const merged = []
  for (const entry of manifestEntries) {
    if (!byDir.has(entry.dir)) {
      warnings.push(warning('MANIFEST_ENTRY_DIR_MISSING', '清单条目对应的目录未扫描到，已丢弃。', { dir: entry.dir }))
      continue
    }
    const dirEntry = byDir.get(entry.dir)
    if (dirEntry.kind !== entry.kind) {
      warnings.push(warning('MANIFEST_KIND_MISMATCH', '清单 kind 与目录结构不一致，以目录为准。', { dir: entry.dir }))
      entry.kind = dirEntry.kind
      entry.specialKind = normalizeSpecialKind(entry.kind, entry.specialKind)
    }
    merged.push(entry)
    byDir.delete(entry.dir)
  }
  for (const entry of byDir.values()) {
    warnings.push(warning('MANIFEST_MISSING_ENTRY', '目录中有未写入清单的子功能，已按目录补充。', { dir: entry.dir }))
    merged.push(entry)
  }

  const subfunctions = []
  for (const entry of merged) {
    const summary = await inspectFile(outputRoot, entry.summaryFile, warnings, entry.dir)
    const iface = await inspectFile(outputRoot, entry.interfaceFile, warnings, entry.dir)
    const steps = []
    for (const step of entry.steps) {
      const inspected = await inspectFile(outputRoot, `${entry.dir}/${step.file}`, warnings, entry.dir)
      steps.push({ name: step.name, file: step.file, exists: inspected.exists })
    }
    const session = sessionFor(entry.dir) || null
    const view = {
      dir: entry.dir,
      kind: entry.kind,
      specialKind: entry.specialKind,
      name: entry.name,
      domain: entry.domain,
      description: entry.description,
      match: entry.match,
      requirementRefs: entry.requirementRefs,
      codeRefs: entry.codeRefs,
      summary,
      interface: iface,
      steps,
      status: 'unanalyzed',
      session,
      warnings: [],
    }
    view.status = deriveSubfunctionStatus(view, session, now)
    if (!summary.exists) view.warnings.push('MANIFEST_SUMMARY_MISSING')
    subfunctions.push(view)
  }

  const structure = await inspectFile(outputRoot, STRUCTURE_FILE, warnings, null)
  return {
    mode: manifestValid ? 'manifest' : scanned.entries.length ? 'directory' : 'none',
    manifest: {
      present: manifestPresent,
      valid: manifestValid,
      schema: manifestSchema,
      generatedAt: manifestGeneratedAt,
      error: manifestError,
    },
    structure: { file: STRUCTURE_FILE, exists: structure.exists, bytes: structure.bytes, mtime: structure.mtime },
    subfunctions,
    warnings,
    truncated: manifestTruncated || scanned.truncated,
  }
}