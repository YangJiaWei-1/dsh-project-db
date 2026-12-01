/**
 * Project context: the session directory stays the default, and a project
 * picked in the panel is honored only when the user already owns it (session
 * directory or workspace registry entry). Anything else is rejected.
 */

import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { ProjectContextResolver } from '../../host/context/project-context.js'
import { listWorkspaceProjects } from '../../host/context/workspace-projects.js'

const SESSION_ID = 'ctx-session-0001'
const sessionDir = path.join(os.tmpdir(), 'pdb-ctx-session')
const workspaceA = path.join(os.tmpdir(), 'pdb-ctx-ws-a')
const workspaceB = path.join(os.tmpdir(), 'pdb-ctx-ws-b')

const projects = [
  { title: '工作区 A', path: workspaceA, workspaceId: 'ws-a' },
  { title: '工作区 B', path: workspaceB, workspaceId: 'ws-b' },
]

function makeResolver({ rows = projects, cwd = sessionDir } = {}) {
  const sessions = {
    get(id) {
      return id === SESSION_ID && cwd ? { header: { cwd } } : undefined
    },
  }
  return new ProjectContextResolver(sessions, { listProjects: () => rows })
}

test('defaults to the host session directory', () => {
  const context = makeResolver().resolve(SESSION_ID)
  assert.equal(context.projectPath, sessionDir)
  assert.equal(context.sessionPath, sessionDir)
  assert.equal(context.projectSource, 'session')
  assert.equal(context.hasProject, true)
  assert.ok(context.projectKey.length > 0)
})

test('accepts a workspace project picked in the panel', () => {
  const context = makeResolver().resolve(SESSION_ID, workspaceA)
  assert.equal(context.projectPath, workspaceA)
  assert.equal(context.projectSource, 'workspace')
  assert.equal(context.workspaceId, 'ws-a')
  assert.equal(context.sessionPath, sessionDir)
  assert.equal(context.hasProject, true)
})

test('accepts the session directory itself as an explicit choice', () => {
  const context = makeResolver().resolve(SESSION_ID, sessionDir)
  assert.equal(context.projectPath, sessionDir)
  assert.equal(context.projectSource, 'workspace')
})

test('matches the allow-list case- and separator-insensitively', () => {
  const resolver = makeResolver()
  const expected = resolver.resolve(SESSION_ID, workspaceB)
  const padded = resolver.resolve(SESSION_ID, `${workspaceB}${path.sep}`)
  assert.equal(padded.projectKey, expected.projectKey)
  assert.equal(padded.projectPath, workspaceB)
  if (process.platform === 'win32') {
    const upper = resolver.resolve(SESSION_ID, workspaceB.toUpperCase())
    assert.equal(upper.projectKey, expected.projectKey)
    assert.equal(upper.projectPath, workspaceB)
  }
})

test('rejects a path outside the session and the workspace registry', () => {
  const resolver = makeResolver()
  assert.throws(
    () => resolver.resolve(SESSION_ID, path.join(os.tmpdir(), 'pdb-ctx-not-mine')),
    (error) => error.code === 'PROJECT_NOT_ALLOWED',
  )
})

test('rejects a relative path even when it resolves inside a workspace', () => {
  const resolver = makeResolver()
  assert.throws(
    () => resolver.resolve(SESSION_ID, '..'),
    (error) => error.code === 'PROJECT_NOT_ALLOWED',
  )
})

test('a panel pick works even when the session has no directory', () => {
  const resolver = makeResolver({ cwd: '' })
  const fallback = resolver.resolve(SESSION_ID)
  assert.equal(fallback.hasProject, false)
  assert.equal(fallback.projectPath, '')

  const picked = resolver.resolve(SESSION_ID, workspaceB)
  assert.equal(picked.projectPath, workspaceB)
  assert.equal(picked.hasProject, true)
  assert.equal(picked.workspaceId, 'ws-b')
})

test('requireContext rejects a project-less context', () => {
  const resolver = makeResolver({ cwd: '' })
  assert.throws(
    () => resolver.requireContext(resolver.resolve(SESSION_ID)),
    (error) => error.code === 'NO_PROJECT_CONTEXT',
  )
  assert.equal(resolver.requireContext(resolver.resolve(SESSION_ID, workspaceA)).projectPath, workspaceA)
})

test('an unusable registry degrades to the session directory', () => {
  const throwing = makeResolver()
  throwing.listProjects = () => {
    throw new Error('registry offline')
  }
  const context = throwing.resolve(SESSION_ID)
  assert.equal(context.projectPath, sessionDir)
  assert.deepEqual(throwing.projects(), [])
  assert.throws(
    () => throwing.resolve(SESSION_ID, workspaceA),
    (error) => error.code === 'PROJECT_NOT_ALLOWED',
  )
})

test('listWorkspaceProjects reads the host registry through ctx.get', () => {
  const rows = [
    { id: 'ws-a', path: workspaceA, title: '工作区 A' },
    { id: 'ws-a-dup', path: `${workspaceA}${path.sep}`, title: '重复' },
    { id: 'ws-b', path: workspaceB, title: '' },
    { id: 'bad', path: 'relative/path', title: '相对路径' },
    { id: 'empty', path: '' },
  ]
  const ctx = {
    get(name) {
      return name === 'workspaceRegistry' ? { list: () => rows } : undefined
    },
  }
  const projects = listWorkspaceProjects(ctx)
  assert.equal(projects.length, 2)
  assert.deepEqual(projects[0], { title: '工作区 A', path: workspaceA, workspaceId: 'ws-a' })
  assert.equal(projects[1].title, path.basename(path.resolve(workspaceB)))
  assert.equal(projects[1].workspaceId, 'ws-b')
})

test('listWorkspaceProjects is empty without a registry', () => {
  assert.deepEqual(listWorkspaceProjects({}), [])
  assert.deepEqual(listWorkspaceProjects({ get: () => ({}) }), [])
  assert.deepEqual(listWorkspaceProjects(undefined), [])
})