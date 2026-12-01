/**
 * Dialect identifier quoting.
 *
 * Only identifiers — database / schema / table names and the ORDER BY column —
 * are interpolated into SQL; every value stays a placeholder. MySQL uses
 * backticks and PostgreSQL uses double quotes, and both escape the quote
 * character by doubling it, so one private helper serves both dialects.
 */

const MYSQL_QUOTE = '`'
const POSTGRES_QUOTE = '"'

function quote(name, mark) {
  const value = String(name ?? '')
  return `${mark}${value.split(mark).join(mark + mark)}${mark}`
}

/** `` `name` `` — MySQL database, table or column. */
export function mysqlIdentifier(name) {
  return quote(name, MYSQL_QUOTE)
}

/** `"name"` — PostgreSQL schema, table or column. */
export function postgresIdentifier(name) {
  return quote(name, POSTGRES_QUOTE)
}

/** `"schema"."table"` — the default schema is `public`, as PostgreSQL does. */
export function postgresTable(schema, table) {
  return `${postgresIdentifier(schema || 'public')}.${postgresIdentifier(table)}`
}
