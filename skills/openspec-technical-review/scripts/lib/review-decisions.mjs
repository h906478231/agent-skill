/**
 * 人工评审跳过决定（review-skip）与实例标识共享模块。
 *
 * 供 opsx.mjs、review-write.mjs、implementation-gate.mjs 共同消费：
 * - 统一封装 `.openspec.yaml` 的 `opsx_instance_id` 读写；
 * - 统一封闭两阶段「已有事实」清单与 `effectiveQualityRequired` 公式；
 * - 统一校验非符号链接普通文件、字节上限、高置信度凭据与 `Review-Decisions-SHA256` 行首解析。
 */
import { randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, unlinkSync } from 'node:fs'
import { basename, dirname, join, relative, sep } from 'node:path'
import { digestText } from './opsx-state.mjs'
import { unfencedIndices } from './planning.mjs'

export const REVIEW_DECISIONS_FILE = 'review-decisions.json'
export const ARCHIVE_EXCEPTION_FILE = 'archive-exception.json'
export const REVIEW_DECISIONS_KEY = 'Review-Decisions-SHA256'
export const INSTANCE_ID_KEY = 'opsx_instance_id'

export const DECISION_MAX_BYTES = 64 * 1024
export const EXCEPTION_MAX_BYTES = 16 * 1024
export const REQUEST_MAX_BYTES = 64 * 1024
export const PUBLISH_MAX_BYTES = 512 * 1024
export const TEXT_MAX_BYTES = 1024
export const SESSION_REF_MAX_BYTES = 256

export const STAGES = Object.freeze(['technical', 'quality'])
export const ACTIONS = Object.freeze(['skip', 'revoke'])

export const TECHNICAL_FACT_FILES = Object.freeze([
  'review-summary.md',
  'review/business.md',
  'review/architecture.md',
  'review/concurrency.md',
  'review/performance.md',
  'review/database.md',
  'review/security.md',
])

export const QUALITY_FACT_FILES = Object.freeze([
  'review/standards.md',
  'review/spec-fidelity.md',
  'review/code-review-summary.md',
  'review/code-quality.md',
  'review/sonar.md',
])

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SHA256_HEX = /^[0-9a-f]{64}$/
const UTC_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/
const ARCHIVE_DATE_PREFIX = /^\d{4}-\d{2}-\d{2}-/
const REVIEW_REQUIRED_TIERS = new Set(['MVP', 'L2', 'L3'])
const EVIDENCE_REF = /^\s*Evidence\s*[:：]\s*\S+/m

const CREDENTIAL_PATTERNS = [
  { name: 'PEM 私钥头', regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { name: 'Authorization 凭据头', regex: /Authorization\s*:\s*(?:Bearer|Basic)\s+\S+/i },
  { name: '含密码的 URL', regex: /[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@[^/\s]+/i },
  { name: '明文密钥前缀', regex: /(?:^|[^A-Za-z0-9_])(?:ghp_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|sk-[A-Za-z0-9_-]{8,}|AKIA[0-9A-Z]{12,})(?=$|[^A-Za-z0-9_])/ },
]

export class ReviewDecisionError extends Error {}

const requireThat = (ok, reason) => {
  if (!ok) throw new ReviewDecisionError(reason)
}

/** 活跃目录取 basename，归档目录剥离 YYYY-MM-DD- 前缀。 */
export function isArchivedChangeDir(root) {
  return basename(dirname(root)) === 'archive'
}

export function logicalChangeName(root) {
  const name = basename(root)
  return isArchivedChangeDir(root) ? name.replace(ARCHIVE_DATE_PREFIX, '') : name
}

/** 路径是否严格位于目录内（不含逃逸）。 */
function isInsideDir(target, dir) {
  const rel = relative(dir, target)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith('/')
}

/** 校验变更目录下相对路径的所有中间目录及目标本身都不是符号链接，且 realpath 不越界。 */
export function resolveRegularPath(root, rel) {
  requireThat(typeof rel === 'string' && rel.length > 0 && !rel.includes('\\'), `非法相对路径：${rel}`)
  const parts = rel.split('/')
  requireThat(parts.every(part => part && part !== '.' && part !== '..'), `相对路径含非法段：${rel}`)
  const realRoot = realpathSync(root)
  let cursor = realRoot
  for (let i = 0; i < parts.length - 1; i++) {
    cursor = join(cursor, parts[i])
    let st
    try { st = lstatSync(cursor) } catch (err) {
      if (err.code === 'ENOENT') return { exists: false, path: join(realRoot, ...parts), realRoot, stat: null }
      throw err
    }
    requireThat(!st.isSymbolicLink() && st.isDirectory(), `路径包含非目录或符号链接：${parts.slice(0, i + 1).join('/')}`)
  }
  const full = join(realRoot, ...parts)
  let stat
  try { stat = lstatSync(full) } catch (err) {
    if (err.code === 'ENOENT') return { exists: false, path: full, realRoot, stat: null }
    throw err
  }
  requireThat(!stat.isSymbolicLink() && stat.isFile(), `文件须为非符号链接普通文件：${rel}`)
  const realFull = realpathSync(full)
  requireThat(isInsideDir(realFull, realRoot), `文件越出变更目录边界：${rel}`)
  return { exists: true, path: realFull, realRoot, stat }
}

/** 安全限长读取变更目录下的普通文件（防符号链接、目录与超大文件）。 */
export function readRegularFileLimited(root, rel, maxBytes) {
  const info = resolveRegularPath(root, rel)
  if (!info.exists) return { exists: false, bytes: null, text: null, hash: null, path: info.path }
  requireThat(info.stat.size <= maxBytes, `${rel} 超过 ${Math.floor(maxBytes / 1024)} KiB 上限`)
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)
  const fd = openSync(info.path, flags)
  try {
    const fst = fstatSync(fd)
    requireThat(fst.isFile(), `${rel} 不是普通文件`)
    requireThat(fst.size <= maxBytes, `${rel} 超过 ${Math.floor(maxBytes / 1024)} KiB 上限`)
    const buffer = Buffer.alloc(maxBytes + 1)
    let size = 0
    while (size < buffer.length) {
      const count = readSync(fd, buffer, size, buffer.length - size, size)
      if (count === 0) break
      size += count
    }
    requireThat(size <= maxBytes, `${rel} 超过 ${Math.floor(maxBytes / 1024)} KiB 上限`)
    const bytes = buffer.subarray(0, size)
    let text
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    } catch {
      throw new ReviewDecisionError(`${rel} 不是合法 UTF-8 编码`)
    }
    return { exists: true, bytes, text, hash: digestText(bytes), path: info.path }
  } finally {
    closeSync(fd)
  }
}

/** 安全删除变更目录下的非符号链接普通文件（不存在返回 false，符号链接或目录报错中止）。 */
export function safeUnlinkRegularFile(root, rel) {
  const info = resolveRegularPath(root, rel)
  if (!info.exists) return false
  unlinkSync(info.path)
  return true
}

/** 从 stdin 限量读取 UTF-8 文本，超限时直接拒绝。 */
export function readStdinLimited(maxBytes, label = 'stdin JSON 输入') {
  const buffer = Buffer.alloc(maxBytes + 1)
  let size = 0
  while (size < buffer.length) {
    const count = readSync(0, buffer, size, buffer.length - size, null)
    if (!count) break
    size += count
  }
  requireThat(size <= maxBytes, `${label}超过 ${Math.floor(maxBytes / 1024)} KiB 上限`)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size))
  } catch {
    throw new ReviewDecisionError(`${label}不是合法 UTF-8 编码`)
  }
}

/** 检查文本是否包含高置信度凭据模式。 */
export function assertNoCredentials(text, label = '输入文本') {
  for (const { name, regex } of CREDENTIAL_PATTERNS) {
    if (regex.test(text)) {
      throw new ReviewDecisionError(`${label}命中高置信度凭据模式（${name}），请脱敏后重试`)
    }
  }
}

/** 校验非空且去首尾空白后长度在 1..maxBytes UTF-8 字节内的文本。 */
export function validateBoundedText(value, label, maxBytes = TEXT_MAX_BYTES, { checkCredentials = true } = {}) {
  requireThat(typeof value === 'string', `${label}须为字符串`)
  const trimmed = value.trim()
  requireThat(trimmed.length > 0, `${label}不能为空`)
  requireThat(
    Buffer.byteLength(trimmed, 'utf8') <= maxBytes,
    `${label}超过 ${maxBytes} UTF-8 字节上限，请仅保留必要授权句或精简内容`
  )
  if (checkCredentials) assertNoCredentials(trimmed, label)
  return trimmed
}

/** 检测合法 JSON 对象文本是否存在重复顶层键名。 */
export function hasDuplicateTopLevelKeys(text) {
  const names = []
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '"') {
      let end = i + 1
      while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1
      let next = end + 1
      while (next < text.length && ' \t\n\r'.includes(text[next])) next++
      if (depth === 1 && text[next] === ':') names.push(JSON.parse(text.slice(i, end + 1)))
      i = end
    } else if (ch === '{' || ch === '[') depth++
    else if (ch === '}' || ch === ']') depth--
  }
  return new Set(names).size !== names.length
}

/** 只读读取 `.openspec.yaml` 中的 `opsx_instance_id`。 */
export function readInstanceId(root) {
  let file
  try {
    file = readRegularFileLimited(root, '.openspec.yaml', 64 * 1024)
  } catch (err) {
    return { status: 'corrupted', instanceId: null, raw: null, error: err.message }
  }
  if (!file.exists) {
    return { status: 'missing', instanceId: null, raw: null, error: null }
  }
  const matches = [...file.text.matchAll(/^opsx_instance_id:[ \t]*([^\r\n]*)$/gm)]
  if (matches.length === 0) {
    return { status: 'ok', instanceId: null, raw: file.text, error: null }
  }
  if (matches.length > 1) {
    return { status: 'corrupted', instanceId: null, raw: file.text, error: '.openspec.yaml 存在重复的 opsx_instance_id 行' }
  }
  const cleaned = matches[0][1].replace(/\s+#.*$/, '').trim().replace(/^['"]|['"]$/g, '')
  if (!UUID_V4.test(cleaned)) {
    return { status: 'corrupted', instanceId: null, raw: file.text, error: `.openspec.yaml 的 opsx_instance_id 格式无效：${cleaned}` }
  }
  return { status: 'ok', instanceId: cleaned.toLowerCase(), raw: file.text, error: null }
}

/**
 * 在 `.review-write.lock` 保护内确保 `.openspec.yaml` 具有唯一 `opsx_instance_id`。
 * 已有则原样复用、绝不覆写；不存在时单行追加且不改写既有行。
 */
export function ensureInstanceIdUnlocked(root, atomicWrite) {
  const current = readInstanceId(root)
  requireThat(current.status !== 'corrupted', current.error || '.openspec.yaml 已损坏')
  if (current.instanceId) {
    return { instanceId: current.instanceId, created: false }
  }
  const uuid = randomUUID().toLowerCase()
  const raw = current.raw ?? ''
  const sepNl = raw.length === 0 || raw.endsWith('\n') ? '' : '\n'
  const updated = `${raw}${sepNl}${INSTANCE_ID_KEY}: ${uuid}\n`
  // 再次确认写入目标不是符号链接
  resolveRegularPath(root, '.openspec.yaml')
  atomicWrite(join(root, '.openspec.yaml'), updated)
  return { instanceId: uuid, created: true }
}

/** 封闭清单检查两阶段是否已存在评审事实。任一目标为符号链接/非普通文件时抛错。 */
export function existingStageFacts(root, state = null) {
  const technical = []
  for (const rel of TECHNICAL_FACT_FILES) {
    const info = resolveRegularPath(root, rel)
    if (info.exists) technical.push(rel)
  }
  if (state?.technicalReview) technical.push('state.technicalReview')
  if (state?.approval) technical.push('state.approval')
  if (Array.isArray(state?.approvalHistory) && state.approvalHistory.length > 0) {
    technical.push('state.approvalHistory')
  }

  const quality = []
  for (const rel of QUALITY_FACT_FILES) {
    const info = resolveRegularPath(root, rel)
    if (info.exists) quality.push(rel)
  }
  if (state?.qualityReview) quality.push('state.qualityReview')

  return { technical, quality }
}

/** 默认质量评审是否必需（与原 reviewRequired 规则完全一致）。 */
export function computeDefaultQualityRequired(preReviewFact, tasksText = '') {
  const tier = preReviewFact?.tier ?? null
  const solution = preReviewFact?.solution ?? null
  if (solution === 'MVP') return true
  if (REVIEW_REQUIRED_TIERS.has(tier)) return true
  if (!EVIDENCE_REF.test(tasksText || '')) return false
  return tier !== 'L0' && tier !== 'L1'
}

/**
 * 唯一质量有效必需性公式（design D2/D3，BIZ-06 / ARCH-01）：
 * `effectiveQualityRequired = defaultQualityRequired || (technical.requiredByRule && technicalWillBeSkipped)`
 */
export function computeEffectiveQualityRequired({ defaultQualityRequired, technicalRequiredByRule, technicalWillBeSkipped }) {
  return Boolean(defaultQualityRequired || (technicalRequiredByRule && technicalWillBeSkipped))
}

/** 校验单条记录的 source 结构。 */
function validateSource(source, stages, { allowTty = false } = {}) {
  requireThat(source && typeof source === 'object' && !Array.isArray(source), '缺少结构化授权来源 source')
  const channel = source.channel
  if (channel === 'dialogue') {
    const keys = Object.keys(source).sort()
    requireThat(
      keys.join(',') === 'channel,requestedStages,sessionRef,userQuote',
      '对话来源字段须精确为 channel、sessionRef、userQuote、requestedStages'
    )
    const sessionRef = validateBoundedText(source.sessionRef, 'sessionRef', SESSION_REF_MAX_BYTES)
    const userQuote = validateBoundedText(source.userQuote, 'userQuote', TEXT_MAX_BYTES)
    const reqStages = normalizeStages(source.requestedStages, 'source.requestedStages')
    requireThat(JSON.stringify(reqStages) === JSON.stringify(stages), 'source.requestedStages 与请求阶段不一致')
    return { channel: 'dialogue', sessionRef, userQuote, requestedStages: reqStages }
  }
  if (allowTty && channel === 'tty') {
    const keys = Object.keys(source).sort()
    requireThat(
      keys.join(',') === 'actor,channel,requestedStages,userQuote',
      '终端来源字段须精确为 channel、actor、userQuote、requestedStages'
    )
    const actor = validateBoundedText(source.actor, 'actor', SESSION_REF_MAX_BYTES)
    const userQuote = validateBoundedText(source.userQuote, 'userQuote', TEXT_MAX_BYTES)
    const reqStages = normalizeStages(source.requestedStages, 'source.requestedStages')
    requireThat(JSON.stringify(reqStages) === JSON.stringify(stages), 'source.requestedStages 与请求阶段不一致')
    return { channel: 'tty', actor, userQuote, requestedStages: reqStages }
  }
  throw new ReviewDecisionError(`不支持的授权来源 channel：${String(channel)}`)
}

/** 规范化阶段列表（去重校验 + 按 STAGES 排序）。 */
export function normalizeStages(stages, label = 'stages') {
  requireThat(Array.isArray(stages) && stages.length > 0, `${label} 必须为非空数组`)
  const unique = new Set(stages)
  requireThat(unique.size === stages.length, `${label} 含重复阶段`)
  for (const s of stages) {
    requireThat(STAGES.includes(s), `${label} 含无效阶段：${String(s)}（仅允许 technical、quality）`)
  }
  return STAGES.filter(s => unique.has(s))
}

/** 校验来自 stdin JSON 的决定请求（不含锁内状态比对）。 */
export function validateDecisionRequest(raw) {
  requireThat(raw && typeof raw === 'object' && !Array.isArray(raw), '决定请求须为 JSON 对象')
  const { action, stages, expected, source } = raw
  requireThat(ACTIONS.includes(action), `无效动作 action：${String(action)}（仅允许 skip、revoke）`)
  const normalizedStages = normalizeStages(stages, 'stages')
  const normalizedSource = validateSource(source, normalizedStages, { allowTty: false })
  requireThat(expected && typeof expected === 'object' && !Array.isArray(expected), '非交互请求必须提供 expected 快照字段')
  requireThat(typeof expected.dirIdentity === 'string' && /^\d+:\d+$/.test(expected.dirIdentity), 'expected.dirIdentity 无效')
  requireThat(typeof expected.planningHash === 'string' && SHA256_HEX.test(expected.planningHash), 'expected.planningHash 无效')
  requireThat(typeof expected.previous === 'string' && SHA256_HEX.test(expected.previous), 'expected.previous 无效')
  requireThat(Number.isSafeInteger(expected.sequence) && expected.sequence >= 0, 'expected.sequence 须为非负整数')
  requireThat(
    expected.instanceId === null || (typeof expected.instanceId === 'string' && UUID_V4.test(expected.instanceId)),
    'expected.instanceId 须为 null 或合法 UUIDv4'
  )
  if (expected.decisionsHash !== undefined && expected.decisionsHash !== null) {
    requireThat(typeof expected.decisionsHash === 'string' && SHA256_HEX.test(expected.decisionsHash), 'expected.decisionsHash 无效')
  }
  return {
    action,
    stages: normalizedStages,
    source: normalizedSource,
    expected: {
      dirIdentity: expected.dirIdentity,
      planningHash: expected.planningHash,
      previous: expected.previous,
      sequence: expected.sequence,
      instanceId: expected.instanceId ? expected.instanceId.toLowerCase() : null,
      ...(expected.decisionsHash !== undefined ? { decisionsHash: expected.decisionsHash } : {}),
    },
  }
}

/** 校验终端交互构造的决定请求。 */
export function buildTtyDecisionRequest({ action, stages, actor, userQuote, expected }) {
  requireThat(ACTIONS.includes(action), `无效动作：${String(action)}`)
  const normalizedStages = normalizeStages(stages, 'stages')
  const normalizedSource = validateSource(
    { channel: 'tty', actor, userQuote, requestedStages: normalizedStages },
    normalizedStages,
    { allowTty: true }
  )
  return { action, stages: normalizedStages, source: normalizedSource, expected }
}

/** 校验单个持久化决定记录。 */
function validatePersistedRecord(rec, expectedSeq) {
  requireThat(rec && typeof rec === 'object' && !Array.isArray(rec), '决定记录项须为对象')
  requireThat(rec.seq === expectedSeq, `决定记录序号不连续：期望 ${expectedSeq}，实际 ${rec.seq}`)
  requireThat(ACTIONS.includes(rec.action), `决定记录动作无效：${String(rec.action)}`)
  const stages = normalizeStages(rec.stages, 'records[].stages')
  requireThat(typeof rec.planningHash === 'string' && SHA256_HEX.test(rec.planningHash), '决定记录 planningHash 无效')
  requireThat(typeof rec.previous === 'string' && SHA256_HEX.test(rec.previous), '决定记录 previous 无效')
  requireThat(typeof rec.recordedAt === 'string' && UTC_ISO.test(rec.recordedAt) && Number.isFinite(Date.parse(rec.recordedAt)), '决定记录时间无效')
  validateSource(rec.source, stages, { allowTty: true })
  return { ...rec, stages }
}

/** 只读解析并校验 `review-decisions.json`。 */
export function readReviewDecisions(root) {
  let file
  try {
    file = readRegularFileLimited(root, REVIEW_DECISIONS_FILE, DECISION_MAX_BYTES)
  } catch (err) {
    return { exists: true, valid: false, error: err.message, fileHash: null, data: null }
  }
  if (!file.exists) {
    return { exists: false, valid: true, error: null, fileHash: null, data: null }
  }
  try {
    requireThat(!file.text.includes('\r'), `${REVIEW_DECISIONS_FILE} 须使用 LF 换行`)
    let data
    try { data = JSON.parse(file.text) } catch { throw new ReviewDecisionError(`${REVIEW_DECISIONS_FILE} 不是合法 JSON`) }
    requireThat(data && typeof data === 'object' && !Array.isArray(data), `${REVIEW_DECISIONS_FILE} 顶层须为对象`)
    requireThat(!hasDuplicateTopLevelKeys(file.text), `${REVIEW_DECISIONS_FILE} 存在重复顶层键名`)
    const keys = Object.keys(data).sort().join(',')
    requireThat(keys === 'changeName,instanceId,records,sequence,version', `${REVIEW_DECISIONS_FILE} 顶层字段集合无效`)
    requireThat(data.version === 1, `${REVIEW_DECISIONS_FILE} version 不支持：${String(data.version)}`)
    requireThat(typeof data.changeName === 'string' && data.changeName.length > 0, `${REVIEW_DECISIONS_FILE} changeName 无效`)
    requireThat(typeof data.instanceId === 'string' && UUID_V4.test(data.instanceId), `${REVIEW_DECISIONS_FILE} instanceId 无效`)
    requireThat(Array.isArray(data.records), `${REVIEW_DECISIONS_FILE} records 须为数组`)
    requireThat(Number.isSafeInteger(data.sequence) && data.sequence === data.records.length && data.sequence >= 1, `${REVIEW_DECISIONS_FILE} sequence 与记录数不符`)
    const records = data.records.map((rec, idx) => validatePersistedRecord(rec, idx + 1))
    return {
      exists: true,
      valid: true,
      error: null,
      fileHash: file.hash,
      data: {
        version: 1,
        changeName: data.changeName,
        instanceId: data.instanceId.toLowerCase(),
        sequence: data.sequence,
        records,
      },
    }
  } catch (err) {
    return { exists: true, valid: false, error: err.message, fileHash: file.hash, data: null }
  }
}

/** 比较锁内最新记录与本次请求是否完全一致（幂等重试判据）。 */
export function sameDecisionIntent(record, request, planningHash, previous) {
  if (!record) return false
  return (
    record.action === request.action &&
    JSON.stringify(record.stages) === JSON.stringify(request.stages) &&
    record.planningHash === planningHash &&
    record.previous === previous &&
    JSON.stringify(record.source) === JSON.stringify(request.source)
  )
}

/** 计算当前生效跳过决定的确定性摘要；无任何生效跳过时返回 null。 */
export function computeEffectiveDecisionDigest({ changeName, instanceId, planningHash, previous, technicalRecord, qualityRecord }) {
  if (!technicalRecord && !qualityRecord) return null
  return digestText(JSON.stringify({
    version: 1,
    changeName,
    instanceId,
    planningHash,
    previous,
    effective: {
      technical: technicalRecord ? { seq: technicalRecord.seq, action: technicalRecord.action, recordedAt: technicalRecord.recordedAt } : null,
      quality: qualityRecord ? { seq: qualityRecord.seq, action: qualityRecord.action, recordedAt: qualityRecord.recordedAt } : null,
    },
  }))
}

/**
 * 综合评估当前变更的人工评审决定、已有事实与两阶段有效必需性。
 * 纯只读，绝不修改任何文件。
 */
export function evaluateReviewDecisions(root, preReviewFact, tasksText = '', state = null) {
  const changeName = logicalChangeName(root)
  const instance = readInstanceId(root)
  const parsed = readReviewDecisions(root)

  let facts
  try {
    facts = existingStageFacts(root, state)
  } catch (err) {
    return {
      exists: parsed.exists,
      valid: false,
      error: err.message,
      fileHash: parsed.fileHash,
      sequence: parsed.data?.sequence ?? 0,
      instanceId: instance.instanceId,
      instanceStatus: instance.status,
      identityMatch: false,
      identityError: err.message,
      effectiveDigest: null,
      stages: {
        technical: { requiredByRule: preReviewFact?.decision === 'required', hasExistingFacts: false, existingFacts: [], latestRecord: null, skipEffective: false, needsAction: true, reason: err.message },
        quality: { defaultRequiredByRule: false, requiredByRule: false, hasExistingFacts: false, existingFacts: [], latestRecord: null, skipEffective: false, needsAction: false, reason: err.message },
      },
    }
  }

  const versionedValid = preReviewFact && preReviewFact.decision !== 'invalid' && preReviewFact.decision !== 'legacy'
  const techRequiredByRule = preReviewFact?.decision === 'required'
  const defaultQualReq = computeDefaultQualityRequired(preReviewFact, tasksText)

  let identityMatch = true
  let identityError = null
  if (parsed.exists && parsed.valid) {
    if (parsed.data.changeName !== changeName) {
      identityMatch = false
      identityError = `决定记录变更名（${parsed.data.changeName}）与当前变更（${changeName}）不匹配`
    } else if (instance.status === 'corrupted') {
      identityMatch = false
      identityError = instance.error || '.openspec.yaml 实例标识已损坏'
    } else if (!instance.instanceId) {
      identityMatch = false
      identityError = '缺少 .openspec.yaml 的 opsx_instance_id，决定记录身份不匹配'
    } else if (parsed.data.instanceId !== instance.instanceId) {
      identityMatch = false
      identityError = '决定记录实例标识与 .openspec.yaml 不匹配'
    }
  }

  const latestByStage = stage => {
    if (!parsed.exists || !parsed.valid) return null
    for (let i = parsed.data.records.length - 1; i >= 0; i--) {
      if (parsed.data.records[i].stages.includes(stage)) return parsed.data.records[i]
    }
    return null
  }

  const techLatest = latestByStage('technical')
  const qualLatest = latestByStage('quality')
  const techHasFacts = facts.technical.length > 0
  const qualHasFacts = facts.quality.length > 0

  const isRecordCurrent = rec => Boolean(
    parsed.valid &&
    identityMatch &&
    versionedValid &&
    rec &&
    rec.action === 'skip' &&
    rec.planningHash === preReviewFact.planningHash &&
    rec.previous === preReviewFact.previous
  )

  const techSkipEffective = Boolean(techRequiredByRule && !techHasFacts && isRecordCurrent(techLatest))
  const qualRequiredByRule = computeEffectiveQualityRequired({
    defaultQualityRequired: defaultQualReq,
    technicalRequiredByRule: techRequiredByRule,
    technicalWillBeSkipped: techSkipEffective,
  })
  const qualSkipEffective = Boolean(qualRequiredByRule && !qualHasFacts && isRecordCurrent(qualLatest))

  const stageReason = (stage, requiredByRule, hasFacts, latest, skipEffective) => {
    if (!parsed.valid) return `决定记录损坏：${parsed.error}`
    if (parsed.exists && !identityMatch) return identityError
    if (hasFacts) return stage === 'technical' ? '已有技术评审事实，按原规则核对' : '已有质量评审事实，按原规则核对'
    if (skipEffective) return stage === 'technical' ? '用户人工跳过技术评审' : '用户人工跳过质量评审'
    if (latest) {
      if (latest.action === 'revoke') return '用户已撤回跳过决定，恢复默认检查'
      if (!versionedValid) return '当前规划或默认判定无效，跳过决定不生效'
      if (latest.planningHash !== preReviewFact.planningHash || latest.previous !== preReviewFact.previous) {
        return '规划或分级判定已变化，旧跳过决定已失效'
      }
    }
    if (!requiredByRule) return stage === 'technical' ? (preReviewFact?.decision === 'exempt' ? '规则免审' : '非新版必评') : '规则推荐（非必需）'
    return stage === 'technical' ? '默认必评且未跳过' : '质量评审必需且未跳过'
  }

  const effectiveDigest = computeEffectiveDecisionDigest({
    changeName,
    instanceId: instance.instanceId,
    planningHash: preReviewFact?.planningHash ?? null,
    previous: preReviewFact?.previous ?? null,
    technicalRecord: techSkipEffective ? techLatest : null,
    qualityRecord: qualSkipEffective ? qualLatest : null,
  })

  return {
    exists: parsed.exists,
    valid: parsed.valid,
    error: parsed.error,
    fileHash: parsed.fileHash,
    sequence: parsed.data?.sequence ?? 0,
    instanceId: instance.instanceId,
    instanceStatus: instance.status,
    identityMatch,
    identityError,
    effectiveDigest,
    stages: {
      technical: {
        requiredByRule: techRequiredByRule,
        hasExistingFacts: techHasFacts,
        existingFacts: facts.technical,
        latestRecord: techLatest,
        skipEffective: techSkipEffective,
        needsAction: Boolean(techRequiredByRule && !techSkipEffective && (techHasFacts || preReviewFact?.needsReview !== false)),
        reason: stageReason('technical', techRequiredByRule, techHasFacts, techLatest, techSkipEffective),
      },
      quality: {
        defaultRequiredByRule: defaultQualReq,
        requiredByRule: qualRequiredByRule,
        hasExistingFacts: qualHasFacts,
        existingFacts: facts.quality,
        latestRecord: qualLatest,
        skipEffective: qualSkipEffective,
        needsAction: Boolean((qualRequiredByRule || qualHasFacts) && !qualSkipEffective),
        reason: stageReason('quality', qualRequiredByRule, qualHasFacts, qualLatest, qualSkipEffective),
      },
    },
  }
}

/**
 * 跳过 Markdown 代码围栏，仅匹配行首 `Review-Decisions-SHA256` 键名。
 * 出现多于 1 行或非 64 位小写十六进制一律判无效。
 */
export function parseVerifyDecisionDigest(report) {
  if (typeof report !== 'string') {
    return { present: false, valid: true, digest: null, error: null }
  }
  const lines = report.split(/\r?\n/)
  const matches = []
  for (const idx of unfencedIndices(lines)) {
    const line = lines[idx]
    if (/^(?:[-*][ \t]+)?Review-Decisions-SHA256[:：]/.test(line)) {
      matches.push(line)
    }
  }
  if (matches.length === 0) {
    return { present: false, valid: true, digest: null, error: null }
  }
  if (matches.length > 1) {
    return { present: true, valid: false, digest: null, error: `${REVIEW_DECISIONS_KEY} 重复出现（仅允许 1 行）` }
  }
  const exact = /^- Review-Decisions-SHA256: ([0-9a-f]{64})[ \t]*$/.exec(matches[0])
  if (!exact) {
    return { present: true, valid: false, digest: null, error: `${REVIEW_DECISIONS_KEY} 格式无效（须为 64 位小写十六进制）` }
  }
  return { present: true, valid: true, digest: exact[1], error: null }
}

/** 检测候选报告正文中是否已包含 Review-Decisions-SHA256（含代码围栏外与行首），用于 publishVerify 拒绝预带。 */
export function reportContainsDecisionDigestKey(report) {
  if (typeof report !== 'string') return false
  return report.includes(REVIEW_DECISIONS_KEY)
}

/** 核对 verification.md 的决定摘要与当前生效跳过决定是否一致。 */
export function checkVerifyDecisionDigest(report, effectiveDigest) {
  if (report === null || report === undefined) return { ok: true, error: null }
  const parsed = parseVerifyDecisionDigest(report)
  if (!parsed.valid) {
    return { ok: false, error: `verify 报告：${parsed.error}，请重新运行 verify` }
  }
  if (effectiveDigest === null) {
    if (parsed.present) {
      return { ok: false, error: 'verify 报告：绑定了已撤回或失效的评审跳过决定，请重新运行 verify' }
    }
    return { ok: true, error: null }
  }
  if (!parsed.present) {
    return { ok: false, error: 'verify 报告：缺少当前生效评审跳过决定的 Review-Decisions-SHA256，请重新运行 verify' }
  }
  if (parsed.digest !== effectiveDigest) {
    return { ok: false, error: 'verify 报告：Review-Decisions-SHA256 与当前生效评审跳过决定不匹配，请重新运行 verify' }
  }
  return { ok: true, error: null }
}
