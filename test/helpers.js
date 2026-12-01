/**
 * Shared test helpers: a fake host context, in-memory HTTP request/response
 * doubles and temporary directories. Nothing here touches a real database or
 * the user's data directory.
 */

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'

export const SESSION_ID = 'test-session-0001'

export async function tempDir(prefix = 'dsh-project-db-test-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix))
}

/**
 * Build a Node `IncomingMessage`-shaped request. `body` is JSON encoded when
 * provided; `null` means "no body at all".
 */
export function mockRequest({ method = 'GET', url = '/', headers = {}, body = null } = {}) {
  const chunks = body === null ? [] : [Buffer.from(JSON.stringify(body), 'utf8')]
  const req = Readable.from(chunks)
  req.method = method
  req.url = url
  req.headers = { ...headers }
  return req
}

/** Capture status, headers and body of a `ServerResponse`-shaped object. */
export function mockResponse() {
  const state = { statusCode: 200, headers: {}, body: '', headersSent: false }
  const res = {
    setHeader(name, value) {
      state.headers[String(name).toLowerCase()] = value
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) state.body += String(chunk)
      state.headersSent = true
    },
  }
  Object.defineProperty(res, 'statusCode', {
    get: () => state.statusCode,
    set: (value) => {
      state.statusCode = value
    },
  })
  Object.defineProperty(res, 'headersSent', {
    get: () => state.headersSent,
  })
  return {
    res,
    state,
    get json() {
      try {
        return JSON.parse(state.body)
      } catch {
        return null
      }
    },
  }
}
