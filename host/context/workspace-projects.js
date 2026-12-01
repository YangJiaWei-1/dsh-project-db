/**
 * Workspace project discovery.
 *
 * The panel's project picker is fed from the DSH workspace registry — the same
 * list the user sees in the app sidebar. Each entry is a project the user has
 * already opened, so choosing one grants no new filesystem reach: the resolver
 * only accepts these canonical paths (or the current session directory).
 *
 * The registry is read through `ctx.get('workspaceRegistry')` so this plugin
 * keeps working on hosts that do not expose it (it simply reports no options).
 */

import path from 'node:path'

export function listWorkspaceProjects(ctx) {
  let registry
  try {
    registry =
      typeof ctx?.get === 'function' ? ctx.get('workspaceRegistry') : ctx?.workspaceRegistry
  } catch {
    registry = undefined
  }
  if (!registry || typeof registry.list !== 'function') return []

  let rows
  try {
    rows = registry.list()
  } catch {
    return []
  }

  const seen = new Set()
  const projects = []
  for (const row of Array.isArray(rows) ? rows : []) {
    const dir = typeof row?.path === 'string' ? row.path.trim() : ''
    if (!dir || !path.isAbsolute(dir)) continue
    const resolved = path.resolve(dir)
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved
    if (seen.has(key)) continue
    seen.add(key)
    const title =
      typeof row?.title === 'string' && row.title.trim() ? row.title.trim() : path.basename(resolved)
    const workspaceId = row?.id === undefined || row?.id === null ? '' : String(row.id)
    projects.push({ title: title || resolved, path: dir, workspaceId })
  }
  return projects
}