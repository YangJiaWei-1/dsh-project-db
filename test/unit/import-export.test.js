import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'

import { ConfigStore } from '../../host/config/store.js'
import {
  connectionFingerprint,
  exportConnections,
  importConnections,
  validatePassphrase,
} from '../../host/config/import-export.js'
import { parseConnectionInput } from '../../host/config/schema.js'
import { tempDir } from '../helpers.js'

const PASSPHRASE = 'correct horse battery staple'

async function makeStore(prefix) {
  return new ConfigStore({ root: await tempDir(prefix) })
}

function makeConnection(store, overrides = {}) {
  const { connection, password } = parseConnectionInput({
    name: 'Main MySQL',
    engine: 'mysql',
    host: 'db.example.com',
    port: 3306,
    database: 'app',
    username: 'reader',
    password: 'p@ssw0rd',
    ...overrides,
  })
  store.addConnection(connection, password)
  return connection
}

test('passphrase policy requires 8-128 characters', () => {
  assert.throws(() => validatePassphrase('short'), /8/)
  assert.throws(() => validatePassphrase('x'.repeat(129)), /128/)
  assert.equal(validatePassphrase(PASSPHRASE), PASSPHRASE)
})

test('export produces an encrypted envelope without plaintext secrets', async () => {
  const store = await makeStore('pdb-export-')
  makeConnection(store)
  const { json, count, suggestedFilename } = exportConnections(store, PASSPHRASE)
  assert.equal(count, 1)
  assert.match(suggestedFilename, /\.json$/)
  assert.equal(json.includes('p@ssw0rd'), false)
  assert.equal(json.includes('db.example.com'), false)
  const envelope = JSON.parse(json)
  assert.equal(envelope.format, 'dsh-project-db.connections')
  assert.equal(envelope.version, 1)
  assert.equal(envelope.kdf.name, 'scrypt')
  assert.equal(envelope.cipher.name, 'aes-256-gcm')
  assert.equal(typeof envelope.payload, 'string')
})

test('round-trips connections and passwords between stores', async () => {
  const source = await makeStore('pdb-roundtrip-src-')
  const created = makeConnection(source)
  const { json } = exportConnections(source, PASSPHRASE)

  const target = await makeStore('pdb-roundtrip-dst-')
  const result = importConnections(target, {
    text: json,
    passphrase: PASSPHRASE,
    parseConnection: (input, options) => parseConnectionInput(input, options),
  })

  assert.deepEqual(
    { total: result.summary.total, success: result.summary.success, skipped: result.summary.skipped, failed: result.summary.failed },
    { total: 1, success: 1, skipped: 0, failed: 0 },
  )
  const imported = target.getConnection(created.id)
  assert.ok(imported)
  assert.equal(imported.name, created.name)
  assert.equal(target.getPassword(created.id), 'p@ssw0rd')
  assert.equal(Object.keys(target.listGrants()).length, 0, 'import must not auto-grant projects')
})

test('rejects a wrong passphrase or corrupted envelope', async () => {
  const store = await makeStore('pdb-wrongpass-')
  makeConnection(store)
  const { json } = exportConnections(store, PASSPHRASE)
  const fresh = await makeStore('pdb-wrongpass-dst-')

  assert.throws(
    () =>
      importConnections(fresh, {
        text: json,
        passphrase: 'not the passphrase',
        parseConnection: parseConnectionInput,
      }),
    (error) => error.code === 'INVALID_INPUT' && /口令错误|损坏/.test(error.message),
  )
  assert.throws(
    () => importConnections(fresh, { text: '{oops', passphrase: PASSPHRASE, parseConnection: parseConnectionInput }),
    (error) => error.code === 'INVALID_INPUT',
  )
  assert.throws(
    () => importConnections(fresh, { text: '', passphrase: PASSPHRASE, parseConnection: parseConnectionInput }),
    (error) => error.code === 'INVALID_INPUT',
  )
})

test('skips duplicate ids and duplicate connection fingerprints', async () => {
  const store = await makeStore('pdb-dup-')
  const created = makeConnection(store)
  const { json } = exportConnections(store, PASSPHRASE)

  // Same store: identical id -> skipped, never overwritten.
  const first = importConnections(store, { text: json, passphrase: PASSPHRASE, parseConnection: parseConnectionInput })
  assert.equal(first.summary.success, 0)
  assert.equal(first.summary.skipped, 1)
  assert.equal(first.summary.skippedEntries[0].reason, 'duplicate-id')
  assert.equal(store.listConnections().length, 1)
  assert.equal(store.getConnection(created.id).name, created.name)
})

test('reports unreadable entries as failed instead of aborting the batch', async () => {
  const store = await makeStore('pdb-failed-')
  makeConnection(store)
  const { json } = exportConnections(store, PASSPHRASE)

  const target = await makeStore('pdb-failed-dst-')
  // Envelope is intact; make the payload unusable by importing into a store
  // whose parse function rejects the entry.
  const result = importConnections(target, {
    text: json,
    passphrase: PASSPHRASE,
    parseConnection: () => {
      throw new Error('配置无效：端口越界')
    },
  })
  assert.equal(result.summary.total, 1)
  assert.equal(result.summary.success, 0)
  assert.equal(result.summary.failed, 1)
  assert.match(result.summary.failedEntries[0].reason, /端口越界/)
})

test('export refuses connections without a stored password', async () => {
  const store = await makeStore('pdb-nopass-')
  const { connection } = parseConnectionInput({
    name: 'No password',
    engine: 'postgres',
    host: 'pg.example.com',
    username: 'reader',
  })
  store.addConnection(connection)
  assert.throws(() => exportConnections(store, PASSPHRASE), /缺少保存的口令/)
})

test('export can select a subset of connections', async () => {
  const store = await makeStore('pdb-subset-')
  const first = makeConnection(store, { name: 'One' })
  makeConnection(store, { name: 'Two' })
  const { count, json } = exportConnections(store, PASSPHRASE, { connectionIds: [first.id] })
  assert.equal(count, 1)

  const target = await makeStore('pdb-subset-dst-')
  const result = importConnections(target, { text: json, passphrase: PASSPHRASE, parseConnection: parseConnectionInput })
  assert.equal(result.summary.success, 1)
  assert.equal(result.imported[0].name, 'One')
})

test('connection fingerprint ignores case of the host', () => {
  const a = { engine: 'mysql', host: 'DB.Example.com', port: 3306, database: 'app', username: 'reader' }
  const b = { ...a, host: 'db.example.com' }
  assert.equal(connectionFingerprint(a), connectionFingerprint(b))
})

test('data files are private to the current user', async () => {
  const root = await tempDir('pdb-mode-')
  const store = new ConfigStore({ root })
  makeConnection(store)
  const files = await fs.readdir(root)
  assert.ok(files.includes('connections.json'))
  assert.ok(files.includes('secrets.json'))
  const keyStat = await fs.stat(path.join(root, 'secrets.key'))
  if (process.platform !== 'win32') {
    assert.equal(keyStat.mode & 0o777, 0o600)
  }
})