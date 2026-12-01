/**
 * Host-side secret box.
 *
 * Passwords are sealed with AES-256-GCM using a 32-byte key stored next to the
 * data (mode 0600). The key never leaves the host process and is never sent to
 * the panel, the tools, the audit log or the export envelope.
 */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

import { AppError } from '../errors.js'
import { ensurePrivateDir } from '../utils.js'

const ALGORITHM = 'aes-256-gcm'
const KEY_BYTES = 32
const IV_BYTES = 12

export class SecretBox {
  constructor({ keyFile }) {
    this.keyFile = keyFile
    this.key = null
  }

  loadKey() {
    if (this.key) return this.key
    try {
      const raw = fs.readFileSync(this.keyFile)
      if (raw.length !== KEY_BYTES) {
        throw new AppError('DATA_CORRUPT', '宿主密钥文件长度异常，无法解密已保存的连接口令。')
      }
      this.key = raw
      return this.key
    } catch (error) {
      if (error instanceof AppError) throw error
      if (error && error.code !== 'ENOENT') {
        throw new AppError('DATA_CORRUPT', '无法读取宿主密钥文件，已保存的连接口令暂时不可用。', { cause: error })
      }
    }
    ensurePrivateDir(path.dirname(this.keyFile))
    const key = crypto.randomBytes(KEY_BYTES)
    fs.writeFileSync(this.keyFile, key, { mode: 0o600 })
    try {
      fs.chmodSync(this.keyFile, 0o600)
    } catch {
      // ignore on Windows
    }
    this.key = key
    return key
  }

  seal(plaintext) {
    if (typeof plaintext !== 'string') throw new AppError('INTERNAL', '口令必须是字符串。')
    const key = this.loadKey()
    const iv = crypto.randomBytes(IV_BYTES)
    const cipher = crypto.createCipheriv(ALGORITHM, key, iv)
    const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
    return {
      v: 1,
      alg: ALGORITHM,
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: data.toString('base64'),
    }
  }

  open(entry) {
    if (!entry || typeof entry !== 'object' || entry.alg !== ALGORITHM) {
      throw new AppError('DATA_CORRUPT', '保存的连接口令格式无法识别。')
    }
    const key = this.loadKey()
    try {
      const decipher = crypto.createDecipheriv(ALGORITHM, key, Buffer.from(entry.iv, 'base64'))
      decipher.setAuthTag(Buffer.from(entry.tag, 'base64'))
      const plain = Buffer.concat([decipher.update(Buffer.from(entry.data, 'base64')), decipher.final()])
      return plain.toString('utf8')
    } catch (error) {
      throw new AppError(
        'DATA_CORRUPT',
        '连接口令解密失败：宿主密钥可能已更换或数据被修改。请编辑该连接并重新填写口令。',
        { cause: error },
      )
    }
  }
}