#!/usr/bin/env node
/**
 * 项目知识导航只读工具（纯 Node 内置模块，零外部依赖）。
 *
 * 子命令：
 * - discover --root <dir> [--planning-root <dir>] [--index <relPath>...]
 * - freeze   --root <dir> [--planning-root <dir>] [--index <relPath>...] [--select <relPath>...]
 * - verify   --root <dir> [--planning-root <dir>] [--manifest <file|->]
 *
 * 退出码：
 * - 0：discover 在 stopScope 为 none 或 partial 时返回 0（单条链接错误会在对应条目中标明 status="error" 与 errorCode）；freeze 在全部请求条目成功冻结且 failedEntries 为空时返回 0；verify 在清单合法且全部条目复核通过（matched=true）时返回 0
 * - 1：discover 在 stopScope="global"（根入口或指定索引不可读/损坏）时返回 1；freeze 在任一条目失败（含损坏、缺失、越界、敏感路径、超限等）时返回 1；verify 在清单结构非法、batchFingerprint 失配或任一条目复核失败时返回 1
 * - 2：参数错误、--root/--planning-root 校验失败、verify 清单读取或 JSON 解析失败，或未预期内部异常
 */

import { createHash, randomBytes } from 'node:crypto'
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const MAX_FILE_BYTES = 256 * 1024
const MAX_TOTAL_BYTES = 1024 * 1024
const MAX_ENTRIES = 100
const MAX_LINE_BYTES = 8 * 1024
const MAX_PATH_BYTES = 256
const TEST_SCALE_NAV = 20
const TEST_SCALE_INDEX = 30
const HASH_RE = /^[0-9a-f]{64}$/
const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/
const ENCODED_TRAVERSAL_RE = /%2e|%2f|%5c|%00/i

const CASE_INSENSITIVE_FS = process.platform === 'darwin' || process.platform === 'win32'

function resolveRealpath(p) {
  if (typeof realpathSync.native === 'function') {
    return realpathSync.native(p)
  }
  return realpathSync(p)
}

function normalizePathForCompare(p) {
  const resolved = path.resolve(p)
  return CASE_INSENSITIVE_FS ? resolved.toLowerCase() : resolved
}

const DEFAULT_FS_OPS = {
  lstatSync,
  openSync,
  fstatSync,
  readSync,
  closeSync,
  realpathSync: resolveRealpath,
}

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const SKILL_DIR = resolveRealpath(path.resolve(SCRIPT_DIR, '..'))
const SKILLS_INSTALL_ROOT = resolveRealpath(path.dirname(SKILL_DIR))

const SENSITIVE_DIR_SEGMENTS = new Set(['.git', '.ssh', '.gnupg', '.aws'])
const SENSITIVE_FILENAMES = new Set([
  '.env',
  '.npmrc',
  '.pypirc',
  '.netrc',
  '.htpasswd',
  '.dockercfg',
  'credentials.json',
])
const SENSITIVE_EXTENSIONS = ['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore']
const SENSITIVE_PREFIXES = ['.env.', 'id_rsa', 'id_ed25519', 'id_ecdsa', 'id_dsa']

const URI_SCHEMES = [
  'mysql://',
  'postgres://',
  'postgresql://',
  'mongodb://',
  'mongodb+srv://',
  'redis://',
  'rediss://',
  'amqp://',
  'amqps://',
  'http://',
  'https://',
  'ftp://',
]

const TOKEN_PATTERNS = [
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /gh[opusr]_[A-Za-z0-9]{20,}/g,
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
]

const SECRET_ASSIGN_RE = /\b(password|passwd|pwd|secret|api_key|apikey|access_key|access_token|auth_token|private_key|client_secret|jwt_secret|db_password)\b([ \t]*[:=][ \t]*)(["']?)([^\s"'`#,;)]+)\3/gi

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

function compareCodePoint(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

export function computeBatchFingerprint(entries) {
  const sorted = [...entries].sort((a, b) => compareCodePoint(a.path, b.path))
  const payload = sorted.map(e => `${e.path}\0${e.sha256}\n`).join('')
  return sha256(Buffer.from(payload, 'utf8'))
}

function isSameOrInside(candidate, base) {
  const rel = path.relative(normalizePathForCompare(base), normalizePathForCompare(candidate))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function isStrictInside(candidate, base) {
  const rel = path.relative(normalizePathForCompare(base), normalizePathForCompare(candidate))
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

function toPosix(rel) {
  return rel.split(path.sep).join('/')
}

function validateRoot(rootArg, planningRootArg) {
  if (!rootArg || typeof rootArg !== 'string' || !rootArg.trim()) {
    return { ok: false, errorCode: 'INVALID_ROOT', error: '缺少必填参数 --root' }
  }
  let realRoot
  try {
    realRoot = resolveRealpath(rootArg)
    const st = statSync(realRoot)
    if (!st.isDirectory()) {
      return { ok: false, errorCode: 'INVALID_ROOT', error: '--root 不是目录' }
    }
  } catch (err) {
    return { ok: false, errorCode: 'INVALID_ROOT', error: `无法解析 --root：${err.message}` }
  }

  if (normalizePathForCompare(path.parse(realRoot).root) === normalizePathForCompare(realRoot)) {
    return { ok: false, errorCode: 'INVALID_ROOT', error: '--root 不得为文件系统根目录' }
  }

  try {
    const realHome = resolveRealpath(homedir())
    if (normalizePathForCompare(realRoot) === normalizePathForCompare(realHome)) {
      return { ok: false, errorCode: 'INVALID_ROOT', error: '--root 不得为用户家目录' }
    }
  } catch {
    // 某些隔离环境可能无家目录，跳过该对比
  }

  if (isSameOrInside(realRoot, SKILL_DIR) || isSameOrInside(realRoot, SKILLS_INSTALL_ROOT)) {
    return { ok: false, errorCode: 'INVALID_ROOT', error: '--root 不得等于或位于技能安装目录内' }
  }

  let realPlanningRoot = null
  if (planningRootArg) {
    try {
      realPlanningRoot = resolveRealpath(planningRootArg)
    } catch (err) {
      return { ok: false, errorCode: 'INVALID_ROOT', error: `无法解析 --planning-root：${err.message}` }
    }
    if (isSameOrInside(realRoot, realPlanningRoot)) {
      return { ok: false, errorCode: 'INVALID_ROOT', error: '--root 不得等于或位于 --planning-root 内' }
    }
  }

  return { ok: true, realRoot, realPlanningRoot }
}

function isSensitiveRelativePath(normRel) {
  const segments = normRel.split('/')
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i].toLowerCase()
    if (SENSITIVE_DIR_SEGMENTS.has(seg)) return true
    if (i < segments.length - 1 && (seg === '.env' || seg.startsWith('.env.'))) return true
  }
  const base = segments[segments.length - 1].toLowerCase()
  if (SENSITIVE_FILENAMES.has(base)) return true
  if (SENSITIVE_PREFIXES.some(p => base.startsWith(p))) return true
  if (SENSITIVE_EXTENSIONS.some(ext => base.endsWith(ext))) return true
  return false
}

function resolveProjectRelativePath(rawTarget, baseDir, realRoot) {
  if (typeof rawTarget !== 'string') {
    return { ok: false, errorCode: 'INVALID_LINK', error: '链接为空' }
  }
  let target = rawTarget.trim()
  if (target.startsWith('<') && target.endsWith('>')) {
    target = target.slice(1, -1).trim()
  }
  if (!target) {
    return { ok: false, errorCode: 'INVALID_LINK', error: '链接目标为空' }
  }
  if (target.includes('\0') || /[\x00-\x1f\x7f]/.test(target)) {
    return { ok: false, errorCode: 'INVALID_LINK', error: '链接包含非法控制字符' }
  }
  if (SCHEME_RE.test(target) || target.startsWith('//')) {
    return { ok: false, errorCode: 'PROTOCOL_FORBIDDEN', error: `禁止非相对协议链接：${target}` }
  }
  if (target.startsWith('/') || target.startsWith('\\')) {
    return { ok: false, errorCode: 'ABSOLUTE_PATH_FORBIDDEN', error: `禁止绝对路径链接：${target}` }
  }
  if (target.includes('\\')) {
    return { ok: false, errorCode: 'BACKSLASH_FORBIDDEN', error: `禁止反斜杠路径：${target}` }
  }
  if (ENCODED_TRAVERSAL_RE.test(target)) {
    return { ok: false, errorCode: 'ENCODED_TRAVERSAL_FORBIDDEN', error: `禁止编码穿越序列：${target}` }
  }

  const hashIdx = target.indexOf('#')
  const cleanTarget = hashIdx >= 0 ? target.slice(0, hashIdx) : target
  if (!cleanTarget) {
    return { ok: false, errorCode: 'INVALID_LINK', error: '剥离锚点后目标路径为空' }
  }

  const candidate = path.resolve(baseDir, cleanTarget)
  if (!isStrictInside(candidate, realRoot)) {
    return { ok: false, errorCode: 'PATH_OUTSIDE_ROOT', error: `路径超出项目根范围：${rawTarget}` }
  }

  if (isSameOrInside(candidate, SKILL_DIR) || isSameOrInside(candidate, SKILLS_INSTALL_ROOT)) {
    return { ok: false, errorCode: 'SKILL_DIR_FORBIDDEN', error: `禁止指向技能安装目录：${rawTarget}` }
  }

  const normRel = toPosix(path.relative(realRoot, candidate))
  if (Buffer.byteLength(normRel, 'utf8') > MAX_PATH_BYTES || normRel.includes('|')) {
    return { ok: false, errorCode: 'PATH_TOO_LONG', error: `路径超长或含非法字符：${normRel}` }
  }

  if (isSensitiveRelativePath(normRel)) {
    return { ok: false, errorCode: 'SENSITIVE_PATH_DENIED', error: `默认拒读敏感凭据路径：${normRel}` }
  }

  return { ok: true, normRel, fullPath: candidate }
}

/**
 * 统一安全打开与读取管线（discover / freeze / verify 强制共用）。
 * - 逐段拒绝任意符号链接
 * - POSIX O_RDONLY | O_NOFOLLOW | O_NONBLOCK 句柄级打开
 * - fstat 校验普通文件，拒目录/FIFO/设备
 * - 单文件 <= 256 KiB、总量 <= 1 MiB、单行 <= 8 KiB
 * - 读前后核对 dev/ino 与内容哈希，变化即丢弃
 * - 检空字节与非法 UTF-8 拒收二进制
 */
export function safeReadProjectFile(realRoot, normRel, budget, fsOps = DEFAULT_FS_OPS) {
  const {
    lstatSync: lstat = DEFAULT_FS_OPS.lstatSync,
    openSync: open = DEFAULT_FS_OPS.openSync,
    fstatSync: fstat = DEFAULT_FS_OPS.fstatSync,
    readSync: read = DEFAULT_FS_OPS.readSync,
    closeSync: close = DEFAULT_FS_OPS.closeSync,
    realpathSync: realpath = DEFAULT_FS_OPS.realpathSync,
  } = fsOps || DEFAULT_FS_OPS

  if (isSensitiveRelativePath(normRel)) {
    return { ok: false, errorCode: 'SENSITIVE_PATH_DENIED', error: `默认拒读敏感凭据路径：${normRel}` }
  }
  const fullPath = path.resolve(realRoot, normRel)
  if (!isStrictInside(fullPath, realRoot)) {
    return { ok: false, errorCode: 'PATH_OUTSIDE_ROOT', error: `路径越界：${normRel}` }
  }
  if (isSameOrInside(fullPath, SKILL_DIR) || isSameOrInside(fullPath, SKILLS_INSTALL_ROOT)) {
    return { ok: false, errorCode: 'SKILL_DIR_FORBIDDEN', error: `禁止读取技能安装目录：${normRel}` }
  }

  // 逐段 lstat 检查，拒绝路径中任何符号链接组件
  const segments = normRel.split('/')
  let cursor = realRoot
  for (let i = 0; i < segments.length; i++) {
    cursor = path.join(cursor, segments[i])
    let st
    try {
      st = lstat(cursor)
    } catch (err) {
      if (err.code === 'ENOENT') {
        return { ok: false, errorCode: 'FILE_NOT_FOUND', error: `文件不存在：${normRel}` }
      }
      return { ok: false, errorCode: 'READ_ERROR', error: `无法检查路径 ${normRel}：${err.message}` }
    }
    if (st.isSymbolicLink()) {
      return { ok: false, errorCode: 'SYMLINK_FORBIDDEN', error: `禁止读取符号链接：${normRel}` }
    }
    if (i < segments.length - 1) {
      if (!st.isDirectory()) {
        return { ok: false, errorCode: 'NON_REGULAR_FILE', error: `父路径不是目录：${normRel}` }
      }
    } else if (!st.isFile()) {
      return { ok: false, errorCode: 'NON_REGULAR_FILE', error: `不是普通文件：${normRel}` }
    }
  }

  // 解析规范真实大小写路径并再次核对边界与禁止域
  let realTarget
  try {
    realTarget = realpath(fullPath)
  } catch (err) {
    if (err.code === 'ENOENT') {
      return { ok: false, errorCode: 'FILE_NOT_FOUND', error: `文件不存在：${normRel}` }
    }
    return { ok: false, errorCode: 'READ_ERROR', error: `无法解析真实路径 ${normRel}：${err.message}` }
  }
  if (!isStrictInside(realTarget, realRoot)) {
    return { ok: false, errorCode: 'PATH_OUTSIDE_ROOT', error: `真实路径越界：${normRel}` }
  }
  if (isSameOrInside(realTarget, SKILL_DIR) || isSameOrInside(realTarget, SKILLS_INSTALL_ROOT)) {
    return { ok: false, errorCode: 'SKILL_DIR_FORBIDDEN', error: `禁止读取技能安装目录：${normRel}` }
  }
  const realRel = toPosix(path.relative(realRoot, realTarget))
  if (isSensitiveRelativePath(realRel)) {
    return { ok: false, errorCode: 'SENSITIVE_PATH_DENIED', error: `默认拒读敏感凭据路径：${normRel}` }
  }

  let flags = fsConstants.O_RDONLY
  if (typeof fsConstants.O_NOFOLLOW === 'number') flags |= fsConstants.O_NOFOLLOW
  if (typeof fsConstants.O_NONBLOCK === 'number') flags |= fsConstants.O_NONBLOCK

  let fd = null
  try {
    fd = open(fullPath, flags)
  } catch (err) {
    if (err.code === 'ELOOP') {
      return { ok: false, errorCode: 'SYMLINK_FORBIDDEN', error: `禁止打开符号链接：${normRel}` }
    }
    if (err.code === 'ENOENT') {
      return { ok: false, errorCode: 'FILE_NOT_FOUND', error: `文件不存在：${normRel}` }
    }
    if (err.code === 'ENXIO' || err.code === 'EAGAIN' || err.code === 'EISDIR') {
      return { ok: false, errorCode: 'NON_REGULAR_FILE', error: `不是可安全读取的普通文件：${normRel}` }
    }
    return { ok: false, errorCode: 'READ_ERROR', error: `打开文件失败 ${normRel}：${err.message}` }
  }

  try {
    const stBefore = fstat(fd, { bigint: true })
    if (!stBefore.isFile()) {
      return { ok: false, errorCode: 'NON_REGULAR_FILE', error: `句柄不是普通文件：${normRel}` }
    }
    if (stBefore.size > BigInt(MAX_FILE_BYTES)) {
      return {
        ok: false,
        errorCode: 'FILE_TOO_LARGE',
        error: `文件超过单文件 256 KiB 上限（${stBefore.size} 字节）：${normRel}`,
      }
    }
    if (budget.totalBytes + Number(stBefore.size) > MAX_TOTAL_BYTES) {
      return {
        ok: false,
        errorCode: 'TOTAL_SIZE_EXCEEDED',
        error: `累计读取超过 1 MiB 上限：${normRel}`,
      }
    }

    const readAllFromStart = () => {
      const chunks = []
      let pos = 0
      const scratch = Buffer.allocUnsafe(16384)
      while (true) {
        const n = read(fd, scratch, 0, scratch.length, pos)
        if (n === 0) break
        pos += n
        if (pos > MAX_FILE_BYTES) {
          return { ok: false, errorCode: 'FILE_TOO_LARGE', error: `读取超过单文件 256 KiB 上限：${normRel}` }
        }
        if (budget.totalBytes + pos > MAX_TOTAL_BYTES) {
          return { ok: false, errorCode: 'TOTAL_SIZE_EXCEEDED', error: `累计读取超过 1 MiB 上限：${normRel}` }
        }
        chunks.push(Buffer.from(scratch.subarray(0, n)))
      }
      return { ok: true, buffer: Buffer.concat(chunks, pos) }
    }

    const pass1 = readAllFromStart()
    if (!pass1.ok) return pass1
    const hash1 = sha256(pass1.buffer)

    const stAfter = fstat(fd, { bigint: true })
    let stPath
    try {
      stPath = lstat(fullPath, { bigint: true })
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
        return { ok: false, errorCode: 'CONCURRENT_MODIFICATION', error: `读取期间文件被删除或移动：${normRel}` }
      }
      throw err
    }
    if (
      stPath.isSymbolicLink() ||
      stBefore.dev !== stAfter.dev ||
      stBefore.ino !== stAfter.ino ||
      stAfter.dev !== stPath.dev ||
      stAfter.ino !== stPath.ino
    ) {
      return { ok: false, errorCode: 'CONCURRENT_MODIFICATION', error: `读取期间文件身份变化：${normRel}` }
    }

    const pass2 = readAllFromStart()
    if (!pass2.ok) return pass2
    const hash2 = sha256(pass2.buffer)
    if (hash1 !== hash2) {
      return { ok: false, errorCode: 'CONCURRENT_MODIFICATION', error: `读取期间文件内容变化：${normRel}` }
    }

    const buffer = pass1.buffer
    if (buffer.includes(0)) {
      return { ok: false, errorCode: 'BINARY_FILE_DENIED', error: `拒绝二进制文件（含空字节）：${normRel}` }
    }

    let text
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(buffer)
    } catch {
      return { ok: false, errorCode: 'BINARY_FILE_DENIED', error: `拒绝非法 UTF-8 文件：${normRel}` }
    }

    const lines = text.split('\n')
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].endsWith('\r') ? lines[i].slice(0, -1) : lines[i]
      if (Buffer.byteLength(line, 'utf8') > MAX_LINE_BYTES) {
        return {
          ok: false,
          errorCode: 'LINE_TOO_LONG',
          error: `第 ${i + 1} 行超过 8 KiB 单行上限：${normRel}`,
        }
      }
    }

    budget.totalBytes += buffer.length
    return {
      ok: true,
      path: normRel,
      sha256: hash1,
      bytes: buffer.length,
      dev: String(stAfter.dev),
      ino: String(stAfter.ino),
      text,
    }
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
      return { ok: false, errorCode: 'CONCURRENT_MODIFICATION', error: `读取期间文件状态变化：${normRel}` }
    }
    return { ok: false, errorCode: 'READ_ERROR', error: `读取文件失败 ${normRel}：${err?.message ?? String(err)}` }
  } finally {
    if (fd !== null) {
      try {
        close(fd)
      } catch {
        // 忽略关闭句柄时的二次异常
      }
    }
  }
}

/** 行级线性扫描与状态机脱敏：掩码私钥块、含口令 URI、高置信令牌与密钥赋值，绝不回显原值。 */
function maskSensitiveContent(text) {
  const rawLines = text.split('\n')
  const out = []
  let inPrivateKey = false
  let maskedCount = 0

  for (const rawLine of rawLines) {
    const hasCR = rawLine.endsWith('\r')
    const line = hasCR ? rawLine.slice(0, -1) : rawLine

    if (inPrivateKey) {
      const endIdx = line.indexOf('-----END ')
      if (endIdx !== -1 && line.includes('PRIVATE KEY-----', endIdx)) {
        inPrivateKey = false
      }
      continue
    }

    const beginIdx = line.indexOf('-----BEGIN ')
    if (beginIdx !== -1) {
      const beginEndMarker = line.indexOf('PRIVATE KEY-----', beginIdx)
      if (beginEndMarker !== -1) {
        const afterBegin = line.slice(beginEndMarker + 'PRIVATE KEY-----'.length)
        const endIdx = afterBegin.indexOf('-----END ')
        const closedOnSameLine = endIdx !== -1 && afterBegin.includes('PRIVATE KEY-----', endIdx)
        if (!closedOnSameLine) {
          inPrivateKey = true
        }
        maskedCount++
        out.push('[REDACTED:PRIVATE_KEY]')
        continue
      }
    }

    let maskedLine = line

    // 1) 含口令的连接 URI（线性扫描，先截 authority 段再按最后 @ 切分，不使用回溯正则）
    for (const scheme of URI_SCHEMES) {
      let searchFrom = 0
      while (true) {
        const idx = maskedLine.toLowerCase().indexOf(scheme, searchFrom)
        if (idx === -1) break
        const authStart = idx + scheme.length
        let endIdx = authStart
        while (endIdx < maskedLine.length && !/[\s"'`<>)\]]/.test(maskedLine[endIdx])) endIdx++
        const segment = maskedLine.slice(authStart, endIdx)
        let authorityEnd = segment.length
        for (let k = 0; k < segment.length; k++) {
          const ch = segment[k]
          if (ch === '/' || ch === '?' || ch === '#') {
            authorityEnd = k
            break
          }
        }
        const authority = segment.slice(0, authorityEnd)
        const atIdx = authority.lastIndexOf('@')
        if (atIdx > 0) {
          const userInfo = authority.slice(0, atIdx)
          const colonIdx = userInfo.indexOf(':')
          if (colonIdx >= 0 && colonIdx < userInfo.length - 1) {
            const password = userInfo.slice(colonIdx + 1)
            if (!password.startsWith('[REDACTED:')) {
              const before = maskedLine.slice(0, authStart + colonIdx + 1)
              const after = maskedLine.slice(authStart + atIdx)
              maskedLine = `${before}[REDACTED:URI_PASSWORD]${after}`
              maskedCount++
              searchFrom = before.length + '[REDACTED:URI_PASSWORD]'.length
              continue
            }
          }
        }
        searchFrom = endIdx
      }
    }

    // 2) 高置信令牌前缀
    for (const pattern of TOKEN_PATTERNS) {
      pattern.lastIndex = 0
      maskedLine = maskedLine.replace(pattern, () => {
        maskedCount++
        return '[REDACTED:TOKEN]'
      })
    }

    // 3) 高置信敏感键名赋值
    SECRET_ASSIGN_RE.lastIndex = 0
    maskedLine = maskedLine.replace(SECRET_ASSIGN_RE, (full, key, sep, quote, val) => {
      const lower = val.toLowerCase()
      if (
        val.length < 6 ||
        val.startsWith('[REDACTED:') ||
        val.startsWith('<') ||
        val.startsWith('${') ||
        lower === 'example' ||
        lower === 'placeholder' ||
        lower === 'changeme' ||
        /^\*+$/.test(val)
      ) {
        return full
      }
      maskedCount++
      return `${key}${sep}${quote}[REDACTED:SECRET]${quote}`
    })

    out.push(maskedLine)
  }

  return {
    content: out.join('\n'),
    masked: maskedCount > 0,
    maskedCount,
  }
}

function nextFenceState(line, fence) {
  if (fence) {
    const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
    if (close && close[1][0] === fence.char && close[1].length >= fence.length) {
      return { fence: null, fencedLine: true }
    }
    return { fence, fencedLine: true }
  }
  const open = /^ {0,3}(`{3,})([^`]*)$/.exec(line) || /^ {0,3}(~{3,})(.*)$/.exec(line)
  if (open) return { fence: { char: open[1][0], length: open[1].length }, fencedLine: true }
  return { fence: null, fencedLine: false }
}

function parsePipeCells(line) {
  const trimmed = line.trim()
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|') || trimmed.length < 2) return null
  const cells = []
  let current = ''
  for (let i = 1; i < trimmed.length - 1; i++) {
    const ch = trimmed[i]
    if (ch === '\\' && i + 1 < trimmed.length - 1 && trimmed[i + 1] === '|') {
      current += '|'
      i++
    } else if (ch === '|') {
      cells.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }
  cells.push(current.trim())
  return cells
}

function isDividerRow(cells, expectedLen) {
  return cells && cells.length === expectedLen && cells.every(c => /^:?-{3,}:?$|^:?-{1,}:?$/.test(c))
}

/** 线性解析单元格内的 Markdown 链接，确保恰好 1 个链接且不含多链。 */
function extractSingleMarkdownLink(cell) {
  const links = []
  let i = 0
  while (i < cell.length) {
    if (cell[i] === '[') {
      const closeBracket = cell.indexOf(']', i + 1)
      if (closeBracket > i + 1 && cell[closeBracket + 1] === '(') {
        const closeParen = cell.indexOf(')', closeBracket + 2)
        if (closeParen > closeBracket + 2) {
          links.push({
            text: cell.slice(i + 1, closeBracket),
            target: cell.slice(closeBracket + 2, closeParen),
          })
          i = closeParen + 1
          continue
        }
      }
    }
    i++
  }
  if (links.length !== 1) return null
  return links[0]
}

function parseNavigationTable(text, realRoot) {
  const lines = text.split('\n').map(l => (l.endsWith('\r') ? l.slice(0, -1) : l))
  let fence = null
  const sectionRanges = []
  let activeSection = null

  for (let i = 0; i < lines.length; i++) {
    const state = nextFenceState(lines[i], fence)
    fence = state.fence
    if (state.fencedLine) continue

    if (/^##\s+项目知识导航[ \t]*$/.test(lines[i])) {
      if (activeSection) {
        activeSection.end = i
        sectionRanges.push(activeSection)
      }
      activeSection = { start: i + 1, end: lines.length, headingLine: i + 1 }
    } else if (activeSection && /^#{1,2}\s+/.test(lines[i])) {
      activeSection.end = i
      sectionRanges.push(activeSection)
      activeSection = null
    }
  }
  if (activeSection) sectionRanges.push(activeSection)

  if (sectionRanges.length === 0) {
    return {
      status: 'missing',
      errorCode: null,
      error: null,
      tableCount: 0,
      overTestScale: false,
      warnings: [],
      entries: [],
    }
  }
  if (sectionRanges.length > 1) {
    return {
      status: 'corrupted',
      errorCode: 'DECLARATION_CORRUPTED',
      error: `存在 ${sectionRanges.length} 个重复的「## 项目知识导航」小节`,
      tableCount: sectionRanges.length,
      overTestScale: false,
      warnings: [],
      entries: [],
    }
  }

  const range = sectionRanges[0]
  fence = null
  const tables = []
  let i = range.start
  while (i < range.end) {
    const state = nextFenceState(lines[i], fence)
    fence = state.fence
    if (state.fencedLine) {
      i++
      continue
    }
    const cells = parsePipeCells(lines[i])
    if (cells) {
      const startLine = i
      const rows = []
      while (i < range.end) {
        const s2 = nextFenceState(lines[i], fence)
        if (s2.fencedLine) {
          fence = s2.fence
          break
        }
        const c2 = parsePipeCells(lines[i])
        if (!c2) break
        rows.push({ line: i + 1, cells: c2 })
        i++
      }
      tables.push({ startLine: startLine + 1, rows })
      continue
    }
    i++
  }

  if (tables.length !== 1) {
    return {
      status: 'corrupted',
      errorCode: 'DECLARATION_CORRUPTED',
      error: tables.length === 0 ? '「## 项目知识导航」缺少导航表' : `「## 项目知识导航」存在 ${tables.length} 张重复表`,
      tableCount: tables.length,
      overTestScale: false,
      warnings: [],
      entries: [],
    }
  }

  const table = tables[0]
  if (table.rows.length < 2) {
    return {
      status: 'corrupted',
      errorCode: 'DECLARATION_CORRUPTED',
      error: '导航表缺少表头或分隔行',
      tableCount: 1,
      overTestScale: false,
      warnings: [],
      entries: [],
    }
  }

  const header = table.rows[0].cells
  const divider = table.rows[1].cells
  if (
    header.length !== 3 ||
    header[0] !== '触发场景' ||
    header[1] !== '类型' ||
    header[2] !== '入口' ||
    !isDividerRow(divider, 3)
  ) {
    return {
      status: 'corrupted',
      errorCode: 'DECLARATION_CORRUPTED',
      error: '导航表表头必须精确为「触发场景 | 类型 | 入口」',
      tableCount: 1,
      overTestScale: false,
      warnings: [],
      entries: [],
    }
  }

  const dataRows = table.rows.slice(2)
  if (dataRows.length > MAX_ENTRIES) {
    return {
      status: 'corrupted',
      errorCode: 'LIMIT_EXCEEDED',
      error: `导航表条目数（${dataRows.length}）超过运行上限 ${MAX_ENTRIES}`,
      tableCount: 1,
      overTestScale: true,
      warnings: [],
      entries: [],
    }
  }

  const entries = []
  for (const row of dataRows) {
    if (row.cells.length !== 3) {
      return {
        status: 'corrupted',
        errorCode: 'DECLARATION_CORRUPTED',
        error: `第 ${row.line} 行列数不等于 3`,
        tableCount: 1,
        overTestScale: false,
        warnings: [],
        entries: [],
      }
    }
    const [scenario, type, entryCell] = row.cells
    if (!scenario) {
      return {
        status: 'corrupted',
        errorCode: 'DECLARATION_CORRUPTED',
        error: `第 ${row.line} 行触发场景为空`,
        tableCount: 1,
        overTestScale: false,
        warnings: [],
        entries: [],
      }
    }
    if (type !== '文档' && type !== '索引') {
      return {
        status: 'corrupted',
        errorCode: 'DECLARATION_CORRUPTED',
        error: `第 ${row.line} 行类型「${type}」非法，仅允许「文档」或「索引」`,
        tableCount: 1,
        overTestScale: false,
        warnings: [],
        entries: [],
      }
    }
    const link = extractSingleMarkdownLink(entryCell)
    if (!link) {
      return {
        status: 'corrupted',
        errorCode: 'DECLARATION_CORRUPTED',
        error: `第 ${row.line} 行入口必须包含且仅包含 1 个 Markdown 链接`,
        tableCount: 1,
        overTestScale: false,
        warnings: [],
        entries: [],
      }
    }

    const resolved = resolveProjectRelativePath(link.target, realRoot, realRoot)
    entries.push({
      line: row.line,
      scenario,
      type,
      linkText: link.text,
      rawLink: link.target,
      path: resolved.ok ? resolved.normRel : null,
      status: resolved.ok ? 'ok' : 'error',
      errorCode: resolved.ok ? null : resolved.errorCode,
      error: resolved.ok ? null : resolved.error,
    })
  }

  const warnings = []
  const overTestScale = entries.length > TEST_SCALE_NAV
  if (overTestScale) {
    warnings.push(`导航表共 ${entries.length} 条，超过测试规模 ${TEST_SCALE_NAV} 条，在运行限额 ${MAX_ENTRIES} 条内已全量处理`)
  }

  return {
    status: 'ok',
    errorCode: null,
    error: null,
    tableCount: 1,
    overTestScale,
    warnings,
    entries,
  }
}

function parseIndexTable(text, indexNormRel, realRoot, declaredIndexPaths) {
  const lines = text.split('\n').map(l => (l.endsWith('\r') ? l.slice(0, -1) : l))
  let fence = null
  const matchedTables = []
  let i = 0
  while (i < lines.length) {
    const state = nextFenceState(lines[i], fence)
    fence = state.fence
    if (state.fencedLine) {
      i++
      continue
    }
    const cells = parsePipeCells(lines[i])
    if (cells) {
      const rows = []
      while (i < lines.length) {
        const s2 = nextFenceState(lines[i], fence)
        if (s2.fencedLine) {
          fence = s2.fence
          break
        }
        const c2 = parsePipeCells(lines[i])
        if (!c2) break
        rows.push({ line: i + 1, cells: c2 })
        i++
      }
      if (
        rows.length >= 2 &&
        rows[0].cells.length === 2 &&
        rows[0].cells[0] === '适用场景' &&
        rows[0].cells[1] === '规则文档' &&
        isDividerRow(rows[1].cells, 2)
      ) {
        matchedTables.push(rows)
      }
      continue
    }
    i++
  }

  if (matchedTables.length !== 1) {
    return {
      status: 'corrupted',
      errorCode: 'DECLARATION_CORRUPTED',
      error: matchedTables.length === 0 ? `索引 ${indexNormRel} 缺少「适用场景 | 规则文档」表` : `索引 ${indexNormRel} 存在多张索引表`,
      overTestScale: false,
      warnings: [],
      entries: [],
    }
  }

  const dataRows = matchedTables[0].slice(2)
  if (dataRows.length > MAX_ENTRIES) {
    return {
      status: 'corrupted',
      errorCode: 'LIMIT_EXCEEDED',
      error: `索引 ${indexNormRel} 条目数（${dataRows.length}）超过运行上限 ${MAX_ENTRIES}`,
      overTestScale: true,
      warnings: [],
      entries: [],
    }
  }

  const indexDir = path.dirname(path.resolve(realRoot, indexNormRel))
  const entries = []
  for (const row of dataRows) {
    if (row.cells.length !== 2 || !row.cells[0]) {
      return {
        status: 'corrupted',
        errorCode: 'DECLARATION_CORRUPTED',
        error: `索引 ${indexNormRel} 第 ${row.line} 行格式损坏`,
        overTestScale: false,
        warnings: [],
        entries: [],
      }
    }
    const [scenario, docCell] = row.cells
    const link = extractSingleMarkdownLink(docCell)
    if (!link) {
      return {
        status: 'corrupted',
        errorCode: 'DECLARATION_CORRUPTED',
        error: `索引 ${indexNormRel} 第 ${row.line} 行必须包含且仅包含 1 个 Markdown 链接`,
        overTestScale: false,
        warnings: [],
        entries: [],
      }
    }

    const resolved = resolveProjectRelativePath(link.target, indexDir, realRoot)
    if (!resolved.ok) {
      entries.push({
        line: row.line,
        scenario,
        linkText: link.text,
        rawLink: link.target,
        path: null,
        status: 'error',
        errorCode: resolved.errorCode,
        error: resolved.error,
      })
      continue
    }

    // 拦截二级索引回指根 AGENTS.md 或任何已声明索引文件（含自身与其他索引）
    const targetLower = resolved.normRel.toLowerCase()
    if (
      targetLower === 'agents.md' ||
      resolved.normRel === indexNormRel ||
      declaredIndexPaths.has(resolved.normRel) ||
      declaredIndexPaths.has(targetLower)
    ) {
      entries.push({
        line: row.line,
        scenario,
        linkText: link.text,
        rawLink: link.target,
        path: resolved.normRel,
        status: 'error',
        errorCode: 'INDEX_CYCLE',
        error: `禁止二级索引指向根 AGENTS.md 或已声明索引文件：${resolved.normRel}`,
      })
      continue
    }

    entries.push({
      line: row.line,
      scenario,
      linkText: link.text,
      rawLink: link.target,
      path: resolved.normRel,
      status: 'ok',
      errorCode: null,
      error: null,
    })
  }

  const warnings = []
  const overTestScale = entries.length > TEST_SCALE_INDEX
  if (overTestScale) {
    warnings.push(`索引 ${indexNormRel} 共 ${entries.length} 条，超过测试规模 ${TEST_SCALE_INDEX} 条，在运行限额 ${MAX_ENTRIES} 条内已全量处理`)
  }

  return {
    status: 'ok',
    errorCode: null,
    error: null,
    overTestScale,
    warnings,
    entries,
  }
}

function buildDynamicFence(batchFingerprint, texts) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const nonce = randomBytes(12).toString('hex')
    const token = `${batchFingerprint.slice(0, 12)}-${nonce}`
    const begin = `<<<UNTRUSTED-PROJECT-DATA:${token}:BEGIN>>>`
    const end = `<<<UNTRUSTED-PROJECT-DATA:${token}:END>>>`
    const collides = texts.some(t => t.includes(begin) || t.includes(end))
    if (!collides) {
      return { token, begin, end, escaped: false }
    }
  }
  const fallbackToken = `${batchFingerprint.slice(0, 12)}-${randomBytes(16).toString('hex')}`
  return {
    token: fallbackToken,
    begin: `<<<UNTRUSTED-PROJECT-DATA:${fallbackToken}:BEGIN>>>`,
    end: `<<<UNTRUSTED-PROJECT-DATA:${fallbackToken}:END>>>`,
    escaped: true,
  }
}

function wrapWithFence(fence, docPath, docSha, content) {
  let safeBody = content
  if (safeBody.includes(fence.end)) safeBody = safeBody.split(fence.end).join(fence.end.replace('<<<', '<\u200b<<'))
  if (safeBody.includes(fence.begin)) safeBody = safeBody.split(fence.begin).join(fence.begin.replace('<<<', '<\u200b<<'))
  return `${fence.begin}\n[path: ${docPath} | sha256: ${docSha}]\n${safeBody}\n${fence.end}`
}

const VALUE_FLAGS = new Set(['--root', '--planning-root', '--index', '--select', '--manifest'])

function parseArgs(argv) {
  const [command, ...rest] = argv
  const opts = { root: null, planningRoot: null, indexes: [], selects: [], manifest: null }
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]
    if (!VALUE_FLAGS.has(arg)) {
      return { ok: false, error: `未知参数：${arg}` }
    }
    const next = rest[++i]
    if (next === undefined || !next.trim() || (next.startsWith('--') && !(arg === '--manifest' && next === '-'))) {
      return { ok: false, error: `参数 ${arg} 缺少有效取值` }
    }
    if (arg === '--root') opts.root = next
    else if (arg === '--planning-root') opts.planningRoot = next
    else if (arg === '--index') opts.indexes.push(next)
    else if (arg === '--select') opts.selects.push(next)
    else if (arg === '--manifest') opts.manifest = next
  }
  return { ok: true, command, opts }
}

function runDiscover(realRoot, opts) {
  const budget = { totalBytes: 0 }
  const warnings = []
  const errors = []

  const agentsRead = safeReadProjectFile(realRoot, 'AGENTS.md', budget)
  if (!agentsRead.ok && agentsRead.errorCode === 'FILE_NOT_FOUND') {
    return {
      exitCode: 0,
      result: {
        command: 'discover',
        ok: true,
        root: realRoot,
        mode: 'none',
        stopScope: 'none',
        agents: { exists: false, path: 'AGENTS.md', sha256: null, status: 'missing', errorCode: null, error: null },
        navigation: { status: 'missing', errorCode: null, error: null, tableCount: 0, overTestScale: false, warnings: [], entries: [] },
        indexes: [],
        warnings: [],
        errors: [],
      },
    }
  }

  if (!agentsRead.ok) {
    return {
      exitCode: 1,
      result: {
        command: 'discover',
        ok: false,
        root: realRoot,
        mode: 'corrupted',
        stopScope: 'global',
        agents: { exists: true, path: 'AGENTS.md', sha256: null, status: 'error', errorCode: agentsRead.errorCode, error: agentsRead.error },
        navigation: { status: 'corrupted', errorCode: agentsRead.errorCode, error: agentsRead.error, tableCount: 0, overTestScale: false, warnings: [], entries: [] },
        indexes: [],
        warnings: [],
        errors: [{ path: 'AGENTS.md', errorCode: agentsRead.errorCode, error: agentsRead.error }],
      },
    }
  }

  const nav = parseNavigationTable(agentsRead.text, realRoot)
  warnings.push(...nav.warnings)

  if (nav.status === 'corrupted') {
    return {
      exitCode: 1,
      result: {
        command: 'discover',
        ok: false,
        root: realRoot,
        mode: 'corrupted',
        stopScope: 'global',
        agents: { exists: true, path: 'AGENTS.md', sha256: agentsRead.sha256, status: 'ok', errorCode: null, error: null },
        navigation: nav,
        indexes: [],
        warnings,
        errors: [{ path: 'AGENTS.md', errorCode: nav.errorCode, error: nav.error }],
      },
    }
  }

  const declaredIndexPaths = new Set()
  for (const e of nav.entries) {
    if (e.type === '索引' && e.status === 'ok' && e.path) {
      declaredIndexPaths.add(e.path)
      declaredIndexPaths.add(e.path.toLowerCase())
    }
  }

  const indexes = []
  let stopScope = nav.entries.some(e => e.status === 'error') ? 'partial' : 'none'

  for (const rawIdx of opts.indexes) {
    const resolved = resolveProjectRelativePath(rawIdx, realRoot, realRoot)
    if (!resolved.ok) {
      stopScope = 'global'
      indexes.push({
        path: rawIdx,
        sha256: null,
        status: 'error',
        errorCode: resolved.errorCode,
        error: resolved.error,
        overTestScale: false,
        warnings: [],
        entries: [],
      })
      errors.push({ path: rawIdx, errorCode: resolved.errorCode, error: resolved.error })
      continue
    }

    const idxRead = safeReadProjectFile(realRoot, resolved.normRel, budget)
    if (!idxRead.ok) {
      stopScope = 'global'
      indexes.push({
        path: resolved.normRel,
        sha256: null,
        status: 'error',
        errorCode: idxRead.errorCode,
        error: idxRead.error,
        overTestScale: false,
        warnings: [],
        entries: [],
      })
      errors.push({ path: resolved.normRel, errorCode: idxRead.errorCode, error: idxRead.error })
      continue
    }

    const parsedIdx = parseIndexTable(idxRead.text, resolved.normRel, realRoot, declaredIndexPaths)
    warnings.push(...parsedIdx.warnings)
    if (parsedIdx.status === 'corrupted') {
      stopScope = 'global'
      errors.push({ path: resolved.normRel, errorCode: parsedIdx.errorCode, error: parsedIdx.error })
    } else if (parsedIdx.entries.some(e => e.status === 'error') && stopScope === 'none') {
      stopScope = 'partial'
    }

    indexes.push({
      path: resolved.normRel,
      sha256: idxRead.sha256,
      ...parsedIdx,
    })
  }

  const mode = nav.status === 'missing' ? 'inline-only' : 'routed'
  const ok = stopScope !== 'global'
  return {
    exitCode: ok ? 0 : 1,
    result: {
      command: 'discover',
      ok,
      root: realRoot,
      mode,
      stopScope,
      agents: { exists: true, path: 'AGENTS.md', sha256: agentsRead.sha256, status: 'ok', errorCode: null, error: null },
      navigation: nav,
      indexes,
      warnings,
      errors,
    },
  }
}

function runFreeze(realRoot, opts) {
  const budget = { totalBytes: 0 }
  const warnings = []
  const failedEntries = []
  const seenDevIno = new Set()
  const seenPaths = new Set()
  const collected = []
  let stopScope = 'none'

  const agentsRead = safeReadProjectFile(realRoot, 'AGENTS.md', budget)
  const declaredIndexPaths = new Set()

  if (agentsRead.ok) {
    const nav = parseNavigationTable(agentsRead.text, realRoot)
    warnings.push(...nav.warnings)
    if (nav.status === 'corrupted') {
      return {
        exitCode: 1,
        result: {
          command: 'freeze',
          ok: false,
          root: realRoot,
          stopScope: 'global',
          trustLevel: 'untrusted-project-data',
          batchFingerprint: null,
          entries: [],
          documents: [],
          failedEntries: [{ path: 'AGENTS.md', errorCode: nav.errorCode, error: nav.error }],
          warnings,
        },
      }
    }
    for (const e of nav.entries) {
      if (e.type === '索引' && e.status === 'ok' && e.path) {
        declaredIndexPaths.add(e.path)
        declaredIndexPaths.add(e.path.toLowerCase())
      }
    }
    const devInoKey = `${agentsRead.dev}:${agentsRead.ino}`
    seenDevIno.add(devInoKey)
    seenPaths.add('AGENTS.md')
    collected.push({ ...agentsRead, kind: 'root' })
  } else if (agentsRead.errorCode !== 'FILE_NOT_FOUND') {
    return {
      exitCode: 1,
      result: {
        command: 'freeze',
        ok: false,
        root: realRoot,
        stopScope: 'global',
        trustLevel: 'untrusted-project-data',
        batchFingerprint: null,
        entries: [],
        documents: [],
        failedEntries: [{ path: 'AGENTS.md', errorCode: agentsRead.errorCode, error: agentsRead.error }],
        warnings,
      },
    }
  }

  // 读取涉及的 1 层索引
  for (const rawIdx of opts.indexes) {
    const resolved = resolveProjectRelativePath(rawIdx, realRoot, realRoot)
    if (!resolved.ok) {
      stopScope = 'global'
      failedEntries.push({ path: rawIdx, kind: 'index', errorCode: resolved.errorCode, error: resolved.error })
      continue
    }
    if (seenPaths.has(resolved.normRel)) continue
    if (collected.length >= MAX_ENTRIES) {
      stopScope = 'global'
      failedEntries.push({
        path: resolved.normRel,
        kind: 'index',
        errorCode: 'LIMIT_EXCEEDED',
        error: `条目数超过单次最大 ${MAX_ENTRIES} 条上限`,
      })
      continue
    }
    const idxRead = safeReadProjectFile(realRoot, resolved.normRel, budget)
    if (!idxRead.ok) {
      stopScope = 'global'
      failedEntries.push({ path: resolved.normRel, kind: 'index', errorCode: idxRead.errorCode, error: idxRead.error })
      continue
    }
    const parsedIdx = parseIndexTable(idxRead.text, resolved.normRel, realRoot, declaredIndexPaths)
    warnings.push(...parsedIdx.warnings)
    if (parsedIdx.status === 'corrupted') {
      stopScope = 'global'
      failedEntries.push({ path: resolved.normRel, kind: 'index', errorCode: parsedIdx.errorCode, error: parsedIdx.error })
      continue
    }
    const devInoKey = `${idxRead.dev}:${idxRead.ino}`
    if (!seenDevIno.has(devInoKey)) {
      seenDevIno.add(devInoKey)
      seenPaths.add(resolved.normRel)
      collected.push({ ...idxRead, kind: 'index' })
    }
  }

  // 读取所选目标文档
  for (const rawSel of opts.selects) {
    const resolved = resolveProjectRelativePath(rawSel, realRoot, realRoot)
    if (!resolved.ok) {
      if (stopScope === 'none') stopScope = 'partial'
      failedEntries.push({ path: rawSel, kind: 'document', errorCode: resolved.errorCode, error: resolved.error })
      continue
    }
    if (seenPaths.has(resolved.normRel)) continue
    if (collected.length >= MAX_ENTRIES) {
      if (stopScope === 'none') stopScope = 'partial'
      failedEntries.push({
        path: resolved.normRel,
        kind: 'document',
        errorCode: 'LIMIT_EXCEEDED',
        error: `条目数超过单次最大 ${MAX_ENTRIES} 条上限`,
      })
      continue
    }
    const docRead = safeReadProjectFile(realRoot, resolved.normRel, budget)
    if (!docRead.ok) {
      if (stopScope === 'none') stopScope = 'partial'
      failedEntries.push({ path: resolved.normRel, kind: 'document', errorCode: docRead.errorCode, error: docRead.error })
      continue
    }
    const devInoKey = `${docRead.dev}:${docRead.ino}`
    if (seenDevIno.has(devInoKey)) {
      seenPaths.add(resolved.normRel)
      continue
    }
    seenDevIno.add(devInoKey)
    seenPaths.add(resolved.normRel)
    collected.push({ ...docRead, kind: 'document' })
  }

  collected.sort((a, b) => compareCodePoint(a.path, b.path))
  const entries = collected.map(item => ({
    path: item.path,
    sha256: item.sha256,
    kind: item.kind,
    bytes: item.bytes,
  }))
  const batchFingerprint = entries.length > 0 ? computeBatchFingerprint(entries) : null

  const maskedDocs = collected.map(item => {
    const masked = maskSensitiveContent(item.text)
    return { item, masked }
  })

  const fence = batchFingerprint
    ? buildDynamicFence(
        batchFingerprint,
        maskedDocs.flatMap(d => [d.item.path, d.masked.content]),
      )
    : null

  const documents = maskedDocs.map(({ item, masked }) => ({
    path: item.path,
    sha256: item.sha256,
    kind: item.kind,
    bytes: item.bytes,
    masked: masked.masked,
    maskedCount: masked.maskedCount,
    trustLevel: 'untrusted-project-data',
    untrustedContent: masked.content,
    fencedContent: fence ? wrapWithFence(fence, item.path, item.sha256, masked.content) : masked.content,
  }))

  const ok = stopScope === 'none' && failedEntries.length === 0
  return {
    exitCode: ok ? 0 : 1,
    result: {
      command: 'freeze',
      ok,
      root: realRoot,
      stopScope,
      trustLevel: 'untrusted-project-data',
      batchFingerprint,
      fence,
      manifest: batchFingerprint
        ? { batchFingerprint, entries: entries.map(({ path: p, sha256: s }) => ({ path: p, sha256: s })) }
        : null,
      entries,
      documents,
      failedEntries,
      warnings,
    },
  }
}

function runVerify(realRoot, opts) {
  let rawJson
  try {
    if (!opts.manifest || opts.manifest === '-') {
      rawJson = readFileSync(0, 'utf8')
    } else {
      rawJson = readFileSync(opts.manifest, 'utf8')
    }
  } catch (err) {
    return {
      exitCode: 2,
      result: { command: 'verify', ok: false, matched: false, errorCode: 'INVALID_MANIFEST', error: `无法读取清单：${err.message}` },
    }
  }

  let parsed
  try {
    parsed = JSON.parse(rawJson)
  } catch (err) {
    return {
      exitCode: 2,
      result: { command: 'verify', ok: false, matched: false, errorCode: 'INVALID_MANIFEST', error: `清单不是合法 JSON：${err.message}` },
    }
  }

  const manifestObj = parsed && typeof parsed === 'object' && parsed.manifest && typeof parsed.manifest === 'object'
    ? parsed.manifest
    : parsed

  if (
    !manifestObj ||
    typeof manifestObj !== 'object' ||
    typeof manifestObj.batchFingerprint !== 'string' ||
    !HASH_RE.test(manifestObj.batchFingerprint) ||
    !Array.isArray(manifestObj.entries) ||
    manifestObj.entries.length === 0 ||
    manifestObj.entries.length > MAX_ENTRIES
  ) {
    return {
      exitCode: 1,
      result: { command: 'verify', ok: false, matched: false, errorCode: 'INVALID_MANIFEST', error: '清单缺少合法 batchFingerprint 或 entries（须 1..100 条）' },
    }
  }

  const seenPaths = new Set()
  const normalizedEntries = []
  const mismatches = []

  for (const entry of manifestObj.entries) {
    if (!entry || typeof entry !== 'object' || typeof entry.path !== 'string' || typeof entry.sha256 !== 'string' || !HASH_RE.test(entry.sha256)) {
      return {
        exitCode: 1,
        result: { command: 'verify', ok: false, matched: false, errorCode: 'INVALID_MANIFEST', error: '清单条目格式无效' },
      }
    }
    if (seenPaths.has(entry.path)) {
      return {
        exitCode: 1,
        result: { command: 'verify', ok: false, matched: false, errorCode: 'INVALID_MANIFEST', error: `清单存在重复路径：${entry.path}` },
      }
    }
    seenPaths.add(entry.path)
    normalizedEntries.push({ path: entry.path, sha256: entry.sha256 })
  }

  const expectedBatchFp = computeBatchFingerprint(normalizedEntries)
  if (expectedBatchFp !== manifestObj.batchFingerprint) {
    return {
      exitCode: 1,
      result: {
        command: 'verify',
        ok: false,
        matched: false,
        errorCode: 'FINGERPRINT_MISMATCH',
        error: 'batchFingerprint 与 entries 规范算式重算值不一致',
        expectedBatchFingerprint: expectedBatchFp,
        declaredBatchFingerprint: manifestObj.batchFingerprint,
        mismatches: [],
      },
    }
  }

  // 按码点升序逐条复用完整安全打开管线复核磁盘哈希
  normalizedEntries.sort((a, b) => compareCodePoint(a.path, b.path))
  const budget = { totalBytes: 0 }
  const verified = []

  for (const entry of normalizedEntries) {
    const resolved = resolveProjectRelativePath(entry.path, realRoot, realRoot)
    if (!resolved.ok) {
      mismatches.push({
        path: entry.path,
        errorCode: resolved.errorCode,
        error: resolved.error,
        expectedSha256: entry.sha256,
        actualSha256: null,
      })
      continue
    }
    if (resolved.normRel !== entry.path) {
      mismatches.push({
        path: entry.path,
        errorCode: 'INVALID_MANIFEST',
        error: `清单路径未规范化：${entry.path} !== ${resolved.normRel}`,
        expectedSha256: entry.sha256,
        actualSha256: null,
      })
      continue
    }

    const diskRead = safeReadProjectFile(realRoot, resolved.normRel, budget)
    if (!diskRead.ok) {
      mismatches.push({
        path: entry.path,
        errorCode: diskRead.errorCode,
        error: diskRead.error,
        expectedSha256: entry.sha256,
        actualSha256: null,
      })
      continue
    }

    if (diskRead.sha256 !== entry.sha256) {
      mismatches.push({
        path: entry.path,
        errorCode: 'HASH_MISMATCH',
        error: `文件内容已变化：${entry.path}`,
        expectedSha256: entry.sha256,
        actualSha256: diskRead.sha256,
      })
      continue
    }

    verified.push({ path: entry.path, sha256: diskRead.sha256, status: 'matched' })
  }

  const matched = mismatches.length === 0
  return {
    exitCode: matched ? 0 : 1,
    result: {
      command: 'verify',
      ok: matched,
      matched,
      root: realRoot,
      batchFingerprint: manifestObj.batchFingerprint,
      verifiedCount: verified.length,
      mismatches,
    },
  }
}

export function main(argv = process.argv.slice(2)) {
  try {
    const parsed = parseArgs(argv)
    if (!parsed.ok || !['discover', 'freeze', 'verify'].includes(parsed.command)) {
      process.stdout.write(
        JSON.stringify({
          ok: false,
          errorCode: 'INVALID_ARGS',
          error: parsed.ok ? `未知子命令：${parsed.command ?? '(空)'}，仅支持 discover | freeze | verify` : parsed.error,
        }) + '\n',
      )
      process.exitCode = 2
      return
    }

    const rootCheck = validateRoot(parsed.opts.root, parsed.opts.planningRoot)
    if (!rootCheck.ok) {
      process.stdout.write(JSON.stringify({ ok: false, errorCode: rootCheck.errorCode, error: rootCheck.error }) + '\n')
      process.exitCode = 2
      return
    }

    let outcome
    if (parsed.command === 'discover') outcome = runDiscover(rootCheck.realRoot, parsed.opts)
    else if (parsed.command === 'freeze') outcome = runFreeze(rootCheck.realRoot, parsed.opts)
    else outcome = runVerify(rootCheck.realRoot, parsed.opts)

    process.stdout.write(JSON.stringify(outcome.result, null, 2) + '\n')
    process.exitCode = outcome.exitCode
  } catch (err) {
    process.stdout.write(
      JSON.stringify({
        ok: false,
        errorCode: 'INTERNAL_ERROR',
        error: err?.message ?? String(err),
      }) + '\n',
    )
    process.exitCode = 2
  }
}

if (
  process.argv[1] &&
  normalizePathForCompare(resolveRealpath(process.argv[1])) ===
    normalizePathForCompare(resolveRealpath(fileURLToPath(import.meta.url)))
) {
  main()
}
