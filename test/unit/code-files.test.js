import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { listProjectTree, readProjectTextFile } from '../../host/code-analysis/file-reader.js'

async function makeProject(files) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pdb-code-'))
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, ...rel.split('/'))
    await fs.mkdir(path.dirname(abs), { recursive: true })
    await fs.writeFile(abs, content)
  }
  return root
}

test('readProjectTextFile returns text, language and line count', async () => {
  const root = await makeProject({ 'src/app.js': 'const a = 1\nconsole.log(a)\n' })
  const result = await readProjectTextFile({ projectPath: root, relPath: 'src/app.js' })
  assert.equal(result.path, 'src/app.js')
  assert.equal(result.language, 'JavaScript')
  assert.equal(result.lines, 3)
  assert.equal(result.truncated, false)
  assert.match(result.text, /console\.log/)
})

test('readProjectTextFile caps the payload and flags truncation', async () => {
  const root = await makeProject({ 'big.sql': 'x'.repeat(200) })
  const result = await readProjectTextFile({ projectPath: root, relPath: 'big.sql', maxBytes: 50 })
  assert.equal(result.readBytes, 50)
  assert.equal(result.bytes, 200)
  assert.equal(result.truncated, true)
  assert.equal(result.text.length, 50)
})

test('readProjectTextFile refuses escapes, symlinks and binaries', async () => {
  const root = await makeProject({
    'ok.txt': 'hello',
    'node_modules/pkg/index.js': 'module.exports = 1',
    'bin.dat': Buffer.from([0x00, 0x01, 0x02, 0x03]),
  })
  await assert.rejects(() => readProjectTextFile({ projectPath: root, relPath: '../outside.txt' }), /\.\.|越出|非法/)
  await assert.rejects(() => readProjectTextFile({ projectPath: root, relPath: '/abs/path.txt' }), /绝对路径/)
  await assert.rejects(
    () => readProjectTextFile({ projectPath: root, relPath: 'node_modules/pkg/index.js' }),
    /依赖|产物/,
  )
  await assert.rejects(() => readProjectTextFile({ projectPath: root, relPath: 'bin.dat' }), /二进制/)
  await assert.rejects(() => readProjectTextFile({ projectPath: root, relPath: 'missing.js' }), /不存在/)
  await assert.rejects(() => readProjectTextFile({ projectPath: '', relPath: 'ok.txt' }), /项目目录/)
})

test('readProjectTextFile follows no symlinks', async () => {
  const root = await makeProject({ 'real.txt': 'x' })
  const link = path.join(root, 'link.txt')
  try {
    await fs.symlink(path.join(root, 'real.txt'), link)
  } catch {
    return // Windows without developer mode: nothing to assert
  }
  await assert.rejects(() => readProjectTextFile({ projectPath: root, relPath: 'link.txt' }), /符号链接/)
})

test('listProjectTree walks a bounded depth and skips dependency dirs', async () => {
  const root = await makeProject({
    'src/a.js': 'a',
    'src/deep/b.ts': 'b',
    'node_modules/pkg/index.js': 'x',
    'README.md': '# hi',
  })
  const listing = await listProjectTree({ projectPath: root, relPath: '', depth: 2 })
  assert.equal(listing.path, '')
  const paths = listing.entries.map((entry) => entry.path)
  assert.ok(paths.includes('src'))
  assert.ok(paths.includes('src/a.js'))
  assert.ok(paths.includes('README.md'))
  assert.ok(!paths.some((p) => p.startsWith('node_modules')))
  const dir = listing.entries.find((entry) => entry.path === 'src')
  assert.equal(dir.kind, 'dir')
  const file = listing.entries.find((entry) => entry.path === 'src/a.js')
  assert.equal(file.kind, 'file')
  assert.equal(file.language, 'JavaScript')
})

test('listProjectTree respects the entry cap and depth 0', async () => {
  const root = await makeProject({ 'a.js': 'a', 'b.js': 'b', 'c.js': 'c' })
  const shallow = await listProjectTree({ projectPath: root, relPath: '', depth: 0 })
  assert.equal(shallow.entries.length, 3)
  const capped = await listProjectTree({ projectPath: root, relPath: '', depth: 0, maxEntries: 2 })
  assert.equal(capped.entries.length, 2)
  assert.equal(capped.truncated, true)
})
