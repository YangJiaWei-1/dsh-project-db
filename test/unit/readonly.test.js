import assert from 'node:assert/strict'
import test from 'node:test'

import { LIMITS } from '../../host/constants.js'
import { AppError } from '../../host/errors.js'
import { assertReadonlySql, isReadonlySql, readonlySessionSql, splitStatements } from '../../host/database/readonly.js'

function expectViolation(sql, engine, reasonPattern) {
  assert.throws(
    () => assertReadonlySql(sql, engine),
    (error) => {
      assert.ok(error instanceof AppError)
      assert.equal(error.code, 'READONLY_VIOLATION')
      if (reasonPattern) assert.match(error.message, reasonPattern)
      return true
    },
  )
}

test('splits statements while ignoring separators inside strings and comments', () => {
  const sql = "select ';' as semi; select 1 -- tail ;\n; /* ; */ select 2"
  const statements = splitStatements(sql, 'mysql')
  assert.equal(statements.length, 3)
  assert.match(statements[0].raw, /semi/)
  assert.match(statements[2].raw, /select 2/)
})

test('handles PostgreSQL dollar-quoted bodies', () => {
  const sql = 'select $$a;b$$ as body'
  assert.equal(splitStatements(sql, 'postgres').length, 1)
  assert.equal(splitStatements('select $tag$ ; $tag$', 'postgres').length, 1)
})

test('accepts common read-only statement shapes', () => {
  for (const sql of [
    'select 1',
    'SELECT * FROM t',
    '(select 1)',
    'with x as (select 1) select * from x',
    'show tables',
    'describe t',
    'desc t',
    'explain select 1',
    'table t',
    'values (1)',
  ]) {
    assert.ok(isReadonlySql(sql, 'mysql'), sql)
  }
})

test('accepts PostgreSQL casting and json operators', () => {
  for (const sql of ["select '1'::int", "select data->>'name' from t", 'select count(*) from t']) {
    assert.ok(isReadonlySql(sql, 'postgres'), sql)
  }
})

test('rejects writes, DDL, transactions and privilege changes', () => {
  for (const sql of [
    'update t set a = 1',
    'delete from t',
    'insert into t values (1)',
    'replace into t values (1)',
    'merge into t using s on 1 = 1',
    'create table x (id int)',
    'alter table t add column c int',
    'drop table t',
    'truncate table t',
    'grant select on t to u',
    'begin',
    'set autocommit = 1',
    'call proc()',
    'copy t from stdin',
  ]) {
    expectViolation(sql, 'mysql')
  }
})

test('rejects a write hidden behind a writable CTE', () => {
  expectViolation('with x as (delete from t returning *) select * from x', 'postgres', /DELETE/)
})

test('rejects data-writing and locking SELECT forms', () => {
  expectViolation("select * into outfile '/tmp/x' from t", 'mysql', /INTO/)
  expectViolation('select * from t for update', 'mysql', /UPDATE|加锁/)
  expectViolation('select * from t for share', 'mysql', /SHARE|加锁/)
  expectViolation('select * from t lock in share mode', 'mysql', /LOCK|加锁/)
  expectViolation('select * into new_table from t', 'postgres', /INTO/)
})

test('rejects executable comments and filesystem helpers', () => {
  assert.throws(
    () => assertReadonlySql('/*!50000 select 1 */', 'mysql'),
    (error) => ['READONLY_VIOLATION', 'INVALID_INPUT'].includes(error.code),
  )
  expectViolation("select load_file('/etc/passwd')", 'mysql', /函数/)
  expectViolation("select pg_read_file('/etc/passwd')", 'postgres', /函数/)
  expectViolation("select dblink('x', 'select 1')", 'postgres', /函数/)
})

function throwsOk(fn) {
  try {
    fn()
  } catch (error) {
    return error
  }
  throw new Error('expected the function to throw')
}

test('rejects an entire batch when any statement is not read-only', () => {
  const error = throwsOk(() => assertReadonlySql('select 1; delete from t; select 2', 'mysql'))
  assert.equal(error.code, 'READONLY_VIOLATION')
  assert.equal(error.details.statementIndex, 1)
})

test('keeps SQL string functions named like write verbs usable', () => {
  assert.ok(isReadonlySql("select replace(name, 'a', 'b') from t", 'mysql'))
  assert.ok(isReadonlySql("select insert('abcdef', 2, 3, 'X')", 'mysql'))
})

test('enforces the statement-count limit', () => {
  const sql = Array.from({ length: LIMITS.maxStatements + 1 }, () => 'select 1').join(';')
  assert.throws(
    () => assertReadonlySql(sql, 'mysql'),
    (error) => error.code === 'QUERY_LIMIT_EXCEEDED',
  )
})

test('rejects empty input and unknown engines', () => {
  assert.throws(() => assertReadonlySql('   ', 'mysql'), (error) => error.code === 'INVALID_INPUT')
  assert.throws(() => assertReadonlySql('select 1', 'sqlite'), (error) => error.code === 'INVALID_INPUT')
})

test('read-only session SQL exists for both engines', () => {
  assert.match(readonlySessionSql('mysql'), /READ ONLY/)
  assert.match(readonlySessionSql('postgres'), /READ ONLY/)
})