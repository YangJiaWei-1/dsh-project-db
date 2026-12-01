/**
 * Child process helpers for git. No shell is involved, so repository URLs and
 * paths are passed as argv entries and can never be interpreted as commands.
 */

import { spawn } from 'node:child_process'

import { AppError } from '../errors.js'

const DEFAULT_OUTPUT_CAP = 64 * 1024

export function spawnProcess({ command, args = [], cwd, env = {}, windowsHide = true }) {
  const mergedEnv = { ...process.env, ...env }
  for (const [key, value] of Object.entries(mergedEnv)) {
    if (value === undefined) delete mergedEnv[key]
  }
  return spawn(command, args, {
    cwd,
    env: mergedEnv,
    shell: false,
    windowsHide,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

/**
 * Run a short command and capture bounded output.
 * @returns {Promise<{ok:boolean, code:number|null, signal:string|null, stdout:string, stderr:string, durationMs:number, timedOut:boolean}>}
 */
export function runCapture({ command, args = [], cwd, env, timeoutMs = 10_000, maxOutputBytes = DEFAULT_OUTPUT_CAP }) {
  return new Promise((resolve) => {
    const startedAt = Date.now()
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false
    let child
    try {
      child = spawnProcess({ command, args, cwd, env })
    } catch (error) {
      resolve({
        ok: false,
        code: null,
        signal: null,
        stdout: '',
        stderr: String(error?.message || error),
        durationMs: 0,
        timedOut: false,
      })
      return
    }

    const append = (target, chunk) => {
      if (target === 'stdout') {
        if (stdout.length < maxOutputBytes) stdout += chunk.toString('utf8')
      } else if (stderr.length < maxOutputBytes) {
        stderr += chunk.toString('utf8')
      }
    }
    child.stdout?.on('data', (chunk) => append('stdout', chunk))
    child.stderr?.on('data', (chunk) => append('stderr', chunk))

    const timer = setTimeout(() => {
      timedOut = true
      try {
        child.kill('SIGTERM')
      } catch {
        // already gone
      }
      setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          // already gone
        }
      }, 2_000).unref?.()
    }, Math.max(1_000, timeoutMs))

    const finish = (code, signal, extraError) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      const durationMs = Date.now() - startedAt
      if (extraError && stderr === '') stderr = String(extraError.message || extraError)
      resolve({
        ok: code === 0 && !timedOut && !extraError,
        code,
        signal,
        stdout: stdout.slice(0, maxOutputBytes),
        stderr: stderr.slice(0, maxOutputBytes),
        durationMs,
        timedOut,
      })
    }

    child.on('error', (error) => finish(null, null, error))
    child.on('close', (code, signal) => finish(code, signal))
  })
}

/**
 * Start a long-running git process (clone) with line callbacks and a cancel()
 * handle. Cancellation kills this process only; git may leave a partial
 * directory behind, which the caller reports instead of deleting.
 */
export function startTrackedProcess({ command, args = [], cwd, env = {}, onStdout, onStderr }) {
  const startedAt = Date.now()
  let cancelled = false
  let child
  try {
    child = spawnProcess({ command, args, cwd, env })
  } catch (error) {
    throw new AppError('GIT_MISSING', `无法启动 git：${error?.message || error}`)
  }

  const buffers = { stdout: '', stderr: '' }
  const emitLines = (stream, chunk) => {
    const text = buffers[stream] + chunk.toString('utf8')
    const parts = text.split(/\r?\n/)
    buffers[stream] = parts.pop() ?? ''
    for (const line of parts) {
      if (!line.trim()) continue
      if (stream === 'stdout') onStdout?.(line)
      else onStderr?.(line)
    }
  }
  child.stdout?.on('data', (chunk) => emitLines('stdout', chunk))
  child.stderr?.on('data', (chunk) => emitLines('stderr', chunk))

  let killTimer = null
  const done = new Promise((resolve) => {
    let settled = false
    const finish = (code, signal, error) => {
      if (settled) return
      settled = true
      if (killTimer) clearTimeout(killTimer)
      const tail = buffers.stderr.trim()
      if (tail) onStderr?.(tail)
      resolve({
        code,
        signal,
        cancelled,
        errorMessage: error ? String(error.message || error) : '',
        stderr: buffers.stderr.slice(0, DEFAULT_OUTPUT_CAP),
        stdout: buffers.stdout.slice(0, DEFAULT_OUTPUT_CAP),
        durationMs: Date.now() - startedAt,
      })
    }
    child.on('error', (error) => finish(null, null, error))
    child.on('close', (code, signal) => finish(code, signal))
  })

  const cancel = () => {
    if (cancelled) return
    cancelled = true
    try {
      child.kill('SIGTERM')
    } catch {
      return
    }
    killTimer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        // already gone
      }
    }, 5_000)
    killTimer.unref?.()
  }

  return { child, done, cancel, pid: child.pid ?? null }
}