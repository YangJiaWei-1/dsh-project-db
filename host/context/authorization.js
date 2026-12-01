/**
 * Project-level read-only grants.
 *
 * A grant is (connectionId, projectKey). Every metadata/preview/query/export
 * call requires one; revoking a grant takes effect on the next request because
 * the store is read on demand (no long-lived cache).
 */

import { AppError } from '../errors.js'
import { normalizeProjectKey } from '../utils.js'

export class AuthorizationService {
  constructor(store) {
    this.store = store
  }

  requireProject(projectKey) {
    if (!projectKey) {
      throw new AppError('NO_PROJECT_CONTEXT', '缺少项目上下文，无法确定授权范围。')
    }
    return projectKey
  }

  isGranted(connectionId, projectKey) {
    return this.store.isGranted(connectionId, normalizeProjectKey(projectKey))
  }

  grant(connectionId, projectKey) {
    const key = this.requireProject(projectKey)
    return this.store.grant(connectionId, normalizeProjectKey(key))
  }

  revoke(connectionId, projectKey) {
    const key = this.requireProject(projectKey)
    return this.store.revoke(connectionId, normalizeProjectKey(key))
  }

  /**
   * Throw unless the connection is granted to this project.
   * @returns {{connection: object, projectKey: string}}
   */
  requireGrant(connectionId, projectKey) {
    const key = this.requireProject(projectKey)
    const connection = this.store.getConnection(connectionId)
    if (!connection) throw new AppError('NOT_FOUND', '连接不存在。')
    if (!this.store.isGranted(connectionId, normalizeProjectKey(key))) {
      throw new AppError('FORBIDDEN', `连接“${connection.name}”未授权给当前项目，请先在“授权”页授予只读访问。`, {
        details: { connectionId },
      })
    }
    return { connection, projectKey: normalizeProjectKey(key) }
  }
}