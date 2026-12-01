#!/usr/bin/env node
/**
 * 跨平台测试入口。
 *
 * 为什么需要它：`node --test` 的定位参数在 Windows 上既不吃 shell 通配符
 * （PowerShell / cmd 都不会替外部命令展开 `test/**\/*.test.js`），也不接受
 * 目录（会被当成模块去 require，报 MODULE_NOT_FOUND）。所以这里自己递归
 * 收集 `test/` 下的 `*.test.js`，再把绝对路径列表交给 `node --test`。
 */
import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const root = resolve(process.cwd(), 'test')

function collect(dir, acc = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      collect(full, acc)
    } else if (entry.isFile() && entry.name.endsWith('.test.js')) {
      acc.push(full)
    }
  }
  return acc
}

const files = collect(root).sort()
if (files.length === 0) {
  console.error('[test] 未在 test/ 下找到 *.test.js')
  process.exit(1)
}

console.log(`[test] 发现 ${files.length} 个测试文件`)
const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' })
process.exit(result.status ?? 1)
