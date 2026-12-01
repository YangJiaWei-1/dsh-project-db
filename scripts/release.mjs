#!/usr/bin/env node
// 一键发版：递增版本号 → 自检 → 打包 → 更新桌面 profile 依赖并安装 → 提示重启。
// 用法：
//   npm run release              递增 patch（0.1.1 → 0.1.2），跑测试后打包安装
//   npm run release -- --minor   递增 minor
//   npm run release -- --skip-tests  跳过自检
//   npm run release -- --profile D:/path/to/profile  指定目标 profile
//   npm run release -- --no-bump 只重装当前版本（不推荐，npm 缓存可能命中旧包）
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'

const PKG_NAME = 'dsh-project-db'
const root = path.resolve(import.meta.dirname, '..')
const pkgFile = path.join(root, 'package.json')

const argv = process.argv.slice(2)
const flag = (name) => argv.includes(`--${name}`)
const valueOf = (name) => {
  const index = argv.indexOf(`--${name}`)
  return index >= 0 ? argv[index + 1] : ''
}

const fail = (message) => {
  console.error(`\n[release] 失败：${message}`)
  process.exit(1)
}

const run = (command, args, { cwd = root, quiet = false } = {}) => {
  const result = spawnSync(command, args, {
    cwd,
    stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: 'utf8',
  })
  if (result.error) fail(`${command} 无法执行：${result.error.message}`)
  if (result.status !== 0) {
    if (quiet) console.error(result.stdout || '', result.stderr || '')
    fail(`${command} ${args.join(' ')} 退出码 ${result.status}`)
  }
  return result
}

// Windows 下 npm 是 .cmd，Node 18+ 不允许直接 spawn，统一经 cmd.exe 调用。
const runNpm = (args, options) =>
  process.platform === 'win32'
    ? run(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `npm ${args.join(' ')}`], options)
    : run('npm', args, options)

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
const writeJson = (file, value) => fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8')

const bump = (version, kind) => {
  const [major, minor, patch] = version.split('.').map((part) => Number.parseInt(part, 10))
  if (kind === 'minor') return `${major}.${minor + 1}.0`
  if (kind === 'major') return `${major + 1}.0.0`
  return `${major}.${minor}.${patch + 1}`
}

// ---- 1. 版本号 ----
const pkg = readJson(pkgFile)
if (pkg.name !== PKG_NAME) fail(`package.json 的 name 是 ${pkg.name}，预期 ${PKG_NAME}`)
const previousVersion = pkg.version
if (!flag('no-bump')) {
  const kind = flag('major') ? 'major' : flag('minor') ? 'minor' : 'patch'
  pkg.version = bump(previousVersion, kind)
  writeJson(pkgFile, pkg)
}
const version = pkg.version
const tarball = `${PKG_NAME}-${version}.tgz`
console.log(`[release] ${previousVersion} → ${version}`)

// ---- 2. 自检 ----
if (!flag('skip-tests')) {
  console.log('[release] 运行测试…')
  runNpm(['test'], { quiet: true })
  console.log('[release] 测试通过')
}

// ---- 3. 打包 ----
console.log('[release] 打包…')
runNpm(['pack', '--silent'], { quiet: true })
const tarballPath = path.join(root, tarball)
if (!fs.existsSync(tarballPath)) fail(`未生成 ${tarball}`)
const integrity = `sha512-${crypto.createHash('sha512').update(fs.readFileSync(tarballPath)).digest('base64')}`
console.log(`[release] ${tarball} (${fs.statSync(tarballPath).size} bytes)`)

// ---- 4. 定位目标 profile ----
const explicit = valueOf('profile')
const candidates = explicit
  ? [explicit]
  : [
      process.env.DSH_PROFILE_DIR,
      path.join(os.homedir(), '.dsh', 'profiles', 'desktop'),
    ].filter(Boolean)
const profileDir = candidates.find((dir) => fs.existsSync(path.join(dir, 'package.json')))
if (!profileDir) {
  fail(
    `找不到已安装本插件的 profile（试过：${candidates.join('、')}）。用 --profile 指定，或先在面板里手动安装一次。`,
  )
}
const profilePkgFile = path.join(profileDir, 'package.json')
const profilePkg = readJson(profilePkgFile)
if (!profilePkg.dependencies?.[PKG_NAME]) {
  fail(`${profileDir} 的 dependencies 里没有 ${PKG_NAME}，请先在面板里安装一次`)
}

// 用正斜杠的 file: 说明符，Windows 上 npm 也认。
const spec = `file:${tarballPath.split(path.sep).join('/')}`
profilePkg.dependencies[PKG_NAME] = spec
writeJson(profilePkgFile, profilePkg)
console.log(`[release] profile ${profileDir}`)
console.log(`[release] dependency → ${spec}`)

// ---- 5. 同步 lock（同版本重装时 npm 会信旧 integrity，返回缓存里的旧包）----
const lockFile = path.join(profileDir, 'package-lock.json')
if (fs.existsSync(lockFile)) {
  const lock = readJson(lockFile)
  const entry = lock.packages?.[`node_modules/${PKG_NAME}`]
  if (entry) {
    entry.version = version
    entry.resolved = spec
    entry.integrity = integrity
    lock.version = lock.version || version
    writeJson(lockFile, lock)
    console.log('[release] 已同步 package-lock.json 的 resolved/integrity')
  }
}

// ---- 6. 安装（先删旧目录，避免 "up to date" 直接跳过）----
const installedDir = path.join(profileDir, 'node_modules', PKG_NAME)
fs.rmSync(installedDir, { recursive: true, force: true })
console.log('[release] 安装到 profile…')
runNpm(['install', '--no-audit', '--no-fund', '--legacy-peer-deps'], { cwd: profileDir, quiet: true })

// ---- 7. 校验安装结果 + 清理旧包 ----
const installedPkgFile = path.join(installedDir, 'package.json')
if (!fs.existsSync(installedPkgFile)) fail('安装后找不到 node_modules 里的插件目录')
const installedVersion = readJson(installedPkgFile).version
if (installedVersion !== version) fail(`安装版本是 ${installedVersion}，预期 ${version}`)

const missing = ['index.js', 'client.js', 'host/feishu/service.js', 'host/feishu/base.js', 'host/tools/feishu-tools.js'].filter(
  (rel) => !fs.existsSync(path.join(installedDir, rel)),
)
if (missing.length) fail(`安装产物缺少文件：${missing.join('、')}`)

for (const name of fs.readdirSync(root)) {
  if (name.startsWith(`${PKG_NAME}-`) && name.endsWith('.tgz') && name !== tarball) {
    fs.rmSync(path.join(root, name), { force: true })
    console.log(`[release] 清理旧包 ${name}`)
  }
}

console.log(`\n[release] 完成：${PKG_NAME}@${version} 已安装到 ${profileDir}`)
console.log('[release] 下一步：完全退出并重新打开 DSH，然后刷新面板页面。')
console.log(`[release] 自检：node -e "import('./node_modules/${PKG_NAME}/index.js').then(m=>console.log(Object.keys(m)))"`)