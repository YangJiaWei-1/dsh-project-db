/**
 * Business logic for the code-analysis panel.
 *
 * This service never prompts a model itself: it prepares a task, returns the
 * prompt text and lets the client start the conversation (the same hand-off
 * pattern as the database analysis dialog).
 */

import fs from 'node:fs/promises'
import path from 'node:path'

import { ACTIONS, LIMITS } from '../constants.js'
import { AppError } from '../errors.js'
import { randomId, nowIso } from '../utils.js'
import {
  createOutputRoot,
  formatLocalStamp,
  normalizeRelPath,
  resolveOutputFile,
  resolveProjectInput,
  toPosix,
} from './safe-path.js'
import { inspectRequirementFile, scanCodeFolder, gitBaseline, EXCLUDED_DIRS } from './source-scan.js'
import { readProjectTextFile, listProjectTree } from './file-reader.js'
import { renderFirstPrompt, renderModulePrompt } from './prompt-builder.js'
import { INTERFACE_FILE, MODULE_PARENTS, readState, SUMMARY_FILE } from './manifest.js'
import { CodeAnalysisStore, TASK_SCHEMA } from './store.js'

const TASK_ID_PATTERN = /^ca-\d{8}-\d{6}-[a-z0-9]{4}$/
const REQUIREMENT_EXTENSIONS = new Set(['.md', '.txt', '.docx', '.pdf'])
const BROWSE_FILE_EXTENSIONS = new Set(['.md', '.txt', '.docx', '.pdf'])
const OUTPUT_DIR_NAME = '代码分析'
const MAX_PATH_LENGTH = 240

function publicTask(task) {
  return {
    taskId: task.taskId,
    requirementName: task.requirementName,
    codeFolderRel: task.codeFolderRel,
    outputRel: task.outputRel,
    structureSessionStatus: task.structureSessionStatus,
    structureSessionId: task.structureSessionId || '',
    createdAt: task.createdAt,
  }
}

function baselineOf(source) {
  if (!source || !source.git) return '无 Git 基线'
  const head = source.head ? String(source.head).slice(0, 12) : 'unknown'
  return `HEAD ${head}${source.dirty ? '（工作区有未提交改动）' : ''}`
}

function makeTaskId(clock) {
  const now = clock()
  const stamp = formatLocalStamp(now)
  const suffix = randomId().replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 4).padEnd(4, '0')
  return `ca-${stamp.slice(0, 8)}-${stamp.slice(9)}-${suffix}`
}

function compareNames(left, right) {
  return left.localeCompare(right, 'zh-Hans-CN', { numeric: true })
}

function normalizeStatus(value) {
  if (value === 'sent') return 'submitted'
  if (value === 'submitted' || value === 'prefilled' || value === 'failed') return value
  return null
}

export class CodeAnalysisService {
  #store
  #audit
  #logger
  #clock
  #gitRunner
  #env
  #dataDir

  constructor({ dataDir, audit, logger, clock = () => new Date(), gitRunner, env = process.env }) {
    this.#dataDir = dataDir
    this.#audit = audit
    this.#logger = logger
    this.#clock = clock
    this.#gitRunner = gitRunner
    this.#env = env
    this.#store = new CodeAnalysisStore({
      file: path.join(dataDir, 'code-analysis', 'tasks.json'),
      logger,
      clock,
      limit: LIMITS.codeAnalysisTasksMax,
    })
  }

  #nowMs() {
    const value = this.#clock()
    if (value instanceof Date) return value.getTime()
    const number = Number(value)
    return Number.isFinite(number) ? number : Date.now()
  }

  async #audited(action, ctx, details, operation) {
    if (!this.#audit?.track) return operation()
    return this.#audit.track(
      { action, project: ctx?.projectKey, category: 'code-analysis', details },
      operation,
    )
  }

  async #resolveCode(codeFolder, ctx) {
    const resolved = await resolveProjectInput(ctx.projectPath, codeFolder, {
      kind: 'code',
      allowProjectRoot: true,
    })
    const segments = resolved.rel.split('/')
    if (segments.includes(OUTPUT_DIR_NAME)) {
      throw new AppError('CODE_FOLDER_IS_OUTPUT', '不能选择分析产物目录作为代码文件夹。', {
        details: { path: resolved.rel },
      })
    }
    return resolved
  }

  async #inspectData({ codeFolder, requirementFile }, ctx) {
    if (!codeFolder || !requirementFile) {
      throw new AppError('CODE_ANALYSIS_INPUT_REQUIRED', '请先选择代码文件夹与需求文件。')
    }
    const code = await this.#resolveCode(codeFolder, ctx)
    const requirement = await resolveProjectInput(ctx.projectPath, requirementFile, {
      kind: 'requirement',
      allowProjectRoot: false,
    })
    const requirementInfo = await inspectRequirementFile(requirement.abs, {
      maxBytes: LIMITS.codeAnalysisMaxRequirementBytes,
    })
    const scan = await scanCodeFolder(code.abs, {
      maxFiles: LIMITS.codeAnalysisScanMaxFiles,
      maxMs: LIMITS.codeAnalysisScanMaxMs,
      maxDepth: LIMITS.codeAnalysisScanMaxDepth,
      now: () => this.#nowMs(),
    })
    const git = await gitBaseline(code.abs, {
      runGit: this.#gitRunner,
      timeoutMs: LIMITS.codeAnalysisGitTimeoutMs,
      maxBytes: LIMITS.codeAnalysisGitMaxBytes,
    })
    const outputs = await this.#listOutputs(code.abs, ctx.projectPath)
    const warnings = [...(scan.warnings || []), ...(git.warnings || [])]
    return { code, requirement, requirementInfo, scan, git, outputs, warnings }
  }

  async #listOutputs(codeRootAbs, projectPath) {
    const base = path.join(codeRootAbs, OUTPUT_DIR_NAME)
    let dirents
    try {
      dirents = await fs.readdir(base, { withFileTypes: true })
    } catch (error) {
      if (error?.code === 'ENOENT') return []
      throw error
    }
    const outputs = []
    for (const entry of dirents) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith('.')) continue
      const abs = path.join(base, entry.name)
      let stat
      try {
        stat = await fs.lstat(abs)
      } catch {
        continue
      }
      if (!stat.isDirectory() || stat.isSymbolicLink()) continue
      outputs.push({
        name: entry.name,
        rel: toPosix(path.relative(projectPath, abs)),
        mtime: stat.mtime.toISOString(),
      })
      if (outputs.length >= LIMITS.codeAnalysisTaskListMax) break
    }
    return outputs.sort((left, right) => right.mtime.localeCompare(left.mtime))
  }

  async browse(params = {}, ctx) {
    const requested = typeof params.path === 'string' ? params.path.trim() : ''
    const mode = params.mode === 'file' ? 'file' : 'dir'
    const projectRoot = await fs.realpath(ctx.projectPath)
    let targetRel = ''
    let targetAbs = projectRoot
    if (requested) {
      let resolved
      try {
        resolved = await resolveProjectInput(ctx.projectPath, requested, {
          kind: 'folder',
          allowProjectRoot: true,
        })
      } catch (error) {
        if (error?.code === 'CODE_FOLDER_NOT_FOUND' || error?.code === 'CODE_FOLDER_NOT_DIR') {
          throw new AppError('NOT_FOUND', '目录不存在或不是文件夹。', { details: { path: requested } })
        }
        throw error
      }
      targetRel = resolved.rel
      targetAbs = resolved.abs
    }

    let dirents
    try {
      dirents = await fs.readdir(targetAbs, { withFileTypes: true })
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
        throw new AppError('NOT_FOUND', '目录不存在。', { details: { path: targetRel } })
      }
      throw error
    }

    const entries = []
    let truncated = false
    const sorted = dirents
      .filter((entry) => !entry.isSymbolicLink() && !entry.name.startsWith('.'))
      .filter((entry) => !entry.isDirectory() || !EXCLUDED_DIRS.includes(entry.name))
      .sort((left, right) => compareNames(left.name, right.name))
    const dirs = sorted.filter((entry) => entry.isDirectory())
    const files = sorted.filter((entry) => entry.isFile())
    for (const entry of dirs) {
      if (entries.length >= LIMITS.codeAnalysisBrowseEntries) {
        truncated = true
        break
      }
      entries.push({
        name: entry.name,
        path: targetRel ? `${targetRel}/${entry.name}` : entry.name,
        kind: 'dir',
      })
    }
    if (mode === 'file') {
      for (const entry of files) {
        if (entries.length >= LIMITS.codeAnalysisBrowseEntries) {
          truncated = true
          break
        }
        const ext = path.extname(entry.name).toLowerCase()
        if (!BROWSE_FILE_EXTENSIONS.has(ext)) continue
        let bytes = null
        try {
          bytes = (await fs.stat(path.join(targetAbs, entry.name))).size
        } catch {
          bytes = null
        }
        entries.push({
          name: entry.name,
          path: targetRel ? `${targetRel}/${entry.name}` : entry.name,
          kind: 'file',
          bytes,
          ext,
        })
      }
    }
    return {
      path: targetRel,
      parent: targetRel ? toPosix(path.posix.dirname(targetRel)) : null,
      entries,
      truncated,
    }
  }

  /**
   * Read-only directory listing for the assistant's code-tree tool. It is
   * separate from `browse()` because the panel picker only offers requirement
   * documents, while the assistant needs to see source files of every kind.
   */
  async tree(params = {}, ctx) {
    return listProjectTree({
      projectPath: ctx.projectPath,
      relPath: params.path,
      depth: params.depth,
      maxEntries: params.maxEntries,
    })
  }

  /** Read one project text file (bounded, symlink- and binary-safe). */
  async readFile(params = {}, ctx) {
    const relPath = typeof params.path === 'string' ? params.path.trim() : ''
    const maxBytes = Number.isFinite(params.maxBytes) ? Math.floor(params.maxBytes) : undefined
    return this.#audited(ACTIONS.codeRead, ctx, { path: relPath, maxBytes: maxBytes ?? null }, () =>
      readProjectTextFile({ projectPath: ctx.projectPath, relPath, maxBytes }),
    )
  }

  async inspect(params = {}, ctx) {
    const data = await this.#inspectData(params, ctx)
    return this.#audited(
      ACTIONS.codeAnalysisInspect,
      ctx,
      { codeFolder: data.code.rel, requirementFile: data.requirement.rel },
      async () => ({
        projectPath: ctx.projectPath,
        codeFolder: {
          abs: data.code.abs,
          rel: data.code.rel,
          isProjectRoot: data.code.rel === '',
        },
        requirementFile: {
          abs: data.requirement.abs,
          rel: data.requirement.rel,
          name: data.requirementInfo.name,
          bytes: data.requirementInfo.bytes,
          ext: data.requirementInfo.ext,
          mtime: data.requirementInfo.mtime,
        },
        scan: data.scan,
        git: data.git,
        outputs: data.outputs,
        warnings: data.warnings,
      }),
    )
  }

  async prepare(params = {}, ctx) {
    return this.#audited(
      ACTIONS.codeAnalysisPrepare,
      ctx,
      { codeFolder: params?.codeFolder, requirementFile: params?.requirementFile },
      async () => {
        const data = await this.#inspectData(params, ctx)
        let output
        let taskId
        for (let attempt = 0; attempt < 5; attempt += 1) {
          taskId = makeTaskId(this.#clock)
          const existing = await this.#store.get(ctx.projectKey, taskId)
          if (existing) continue
          output = await createOutputRoot(data.code.abs, data.requirementInfo.name, { now: this.#clock() })
          const outputRel = toPosix(path.join(data.code.rel, output.relFromCodeRoot))
          const source = {
            git: Boolean(data.git.git),
            head: data.git.head || null,
            branch: data.git.branch || null,
            dirty: Boolean(data.git.dirty),
            fileCount: data.scan.files,
            bytes: data.scan.bytes,
            capped: Boolean(data.scan.capped || data.scan.timedOut),
          }
          const prompt = renderFirstPrompt({
            projectPath: ctx.projectPath,
            codeFolder: data.code.abs,
            requirementFile: data.requirement.abs,
            outputDir: output.abs,
            taskId,
          })
          const task = {
            schema: TASK_SCHEMA,
            taskId,
            projectPath: ctx.projectPath,
            projectKey: ctx.projectKey,
            codeFolder: data.code.abs,
            codeFolderRel: data.code.rel,
            requirementFile: data.requirement.abs,
            requirementFileRel: data.requirement.rel,
            requirementName: data.requirementInfo.name,
            requirementSlug: output.slug,
            outputDir: output.abs,
            outputRel,
            createdAt: nowIso(),
            updatedAt: nowIso(),
            promptVersion: prompt.version,
            structureSessionId: null,
            structureSessionStatus: 'idle',
            structureSubmittedAt: null,
            moduleSessions: {},
            source,
          }
          const created = await this.#store.create(task)
          return {
            task: publicTask(created),
            taskCard: prompt.text,
            output: { abs: output.abs, rel: outputRel },
            warnings: data.warnings,
          }
        }
        throw new AppError('OUTPUT_CREATE_FAILED', '无法分配唯一的分析任务，请稍后重试。')
      },
    )
  }

  async state({ taskId } = {}, ctx) {
    return this.#audited(ACTIONS.codeAnalysisState, ctx, { taskId }, async () => {
      const task = await this.#store.get(ctx.projectKey, taskId)
      if (!task) {
        throw new AppError('TASK_NOT_FOUND', '分析任务不存在或已被清理。', { details: { taskId } })
      }
      const now = this.#nowMs()
      let outputStat = null
      try {
        outputStat = await fs.lstat(task.outputDir)
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
      }
      if (!outputStat || !outputStat.isDirectory() || outputStat.isSymbolicLink()) {
        const warnings = [this.#outputMissing(taskId)]
        return {
          task: publicTask(task),
          phase: 'missing',
          structure: { file: '00-代码结构分析.md', exists: false, bytes: 0, mtime: null },
          manifest: { present: false, valid: false, schema: null, generatedAt: null, error: null },
          mode: 'none',
          subfunctions: [],
          counts: { total: 0, done: 0, pending: 0, stalled: 0, warning: 0, unanalyzed: 0 },
          source: { ...task.source, baseline: baselineOf(task.source) },
          output: { abs: task.outputDir, rel: task.outputRel },
          warnings,
          checkedAt: nowIso(),
        }
      }
      const state = await readState(task.outputDir, {
        sessionFor: (dir) => task.moduleSessions?.[dir] || null,
        now,
      })
      const phase = this.#computePhase(task, state, now)
      const counts = { total: state.subfunctions.length, done: 0, pending: 0, stalled: 0, warning: 0, unanalyzed: 0 }
      for (const sub of state.subfunctions) {
        if (counts[sub.status] !== undefined) counts[sub.status] += 1
      }
      return {
        task: publicTask(task),
        phase,
        structure: state.structure,
        manifest: state.manifest,
        mode: state.mode,
        subfunctions: state.subfunctions,
        counts,
        source: { ...task.source, baseline: baselineOf(task.source) },
        output: { abs: task.outputDir, rel: task.outputRel },
        warnings: [...state.warnings, ...(task.source?.capped ? [this.#scanCappedWarning()] : [])],
        checkedAt: nowIso(),
      }
    })
  }

  #outputMissing(taskId) {
    return {
      code: 'OUTPUT_MISSING',
      message: '分析产物目录不存在，可能已手动删除或移动。',
      dir: null,
      file: null,
      level: 'error',
      taskId,
    }
  }

  #scanCappedWarning() {
    return {
      code: 'SCAN_CAPPED',
      message: '代码扫描达到上限，结构统计可能不完整。',
      dir: null,
      file: null,
      level: 'warn',
    }
  }

  #computePhase(task, state, now) {
    if (!state) return 'missing'
    const created = Date.parse(task.createdAt || '')
    const hasStructure = Boolean(state.structure?.exists)
    const status = task.structureSessionStatus
    if (!hasStructure) {
      if (status === 'failed') return 'failed'
      if (status === 'submitted' || status === 'prefilled') {
        const at = Date.parse(task.structureSubmittedAt || task.createdAt || '')
        return Number.isFinite(at) && now - at < LIMITS.codeAnalysisStructureStaleMs ? 'preparing' : 'failed'
      }
      if (Number.isFinite(created) && now - created < 60_000) return 'idle'
      return 'idle'
    }
    if (state.subfunctions.length === 0) {
      return status === 'submitted' || status === 'prefilled' ? 'submitted' : 'idle'
    }
    if (state.subfunctions.some((sub) => sub.status !== 'done')) return 'incomplete'
    return 'ready'
  }

  async modulePrompt({ taskId, dir } = {}, ctx) {
    return this.#audited(ACTIONS.codeAnalysisModulePrompt, ctx, { taskId, dir }, async () => {
      const task = await this.#store.get(ctx.projectKey, taskId)
      if (!task) {
        throw new AppError('TASK_NOT_FOUND', '分析任务不存在或已被清理。', { details: { taskId } })
      }
      let outputStat
      try {
        outputStat = await fs.lstat(task.outputDir)
      } catch {
        outputStat = null
      }
      if (!outputStat || !outputStat.isDirectory()) {
        throw new AppError('TASK_OUTPUT_MISSING', '分析产物目录不存在。', { details: { taskId } })
      }
      let normalized
      try {
        normalized = normalizeRelPath(dir, { maxLength: 300 })
      } catch {
        throw new AppError('MODULE_NOT_FOUND', '子功能模块路径非法。', { details: { dir } })
      }
      const state = await readState(task.outputDir, {
        sessionFor: (name) => task.moduleSessions?.[name] || null,
        now: this.#nowMs(),
      })
      const sub = state.subfunctions.find((item) => item.dir === normalized)
      if (!sub) {
        throw new AppError('MODULE_NOT_FOUND', '子功能模块不存在或尚未写入清单。', { details: { dir: normalized } })
      }
      const warnings = []
      if (!sub.summary?.exists) {
        warnings.push({
          code: 'SUMMARY_MISSING',
          message: `子功能综述文件 ${SUMMARY_FILE} 缺失，只能依据代码文件夹分析。`,
          dir: sub.dir,
          file: null,
          level: 'warn',
        })
      }
      const moduleAbs = path.join(task.outputDir, ...sub.dir.split('/'))
      const interfaceRel = sub.interface?.file || `${sub.dir}/${INTERFACE_FILE}`
      const summaryRel = sub.summary?.file || `${sub.dir}/${SUMMARY_FILE}`
      const outputFile = await resolveOutputFile(task.outputDir, interfaceRel, {
        maxBytes: LIMITS.codeAnalysisMaxReadBytes,
      })
      const prompt = renderModulePrompt({
        projectPath: task.projectPath,
        codeFolder: task.codeFolder,
        requirementFile: task.requirementFile,
        outputDir: task.outputDir,
        taskId: task.taskId,
        moduleDir: moduleAbs,
        summaryFile: path.join(task.outputDir, ...summaryRel.split('/')),
        interfaceFile: path.join(task.outputDir, ...interfaceRel.split('/')),
        baseline: baselineOf(task.source),
      })
      return {
        prompt: prompt.text,
        outputFile: { abs: outputFile.abs, rel: outputFile.rel },
        existing: Boolean(outputFile.exists),
        summary: sub.summary,
        subfunction: sub,
        warnings,
      }
    })
  }

  async recordSession({ taskId, scope, dir, sessionId, status } = {}, ctx) {
    return this.#audited(ACTIONS.codeAnalysisSession, ctx, { taskId, scope, dir }, async () => {
      const current = await this.#store.get(ctx.projectKey, taskId)
      if (!current) {
        throw new AppError('TASK_NOT_FOUND', '分析任务不存在或已被清理。', { details: { taskId } })
      }
      if (typeof sessionId !== 'string' || sessionId.trim() === '' || sessionId.length > 128) {
        throw new AppError('INVALID_INPUT', '会话 ID 非法。')
      }
      const normalizedStatus = normalizeStatus(status)
      if (!normalizedStatus) {
        throw new AppError('INVALID_INPUT', '会话状态非法。')
      }
      const stamp = nowIso()
      if (scope === 'structure') {
        const updated = await this.#store.patch(ctx.projectKey, taskId, (task) => ({
          structureSessionId: sessionId,
          structureSessionStatus: normalizedStatus,
          structureSubmittedAt: task.structureSubmittedAt || stamp,
        }))
        return { task: publicTask(updated) }
      }
      if (scope !== 'module') {
        throw new AppError('INVALID_INPUT', '会话范围非法。')
      }
      let moduleDir
      try {
        moduleDir = normalizeRelPath(dir, { maxLength: 300 })
      } catch {
        throw new AppError('INVALID_INPUT', '子功能模块路径非法。')
      }
      if (!moduleDir.startsWith(`${MODULE_PARENTS.business}/`) && !moduleDir.startsWith(`${MODULE_PARENTS.special}/`)) {
        throw new AppError('INVALID_INPUT', '子功能模块路径不符合目录契约。')
      }
      const updated = await this.#store.patch(ctx.projectKey, taskId, (task) => {
        const previous = task.moduleSessions?.[moduleDir]
        task.moduleSessions = {
          ...(task.moduleSessions || {}),
          [moduleDir]: {
            sessionId,
            status: normalizedStatus,
            submittedAt: previous?.submittedAt || stamp,
            updatedAt: stamp,
          },
        }
      })
      return { task: publicTask(updated) }
    })
  }

  async listTasks(ctx) {
    const tasks = await this.#store.list(ctx.projectKey)
    return { tasks: tasks.slice(0, LIMITS.codeAnalysisTaskListMax).map(publicTask) }
  }
}

export { TASK_ID_PATTERN, REQUIREMENT_EXTENSIONS, MAX_PATH_LENGTH }