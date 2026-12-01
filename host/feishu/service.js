/**
 * Feishu document service — the single entry point the HTTP routes and the
 * conversation tools share.
 *
 * Responsibilities, in execution order for every operation:
 *   1. project context (already resolved by the caller from the DSH session)
 *   2. global switch + per-document grant/confirmation gates
 *   3. secure-label policy (best effort; unknown labels follow the setting)
 *   4. lark-cli subprocess through FeishuRunner
 *   5. audit line with token suffix / action / outcome / reason / duration
 *
 * Write operations additionally take a per-document serial queue, enforce the
 * revision-id optimistic lock for documents, and register a rollback credential
 * (server history version for docs; our own snapshot for Bitable records).
 */

import fs from 'node:fs'
import path from 'node:path'

import { ACTIONS, LIMITS } from '../constants.js'
import { AppError, toAppError } from '../errors.js'
import { nowIso, randomId, truncate } from '../utils.js'
import { READ_SCOPES, WRITE_COMMANDS } from './docs.js'
import { convertCellValue, convertRecordFields } from './base.js'
import { DOC_TYPE_LABELS, docKey, tokenSuffix } from './link.js'

const SEARCH_LIMIT_MESSAGE = `关键词检索最多 ${LIMITS.feishuSearchQueryMax} 个字符（飞书接口限制）。请缩短关键词后重试。`

/** Small, non-sensitive descriptor used in audit lines and API responses. */
function descriptor(doc, extra = {}) {
  return {
    type: doc?.type || '',
    token: doc?.token ? tokenSuffix(doc.token) : '',
    title: truncate(String(doc?.title || ''), 80),
    ...extra,
  }
}

export class FeishuService {
  constructor({ store, audit, capability, runner, inspector, docs, base, logger } = {}) {
    this.store = store
    this.audit = audit
    this.capability = capability
    this.runner = runner
    this.inspector = inspector
    this.docs = docs
    this.base = base
    this.logger = logger
    this.locks = new Map()
  }

  // --------------------------------------------------------------- plumbing

  projectOf(project) {
    if (!project || !project.projectKey || !project.hasProject) {
      throw new AppError('NO_PROJECT_CONTEXT', '当前会话没有关联项目目录，飞书文档操作需要项目上下文。', { status: 400 })
    }
    return project
  }

  /** Serialize operations per document so concurrent writes cannot interleave. */
  async withDocLock(key, operation) {
    const previous = this.locks.get(key) || Promise.resolve()
    let run
    const chained = previous.catch(() => {}).then(() => operation())
    run = chained.catch(() => {})
    this.locks.set(key, run)
    try {
      return await chained
    } finally {
      if (this.locks.get(key) === run) this.locks.delete(key)
    }
  }

  async settings() {
    const settings = await this.store.settings()
    if (settings.cliPath !== this.capability.override) this.capability.setOverride(settings.cliPath)
    return settings
  }

  requireEnabled(settings, kind = 'read') {
    if (!settings.enabled) {
      throw new AppError(
        kind === 'read' ? 'FEISHU_READ_DISABLED' : 'FEISHU_WRITE_DISABLED',
        kind === 'read'
          ? '飞书文档能力已在本插件设置中关闭，所有读取操作被拒绝。请到「飞书文档」页打开全局开关。'
          : '飞书文档能力已在本插件设置中关闭，所有写入操作被拒绝。',
        { status: 403 },
      )
    }
  }

  /** Best-effort secure-label gate. Per-document labels are not exposed by the CLI. */
  async secureLabelGate(settings, doc) {
    if (!settings.secureLabelEnabled) return { known: false, level: null, warnings: [] }
    if (settings.labelUnknownPolicy === 'deny') {
      throw new AppError(
        'FEISHU_SECURE_LABEL_DENIED',
        '无法读取该文档的密级标签，而当前策略要求密级未知时拒绝访问。请在设置中调整密级策略。',
        { status: 403, details: { docKey: doc.docKey, policy: settings.labelUnknownPolicy } },
      )
    }
    return {
      known: false,
      level: null,
      warnings: ['无法读取该文档的密级标签（lark-cli 未提供按文档读取密级的接口），已按“密级未知”策略放行。'],
    }
  }

  async requireReadAccess(project, doc, { confirm = false, settings } = {}) {
    const effective = settings || (await this.settings())
    this.requireEnabled(effective, 'read')
    if (effective.requireReadConfirm && !confirm) {
      const confirmed = await this.store.isReadConfirmed(project.projectKey, doc.docKey)
      if (!confirmed) {
        throw new AppError('FEISHU_CONFIRM_REQUIRED', `首次读取“${doc.title || doc.docKey}”需要确认。确认后将记录该项目的读取范围。`, {
          status: 409,
          details: { docKey: doc.docKey, title: doc.title, type: doc.type, kind: 'read-confirm' },
        })
      }
    } else if (confirm) {
      await this.store.confirmRead(project.projectKey, doc.docKey)
    }
    return this.secureLabelGate(effective, doc)
  }

  async grantFor(project, docKeyValue) {
    return this.store.getGrant(project.projectKey, docKeyValue)
  }

  async requireWriteAccess(project, doc, { confirm = false, settings } = {}) {
    const effective = settings || (await this.settings())
    this.requireEnabled(effective, 'write')
    const grant = await this.grantFor(project, doc.docKey)
    if (!grant || grant.level !== 'write') {
      throw new AppError(
        'FEISHU_GRANT_REQUIRED',
        `文档“${doc.title || doc.docKey}”未授权为可写（当前${grant ? '仅只读' : '未授权'}）。请先在“文档授权”区把它设为可写。`,
        { status: 403, details: { docKey: doc.docKey, level: grant?.level || 'none' } },
      )
    }
    if (!confirm) {
      throw new AppError('FEISHU_CONFIRM_REQUIRED', '写操作需要当场确认。请在写操作确认区核对差异后再次提交。', {
        status: 409,
        details: { docKey: doc.docKey, kind: 'write-confirm', level: grant.level },
      })
    }
    return this.secureLabelGate(effective, doc)
  }

  // ------------------------------------------------------------- capability

  async capabilityState({ force = false } = {}) {
    const settings = await this.settings()
    const state = await this.capability.check({ force })
    return { capability: state, settings }
  }

  async state({ project, force = false }) {
    const scoped = this.projectOf(project)
    const { capability, settings } = await this.capabilityState({ force })
    const [grants, recent, rollbacks] = await Promise.all([
      this.store.listGrants(scoped.projectKey),
      this.store.listRecent(),
      this.store.listRollbacks(scoped.projectKey),
    ])
    const audit = this.audit.readRecent ? this.audit.readRecent({ limit: 30, prefix: 'feishu.' }) : []
    return {
      project: { projectPath: scoped.projectPath, projectKey: scoped.projectKey },
      capability,
      settings,
      grants,
      recent,
      rollbacks: rollbacks.map(publicRollback),
      audit,
      limits: {
        searchQueryMax: LIMITS.feishuSearchQueryMax,
        recordInlineMax: LIMITS.feishuRecordInlineMax,
        recordPageMax: LIMITS.feishuRecordPageMax,
        batchWriteMax: LIMITS.feishuBatchWriteMax,
        rollbackHistory: LIMITS.feishuRollbackHistory,
      },
      writeCommands: Object.entries(WRITE_COMMANDS).map(([id, spec]) => ({ id, label: spec.label, risky: Boolean(spec.risky), needs: spec.needs })),
      readScopes: Array.from(READ_SCOPES),
    }
  }

  async updateSettings({ patch = {} } = {}) {
    const allowed = {}
    for (const key of ['enabled', 'requireReadConfirm', 'allowOverwrite', 'secureLabelEnabled', 'secureLabelMaxLevel', 'labelUnknownPolicy', 'cliPath']) {
      if (patch && Object.prototype.hasOwnProperty.call(patch, key)) allowed[key] = patch[key]
    }
    if (Object.prototype.hasOwnProperty.call(allowed, 'cliPath') && allowed.cliPath) {
      const candidate = String(allowed.cliPath).trim()
      if (candidate && !fs.existsSync(candidate)) {
        throw new AppError('INVALID_CONFIG', `指定的 lark-cli 路径不存在：${candidate}`, { status: 400 })
      }
      allowed.cliPath = candidate
    }
    const settings = await this.store.updateSettings(allowed)
    this.capability.setOverride(settings.cliPath)
    return this.audit.track({ action: ACTIONS.feishuSettingsUpdate, details: { keys: Object.keys(allowed) } }, async () => settings)
  }

  // ------------------------------------------------------------- inspection

  async inspect({ input, bareTokenType } = {}) {
    try {
      return await this.inspector.inspect({ input, bareTokenType })
    } catch (error) {
      throw toAppError(error, 'FEISHU_CLI_FAILED')
    }
  }

  async rememberDoc(project, doc, { revisionId = 0 } = {}) {
    await this.store.touchDoc(doc.docKey, {
      token: doc.token,
      type: doc.type,
      title: doc.title,
      tokenSuffix: tokenSuffix(doc.token),
      flow: doc.flow,
      lastRevisionId: revisionId || undefined,
      lastReadAt: nowIso(),
    })
    await this.store.touchRecent({
      docKey: doc.docKey,
      type: doc.type,
      title: doc.title,
      tokenSuffix: tokenSuffix(doc.token),
      url: doc.url,
      projectKey: project.projectKey,
    })
  }

  /** Resolve a request that may reference a document by input or by docKey. */
  async resolveDoc({ input, bareTokenType, docKey: key, project, recordRead = true } = {}) {
    let doc
    if (input && String(input).trim()) {
      doc = await this.inspect({ input, bareTokenType })
    } else if (key) {
      const meta = await this.store.docMeta(String(key))
      if (!meta?.token) {
        throw new AppError('NOT_FOUND', '未找到该文档的本地记录，请重新粘贴链接读取一次。', { status: 404, details: { docKey: key } })
      }
      doc = {
        docKey: String(key),
        type: String(meta.type || ''),
        token: String(meta.token),
        title: String(meta.title || ''),
        url: '',
        flow: String(meta.flow || ''),
        label: '',
      }
    } else {
      throw new AppError('INVALID_INPUT', '请提供飞书文档链接或已读取过的文档。', { status: 400 })
    }
    if (recordRead) await this.rememberDoc(project, doc)
    return doc
  }

  async confirmRead({ project, input, bareTokenType, docKey: key }) {
    const scoped = this.projectOf(project)
    const doc = await this.resolveDoc({ input, bareTokenType, docKey: key, project: scoped, recordRead: false })
    await this.store.confirmRead(scoped.projectKey, doc.docKey)
    this.audit.record({ action: ACTIONS.feishuDocConfirm, outcome: 'ok', project: scoped.projectPath, details: descriptor(doc) })
    return { docKey: doc.docKey, title: doc.title, type: doc.type, confirmedAt: nowIso() }
  }

  // ------------------------------------------------------------- doc search

  async search({ project, query, pageSize = LIMITS.feishuSearchDefaultPageSize, pageToken = '', docTypes = '' } = {}) {
    const scoped = this.projectOf(project)
    const base = { action: ACTIONS.feishuSearch, project: scoped.projectPath, details: { queryLength: String(query || '').length } }
    return this.audit.track(base, async () => {
      const settings = await this.settings()
      this.requireEnabled(settings, 'read')
      const text = String(query || '').trim()
      if (!text) throw new AppError('INVALID_INPUT', '请输入检索关键词。', { status: 400 })
      if (Array.from(text).length > LIMITS.feishuSearchQueryMax) {
        throw new AppError('INVALID_INPUT', SEARCH_LIMIT_MESSAGE, { status: 400, details: { max: LIMITS.feishuSearchQueryMax } })
      }
      const capability = await this.capability.check()
      if (!capability.features?.search) {
        throw new AppError(
          'FEISHU_SCOPE_MISSING',
          '当前飞书登录缺少 search:docs:read 权限，关键词检索不可用。插件不会自动申请额外权限；你可以直接粘贴文档链接打开，或由管理员为该账号补充该权限后重试。',
          { status: 403, details: { scope: 'search:docs:read' } },
        )
      }
      const size = Math.min(LIMITS.feishuSearchPageSize, Math.max(1, Number(pageSize) || LIMITS.feishuSearchDefaultPageSize))
      const args = ['drive', '+search', '--query', text, '--page-size', String(size)]
      if (pageToken) args.push('--page-token', String(pageToken))
      if (docTypes) args.push('--doc-types', String(docTypes))
      const data = await this.runner.runData({ args })
      const items = Array.isArray(data?.results)
        ? data.results
        : Array.isArray(data?.items)
          ? data.items
          : Array.isArray(data)
            ? data
            : []
      const results = items.map((item) => {
        // Drive Search v2 returns `{entity_type, result_meta:{token,doc_types,url,owner_id,update_time_iso}, title_highlighted, summary_highlighted}`.
        // Keep the flat-item shape as a fallback so the mapping survives CLI changes.
        const meta = item?.result_meta ?? item?.meta ?? item ?? {}
        const rawType = String(meta?.doc_types ?? meta?.doc_type ?? meta?.type ?? item?.entity_type ?? '')
        return {
          token: String(meta?.token ?? item?.token ?? meta?.doc_token ?? ''),
          type: rawType.toLowerCase(),
          title: stripHighlight(item?.title_highlighted ?? item?.title ?? item?.name ?? ''),
          summary: truncate(stripHighlight(item?.summary_highlighted ?? item?.summary ?? ''), 160),
          wiki: String(item?.entity_type ?? '').toUpperCase() === 'WIKI',
          url: String(meta?.url ?? item?.url ?? ''),
          editTime: String(meta?.update_time_iso ?? item?.edit_time ?? meta?.modified_time ?? ''),
          ownerId: String(meta?.owner_id ?? item?.owner_id ?? ''),
        }
      })
      base.details = { ...base.details, count: results.length, hasMore: Boolean(data?.has_more) }
      return {
        results,
        hasMore: Boolean(data?.has_more),
        pageToken: String(data?.page_token || ''),
        pageSize: size,
        queryLength: Array.from(text).length,
      }
    })
  }

  // -------------------------------------------------------------- doc read

  async readDoc({ project, input, bareTokenType, docKey: key, scope = 'full', detail = '', format = 'xml', revisionId = 0, startBlockId = '', endBlockId = '', keyword = '', contextBefore, contextAfter, maxDepth, confirm = false } = {}) {
    const scoped = this.projectOf(project)
    const base = { action: ACTIONS.feishuDocRead, project: scoped.projectPath, details: {} }
    return this.audit.track(base, async () => {
      const settings = await this.settings()
      const doc = await this.resolveDoc({ input, bareTokenType, docKey: key, project: scoped, recordRead: false })
      this.requireDocFlow(doc, 'doc')
      base.details = descriptor(doc, { scope })
      const guard = await this.requireReadAccess(scoped, doc, { confirm, settings })
      const result = await this.withDocLock(doc.docKey, () =>
        this.docs.fetch({
          token: doc.token,
          scope,
          detail: detail || undefined,
          format,
          revisionId,
          startBlockId,
          endBlockId,
          keyword,
          contextBefore,
          contextAfter,
          maxDepth,
        }),
      )
      await this.rememberDoc(scoped, doc, { revisionId: result.revisionId })
      base.details = descriptor(doc, { scope, revision: result.revisionId, truncated: result.truncated })
      return {
        doc: {
          docKey: doc.docKey,
          type: doc.type,
          title: doc.title || truncate(result.content, 60),
          tokenSuffix: tokenSuffix(doc.token),
          flow: doc.flow,
          wiki: doc.wiki || null,
        },
        content: result.content,
        outline: result.outline,
        revisionId: result.revisionId,
        truncated: result.truncated,
        contentLength: result.contentLength,
        scope: result.scope,
        detail: result.detail,
        format: result.format,
        tips: result.tips,
        warnings: guard.warnings,
      }
    })
  }

  // ------------------------------------------------------------ doc history

  async docHistory({ project, input, bareTokenType, docKey: key, pageSize, pageToken, confirm = false } = {}) {
    const scoped = this.projectOf(project)
    const base = { action: ACTIONS.feishuDocHistory, project: scoped.projectPath, details: {} }
    return this.audit.track(base, async () => {
      const settings = await this.settings()
      const doc = await this.resolveDoc({ input, bareTokenType, docKey: key, project: scoped, recordRead: false })
      this.requireDocFlow(doc, 'doc')
      base.details = descriptor(doc)
      await this.requireReadAccess(scoped, doc, { confirm, settings })
      const listed = await this.docs.history({ token: doc.token, pageSize, pageToken })
      base.details = descriptor(doc, { count: listed.entries.length })
      return { doc: { docKey: doc.docKey, title: doc.title, type: doc.type, tokenSuffix: tokenSuffix(doc.token) }, ...listed }
    })
  }

  // -------------------------------------------------------------- doc write

  async writeDoc({ project, input, bareTokenType, docKey: key, command, content = '', pattern = '', blockId = '', startBlockId = '', endBlockId = '', srcBlockIds = [], format = 'xml', expectedRevisionId = 0, referenceMap = '', dryRun = false, confirm = false } = {}) {
    const scoped = this.projectOf(project)
    const base = { action: ACTIONS.feishuDocWrite, project: scoped.projectPath, details: { command } }
    return this.audit.track(base, async () => {
      const settings = await this.settings()
      const doc = await this.resolveDoc({ input, bareTokenType, docKey: key, project: scoped, recordRead: false })
      this.requireDocFlow(doc, 'doc')
      base.details = descriptor(doc, { command })
      await this.requireWriteAccess(scoped, doc, { confirm, settings })
      if (command === 'overwrite' && !settings.allowOverwrite) {
        throw new AppError('FEISHU_WRITE_DISABLED', '整篇覆盖默认关闭。如确需整篇替换，请先在设置中开启“允许整篇覆盖”，并在提交时明确确认；默认建议使用块级写入。', {
          status: 403,
          details: { command },
        })
      }

      return this.withDocLock(doc.docKey, async () => {
        const current = await this.docs.fetch({ token: doc.token, scope: 'outline', detail: 'simple', format: 'xml', maxDepth: 1 })
        const currentRevision = Number(current.revisionId) || 0
        const expected = Number(expectedRevisionId) || 0
        if (expected > 0 && currentRevision > 0 && expected !== currentRevision) {
          throw new AppError('FEISHU_REVISION_CONFLICT', `文档已被他人修改（你基于修订 ${expected}，服务端当前为 ${currentRevision}）。请重新读取后再提交，避免覆盖他人的修改。`, {
            status: 409,
            details: { expectedRevisionId: expected, currentRevisionId: currentRevision },
          })
        }

        const contentFile = path.join(this.base.artifactDir, `write-${randomId()}.${format === 'markdown' ? 'md' : 'xml'}`)
        const spec = WRITE_COMMANDS[command] || {}
        const needsContent = Array.isArray(spec.needs) && spec.needs.includes('content')
        if (needsContent) {
          fs.writeFileSync(contentFile, String(content), { encoding: 'utf8', mode: 0o600 })
        }
        try {
          const result = await this.docs.update({
            token: doc.token,
            command,
            content: needsContent ? String(content) : '',
            contentFile,
            pattern,
            blockId,
            startBlockId,
            endBlockId,
            srcBlockIds,
            format,
            revisionId: expected || currentRevision,
            referenceMap: referenceMap || '',
            dryRun,
          })
          if (!result.dryRun && result.result !== 'success' && result.result !== 'partial_success') {
            throw new AppError('FEISHU_CLI_FAILED', `写入未成功（服务端结果：${result.result || 'unknown'}）。`, {
              details: { result: result.result, warnings: result.warnings },
            })
          }

          let rollbackId = ''
          if (!dryRun) {
            const id = randomId()
            await this.store.appendRollback({
              id,
              kind: 'doc',
              action: ACTIONS.feishuDocWrite,
              projectKey: scoped.projectKey,
              projectPath: scoped.projectPath,
              docKey: doc.docKey,
              type: doc.type,
              token: doc.token,
              title: doc.title,
              tokenSuffix: tokenSuffix(doc.token),
              command,
              previousRevisionId: currentRevision,
              revisionId: result.revisionId,
              createdAt: nowIso(),
              status: 'available',
            })
            rollbackId = id
            await this.store.touchDoc(doc.docKey, { lastRevisionId: result.revisionId, lastWriteAt: nowIso() })
          }
          base.details = descriptor(doc, {
            command,
            result: result.result,
            updated: result.updatedBlocksCount,
            revision: result.revisionId,
            dryRun: Boolean(dryRun),
          })
          return {
            doc: { docKey: doc.docKey, title: doc.title, type: doc.type, tokenSuffix: tokenSuffix(doc.token) },
            command,
            result: result.result,
            revisionId: result.revisionId,
            previousRevisionId: currentRevision,
            updatedBlocksCount: result.updatedBlocksCount,
            newBlocks: result.newBlocks,
            warnings: result.warnings,
            rollbackId,
            dryRun: Boolean(dryRun),
            request: result.request ?? [],
          }
        } finally {
          try {
            fs.rmSync(contentFile, { force: true })
          } catch {
            // best effort cleanup
          }
        }
      })
    })
  }

  // ------------------------------------------------------------- doc revert

  async revertDoc({ project, rollbackId, confirm = false } = {}) {
    const scoped = this.projectOf(project)
    const base = { action: ACTIONS.feishuDocRevert, project: scoped.projectPath, details: { rollbackId } }
    return this.audit.track(base, async () => {
      const settings = await this.settings()
      const record = await this.store.getRollback(String(rollbackId || ''))
      if (!record || record.projectKey !== scoped.projectKey) {
        throw new AppError('NOT_FOUND', '未找到对应的回滚凭据。', { status: 404, details: { rollbackId } })
      }
      if (record.status === 'reverted') {
        throw new AppError('FEISHU_ROLLBACK_UNAVAILABLE', '该次写入已经回滚过，回滚凭据只能使用一次。', { status: 409, details: { rollbackId } })
      }
      const doc = { docKey: record.docKey, type: record.type, token: record.token, title: record.title }
      await this.requireWriteAccess(scoped, doc, { confirm, settings })
      return this.withDocLock(doc.docKey, async () => {
        const targetRevision = Number(record.previousRevisionId) || 0
        const version = targetRevision > 0
          ? await this.docs.findVersionByRevision({ token: record.token, revisionId: targetRevision })
          : null
        if (!version) {
          throw new AppError('FEISHU_ROLLBACK_UNAVAILABLE', '无法在服务端历史中找到写入前的修订版本，无法一键还原。可改用「历史版本」手动选择版本回滚。', {
            status: 409,
            details: { rollbackId, previousRevisionId: targetRevision, docKey: record.docKey },
          })
        }
        const result = await this.docs.revert({ token: record.token, historyVersionId: version.historyVersionId })
        const status = result.status
        await this.store.updateRollback(record.id, {
          status: status === 'done' ? 'reverted' : 'reverting',
          revertedAt: nowIso(),
          revertedByRevision: version.revisionId,
          historyVersionId: version.historyVersionId,
          lastTaskId: result.taskId,
        })
        base.details = { ...base.details, status, historyVersionId: version.historyVersionId, revision: version.revisionId }
        return {
          rollbackId: record.id,
          status,
          historyVersionId: version.historyVersionId,
          revertedRevisionId: version.revisionId,
          taskId: result.taskId,
          pollAfterMs: result.pollAfterMs,
        }
      })
    })
  }

  // ---------------------------------------------------------------- grants

  async listGrants({ project } = {}) {
    const scoped = this.projectOf(project)
    const grants = await this.store.listGrants(scoped.projectKey)
    return { grants, project: { projectPath: scoped.projectPath, projectKey: scoped.projectKey } }
  }

  async setGrant({ project, input, bareTokenType, docKey: key, level = 'read' } = {}) {
    const scoped = this.projectOf(project)
    const base = { action: ACTIONS.feishuGrantUpdate, project: scoped.projectPath, details: { level } }
    return this.audit.track(base, async () => {
      const normalized = level === 'write' ? 'write' : 'read'
      if (normalized === 'write') {
        const settings = await this.settings()
        this.requireEnabled(settings, 'write')
      }
      const doc = await this.resolveDoc({ input, bareTokenType, docKey: key, project: scoped, recordRead: false })
      const entry = await this.store.upsertGrant(scoped.projectKey, {
        docKey: doc.docKey,
        type: doc.type,
        title: doc.title,
        token: doc.token,
        tokenSuffix: tokenSuffix(doc.token),
        level: normalized,
      })
      base.details = descriptor(doc, { level: normalized })
      const { token, ...rest } = entry
      return { grant: { ...rest, hasToken: Boolean(doc.token) }, grants: await this.store.listGrants(scoped.projectKey) }
    })
  }

  async removeGrant({ project, docKey: key } = {}) {
    const scoped = this.projectOf(project)
    const base = { action: ACTIONS.feishuGrantUpdate, project: scoped.projectPath, details: { removed: true } }
    return this.audit.track(base, async () => {
      const removed = await this.store.removeGrant(scoped.projectKey, String(key || ''))
      if (!removed) throw new AppError('NOT_FOUND', '未找到该文档的授权记录。', { status: 404 })
      base.details = { docKey: String(key).split(':')[0], removed: true }
      return { removed: true, grants: await this.store.listGrants(scoped.projectKey) }
    })
  }


  /**
   * Guard the doc-only entry points: a Bitable token sent to `docs +fetch`
   * only produces the CLI's raw "Unsupported document type" message, so fail
   * early with an actionable error instead.
   */
  requireDocFlow(doc, expected) {
    const actual = doc.type === 'bitable' ? 'base' : 'doc'
    if (actual === expected) return doc
    const label = DOC_TYPE_LABELS[doc.type] || doc.type
    const title = doc.title || doc.tokenSuffix
    throw new AppError(
      'FEISHU_UNSUPPORTED',
      expected === 'doc'
        ? `「${title}」是${label}，文档读取/写入只支持 docx 与旧版 doc；请切到「多维表格」子页浏览数据表、字段与记录。`
        : `「${title}」是${label}，不是多维表格；多维表格操作只接受 base 链接或 base token。`,
      { status: 400, details: { type: doc.type, flow: actual, expected } },
    )
  }

  // ------------------------------------------------------------------ base

  async resolveBase({ project, input, bareTokenType, docKey: key, confirm } = {}) {
    const doc = await this.resolveDoc({ input, bareTokenType, docKey: key, project, recordRead: false })
    if (doc.type !== 'bitable') {
      throw new AppError(
        'FEISHU_UNSUPPORTED',
        `「${doc.title || doc.tokenSuffix}」是${DOC_TYPE_LABELS[doc.type] || doc.type}，不是多维表格；请在「文档读取」子页读取正文。`,
        { status: 400, details: { type: doc.type, flow: 'doc', expected: 'base' } },
      )
    }
    return doc
  }

  async baseTables({ project, input, bareTokenType, docKey: key, confirm = false } = {}) {
    const scoped = this.projectOf(project)
    const base = { action: ACTIONS.feishuBaseTables, project: scoped.projectPath, details: {} }
    return this.audit.track(base, async () => {
      const settings = await this.settings()
      const doc = await this.resolveBase({ project: scoped, input, bareTokenType, docKey: key })
      base.details = descriptor(doc)
      await this.requireReadAccess(scoped, doc, { confirm, settings })
      const result = await this.base.tables({ token: doc.token })
      await this.rememberDoc(scoped, doc)
      base.details = descriptor(doc, { tables: result.tables.length })
      return { doc: publicDoc(doc), ...result }
    })
  }

  async baseFields({ project, input, bareTokenType, docKey: key, tableId, confirm = false } = {}) {
    const scoped = this.projectOf(project)
    const base = { action: ACTIONS.feishuBaseFields, project: scoped.projectPath, details: { tableId } }
    return this.audit.track(base, async () => {
      const settings = await this.settings()
      const doc = await this.resolveBase({ project: scoped, input, bareTokenType, docKey: key })
      base.details = descriptor(doc, { tableId })
      await this.requireReadAccess(scoped, doc, { confirm, settings })
      if (!tableId) throw new AppError('INVALID_INPUT', '需要提供 tableId。', { status: 400 })
      const indexed = await this.base.fields({ token: doc.token, tableId })
      base.details = descriptor(doc, { tableId, fields: indexed.list.length })
      return { doc: publicDoc(doc), tableId: String(tableId), fields: indexed.list }
    })
  }

  async baseViews({ project, input, bareTokenType, docKey: key, tableId, confirm = false, limit = 100, offset = 0 } = {}) {
    const scoped = this.projectOf(project)
    const base = { action: ACTIONS.feishuBaseViews, project: scoped.projectPath, details: { tableId } }
    return this.audit.track(base, async () => {
      const settings = await this.settings()
      const doc = await this.resolveBase({ project: scoped, input, bareTokenType, docKey: key })
      base.details = descriptor(doc, { tableId })
      await this.requireReadAccess(scoped, doc, { confirm, settings })
      if (!tableId) throw new AppError('INVALID_INPUT', '需要提供 tableId。', { status: 400 })
      const result = await this.base.views({ token: doc.token, tableId, limit, offset })
      return { doc: publicDoc(doc), tableId: String(tableId), ...result }
    })
  }

  async baseRecords({ project, input, bareTokenType, docKey: key, tableId, viewId = '', filter, sort, fieldNames, offset = 0, limit = LIMITS.feishuRecordInlineMax, inlineLimit, confirm = false } = {}) {
    const scoped = this.projectOf(project)
    const base = { action: ACTIONS.feishuBaseRecords, project: scoped.projectPath, details: { tableId } }
    return this.audit.track(base, async () => {
      const settings = await this.settings()
      const doc = await this.resolveBase({ project: scoped, input, bareTokenType, docKey: key })
      base.details = descriptor(doc, { tableId })
      await this.requireReadAccess(scoped, doc, { confirm, settings })
      if (!tableId) throw new AppError('INVALID_INPUT', '需要提供 tableId。', { status: 400 })
      const indexed = await this.base.fields({ token: doc.token, tableId })
      const result = await this.base.records({
        token: doc.token,
        tableId,
        viewId: viewId || undefined,
        filter,
        sort,
        fieldNames: Array.isArray(fieldNames) && fieldNames.length > 0 ? fieldNames : undefined,
        offset,
        limit,
        inlineLimit,
      })
      await this.rememberDoc(scoped, doc)
      base.details = descriptor(doc, { tableId, fetched: result.totalFetched, hasMore: result.hasMore })
      return {
        doc: publicDoc(doc),
        tableId: String(tableId),
        fields: indexed.list,
        records: result.records,
        inlineCount: result.inlineCount,
        recordCount: result.recordCount,
        totalFetched: result.totalFetched,
        hasMore: result.hasMore,
        nextOffset: result.nextOffset,
        offset: result.offset,
        limit: result.limit,
        artifact: result.artifact,
      }
    })
  }

  /**
   * Bitable write entry point.
   * operation: 'create' | 'update' | 'delete' | 'fieldCreate' | 'fieldUpdate'
   */
  async writeBase(request = {}) {
    const scoped = this.projectOf(request.project)
    const operation = String(request.operation || '')
    const base = { action: operation.startsWith('field') ? ACTIONS.feishuBaseFieldWrite : ACTIONS.feishuBaseRecordWrite, project: scoped.projectPath, details: { operation } }
    return this.audit.track(base, async () => {
      const settings = await this.settings()
      const doc = await this.resolveBase({ project: scoped, input: request.input, bareTokenType: request.bareTokenType, docKey: request.docKey })
      base.details = descriptor(doc, { operation, tableId: request.tableId })
      await this.requireWriteAccess(scoped, doc, { confirm: request.confirm, settings })
      const tableId = String(request.tableId || '')
      if (!tableId) throw new AppError('INVALID_INPUT', '需要提供 tableId。', { status: 400 })
      const indexed = await this.base.fields({ token: doc.token, tableId })

      return this.withDocLock(`${doc.docKey}#${tableId}`, async () => {
        const recordRef = {
          kind: 'base',
          action: base.action,
          projectKey: scoped.projectKey,
          projectPath: scoped.projectPath,
          docKey: doc.docKey,
          type: doc.type,
          token: doc.token,
          title: doc.title,
          tokenSuffix: tokenSuffix(doc.token),
          tableId,
          operation,
          createdAt: nowIso(),
          status: 'available',
        }

        if (operation === 'create') {
          const records = normalizeRecords(request.records, indexed)
          const result = await this.base.batchCreate({ token: doc.token, tableId, records })
          const saved = await this.store.appendRollback({
            ...recordRef,
            id: randomId(),
            createdRecordIds: result.created.map((item) => item.recordId).filter(Boolean),
            createdCount: result.count,
          })
          base.details = descriptor(doc, { operation, tableId, created: result.count })
          return { doc: publicDoc(doc), tableId, created: result.created, count: result.count, ignoredFields: result.ignoredFields, rollbackId: saved.id }
        }

        if (operation === 'update') {
          const updatesInput = request.updates && typeof request.updates === 'object' ? request.updates : {}
          const recordIds = Object.keys(updatesInput)
          if (recordIds.length === 0) throw new AppError('INVALID_INPUT', '批量更新需要 {记录ID: {字段: 值}}。', { status: 400 })
          const converted = Object.fromEntries(recordIds.map((id) => [id, convertRecordFields(indexed, updatesInput[id])]))
          const snapshot = await this.base.snapshotRecords({ token: doc.token, tableId, recordIds })
          const result = await this.base.batchUpdate({ token: doc.token, tableId, updates: converted })
          const saved = await this.store.appendRollback({ ...recordRef, id: randomId(), snapshotFile: snapshot.file, snapshotId: snapshot.snapshotId, recordIds })
          base.details = descriptor(doc, { operation, tableId, updated: recordIds.length })
          return { doc: publicDoc(doc), tableId, count: recordIds.length, ignoredFields: result.ignoredFields, rollbackId: saved.id }
        }

        if (operation === 'delete') {
          const recordIds = Array.isArray(request.recordIds) ? request.recordIds.map((id) => String(id)) : []
          if (recordIds.length === 0) throw new AppError('INVALID_INPUT', '删除需要提供 recordIds。', { status: 400 })
          const snapshot = await this.base.snapshotRecords({ token: doc.token, tableId, recordIds })
          const result = await this.base.deleteRecords({ token: doc.token, tableId, recordIds })
          const saved = await this.store.appendRollback({ ...recordRef, id: randomId(), snapshotFile: snapshot.file, snapshotId: snapshot.snapshotId, recordIds })
          base.details = descriptor(doc, { operation, tableId, deleted: recordIds.length })
          return { doc: publicDoc(doc), tableId, deleted: recordIds, count: result.count, rollbackId: saved.id }
        }

        if (operation === 'fieldCreate') {
          const result = await this.base.createField({ token: doc.token, tableId, field: request.field })
          const saved = await this.store.appendRollback({ ...recordRef, id: randomId(), fieldName: String(request.field?.name || ''), note: 'field-create 需人工删除字段才能撤销' })
          base.details = descriptor(doc, { operation, tableId })
          return { doc: publicDoc(doc), tableId, field: result.field, rollbackId: saved.id }
        }

        if (operation === 'fieldUpdate') {
          const fieldId = String(request.fieldId || '')
          if (!fieldId) throw new AppError('INVALID_INPUT', '字段更新需要提供 fieldId。', { status: 400 })
          const previous = indexed.byId.get(fieldId)?.raw
          if (!previous) throw new AppError('NOT_FOUND', '未找到要更新的字段，请刷新字段列表。', { status: 404 })
          const result = await this.base.updateField({ token: doc.token, tableId, fieldId, field: request.field, currentFields: indexed })
          const saved = await this.store.appendRollback({ ...recordRef, id: randomId(), fieldId, previousField: previous, fieldName: String(previous?.name || previous?.field_name || '') })
          base.details = descriptor(doc, { operation, tableId, fieldId })
          return { doc: publicDoc(doc), tableId, field: result.field, rollbackId: saved.id }
        }

        throw new AppError('INVALID_INPUT', `不支持的多维表格写操作：${operation || '(空)'}。`, { status: 400 })
      })
    })
  }

  /** Reverse a Bitable write from its snapshot (Bitable has no one-click revert). */
  async rollbackBase({ project, rollbackId, confirm = false } = {}) {
    const scoped = this.projectOf(project)
    const base = { action: ACTIONS.feishuBaseRollback, project: scoped.projectPath, details: { rollbackId } }
    return this.audit.track(base, async () => {
      const settings = await this.settings()
      const record = await this.store.getRollback(String(rollbackId || ''))
      if (!record || record.projectKey !== scoped.projectKey || record.kind !== 'base') {
        throw new AppError('NOT_FOUND', '未找到对应的多维表格回滚凭据。', { status: 404, details: { rollbackId } })
      }
      if (record.status === 'reverted') {
        throw new AppError('FEISHU_ROLLBACK_UNAVAILABLE', '该次写入已经回滚过。', { status: 409, details: { rollbackId } })
      }
      const doc = { docKey: record.docKey, type: record.type, token: record.token, title: record.title }
      await this.requireWriteAccess(scoped, doc, { confirm, settings })
      const indexed = await this.base.fields({ token: record.token, tableId: record.tableId })
      const result = await this.withDocLock(`${record.docKey}#${record.tableId}`, async () => {
        if (record.operation === 'create') {
          const ids = Array.isArray(record.createdRecordIds) ? record.createdRecordIds : []
          if (ids.length === 0) throw new AppError('FEISHU_ROLLBACK_UNAVAILABLE', '该次写入没有记录新建的记录 ID，无法撤销。', { status: 409 })
          const deleted = await this.base.deleteRecords({ token: record.token, tableId: record.tableId, recordIds: ids })
          return { mode: 'delete-created', count: deleted.count }
        }
        if (record.operation === 'fieldUpdate' && record.previousField) {
          const field = await this.base.updateField({ token: record.token, tableId: record.tableId, fieldId: record.fieldId, field: record.previousField, currentFields: indexed })
          return { mode: 'restore-field', field: field.field }
        }
        if (record.operation === 'fieldCreate') {
          throw new AppError('FEISHU_ROLLBACK_UNAVAILABLE', '字段创建无法自动撤销，请在飞书多维表格中手动删除该字段。', { status: 409, details: { fieldName: record.fieldName } })
        }
        const snapshot = await this.base.readSnapshot(record.snapshotFile)
        const records = Array.isArray(snapshot?.records) ? snapshot.records : []
        if (record.operation === 'update') {
          const updates = {}
          const skipped = []
          for (const item of records) {
            const safe = sanitizeSnapshot(item.fields, indexed, skipped)
            if (Object.keys(safe).length > 0) updates[item.recordId] = safe
          }
          if (Object.keys(updates).length > 0) await this.base.batchUpdate({ token: record.token, tableId: record.tableId, updates })
          return { mode: 'restore-records', count: Object.keys(updates).length, skipped }
        }
        if (record.operation === 'delete') {
          const recordsToRestore = records.map((item) => sanitizeSnapshot(item.fields, indexed))
          const created = []
          for (const chunk of chunkArray(recordsToRestore, LIMITS.feishuBatchWriteMax)) {
            const response = await this.base.batchCreate({ token: record.token, tableId: record.tableId, records: chunk })
            created.push(...response.created)
          }
          return { mode: 'restore-deleted', count: created.length }
        }
        throw new AppError('FEISHU_ROLLBACK_UNAVAILABLE', `该写操作（${record.operation}）暂不支持自动回滚。`, { status: 409 })
      })
      await this.store.updateRollback(record.id, { status: 'reverted', revertedAt: nowIso() })
      base.details = { ...base.details, mode: result.mode, count: result.count }
      return { rollbackId: record.id, ...result }
    })
  }
}

function chunkArray(items, size) {
  const chunks = []
  for (let index = 0; index < items.length; index += size) chunks.push(items.slice(index, index + size))
  return chunks
}

function publicDoc(doc) {
  return {
    docKey: doc.docKey,
    type: doc.type,
    title: doc.title,
    tokenSuffix: tokenSuffix(doc.token),
    flow: doc.flow,
    wiki: doc.wiki || null,
  }
}

function publicRollback(record) {
  const { token, snapshotFile, previousField, ...rest } = record
  return { ...rest, hasSnapshot: Boolean(snapshotFile) }
}

function normalizeRecords(records, indexed) {
  if (!Array.isArray(records) || records.length === 0) {
    throw new AppError('INVALID_INPUT', '批量新建需要提供 records 数组。', { status: 400 })
  }
  if (records.length > LIMITS.feishuBatchWriteMax) {
    throw new AppError('INVALID_INPUT', `单次最多新建 ${LIMITS.feishuBatchWriteMax} 条记录，本次 ${records.length} 条。`, { status: 400 })
  }
  return records.map((item) => convertRecordFields(indexed, item?.fields ?? item))
}

/** Keep only writable fields from a snapshot record; report skipped ones. */
function sanitizeSnapshot(fields, indexed, skipped = []) {
  const output = {}
  for (const [key, value] of Object.entries(fields || {})) {
    const field = indexed.byName.get(key)
    if (!field) {
      skipped.push(key)
      continue
    }
    try {
      output[field.name] = convertCellValue(field.raw, value, field.name)
    } catch {
      skipped.push(key)
    }
  }
  return output
}
/**
 * Drive Search highlights matches by wrapping them in `<h>…</h>`; strip the
 * markup so the panel and the tools show readable titles/snippets.
 */
function stripHighlight(value) {
  return String(value ?? '').replace(/<\/?h>/g, '').replace(/\s+/g, ' ').trim()
}
