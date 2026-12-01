/**
 * Ordinary Feishu documents (docx / legacy doc) through `lark-cli docs`.
 *
 * Read: five scopes (full / outline / section / range / keyword) on top of
 * `docs +fetch`, with the server revision id always returned so the caller can
 * use it as an optimistic lock for the next write.
 *
 * Write: the six block-level commands plus append; whole-document overwrite is
 * deliberately *not* enabled by default and is gated by settings + explicit
 * confirmation at the service layer.
 *
 * Rollback: `docs +history-list` / `+history-revert`, matched on revision id.
 */

import { LIMITS } from '../constants.js'
import { AppError, toAppError } from '../errors.js'
import { truncate } from '../utils.js'

export const READ_SCOPES = new Set(['full', 'outline', 'section', 'range', 'keyword'])
export const DETAIL_LEVELS = new Set(['simple', 'with-ids', 'full'])
export const CONTENT_FORMATS = new Set(['xml', 'markdown'])

/** Write commands this plugin allows, with the arguments each one needs. */
export const WRITE_COMMANDS = Object.freeze({
  append: { label: '追加内容', needs: ['content'] },
  str_replace: { label: '文本替换', needs: ['pattern', 'content'] },
  block_replace: { label: '替换块', needs: ['blockId', 'content'] },
  block_insert_after: { label: '在块后插入', needs: ['blockId', 'content'] },
  block_delete: { label: '删除块', needs: ['blockId'] },
  block_copy_insert_after: { label: '复制块并插入', needs: ['blockId', 'srcBlockIds'] },
  block_move_after: { label: '移动块', needs: ['blockId', 'srcBlockIds'] },
  overwrite: { label: '整篇覆盖', needs: ['content'], risky: true },
})

const HEADING_PATTERNS = [
  /<h([1-9])\b[^>]*>([\s\S]*?)<\/h\1>/gi,
  /^#{1,6}\s+(.+)$/gm,
]

/** Pull a rough outline out of an XML or Markdown body. */
export function extractOutline(content, format = 'xml') {
  const text = String(content || '')
  const items = []
  for (const pattern of HEADING_PATTERNS) {
    pattern.lastIndex = 0
    let match
    while ((match = pattern.exec(text)) !== null) {
      if (format === 'markdown' || pattern === HEADING_PATTERNS[1]) {
        const line = match[0].trim()
        const level = Math.min(6, (line.match(/^#+/) || ['#'])[0].length)
        items.push({ level, text: line.replace(/^#+\s*/, ''), blockId: '' })
      } else {
        items.push({ level: Number(match[1]) || 1, text: stripTags(match[2]).trim(), blockId: '' })
      }
    }
  }
  return items.slice(0, 400)
}

function stripTags(text) {
  return String(text || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ')
}

/** Lightweight guard against returning a body so large it floods the context. */
function boundContent(content, maxChars = LIMITS.feishuDocContentMaxChars) {
  const text = String(content || '')
  return { content: truncate(text, maxChars), truncated: text.length > maxChars, length: text.length }
}

export class FeishuDocs {
  constructor({ runner, logger } = {}) {
    this.runner = runner
    this.logger = logger
  }

  /**
   * @param {{token:string, scope?:string, detail?:string, format?:string,
   *          revisionId?:number, startBlockId?:string, endBlockId?:string,
   *          keyword?:string, contextBefore?:number, contextAfter?:number,
   *          maxDepth?:number}} request
   */
  async fetch(request = {}) {
    const scope = String(request.scope || 'full')
    if (!READ_SCOPES.has(scope)) {
      throw new AppError('INVALID_INPUT', `不支持的读取方式：${scope}。可选 full、outline、section、range、keyword。`, { status: 400 })
    }
    const detail = String(request.detail || (scope === 'full' ? 'simple' : 'with-ids'))
    if (!DETAIL_LEVELS.has(detail)) {
      throw new AppError('INVALID_INPUT', `不支持的 detail：${detail}。可选 simple、with-ids、full。`, { status: 400 })
    }
    const format = String(request.format || 'xml')
    if (!CONTENT_FORMATS.has(format)) {
      throw new AppError('INVALID_INPUT', `不支持的 doc-format：${format}。可选 xml、markdown。`, { status: 400 })
    }

    const args = ['docs', '+fetch', '--doc', String(request.token), '--scope', scope, '--detail', detail, '--doc-format', format]
    if (scope === 'section' || scope === 'keyword') {
      const keyword = String(request.keyword || '').trim()
      if (!keyword) {
        throw new AppError('INVALID_INPUT', scope === 'section' ? '按标题小节读取需要提供标题关键词。' : '按关键词读取需要提供关键词。', { status: 400 })
      }
      args.push('--keyword', keyword)
      if (Number.isFinite(Number(request.contextBefore))) args.push('--context-before', String(Math.max(0, Math.trunc(Number(request.contextBefore)))))
      if (Number.isFinite(Number(request.contextAfter))) args.push('--context-after', String(Math.max(0, Math.trunc(Number(request.contextAfter)))))
    }
    if (scope === 'range') {
      const start = String(request.startBlockId || '').trim()
      const end = String(request.endBlockId || '').trim() || '-1'
      if (!start) throw new AppError('INVALID_INPUT', '按块区间读取需要提供起始块 ID。', { status: 400 })
      args.push('--start-block-id', start, '--end-block-id', end)
    }
    if (scope === 'outline' && Number.isFinite(Number(request.maxDepth))) {
      args.push('--max-depth', String(Math.max(1, Math.trunc(Number(request.maxDepth)))))
    }
    const revisionId = Number.isFinite(Number(request.revisionId)) && Number(request.revisionId) > 0
      ? Math.trunc(Number(request.revisionId))
      : -1
    args.push('--revision-id', String(revisionId))

    let data
    try {
      data = await this.runner.runData({ args, timeoutMs: LIMITS.feishuLongTimeoutMs })
    } catch (error) {
      throw toAppError(error, 'FEISHU_CLI_FAILED')
    }

    const document = data?.document ?? data ?? {}
    const content = typeof document.content === 'string' ? document.content : ''
    const bounded = boundContent(content)
    return {
      documentId: String(document.document_id || request.token || ''),
      revisionId: Number(document.revision_id) || 0,
      content: bounded.content,
      truncated: bounded.truncated,
      contentLength: bounded.length,
      outline: scope === 'outline' ? extractOutline(content, format) : extractOutline(content, format).slice(0, 200),
      referenceMap: document.reference_map ?? null,
      tips: Array.isArray(document.tips) ? document.tips : [],
      scope,
      detail,
      format,
    }
  }

  /** List server-side history entries (newest first). */
  async history({ token, pageSize, pageToken } = {}) {
    const args = ['docs', '+history-list', '--doc', String(token)]
    if (Number.isFinite(Number(pageSize))) {
      args.push('--page-size', String(Math.min(20, Math.max(1, Math.trunc(Number(pageSize))))))
    }
    if (pageToken) args.push('--page-token', String(pageToken))
    const data = await this.runner.runData({ args })
    const entries = Array.isArray(data?.entries) ? data.entries : []
    return {
      entries: entries.map((entry) => ({
        revisionId: Number(entry.revision_id) || 0,
        historyVersionId: String(entry.history_version_id || ''),
        editTime: String(entry.edit_time || ''),
        type: String(entry.type || ''),
        name: String(entry.name || ''),
        description: String(entry.description || ''),
        editorIds: Array.isArray(entry.editor_ids) ? entry.editor_ids : [],
      })),
      hasMore: Boolean(data?.has_more),
      pageToken: String(data?.page_token || ''),
    }
  }

  /**
   * Execute one write command. Content is passed through a temp `@file` because
   * the shared process runner does not feed stdin.
   * @param {{token:string, command:string, content?:string, pattern?:string,
   *          blockId?:string, startBlockId?:string, endBlockId?:string,
   *          srcBlockIds?:string[], format?:string, revisionId?:number,
   *          referenceMap?:string, contentFile:string, dryRun?:boolean}} request
   */
  async update(request = {}) {
    const command = String(request.command || '')
    const spec = WRITE_COMMANDS[command]
    if (!spec) {
      throw new AppError('FEISHU_UNSUPPORTED', `不支持的写入命令：${command || '(空)'}。`, { status: 400 })
    }
    for (const need of spec.needs) {
      if (need === 'content') {
        if (typeof request.content !== 'string' || request.content.length === 0) {
          throw new AppError('INVALID_INPUT', `${spec.label}需要提供内容。`, { status: 400 })
        }
      } else if (need === 'pattern' && !String(request.pattern || '').trim()) {
        throw new AppError('INVALID_INPUT', '文本替换需要提供要替换的原文（pattern）。', { status: 400 })
      } else if (need === 'blockId' && !String(request.blockId || '').trim()) {
        throw new AppError('INVALID_INPUT', `${spec.label}需要提供目标块 ID。`, { status: 400 })
      } else if (need === 'srcBlockIds' && (!Array.isArray(request.srcBlockIds) || request.srcBlockIds.length === 0)) {
        throw new AppError('INVALID_INPUT', `${spec.label}需要提供源块 ID 列表。`, { status: 400 })
      }
    }

    const args = ['docs', '+update', '--doc', String(request.token), '--command', command]
    if (typeof request.content === 'string' && request.content.length > 0) {
      if (!request.contentFile) throw new AppError('INTERNAL', '写入内容缺少临时文件路径。', { status: 500 })
      args.push('--content', `@${request.contentFile}`)
    }
    if (command === 'str_replace') args.push('--pattern', String(request.pattern))
    if (String(request.blockId || '').trim()) args.push('--block-id', String(request.blockId))
    if (String(request.startBlockId || '').trim()) args.push('--start-block-id', String(request.startBlockId))
    if (String(request.endBlockId || '').trim()) args.push('--end-block-id', String(request.endBlockId))
    if (Array.isArray(request.srcBlockIds) && request.srcBlockIds.length > 0) {
      args.push('--src-block-ids', request.srcBlockIds.map((item) => String(item)).join(','))
    }
    const format = String(request.format || 'xml')
    if (!CONTENT_FORMATS.has(format)) {
      throw new AppError('INVALID_INPUT', `不支持的 doc-format：${format}。`, { status: 400 })
    }
    args.push('--doc-format', format)
    if (Number.isFinite(Number(request.revisionId)) && Number(request.revisionId) > 0) {
      args.push('--revision-id', String(Math.trunc(Number(request.revisionId))))
    }
    if (request.referenceMap) args.push('--reference-map', String(request.referenceMap))
    if (request.dryRun) args.push('--dry-run')

    let payload
    try {
      payload = await this.runner.run({ args, timeoutMs: LIMITS.feishuLongTimeoutMs })
    } catch (error) {
      throw toAppError(error, 'FEISHU_CLI_FAILED')
    }

    // `--dry-run` echoes the OpenAPI request instead of a write result.
    if (request.dryRun || payload.raw?.dry_run === true) {
      const data = payload.data ?? {}
      const api = Array.isArray(data.api) ? data.api : []
      return {
        dryRun: true,
        result: 'dry_run',
        command,
        documentId: String(data.document_id || ''),
        request: api.map((entry) => ({
          method: String(entry?.method || ''),
          url: String(entry?.url || ''),
          body: entry?.body ?? null,
        })),
        updatedBlocksCount: 0,
        revisionId: Number(request.revisionId) || 0,
        newBlocks: [],
        warnings: [],
        tips: [],
      }
    }

    const data = payload.data ?? {}
    const document = data?.document ?? {}
    const newBlocks = Array.isArray(document.new_blocks)
      ? document.new_blocks.map((block) => ({
          blockId: String(block.block_id || ''),
          blockType: String(block.block_type || ''),
          blockToken: String(block.block_token || ''),
        }))
      : []
    return {
      result: String(data?.result || ''),
      updatedBlocksCount: Number(data?.updated_blocks_count) || 0,
      revisionId: Number(document.revision_id) || 0,
      newBlocks,
      warnings: Array.isArray(data?.warnings) ? data.warnings : [],
      tips: Array.isArray(data?.tips) ? data.tips : [],
      command,
    }
  }

  /** Ask the server to revert to one history version. */
  async revert({ token, historyVersionId, waitTimeoutMs = 30_000 } = {}) {
    const version = String(historyVersionId || '').trim()
    if (!version) throw new AppError('INVALID_INPUT', '回滚需要提供 history-version-id（可先用历史列表查询）。', { status: 400 })
    const timeout = Math.min(30_000, Math.max(0, Number(waitTimeoutMs) || 30_000))
    const data = await this.runner.runData({
      args: ['docs', '+history-revert', '--doc', String(token), '--history-version-id', version, '--wait-timeout-ms', String(timeout)],
      timeoutMs: LIMITS.feishuLongTimeoutMs,
    })
    return {
      taskId: String(data?.task_id || ''),
      status: String(data?.status || ''),
      historyVersionId: String(data?.history_version_id || version),
      pollAfterMs: Number(data?.poll_after_ms) || 0,
    }
  }

  /**
   * Find the history version id that corresponds to a document revision.
   * Pages through `+history-list` at most `maxPages` times.
   */
  async findVersionByRevision({ token, revisionId, maxPages = 10 } = {}) {
    const target = Number(revisionId) || 0
    if (!target) return null
    let pageToken = ''
    for (let page = 0; page < maxPages; page += 1) {
      const listed = await this.history({ token, pageSize: 20, pageToken })
      const hit = listed.entries.find((entry) => entry.revisionId === target)
      if (hit) return hit
      if (!listed.hasMore || !listed.pageToken) return null
      pageToken = listed.pageToken
    }
    return null
  }
}