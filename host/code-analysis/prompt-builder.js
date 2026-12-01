/**
 * Renders the two task-card prompts and enforces the size/variable contract.
 */

import { LIMITS } from '../constants.js'
import { AppError } from '../errors.js'
import { FIRST_PROMPT_TEMPLATE, MODULE_PROMPT_TEMPLATE } from './templates.js'

export const PROMPT_VERSION = 'code-analysis.prompt/1'

const PLACEHOLDER = /\{\{([A-Za-z][A-Za-z0-9]*)\}\}/g

function render(template, variables) {
  const values = variables || {}
  const text = String(template).replace(PLACEHOLDER, (_match, name) => {
    const value = values[name]
    if (value === undefined || value === null || String(value).trim() === '') {
      throw new AppError('PROMPT_RENDER_FAILED', `提示词变量 ${name} 缺失。`, { details: { variable: name } })
    }
    return String(value)
  })
  if (text.includes('{{')) {
    throw new AppError('PROMPT_RENDER_FAILED', '提示词仍包含未替换的占位符。')
  }
  const bytes = Buffer.byteLength(text, 'utf8')
  const maxBytes = LIMITS.codeAnalysisPromptMaxBytes
  if (bytes > maxBytes) {
    throw new AppError('PROMPT_TOO_LARGE', `提示词超过 ${Math.floor(maxBytes / 1024)} KiB 上限。`, {
      details: { bytes, maxBytes },
    })
  }
  return { text, bytes, version: PROMPT_VERSION }
}

export function renderFirstPrompt(variables) {
  return render(FIRST_PROMPT_TEMPLATE, variables)
}

export function renderModulePrompt(variables) {
  return render(MODULE_PROMPT_TEMPLATE, variables)
}