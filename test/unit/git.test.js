import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'

import { parseRepoUrl, sanitizeUrlForDisplay } from '../../host/git/url.js'
import { normalizeRepoName, resolveCloneTarget, validateParentDir } from '../../host/git/path-policy.js'
import { tempDir } from '../helpers.js'

test('parses HTTPS, SSH and scp-style repository URLs', () => {
  const https = parseRepoUrl('https://github.com/octocat/Hello-World.git')
  assert.equal(https.protocol, 'https')
  assert.equal(https.provider, 'github')
  assert.equal(https.repoName, 'Hello-World')

  const gitlab = parseRepoUrl('https://gitlab.example.com/group/sub/project.git')
  assert.equal(gitlab.provider, 'gitlab')
  assert.equal(gitlab.repoName, 'project')

  const ssh = parseRepoUrl('ssh://git@gitlab.example.com:2222/group/project.git')
  assert.equal(ssh.protocol, 'ssh')
  assert.equal(ssh.port, 2222)
  assert.equal(ssh.repoName, 'project')

  const scp = parseRepoUrl('git@github.com:octocat/Hello-World.git')
  assert.equal(scp.protocol, 'ssh')
  assert.equal(scp.host, 'github.com')
  assert.equal(scp.repoName, 'Hello-World')
})

test('rejects unsafe or unsupported URL shapes', () => {
  for (const url of [
    'file:///etc/passwd',
    '/tmp/local-repo',
    'C:\\repos\\local',
    'https://user:token@github.com/a/b.git',
    'ftp://example.com/a.git',
    '../relative',
    'https://example.com:99999/a/b.git',
    '',
  ]) {
    assert.throws(() => parseRepoUrl(url), (error) => error.code === 'GIT_URL_INVALID', url)
  }
})

test('sanitizeUrlForDisplay strips credentials defensively', () => {
  const sanitized = sanitizeUrlForDisplay('https://user:secret@example.com/a.git')
  assert.equal(sanitized.includes('secret'), false)
  assert.match(sanitized, /example\.com\/a\.git$/)
  assert.equal(sanitizeUrlForDisplay('git@github.com:a/b.git'), 'git@github.com:a/b.git')
})

test('normalizes repository directory names, keeping Chinese and spaces', () => {
  assert.equal(normalizeRepoName('my-repo'), 'my-repo')
  assert.equal(normalizeRepoName('项目 仓库'), '项目 仓库')
  assert.equal(normalizeRepoName('con'), 'con-repo')
  assert.equal(normalizeRepoName('...hidden...'), 'hidden')
  assert.throws(() => normalizeRepoName('a/b'), (error) => error.code === 'PATH_NOT_ALLOWED')
  assert.throws(() => normalizeRepoName('..'), (error) => error.code === 'PATH_NOT_ALLOWED')
  assert.throws(() => normalizeRepoName('bad:name'), (error) => error.code === 'PATH_NOT_ALLOWED')
  assert.throws(() => normalizeRepoName(''), (error) => error.code === 'PATH_NOT_ALLOWED')
})

test('resolves a brand-new clone target below a writable parent', async () => {
  const parent = await tempDir('pdb-clone-')
  const real = await validateParentDir(parent)
  const target = await resolveCloneTarget({ parentDir: parent, repoName: 'demo' })
  assert.equal(target.targetPath, path.join(real, 'demo'))
  assert.equal(target.exists, false)
  assert.equal(target.repoName, 'demo')
})

test('allows an existing empty directory but refuses non-empty ones', async () => {
  const parent = await tempDir('pdb-clone-empty-')
  await fs.mkdir(path.join(parent, 'empty'))

  const emptyTarget = await resolveCloneTarget({ parentDir: parent, repoName: 'empty' })
  assert.equal(emptyTarget.exists, true)
  assert.equal(emptyTarget.empty, true)

  await fs.mkdir(path.join(parent, 'full'))
  await fs.writeFile(path.join(parent, 'full', 'keep.txt'), 'user data', 'utf8')
  await assert.rejects(
    resolveCloneTarget({ parentDir: parent, repoName: 'full' }),
    (error) => error.code === 'PATH_NOT_EMPTY' && /不会覆盖/.test(error.message),
  )

  await fs.mkdir(path.join(parent, 'repo'))
  await fs.mkdir(path.join(parent, 'repo', '.git'))
  await assert.rejects(
    resolveCloneTarget({ parentDir: parent, repoName: 'repo' }),
    (error) => error.code === 'PATH_NOT_EMPTY' && /Git 仓库/.test(error.message),
  )
})

test('refuses a file at the target path and relative or missing parents', async () => {
  const parent = await tempDir('pdb-clone-file-')
  await fs.writeFile(path.join(parent, 'occupied'), 'x', 'utf8')
  await assert.rejects(
    resolveCloneTarget({ parentDir: parent, repoName: 'occupied' }),
    (error) => error.code === 'CONFLICT',
  )
  await assert.rejects(
    resolveCloneTarget({ parentDir: 'relative/path', repoName: 'demo' }),
    (error) => error.code === 'PATH_NOT_ALLOWED',
  )
  await assert.rejects(
    resolveCloneTarget({ parentDir: path.join(parent, 'missing'), repoName: 'demo' }),
    (error) => error.code === 'NOT_FOUND',
  )
})