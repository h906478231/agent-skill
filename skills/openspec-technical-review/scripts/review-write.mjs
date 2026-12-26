#!/usr/bin/env node
/** 技术评审产物的本机写入入口。只在最终复核和实际写入期间持有保护，不等待人工输入。 */
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, existsSync, openSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import { normalizeProjectKnowledge, readActionCategory } from './lib/render-markdown.mjs'
import { GIT_TREE_FINGERPRINT as FINGERPRINT, readVerifyFields, SLICE_HEADING } from './verify-report-fields.mjs'
import { matchesApproval, planningChain, verifiedBaseline, preReview, REVIEW_ROLES as ROLES, requiredRoles, reviewScope } from './lib/pre-review.mjs'
import { numberedHeader, unfencedIndices, section, cells, tableRows, unfencedBody, planSections, PLAN_FILES, planNumber, readPlanVersion, planDifferences, planRegistrations, verifiedPlan } from './lib/planning.mjs'
import { contents, hash, text, specPaths, taskContent, normalizedTasks, planningSnapshot } from './lib/planning.mjs'
import { changedPlanning, digestText, OpsxStateError, PLANNING_TIERS, planningVersion, prepareOpsxState, publicationMarker, readOpsxState, reportCommitted, reviewReceipt, unsignedReview } from './lib/opsx-state.mjs'
import {
  ARCHIVE_EXCEPTION_FILE,
  PUBLISH_MAX_BYTES,
  QUALITY_FACT_FILES,
  REQUEST_MAX_BYTES,
  REVIEW_DECISIONS_FILE,
  REVIEW_DECISIONS_KEY,
  checkVerifyDecisionDigest,
  evaluateReviewDecisions,
  readInstanceId,
  readStdinLimited,
  reportContainsDecisionDigestKey,
  safeUnlinkRegularFile,
} from './lib/review-decisions.mjs'

const ROLE_KEYS = { 业务: 'business', 架构: 'architecture', 并发: 'concurrency', 性能: 'performance', 数据库: 'database', 安全: 'security' }
const SUMMARY = 'review-summary.md'
const LOCK = '.review-write.lock'
const SYNC = 'archive-sync.md'
const MAIN_LOCK = '.main-spec-sync.lock'
const VERIFY = 'verification.md'
const GATE = fileURLToPath(new URL('./implementation-gate.mjs', import.meta.url))
const HASH = /^[0-9a-f]{64}$/
const SPEC_FILE = /^[a-zA-Z0-9][a-zA-Z0-9._-]*\/spec\.md$/
const PENDING = '待完成的撤销'
const READY = 'READY_FOR_HUMAN_APPROVAL'
const BLOCKED = 'BLOCKED'
const LEDGER = 'Finding 台账'
const SEVERITIES = new Set(['Blocker', 'Major'])
const STATUSES = new Set(['open', 'closed', 'risk-accepted', 'false-positive', 'deferred'])
const HANDLED = new Set(['risk-accepted', 'false-positive', 'deferred'])
const ID = /^[A-Z]+-\d+$/
const DECISION = /^R\d+:[A-Z]+-\d+:[1-9]\d*$/
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const requireThat = (ok, reason) => { if (!ok) throw new Error(reason) }
// 项目仍支持没有 Object.hasOwn 的早期 Node 16。
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key)
const rolePath = role => `review/${role}.md`

function identity(path) {
  const stat = lstatSync(path, { bigint: true })
  requireThat(stat.isDirectory(), `目录不存在或不是真实目录：${path}`)
  return { path, dev: String(stat.dev), ino: String(stat.ino) }
}
function active(path) {
  const isActive = target => basename(dirname(target)) === 'changes' &&
    basename(dirname(dirname(target))) === 'openspec' && basename(target) !== 'archive'
  const selected = join(realpathSync(dirname(path)), basename(path))
  requireThat(isActive(selected), '只对活跃变更操作')
  // 工作树可以链接到另一份活跃规划；保护绑定真实目录，不绑定链接本身。
  const target = realpathSync(selected)
  requireThat(isActive(target), '只对活跃变更操作')
  return identity(target)
}
function same(left, right) {
  if (left === right) return true
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false
  const keys = Object.keys(left)
  return keys.length === Object.keys(right).length && keys.every(key => hasOwn(right, key) && same(left[key], right[key]))
}

const ESTIMATE_LINE = /^写码前估算：文件 (\d+) 个，行数 (\d+) 行（\d{4}-\d{2}-\d{2} 首次 apply）(?:\r?\n)?$/
/** 按 normalizedTasks 的同一扫描规则找出被排除的写码前估算行，两处对同一行的判断一致。 */
function firstApplyEstimate(text) {
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? []
  let fence = null
  let heading = false
  let first = false
  let afterBaseline = false
  for (const line of lines) {
    const followsBaseline = afterBaseline
    afterBaseline = false
    const estimate = followsBaseline && ESTIMATE_LINE.exec(line)
    if (estimate) return { files: Number(estimate[1]), lines: Number(estimate[2]) }
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (marker?.[0] === fence[0] && marker.length >= fence.length) fence = null
      continue
    }
    if (marker) { fence = marker; continue }
    if (!heading && /^# [^\n]/.test(line)) { heading = true; first = true; continue }
    if (first && line.trim()) {
      first = false
      if (/^基线任务数：\d+（\d{4}-\d{2}-\d{2} 首次 apply）(?:\r?\n)?$/.test(line)) afterBaseline = true
    }
  }
  return null
}

/** 锁上限只认顶格的两个字段；写法不符、重复或两项都不限时返回 null，由报告写「无法确定」。 */
function lockLimits(lockLines) {
  const fields = { files: [], lines: [] }
  for (const i of unfencedIndices(lockLines)) {
    const match = /^- (文件上限|行数上限)[:：]\s*(.*)$/.exec(lockLines[i].replace(/\r$/, ''))
    if (match) fields[match[1] === '文件上限' ? 'files' : 'lines'].push(match[2].trim())
  }
  const read = (values, unit) => {
    if (values.length !== 1) return undefined
    const [value] = values
    if (value.startsWith('不限')) return '不限'
    const plain = new RegExp(`^(\\d+) ${unit}(?:[（(\\s]|$)`).exec(value)
    const old = unit === '行' && /^\+(\d+)\/[−-](\d+)(?:[（(\s]|$)/.exec(value)
    const number = plain ? Number(plain[1]) : old ? Number(old[1]) + Number(old[2]) : NaN
    return Number.isSafeInteger(number) ? number : undefined
  }
  const limits = { files: read(fields.files, '个'), lines: read(fields.lines, '行') }
  return Object.values(limits).includes(undefined) || Object.values(limits).every(value => value === '不限') ? null : limits
}

/** 验证专用：从同一份字节取 proposal 与 tasks 的原始摘要、锁是否存在、锁上限和写码前估算，不返回规划正文。 */
function verifyPlanningFacts(root) {
  const proposal = contents(root, 'proposal.md')
  const tasks = contents(root, 'tasks.md')
  const lines = (proposal?.toString('utf8') ?? '').split('\n')
  const headings = [...unfencedIndices(lines)].filter(i => /^##\s/.test(lines[i]) && numberedHeader(lines[i]) === 'MVP 锁')
  const lock = section(lines.join('\n'), h => h === 'MVP 锁')
  const estimate = headings.length && tasks !== null ? firstApplyEstimate(tasks.toString('utf8')) : null
  return {
    planning: { 'proposal.md': proposal === null ? null : digest(proposal), 'tasks.md': tasks === null ? null : digest(tasks) },
    present: headings.length > 0,
    estimate,
    limits: estimate && headings.length === 1 ? lockLimits(lock.lines.slice(lock.start + 1, lock.end)) : null,
  }
}

/** 先读取原文，不能把预勾选的新增任务当作已有进度。 */
function taskSections(lines) {
  const outside = new Set(unfencedIndices(lines))
  const sections = []
  let current = { heading: '', structure: [], tasks: [], start: 0 }
  let task = null
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue
    if (outside.has(i) && /^#{1,2}[ \t]/.test(line)) {
      sections.push({ ...current, end: i })
      current = { heading: line.trimEnd(), structure: [], tasks: [], start: i }
      task = null
      continue
    }
    const id = outside.has(i) && /^- \[[ xX]\] ([A-Za-z0-9][A-Za-z0-9._-]*)(?:\s|$)/.exec(line)?.[1]
    if (id) {
      task = { id, start: i, end: i + 1 }
      current.tasks.push(task)
    } else if (task && /^(?: {2,}|\t)/.test(line)) {
      task.end = i + 1
    } else {
      task = null
      current.structure.push(line.trimEnd())
    }
  }
  sections.push({ ...current, end: lines.length })
  return sections
}

function isNewTaskSlice({ heading, structure }) {
  const slice = SLICE_HEADING.exec(heading)
  if (!slice || !slice[2].trim()) return false
  const fields = new Map()
  for (const line of structure) {
    const field = /^\s*(Blocked by|Seam|Evidence|Environment)\s*[:：]\s*(\S.*)$/.exec(line)
    if (!field || fields.has(field[1])) return false
    fields.set(field[1], field[2])
  }
  return fields.has('Blocked by') && fields.has('Seam') && fields.get('Evidence') === `evidence/slice-${slice[1]}.md`
}

/** 每条决定按列出的顺序计算摘要；新切片头只归入该切片的第一个任务。 */
function namedTaskRanges(lines, decisions, replay) {
  const references = new Set(decisions.flatMap(item => item.tasks))
  const byId = new Map()
  const slices = new Map()
  for (const part of taskSections(lines)) {
    for (const task of part.tasks) {
      requireThat(!byId.has(task.id), `任务编号重复：${task.id}`)
      byId.set(task.id, task)
    }
    const first = part.tasks[0]
    if (first && part.tasks.every(task => references.has(task.id)) && isNewTaskSlice(part) &&
        lines.slice(first.start, part.end).every(line => !line.trim() || /^(?:- \[| {2,}|\t)/.test(line))) {
      slices.set(first.id, part.start)
    }
  }
  const block = (start, end) => lines.slice(start, end).join('').replace(/\r\n/g, '\n').replace(/\n+$/, '')
  const ranges = []
  for (const { id, location, tasks, taskHash } of decisions) {
    const path = location.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const atLocation = new RegExp(`(?<![\\w./-])${path}(?![\\w])`)
    const blocks = tasks.map(key => {
      const task = byId.get(key)
      requireThat(task && (/^- \[ \] /.test(lines[task.start]) || (replay && /^- \[x\] /.test(lines[task.start]))),
        `${id} 缺少未勾选的顶层任务 ${key}`)
      const body = block(task.start, task.end).replace(/^- \[x\] /, '- [ ] ')
      requireThat(!/^\s+[-+*]\s+\[[ xX]\]/m.test(body) && new RegExp(`\\b${id}\\b`).test(body) &&
        atLocation.test(body), `${key} 须对应 ${id} 与发现位置，且不得另含子任务`)
      return { task, body }
    })
    const withHeader = digest(blocks.map(entry => entry.body).join('\n')) !== taskHash
    const actual = blocks.map(({ task, body }) => {
      const start = withHeader && slices.has(task.id) ? slices.get(task.id) : task.start
      ranges.push({ start, end: task.end })
      return start === task.start ? body : lines.slice(start, task.start).join('').replace(/\r\n/g, '\n') + body
    })
    requireThat(digest(actual.join('\n')) === taskHash, `${id} 的任务原文或新增切片头与处理记录不符`)
  }
  return ranges.sort((a, b) => a.start - b.start)
}

/** 仅剥离已核对原文的范围；还原时才按原规则忽略进度。 */
function matchesNamedTaskAddition(lines, expected, removed, priorTasks) {
  const retainedText = (removed, before, after) => {
    const chunks = []
    let cursor = 0
    for (const { start, end } of removed) {
      let first = start
      while (before && first > cursor && !lines[first - 1].trim()) first--
      chunks.push(lines.slice(cursor, first).join(''))
      cursor = end
      while (after && cursor < lines.length && !lines[cursor].trim()) cursor++
    }
    return chunks.join('') + lines.slice(cursor).join('')
  }
  // 每个新增区段可复用或新增各自的分隔空行。只尝试相邻空白行，绝不忽略其他规划文字。
  const canRestore = (removed, cursor, index, prefix, search) => {
    if (search.remaining-- <= 0) return false
    if (search.seen) {
      const key = `${index}:${cursor}:${prefix.length}`
      if (search.seen.has(key)) return false
      search.seen.add(key)
    }
    if (index === removed.length) {
      const candidate = prefix + lines.slice(cursor).join('')
      return priorTasks === undefined ? taskContent(candidate) === expected : priorTasks === normalizedTasks(candidate)
    }
    const { start, end } = removed[index]
    let first = start
    let last = end
    const limit = removed[index + 1]?.start ?? lines.length
    while (first > cursor && !lines[first - 1].trim()) first--
    while (last < limit && !lines[last].trim()) last++
    for (let a = first; a <= start && search.remaining > 0; a++) {
      if (search.remaining-- <= 0) break
      const next = prefix + lines.slice(cursor, a).join('')
      if (priorTasks !== undefined && !priorTasks.startsWith(normalizedTasks(next))) continue
      for (let b = last; b >= end && search.remaining > 0; b--) {
        if (canRestore(removed, b, index + 1, next, search)) return true
      }
    }
    return false
  }
  // 优先核对同批使用相同排版的候选，避免在大批常规新增时先遍历混合排版。
  for (const [before, after] of [[false, false], [true, false], [false, true], [true, true]]) {
    if (taskContent(retainedText(removed, before, after)) === expected) return true
  }
  const search = { remaining: 65536, seen: priorTasks === undefined ? null : new Set() }
  const matched = canRestore(removed, 0, 0, '', search)
  requireThat(matched || search.remaining > 0, '无法在搜索上限内核对各处分隔空行，请用 --tasks-before 提供原已核对的任务文件')
  return matched
}
function snapshot(path) {
  const directory = active(path)
  const root = directory.path
  const reports = Object.fromEntries([SUMMARY, ...ROLES.map(rolePath), ...QUALITY_FACT_FILES, 'verification.md'].map(file => [file, hash(root, file)]))
  const plan = planningSnapshot(root)
  const decision = preReview(root, plan)
  const instance = readInstanceId(root)
  requireThat(instance.status !== 'corrupted', instance.error || '.openspec.yaml 实例标识无效')
  const decisions = hash(root, REVIEW_DECISIONS_FILE)
  return {
    directory, ...plan, reports,
    ...(decision.decision === 'legacy' ? {} : { previous: decision.previous }),
    instanceId: instance.instanceId,
    decisions,
  }
}

/** 保护随目录移动时，从目标释放；不按时间或进程号接手别人的保护。 */
function underLock(path, name, action) {
  const before = identity(path)
  let root = path
  let lock = join(root, name)
  try { mkdirSync(lock, { mode: 0o700 }) } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`写入保护被占用：${lock}`)
    throw error
  }
  const owner = join(lock, 'owner')
  const token = `${process.pid} ${randomUUID()}\n`
  let fd
  try {
    fd = openSync(owner, 'wx', 0o600)
    writeFileSync(fd, token)
    closeSync(fd)
  } catch (error) {
    // 只有独占打开成功才能清理标记；清理错误不能盖住初始化的原始错误。
    const cleanup = action => {
      try { action() } catch (cleanupError) { process.stderr.write(`清理写入保护失败：${cleanupError.message}\n`) }
    }
    if (fd !== undefined) {
      cleanup(() => closeSync(fd))
      cleanup(() => unlinkSync(owner))
    }
    cleanup(() => rmdirSync(lock))
    throw error
  }
  try {
    requireThat(same(identity(path), before), '取得保护时目录实例已变化')
    return action(target => { root = target; lock = join(root, name) })
  } finally {
    requireThat(readFileSync(join(lock, 'owner'), 'utf8') === token, '无法确认当前保护的持有者')
    unlinkSync(join(lock, 'owner'))
    rmdirSync(lock)
  }
}

/** 同目录原子替换；临时文件归当前进程，不产生候选快照。 */
function atomic(root, file, body) {
  const target = join(root, file)
  const tmp = `${target}.tmp.${randomUUID()}`
  try {
    writeFileSync(tmp, body, { flag: 'wx', mode: 0o600 })
    renameSync(tmp, target)
  } finally {
    try { unlinkSync(tmp) } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
}

function idRows(body, title) {
  const part = section(body, h => h === title)
  const byId = new Map()
  for (const row of tableRows(part.body)) {
    const id = row.cells[0]
    if (!ID.test(id)) continue
    requireThat(!byId.has(id), `重复 ID：${id}`)
    byId.set(id, row)
  }
  return { part, byId }
}
function roleData(body) {
  const findings = idRows(body, 'Findings')
  const ledger = idRows(body, LEDGER)
  const records = section(body, h => h === '处理记录')
  const legacyOrigins = new Map()
  // 仅从处理记录的前导区读取迁移时绑定的原标识，不读历史发现正文里的同名字段。
  for (const [, decision, id] of records.body.split(/^###\s/m, 1)[0].matchAll(/^- 旧决定标识：(R\d+:([A-Z]+-\d+):1)$/gm)) {
    requireThat(!legacyOrigins.has(id), `重复的旧决定标识：${id}`)
    legacyOrigins.set(id, decision)
  }
  const history = new Map()
  for (const found of records.body.matchAll(/^### ([A-Z]+-\d+) · (R\d+:[A-Z]+-\d+:\d+)[ \t]*\n([\s\S]*?)(?=^### |$(?![\s\S]))/gm)) {
    const [, id, decision, block] = found
    requireThat(!history.has(decision) && decision.split(':')[1] === id, `重复或不匹配的决定：${decision}`)
    const original = tableRows(block).find(row => row.cells[0] === id && row.cells.length >= 9)
    // 撤销标记不能作为继续使用旧决定的依据，只有同一记录中的三项留痕齐全才能完成恢复。
    const lines = block.split('\n')
    const withdrawalFields = ['撤销人', '撤销原因', '撤销日期'].map(key => {
      const prefix = `- ${key}：`
      return lines.filter(line => line.startsWith(prefix)).map(line => line.slice(prefix.length).trim())
    })
    const withdrawn = withdrawalFields.some(fields => fields.length > 0)
    const withdrawalComplete = withdrawalFields.every(fields => fields.length === 1 && fields[0])
    history.set(decision, { id, block, original, withdrawn, withdrawalComplete })
  }
  return { findings, ledger, records, history, legacyOrigins }
}

function checkLedger(role, before, after) {
  const old = roleData(before)
  const next = roleData(after)
  requireThat(next.ledger.part.start !== -1 && next.findings.part.start !== -1, `${role} 缺少台账或 Findings`)
  // 原标识只由写入入口在首次迁移时按旧报告生成，之后原样沿用；候选不得改号、删除或补造。
  const origins = migratedOrigins(before, old) ?? old.legacyOrigins
  requireThat(same(Object.fromEntries(origins), Object.fromEntries(next.legacyOrigins)), `${role} 候选改动了旧决定标识`)
  const oldLedger = old.ledger.part.start !== -1 ? old.ledger.byId : new Map([...old.findings.byId].filter(([, r]) => SEVERITIES.has(r.cells[1]) && (!r.cells[9] || r.cells[9] === 'open')))
  for (const [id, row] of oldLedger) {
    const updated = next.ledger.byId.get(id)
    requireThat(updated, `${role} 台账缺少旧 ID：${id}`)
    if (old.ledger.part.start !== -1) requireThat(row.cells[2] === updated.cells[2], `${role} 首次轮次变化：${id}`)
  }
  for (const [id, row] of next.ledger.byId) {
    const [, level, round, status, handledRound, basis] = row.cells
    requireThat(row.cells.length === 6 && SEVERITIES.has(level) && /^R\d+$/.test(round) && STATUSES.has(status), `${role} 台账格式不符：${id}`)
    const finding = next.findings.byId.get(id)
    if (status === 'open') requireThat(finding?.cells[1] === level && (!finding.cells[9] || finding.cells[9] === 'open'), `${role} 开放台账与 Findings 不符：${id}`)
    else requireThat(!finding && /^R\d+$/.test(handledRound) && basis, `${role} 台账处理依据缺失或仍列在 Findings：${id}`)
    const priorFinding = old.findings.byId.get(id)
    const previous = old.ledger.byId.get(id)
    const openBefore = priorFinding && (!priorFinding.cells[9] || priorFinding.cells[9] === 'open')
    const changedDecision = !previous || !same(previous.cells.slice(3), row.cells.slice(3))
    if ((status === 'closed' || HANDLED.has(status)) && (changedDecision || openBefore)) {
      // 因前提变化重开时旧决定可能未标撤销；只有本次新增的同 ID 记录能作为处理依据。
      const latest = [...next.history].filter(([, record]) => record.id === id).pop()
      const [decision, current] = latest ?? []
      const value = key => current?.block.split('\n').find(line => line.startsWith(`- ${key}：`))?.split('：').slice(1).join('：').trim()
      const narrowed = status === 'closed' && /^范围收窄 #\d+\b/u.test(basis)
      const required = ['决定人与日期', '来源', '理由', ...(status !== 'false-positive' ? ['捡起条件'] : []), ...(status === 'deferred' ? ['去向'] : [])]
      const matchesBasis = status === 'closed'
        ? narrowed ? value('处理方式') === '收窄范围' && value('闭环依据') === basis && required.every(key => value(key))
          : value('闭环依据') === basis
        : decision === basis && value('处理方式') === status && required.every(key => value(key))
      requireThat(decision && !old.history.has(decision) && !current.withdrawn && decision.startsWith(`${handledRound}:`) &&
        current.original?.cells.slice(0, 9).every(Boolean) && current.original.cells[1] === level &&
        (!openBefore || same(current.original.cells.slice(0, 9), priorFinding.cells.slice(0, 9))) &&
        matchesBasis, `${role} 缺少本次决定的完整原发现或留痕：${id}`)
    } else if (openBefore && priorFinding.cells[1] === 'Blocker' && level !== 'Blocker') {
      requireThat(false, `${role} 旧开放发现缺少完整原发现或同 ID 处理依据：${id}`)
    }
  }
  // 尚未迁移的具名决定仍是撤销依据，不能在发布时漏掉或改写。
  const legacyIds = new Set(Array.from((before ?? '').matchAll(LEGACY_HANDLING), match => match[2]))
  const retainedLegacy = new Set()
  for (const id of legacyIds) {
    const prior = legacyHandling(before, old, id)
    if (!prior) continue
    const kept = legacyHandling(after, next, id)
    requireThat(kept?.quote === prior.quote && old.findings.byId.get(id)?.line === next.findings.byId.get(id)?.line,
      `${role} 候选丢失旧处理记录或原发现：${id}`)
    if (prior.historicalRow) retainedLegacy.add(id)
  }
  for (const [id, row] of old.findings.byId) {
    // 旧闭环行只保留原文，不把它迁进新台账或当作可撤销的决定。
    if (row.cells[9] !== 'closed' || !completeFinding(row) || old.ledger.byId.has(id) ||
      [...old.history.values()].some(record => record.id === id)) continue
    requireThat(next.findings.byId.get(id)?.line === row.line && !next.ledger.byId.has(id) &&
      ![...next.history.values()].some(record => record.id === id), `${role} 候选丢失或改写旧闭环记录：${id}`)
    retainedLegacy.add(id)
  }
  for (const [id, row] of next.findings.byId) {
    // 逐条迁移时只沿用旧报告原有的已处理行，不能新增或改写。
    if (retainedLegacy.has(id)) continue
    requireThat((SEVERITIES.has(row.cells[1]) && next.ledger.byId.has(id)) || row.cells[1] === 'Minor', `${role} Findings 缺少台账：${id}`)
    requireThat(!row.cells[9] || row.cells[9] === 'open', `${role} Findings 只列开放条目：${id}`)
  }
  for (const [decision, record] of old.history) {
    const candidate = next.history.get(decision)
    requireThat(candidate?.block.trim().startsWith(record.block.trim()), `${role} 候选丢失原发现或处理记录：${record.id} ${decision}`)
  }
}

function verdict(body) {
  const line = body?.split('\n').filter(line => /^[-*>\s]*Gate-Verdict[:：]/.test(line)).pop()
  return line?.split(/Gate-Verdict[:：]/).pop()?.match(/[A-Za-z_]+/)?.[0] ?? null
}
function blockedSummary(body) {
  const existing = body || '# 技术评审汇总\n\nGate-Verdict: BLOCKED\nTechnical Review Approved: __________\n'
  const lines = existing.split('\n')
  const index = lines.reduce((last, line, i) => /^[-*>\s]*Gate-Verdict[:：]/.test(line) ? i : last, -1)
  if (index !== -1) lines[index] = 'Gate-Verdict: BLOCKED'
  else {
    const approval = lines.findIndex(line => /^[-*>\s]*Technical Review Approved:/.test(line))
    lines.splice(approval < 0 ? lines.length : approval, 0, 'Gate-Verdict: BLOCKED')
  }
  const block = section(lines.join('\n'), h => h === '门禁裁决')
  if (block.start !== -1) {
    const revised = block.body.replaceAll(READY, BLOCKED)
    block.lines.splice(block.start + 1, block.end - block.start - 1, ...revised.split('\n'))
    return block.lines.join('\n')
  }
  return lines.join('\n')
}
function pendingRows(body) {
  const part = section(body, h => h === PENDING)
  const rows = tableRows(part.body).filter(({ cells: [id] }) => id !== 'finding ID' && !/^:?-+:?$/.test(id))
  requireThat(rows.length || !part.body.trim() || /^(?:无[。.]?|(?:\|[^\n]+\|\s*)+)$/u.test(part.body.trim()), '待完成撤销记录不可核对')
  for (const { cells: [id, decision, role] } of rows) requireThat(ID.test(id) && DECISION.test(decision) && decision.split(':')[1] === id && ROLES.includes(role), '待完成撤销记录不可核对')
  return rows
}
function setPending(body, update) {
  const part = section(body, h => h === PENDING)
  const old = pendingRows(body).map(row => row.cells)
  const rows = update(old)
  const block = rows.length ? [`## ${PENDING}`, '', '| finding ID | 原决定标识 | 维度 |', '|---|---|---|', ...rows.map(row => `| ${row.join(' | ')} |`), ''] : []
  if (part.start !== -1) part.lines.splice(part.start, part.end - part.start, ...block)
  else if (block.length) {
    const approval = part.lines.findIndex(line => /^##\s.*人工确认/.test(line))
    const key = part.lines.findIndex(line => /^[-*>\s]*Gate-Verdict[:：]/.test(line))
    if (approval >= 0) part.lines.splice(approval, 0, ...block)
    else part.lines.splice(key, 0, ...block, '## 人工确认区', '')
  }
  return part.lines.join('\n')
}
function conditionSection(body) { return section(body, h => h.includes('有条件通过') && h.includes('条件清单')) }
function conditionRows(body) {
  const { body: list } = conditionSection(body)
  const rows = tableRows(list)
  const header = rows.find(row => row.cells.includes('状态'))?.cells ?? []
  // 只有完整的旧五列表头适用旧规则；新版缺少来源不得降级。
  const legacy = same(header, ['条件ID', '来源维度', '条件内容', '对应任务或行号', '状态'])
  return rows.filter(row => row.cells[0] !== '条件ID' && !/^:?-+:?$/.test(row.cells[0])).map(row => ({
    ...row, legacy: legacy && row.cells.length === 5, id: row.cells[0], finding: row.cells[header.indexOf('来源 finding ID')], role: ROLE_KEYS[row.cells[header.indexOf('来源维度')]] ?? row.cells[header.indexOf('来源维度')],
    status: row.cells[header.indexOf('状态')], location: row.cells[header.indexOf('对应任务或行号')],
    wording: row.cells[header.indexOf('条件内容')],
  }))
}
function resetConditions(body, id) {
  const part = conditionSection(body)
  const numbers = tableRows(part.body).find(row => row.cells.includes('状态'))?.cells ?? []
  if (!numbers.length) return body
  for (const row of conditionRows(body).filter(row => row.finding === id)) {
    row.cells[numbers.indexOf('状态')] = '待处理'
    row.cells[numbers.indexOf('对应任务或行号')] = ''
    const i = part.lines.indexOf(row.line, part.start)
    part.lines[i] = `| ${row.cells.join(' | ')} |`
  }
  return part.lines.join('\n')
}
function roleList(roles) {
  requireThat(Array.isArray(roles) && roles.length && new Set(roles).size === roles.length && roles.every(role => ROLES.includes(role)), '纳入维度不可核对')
  return roles
}

/** 渲染复用已有处理记录。最终写入仍核对传入的分发前快照。 */
function publicationContext(path) {
  const root = active(path).path
  const body = text(root, SUMMARY)
  const registrations = section(body, h => h === '定稿与签字后修改').body.replace(/^定稿轮：R\d+[ \t]*\n?/m, '').trim()
  const pending = section(body, h => h === PENDING).body
  const state = readManagedState(root)
  const finalized = /^定稿轮：(R[1-9]\d*)[ \t]*$/m.exec(body ?? '')?.[1]
  const inputs = planSections(section(body, h => h.endsWith('评审输入版本')).body).top
  const version = inputs.trim() ? readPlanVersion(inputs, '评审输入版本') : null
  const reviewedPlanning = version && { planning: Object.fromEntries(version.files), taskContent: version.tasks }
  const last = state ? (state.planningUpdates ?? []).reduce((sequence, row) => Math.max(sequence, row.sequence), 0) :
    planRegistrations(planSections(registrations).top).last
  const priorRoles = Object.fromEntries(ROLES.map(role => {
    const report = text(root, rolePath(role))
    const prior = roleData(report)
    // 在渲染和计算摘要前补齐首轮标识。写入时仍按原报告核对来源。
    const origins = migratedOrigins(report, prior)
    const { ledger, findings, records, history } = origins?.size ? roleData(withOrigins(report, origins)) : prior
    const retainedRows = [...findings.byId.values()].filter(row => row.cells[9] && row.cells[9] !== 'open').map(row => row.line)
    const open = [...findings.byId.values()].filter(row => !row.cells[9] || row.cells[9] === 'open')
    const decisions = {}
    for (const decision of history.keys()) {
      const [round, id, ordinal] = decision.split(':')
      const key = `${round}:${id}`
      decisions[key] = Math.max(decisions[key] ?? 0, Number(ordinal))
    }
    return [role, { present: report !== null, round: `R${legacyReviewRound(body ?? '') ?? 1}`,
      ledger: [...ledger.byId.values()].map(row => row.cells), open: open.map(row => row.cells.map(cell => cell.replace(/\\\|/g, '|'))),
      originalRows: Object.fromEntries(open.map(row => [row.cells[0], row.line])),
      retainedRows, records: records.body, decisions }]
  }))
  const conditions = evaluatedConditions(root).map(condition => ({
    ...condition,
    landingChanged: condition.status === '已写入' && reviewedPlanning && conditionPlanningChanged(root, condition, reviewedPlanning),
  }))
  const committed = state && finalized && verdict(body) === READY && reportCommitted(unsignedReview(body), state.technicalReview)
  return { priorRoles, baselineSequence: last, finalized, reviewedPlanning: committed ? reviewedPlanning : null,
    registrations: registrations && `## 定稿与签字后修改\n\n${registrations}`,
    pending: pendingRows(body).length ? `## ${PENDING}\n${pending}` : '', conditions }
}

/** 受管变更从状态生成规划登记镜像，供负责人核对，门禁只读状态。 */
function planningMirror(root, updates, summary = text(root, SUMMARY)) {
  requireThat(summary !== null, '找不到技术评审汇总')
  const part = section(summary, h => h === '定稿与签字后修改')
  const block = [
    '## 定稿与签字后修改', ...part.body.split('\n').filter(line => /^定稿轮：R\d+\s*$/.test(line)), '', '| 序号 | 日期 | 轮次 | 文件或行号 | 关联条件 | 档位 | 依据 |', '|---|---|---|---|---|---|---|',
    ...updates.map(row => `| ${row.sequence} | ${row.date} | ${row.round} | ${row.files.map(file => file.replace(/\|/g, '\\|').replace(/\r\n?|\n/g, '<br>')).join('、')}${row.batchHash ? `；批次 ${row.batchHash}；任务 ${row.taskContentHash}` : ''} | ${row.condition ?? '—'} | ${PLANNING_TIERS[row.tier]} | ${row.basis ?? 'opsx diff-check'} |`),
    '',
  ]
  if (part.start !== -1) part.lines.splice(part.start, part.end - part.start, ...block)
  else {
    const approval = part.lines.findIndex(line => /^##\s.*人工确认/.test(line))
    const signature = part.lines.findIndex(line => /^[-*>\s]*(?:Gate-Level|Gate-Verdict|Technical Review Approved)[:：]/.test(line))
    part.lines.splice(approval < 0 ? signature < 0 ? part.lines.length : signature : approval, 0, ...block)
  }
  return { summary: part.lines.join('\n') }
}

/** 保留实际行号；处理记录可能由多次发布的多张正式表组成。 */
function landingRows(body, title, columns) {
  const part = section(body, heading => heading === title)
  const rows = []
  let inTable = false
  for (let i = part.start + 1; i < part.end; i++) {
    const line = part.lines[i]
    if (!line.trim()) { inTable = false; continue }
    requireThat(/^\|.*\|$/.test(line), `${title} 有无法核对的行`)
    const values = cells(line)
    if (!inTable) {
      const divider = cells(part.lines[++i] ?? '')
      requireThat(same(values, columns) && divider.length === columns.length && divider.every(value => /^:?-{2,}:?$/.test(value)),
        `${title} 缺少正式表头`)
      inTable = true
    } else {
      requireThat(values.length === columns.length, `${title} 行列数不符`)
      rows.push({ values, line: i + 1, raw: line })
    }
  }
  return rows
}

function landingReport(root, file, publication) {
  const bytes = contents(root, file)
  requireThat(bytes && publication.reports?.[file]?.digest === digest(bytes), `具名修复的报告已变化或未提交：${file}`)
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r\n/g, '\n')
  const receipt = reviewReceipt(raw)
  requireThat(receipt && raw.startsWith(`${publicationMarker(receipt)}\n`) && raw.match(/^<!-- opsx-publication:/gm)?.length === 1,
    `具名修复缺少唯一的发布标记：${file}`)
  const body = unfencedBody(raw)
  for (const heading of ['Findings', LEDGER, '处理记录', '动作类别记录']) {
    const count = body.split('\n').filter(line => /^##\s/.test(line) && numberedHeader(line) === heading).length
    requireThat(count === 1 || (heading === '动作类别记录' && !count), `具名修复报告缺少或重复章节：${heading}`)
  }
  return {
    findings: landingRows(body, 'Findings', ['ID', '严重级别', '影响业务功能', '位置', '涉及代码模块', '一句话白话', '触发场景', '不修的后果', '建议修复', '闭环状态']),
    ledger: landingRows(body, LEDGER, ['ID', '严重级别', '首次轮次', '状态', '处理轮次', '闭环依据']),
    decisions: landingRows(body, '处理记录', ['ID', '处理方式', '决定人与日期', '来源', '理由与依据']),
    categories: section(body, heading => heading === '动作类别记录').body.split('\n'),
  }
}

function landingDecision(report, publication, id, axis, line) {
  const indexed = publication.findings.filter(item => item.id === id)
  const findings = report.findings.filter(row => row.values[0] === id)
  const ledger = report.ledger.filter(row => row.values[0] === id)
  const current = indexed[0]
  requireThat(indexed.length === 1 && current.role === axis && current.status === 'open' && findings.length === 1 && ledger.length === 1,
    `${id} 缺少同轴唯一的开放发现、台账或索引`)
  const row = findings[0].values
  const history = ledger[0].values
  requireThat(row[9] === 'open' && history[3] === 'open' && !history[4] && !history[5] && /^R[1-9]\d*$/.test(history[2]) &&
    row[1] === history[1] && row[1] === current.severity && ['Blocker', 'Major', 'Minor'].includes(row[1]) && row.every(Boolean),
    `${id} 的开放发现与台账或索引不一致`)
  const location = /[^\s`:：|]+:[1-9]\d*/.exec(row[3])?.[0]
  requireThat(location, `${id} 缺少可核对的发现位置`)
  const categories = report.categories.filter(value => new RegExp(`^- ${id}[：:]`).test(value))
  const action = axis === 'standards' ? 'fix-code' : readActionCategory(row[8])
  if (axis === 'standards') {
    requireThat(!current.actionCategory && !categories.length && (!/^\[(分类|根因)/.test(row[8]) || readActionCategory(row[8]) === action),
      `${id} 不是 Standards 实现修复`)
  } else {
    requireThat(['fix-code', 'add-task'].includes(action) && current.actionCategory === action &&
      categories.length <= 1 && (!categories.length || readActionCategory(categories[0].replace(/^- SPEC-\d+[：:]\s*/, '')) === action) &&
      !/^\[[^\]]+\]\s*\[(?:分类|根因)/.test(row[8]), `${id} 动作类别不符或不是代码修复、补任务`)
  }
  const records = report.decisions.filter(entry => entry.values[0] === id)
  const last = records[records.length - 1]
  requireThat(last?.line === line && last.values[1] === '修复', `${id} 依据必须指向处理记录表中的当前修复决定`)
  const [, , decider, origin, basis] = last.values
  const [, actor, date] = /^(\S.*?)\s+(\d{4}-\d\d-\d\d)$/.exec(decider) ?? []
  requireThat(actor && !/^(?:[-—_]+|待确认|未知)$/.test(actor) && !actor.includes('<br>') &&
    Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date) &&
    /^(?:整表确认|AskUserQuestion)，交互会话：\s*\S/.test(origin) && !origin.includes('<br>') &&
    !records.slice(0, -1).some(entry => entry.values[3] === origin),
    `${id} 具名修复缺少负责人、日期或可定位的回复来源`)
  const proof = /新增关联任务 ([A-Za-z0-9][\w.-]*(?:、[A-Za-z0-9][\w.-]*)*)；任务 SHA-256：([0-9a-f]{64})；发现 SHA-256：([0-9a-f]{64})$/.exec(basis)
  requireThat(proof && !/(?:新增关联任务\s+[A-Za-z0-9]|(?:任务|发现) SHA-256：)/.test(basis.slice(0, proof.index)) &&
    proof[3] === digest(findings[0].raw), `${id} 关联任务或发现原文摘要不符`)
  return { id, axis, line, action, taskHash: proof[2], tasks: proof[1].split('、'), location }
}

function planningLanding(root, request) {
  const { id, source, files, baselineTaskContent, tasksBefore, replay } = request
  const single = !hasOwn(request, 'items')
  const input = single ? [{ condition: id, basis: source }] : request.items
  requireThat(Object.keys(request).every(key => ['files', 'baselineTaskContent', 'tasksBefore', 'replay', ...(single ? ['id', 'source'] : ['items'])].includes(key)) &&
    Array.isArray(input) && input.length >= 1 && input.length <= 100 && (replay === undefined || replay === true) &&
    Array.isArray(files) && same(files, ['tasks.md']) && typeof baselineTaskContent === 'string' && HASH.test(baselineTaskContent),
    '具名修复须提供 1 至 100 条处理记录，规划差异限于关联任务')
  const publication = readManagedState(root)?.qualityReview
  requireThat(Array.isArray(publication?.findings), '缺少可核对的质量评审索引')
  const reports = new Map()
  const reportHashes = {}
  const ids = new Set()
  const decisions = input.map(item => {
    requireThat(item && typeof item.condition === 'string' && typeof item.basis === 'string' && Object.keys(item).length === 2,
      '每条具名修复只接受 condition 和 basis')
    const { condition, basis } = item
    const match = /^(review\/(standards|spec-fidelity)\.md):([1-9]\d*)$/.exec(basis)
    requireThat(match && !ids.has(condition), `具名修复依据无效或 ID 重复：${condition}`)
    ids.add(condition)
    const [, file, axis, line] = match
    requireThat((axis === 'standards' ? /^STD-\d{1,8}$/ : /^SPEC-\d{1,8}$/).test(condition), `问题编号与报告轴不符：${condition}`)
    if (!reports.has(file)) {
      reports.set(file, landingReport(root, file, publication))
      reportHashes[file] = publication.reports[file].digest
    }
    return landingDecision(reports.get(file), publication, condition, axis, Number(line))
  })
  const references = decisions.flatMap(item => item.tasks)
  requireThat(new Set(references).size === references.length, '具名修复不得重复引用关联任务')
  let priorTasks
  if (tasksBefore !== undefined) {
    const previous = lstatSync(tasksBefore)
    requireThat(previous.isFile() && previous.size <= 512 * 1024, '--tasks-before 须为不超过 512 KiB 的非符号链接普通文件')
    const raw = readFileSync(tasksBefore)
    requireThat(raw.length <= 512 * 1024, '--tasks-before 文件超过 512 KiB')
    priorTasks = normalizedTasks(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw))
    requireThat(digest(priorTasks) === baselineTaskContent, '--tasks-before 与原任务摘要不一致')
  }
  const tasks = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(contents(root, 'tasks.md'))
  const lines = tasks.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const ranges = namedTaskRanges(lines, decisions, replay)
  requireThat(replay || matchesNamedTaskAddition(lines, baselineTaskContent, ranges, priorTasks),
    '具名修复关联的任务须为本次新增，且无其他未关联规划修改')
  const items = decisions.map(({ id, axis, line, action, taskHash }) => ({ id, axis, line, action, taskHash }))
  const file = rolePath(items[0].axis)
  return { ok: true, ...(single && { file, reportHash: reportHashes[file] }), taskContent: taskContent(tasks),
    allPureFixCode: items.every(item => item.action === 'fix-code'), reportHashes, items }
}

const isOpenGoalBlocker = row => row.cells[1] === 'Blocker' && (!row.cells[9] || row.cells[9] === 'open') &&
  !/^\[(?:不命中|原有)\]/.test(row.cells[7])

/** 只允许发布调用更新本命令自己的状态区块，人工批准不经过此入口。 */
function publicationState(root, request, key, digest, metadata) {
  if (!request.statePatch) return () => {}
  requireThat(same(Object.keys(request.statePatch), [key]), '发布请求含未经授权的状态字段')
  const state = readManagedState(root)
  if (!state) return () => {}
  const next = { ...state, [key]: { ...metadata, digest } }
  return prepareOpsxState(root, next).bind(null, (file, body) => atomic(dirname(file), basename(file), body))
}

function publicationFault(point) {
  requireThat(process.env.OPSX_FAULT_INJECT !== point, `故障注入：${point}`)
}

function replayPublication(root, request, current) {
  const { expected, receipt, summary, reports } = request
  if (!HASH.test(receipt) || !same(current.directory, expected?.directory) || !same(current.planning, expected.planning) ||
    current.taskContent !== expected.taskContent) return false
  // 只允许同一次发布留下的正文。其他评审、验证或规划版本的修改一律按漂移处理。
  const currentSummary = text(root, SUMMARY)
  if (currentSummary !== blockedPublication(summary, receipt) && currentSummary !== summary) return false
  return Object.entries(current.reports).every(([file, hash]) => {
    if (file === SUMMARY || hash === expected.reports?.[file]) return true
    const role = ROLES.find(name => rolePath(name) === file)
    return role && typeof reports?.[role] === 'string' && hash === digestText(reports[role])
  })
}

function blockedPublication(summary, receipt) {
  const blocked = blockedSummary(summary).replace(/\n\n定稿轮：R[0-9]+\n/g, '\n')
  return reviewReceipt(blocked) ? blocked : `${publicationMarker(receipt)}\n${blocked}`
}

/** 规划登记只允许改变登记节，不能把上次实跑角色当作本轮重跑。 */
function withoutRegistrations(summary) {
  const part = section(summary, h => h === '定稿与签字后修改')
  if (part.start !== -1) part.lines.splice(part.start, part.end - part.start)
  return part.lines.join('\n')
}

function publish(root, request, replay) {
  const body = text(root, SUMMARY)
  const preNow = preReview(root, undefined, { forPublication: true })
  const stateNow = preNow.decision === 'invalid' ? null : readManagedState(root)
  const reviewDec = evaluateReviewDecisions(root, preNow, text(root, 'tasks.md') ?? '', stateNow)
  requireThat(reviewDec.valid, `评审跳过决定损坏：${reviewDec.error}`)
  if (!(body === null && request.planning && request.summary === undefined)) {
    requireThat(!reviewDec.stages.technical.skipEffective, '技术评审当前处于人工跳过状态，请先撤回跳过决定后再发布评审报告')
  }
  // 无汇总的免审变更：仅记录已查明的事实差异，不发布报告或刷新判定。
  if (body === null && request.planning && request.summary === undefined) {
    const decision = preReview(root)
    const proposal = request.planning['proposal.md']
    requireThat(decision.decision === 'exempt' && decision.previous === request.previous &&
      Object.keys(request).every(key => ['expected', 'previous', 'planning'].includes(key)) &&
      same(Object.keys(request.planning), ['proposal.md']) && typeof proposal === 'string' &&
      /^评审依据版本：1[ \t]*$/m.test(proposal) && digest(proposal) !== request.expected.planning['proposal.md'],
    '仅允许在原免审版本上更新提案事实')
    atomic(root, 'proposal.md', proposal)
    return { decision: preReview(root).decision }
  }
  const roles = roleList(request.roles)
  const reports = request.reports ?? {}
  const planning = request.planning ?? {}
  const fact = preReview(root, undefined, { forPublication: true })
  const waiting = new Set()
  if (fact.decision !== 'legacy') {
    const scope = reviewScope(request.summary)
    const registration = body && !request.statePatch && !Object.keys(reports).length && request.planning
    requireThat(fact.decision === 'required' && fact.previous === request.previous && scope &&
      same(requiredRoles(fact), [...roles].sort()) && same(requiredRoles(fact), scope.roles), '当前评审范围与分发时不符')
    if (registration) {
      requireThat(!fact.managed && !scope.pendingRoles.length && !preReview(root).needsReview &&
        withoutRegistrations(body) === withoutRegistrations(request.summary), '非受管登记不能修改原评审或签字')
    } else {
      requireThat(fact.previous === scope.previous && scope.planningHash === fact.planningHash, '评审版本不符')
      requireThat(Array.isArray(scope.pendingRoles) && same([...scope.rerun].sort(), Object.keys(reports).sort()) &&
        scope.pendingRoles.every(k => k !== 'business' && roles.includes(k) && !hasOwn(reports, k)) &&
        new Set(scope.pendingRoles).size === scope.pendingRoles.length, '待执行与实跑角色不符')
    }
    const oldScope = reviewScope(body)
    if (oldScope?.pendingRoles.length && Number(oldScope.round.slice(1)) >= 3) {
      requireThat(oldScope.round === scope.round && oldScope.previous === scope.previous &&
        oldScope.planningHash === scope.planningHash && same(oldScope.roles, scope.roles), '冻结后只能补齐原版本待执行专项')
      if (scope.pendingRoles.length) {
        requireThat(replay || same([...scope.pendingRoles].sort(), [...oldScope.pendingRoles].sort()) &&
          same(scope.rerun, ['business']) && [...roleData(reports.business).history.values()].some(row =>
            !row.withdrawn && row.original && isOpenGoalBlocker(row.original) &&
            roleData(text(root, rolePath('business'))).findings.byId.has(row.id)),
        '冻结后只允许原请求重放、处理原业务阻断或补齐待执行专项')
      } else {
        const prior = roleData(text(root, rolePath('business')))
        requireThat(same([...scope.rerun].sort(), [...oldScope.pendingRoles].sort()) &&
          ![...prior.findings.byId.values()].some(isOpenGoalBlocker) && [...prior.history.values()].some(row =>
            !row.withdrawn && row.original && isOpenGoalBlocker(row.original) && prior.ledger.byId.get(row.id)?.cells[4] === scope.round),
        '冻结补评须先处理本轮业务阻断，仅补齐待执行专项')
      }
    }
    if (scope.pendingRoles.length) {
      const business = roleData(reports.business)
      // 原轮次已记录过阻断，允许登记负责人处理结果，但不能把待执行改成通过。
      const resolving = oldScope?.previous === scope.previous && oldScope.round === scope.round &&
        same([...oldScope.pendingRoles].sort(), [...scope.pendingRoles].sort()) && [...business.history.values()].some(record =>
          !record.withdrawn && record.original && isOpenGoalBlocker(record.original) &&
          business.ledger.byId.get(record.id)?.cells[4] === scope.round)
      requireThat(verdict(request.summary) === BLOCKED && reports.business &&
        (resolving || [...business.findings.byId.values()].some(isOpenGoalBlocker)), '待执行专项缺少本轮业务阻断')
      for (const key of scope.pendingRoles) waiting.add(key)
    }
    for (const role of roles) {
      if (waiting.has(role)) continue
      if (!hasOwn(reports, role)) requireThat(oldScope?.reports?.[role] && !oldScope.pendingRoles.includes(role) &&
        oldScope.reports[role] === scope.reports[role], `无法沿用未执行或变化的报告：${role}`)
      const report = reports[role] ?? text(root, rolePath(role))
      requireThat(report && scope.reports[role] === digest(report), `缺少或改变应审报告：${role}`)
      if (role === 'business') requireThat(/^## 业务规则覆盖$/m.test(report), '业务覆盖缺失')
    }
  } else requireThat(!roles.includes('business'), '业务角色需要新版判定')
  requireThat(Object.keys(reports).every(role => roles.includes(role)), '候选含未纳入的报告')
  requireThat(Object.keys(planning).every(file => ['proposal.md', 'design.md', 'tasks.md'].includes(file) || /^specs\/[A-Za-z0-9._-]+\/spec\.md$/.test(file) && !file.split('/').includes('..')), '候选含非规划文件')
  requireThat(Object.entries(planning).every(([file, value]) => typeof value === 'string' ||
    value === null && file.startsWith('specs/') && HASH.test(request.expected?.planning?.[file] ?? '')) &&
    Object.values(reports).every(value => typeof value === 'string'), '候选正文必须为文本，或用 null 删除已核对的增量规格')
  requireThat(typeof request.summary === 'string' && [READY, BLOCKED].includes(verdict(request.summary)), '候选裁决无效')
  if (signed(request.summary)) requireThat(approvalLine(request.summary) === approvalLine(body), '候选不能填写或修改人工签字')
  const before = pendingRows(body)
  requireThat(same(before.map(row => row.cells), pendingRows(request.summary).map(row => row.cells)), '普通写入必须保留全部待完成的撤销')
  requireThat(!before.length || verdict(request.summary) === BLOCKED, '存在待完成的撤销，不能发布可签字裁决')
  let summary = request.summary
  if (request.statePatch) {
    requireThat(HASH.test(request.receipt), '缺少技术评审发布标记')
    // 旧条件的行号可能已指向其他文字，保留其所属维度，交由当轮核对实际落点。
    const allRerun = Object.keys(reports).length === roles.length
    const priorConditions = conditionRows(body)
    for (const row of conditionRows(summary)) {
      const old = priorConditions.find(item => item.id === row.id)
      requireThat(!old || old.role === row.role && (old.legacy || old.finding === row.finding), `评审条件 ID 已属于其他来源：${row.id}`)
      requireThat(old || row.status === '待处理' && !row.location, `首次上报的评审条件须为待处理：${row.id}`)
    }
    for (const role of reviewDimensions(body).included ?? []) {
      if (roles.includes(role)) continue
      const prior = roleData(text(root, rolePath(role)))
      const unresolved = [...prior.findings.byId.values()].some(row => {
        const [, severity, , , , , , impact, , status] = row.cells
        return [ 'Blocker', 'Major' ].includes(severity) && (!status || status === 'open') && !/^\[(?:不命中|原有)\]/.test(impact)
      })
      requireThat(allRerun && !unresolved && !priorConditions.some(row => row.role === role),
        `不能省略需沿用或仍有开放项的维度：${role}`)
    }
    requireThat(Number.isSafeInteger(request.baselineSequence) && request.baselineSequence === publicationContext(root).baselineSequence,
      '登记基线序号已变化，请按新输入重走评审')
    const input = planSections(section(summary, h => h === '评审输入版本').body).top
    const record = readPlanVersion(input, '评审输入版本')
    requireThat(planNumber(input, '登记基线序号', '评审输入版本') === request.baselineSequence &&
      record.tasks === request.expected.taskContent && same(Object.fromEntries(record.files),
        Object.fromEntries(Object.entries(request.expected.planning).filter(([, sha]) => sha !== null))), '候选未原样转录分发前的评审输入')
  }
  const written = {}
  try {
    for (const role of roles) {
      if (waiting.has(role)) continue
      const previous = text(root, rolePath(role))
      let proposed = reports[role] ?? previous
      requireThat(typeof proposed === 'string', `缺少维度报告：${role}`)
      if (hasOwn(reports, role)) {
        // 旧报告首次迁入台账时，由写入入口按旧报告补写原标识；候选自带的标识仍须与之一致。
        const origins = migratedOrigins(previous, roleData(previous))
        if (origins?.size && !roleData(proposed).legacyOrigins.size) proposed = withOrigins(proposed, origins)
        written[role] = proposed
      }
      if (hasOwn(reports, role) || section(proposed, h => h === LEDGER).start !== -1) checkLedger(role, previous, proposed)
      if (verdict(summary) === READY) {
        const open = [...roleData(proposed).findings.byId.values()].find(isOpenGoalBlocker)
        requireThat(!open, `${role} 有开放 Blocker：${open?.cells[0]}`)
      }
    }
  } catch (error) {
    if (!request.statePatch && verdict(body) !== BLOCKED) atomic(root, SUMMARY, blockedSummary(body))
    throw error
  }
  if (request.statePatch) {
    const oldConditions = publicationContext(root).conditions
    for (const row of conditionRows(summary)) {
      const old = oldConditions.find(item => item.id === row.id)
      const proof = request.conditionLandings?.[row.id]
      if (row.status === '已写入' && (proof || old && (old.landingChanged || old.status === '待处理' || old.location !== row.location))) {
        requireThat(proof && proof === writtenConditionText(root, row), `条件 ${row.id} 缺少重新核对的落点原文`)
      }
    }
    if (verdict(summary) === READY) {
      try { checkConditionAdmission(root, summary, written) } catch {
        summary = blockedSummary(summary).replace(/\n\n定稿轮：R[0-9]+\n/g, '\n')
      }
    }
  }
  const indexes = request.statePatch?.technicalReview?.findings ?? []
  requireThat(Array.isArray(indexes) && indexes.length <= 100, '发布状态的 finding 索引无效')
  const findings = indexes.map(({ id, role, severity, goalRelation, actionCategory, status }) => ({ id, role, severity, goalRelation, actionCategory, status }))
  const projectKnowledge = normalizeProjectKnowledge(request.statePatch?.technicalReview?.projectKnowledge, ROLES)
  const commit = publicationState(root, request, 'technicalReview', digestText(unsignedReview(summary)), {
    verdict: verdict(summary), counts: request.statePatch?.technicalReview?.counts, findings,
    ...(request.previous && { previous: request.previous, pendingRoles: [...waiting] }),
    ...(projectKnowledge ? { projectKnowledge } : {}),
  })
  const state = !request.statePatch && reviewReceipt(summary) && readManagedState(root)
  const commitCompatibility = state && prepareOpsxState(root, { ...state, technicalReview: {
    ...state.technicalReview, verdict: verdict(summary), digest: digestText(unsignedReview(summary)),
  } })
  // 先确认阻断版本已发布；以下任一个写入失败，最后的可签字版本都不会写出。
  if (Object.keys(written).length) {
    try { mkdirSync(join(root, 'review')) } catch (error) { if (error.code !== 'EEXIST') throw error }
    requireThat(lstatSync(join(root, 'review')).isDirectory(), '评审报告目录不是普通目录')
  }
  atomic(root, SUMMARY, request.statePatch ? blockedPublication(summary, request.receipt) : blockedSummary(body))
  if (request.statePatch) publicationFault('after-blocked-summary')
  for (const [role, candidate] of Object.entries(written)) atomic(root, rolePath(role), candidate)
  for (const [path, candidate] of Object.entries(planning)) {
    if (candidate === null) {
      unlinkSync(join(root, path))
      continue
    }
    if (path.startsWith('specs/')) {
      const base = join(root, 'specs')
      for (const dir of [base, dirname(join(root, path))]) {
        try { mkdirSync(dir) } catch (error) { if (error.code !== 'EEXIST') throw error }
        requireThat(lstatSync(dir).isDirectory(), '规格目录不是普通目录')
      }
    }
    atomic(root, path, candidate)
  }
  if (request.statePatch) publicationFault('after-reports-write')
  if (verdict(summary) === READY && (/^定稿轮：R\d+\s*$/m.test(summary) || conditionSection(summary).start !== -1)) checkConditionAdmission(root, summary)
  atomic(root, SUMMARY, summary)
  if (request.statePatch && readManagedState(root)) publicationFault('before-state-commit')
  commit()
  if (commitCompatibility) commitCompatibility((file, value) => atomic(dirname(file), basename(file), value))
  return { verdict: verdict(summary) }
}

function reviewDimensions(body) {
  const table = section(body, h => h === '各维度结论一览表')
  if (table.start === -1) return { table, rows: [], included: null }
  const rows = tableRows(table.body).filter(row => row.cells[0] !== '维度' && !/^:?-+:?$/.test(row.cells[0])).map(row => {
    const label = /^\[([^\]]+)\]\(review\/[a-z]+\.md\)$/.exec(row.cells[0])?.[1] ?? row.cells[0]
    const role = ROLE_KEYS[label] ?? label
    requireThat(ROLES.includes(role) && row.cells.length >= 2, '纳入维度不可核对')
    return { ...row, role }
  })
  requireThat(new Set(rows.map(row => row.role)).size === rows.length, '纳入维度不可核对')
  const included = roleList(rows.filter(row => ![row.cells[1], row.cells[5]].some(cell => /^(?:不适用|未纳入)(?:$|[：:；;（(\s])/.test(cell ?? ''))).map(row => row.role))
  return { table, rows, included }
}

/** 撤销后以当前角色报告重算开放项，不沿用撤销前的计数和清单。 */
function recoverySummary(root, body, roles) {
  const { table: dimensionTable, rows: dimensions, included } = reviewDimensions(body)
  if (included) requireThat(same([...included].sort(), [...roles].sort()), '无法按全部纳入维度重算')
  const risks = []
  const impacts = new Map()
  const totals = { Blocker: 0, Major: 0, Minor: 0, untargeted: 0 }
  const returned = []
  const waiting = reviewScope(body)?.pendingRoles ?? []
  for (const role of roles) {
    const report = text(root, rolePath(role))
    const { findings } = roleData(report)
    if (waiting.includes(role) && findings.part.start === -1) continue
    requireThat(report && findings.part.start !== -1, `无法重算维度：${role}`)
    const counts = { Blocker: 0, Major: 0, Minor: 0 }
    // 目标关系为不命中或原有的 Blocker 照常计数，但不使维度打回（gate-policy.md 第 1 节）。
    let untargeted = 0
    for (const row of findings.byId.values()) {
      const grade = row.cells[1]
      if (row.cells[9] && row.cells[9] !== 'open') continue
      requireThat(['Blocker', 'Major', 'Minor'].includes(grade), `无法核对严重级别：${role} ${row.cells[0]}`)
      counts[grade]++
      totals[grade]++
      if (grade === 'Blocker' && /^\[(不命中|原有)\]/.test(row.cells[7])) { untargeted++; totals.untargeted++ }
      risks.push(row.line)
      const feature = row.cells[2]
      const impact = impacts.get(feature) ?? { Blocker: 0, Major: 0, Minor: 0, ids: [] }
      impact[grade]++
      impact.ids.push(row.cells[0])
      impacts.set(feature, impact)
    }
    // 只计入旧开放问题；待执行角色不产生本轮结论。
    if (waiting.includes(role)) continue
    const row = dimensions.find(item => item.role === role)
    // 撤销只重算计数，不核销角色报告中的打回；历史报告缺结论时保留汇总原有的打回。
    const label = Object.keys(ROLE_KEYS).find(key => ROLE_KEYS[key] === role)
    const conclusionPart = section(report, h => [`${label}评审结论`, '评审结论'].some(title =>
      ['打回', '有条件通过', '通过'].some(value => h === `${title}：${value}` || h === `${title}: ${value}`)))
    const roleConclusion = conclusionPart.start === -1 ? row?.cells[1] : numberedHeader(conclusionPart.lines[conclusionPart.start]).split(/[:：]/).pop().trim()
    if (roleConclusion === '打回') {
      const why = conclusionPart.body.trim().split('\n').find(line => line.trim())?.trim()
      returned.push(`- ${label}维度仍为打回（见 [维度报告](${rolePath(role)})）。${why ?? ''}`)
    }
    if (row) {
      const conclusion = counts.Blocker > untargeted || roleConclusion === '打回' ? '打回' : counts.Major || untargeted || roleConclusion === '有条件通过' ? '有条件通过' : '通过'
      const updated = [row.cells[0], conclusion, counts.Blocker, counts.Major, counts.Minor, ...row.cells.slice(5)]
      dimensionTable.lines[dimensionTable.lines.indexOf(row.line, dimensionTable.start)] = `| ${updated.join(' | ')} |`
    }
  }
  // 开放 Major 仍须经过条件处理；清除一条撤销记录不能替代重签。
  body = dimensionTable.lines.join('\n')
  const replaceSection = (matches, contents) => {
    const part = section(body, matches)
    if (part.start !== -1) part.lines.splice(part.start + 1, part.end - part.start - 1, '', ...contents, '')
    else {
      const approval = part.lines.findIndex(line => /^##\s.*人工确认/.test(line))
      part.lines.splice(approval < 0 ? part.lines.length : approval, 0, ...contents, '')
    }
    body = part.lines.join('\n')
  }
  const reasons = []
  if (waiting.length) reasons.push(`待执行专项：${waiting.join('、')}`)
  if (totals.Blocker > totals.untargeted) reasons.push('仍有开放 Blocker')
  if (totals.Major || totals.untargeted) reasons.push('开放 Major 待条件处理')
  if (pendingRows(body).length) reasons.push('仍有待完成的撤销')
  if (returned.length) reasons.push('仍有维度打回')
  replaceSection(h => h === '门禁裁决', [
    `**\`${BLOCKED}\`**。开放 Blocker：${totals.Blocker}；Major：${totals.Major}；Minor：${totals.Minor}。${reasons.length ? `${reasons.join('；')}。` : ''}`,
    ...(returned.length ? ['', ...returned] : []),
  ])
  if (section(body, h => h === '业务影响地图').start !== -1) {
    replaceSection(h => h === '业务影响地图', [
      '| 业务功能 | Blocker 数 | Major 数 | Minor 数 | 主要风险 |', '|---|---|---|---|---|',
      ...[...impacts].map(([feature, row]) => `| ${feature.replaceAll('|', '\\|')} | ${row.Blocker} | ${row.Major} | ${row.Minor} | ${row.ids.join('、')} |`),
    ])
  }
  const risksTitle = '已确认风险详细清单'
  const riskTable = ['| ID | 严重级别 | 影响业务功能 | 位置 | 涉及代码模块 | 一句话白话 | 触发场景 | 不修的后果 | 建议修复 | 闭环状态 |', '|---|---|---|---|---|---|---|---|---|---|', ...risks]
  replaceSection(h => h === risksTitle, [...(section(body, h => h === risksTitle).start === -1 ? [`## ${risksTitle}`, ''] : []), ...riskTable])
  return body
}

// 旧报告用引用块保存具名的接受或驳回，不含新式决定标识。
const LEGACY_HANDLING = /^>\s*\*\*(risk accepted|驳回)\*\*[:：]\s*([A-Z]+-\d+)[ \t]*\n((?:^>[^\n]*\n?)*)/gm

const completeFinding = row => row?.cells.length === 10 && row.cells.slice(0, 9).every(Boolean) &&
  (SEVERITIES.has(row.cells[1]) || row.cells[1] === 'Minor')

/** 兼容同一报告逐条迁移，只读取尚无新式处理记录的旧具名决定。 */
function legacyHandling(report, data, id) {
  if (!report || data.ledger.byId.has(id) || [...data.history.values()].some(record => record.id === id)) return null
  const matches = [...report.matchAll(LEGACY_HANDLING)]
    .filter(match => match[2] === id)
  if (matches.length !== 1) return null
  const [quote, action, , body] = matches[0]
  const status = action === '驳回' ? 'false-positive' : 'risk-accepted'
  const named = action === '驳回' ? /驳回人[:：]\s*\S[^\n]*日期[:：]\s*\d{4}-\d{2}-\d{2}/ : /接受人[:：]\s*\S[^\n]*日期[:：]\s*\d{4}-\d{2}-\d{2}/
  const row = data.findings.byId.get(id)
  if (!named.test(body) || (row && row.cells[9] !== status)) return null
  const historicalRow = completeFinding(row) ? row : null
  return { status, quote: quote.trimEnd(), historicalRow, row: historicalRow && SEVERITIES.has(row.cells[1]) ? row : null }
}

const legacyReportRound = report => /^# [^\n]*?\b(R\d+)\b/m.exec(report)?.[1]

/**
 * 旧具名决定所在二级处理节写明的轮次，是逐条可核对的原决定来源，不受一级标题后来改写的影响。
 * 返回该轮次；节标题列出多个轮次时返回 false（不可核对）；没有这类节标题时返回 null。
 */
function headingRound(report, id) {
  const found = [...report.matchAll(LEGACY_HANDLING)].filter(match => match[2] === id)
  if (found.length !== 1) return false
  let fence = null
  let heading = ''
  for (const line of report.slice(0, found[0].index).split('\n')) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) { if (marker?.[0] === fence[0] && marker.length >= fence.length) fence = null; continue }
    if (marker) { fence = marker; continue }
    if (/^#{1,2}\s/.test(line)) heading = line
  }
  // 只认处理节，避免把「上轮闭环验证（R3）」这类节标题当作决定轮次。
  if (!/^##\s/.test(heading) || !/接受|驳回|误报|处理/.test(heading)) return null
  const rounds = new Set(heading.match(/\bR\d+\b/g) ?? [])
  return rounds.size === 1 ? [...rounds][0] : rounds.size ? false : null
}

/**
 * 首次迁移前（无台账、无新式决定、无原标识）为每条旧具名决定生成原标识。
 * 来源依次为所在处理节写明的轮次、首轮报告；不能核对的决定不写，也不借用其他决定的轮次。
 * 已迁移的报告返回 null，此后只沿用已写入的标识。
 */
function migratedOrigins(report, data) {
  if (!report || data.ledger.part.start !== -1 || data.history.size || data.legacyOrigins.size) return null
  const origins = new Map()
  for (const id of new Set(Array.from(report.matchAll(LEGACY_HANDLING), match => match[2]))) {
    if (!legacyHandling(report, data, id)) continue
    const heading = headingRound(report, id)
    const round = heading === null ? (legacyReportRound(report) === 'R1' ? 'R1' : null) : heading
    if (round) origins.set(id, `${round}:${id}:1`)
  }
  return origins
}

/** 把原标识写在处理记录的前导区（第一条新式决定之前）；没有该节时新建。 */
function withOrigins(report, origins) {
  const lines = [...origins.values()].map(decision => `- 旧决定标识：${decision}`)
  if (!lines.length) return report
  const records = section(report, h => h === '处理记录')
  if (records.start === -1) return `${report.trimEnd()}\n\n## 处理记录\n\n${lines.join('\n')}\n`
  records.lines.splice(records.start + 1, 0, '', ...lines)
  return records.lines.join('\n')
}

function legacyDecision(report, data, id, decision, started) {
  if (!decision.endsWith(':1')) return null
  const legacy = legacyHandling(report, data, id)
  if (!legacy || legacy.historicalRow?.cells[1] === 'Minor') return null
  const bound = data.legacyOrigins.get(id)
  if (bound) return bound === decision ? legacy : null
  // 已混合新旧格式时，不用当前报告轮次为旧决定补号。中断后可沿用已绑定的待完成记录。
  if (started) return legacy
  requireThat(data.ledger.part.start === -1 && !data.history.size, `缺少可核对的旧决定原轮次：${id}`)
  // 处理节写明的轮次优先于一级标题；两者都没有时沿用原规则，不拒绝无轮次的旧报告。
  const heading = headingRound(report, id)
  if (heading === false) return null
  const round = heading ?? legacyReportRound(report)
  return !round || round === decision.split(':')[0] ? legacy : null
}

function restoreLegacy(reportBefore, data, legacy, { id, decision, actor, reason, date }) {
  const { part, byId } = data.findings
  const original = legacy.row.cells.slice(0, 9).concat('open')
  part.lines[part.lines.indexOf(legacy.row.line, part.start)] = `| ${original.join(' | ')} |`
  const first = decision.split(':')[0]
  const ledgerRow = (key, grade) => `| ${key} | ${grade} | ${first} | open | | |`
  let report = part.lines.join('\n').trimEnd()
  if (data.ledger.part.start === -1) {
    // 旧开放项沿用首次迁移的规则；其他已处理项不在这次撤销中推定决定标识或轮次。
    const open = [...byId.values()].filter(item => SEVERITIES.has(item.cells[1]) && (!item.cells[9] || item.cells[9] === 'open'))
    report += `\n\n## ${LEDGER}\n\n| ID | 严重级别 | 首次轮次 | 状态 | 处理轮次 | 处理依据 |\n|---|---|---|---|---|---|\n` +
      [ledgerRow(id, original[1]), ...open.map(item => ledgerRow(...item.cells.slice(0, 2)))].join('\n')
  } else {
    const ledger = section(report, h => h === LEDGER)
    let last = ledger.end - 1
    while (last > ledger.start && !/^\s*\|.*\|\s*$/.test(ledger.lines[last])) last--
    requireThat(last > ledger.start, '台账缺少表格')
    ledger.lines.splice(last + 1, 0, ledgerRow(id, original[1]))
    report = ledger.lines.join('\n')
  }
  const record = `### ${id} · ${decision}\n\n- 处理方式：${legacy.status}\n\n${legacy.quote}\n\n| ${original.join(' | ')} |\n\n- 撤销人：${actor}\n- 撤销原因：${reason}\n- 撤销日期：${date}`
  // 首次迁移时为其余旧决定按各自来源写原标识，不论处理记录节是否已存在。
  const origins = new Map([...(migratedOrigins(reportBefore, data) ?? [])].filter(([key]) => key !== id))
  const records = section(report, h => h === '处理记录')
  if (records.start === -1) {
    const preface = [...origins.values()].map(key => `- 旧决定标识：${key}\n`).join('')
    return `${report.trimEnd()}\n\n## 处理记录\n\n${preface ? `${preface}\n` : ''}${record}\n`
  }
  const updated = section(withOrigins(report, origins), h => h === '处理记录')
  updated.lines.splice(updated.end, 0, '', record, '')
  return updated.lines.join('\n')
}

function withdraw(root, request, recovery = false) {
  const { role, id, decision, actor, reason, date } = request
  requireThat(ROLES.includes(role) && ID.test(id) && DECISION.test(decision) && decision.split(':')[1] === id, '撤销的维度、ID 或原决定不匹配')
  const body = text(root, SUMMARY)
  const file = rolePath(role)
  const report = text(root, file)
  requireThat(body && report, '缺少评审汇总或维度报告')
  const pending = pendingRows(body)
  const matches = row => same(row, [id, decision, role])
  const started = pending.some(row => matches(row.cells))
  const before = roleData(report)
  const original = before.history.get(decision)
  const ledger = before.ledger.byId.get(id)
  const legacy = !ledger && !recovery ? legacyDecision(report, before, id, decision, started) : null
  requireThat(ledger || legacy, `台账或可核对的旧处理记录缺少 ${id}`)
  if (recovery) {
    roleList(request.roles)
    const restored = before.findings.byId.get(id)?.cells
    requireThat(started && original?.withdrawalComplete && original.original && ledger.cells[3] === 'open' &&
      restored?.[9] === 'open' && ledger.cells[1] === restored[1] &&
      same(restored.slice(0, 9), original.original.cells.slice(0, 9)) &&
      conditionRows(body).filter(row => row.finding === id).every(row => row.status === '待处理' && !row.location), `撤销恢复依据不符：${id} ${decision}`)
    requireThat(request.roles.includes(role), '无法按全部纳入维度重算')
    const remaining = setPending(blockedSummary(body), rows => rows.filter(row => !matches(row)))
    let summary = recoverySummary(root, remaining, request.roles)
    const scope = reviewScope(summary)
    const state = readManagedState(root)
    let commit
    if (scope) {
      scope.reports[role] = hash(root, file)
      summary = summary.replace(/^<!-- opsx-review:.* -->$/m, () => `<!-- opsx-review:${JSON.stringify(scope)} -->`)
      if (state) {
        const prior = state.technicalReview
        const findings = prior.findings.map(item => item.id === id ? { ...item, status: 'open' } : item)
        if (!findings.some(item => item.id === id)) findings.push({ id, role, severity: restored[1],
          goalRelation: /^\[([^\]]+)\]/.exec(restored[7])?.[1], actionCategory: null, status: 'open' })
        const counts = ['Blocker', 'Major', 'Minor'].map(level => findings.filter(item => item.status === 'open' &&
          item.severity === level && item.goalRelation?.startsWith('目标 ')).length)
        commit = prepareOpsxState(root, { ...state, technicalReview: { ...prior, findings, counts,
          verdict: BLOCKED, digest: digestText(unsignedReview(summary)) } })
      }
    }
    atomic(root, SUMMARY, summary)
    if (commit) commit((target, body) => atomic(dirname(target), basename(target), body))
    return { verdict: BLOCKED, recovered: id }
  }
  requireThat(started || legacy || (HANDLED.has(ledger.cells[3]) && ledger.cells[5] === decision && !original?.withdrawn), '原决定已变化或不属于当前处理')
  requireThat(!legacy || !pending.some(row => row.cells[0] === id && !matches(row.cells)), '该 finding 已在撤销另一项决定')
  requireThat([actor, reason, date].every(value => typeof value === 'string' && value.trim() && !/[\r\n]/.test(value)), '缺少撤销人、原因或日期')
  if (!started) {
    // 原批准只留作历史。清空发生在撤销，不让后续发布沿用已经失效的批准。
    const lines = blockedSummary(body).split('\n')
    const oldApproval = lines.filter(line => /^[-*>\s]*Technical Review Approved:/.test(line)).pop()
    if (oldApproval && oldApproval.trim() !== 'Technical Review Approved: __________') {
      const index = lines.lastIndexOf(oldApproval)
      lines.splice(index, 1, `旧批准（仅供追溯）：${oldApproval.trim()}`, 'Technical Review Approved: __________')
    }
    const next = setPending(resetConditions(lines.join('\n'), id), rows => [...rows, [id, decision, role]])
    atomic(root, SUMMARY, next)
  }
  if (legacy) {
    requireThat(legacy.row, `缺少完整原发现：${id} ${decision}，保留待完成撤销`)
    atomic(root, file, restoreLegacy(report, before, legacy, request))
    return { verdict: BLOCKED, pending: id }
  }
  requireThat(original?.original, `缺少完整原发现：${id} ${decision}，保留待完成撤销`)
  if (!original.withdrawn) {
    const found = section(report, h => h === 'Findings')
    requireThat(found.start !== -1, `缺少 Findings：${id}`)
    const row = original.original.cells.slice(0, 9).concat('open')
    const after = report.replace(ledger.line, `| ${[id, row[1], ledger.cells[2], 'open', '', ''].join(' | ')} |`)
    const parts = section(after, h => h === 'Findings')
    let lastRow = parts.end - 1
    while (lastRow > parts.start && !/^\s*\|.*\|\s*$/.test(parts.lines[lastRow])) lastRow--
    requireThat(lastRow > parts.start, 'Findings 缺少表格')
    parts.lines.splice(lastRow + 1, 0, `| ${row.join(' | ')} |`)
    const record = section(parts.lines.join('\n'), h => h === '处理记录')
    const index = record.lines.indexOf(`### ${id} · ${decision}`, record.start + 1)
    requireThat(index > record.start && index < record.end, '原决定没有对应的处理记录')
    let end = index + 1
    while (end < record.end && !/^###\s/.test(record.lines[end])) end++
    while (end > index + 1 && !record.lines[end - 1].trim()) end--
    record.lines.splice(end, 0, '', `- 撤销人：${actor}`, `- 撤销原因：${reason}`, `- 撤销日期：${date}`, '')
    const next = record.lines.join('\n')
    atomic(root, file, next)
  }
  return { verdict: BLOCKED, pending: id }
}

const approvalLine = body => body?.split('\n').filter(line => /^[-*>\s]*Technical Review Approved:/.test(line)).pop()
function signed(body) {
  const key = 'Technical Review Approved:'
  const last = approvalLine(body)
  const value = last?.slice(last.lastIndexOf(key) + key.length).split('签署人')[0].replace(/\s/g, '')
  return Boolean(value && !/^[_＿]+$|^(?:__|＿＿)|<签名>|＜签名＞/.test(value))
}
function currentHandling(root, row, candidates = {}) {
  const input = row.location?.match(/^review\/([a-z]+)\.md(?::[1-9]\d*)?$/)
  if (!input || !ROLES.includes(input[1]) || row.role !== input[1] || !ID.test(row.finding)) return null
  const report = roleData(candidates[input[1]] ?? text(root, rolePath(input[1])))
  const ledger = report.ledger.byId.get(row.finding)
  const latest = [...report.history].filter(([, record]) => record.id === row.finding).pop()
  if (!latest || latest[1].withdrawn || !latest[1].original || ledger?.cells[3] !== row.status || ledger.cells[5] !== latest[0]) return null
  if (!latest[1].block.split('\n').some(line => line.trim() === `- 处理方式：${row.status}`)) return null
  return { path: rolePath(input[1]), decision: latest[0], hash: digest(latest[1].block) }
}
function conditionPlanningChanged(root, row, reviewed) {
  const ref = /^(.*\.md):[1-9]\d*$/.exec(row.location)
  if (ref && !Object.prototype.hasOwnProperty.call(reviewed.planning, ref[1])) return true
  if (ref && ref[1] !== 'tasks.md') return reviewed.planning[ref[1]] !== hash(root, ref[1])
  return reviewed.taskContent !== taskContent(text(root, 'tasks.md'))
}
function writtenConditionText(root, row, checked = false) {
  if (!row.location) return null
  const ref = /^((?:proposal|design|tasks)\.md|specs\/[A-Za-z0-9._-]+\/spec\.md):([1-9]\d*)$/.exec(row.location)
  if (ref && !ref[1].split('/').includes('..')) {
    const line = text(root, ref[1])?.split('\n')[Number(ref[2]) - 1]
    return line?.trim() || null
  }
  const task = /^(?:任务\s*)?([A-Za-z0-9][A-Za-z0-9._-]*)(?:\s|$)/.exec(row.location)?.[1]
  const tasks = text(root, 'tasks.md')?.split('\n') ?? []
  const landing = task && tasks.find(line => {
    const match = /^- \[([ x])\] ([A-Za-z0-9][A-Za-z0-9._-]*)(?:\s|$)/.exec(line)
    return match?.[2] === task && (!checked || match[1] === 'x')
  })
  return landing?.replace(/^- \[x\]/, '- [ ]') ?? null
}
const writtenCondition = (root, row, checked) => Boolean(writtenConditionText(root, row, checked))
function checkReviewed(root, body, { skipSigned = false } = {}) {
  requireThat(reportCommitted(unsignedReview(body), readManagedState(root)?.technicalReview), '技术评审发布未提交，请重放同一发布请求')
  requireThat(!pendingRows(body).length, '有待完成的撤销：' + pendingRows(body).map(row => row.cells[0]).join('、'))
  requireThat(verdict(body) === READY || (verdict(body) === null && /READY_FOR_HUMAN_APPROVAL/.test(section(body, h => h === '门禁裁决').body)), '技术评审裁决不允许进入下一阶段')
  if (!skipSigned) requireThat(signed(body), '缺少有效人工签字')
}
function checkConditionAdmission(root, body, candidates) {
  const list = conditionSection(body)
  const rows = conditionRows(body)
  requireThat(rows.length || !list.body.trim() || /^无(?:[。.]|$)/u.test(list.body.trim()), '评审条件清单不可核对；先完成条件处理')
  const seen = new Set()
  for (const row of rows) {
    const hasWording = row.id && !seen.has(row.id) && row.wording?.trim() && ROLES.includes(row.role)
    requireThat(hasWording && conditionResolved(root, row, candidates), `未闭环的评审条件 ${row.id} 待处理或无可核对的落点；先完成条件处理，再用 /opsx:update 写入`)
    seen.add(row.id)
  }
}
function conditionResolved(root, row, candidates) {
  return row.legacy ? legacyCondition(root, row) : ID.test(row.finding) &&
    (row.status === '已写入' && writtenCondition(root, row) || HANDLED.has(row.status) && currentHandling(root, row, candidates))
}
function legacyReviewRound(summary) {
  // 定稿轮可能早于当前输入；只用汇总开头明确记载的本轮轮次。
  const preamble = unfencedBody(summary).split(/^##[ \t]+/m, 1)[0]
  const rounds = new Set([
    ...[...preamble.matchAll(/^# [^\n]*?(?:[（(：:]\s*)R([1-9]\d*)(?=[）)，,\s]|$)/gm)].map(match => Number(match[1])),
    ...[...preamble.matchAll(/^[-*> \t]*(?:评审)?轮次[:：][ \t]*R([1-9]\d*)\b/gm)].map(match => Number(match[1])),
  ])
  const [round] = rounds
  return rounds.size === 1 && Number.isSafeInteger(round) ? round : null
}
const calendarDate = value => {
  const [year, month, day] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? '')?.slice(1).map(Number) ?? []
  const date = new Date(Date.UTC(year, month - 1, day))
  return year !== undefined && date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}
function legacyReviewDate(summary, round) {
  // 只取首部与本轮轮次同写的标题日期或日期字段；缺失、无效或有冲突时不推断先后。
  const preamble = unfencedBody(summary).split(/^##[ \t]+/m, 1)[0]
  const dates = [
    ...[...preamble.matchAll(/^# [^\n]*?[（(]\s*R([1-9]\d*)\s*[，,]\s*([^）)\s]+)\s*[）)]/gm)].filter(match => Number(match[1]) === round).map(match => match[2]),
    ...[...preamble.matchAll(/^[-*> \t]*(?:评审日期|日期)[:：][ \t]*([^\s。；，,]*)/gm)].map(match => match[1]),
  ]
  const unique = new Set(dates)
  const [date] = unique
  return unique.size === 1 && calendarDate(date) ? date : null
}

function planCheck(path, { preSign = false } = {}) {
  const { path: root } = active(path)
  const summaryBytes = contents(root, SUMMARY)
  const result = { command: 'plan-check', applicable: summaryBytes !== null, verdict: 'PASS', issues: [], changedFiles: [], rowsToConfirm: [] }
  if (summaryBytes === null) return result
  const summary = summaryBytes.toString('utf8')
  try {
    const fact = preReview(root)
    requireThat(fact.decision !== 'invalid' && !fact.needsReview && !fact.pendingRoles?.length, fact.reason)
    // 代码块延伸到文件末尾时无法确定正式记录的范围，不把读不到的登记当作没有登记。
    const fences = {}
    for (const _ of unfencedIndices(summary.split('\n'), fences));
    requireThat(!fences.open, '评审汇总有未结束的代码块，无法确认正式记录范围')
    checkReviewed(root, summary, { skipSigned: preSign })
    if ((preSign || fact.managed) && (/^定稿轮：R\d+\s*$/m.test(summary) || conditionSection(summary).start !== -1)) {
      checkConditionAdmission(root, summary)
    }
    const input = planSections(section(summary, h => h.endsWith('评审输入版本')).body).top
    const record = readPlanVersion(input, '评审输入版本')
    const base = planNumber(input, '登记基线序号', '评审输入版本')
    const current = { files: new Map(), tasks: null }
    const planning = Object.fromEntries([...PLAN_FILES, ...specPaths(root)].map(file => {
      const bytes = contents(root, file)
      if (file === 'tasks.md') current.tasks = taskContent(bytes?.toString('utf8') ?? null)
      return [file, bytes === null ? null : digest(bytes)]
    }))
    current.files = new Map(Object.entries(planning).filter(([, sha]) => sha !== null))
    if (base !== null) result.inputs = { summary: digest(summaryBytes), planning }
    const managed = readManagedState(root)
    if (managed) {
      result.changedFiles = planDifferences(record, current)
      const now = { planning, taskContent: current.tasks }
      const chain = base === null ? null : planningChain(summary, managed)
      requireThat(chain ? chain.version === planningVersion(now) : !result.changedFiles.length,
        '规划已修改，请先运行 opsx diff-check')
      const pending = (chain?.rows ?? managed.planningUpdates ?? []).filter(row => row.status === 'pending-approval')
      if (!preSign && !pending.length) checkManagedApproval(managed, summary, fact, now, chain)
      if (pending.length) {
        result.rowsToConfirm = pending.map(row => [String(row.sequence), row.date, row.round, row.files.join('、'), row.condition ?? '—', PLANNING_TIERS[row.tier], row.basis ?? row.status])
        result.verdict = 'NEED_CONFIRM'
        process.exitCode = 1
      }
      return result
    }
    const { top, verified } = planSections(section(summary, h => h === '定稿与签字后修改').body)
    const { rows, last } = planRegistrations(top)
    requireThat(!base || rows.some(row => Number(row[0]) === base), `登记基线序号 ${base} 没有对应登记行`)
    const round = base === null ? legacyReviewRound(summary) : null
    const reviewDate = round === null ? null : legacyReviewDate(summary, round)
    const selected = rows.filter(row => {
      if (base !== null) return Number(row[0]) > base
      const registeredRound = /^R([1-9]\d*)$/.exec(row[2])
      const number = Number(registeredRound?.[1])
      if (round === null || !Number.isSafeInteger(number)) return false
      return number > round || (number === round && reviewDate !== null && calendarDate(row[1]) && row[1] > reviewDate)
    })
    const designChanges = selected.filter(row => row[5] === '方案变更')
    requireThat(!designChanges.length, `方案变更登记：${designChanges.map(row => `#${row[0]}`).join('、')}；请重走受影响维度`)
    result.changedFiles = planDifferences(record, current)
    if (!result.changedFiles.length) return result
    requireThat(base !== null, '规划已修改，但缺少登记基线序号')
    requireThat(verified && selected.length, '规划已修改，但缺少已核对版本或评审输入后的登记')
    const checked = verifiedPlan(verified, last)
    requireThat(!planDifferences(checked, current).length, '当前规划与已核对版本不一致')
    result.verdict = 'NEED_CONFIRM'
    result.rowsToConfirm = selected
  } catch (error) {
    result.verdict = BLOCKED
    result.issues.push(error.message)
  }
  if (result.verdict !== 'PASS') process.exitCode = 1
  return result
}

const readManagedState = readOpsxState

/** 所有准入入口共用终端凭据与已核验版本；待批准不等于已经批准。 */
function checkManagedApproval(state, summary, decision, current, chain) {
  const approval = state.approval
  requireThat(approval?.method === 'tty' && typeof approval.approver === 'string' && approval.approver.trim() &&
    typeof approval.approvedAt === 'string' && approval.approvedAt.trim() && approval.planningHashes &&
    typeof approval.planningHashes === 'object' && !Array.isArray(approval.planningHashes),
    '.opsx/state.json 缺少有效的终端签署记录（approval），禁止仅凭 Markdown 签字行放行')
  if (decision.decision === 'required') requireThat(approval.previous === decision.previous, '当前判定未经批准')
  const receipt = reviewReceipt(summary)
  requireThat(!receipt || receipt === approval.reviewReceipt, '当前评审版本未由负责人批准')
  const updates = state.planningUpdates ?? []
  requireThat(!updates.some(row => row.status === 'pending-approval'), '规划版本待重新批准，请由负责人运行 opsx approve')
  let baseline = { planning: approval.planningHashes, taskContent: approval.taskContentHash }
  if (updates.length && (receipt || updates.some(row => row.status === 'auto-verified'))) {
    const registered = chain ?? planningChain(summary, state)
    requireThat(receipt && registered.version === planningVersion(current), '当前规划版本与登记不符')
    baseline = verifiedBaseline(registered, approval)
    if (registered.rows.some(row => row.status === 'auto-verified')) {
      requireThat(Number.isFinite(Date.parse(approval.approvedAt)) && HASH.test(approval.taskContentHash) &&
        matchesApproval(summary, approval), '自动核验缺少原批准依据')
    }
  }
  const diffs = changedPlanning(baseline, current)
  requireThat(!diffs.length, `规划版本待重新批准（${diffs.join('、')}），请由负责人运行 opsx approve`)
  return approval
}

/**
 * 核对受管变更（存在 `.opsx/state.json` 或 `.openspec.yaml` 含 `opsx_managed: true`）的批准状态。
 * 供 `verify-approval` 子命令、`checkAdmission`、`archiveChange`、hook 与 `implementation-gate.mjs` 共用。
 */
function verifyApproval(path) {
  const root = basename(dirname(path)) === 'archive' ? identity(path).path : active(path).path
  const decision = preReview(root)
  const summary = text(root, SUMMARY)
  const state = decision.decision === 'invalid' ? null : readManagedState(root)
  const reviewDec = evaluateReviewDecisions(root, decision, text(root, 'tasks.md') ?? '', state)
  const result = { command: 'verify-approval', managed: decision.managed, gateEnabled: summary !== null }
  try {
    requireThat(reviewDec.valid, `评审跳过决定损坏：${reviewDec.error}`)
    if (summary === null && decision.decision === 'required' && reviewDec.stages.technical.skipEffective) {
      requireThat(!reviewDec.stages.technical.hasExistingFacts, '已有技术评审事实，不能按跳过放行')
      return { ...result, ok: true, exempt: false, skipped: ['technical'] }
    }
    requireThat(decision.decision !== 'invalid' && !decision.needsReview && !decision.pendingRoles?.length, decision.reason)
    if (summary === null) return { ...result, ok: true, exempt: decision.decision === 'exempt' }
    checkReviewed(root, summary)
    if (decision.decision === 'required' || /^定稿轮：R\d+\s*$/m.test(summary)) checkConditionAdmission(root, summary)
    if (!decision.managed) return { ...result, ok: true }
    const approval = checkManagedApproval(state, summary, decision, planningSnapshot(root))
    return { command: 'verify-approval', ok: true, managed: true, gateEnabled: true, approver: approval.approver }
  } catch (error) {
    process.exitCode = 1
    return { ...result, ok: false, reason: error.message }
  }
}

function checkAdmission(root) {
  const check = verifyApproval(root)
  requireThat(check.ok, check.reason)
  return { admitted: true }
}
function sameAdmission(before, now) {
  if (!before) return false
  if (same(before, now)) return true
  return before.taskContent !== null && before.taskContent === now.taskContent &&
    same({ ...before, planning: { ...before.planning, 'tasks.md': now.planning['tasks.md'] } }, now)
}

function gateFacts(root, repo) {
  requireThat(typeof repo === 'string' && repo.length, '须明确指定实现仓')
  try {
    const result = JSON.parse(execFileSync(process.execPath, [GATE, 'facts', root, '--repo', repo], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))
    // 活跃规划已在保护内按目录实例核对；这里仅验证所选实现仓的指纹。
    requireThat(FINGERPRINT.test(result.verification?.expectedFingerprint ?? ''), '缺少所选实现仓指纹')
    return result
  } catch (error) {
    throw new Error(`无法核对验证范围或实现指纹：${error.stderr?.trim() || error.message}`)
  }
}
function legacyCondition(root, row, checked = false) {
  return ['', '待实现', '待修改', '已写入', '已闭环'].includes(row.status ?? '') && writtenCondition(root, row, checked)
}
function evaluatedConditions(root) {
  const summary = text(root, SUMMARY)
  const finalized = /^定稿轮：R\d+\s*$/m.test(summary ?? '')
  const seen = new Set()
  return conditionRows(summary).map(row => {
    requireThat(row.id && !seen.has(row.id), '条件 ID 缺失或重复')
    seen.add(row.id)
    const status = row.status ?? ''
    const handling = HANDLED.has(status) ? currentHandling(root, row) : null
    // 无定稿轮的旧五列表按已完成的落点判断；新版仍须核对来源和状态。
    const current = Boolean(row.legacy ? ROLES.includes(row.role) && row.wording?.trim() &&
        (finalized ? legacyCondition(root, row, true) : writtenCondition(root, row, true))
      : ID.test(row.finding) && ROLES.includes(row.role) && row.wording?.trim() &&
        (HANDLED.has(status) ? handling : status === '已写入' && writtenCondition(root, row, true)))
    return { id: row.id, role: row.role ?? '', finding: row.finding ?? '', wording: row.wording ?? '',
      location: row.location ?? '', status, handling, current }
  })
}
const conditionKey = 'Review-Conditions-SHA256'
const conditionDigest = conditions => digest(JSON.stringify(conditions))
function validateConditionResults(conditions, results, pass) {
  const byId = new Map()
  for (const item of results ?? []) {
    requireThat(typeof item.id === 'string' && typeof item.closed === 'boolean' && !byId.has(item.id), 'verify 条件结果不可核对')
    byId.set(item.id, item)
  }
  requireThat(byId.size === conditions.length, 'verify 条件结果不完整')
  for (const condition of conditions) {
    const item = byId.get(condition.id)
    requireThat(item && (!item.closed || condition.current) && (!condition.handling || same(item.handling, condition.handling)), `verify 条件依据不匹配：${condition.id}`)
    requireThat(!pass || item.closed, `verify 报告仍有开放条件：${condition.id}`)
  }
}
function publishVerify(root, request, replay) {
  const { report, fingerprint } = request
  const facts = gateFacts(root, request.repo)
  const expected = facts.verification.expectedFingerprint
  requireThat(typeof report === 'string', 'verify 报告必须为文本')
  const fields = readVerifyFields(report)
  requireThat(FINGERPRINT.test(fingerprint) && expected === fingerprint && fields.fingerprint === fingerprint, '实现指纹与 verify 核对版本不匹配')
  requireThat(fields.verdict && /^\d+$/.test(fields.countValue ?? '') && Number.isSafeInteger(fields.criticalCount) &&
    (fields.verdict !== 'PASS' || fields.criticalCount === 0), 'verify 报告结论字段或计数无效')
  requireThat(!report.includes(conditionKey), 'verify 报告的条件依据字段由写入入口生成')
  requireThat(!reportContainsDecisionDigestKey(report), 'verify 报告的决定依据字段由写入入口生成')
  const preNow = preReview(root)
  const managedState = preNow.decision === 'invalid' ? null : readManagedState(root)
  const reviewDec = evaluateReviewDecisions(root, preNow, text(root, 'tasks.md') ?? '', managedState)
  requireThat(reviewDec.valid, `评审跳过决定损坏：${reviewDec.error}`)
  const conditions = evaluatedConditions(root)
  validateConditionResults(conditions, request.conditions, fields.verdict === 'PASS')
  if (request.statePatch && fields.verdict === 'PASS') requireThat(!facts.archive.evidence.issues.length, '写入前切片证据已过期或不完整')
  const conditionHash = conditionDigest(conditions)
  const decisionsLine = reviewDec.effectiveDigest ? `- ${REVIEW_DECISIONS_KEY}: ${reviewDec.effectiveDigest}\n` : ''
  const body = `${report.trimEnd()}\n\n- ${conditionKey}: ${conditionHash}\n${decisionsLine}`
  requireThat(!replay || text(root, VERIFY) === body, '验证报告版本已变化，拒绝旧候选')
  const commit = publicationState(root, request, 'verification', digestText(body), {
    verdict: fields.verdict,
    criticalCount: fields.criticalCount,
    fingerprint,
    conditionHash,
    ...(reviewDec.effectiveDigest ? { decisionsHash: reviewDec.effectiveDigest } : {}),
  })
  atomic(root, VERIFY, body)
  if (request.statePatch && readManagedState(root)) publicationFault('before-state-commit')
  commit()
  return { published: true }
}
function directory(path) {
  try { mkdirSync(path) } catch (error) { if (error.code !== 'EEXIST') throw error }
  identity(path)
}
function archiveTarget(root, raw) {
  const parent = join(dirname(root), 'archive')
  requireThat(typeof raw === 'string' && basename(dirname(resolve(raw))) === 'archive' && realpathSync(dirname(dirname(resolve(raw)))) === dirname(root) &&
    /^\d{4}-\d{2}-\d{2}-/.test(basename(raw)) && basename(raw).slice(11) === basename(root), '归档目标必须是当前变更对应的归档路径')
  directory(parent)
  const target = join(parent, basename(raw))
  try { lstatSync(target); throw new Error('归档目标已存在') } catch (error) { if (error.code !== 'ENOENT') throw error }
  return target
}
function deltaHashes(root) {
  return Object.fromEntries(specPaths(root).map(file => [file, hash(root, file)]))
}
function validateSync(root, sync) {
  requireThat(sync && ['sync', 'skip', 'not-needed'].includes(sync.choice), '缺本次同步选择')
  if (sync.choice === 'skip') requireThat(typeof sync.reason === 'string' && sync.reason.trim(), '跳过同步需要理由')
  if (sync.choice !== 'sync') return { choice: sync.choice, reason: sync.reason ?? '', state: sync.choice }
  requireThat(same(sync.delta, deltaHashes(root)), '已确认的增量规格版本已变化')
  validateFiles(sync.files)
  requireThat(Object.keys(sync.files).every(file => hasOwn(sync.delta, `specs/${file}`)), '同步目标不属于本次增量规格')
  return { choice: 'sync', state: 'pending', delta: sync.delta, files: sync.files }
}
function validateFiles(files) {
  requireThat(files && typeof files === 'object' && !Array.isArray(files) && Object.keys(files).length, '没有可核对的主规格修改')
  for (const [file, item] of Object.entries(files)) {
    requireThat(SPEC_FILE.test(file) && item && (item.before === null || HASH.test(item.before)) && typeof item.content === 'string' &&
      HASH.test(item.target) && digest(item.content) === item.target, `主规格版本或候选正文不可核对：${file}`)
  }
}
function writeSyncRecord(root, sync) {
  atomic(root, SYNC, '# 归档主规格同步\n\n' + `- 状态：${sync.state}\n\n` + '```json\n' + JSON.stringify(sync, null, 2) + '\n```\n')
}
const BACKLOG_MANIFEST_REL = join('evidence', 'attachments', 'backlog-manifest.json')
const BACKLOG_TIMEOUT_MS = 60 * 1000
const BACKLOG_ALL_DIMS = ['business', 'architecture', 'concurrency', 'performance', 'database', 'security', 'standards', 'spec-fidelity']

/** 仅提取本次归档涉及的报告 LF 摘要、有效决定与问题标识（过滤代码围栏并按台账终态与最新记录取数，不含正文也不授予权限）。 */
function buildBacklogManifest(root, targetArchiveDir) {
  const reportDigests = {}
  const items = []
  const seenKeys = new Set()
  for (const dim of BACKLOG_ALL_DIMS) {
    const rel = `review/${dim}.md`
    const body = text(root, rel)
    if (body === null) continue
    const normalized = body.replace(/\r\n?/g, '\n')
    reportDigests[rel] = digestText(normalized)
    const isQuality = dim === 'standards' || dim === 'spec-fidelity'
    const ledgerBody = unfencedBody(section(normalized, h => h === LEDGER).body)
    const recordBody = unfencedBody(section(normalized, h => h === '处理记录').body)
    if (isQuality) {
      const ledgerRiskAccepted = new Set()
      for (const row of tableRows(ledgerBody)) {
        const [id, , , status = ''] = row.cells
        if (ID.test(id) && status.trim().toLowerCase() === 'risk-accepted') ledgerRiskAccepted.add(id)
      }
      const latestById = new Map()
      for (const row of tableRows(recordBody)) {
        const [id, action = '', , , reason = ''] = row.cells
        if (ID.test(id)) latestById.set(id, { action: action.trim().toLowerCase(), reason })
      }
      for (const id of ledgerRiskAccepted) {
        const latest = latestById.get(id)
        if (!latest || latest.action !== 'risk-accepted') continue
        if (!/\[opsx-track:v1\s+\{"track":true\b/.test(latest.reason)) continue
        const itemKey = `${targetArchiveDir}/${dim}-${id}`
        if (seenKeys.has(itemKey)) continue
        seenKeys.add(itemKey)
        items.push({ itemKey, dimension: dim, id, reviewStatus: 'risk-accepted' })
      }
    } else {
      const latestById = new Map()
      let curId = null
      for (const line of recordBody.split('\n')) {
        const h = /^###\s+([A-Z]+-\d+)\s*·\s*(\S+)\s*$/.exec(line.trim())
        if (h) {
          curId = h[1]
          latestById.set(curId, { action: '', tracked: false })
          continue
        }
        if (!curId) continue
        const cur = latestById.get(curId)
        const act = /^- 处理方式[：:]\s*(.*)$/.exec(line.trim())
        if (act) cur.action = act[1].trim().toLowerCase()
        if (/\[opsx-track:v1\s+\{"track":true\b/.test(line)) cur.tracked = true
      }
      for (const row of tableRows(ledgerBody)) {
        const [id, , , status = ''] = row.cells
        const st = status.trim().toLowerCase()
        if (!ID.test(id)) continue
        const latest = latestById.get(id)
        if (latest && /撤销/.test(latest.action)) continue
        const isDeferred = st === 'deferred' && (!latest || !latest.action || latest.action === 'deferred')
        const isTrackedRisk = st === 'risk-accepted' && latest?.action === 'risk-accepted' && latest.tracked
        if (!isDeferred && !isTrackedRisk) continue
        const itemKey = `${targetArchiveDir}/${dim}-${id}`
        if (seenKeys.has(itemKey)) continue
        seenKeys.add(itemKey)
        items.push({ itemKey, dimension: dim, id, reviewStatus: st })
      }
    }
  }
  const prop = text(root, 'proposal.md') || ''
  const hasRepairSource = /^## 来源遗留问题\s*$/m.test(prop) && /^- Repair-ID[：:]\s*\S+/m.test(prop)
  if (items.length === 0 && !hasRepairSource) return null
  return {
    manifestVersion: 1,
    targetArchiveDir,
    hasRepairSource,
    items,
    reports: reportDigests,
    createdAt: new Date().toISOString(),
  }
}

/** 逐级校验目录边界写入 evidence/attachments/backlog-manifest.json，不递归建目录，失败只返 warning 不阻断归档。 */
function tryWriteBacklogManifest(root, targetArchiveDir) {
  const createdDirs = []
  let createdFile = false
  try {
    const manifest = buildBacklogManifest(root, targetArchiveDir)
    if (!manifest) return { createdFile: false, createdDirs: [], warning: null }
    const rootReal = realpathSync(root)
    let cur = rootReal
    for (const seg of ['evidence', 'attachments']) {
      const next = join(cur, seg)
      if (!existsSync(next)) {
        mkdirSync(next, { mode: 0o755 })
        createdDirs.push(next)
      }
      const st = lstatSync(next)
      if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`路径不是普通目录：${seg}`)
      const nextReal = realpathSync(next)
      const rel = relative(rootReal, nextReal)
      if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error(`路径越出变更目录：${seg}`)
      cur = nextReal
    }
    const targetFile = join(cur, 'backlog-manifest.json')
    if (existsSync(targetFile)) {
      const fst = lstatSync(targetFile)
      if (fst.isSymbolicLink() || !fst.isFile()) throw new Error('backlog-manifest.json 不是普通文件')
    }
    atomic(cur, 'backlog-manifest.json', `${JSON.stringify(manifest, null, 2)}\n`)
    createdFile = true
    return { createdFile, createdDirs, warning: null }
  } catch (error) {
    cleanupManifest(root, createdFile, createdDirs)
    return { createdFile: false, createdDirs: [], warning: `来源清单写入失败（不阻断归档）：${error.message}` }
  }
}

function cleanupManifest(root, createdFile, createdDirs) {
  if (createdFile) {
    try { unlinkSync(join(root, BACKLOG_MANIFEST_REL)) } catch { /* ignore */ }
  }
  for (let i = createdDirs.length - 1; i >= 0; i--) {
    try {
      const dir = createdDirs[i]
      if (existsSync(dir) && readdirSync(dir).length === 0) rmdirSync(dir)
    } catch { /* ignore */ }
  }
}

/** 释放归档锁后以带超时子进程动态调用同级 openspec-backlog/scripts/backlog.mjs（禁止顶层静态 import）。 */
function invokeBacklogRegisterAfterUnlock(archivedPath, manifestWarning) {
  const warnings = manifestWarning ? [manifestWarning] : []
  try {
    const selfReal = realpathSync(fileURLToPath(import.meta.url))
    const backlogScript = join(dirname(selfReal), '..', '..', 'openspec-backlog', 'scripts', 'backlog.mjs')
    if (!existsSync(backlogScript)) {
      return { skipped: true, skipReason: 'module-missing', registered: [], existing: [], failed: [], pendingChecks: [], warnings: [...warnings, '未安装 openspec-backlog 模块，已跳过自动登记'] }
    }
    const st = lstatSync(backlogScript)
    if (st.isSymbolicLink() || !st.isFile()) {
      return { skipped: true, skipReason: 'invalid-module', registered: [], existing: [], failed: [], pendingChecks: [], warnings: [...warnings, 'openspec-backlog 脚本不是普通文件，已跳过自动登记'] }
    }
    // 从归档目标 <planningRoot>/openspec/changes/archive/<dir> 上推目标规划库根 planningRoot
    const planningRoot = dirname(dirname(dirname(dirname(resolve(archivedPath)))))
    const res = spawnSync(process.execPath, [backlogScript, 'register', '--archive', archivedPath, '--root', planningRoot, '--source-mode', 'auto', '--json'], {
      encoding: 'utf8',
      timeout: BACKLOG_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, OPENSPEC_TELEMETRY: '0' },
    })
    if (res.error) {
      return { skipped: true, skipReason: 'exec-error', registered: [], existing: [], failed: [], pendingChecks: [], warnings: [...warnings, `归档后登记执行异常：${res.error.message}`] }
    }
    if (res.status !== 0) {
      const detail = (res.stderr || res.stdout || `退出码 ${res.status}`).trim()
      return { skipped: false, skipReason: null, registered: [], existing: [], failed: [{ itemKey: basename(archivedPath), error: detail }], pendingChecks: [], warnings: [...warnings, `归档后登记返回非零退出码：${detail}`] }
    }
    const parsed = JSON.parse(res.stdout)
    if (warnings.length) parsed.warnings = [...warnings, ...(parsed.warnings || [])]
    return parsed
  } catch (error) {
    return { skipped: true, skipReason: 'exec-error', registered: [], existing: [], failed: [], pendingChecks: [], warnings: [...warnings, `归档后登记执行或解析失败：${error.message}`] }
  }
}

function archiveChange(root, request, moved) {
  const summary = text(root, SUMMARY)
  checkAdmission(root)
  requireThat(![...idRows(summary, '已确认风险详细清单').byId.values()].some(isOpenGoalBlocker), '技术评审仍有开放 Blocker')
  // 旧汇总没有范围表时保留原核对口径；当前汇总只核对本轮纳入的报告。
  const { included } = reviewDimensions(summary)
  for (const role of included ?? ROLES) {
    const report = text(root, rolePath(role))
    if (included) requireThat(report !== null, `缺少本轮维度报告：${role}`)
    if ([...roleData(report).findings.byId.values()].some(isOpenGoalBlocker)) {
      requireThat(false, `${role} 仍有开放 Blocker`)
    }
  }
  const report = text(root, VERIFY)
  const facts = gateFacts(root, request.repo)
  if (request.legacyVerification !== undefined) {
    // 旧变更（verification.md 规则之前创建）带用户「验证已通过」的原话时免去 verify 报告核对；其他核对不变（exempt-legacy-change-verification design D4）。
    requireThat(typeof request.legacyVerification === 'string' && request.legacyVerification.trim(), '旧变更的验证确认必须写出用户原话')
    requireThat(report === null && facts.verification.predatesVerifyRule === true, '只有 2026-10-23 之前创建并且没有 verification.md 的变更可以免去 verify 报告核对')
  } else {
    requireThat(facts.verification.fingerprint, 'verify 报告指纹缺失或无法读取；重跑 verify 和归档前置校验')
    requireThat(facts.verification.current === true, '实现指纹与 verify 报告不匹配；重跑 verify 和归档前置校验')
    requireThat(facts.verification.legacy || (facts.verification.verdict === 'PASS' && facts.verification.criticalCount === 0), 'verify 报告未通过')
  }
  const conditions = evaluatedConditions(root)
  requireThat(conditions.every(row => row.current), '当前评审条件未闭环：' + conditions.filter(row => !row.current).map(row => row.id).join('、'))
  const saved = new RegExp(`^- ${conditionKey}: ([0-9a-f]{64})$`, 'm').exec(report)?.[1]
  requireThat((!conditions.length && !saved) || saved === conditionDigest(conditions), '当前评审条件或处理记录与 verify 报告不匹配；重跑 verify')
  requireThat(facts.archive?.ok === true, `归档门禁未通过：${(facts.archive?.blockers || []).join('；') || '请重新核对归档前提'}`)
  const target = archiveTarget(root, request.target)
  const sync = validateSync(root, request.sync)
  // 普通归档移动前校验并清理活跃目录中强杀崩溃残留的非符号链接 archive-exception.json（遇符号链接/目录报错中止）
  safeUnlinkRegularFile(root, ARCHIVE_EXCEPTION_FILE)
  if (sync.choice !== 'not-needed' || contents(root, SYNC) !== null) writeSyncRecord(root, sync)
  // 严格推迟到 archiveTarget/validateSync/writeSyncRecord 全通过后紧邻 renameSync 前写入来源清单
  const manifestState = tryWriteBacklogManifest(root, basename(target))
  try {
    renameSync(root, target)
  } catch (error) {
    cleanupManifest(root, manifestState.createdFile, manifestState.createdDirs)
    throw error
  }
  moved(target)
  return { archived: target, sync: sync.state, _manifestWarning: manifestState.warning }
}
function archived(path) {
  const parent = realpathSync(dirname(path))
  requireThat(basename(parent) === 'archive' && basename(dirname(parent)) === 'changes' && basename(dirname(dirname(parent))) === 'openspec' &&
    /^\d{4}-\d{2}-\d{2}-.+$/.test(basename(path)), '续办只接受已归档变更目录')
  return identity(join(parent, basename(path))).path
}
function syncRecord(root) {
  const body = text(root, SYNC)
  const match = /\n```json\n([\s\S]+?)\n```\n?$/.exec(body ?? '')
  requireThat(match, '没有可核对的归档同步记录')
  const record = JSON.parse(match[1])
  requireThat(record.choice === 'sync' && ['pending', 'synced'].includes(record.state), '本次归档没有同步授权')
  return validateSync(root, record)
}
function writeMain(mainRoot, files) {
  validateFiles(files)
  const conflicts = Object.entries(files).filter(([path, item]) => ![item.before, item.target].includes(hash(mainRoot, path))).map(([path]) => path)
  requireThat(!conflicts.length, '主规格版本已变化，须重新确认：' + conflicts.join('、'))
  for (const [path, item] of Object.entries(files)) {
    const now = hash(mainRoot, path)
    if (now === item.target) continue
    requireThat(now === item.before, `主规格写入前版本已变化：${path}`)
    directory(dirname(join(mainRoot, path)))
    atomic(mainRoot, path, item.content)
    requireThat(hash(mainRoot, path) === item.target, `主规格写入结果不可核对：${path}`)
  }
  requireThat(Object.entries(files).every(([path, item]) => hash(mainRoot, path) === item.target), '主规格尚未全部达到目标版本')
}
function syncMain(path, verb, request) {
  let root
  if (verb === 'resume-sync') root = archived(path)
  else root = active(path).path
  if (verb === 'resume-sync') {
    try { lstatSync(join(root, LOCK)); throw new Error('归档写入保护尚未释放，保留待补同步') } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  const changes = dirname(verb === 'resume-sync' ? dirname(root) : root)
  const mainRoot = join(dirname(changes), 'specs')
  directory(mainRoot)
  return underLock(mainRoot, MAIN_LOCK, () => {
    if (verb === 'sync') {
      requireThat(same(request.delta, deltaHashes(root)), '已确认的增量规格版本已变化')
      requireThat(request.files && Object.keys(request.files).every(file => hasOwn(request.delta ?? {}, `specs/${file}`)), '主规格不属于本次增量规格')
      writeMain(mainRoot, request.files)
      return { sync: 'synced' }
    }
    let record = syncRecord(root)
    if (request.replacement) {
      requireThat(request.expectedRecord === hash(root, SYNC), '归档同步记录版本已变化，须重新确认')
      const updated = validateSync(root, request.replacement)
      requireThat(updated.choice === 'sync', '续办须有同步确认')
      requireThat(Object.entries(updated.files).every(([file, item]) => [item.before, item.target].includes(hash(mainRoot, file))), '重新确认的主规格版本已变化')
      writeSyncRecord(root, updated)
      record = updated
    }
    writeMain(mainRoot, record.files)
    writeSyncRecord(root, { ...record, state: 'synced' })
    return { sync: 'synced' }
  })
}

function main() {
  const [verb, raw, extra] = process.argv.slice(2)
  const commands = ['snapshot', 'publication-context', 'planning-mirror', 'planning-landing', 'plan-check', 'verify-approval', 'publish', 'withdraw', 'recover', 'admit', 'verify', 'archive', 'sync', 'resume-sync']
  requireThat(raw && commands.includes(verb), `用法：node review-write.mjs <${commands.join('|')}> <changeRoot>（写入请求由 stdin 传入 JSON）`)
  const path = resolve(raw)
  if (verb === 'snapshot') return snapshot(path)
  if (verb === 'publication-context') {
    // 只认第三个参数恰为 --verify 的验证读取，其他调用保持原有输出与错误条件。
    if (process.argv.length === 5 && extra === '--verify') return { ...publicationContext(path), mvp: verifyPlanningFacts(active(path).path) }
    return publicationContext(path)
  }
  if (verb === 'plan-check') {
    const preSign = extra === '--pre-sign'
    requireThat(process.argv.length === 4 || (process.argv.length === 5 && preSign), '用法：node review-write.mjs plan-check <changeRoot> [--pre-sign]')
    return planCheck(path, { preSign })
  }
  if (verb === 'verify-approval') {
    requireThat(process.argv.length === 4, '用法：node review-write.mjs verify-approval <changeRoot>')
    return verifyApproval(path)
  }
  const stdinLimit = ['review-decision', 'archive-exception'].includes(verb) ? REQUEST_MAX_BYTES : PUBLISH_MAX_BYTES
  const request = JSON.parse(readStdinLimited(stdinLimit, `${verb} 请求`))
  if (verb === 'planning-mirror') {
    const root = active(path).path
    if (request.original !== undefined) {
      const summary = request.original
      if (request.named) requireThat(reviewReceipt(summary), '具名修复需要已提交的技术评审')
      requireThat(/^定稿轮：R[1-9]\d*[ \t]*$/m.test(summary), '技术评审尚未定稿，不能登记规划差异')
      checkReviewed(root, summary, { skipSigned: !request.approved })
      if (request.named) checkConditionAdmission(root, summary)
    }
    return planningMirror(root, request.updates, request.original)
  }
  if (verb === 'planning-landing') return planningLanding(active(path).path, request)
  if (verb === 'sync' || verb === 'resume-sync') return syncMain(path, verb, request)
  const { path: root } = active(path)
  const result = underLock(root, LOCK, moved => {
    const current = snapshot(path)
    requireThat(current.directory.path === root, '取得保护时规划目录链接已变化')
    const verifyReplay = verb === 'verify' && request.statePatch && request.expected?.reports &&
      same(current, { ...request.expected, reports: { ...request.expected.reports, [VERIFY]: current.reports[VERIFY] } })
    const replay = verb === 'publish' && request.statePatch && replayPublication(root, request, current)
    const versionsMatch = verb === 'admit' ? sameAdmission(request.expected, current) : same(current, request.expected) || verifyReplay || replay
    requireThat(versionsMatch, '活跃目录、规划或报告版本已变化，拒绝旧候选')
    if (verb === 'admit') return checkAdmission(root)
    if (verb === 'verify') return publishVerify(root, request, current.reports[VERIFY] !== request.expected.reports[VERIFY])
    if (verb === 'archive') return archiveChange(root, request, moved)
    if (verb === 'publish') return publish(root, request, replay)
    return withdraw(root, request, verb === 'recover')
  })
  if (verb === 'archive') {
    const { archived: archivedDir, sync, _manifestWarning } = result
    const backlog = invokeBacklogRegisterAfterUnlock(archivedDir, _manifestWarning)
    return { archived: archivedDir, sync, backlog }
  }
  return result
}

try {
  process.stdout.write(`${JSON.stringify(main())}\n`)
} catch (error) {
  process.stderr.write(`${error.message}\n`)
  process.exitCode = error instanceof OpsxStateError && ['publish', 'verify'].includes(process.argv[2]) ? 2 : 1
}
