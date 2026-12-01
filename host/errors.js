/**
 * Error model shared by host routes, tools and services.
 *
 * Every user-visible failure is an AppError with a stable machine code, a
 * coarse category (used for colour/labels in the UI) and a safe message.
 * Driver and OS errors are mapped here so that a password or connection
 * string can never leak into a response or an audit line.
 */

export const ERROR_CODES = Object.freeze({
  INVALID_INPUT: 'INVALID_INPUT',
  INVALID_CONFIG: 'INVALID_CONFIG',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NO_PROJECT_CONTEXT: 'NO_PROJECT_CONTEXT',
  PROJECT_NOT_ALLOWED: 'PROJECT_NOT_ALLOWED',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  PATH_NOT_ALLOWED: 'PATH_NOT_ALLOWED',
  PATH_NOT_EMPTY: 'PATH_NOT_EMPTY',
  DRIVER_MISSING: 'DRIVER_MISSING',
  DB_CONNECT_FAILED: 'DB_CONNECT_FAILED',
  DB_AUTH_FAILED: 'DB_AUTH_FAILED',
  DB_CERT_FAILED: 'DB_CERT_FAILED',
  DB_PERMISSION_DENIED: 'DB_PERMISSION_DENIED',
  DB_TIMEOUT: 'DB_TIMEOUT',
  DB_NETWORK: 'DB_NETWORK',
  DB_ERROR: 'DB_ERROR',
  READONLY_VIOLATION: 'READONLY_VIOLATION',
  QUERY_LIMIT_EXCEEDED: 'QUERY_LIMIT_EXCEEDED',
  EXPORT_LIMIT_EXCEEDED: 'EXPORT_LIMIT_EXCEEDED',
  ANALYSIS_LIMIT_EXCEEDED: 'ANALYSIS_LIMIT_EXCEEDED',
  UNSUPPORTED: 'UNSUPPORTED',
  GIT_MISSING: 'GIT_MISSING',
  GIT_URL_INVALID: 'GIT_URL_INVALID',
  GIT_CLONE_FAILED: 'GIT_CLONE_FAILED',
  GIT_CANCELLED: 'GIT_CANCELLED',
  CLONE_BUSY: 'CLONE_BUSY',
  FEISHU_CLI_MISSING: 'FEISHU_CLI_MISSING',
  FEISHU_CLI_FAILED: 'FEISHU_CLI_FAILED',
  FEISHU_AUTH_REQUIRED: 'FEISHU_AUTH_REQUIRED',
  FEISHU_SCOPE_MISSING: 'FEISHU_SCOPE_MISSING',
  FEISHU_OUTPUT_INVALID: 'FEISHU_OUTPUT_INVALID',
  FEISHU_UNSUPPORTED: 'FEISHU_UNSUPPORTED',
  FEISHU_CONFIRM_REQUIRED: 'FEISHU_CONFIRM_REQUIRED',
  FEISHU_GRANT_REQUIRED: 'FEISHU_GRANT_REQUIRED',
  FEISHU_READ_DISABLED: 'FEISHU_READ_DISABLED',
  FEISHU_WRITE_DISABLED: 'FEISHU_WRITE_DISABLED',
  FEISHU_REVISION_CONFLICT: 'FEISHU_REVISION_CONFLICT',
  FEISHU_SECURE_LABEL_DENIED: 'FEISHU_SECURE_LABEL_DENIED',
  FEISHU_FIELD_TYPE_MISMATCH: 'FEISHU_FIELD_TYPE_MISMATCH',
  FEISHU_SNAPSHOT_TOO_LARGE: 'FEISHU_SNAPSHOT_TOO_LARGE',
  FEISHU_ARTIFACT_TOO_LARGE: 'FEISHU_ARTIFACT_TOO_LARGE',
  FEISHU_ROLLBACK_UNAVAILABLE: 'FEISHU_ROLLBACK_UNAVAILABLE',
  FEISHU_TIMEOUT: 'FEISHU_TIMEOUT',
  CODE_ANALYSIS_INPUT_REQUIRED: 'CODE_ANALYSIS_INPUT_REQUIRED',
  CODE_FOLDER_NOT_FOUND: 'CODE_FOLDER_NOT_FOUND',
  CODE_FOLDER_NOT_DIR: 'CODE_FOLDER_NOT_DIR',
  CODE_FOLDER_OUTSIDE_PROJECT: 'CODE_FOLDER_OUTSIDE_PROJECT',
  CODE_FOLDER_IS_OUTPUT: 'CODE_FOLDER_IS_OUTPUT',
  REQUIREMENT_FILE_INVALID: 'REQUIREMENT_FILE_INVALID',
  REQUIREMENT_TOO_LARGE: 'REQUIREMENT_TOO_LARGE',
  OUTPUT_CREATE_FAILED: 'OUTPUT_CREATE_FAILED',
  TASK_NOT_FOUND: 'TASK_NOT_FOUND',
  TASK_OUTPUT_MISSING: 'TASK_OUTPUT_MISSING',
  MODULE_NOT_FOUND: 'MODULE_NOT_FOUND',
  PROMPT_TOO_LARGE: 'PROMPT_TOO_LARGE',
  PROMPT_RENDER_FAILED: 'PROMPT_RENDER_FAILED',
  PATH_ESCAPE: 'PATH_ESCAPE',
  BROWSE_LIMIT_EXCEEDED: 'BROWSE_LIMIT_EXCEEDED',
  DATA_CORRUPT: 'DATA_CORRUPT',
  BUSY: 'BUSY',
  INTERNAL: 'INTERNAL',
})

const DEFAULT_STATUS = Object.freeze({
  INVALID_INPUT: 400,
  INVALID_CONFIG: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NO_PROJECT_CONTEXT: 409,
  PROJECT_NOT_ALLOWED: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  PATH_NOT_ALLOWED: 400,
  PATH_NOT_EMPTY: 409,
  DRIVER_MISSING: 503,
  DB_CONNECT_FAILED: 502,
  DB_AUTH_FAILED: 502,
  DB_CERT_FAILED: 502,
  DB_PERMISSION_DENIED: 403,
  DB_TIMEOUT: 504,
  DB_NETWORK: 502,
  DB_ERROR: 502,
  READONLY_VIOLATION: 400,
  QUERY_LIMIT_EXCEEDED: 413,
  EXPORT_LIMIT_EXCEEDED: 413,
  ANALYSIS_LIMIT_EXCEEDED: 413,
  UNSUPPORTED: 400,
  GIT_MISSING: 503,
  GIT_URL_INVALID: 400,
  GIT_CLONE_FAILED: 502,
  GIT_CANCELLED: 409,
  CLONE_BUSY: 429,
  FEISHU_CLI_MISSING: 503,
  FEISHU_CLI_FAILED: 502,
  FEISHU_AUTH_REQUIRED: 401,
  FEISHU_SCOPE_MISSING: 403,
  FEISHU_OUTPUT_INVALID: 502,
  FEISHU_UNSUPPORTED: 400,
  FEISHU_CONFIRM_REQUIRED: 409,
  FEISHU_GRANT_REQUIRED: 403,
  FEISHU_READ_DISABLED: 403,
  FEISHU_WRITE_DISABLED: 403,
  FEISHU_REVISION_CONFLICT: 409,
  FEISHU_SECURE_LABEL_DENIED: 403,
  FEISHU_FIELD_TYPE_MISMATCH: 400,
  FEISHU_SNAPSHOT_TOO_LARGE: 413,
  FEISHU_ARTIFACT_TOO_LARGE: 413,
  FEISHU_ROLLBACK_UNAVAILABLE: 409,
  FEISHU_TIMEOUT: 504,
  CODE_ANALYSIS_INPUT_REQUIRED: 400,
  CODE_FOLDER_NOT_FOUND: 400,
  CODE_FOLDER_NOT_DIR: 400,
  CODE_FOLDER_OUTSIDE_PROJECT: 403,
  CODE_FOLDER_IS_OUTPUT: 400,
  REQUIREMENT_FILE_INVALID: 400,
  REQUIREMENT_TOO_LARGE: 413,
  OUTPUT_CREATE_FAILED: 500,
  TASK_NOT_FOUND: 404,
  TASK_OUTPUT_MISSING: 410,
  MODULE_NOT_FOUND: 404,
  PROMPT_TOO_LARGE: 500,
  PROMPT_RENDER_FAILED: 500,
  PATH_ESCAPE: 400,
  BROWSE_LIMIT_EXCEEDED: 400,
  DATA_CORRUPT: 500,
  BUSY: 429,
  INTERNAL: 500,
})

const DEFAULT_CATEGORY = Object.freeze({
  INVALID_INPUT: 'config',
  INVALID_CONFIG: 'config',
  UNAUTHORIZED: 'authentication',
  FORBIDDEN: 'permission',
  NO_PROJECT_CONTEXT: 'config',
  PROJECT_NOT_ALLOWED: 'permission',
  NOT_FOUND: 'not_found',
  CONFLICT: 'conflict',
  PATH_NOT_ALLOWED: 'path',
  PATH_NOT_EMPTY: 'conflict',
  DRIVER_MISSING: 'config',
  DB_CONNECT_FAILED: 'network',
  DB_AUTH_FAILED: 'authentication',
  DB_CERT_FAILED: 'certificate',
  DB_PERMISSION_DENIED: 'permission',
  DB_TIMEOUT: 'timeout',
  DB_NETWORK: 'network',
  DB_ERROR: 'internal',
  READONLY_VIOLATION: 'readonly',
  QUERY_LIMIT_EXCEEDED: 'limit',
  EXPORT_LIMIT_EXCEEDED: 'limit',
  ANALYSIS_LIMIT_EXCEEDED: 'limit',
  UNSUPPORTED: 'config',
  GIT_MISSING: 'git',
  GIT_URL_INVALID: 'config',
  GIT_CLONE_FAILED: 'git',
  GIT_CANCELLED: 'cancelled',
  CLONE_BUSY: 'conflict',
  FEISHU_CLI_MISSING: 'feishu',
  FEISHU_CLI_FAILED: 'feishu',
  FEISHU_AUTH_REQUIRED: 'authentication',
  FEISHU_SCOPE_MISSING: 'permission',
  FEISHU_OUTPUT_INVALID: 'feishu',
  FEISHU_UNSUPPORTED: 'feishu',
  FEISHU_CONFIRM_REQUIRED: 'permission',
  FEISHU_GRANT_REQUIRED: 'permission',
  FEISHU_READ_DISABLED: 'permission',
  FEISHU_WRITE_DISABLED: 'permission',
  FEISHU_REVISION_CONFLICT: 'conflict',
  FEISHU_SECURE_LABEL_DENIED: 'permission',
  FEISHU_FIELD_TYPE_MISMATCH: 'feishu',
  FEISHU_SNAPSHOT_TOO_LARGE: 'limit',
  FEISHU_ARTIFACT_TOO_LARGE: 'limit',
  FEISHU_ROLLBACK_UNAVAILABLE: 'conflict',
  FEISHU_TIMEOUT: 'timeout',
  CODE_ANALYSIS_INPUT_REQUIRED: 'config',
  CODE_FOLDER_NOT_FOUND: 'not_found',
  CODE_FOLDER_NOT_DIR: 'config',
  CODE_FOLDER_OUTSIDE_PROJECT: 'permission',
  CODE_FOLDER_IS_OUTPUT: 'config',
  REQUIREMENT_FILE_INVALID: 'config',
  REQUIREMENT_TOO_LARGE: 'limit',
  OUTPUT_CREATE_FAILED: 'internal',
  TASK_NOT_FOUND: 'not_found',
  TASK_OUTPUT_MISSING: 'not_found',
  MODULE_NOT_FOUND: 'not_found',
  PROMPT_TOO_LARGE: 'limit',
  PROMPT_RENDER_FAILED: 'internal',
  PATH_ESCAPE: 'path',
  BROWSE_LIMIT_EXCEEDED: 'limit',
  DATA_CORRUPT: 'internal',
  BUSY: 'limit',
  INTERNAL: 'internal',
})

/**
 * Codes that mean "the plugin refused the operation" rather than "the operation
 * failed". The audit log, the HTTP layer and the model tools must classify a
 * refusal the same way, so the set lives next to the codes themselves.
 */
const DENIED_CODES = new Set([
  ERROR_CODES.FORBIDDEN,
  ERROR_CODES.UNAUTHORIZED,
  ERROR_CODES.NO_PROJECT_CONTEXT,
  ERROR_CODES.PROJECT_NOT_ALLOWED,
  ERROR_CODES.FEISHU_GRANT_REQUIRED,
  ERROR_CODES.FEISHU_READ_DISABLED,
  ERROR_CODES.FEISHU_WRITE_DISABLED,
  ERROR_CODES.FEISHU_SECURE_LABEL_DENIED,
  ERROR_CODES.FEISHU_CONFIRM_REQUIRED,
])

export function isDeniedCode(code) {
  return DENIED_CODES.has(code)
}

export class AppError extends Error {
  /**
   * @param {keyof typeof ERROR_CODES} code
   * @param {string} message safe, user-facing message
   * @param {object} [options]
   * @param {string} [options.category]
   * @param {number} [options.status]
   * @param {Record<string, unknown>} [options.details]
   * @param {unknown} [options.cause]
   */
  constructor(code, message, options = {}) {
    super(message)
    this.name = 'AppError'
    this.code = ERROR_CODES[code] ? code : 'INTERNAL'
    this.category = options.category || DEFAULT_CATEGORY[this.code] || 'internal'
    this.status = options.status || DEFAULT_STATUS[this.code] || 500
    this.details = options.details
    if (options.cause !== undefined) this.cause = options.cause
  }
}

export function isAppError(error) {
  return error instanceof AppError
}

/** Wrap any thrown value into an AppError, never exposing driver internals. */
export function toAppError(error) {
  if (isAppError(error)) return error
  const message = safeErrorMessage(error)
  return new AppError('INTERNAL', message, { cause: error })
}

export function publicError(error) {
  const appError = toAppError(error)
  return {
    code: appError.code,
    message: appError.message,
    category: appError.category,
    ...(appError.details === undefined ? {} : { details: appError.details }),
  }
}

/**
 * Reduce an arbitrary error to a single safe line. Removes URL userinfo,
 * password-like assignments and control characters.
 */
export function safeErrorMessage(error, fallback = '操作失败') {
  let text = ''
  if (typeof error === 'string') text = error
  else if (error && typeof error.message === 'string') text = error.message
  if (!text) return fallback
  return text
    .replace(/\/\/[^\s/@:]+:[^\s/@]*@/g, '//***@')
    .replace(/(password|passwd|pwd)\s*=\s*[^\s;&]+/gi, '$1=***')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 400) || fallback
}

const CERT_PATTERN =
  /(cert|certificate|self[-_ ]?signed|selfsigned|altname|ssl|tls|SELF_SIGNED_CERT_IN_CHAIN|DEPTH_ZERO_SELF_SIGNED_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE|ERR_TLS_CERT_ALTNAME_INVALID|CERT_HAS_EXPIRED)/i
const AUTH_PATTERN =
  /(access denied|authentication failed|password authentication|invalid password|invalid_password|28P01|28000|ER_ACCESS_DENIED|role .* does not exist|login failed)/i
const PERMISSION_PATTERN =
  /(permission denied|not have permission|access denied for user|42501|ER_DBACCESS_DENIED|ER_TABLEACCESS_DENIED|ER_SPECIFIC_ACCESS_DENIED|insufficient privilege|must be owner)/i
const NETWORK_PATTERN =
  /(ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|EPIPE|PROTOCOL_CONNECTION_LOST|connection refused|getaddrinfo|network is unreachable|no such host|socket hang up)/i
const TIMEOUT_PATTERN =
  /(ETIMEDOUT|timeout|timed out|57014|PROTOCOL_SEQUENCE_TIMEOUT|statement timeout|query_canceled|canceling statement)/i
const NOT_FOUND_PATTERN =
  /(ER_NO_SUCH_TABLE|ER_BAD_DB_ERROR|3D000|42P01|does not exist|unknown database|no such table)/i

/**
 * Map a mysql2/pg driver error to an AppError.
 * @param {unknown} error
 * @param {'mysql'|'postgres'} engine
 * @param {{timeout?: boolean, context?: string}} [options]
 */
export function mapDriverError(error, engine, options = {}) {
  const code = error && typeof error === 'object' ? String(error.code || error.errno || '') : ''
  const rawMessage = error && typeof error === 'object' ? String(error.message || '') : String(error || '')
  const text = `${code} ${rawMessage}`

  if (options.timeout || code === 'PROTOCOL_SEQUENCE_TIMEOUT') {
    return new AppError('DB_TIMEOUT', '数据库操作超时，已停止等待，请缩小查询范围后重试。', {
      cause: error,
      details: { engine },
    })
  }
  if (CERT_PATTERN.test(text)) {
    return new AppError('DB_CERT_FAILED', 'TLS 证书校验失败，请检查 CA 或证书配置。', {
      cause: error,
      details: { engine, driverCode: code || undefined },
    })
  }
  if (AUTH_PATTERN.test(text)) {
    return new AppError('DB_AUTH_FAILED', '数据库认证失败，请检查用户名、密码或认证方式。', {
      cause: error,
      details: { engine, driverCode: code || undefined },
    })
  }
  if (PERMISSION_PATTERN.test(text)) {
    return new AppError('DB_PERMISSION_DENIED', '当前数据库账号没有执行该操作的权限。', {
      cause: error,
      details: { engine, driverCode: code || undefined },
    })
  }
  if (TIMEOUT_PATTERN.test(text) && !/connection.*(refused|reset)/i.test(text)) {
    return new AppError('DB_TIMEOUT', '数据库操作超时，请缩小查询范围后重试。', {
      cause: error,
      details: { engine, driverCode: code || undefined },
    })
  }
  if (NETWORK_PATTERN.test(text)) {
    return new AppError('DB_NETWORK', '无法连接数据库，请检查主机、端口、网络与 TLS 设置。', {
      cause: error,
      details: { engine, driverCode: code || undefined },
    })
  }
  if (NOT_FOUND_PATTERN.test(text)) {
    return new AppError('NOT_FOUND', '目标库、表或对象不存在。', {
      cause: error,
      details: { engine, driverCode: code || undefined },
    })
  }
  return new AppError('DB_ERROR', safeErrorMessage(error, '数据库操作失败。'), {
    cause: error,
    details: { engine, driverCode: code || undefined },
  })
}