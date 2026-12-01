/**
 * Feishu URL / token parsing.
 *
 * Users paste links like `https://acme.feishu.cn/docx/<token>?from=...`,
 * `https://acme.larksuite.com/wiki/<token>`, or bare tokens. This module turns
 * any of them into the (type, token) pair lark-cli expects and defines the
 * stable document key used by grants, snapshots and audit records.
 */

const URL_PATTERN = /https?:\/\/[^\s<>"'）)】]+/i
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{6,64}$/

/** Feishu / Lark path segment -> lark-cli `--type` value. */
const PATH_TYPES = {
  docx: 'docx',
  docs: 'doc',
  doc: 'doc',
  base: 'bitable',
  bitable: 'bitable',
  wiki: 'wiki',
  sheets: 'sheet',
  sheet: 'sheet',
  mindnotes: 'mindnote',
  mindnote: 'mindnote',
  slides: 'slides',
  file: 'file',
  folder: 'folder',
}

export const DOC_TYPE_LABELS = {
  docx: '飞书文档',
  doc: '旧版文档',
  bitable: '多维表格',
  wiki: '知识库文档',
  sheet: '电子表格',
  mindnote: '思维笔记',
  slides: '幻灯片',
  file: '云空间文件',
  folder: '云空间文件夹',
}

/** Types this plugin can actually work with. */
export const SUPPORTED_TYPES = new Set(['docx', 'doc', 'bitable', 'wiki'])

/**
 * Pull the first URL out of arbitrary pasted text.
 * @param {string} text
 * @returns {string} url or empty string
 */
export function extractUrl(text) {
  const raw = String(text ?? '').trim()
  if (!raw) return ''
  const match = URL_PATTERN.exec(raw)
  return match ? match[0].replace(/[.,;:!?]+$/, '') : ''
}

/**
 * Parse a Feishu URL into its path type and token.
 * @param {string} url
 * @returns {{url: string, host: string, type: string, token: string, fragment: string}|null}
 */
export function parseFeishuUrl(url) {
  const value = String(url ?? '').trim()
  if (!value) return null
  let parsed
  try {
    parsed = new URL(value)
  } catch {
    return null
  }
  const host = parsed.hostname.toLowerCase()
  if (!/(feishu\.cn|larksuite\.com|larkoffice\.com|doubao\.com)$/.test(host)) {
    // Still allow feishu-like hosts such as tenant.feishu.cn subdomains, which
    // the regex above already covers; unknown hosts are rejected on purpose.
    return null
  }
  const segments = parsed.pathname.split('/').filter(Boolean)
  if (segments.length < 2) return null
  // Bitable links often carry the open table/view: /base/<token>?table=tbl..&view=vew..
  // They are hints for the UI, never used as the document identity.
  const tableId = (parsed.searchParams.get('table') || parsed.searchParams.get('table_id') || '').trim()
  const viewId = (parsed.searchParams.get('view') || parsed.searchParams.get('view_id') || '').trim()
  // Accept an optional leading locale/space prefix: /space/<x>/docx/<token>.
  for (let index = segments.length - 2; index >= 0; index -= 1) {
    const type = PATH_TYPES[segments[index].toLowerCase()]
    const token = segments[index + 1]
    if (type && token) {
      return { url: value, host, type, token, fragment: parsed.hash.replace(/^#/, ''), tableId, viewId }
    }
  }
  return null
}

/**
 * Resolve user input (URL, pasted text containing a URL, or bare token) to a
 * typed locator. `bareTokenType` is required when only a token was given.
 * @param {string} input
 * @param {{bareTokenType?: string}} [options]
 */
export function parseLocator(input, { bareTokenType = '' } = {}) {
  const text = String(input ?? '').trim().replace(/^["'<]|["'>]$/g, '')
  if (!text) {
    const error = new Error('请输入飞书文档链接或 token。')
    error.code = 'INVALID_INPUT'
    throw error
  }
  const url = extractUrl(text)
  if (url) {
    const parsed = parseFeishuUrl(url)
    if (!parsed) {
      const error = new Error('无法识别的飞书链接。请粘贴 feishu.cn 文档、多维表格或知识库链接。')
      error.code = 'FEISHU_UNSUPPORTED'
      throw error
    }
    return {
      kind: 'url',
      input: text,
      url: parsed.url,
      type: parsed.type,
      token: parsed.token,
      fragment: parsed.fragment,
      host: parsed.host,
      tableId: parsed.tableId || '',
      viewId: parsed.viewId || '',
    }
  }
  if (text.includes('/') || /\s/.test(text)) {
    const error = new Error('无法识别的文档地址：既不是完整飞书链接，也不是纯 token。')
    error.code = 'FEISHU_UNSUPPORTED'
    throw error
  }
  const type = String(bareTokenType || '').trim().toLowerCase()
  if (!PATH_TYPES[type]) {
    const error = new Error('使用裸 token 时必须指定文档类型（docx、doc、bitable、wiki 等）。')
    error.code = 'INVALID_INPUT'
    throw error
  }
  if (!TOKEN_PATTERN.test(text)) {
    const error = new Error('token 格式不正确，请检查后重试。')
    error.code = 'INVALID_INPUT'
    throw error
  }
  return { kind: 'token', input: text, url: '', type, token: text, fragment: '', host: '', tableId: '', viewId: '' }
}

/** Stable key for grants: `<type>:<token>` (wiki stays wiki until unwrapped). */
export function docKey(type, token) {
  return `${String(type || '').toLowerCase()}:${String(token || '')}`
}

/** Short display form for audit/log disclosure (last 6 characters). */
export function tokenSuffix(token) {
  const value = String(token || '')
  return value.length <= 6 ? value : value.slice(-6)
}