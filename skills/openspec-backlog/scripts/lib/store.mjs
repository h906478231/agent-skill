/**
 * 遗留问题清单的受锁存储原语：
 * - 单条 JSON 路径：<planningRoot>/openspec/backlog/<archiveDir>/<dimension>-<id>.json
 * - 目录锁协议：<planningRoot>/openspec/backlog/<archiveDir>/.<dimension>-<id>.json.lock/
 * - 码点升序加锁、逆序放锁、owner + process.kill(pid, 0) 诊断、显式人工 unlock
 * - 锁内 expectedRevision CAS + 全历史 requestId/payloadHash 幂等判重 + 0o600 临时文件 renameSync 原子替换
 * - 只读两层扫描，跳过 . 开头项与 *.tmp.*
 */
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import {
  assertNoAliasCollision,
  BacklogSecurityError,
  MAX_FILE_BYTES,
  MAX_HISTORY_ENTRIES,
  parseItemKey,
  parseRecordFileName,
  readRegularFileLimited,
  SAFE_ARCHIVE_DIR,
  walkSafeDir,
} from './security.mjs'

export const SCHEMA_VERSION = 1
export const VALID_STATUSES = Object.freeze(['pending', 'postponed', 'fixing', 'solved', 'stopped'])

export class BacklogLockError extends Error {
  constructor(message, details = {}) {
    super(message)
    this.name = 'BacklogLockError'
    this.code = details.code || 'LOCK_HELD'
    this.details = details
  }
}

export class BacklogConflictError extends Error {
  constructor(message, code = 'CONFLICT', details = {}) {
    super(message)
    this.name = 'BacklogConflictError'
    this.code = code
    this.details = details
  }
}

export function sha256(value) {
  return createHash('sha256').update(typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest('hex')
}

export function compareCodePoint(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

export function isProcessAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM 说明进程存在但无权发信号，仍视为存活
    return error.code === 'EPERM'
  }
}

function readLockOwner(lockDir) {
  const ownerPath = path.join(lockDir, 'owner')
  try {
    const raw = readFileSync(ownerPath, 'utf8')
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object') return parsed
    return null
  } catch (error) {
    if (error.code === 'ENOENT') return { initializing: true }
    return { unreadable: true, error: error.message }
  }
}

function diagnoseLock(itemKey, lockDir) {
  const owner = readLockOwner(lockDir)
  if (!owner || owner.initializing) {
    return {
      itemKey,
      lockDir,
      state: 'initializing',
      alive: true,
      owner,
      message: `项锁正在初始化（活跃）：${itemKey}`,
    }
  }
  if (owner.unreadable) {
    return {
      itemKey,
      lockDir,
      state: 'corrupt-owner',
      alive: false,
      owner,
      message: `项锁 owner 无法读取：${itemKey}（${owner.error}）`,
    }
  }
  const alive = isProcessAlive(owner.pid)
  return {
    itemKey,
    lockDir,
    state: alive ? 'active' : 'stale',
    alive,
    owner,
    message: alive
      ? `项锁被活跃进程持有：${itemKey}（pid=${owner.pid}, action=${owner.action}）`
      : `项锁疑似已退出进程遗留：${itemKey}（pid=${owner.pid}, uuid=${owner.uuid}）。确认无写入进程后可运行：backlog unlock ${itemKey} --confirm-stale --expected-uuid ${owner.uuid}`,
  }
}

function acquireSingleLock(planningRoot, parsedKey, action) {
  const itemDir = walkSafeDir(planningRoot, ['openspec', 'backlog', parsedKey.archiveDir], { create: true })
  const lockName = `.${parsedKey.fileName}.lock`
  const lockDir = path.join(itemDir, lockName)
  try {
    mkdirSync(lockDir, { mode: 0o700 })
  } catch (error) {
    if (error.code === 'EEXIST') {
      const diag = diagnoseLock(parsedKey.canonicalKey, lockDir)
      throw new BacklogLockError(diag.message, { code: diag.alive ? 'LOCK_ACTIVE' : 'LOCK_STALE', diagnosis: diag })
    }
    throw error
  }
  const ownerPath = path.join(lockDir, 'owner')
  const ownerData = {
    pid: process.pid,
    uuid: randomUUID(),
    startedAt: new Date().toISOString(),
    action: String(action || 'write'),
  }
  const token = `${JSON.stringify(ownerData)}\n`
  let fd
  try {
    fd = openSync(ownerPath, 'wx', 0o600)
    writeFileSync(fd, token)
    closeSync(fd)
    fd = undefined
  } catch (error) {
    try { if (fd !== undefined) closeSync(fd) } catch { /* ignore */ }
    try { unlinkSync(ownerPath) } catch { /* ignore */ }
    try { rmdirSync(lockDir) } catch { /* ignore */ }
    throw error
  }
  return { itemKey: parsedKey.canonicalKey, parsedKey, itemDir, lockDir, ownerPath, token, ownerData }
}

function releaseSingleLock(handle) {
  try {
    const actual = readFileSync(handle.ownerPath, 'utf8')
    if (actual !== handle.token) return
    unlinkSync(handle.ownerPath)
    rmdirSync(handle.lockDir)
  } catch {
    // 清理异常不覆盖主逻辑错误
  }
}

/**
 * 批量按规范键码点升序去重加锁，任一 EEXIST 立即逆序释放已获锁并抛错，绝不等待用户。
 */
export function withItemLocks(planningRoot, itemKeys, action, fn) {
  const parsedMap = new Map()
  for (const rawKey of itemKeys) {
    const parsed = typeof rawKey === 'string' ? parseItemKey(rawKey) : rawKey
    parsedMap.set(parsed.canonicalKey, parsed)
  }
  const ordered = [...parsedMap.keys()].sort(compareCodePoint).map(k => parsedMap.get(k))
  const acquired = []
  try {
    for (const parsed of ordered) {
      acquired.push(acquireSingleLock(planningRoot, parsed, action))
    }
    return fn(acquired)
  } finally {
    for (let i = acquired.length - 1; i >= 0; i--) {
      releaseSingleLock(acquired[i])
    }
  }
}

/**
 * 显式人工解除已退出进程的遗留锁及对应孤立 .tmp.* 临时文件。
 */
export function unlockStaleLock(planningRoot, itemKey, { confirmStale = false, expectedUuid = null } = {}) {
  if (!confirmStale) {
    throw new BacklogConflictError('解除遗留锁必须显式传入 --confirm-stale 确认原写入进程已退出', 'CONFIRM_REQUIRED')
  }
  const parsed = parseItemKey(itemKey)
  const itemDir = walkSafeDir(planningRoot, ['openspec', 'backlog', parsed.archiveDir], { create: false })
  if (!itemDir) {
    return { unlocked: false, reason: '目录不存在，无锁需要清理', cleanedTmp: [] }
  }
  const lockDir = path.join(itemDir, `.${parsed.fileName}.lock`)
  if (!existsSync(lockDir)) {
    return { unlocked: false, reason: '锁目录不存在', cleanedTmp: [] }
  }
  const st = lstatSync(lockDir)
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new BacklogSecurityError(`锁路径不是普通目录：${lockDir}`, 'NOT_REGULAR_DIR')
  }
  const diag = diagnoseLock(parsed.canonicalKey, lockDir)
  if (diag.alive) {
    throw new BacklogLockError(`拒绝解除活跃锁：${diag.message}`, { code: 'LOCK_ACTIVE', diagnosis: diag })
  }
  if (expectedUuid && diag.owner?.uuid !== expectedUuid) {
    throw new BacklogConflictError(`锁的 uuid 已变化（预期 ${expectedUuid}，实际 ${diag.owner?.uuid ?? '无'}），拒绝解除`, 'UUID_MISMATCH')
  }
  const ownerPath = path.join(lockDir, 'owner')
  try { unlinkSync(ownerPath) } catch (err) { if (err.code !== 'ENOENT') throw err }
  rmdirSync(lockDir)

  // 清理该项孤立的 .tmp.* 文件
  const cleanedTmp = []
  const tmpPrefix = `${parsed.fileName}.tmp.`
  for (const name of readdirSync(itemDir)) {
    if (!name.startsWith(tmpPrefix)) continue
    const full = path.join(itemDir, name)
    const lst = lstatSync(full)
    if (!lst.isSymbolicLink() && lst.isFile()) {
      unlinkSync(full)
      cleanedTmp.push(name)
    }
  }
  return { unlocked: true, itemKey: parsed.canonicalKey, previousOwner: diag.owner, cleanedTmp }
}

/** 验证记录 JSON 基本结构，损坏直接报错绝不视为缺失。 */
export function validateRecordObject(record, expectedParsedKey = null) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw new BacklogConflictError('清单记录不是合法对象', 'CORRUPT_RECORD')
  }
  if (record.schemaVersion !== SCHEMA_VERSION) {
    throw new BacklogConflictError(`不支持的记录 schemaVersion：${record.schemaVersion}`, 'CORRUPT_RECORD')
  }
  if (!VALID_STATUSES.includes(record.status)) {
    throw new BacklogConflictError(`无效的状态值：${record.status}`, 'CORRUPT_RECORD')
  }
  if (!Number.isSafeInteger(record.revision) || record.revision < 1) {
    throw new BacklogConflictError(`无效的版本号 revision：${record.revision}`, 'CORRUPT_RECORD')
  }
  if (!Array.isArray(record.history) || record.history.length > MAX_HISTORY_ENTRIES) {
    throw new BacklogConflictError('history 缺失或超过解析上限', 'CORRUPT_RECORD')
  }
  if (!record.source || typeof record.source !== 'object' || !record.problem || typeof record.problem !== 'object') {
    throw new BacklogConflictError('记录缺少 source 或 problem 字段', 'CORRUPT_RECORD')
  }
  if (record.repair?.pending && record.repair?.active) {
    throw new BacklogConflictError('repair.pending 与 repair.active 不能同时非空', 'CORRUPT_RECORD')
  }
  if (expectedParsedKey) {
    if (record.source.archiveDir !== expectedParsedKey.archiveDir
      || record.source.dimension !== expectedParsedKey.dimension
      || record.source.id !== expectedParsedKey.id) {
      throw new BacklogConflictError(`记录内容键与文件路径不匹配：${expectedParsedKey.canonicalKey}`, 'CORRUPT_RECORD')
    }
  }
  return record
}

/** 读取单条记录（不存在返回 null；损坏/超限/非常规抛错，绝不视为缺失）。 */
export function readRecord(planningRoot, itemKey) {
  const parsed = typeof itemKey === 'string' ? parseItemKey(itemKey) : itemKey
  const buf = readRegularFileLimited(planningRoot, ['openspec', 'backlog', parsed.archiveDir, parsed.fileName], MAX_FILE_BYTES)
  if (buf === null) return null
  let parsedJson
  try {
    parsedJson = JSON.parse(buf.toString('utf8'))
  } catch (error) {
    throw new BacklogConflictError(`清单记录 JSON 损坏（${parsed.canonicalKey}）：${error.message}`, 'CORRUPT_RECORD')
  }
  return validateRecordObject(parsedJson, parsed)
}

function atomicWriteJson0600(dir, fileName, obj) {
  assertNoAliasCollision(dir, fileName)
  const target = path.join(dir, fileName)
  if (existsSync(target)) {
    const st = lstatSync(target)
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new BacklogSecurityError(`目标路径不是普通文件：${target}`, 'NOT_REGULAR_FILE')
    }
  }
  const tmpName = `${fileName}.tmp.${randomUUID()}`
  const tmpPath = path.join(dir, tmpName)
  const content = `${JSON.stringify(obj, null, 2)}\n`
  let fd
  try {
    fd = openSync(tmpPath, 'wx', 0o600)
    writeFileSync(fd, content, 'utf8')
    closeSync(fd)
    fd = undefined
    renameSync(tmpPath, target)
  } catch (error) {
    try { if (fd !== undefined) closeSync(fd) } catch { /* ignore */ }
    try { unlinkSync(tmpPath) } catch { /* ignore */ }
    throw error
  }
}

/**
 * 在已持锁的前提下执行单条记录的 CAS + 全历史 requestId/payloadHash 幂等写入。
 */
export function writeRecordLocked(planningRoot, itemKey, {
  expectedRevision,
  requestId,
  action,
  payloadHash,
  actor = 'user',
  at = new Date().toISOString(),
  basis = '',
  mutate,
}) {
  if (!requestId || typeof requestId !== 'string' || !requestId.trim()) {
    throw new BacklogConflictError('写入必须提供非空 requestId', 'INVALID_REQUEST')
  }
  if (!payloadHash || typeof payloadHash !== 'string') {
    throw new BacklogConflictError('写入必须提供 payloadHash', 'INVALID_REQUEST')
  }
  const parsed = typeof itemKey === 'string' ? parseItemKey(itemKey) : itemKey
  const current = readRecord(planningRoot, parsed)

  // 全历史 requestId 幂等 / 冲突判重
  if (current) {
    const matched = current.history.find(h => h.requestId === requestId)
    if (matched) {
      if (matched.payloadHash === payloadHash && matched.action === action) {
        return { record: current, idempotentReplay: true }
      }
      throw new BacklogConflictError(
        `requestId 重复但载荷或动作冲突（${parsed.canonicalKey}, requestId=${requestId}）`,
        'REQUEST_ID_CONFLICT',
      )
    }
  }

  // 校验 expectedRevision CAS
  if (current === null) {
    if (expectedRevision !== null && expectedRevision !== undefined) {
      throw new BacklogConflictError(`记录不存在但预期版本为 ${expectedRevision}：${parsed.canonicalKey}`, 'REVISION_MISMATCH')
    }
  } else {
    if (current.revision !== expectedRevision) {
      throw new BacklogConflictError(
        `版本冲突（${parsed.canonicalKey}）：预期 revision=${expectedRevision}，实际 revision=${current.revision}`,
        'REVISION_MISMATCH',
        { expectedRevision, actualRevision: current.revision },
      )
    }
  }

  const fromStatus = current ? current.status : null
  const nextDraft = mutate(current)
  const nextRevision = (current ? current.revision : 0) + 1
  const historyEntry = {
    action,
    fromStatus,
    toStatus: nextDraft.status,
    actor,
    at,
    basis,
    requestId,
    payloadHash,
  }
  const nextRecord = {
    ...nextDraft,
    schemaVersion: SCHEMA_VERSION,
    revision: nextRevision,
    history: [...(current ? current.history : []), historyEntry],
  }
  validateRecordObject(nextRecord, parsed)
  const itemDir = walkSafeDir(planningRoot, ['openspec', 'backlog', parsed.archiveDir], { create: true })
  atomicWriteJson0600(itemDir, parsed.fileName, nextRecord)
  return { record: nextRecord, idempotentReplay: false }
}

/**
 * 固定两层只读扫描 openspec/backlog/<archiveDir>/<dim>-<id>.json。
 * 跳过 . 开头项（锁目录、.copy-tmp-*）和 *.tmp.*；单文件损坏/超限/非常规仅记 warnings 并跳过。
 */
export function scanBacklogRecords(planningRoot) {
  const items = []
  const warnings = []
  let backlogDir
  try {
    backlogDir = walkSafeDir(planningRoot, ['openspec', 'backlog'], { create: false })
  } catch (error) {
    warnings.push(`无法读取 openspec/backlog 目录：${error.message}`)
    return { items, warnings, exists: false }
  }
  if (!backlogDir) return { items, warnings, exists: false }

  let archiveEntries
  try {
    archiveEntries = readdirSync(backlogDir, { withFileTypes: true }).sort((a, b) => compareCodePoint(a.name, b.name))
  } catch (error) {
    warnings.push(`无法遍历 openspec/backlog：${error.message}`)
    return { items, warnings, exists: true }
  }

  const seenArchiveFold = new Map()
  for (const dirEntry of archiveEntries) {
    const archiveDir = dirEntry.name
    if (archiveDir.startsWith('.') || archiveDir.includes('.tmp.')) continue
    const fold = archiveDir.normalize('NFC').toLowerCase()
    if (seenArchiveFold.has(fold)) {
      warnings.push(`跳过大小写或规范化冲突目录：${archiveDir}（与 ${seenArchiveFold.get(fold)} 冲突）`)
      continue
    }
    seenArchiveFold.set(fold, archiveDir)
    if (!SAFE_ARCHIVE_DIR.test(archiveDir)) {
      warnings.push(`跳过非规范归档目录名：openspec/backlog/${archiveDir}`)
      continue
    }
    let subDirReal
    try {
      subDirReal = walkSafeDir(planningRoot, ['openspec', 'backlog', archiveDir], { create: false })
      if (!subDirReal) continue
    } catch (error) {
      warnings.push(`跳过不可读目录 openspec/backlog/${archiveDir}：${error.message}`)
      continue
    }

    let fileEntries
    try {
      fileEntries = readdirSync(subDirReal, { withFileTypes: true }).sort((a, b) => compareCodePoint(a.name, b.name))
    } catch (error) {
      warnings.push(`无法列出 openspec/backlog/${archiveDir}：${error.message}`)
      continue
    }

    const seenFileFold = new Map()
    for (const fileEntry of fileEntries) {
      const fileName = fileEntry.name
      if (fileName.startsWith('.') || fileName.includes('.tmp.')) continue
      const fFold = fileName.normalize('NFC').toLowerCase()
      if (seenFileFold.has(fFold)) {
        warnings.push(`跳过别名冲突文件：openspec/backlog/${archiveDir}/${fileName}`)
        continue
      }
      seenFileFold.set(fFold, fileName)
      const parsedName = parseRecordFileName(fileName)
      if (!parsedName) {
        warnings.push(`跳过非规范清单文件：openspec/backlog/${archiveDir}/${fileName}`)
        continue
      }
      const itemKey = `${archiveDir}/${parsedName.dimension}-${parsedName.id}`
      try {
        const rec = readRecord(planningRoot, itemKey)
        if (rec) items.push({ itemKey, record: rec })
      } catch (error) {
        warnings.push(`跳过异常清单记录 ${itemKey}：${error.message}`)
      }
    }
  }

  return { items, warnings, exists: true }
}
