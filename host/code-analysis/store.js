/**
 * Persistent task records for the code-analysis feature.
 *
 * One JSON file per plugin data directory. Writes are serialized and atomic;
 * a corrupt file is quarantined instead of crashing the panel. Records are
 * partitioned by `projectKey` so two projects never see each other's tasks.
 */

import fs from 'node:fs/promises'
import path from 'node:path'

import { LIMITS } from '../constants.js'
import { AppError } from '../errors.js'
import { ensurePrivateDir, isPlainObject, readJsonFile, writeJsonFileAtomic } from '../utils.js'

export const TASKS_SCHEMA = 'dsh-code-analysis.tasks/1'
export const TASK_SCHEMA = 'dsh-code-analysis.task/1'

const clone = (value) => structuredClone(value)

export class CodeAnalysisStore {
  #file
  #logger
  #limit
  #clock
  #queue = Promise.resolve()
  #doc = null

  constructor({ file, logger, limit = LIMITS.codeAnalysisTasksMax, clock = () => new Date() }) {
    if (!file) throw new Error('CodeAnalysisStore requires a file path')
    this.#file = file
    this.#logger = logger
    this.#limit = limit
    this.#clock = clock
  }

  #emptyDoc() {
    return { schema: TASKS_SCHEMA, tasks: [] }
  }

  #stamp() {
    const value = this.#clock()
    return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
  }

  async #quarantine(reason) {
    const stamp = this.#stamp().replace(/[:.]/g, '-')
    const broken = `${this.#file}.broken-${stamp}`
    try {
      await fs.rename(this.#file, broken)
      this.#logger?.warn?.(`code-analysis tasks quarantined: ${reason} -> ${broken}`)
    } catch (error) {
      this.#logger?.warn?.(`code-analysis tasks quarantine failed: ${error?.message || error}`)
    }
    this.#doc = this.#emptyDoc()
    await this.#write()
    return this.#doc
  }

  async #load() {
    if (this.#doc) return this.#doc
    await ensurePrivateDir(path.dirname(this.#file))
    let raw
    try {
      raw = await readJsonFile(this.#file, null)
    } catch (error) {
      if (error?.code === 'DATA_CORRUPT') return this.#quarantine('json')
      this.#logger?.warn?.(`code-analysis tasks read failed: ${error?.message || error}`)
      raw = null
    }
    if (raw === null || raw === undefined) {
      this.#doc = this.#emptyDoc()
      return this.#doc
    }
    if (!isPlainObject(raw) || raw.schema !== TASKS_SCHEMA || !Array.isArray(raw.tasks)) {
      return this.#quarantine('schema')
    }
    this.#doc = { schema: TASKS_SCHEMA, tasks: raw.tasks.filter((task) => isPlainObject(task) && typeof task.taskId === 'string') }
    return this.#doc
  }

  async #write() {
    writeJsonFileAtomic(this.#file, this.#doc, 0o600)
  }

  #run(operation) {
    const next = this.#queue.then(operation, operation)
    this.#queue = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  async list(projectKey) {
    const doc = await this.#load()
    return doc.tasks
      .filter((task) => task.projectKey === projectKey)
      .sort((left, right) => String(right.updatedAt || right.createdAt || '').localeCompare(String(left.updatedAt || left.createdAt || '')))
      .map(clone)
  }

  async get(projectKey, taskId) {
    const doc = await this.#load()
    const task = doc.tasks.find((item) => item.projectKey === projectKey && item.taskId === taskId)
    return task ? clone(task) : null
  }

  async create(task) {
    return this.#run(async () => {
      const doc = await this.#load()
      if (doc.tasks.some((item) => item.taskId === task.taskId)) {
        throw new AppError('CONFLICT', '分析任务 ID 冲突，请重试。', { details: { taskId: task.taskId } })
      }
      const record = { ...clone(task), schema: TASK_SCHEMA }
      doc.tasks.unshift(record)
      if (doc.tasks.length > this.#limit) {
        doc.tasks.sort((left, right) => String(right.updatedAt || right.createdAt || '').localeCompare(String(left.updatedAt || left.createdAt || '')))
        doc.tasks.length = this.#limit
      }
      await this.#write()
      return clone(record)
    })
  }

  async patch(projectKey, taskId, mutate) {
    return this.#run(async () => {
      const doc = await this.#load()
      const index = doc.tasks.findIndex((item) => item.projectKey === projectKey && item.taskId === taskId)
      if (index < 0) {
        throw new AppError('TASK_NOT_FOUND', '分析任务不存在或已被清理。', { details: { taskId } })
      }
      const draft = clone(doc.tasks[index])
      const result = await mutate(draft)
      const next = isPlainObject(result) ? { ...draft, ...result } : draft
      next.updatedAt = this.#stamp()
      doc.tasks[index] = next
      await this.#write()
      return clone(next)
    })
  }
}