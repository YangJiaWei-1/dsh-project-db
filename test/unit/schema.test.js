import assert from 'node:assert/strict'
import test from 'node:test'

import {
  normalizeEngine,
  normalizeTls,
  parseConnectionInput,
  redactConnection,
  validateSessionId,
} from '../../host/config/schema.js'

const base = {
  name: '本地 MySQL',
  engine: 'mysql',
  host: '127.0.0.1',
  port: 3306,
  database: 'app',
  username: 'readonly',
  password: 's3cret',
}

test('normalizes a valid MySQL connection', () => {
  const { connection, password } = parseConnectionInput(base)
  assert.equal(connection.engine, 'mysql')
  assert.equal(connection.port, 3306)
  assert.equal(password, 's3cret')
  assert.match(connection.id, /^[A-Za-z0-9][A-Za-z0-9_-]{5,63}$/)
  assert.equal(connection.tls.mode, 'disable')
})

test('applies engine default ports and accepts PostgreSQL', () => {
  const { connection } = parseConnectionInput({ ...base, engine: 'postgres', port: undefined })
  assert.equal(connection.port, 5432)
})

test('rejects unsupported engines with an actionable message', () => {
  assert.throws(
    () => parseConnectionInput({ ...base, engine: 'oracle' }),
    (error) => error.code === 'INVALID_CONFIG' && /MySQL 与 PostgreSQL/.test(error.message),
  )
})

test('validates names, hosts, ports and usernames', () => {
  assert.throws(() => parseConnectionInput({ ...base, name: '' }), /连接名称/)
  assert.throws(() => parseConnectionInput({ ...base, host: 'bad host/path' }), /主机地址/)
  assert.throws(() => parseConnectionInput({ ...base, port: 0 }), /端口/)
  assert.throws(() => parseConnectionInput({ ...base, port: 70000 }), /端口/)
  assert.throws(() => parseConnectionInput({ ...base, username: '' }), /用户名/)
  assert.throws(() => parseConnectionInput({ ...base, password: 'x'.repeat(513) }), /密码/)
})

test('keeps caller ids only when they are well formed', () => {
  const { connection } = parseConnectionInput({ ...base, id: 'conn_abc123' })
  assert.equal(connection.id, 'conn_abc123')

  const generated = parseConnectionInput({ ...base, id: 'not a valid id' }).connection
  assert.notEqual(generated.id, 'not a valid id')
  assert.match(generated.id, /^[A-Za-z0-9][A-Za-z0-9_-]{5,63}$/)

  assert.throws(() => parseConnectionInput({ ...base, id: 'bad' }, { requireId: true }), /连接 ID/)
})

test('normalizes TLS from string or object and limits the CA size', () => {
  assert.equal(normalizeTls('verify-full').mode, 'verify-full')
  const tls = normalizeTls({ mode: 'verify-ca', ca: '-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----' })
  assert.equal(tls.mode, 'verify-ca')
  assert.match(tls.ca, /BEGIN CERTIFICATE/)
  assert.throws(() => normalizeTls('sometimes'), /模式无效/)
  assert.throws(() => normalizeTls({ mode: 'require', ca: 'x'.repeat(65 * 1024) }), /64 KiB/)
})

test('redaction never leaks passwords or the CA body', () => {
  const { connection } = parseConnectionInput({ ...base, tls: { mode: 'verify-ca', ca: 'secret-ca-pem' } })
  const redacted = redactConnection(connection, { hasPassword: true })
  assert.equal(redacted.hasPassword, true)
  assert.deepEqual(redacted.tls, { mode: 'verify-ca', hasCa: true })
  assert.equal('password' in redacted, false)
  assert.equal(JSON.stringify(redacted).includes('secret-ca-pem'), false)
  assert.equal(JSON.stringify(redacted).includes('s3cret'), false)
})

test('session ids are validated against a conservative pattern', () => {
  assert.equal(validateSessionId('session-abc_1.2:3'), 'session-abc_1.2:3')
  assert.throws(() => validateSessionId(''), (error) => error.code === 'UNAUTHORIZED')
  assert.throws(() => validateSessionId('../../etc/passwd'), (error) => error.code === 'UNAUTHORIZED')
  assert.throws(() => validateSessionId(undefined), (error) => error.code === 'UNAUTHORIZED')
})

test('normalizeEngine is case-insensitive', () => {
  assert.equal(normalizeEngine(' MySQL '), 'mysql')
  assert.equal(normalizeEngine('PostgreSQL'), 'postgres')
})