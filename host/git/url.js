/**
 * Repository URL parsing for clone.
 *
 * Supported shapes:
 *   https://github.com/org/repo.git
 *   http://git.internal/team/repo            (allowed, flagged insecure)
 *   ssh://git@gitlab.example.com:2222/org/repo.git
 *   git@github.com:org/repo.git              (scp-like syntax)
 *   git://host/path.git                     (unauthenticated, flagged insecure)
 *
 * Embedded credentials (https://user:token@host/...) are rejected: this plugin
 * never stores tokens, and a URL with a token tends to leak into logs/history.
 */

import { AppError } from '../errors.js'

const SCP_LIKE = /^([A-Za-z0-9._-]+)@([A-Za-z0-9.-]+):(?![/\\])(.+)$/
const SSH_URL = /^ssh:\/\/(?:([^/@]+)@)?([^/:]+)(?::(\d+))?\/(.+)$/i

function assertUsablePath(pathPart, raw) {
  if (!pathPart || /^[/\\]+$/.test(pathPart)) {
    throw new AppError('GIT_URL_INVALID', `仓库地址缺少路径：${raw}`)
  }
  if (/["'<>|*\u0000-\u001f]/.test(pathPart)) {
    throw new AppError('GIT_URL_INVALID', `仓库地址包含非法字符：${raw}`)
  }
  if (pathPart.split('/').some((segment) => segment === '..')) {
    throw new AppError('GIT_URL_INVALID', '仓库地址不能包含 “..” 路径片段。')
  }
}

export function deriveRepoName(url) {
  const withoutQuery = String(url).split(/[?#]/)[0].replace(/[/\\]+$/, '')
  const segment = withoutQuery.split(/[/:]/).filter(Boolean).pop() || ''
  let name = segment.replace(/\.git$/i, '')
  try {
    name = decodeURIComponent(name)
  } catch {
    // keep raw segment
  }
  name = name
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 80)
  return name || 'repository'
}

export function parseRepoUrl(raw) {
  if (typeof raw !== 'string') throw new AppError('GIT_URL_INVALID', '请填写仓库地址。')
  const url = raw.trim()
  if (url === '') throw new AppError('GIT_URL_INVALID', '请填写仓库地址。')
  if (url.length > 2048) throw new AppError('GIT_URL_INVALID', '仓库地址过长。')
  if (/^(file|ext|fd)::?/i.test(url) || /^[A-Za-z]:[\\/]/.test(url) || /^[\\/]{2}/.test(url)) {
    throw new AppError('GIT_URL_INVALID', '仅支持远程仓库地址，不支持本地路径。')
  }

  const scp = SCP_LIKE.exec(url)
  if (scp) {
    const [, user, host, pathPart] = scp
    assertUsablePath(pathPart, url)
    return {
      url,
      protocol: 'ssh',
      host,
      port: 22,
      user,
      path: pathPart,
      provider: detectProvider(host),
      insecure: false,
      displayUrl: `${user}@${host}:${pathPart}`,
      repoName: deriveRepoName(pathPart),
    }
  }

  const ssh = SSH_URL.exec(url)
  if (ssh) {
    const [, user, host, port, pathPart] = ssh
    assertUsablePath(pathPart, url)
    const portNumber = port ? Number(port) : 22
    if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
      throw new AppError('GIT_URL_INVALID', 'SSH 端口不合法。')
    }
    return {
      url,
      protocol: 'ssh',
      host,
      port: portNumber,
      user: user || 'git',
      path: pathPart,
      provider: detectProvider(host),
      insecure: false,
      displayUrl: `ssh://${user ? `${user}@` : ''}${host}:${portNumber}/${pathPart}`,
      repoName: deriveRepoName(pathPart),
    }
  }

  let parsed
  try {
    parsed = new URL(url)
  } catch {
    throw new AppError('GIT_URL_INVALID', '无法识别的仓库地址，请使用 HTTPS 或 SSH 地址。')
  }
  const protocol = parsed.protocol.toLowerCase()
  if (!['https:', 'http:', 'git:', 'ssh:'].includes(protocol)) {
    throw new AppError('GIT_URL_INVALID', `不支持的协议：${protocol.replace(':', '')}`)
  }
  if (protocol === 'https:' || protocol === 'http:' || protocol === 'git:') {
    if (parsed.username || parsed.password) {
      throw new AppError('GIT_URL_INVALID', '地址中包含账号或令牌。请移除凭据，改用系统 credential helper 或 SSH Key。')
    }
  }
  const pathPart = parsed.pathname.replace(/^\/+/, '')
  assertUsablePath(pathPart, url)
  const port = parsed.port ? Number(parsed.port) : protocol === 'ssh:' ? 22 : protocol === 'git:' ? 9418 : 443
  return {
    url,
    protocol: protocol.replace(':', ''),
    host: parsed.hostname,
    port,
    user: parsed.username || (protocol === 'ssh:' ? 'git' : ''),
    path: pathPart,
    provider: detectProvider(parsed.hostname),
    insecure: protocol === 'http:' || protocol === 'git:',
    displayUrl: `${protocol}//${parsed.hostname}${parsed.port ? `:${parsed.port}` : ''}/${pathPart}`,
    repoName: deriveRepoName(pathPart),
  }
}

function detectProvider(host) {
  const lower = String(host).toLowerCase()
  if (lower === 'github.com' || lower.endsWith('.github.com')) return 'github'
  if (lower === 'gitlab.com' || lower.includes('gitlab')) return 'gitlab'
  return 'generic'
}

export function sanitizeUrlForDisplay(value) {
  try {
    const parsed = new URL(value)
    if (parsed.username || parsed.password) {
      parsed.username = '***'
      parsed.password = '***'
    }
    return parsed.toString()
  } catch {
    return String(value).replace(/\/\/[^/@\s]+@/g, '//***@')
  }
}