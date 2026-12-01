/**
 * Link resolution: turn a pasted Feishu URL/token into a typed document
 * locator with a title, unwrapping wiki links to their real object.
 *
 * `drive +inspect` is the only reliable source of the canonical type/token
 * (short links, wiki nodes and `/docs/` legacy links all normalize there), so
 * this module always asks lark-cli and treats local URL parsing as a fallback
 * hint for error messages.
 */

import { AppError, toAppError } from '../errors.js'
import { DOC_TYPE_LABELS, SUPPORTED_TYPES, docKey, parseLocator } from './link.js'

function flowFor(type) {
  if (type === 'docx' || type === 'doc') return 'doc'
  if (type === 'bitable') return 'base'
  return ''
}

/** `?table=`/`?view=` are only hints: keep well-formed ids, drop anything else. */
function sanitizeHint(value) {
  const text = String(value ?? '').trim()
  return /^[A-Za-z0-9_-]{3,64}$/.test(text) ? text : ''
}

export class FeishuInspector {
  constructor({ runner, logger } = {}) {
    this.runner = runner
    this.logger = logger
  }

  /**
   * Resolve one link or token.
   * @param {{input: string, bareTokenType?: string}} request
   */
  async inspect({ input, bareTokenType = '' } = {}) {
    let locator
    try {
      locator = parseLocator(input, { bareTokenType })
    } catch (error) {
      throw toAppError(error, 'INVALID_INPUT')
    }

    const args = locator.kind === 'url' ? ['drive', '+inspect', '--url', locator.url] : ['drive', '+inspect', '--url', locator.token, '--type', locator.type]
    let data
    try {
      data = await this.runner.runData({ args })
    } catch (error) {
      const mapped = toAppError(error, 'FEISHU_CLI_FAILED')
      mapped.details = { ...(mapped.details || {}), localHint: { type: locator.type, tokenSuffix: locator.token.slice(-6) } }
      throw mapped
    }

    const payload = data && typeof data === 'object' ? data : {}
    const rawType = String(payload.type || locator.type || '').toLowerCase()
    const title = String(payload.title || '')
    const canonicalToken = String(payload.token || locator.token || '')
    const canonicalUrl = String(payload.url || locator.url || '')
    const wikiNode = payload.wiki_node && typeof payload.wiki_node === 'object'
      ? {
          spaceId: String(payload.wiki_node.space_id || ''),
          nodeToken: String(payload.wiki_node.node_token || ''),
          objToken: String(payload.wiki_node.obj_token || ''),
          objType: String(payload.wiki_node.obj_type || '').toLowerCase(),
        }
      : null

    const effectiveType = rawType === 'wiki' && wikiNode?.objType ? wikiNode.objType : rawType
    const effectiveToken = rawType === 'wiki' && wikiNode?.objToken ? wikiNode.objToken : canonicalToken
    const supported = SUPPORTED_TYPES.has(effectiveType)
    const flow = flowFor(effectiveType)

    if (!supported) {
      throw new AppError(
        'FEISHU_UNSUPPORTED',
        `暂不支持该类型：${DOC_TYPE_LABELS[effectiveType] || effectiveType || '未知'}。本插件当前支持飞书文档、旧版文档、多维表格与知识库文档。`,
        {
          status: 400,
          details: { type: effectiveType, title, flow: '' },
        },
      )
    }

    return {
      input: String(input ?? '').trim(),
      source: locator.kind,
      type: effectiveType,
      rawType,
      title,
      token: effectiveToken,
      tokenSuffix: effectiveToken.slice(-6),
      url: canonicalUrl,
      docKey: docKey(effectiveType, effectiveToken),
      label: DOC_TYPE_LABELS[effectiveType] || effectiveType,
      flow,
      wiki: wikiNode && rawType === 'wiki'
        ? { spaceId: wikiNode.spaceId, nodeToken: wikiNode.nodeToken, objToken: wikiNode.objToken, objType: wikiNode.objType }
        : null,
      // Hints carried by `?table=` / `?view=` on a Bitable link. The UI picks
      // them up to preselect the table and load its records right away.
      tableId: flow === 'base' ? sanitizeHint(locator.tableId) : '',
      viewId: flow === 'base' ? sanitizeHint(locator.viewId) : '',
      inspectedAt: new Date().toISOString(),
    }
  }
}