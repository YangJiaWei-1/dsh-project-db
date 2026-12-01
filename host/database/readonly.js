/**
 * Read-only SQL validation.
 *
 * This is the host-side gate in front of every SQL statement (panel + tools).
 * It is intentionally conservative: values inside strings/comments/identifiers
 * are masked before keyword checks, statements are split on top-level
 * semicolons, and MySQL executable comments (`/*! ... *\/`) are rejected.
 *
 * The gate is layered with the database account's own privileges and the
 * read-only session set by the adapters. None of the layers is optional.
 */

import { AppError } from '../errors.js'
import { LIMITS } from '../constants.js'

const ALLOWED_FIRST_KEYWORDS = new Set(['select', 'with', 'show', 'describe', 'desc', 'explain', 'table', 'values'])

const FORBIDDEN_WORDS = [
  // Data modification (INSERT/REPLACE are handled separately because they
  // also exist as scalar string functions).
  'update',
  'delete',
  'merge',
  'upsert',
  // DDL / DCL
  'create',
  'alter',
  'drop',
  'truncate',
  'grant',
  'revoke',
  // Transaction / session / lock control
  'set',
  'reset',
  'begin',
  'start',
  'commit',
  'rollback',
  'savepoint',
  'release',
  'lock',
  'unlock',
  // Maintenance and admin
  'analyze',
  'vacuum',
  'refresh',
  'cluster',
  'reindex',
  'discard',
  'checkpoint',
  'listen',
  'notify',
  'unlisten',
  'load',
  'handler',
  'rename',
  'optimize',
  'repair',
  'flush',
  'kill',
  'shutdown',
  'install',
  'uninstall',
  'use',
  'prepare',
  'deallocate',
  'declare',
  'fetch',
  'move',
  'close',
  'open',
  'call',
  'execute',
  'exec',
  'do',
  'copy',
  'reassign',
]

const FORBIDDEN_WORD_PATTERN = new RegExp(`\\b(${[...new Set(FORBIDDEN_WORDS)].join('|')})\\b`, 'i')
const WRITE_INTO_PATTERN = /\b(insert\s+(ignore\s+)?into|replace\s+into|merge\s+into)\b/i
const SYSTEM_FUNCTION_PATTERN =
  /\b(pg_read_file|pg_read_binary_file|pg_ls_dir|pg_stat_file|lo_import|lo_export|dblink|load_file|pg_logdir_ls)\s*\(/i
const MYSQL_LOCKING_PATTERN = /\b(for\s+update|for\s+share|lock\s+in\s+share\s+mode)\b/i
const PG_WRITE_INTO_PATTERN = /\binto\b/i
const MYSQL_INTO_PATTERN = /\binto\s+(outfile|dumpfile|@)/i

function snippet(text) {
  return String(text).replace(/\s+/g, ' ').trim().slice(0, 160)
}

/**
 * Split SQL into statements, masking comments/strings/identifiers.
 * @param {string} sql
 * @param {'mysql'|'postgres'} engine
 * @returns {{raw: string, masked: string, executableComment: boolean}[]}
 */
export function splitStatements(sql, engine) {
  if (typeof sql !== 'string') {
    throw new AppError('INVALID_INPUT', 'SQL 必须是字符串。')
  }
  if (Buffer.byteLength(sql, 'utf8') > LIMITS.maxSqlBytes) {
    throw new AppError('QUERY_LIMIT_EXCEEDED', `SQL 超过 ${Math.round(LIMITS.maxSqlBytes / 1024)} KiB 上限。`)
  }
  const statements = []
  const length = sql.length
  let start = 0
  let masked = ''
  let i = 0
  let executableComment = false

  const push = (end) => {
    const raw = sql.slice(start, end)
    if (masked.replace(/\s+/g, '') !== '') {
      statements.push({ raw, masked, executableComment })
    }
    executableComment = false
    masked = ''
  }

  while (i < length) {
    const ch = sql[i]
    const next = sql[i + 1]

    if (ch === '-' && next === '-') {
      // MySQL requires whitespace after `--`; PostgreSQL does not.
      const isComment = engine !== 'mysql' || i + 2 >= length || /\s/.test(sql[i + 2])
      if (isComment) {
        while (i < length && sql[i] !== '\n') i += 1
        masked += ' '
        continue
      }
    }

    if (ch === '#' && engine === 'mysql') {
      while (i < length && sql[i] !== '\n') i += 1
      masked += ' '
      continue
    }

    if (ch === '/' && next === '*') {
      if (sql[i + 2] === '!') executableComment = true
      const end = sql.indexOf('*/', i + 2)
      if (end < 0) {
        i = length
        masked += ' '
        break
      }
      i = end + 2
      masked += ' '
      continue
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      i += 1
      masked += ' '
      while (i < length) {
        const current = sql[i]
        if (current === '\\' && quote === "'" && engine === 'mysql') {
          i += 2
          continue
        }
        if (current === quote) {
          if (sql[i + 1] === quote) {
            i += 2
            continue
          }
          i += 1
          break
        }
        i += 1
      }
      masked += ' '
      continue
    }

    if (ch === '$' && engine === 'postgres') {
      const match = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i))
      if (match) {
        const tag = match[0]
        const end = sql.indexOf(tag, i + tag.length)
        if (end >= 0) {
          i = end + tag.length
          masked += ' '
          continue
        }
      }
    }

    if (ch === ';') {
      push(i)
      i += 1
      start = i
      continue
    }

    masked += ch
    i += 1
  }
  push(length)
  return statements
}

function firstKeyword(masked) {
  const match = /^[\s(]*([A-Za-z_]+)/.exec(masked)
  return match ? match[1].toLowerCase() : ''
}

/**
 * Validate SQL as read-only for the given engine.
 * @returns {{statements: string[], count: number}}
 * @throws {AppError} READONLY_VIOLATION / QUERY_LIMIT_EXCEEDED / INVALID_INPUT
 */
export function assertReadonlySql(sql, engine) {
  if (engine !== 'mysql' && engine !== 'postgres') {
    throw new AppError('INVALID_INPUT', '不支持的数据库引擎。')
  }
  const parsed = splitStatements(sql, engine)
  if (parsed.length === 0) {
    throw new AppError('INVALID_INPUT', '没有可执行的 SQL 语句。')
  }
  if (parsed.length > LIMITS.maxStatements) {
    throw new AppError('QUERY_LIMIT_EXCEEDED', `单次最多执行 ${LIMITS.maxStatements} 条语句。`, {
      details: { statementCount: parsed.length },
    })
  }

  parsed.forEach((statement, index) => {
    const reject = (reason) => {
      throw new AppError('READONLY_VIOLATION', `第 ${index + 1} 条语句不是只读查询：${reason}`, {
        details: { statementIndex: index, reason, snippet: snippet(statement.raw) },
      })
    }
    if (statement.executableComment) {
      reject('不允许 MySQL 可执行注释（/*! ... */）。')
    }
    const keyword = firstKeyword(statement.masked)
    if (!keyword) reject('无法识别语句类型。')
    if (!ALLOWED_FIRST_KEYWORDS.has(keyword)) {
      reject(`仅允许 SELECT / WITH / SHOW / DESCRIBE / EXPLAIN / TABLE / VALUES，检测到 ${keyword.toUpperCase()}。`)
    }
    const forbidden = FORBIDDEN_WORD_PATTERN.exec(statement.masked)
    if (forbidden) {
      reject(`包含非只读关键字 ${forbidden[1].toUpperCase()}。`)
    }
    if (WRITE_INTO_PATTERN.test(statement.masked)) {
      reject('包含写入型语句（INSERT/REPLACE/MERGE）。')
    }
    if (SYSTEM_FUNCTION_PATTERN.test(statement.masked)) {
      reject('不允许调用文件系统或外部访问类函数。')
    }
    if (MYSQL_LOCKING_PATTERN.test(statement.masked)) {
      reject('不允许加锁读取（FOR UPDATE / FOR SHARE / LOCK IN SHARE MODE）。')
    }
    if (engine === 'mysql' && MYSQL_INTO_PATTERN.test(statement.masked)) {
      reject('不允许 SELECT ... INTO OUTFILE/DUMPFILE/变量。')
    }
    if (engine === 'postgres' && PG_WRITE_INTO_PATTERN.test(statement.masked)) {
      reject('不允许 SELECT ... INTO（会创建新表）。')
    }
  })

  return { statements: parsed.map((statement) => statement.raw.trim()), count: parsed.length }
}

export function isReadonlySql(sql, engine) {
  try {
    assertReadonlySql(sql, engine)
    return true
  } catch {
    return false
  }
}

/** Session-level read-only statements executed on every fresh connection. */
export function readonlySessionSql(engine) {
  return engine === 'mysql' ? 'SET SESSION TRANSACTION READ ONLY' : 'SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY'
}