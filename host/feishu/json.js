/**
 * Tolerant JSON extraction for lark-cli output.
 *
 * lark-cli prints one JSON envelope for the requested command, but it may be
 * preceded by log lines, may be pretty-printed, and errors carry the envelope
 * on stderr. We therefore scan the text for every top-level JSON value and
 * keep the last one that parses — never trust a fixed line offset.
 */

/** @param {string} text @returns {unknown|null} */
export function parseJsonLoose(text) {
  if (typeof text !== 'string' || text.trim() === '') return null
  try {
    return JSON.parse(text.trim())
  } catch {
    return null
  }
}

/**
 * Find the last complete JSON object/array in a text blob.
 * @param {string} text
 * @returns {{value: unknown, raw: string, start: number, end: number}|null}
 */
export function extractLastJson(text) {
  if (typeof text !== 'string' || text === '') return null

  const whole = parseJsonLoose(text)
  if (whole !== null) return { value: whole, raw: text.trim(), start: 0, end: text.length }

  const found = []
  const length = text.length
  let index = 0
  while (index < length) {
    const open = text.indexOf('{', index)
    const openArray = text.indexOf('[', index)
    let start = -1
    if (open === -1) start = openArray
    else if (openArray === -1) start = open
    else start = Math.min(open, openArray)
    if (start === -1) break

    const end = matchJsonEnd(text, start)
    if (end > start) {
      const raw = text.slice(start, end + 1)
      const value = parseJsonLoose(raw)
      if (value !== null && typeof value === 'object') {
        found.push({ value, raw, start, end })
        index = end + 1
        continue
      }
    }
    index = start + 1
    if (found.length > 200) break
  }
  return found.length ? found[found.length - 1] : null
}

/** Return the index of the bracket that closes the value starting at `start`. */
function matchJsonEnd(text, start) {
  const opening = text[start]
  const closing = opening === '{' ? '}' : ']'
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i += 1) {
    const char = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      continue
    }
    if (char === opening) depth += 1
    else if (char === closing) {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

/**
 * Parse an ndjson artifact written by `lark-cli base ... --format ndjson`.
 * Returns the parsed rows plus the first line that failed to parse (if any).
 * @param {string} text
 * @param {number} limit
 */
export function parseNdjson(text, limit = Number.POSITIVE_INFINITY) {
  const rows = []
  const lines = String(text || '').split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let value
    try {
      value = JSON.parse(trimmed)
    } catch {
      continue
    }
    if (value && typeof value === 'object') rows.push(value)
    if (rows.length >= limit) break
  }
  return rows
}