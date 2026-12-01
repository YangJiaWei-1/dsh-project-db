/**
 * Trusted project context.
 *
 * The default project directory is ALWAYS taken from the host session header
 * (`sessions.get(sessionId).header.cwd`). The panel may additionally ask for a
 * different project, but only one that the user already owns: the host session
 * directory itself or a directory registered in the DSH workspace registry.
 * A path supplied by the model or by a raw HTTP body is never trusted — an
 * unknown path is rejected with PROJECT_NOT_ALLOWED instead of being used.
 */

import path from 'node:path'

import { AppError } from '../errors.js'
import { normalizeProjectKey } from '../utils.js'

function compareKey(value) {
  const key = normalizeProjectKey(value)
  return key.replace(/\/+$/, '')
}

export class ProjectContextResolver {
  /**
   * @param {object} sessions host sessions service (`sessions.get(id)`)
   * @param {object} [options]
   * @param {() => Array<{title: string, path: string, workspaceId: string}>} [options.listProjects]
   */
  constructor(sessions, options = {}) {
    this.sessions = sessions
    this.listProjects =
      typeof options.listProjects === 'function' ? options.listProjects : () => []
  }

  /** Workspace projects the current user can pick from (best effort, never throws). */
  projects() {
    let rows
    try {
      rows = this.listProjects()
    } catch {
      return []
    }
    return Array.isArray(rows) ? rows.filter((row) => row && typeof row.path === 'string' && row.path) : []
  }

  sessionPath(sessionId) {
    const id = typeof sessionId === 'string' ? sessionId : ''
    if (!id || !this.sessions || typeof this.sessions.get !== 'function') return ''
    let session
    try {
      session = this.sessions.get(id)
    } catch {
      session = undefined
    }
    const cwd = session?.header?.cwd || session?.cwd || ''
    return typeof cwd === 'string' ? cwd : ''
  }

  /**
   * @param {string|undefined} sessionId
   * @param {string|undefined} requestedPath explicit project picked in the panel
   * @returns {{sessionId: string, projectPath: string, projectKey: string, hasProject: boolean,
   *   sessionPath: string, projectSource: 'session'|'workspace', workspaceId: string}}
   */
  resolve(sessionId, requestedPath) {
    const id = typeof sessionId === 'string' ? sessionId : ''
    const sessionPath = this.sessionPath(id)
    const projects = this.projects()
    const explicit = typeof requestedPath === 'string' ? requestedPath.trim() : ''

    let projectPath = sessionPath
    let projectSource = 'session'
    let workspaceId = ''

    if (explicit) {
      if (!path.isAbsolute(explicit)) {
        throw new AppError('PROJECT_NOT_ALLOWED', '所选项目路径不是绝对路径，已拒绝。', {
          details: { sessionId: id || null },
        })
      }
      const wanted = compareKey(explicit)
      const fromSession = sessionPath && compareKey(sessionPath) === wanted
      const matched = fromSession ? null : projects.find((row) => compareKey(row.path) === wanted)
      if (!fromSession && !matched) {
        throw new AppError(
          'PROJECT_NOT_ALLOWED',
          '所选项目不在当前用户的工作区项目里，已拒绝。请刷新后从列表重新选择。',
          { details: { sessionId: id || null } },
        )
      }
      projectPath = fromSession ? sessionPath : matched.path
      projectSource = 'workspace'
      workspaceId = fromSession ? this.workspaceIdOf(projects, projectPath) : String(matched.workspaceId || '')
    } else {
      workspaceId = this.workspaceIdOf(projects, sessionPath)
    }

    const projectKey = normalizeProjectKey(projectPath)
    return {
      sessionId: id,
      projectPath,
      projectKey,
      hasProject: projectKey !== '',
      sessionPath,
      projectSource,
      workspaceId,
    }
  }

  workspaceIdOf(projects, target) {
    const wanted = compareKey(target)
    if (!wanted) return ''
    const row = projects.find((candidate) => compareKey(candidate.path) === wanted)
    return row ? String(row.workspaceId || '') : ''
  }

  /** Same as resolve, but rejects when the session has no project directory. */
  require(sessionId, requestedPath) {
    return this.requireContext(this.resolve(sessionId, requestedPath))
  }

  /** Rejects when an already-resolved context carries no project directory. */
  requireContext(context) {
    if (!context || !context.hasProject) {
      throw new AppError('NO_PROJECT_CONTEXT', '当前会话没有项目目录，无法执行项目级数据库操作。', {
        details: { sessionId: context?.sessionId || null },
      })
    }
    return context
  }
}