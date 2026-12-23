/**
 * 提醒条件求值、遗漏对账（audit）、进度视图摘要（summary）与工作树/忽略二分判定。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, realpathSync } from 'node:fs'
import path from 'node:path'

import {
  inspectTasksInMarkdown,
  parseProposalSourceTable,
  parseVerificationBacklogChecks,
  readOpenspecCreated,
  scanAllArchives,
} from './parser.mjs'
import {
  isSafeChangeId,
  isValidCalendarDate,
  MAX_FILE_BYTES,
  readRegularFileLimited,
  sanitizeControlChars,
  walkSafeDir,
} from './security.mjs'
import { compareCodePoint, scanBacklogRecords } from './store.mjs'

export function localTodayDate() {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** 列出规划库当前活跃变更名（跳过 archive 与 . 开头项）。 */
export function listActiveChangeNames(planningRoot) {
  let changesDir
  try {
    changesDir = walkSafeDir(planningRoot, ['openspec', 'changes'], { create: false })
  } catch {
    return { activeNames: new Set(), readable: false }
  }
  if (!changesDir) return { activeNames: new Set(), readable: true }
  try {
    const names = new Set()
    for (const entry of readdirSync(changesDir, { withFileTypes: true })) {
      if (entry.name === 'archive' || entry.name.startsWith('.')) continue
      if (entry.isDirectory()) names.add(entry.name)
    }
    return { activeNames: names, readable: true }
  } catch {
    return { activeNames: new Set(), readable: false }
  }
}

/**
 * 评估单个原子提醒条件（date / change / business / none）。
 * 返回 { status: 'due' | 'not-due' | 'pending-check' | 'business' | 'none', reason }
 */
function evaluateAtomicReminder(cond, { today, activeNames, archiveDirs, decisionDate }) {
  if (!cond || cond.type === 'none') {
    return { status: 'none', reason: '未指定提醒条件' }
  }
  if (cond.type === 'date') {
    if (!isValidCalendarDate(cond.date)) {
      return { status: 'pending-check', reason: `无效日期条件：${sanitizeControlChars(cond.date, { singleLine: true })}` }
    }
    if (today >= cond.date) {
      return { status: 'due', reason: `已到提醒日期 ${cond.date}（当前 ${today}）` }
    }
    return { status: 'not-due', reason: `未到提醒日期 ${cond.date}（当前 ${today}）` }
  }
  if (cond.type === 'change') {
    const ch = cond.change
    if (!isSafeChangeId(ch)) {
      return { status: 'pending-check', reason: `前置变更名不合法：${sanitizeControlChars(ch, { singleLine: true })}` }
    }
    // 存在同名活跃变更时一律判未满足（不得匹配历史旧归档）
    if (activeNames.has(ch)) {
      return { status: 'not-due', reason: `前置变更 ${ch} 仍处于活跃状态` }
    }
    // 历史导入经用户明确指认既有归档实例时直接核对绑定实例
    if (cond.boundArchiveDir) {
      if (archiveDirs.includes(cond.boundArchiveDir)) {
        return { status: 'due', reason: `前置变更已按绑定归档 ${cond.boundArchiveDir} 完成` }
      }
      return { status: 'not-due', reason: `绑定的前置归档 ${cond.boundArchiveDir} 尚不存在` }
    }
    const matches = archiveDirs.filter(dir => dir.slice(11) === ch)
    if (matches.length === 0) {
      return { status: 'not-due', reason: `前置变更 ${ch} 尚未归档` }
    }
    if (matches.length > 1) {
      return {
        status: 'pending-check',
        reason: `前置变更 ${ch} 存在多个同名归档（${matches.join('、')}）且未绑定具体实例，需人工核对`,
      }
    }
    const [onlyArchive] = matches
    const archivedDate = onlyArchive.slice(0, 10)
    if (decisionDate && isValidCalendarDate(decisionDate) && archivedDate < decisionDate) {
      return {
        status: 'not-due',
        reason: `同名归档 ${onlyArchive} 早于来源决定日期 ${decisionDate}，未绑定既有归档前不判到期`,
      }
    }
    return { status: 'due', reason: `前置变更 ${ch} 已归档（${onlyArchive}）` }
  }
  if (cond.type === 'business') {
    return { status: 'business', reason: `业务场景条件：${sanitizeControlChars(cond.scenario || cond.raw, { singleLine: true })}` }
  }
  return { status: 'pending-check', reason: `无法识别的提醒条件类型：${cond.type}` }
}

/**
 * 评估记录的提醒状态（只对 pending / postponed 评估到期）。
 */
export function evaluateReminder(record, ctx) {
  if (!['pending', 'postponed'].includes(record.status)) {
    return { status: 'inactive', reason: `当前状态为 ${record.status}，不触发到期提醒` }
  }
  const reminder = record.reminder || { type: 'none', raw: '' }
  const evalCtx = { ...ctx, decisionDate: record.decision?.date || record.source?.archiveDate || '' }
  if (reminder.type !== 'composite') {
    return evaluateAtomicReminder(reminder, evalCtx)
  }
  // 组合条件：仅在算子明确（all / any）且全部子条件均可机判且无歧义时自动求值
  if (reminder.op !== 'all' && reminder.op !== 'any') {
    return {
      status: 'pending-check',
      reason: `多条件缺少明确组合算子（all/any），需人工核对原话：${sanitizeControlChars(reminder.raw, { singleLine: true })}`,
    }
  }
  const children = Array.isArray(reminder.conditions) ? reminder.conditions : []
  if (!children.length) {
    return { status: 'pending-check', reason: '组合条件为空，需人工核对' }
  }
  const results = children.map(child => evaluateAtomicReminder(child, evalCtx))
  if (results.some(r => r.status === 'business' || r.status === 'pending-check' || r.status === 'none')) {
    return {
      status: 'pending-check',
      reason: `多条件含人工判断或待核对子项，需人工核对原话：${sanitizeControlChars(reminder.raw, { singleLine: true })}`,
    }
  }
  if (reminder.op === 'all') {
    const allDue = results.every(r => r.status === 'due')
    return {
      status: allDue ? 'due' : 'not-due',
      reason: allDue
        ? `全部条件已满足：${results.map(r => r.reason).join('；')}`
        : `尚有条件未满足：${results.filter(r => r.status !== 'due').map(r => r.reason).join('；')}`,
    }
  }
  // op === 'any'
  const anyDue = results.some(r => r.status === 'due')
  return {
    status: anyDue ? 'due' : 'not-due',
    reason: anyDue
      ? `任一条件已满足：${results.filter(r => r.status === 'due').map(r => r.reason).join('；')}`
      : `所有条件均未满足：${results.map(r => r.reason).join('；')}`,
  }
}

/**
 * 工作树与忽略二分判定（以归档目标所在规划库根 planningRoot 为基准，禁用 shell: true 并以 -- 分隔路径）。
 */
export function detectWorktreeArchiveMode(planningRoot, archivedTargetPath) {
  const realRoot = realpathSync(planningRoot)
  let resolvedArchive = path.resolve(archivedTargetPath)
  try {
    const st = lstatSync(resolvedArchive)
    if (st.isSymbolicLink() || !st.isDirectory()) {
      return {
        isWorktree: false,
        ignored: false,
        failClosed: true,
        mainCheckoutRoot: null,
        warning: `归档目录不是普通目录：${archivedTargetPath}`,
      }
    }
    resolvedArchive = realpathSync(resolvedArchive)
  } catch (error) {
    return {
      isWorktree: false,
      ignored: false,
      failClosed: true,
      mainCheckoutRoot: null,
      warning: `无法核验归档目录：${error.message}`,
    }
  }
  const relArchive = path.relative(realRoot, resolvedArchive)
  if (!relArchive || relArchive.startsWith('..') || path.isAbsolute(relArchive)) {
    return {
      isWorktree: false,
      ignored: false,
      failClosed: true,
      mainCheckoutRoot: null,
      warning: `归档目录不在规划库根内：${archivedTargetPath}`,
    }
  }

  const gitRes = spawnSync('git', ['-C', realRoot, 'rev-parse', '--git-dir', '--git-common-dir'], {
    encoding: 'utf8',
    shell: false,
    timeout: 15000,
  })
  if (gitRes.error || gitRes.status !== 0) {
    // 非 git 仓库 → 直接登记到规划库根
    return { isWorktree: false, ignored: false, failClosed: false, mainCheckoutRoot: null, warning: null }
  }
  const lines = (gitRes.stdout || '').trim().split(/\r?\n/).filter(Boolean)
  if (lines.length < 2) {
    return { isWorktree: false, ignored: false, failClosed: false, mainCheckoutRoot: null, warning: null }
  }
  const resolveGitDir = p => {
    const abs = path.isAbsolute(p) ? p : path.resolve(realRoot, p)
    try { return realpathSync(abs) } catch { return abs }
  }
  const gitDir = resolveGitDir(lines[0])
  const commonDir = resolveGitDir(lines[1])
  if (gitDir === commonDir) {
    // 主检出而非工作树 → 直接登记
    return { isWorktree: false, ignored: false, failClosed: false, mainCheckoutRoot: null, warning: null }
  }

  const mainCheckoutRoot = path.dirname(commonDir)
  // 用 -- 分隔路径，禁用 shell: true；仅 0 判忽略、1 判未忽略、>=2 或执行异常失败关闭
  const ignoreRes = spawnSync('git', ['-C', realRoot, 'check-ignore', '-q', '--', relArchive], {
    encoding: 'utf8',
    shell: false,
    timeout: 15000,
  })
  if (ignoreRes.error || ignoreRes.status === null || ignoreRes.status >= 2) {
    const detail = ignoreRes.error?.message || (ignoreRes.stderr || '').trim() || `退出码 ${ignoreRes.status}`
    return {
      isWorktree: true,
      ignored: false,
      failClosed: true,
      mainCheckoutRoot,
      warning: `git check-ignore 检测异常（${detail}），按失败关闭跳过静默写入，请核对后使用恢复入口登记`,
    }
  }
  return {
    isWorktree: true,
    ignored: ignoreRes.status === 0,
    failClosed: false,
    mainCheckoutRoot,
    warning: null,
  }
}

/**
 * 核对当前规划库的遗漏登记、未核对修复结果与无法区分历史/新归档失败的待核对来源。
 */
export function auditBacklog(planningRoot, { onlyArchiveDir = null } = {}) {
  const { items: existingItems, warnings: storeWarnings, exists: backlogExists } = scanBacklogRecords(planningRoot)
  const recordByKey = new Map(existingItems.map(entry => [entry.itemKey, entry.record]))

  const { results: archiveResults, warnings: archiveWarnings, archiveDirs } = scanAllArchives(planningRoot, { onlyArchiveDir })
  const warnings = [...storeWarnings, ...archiveWarnings]
  const missingRegistrations = []
  const unreconciledRepairs = []
  const unclassifiedSources = []
  const conflicts = []

  for (const arch of archiveResults) {
    warnings.push(...arch.warnings)
    const { archiveDir, candidates, manifest } = arch
    const hasManifest = Boolean(manifest)
    const manifestIds = new Set(manifest?.items?.map(i => i.itemKey) || [])

    // 1. 核对遗漏登记：仅对有来源清单或新版规范标记的候选断言为「自动登记遗漏」；
    // 若既无来源清单也无新版标记（旧归档或来源清单写失败且无法区分历史与新归档），若存在记录则仅对已登记归档外的未选项不报遗漏，
    // 但若来源清单明确标明或存在新版标记而缺失记录，明确记入 missingRegistrations。
    const hasAnyNewMarker = candidates.some(c => c.isNewFormat)
    for (const c of candidates) {
      const existing = recordByKey.get(c.itemKey)
      if (existing) {
        if (existing.source.digest !== c.source.digest) {
          conflicts.push({
            itemKey: c.itemKey,
            archiveDir,
            reason: '已存在记录的来源决定摘要与归档原件不符，需人工核对',
            existingDigest: existing.source.digest,
            archiveDigest: c.source.digest,
          })
        }
        continue
      }
      if (hasManifest && (manifestIds.size === 0 || manifestIds.has(c.itemKey))) {
        missingRegistrations.push({
          itemKey: c.itemKey,
          archiveDir,
          dimension: c.source.dimension,
          id: c.source.id,
          source: 'manifest',
          candidate: c,
        })
      } else if (c.isNewFormat) {
        missingRegistrations.push({
          itemKey: c.itemKey,
          archiveDir,
          dimension: c.source.dimension,
          id: c.source.id,
          source: 'new-marker',
          candidate: c,
        })
      } else if (hasAnyNewMarker) {
        // 同次新归档中的技术 deferred（无跟踪标记后缀但归档本身有新版标记或来源清单）
        missingRegistrations.push({
          itemKey: c.itemKey,
          archiveDir,
          dimension: c.source.dimension,
          id: c.source.id,
          source: 'new-archive',
          candidate: c,
        })
      } else {
        // 既无来源清单也无新版标记：若该归档在清单中已有部分记录（例如用户历史导入 20 选 11），其余未选项不报漏登；
        // 若该归档一条未登，记为历史预览的待核对来源（不自动写入，不断言漏登）
        const anyFromSameArchive = existingItems.some(it => it.record.source.archiveDir === archiveDir)
        if (!anyFromSameArchive) {
          unclassifiedSources.push({
            itemKey: c.itemKey,
            archiveDir,
            dimension: c.source.dimension,
            id: c.source.id,
            reason: '缺少来源清单与新版标记，无法区分历史归档与新归档登记失败，请在 /opsx:backlog import 中核对',
          })
        }
      }
    }

    // 2. 核对未结算的修复归档：读取归档的 proposal.md 源问题表，检查是否仍有对应 fixing 记录指向此 repairId
    try {
      const propBuf = readRegularFileLimited(
        planningRoot,
        ['openspec', 'changes', 'archive', archiveDir, 'proposal.md'],
        MAX_FILE_BYTES,
      )
      if (propBuf) {
        const parsedProp = parseProposalSourceTable(propBuf.toString('utf8'))
        if (parsedProp?.repairId && parsedProp.items.size > 0) {
          const verBuf = readRegularFileLimited(
            planningRoot,
            ['openspec', 'changes', 'archive', archiveDir, 'verification.md'],
            MAX_FILE_BYTES,
          )
          const parsedVer = parseVerificationBacklogChecks(verBuf ? verBuf.toString('utf8') : '')
          for (const [itemKey] of parsedProp.items.entries()) {
            const rec = recordByKey.get(itemKey)
            if (!rec) continue
            if (rec.status === 'fixing' && rec.repair?.active?.repairId === parsedProp.repairId) {
              unreconciledRepairs.push({
                itemKey,
                repairArchiveDir: archiveDir,
                repairId: parsedProp.repairId,
                hasPassEvidence: parsedVer.verdict === 'PASS'
                  && parsedVer.criticalCount === 0
                  && Boolean(parsedVer.checks.get(itemKey)?.passed),
              })
            }
          }
        }
      }
    } catch (error) {
      warnings.push(`核对修复归档 ${archiveDir} 失败：${error.message}`)
    }
  }

  return {
    backlogExists,
    existingItems,
    archiveDirs,
    missingRegistrations,
    unreconciledRepairs,
    unclassifiedSources,
    conflicts,
    warnings,
  }
}

/**
 * 为进度视图与 /opsx:backlog 顶部摘要生成只读汇总。
 */
export function buildBacklogSummary(planningRoot, { today = localTodayDate() } = {}) {
  const audited = auditBacklog(planningRoot)
  const { activeNames, readable: activeReadable } = listActiveChangeNames(planningRoot)
  const warnings = [...audited.warnings]
  if (!activeReadable) warnings.push('无法读取活跃变更目录 openspec/changes/，前置变更提醒可能不完整')

  const counts = {
    total: audited.existingItems.length,
    pending: 0,
    postponed: 0,
    fixing: 0,
    solved: 0,
    stopped: 0,
    noCondition: 0,
  }
  const due = []
  const pendingChecks = []
  const businessConditions = []
  const fixingProgress = []

  const evalCtx = { today, activeNames, archiveDirs: audited.archiveDirs }

  for (const { itemKey, record } of audited.existingItems) {
    if (Object.prototype.hasOwnProperty.call(counts, record.status)) {
      counts[record.status]++
    }
    if (record.status === 'pending' || record.status === 'postponed') {
      const rem = evaluateReminder(record, evalCtx)
      if (rem.status === 'due') {
        due.push({
          itemKey,
          archiveDir: record.source.archiveDir,
          sourceChange: record.source.change,
          dimension: record.source.dimension,
          id: record.source.id,
          severity: record.problem.severity,
          status: record.status,
          reminder: record.reminder,
          reason: rem.reason,
          destination: record.decision?.destination || '未建',
        })
      } else if (rem.status === 'pending-check') {
        pendingChecks.push({
          itemKey,
          kind: 'reminder',
          reason: rem.reason,
          rawCondition: sanitizeControlChars(record.reminder?.raw || '', { singleLine: true }),
        })
      } else if (rem.status === 'business') {
        businessConditions.push({
          itemKey,
          archiveDir: record.source.archiveDir,
          sourceChange: record.source.change,
          dimension: record.source.dimension,
          id: record.source.id,
          status: record.status,
          scenario: sanitizeControlChars(record.reminder?.scenario || record.reminder?.raw || '', { singleLine: true }),
        })
      } else if (rem.status === 'none') {
        counts.noCondition++
      }
      if (record.repair?.pending) {
        pendingChecks.push({
          itemKey,
          kind: 'pending-reservation',
          reason: `存在未完成的修复预占（change=${record.repair.pending.proposedChange}, requestId=${record.repair.pending.requestId}），需续办或人工确认后释放`,
        })
      }
    } else if (record.status === 'fixing' && record.repair?.active) {
      const activeChange = record.repair.active.change
      const declaredTasks = record.repair.active.tasks || []
      fixingProgress.push({
        itemKey,
        change: activeChange,
        repairId: record.repair.active.repairId,
        tasks: declaredTasks,
      })
      // 检查承接变更是否已合法移除全部关联任务而清单仍为 fixing（D6 只读提示）
      if (activeChange && activeNames.has(activeChange)) {
        try {
          const propBuf = readRegularFileLimited(planningRoot, ['openspec', 'changes', activeChange, 'proposal.md'], MAX_FILE_BYTES)
          const parsedProp = propBuf ? parseProposalSourceTable(propBuf.toString('utf8')) : null
          const created = readOpenspecCreated(planningRoot, ['openspec', 'changes', activeChange, '.openspec.yaml'])
          const sameInstance = (!parsedProp?.repairId || parsedProp.repairId === record.repair.active.repairId)
            && (!record.repair.active.created || !created || created === record.repair.active.created)
          if (sameInstance && declaredTasks.length > 0) {
            const tasksBuf = readRegularFileLimited(planningRoot, ['openspec', 'changes', activeChange, 'tasks.md'], MAX_FILE_BYTES)
            if (tasksBuf) {
              const taskMap = inspectTasksInMarkdown(tasksBuf.toString('utf8'))
              const remaining = declaredTasks.filter(t => taskMap.has(t))
              if (remaining.length === 0) {
                pendingChecks.push({
                  itemKey,
                  kind: 'tasks-removed',
                  change: activeChange,
                  reason: `承接变更 ${activeChange} 中该问题的关联任务（${declaredTasks.join('、')}）已全部移除，请通过 /opsx:backlog 明确去向（延期、不再处理或回到待处理）`,
                })
              }
            }
          }
        } catch (error) {
          warnings.push(`检查承接变更 ${activeChange} 任务状态失败：${error.message}`)
        }
      }
    }
  }

  for (const conflict of audited.conflicts) {
    pendingChecks.push({
      itemKey: conflict.itemKey,
      kind: 'source-conflict',
      reason: conflict.reason,
    })
  }
  for (const unrec of audited.unreconciledRepairs) {
    pendingChecks.push({
      itemKey: unrec.itemKey,
      kind: 'unreconciled-repair',
      repairArchiveDir: unrec.repairArchiveDir,
      repairId: unrec.repairId,
      reason: `承接变更已归档（${unrec.repairArchiveDir}），该项结果尚未核对落盘，请运行恢复核对`,
    })
  }

  const missing = audited.missingRegistrations.map(m => ({
    itemKey: m.itemKey,
    archiveDir: m.archiveDir,
    dimension: m.dimension,
    id: m.id,
    source: m.source,
  }))

  // 若存在无法区分历史与新归档失败的来源，仅在待核对列表提示，不混入 missing 断言漏登
  const unclassifiedByArchive = new Map()
  for (const u of audited.unclassifiedSources) {
    unclassifiedByArchive.set(u.archiveDir, (unclassifiedByArchive.get(u.archiveDir) || 0) + 1)
  }
  for (const [archiveDir, cnt] of [...unclassifiedByArchive.entries()].sort((a, b) => compareCodePoint(a[0], b[0]))) {
    pendingChecks.push({
      itemKey: `${archiveDir}/*`,
      kind: 'unclassified-archive',
      archiveDir,
      count: cnt,
      reason: `归档 ${archiveDir} 含 ${cnt} 项历史或无标记决定，请通过 /opsx:backlog import 预览确认`,
    })
  }

  return {
    today,
    counts,
    due,
    pendingChecks,
    missing,
    businessConditions,
    fixingProgress,
    warnings,
  }
}
