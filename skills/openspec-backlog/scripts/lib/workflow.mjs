/**
 * 遗留问题清单的业务流程编排：
 * - previewImport / confirmImport（Slice 01）
 * - registerAfterArchive / recoverBacklog（Slice 02）
 * - listBacklog（Slice 01/03/04）
 * - suggestGroups / postponeItems / stopItems / reopenItems（Slice 04/05）
 * - reserveRepair / releasePendingRepair / commitRepair / renderProposalSourceTable（Slice 04）
 * - reconcileArchivedRepair（Slice 05）
 */
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  inspectTasksInMarkdown,
  parseProposalSourceTable,
  parseVerificationBacklogChecks,
  readOpenspecCreated,
  scanAllArchives,
  scanArchiveDirectory,
  validateReminder,
} from './parser.mjs'
import {
  auditBacklog,
  buildBacklogSummary,
  detectWorktreeArchiveMode,
  evaluateReminder,
  listActiveChangeNames,
  localTodayDate,
} from './reminder.mjs'
import {
  escapeProposalTableCell,
  isSafeChangeId,
  MAX_FILE_BYTES,
  parseItemKey,
  readRegularFileLimited,
  redactObjectStrings,
  redactSensitiveText,
  SAFE_ARCHIVE_DIR,
  sanitizeControlChars,
  walkSafeDir,
  wrapUntrustedText,
} from './security.mjs'
import {
  BacklogConflictError,
  compareCodePoint,
  readRecord,
  scanBacklogRecords,
  SCHEMA_VERSION,
  sha256,
  withItemLocks,
  writeRecordLocked,
} from './store.mjs'

const REVIEW_WRITE_BIN = fileURLToPath(new URL('../../../openspec-technical-review/scripts/review-write.mjs', import.meta.url))

function buildInitialRecord(candidate, { preExistingArchiveBinding = null } = {}) {
  const reminder = preExistingArchiveBinding && candidate.reminder?.type === 'change'
    ? { ...candidate.reminder, boundArchiveDir: preExistingArchiveBinding }
    : candidate.reminder
  return {
    schemaVersion: SCHEMA_VERSION,
    source: {
      change: candidate.source.change,
      archiveDir: candidate.source.archiveDir,
      archiveDate: candidate.source.archiveDate,
      dimension: candidate.source.dimension,
      id: candidate.source.id,
      decisionId: candidate.source.decisionId,
      reviewStatus: candidate.source.reviewStatus,
      relPath: candidate.source.relPath,
      line: candidate.source.line,
      fileDigest: candidate.source.fileDigest,
      digest: candidate.source.digest,
    },
    problem: { ...candidate.problem },
    decision: { ...candidate.decision },
    reminder: reminder || { type: 'none', raw: '' },
    status: 'pending',
    repair: {
      pending: null,
      active: null,
      history: [],
    },
    sensitiveRedacted: Boolean(candidate.sensitiveRedacted),
    sensitiveCategories: candidate.sensitiveCategories || [],
  }
}

/**
 * 历史预览（只读，不写文件）。
 */
export function previewImport(planningRoot, { onlyArchiveDir = null } = {}) {
  const { items: existingItems, warnings: storeWarnings } = scanBacklogRecords(planningRoot)
  const existingMap = new Map(existingItems.map(it => [it.itemKey, it.record]))
  const { results, warnings: scanWarnings } = scanAllArchives(planningRoot, { onlyArchiveDir })

  const candidates = []
  const excluded = []
  const ambiguous = []
  const warnings = [...storeWarnings, ...scanWarnings]

  for (const arch of results) {
    warnings.push(...arch.warnings)
    for (const c of arch.candidates) {
      const existing = existingMap.get(c.itemKey)
      let importStatus = 'new'
      let existingRevision = null
      let conflictReason = null
      if (existing) {
        existingRevision = existing.revision
        if (existing.source.digest === c.source.digest) {
          importStatus = 'existing'
        } else {
          importStatus = 'conflict'
          conflictReason = '同归档同维度同号已存在记录，但来源决定摘要不一致'
        }
      }
      const destWarning = c.decision?.destination && c.decision.destination !== '未建'
        ? (isSafeChangeId(c.decision.destination)
          ? `原技术评审延期记录指定去向「${c.decision.destination}」，请先核对是否已有承接变更`
          : `原技术评审延期记录去向文本不合规（仅作展示，不作变更路径）：${c.decision.destination}`)
        : null
      candidates.push({
        ...c,
        importStatus,
        existingRevision,
        conflictReason,
        destinationWarning: destWarning,
        untrustedPreview: wrapUntrustedText(`${c.problem.summary} | 决定理由：${c.decision.reason}`),
      })
    }
    excluded.push(...arch.excluded)
    ambiguous.push(...arch.ambiguous)
  }

  candidates.sort((a, b) => compareCodePoint(a.itemKey, b.itemKey))
  return {
    root: planningRoot,
    candidates,
    excluded,
    ambiguous,
    warnings,
    summary: {
      totalCandidates: candidates.length,
      newCount: candidates.filter(c => c.importStatus === 'new').length,
      existingCount: candidates.filter(c => c.importStatus === 'existing').length,
      conflictCount: candidates.filter(c => c.importStatus === 'conflict').length,
      excludedCount: excluded.length,
      ambiguousCount: ambiguous.length,
    },
  }
}

/**
 * 确认历史导入（绑定 itemKey + sourceDigest + expectedRevision，按项持锁写入）。
 */
export function confirmImport(planningRoot, request) {
  if (!request || typeof request !== 'object') {
    throw new BacklogConflictError('导入请求必须是 JSON 对象', 'INVALID_REQUEST')
  }
  const { confirm = [], requestId, actor = 'user', preExistingArchiveBindings = {} } = request
  if (!Array.isArray(confirm)) {
    throw new BacklogConflictError('confirm 必须为数组', 'INVALID_REQUEST')
  }
  if (confirm.length === 0) {
    return { written: [], existing: [], conflicts: [], skipped: [] }
  }
  if (!requestId || typeof requestId !== 'string' || !requestId.trim()) {
    throw new BacklogConflictError('导入必须提供非空 requestId', 'INVALID_REQUEST')
  }

  // 先校验所有 itemKey 合法性（拦截越界路径）
  const parsedEntries = confirm.map(entry => {
    const parsed = parseItemKey(entry.itemKey)
    return { ...entry, parsed, itemKey: parsed.canonicalKey }
  })

  // 扫描当前归档，重新核对每个确认项的来源摘要
  const neededArchives = [...new Set(parsedEntries.map(e => e.parsed.archiveDir))]
  const candidateMap = new Map()
  for (const archDir of neededArchives) {
    const arch = scanArchiveDirectory(planningRoot, archDir)
    for (const c of arch.candidates) candidateMap.set(c.itemKey, c)
  }

  const diffs = []
  for (const entry of parsedEntries) {
    const cand = candidateMap.get(entry.itemKey)
    if (!cand) {
      diffs.push(`${entry.itemKey}：归档中已不存在该有效候选决定`)
      continue
    }
    if (entry.sourceDigest !== cand.source.digest) {
      diffs.push(`${entry.itemKey}：来源决定摘要已变化（确认 ${entry.sourceDigest} ≠ 当前 ${cand.source.digest}）`)
    }
  }
  if (diffs.length) {
    throw new BacklogConflictError(`预览后来源决定已变化，拒绝沿用旧确认：${diffs.join('；')}`, 'SOURCE_CHANGED', { diffs })
  }

  const written = []
  const existing = []
  const conflicts = []

  const payloadHash = sha256({
    mode: request.mode || 'selected',
    actor,
    items: parsedEntries.map(e => ({ itemKey: e.itemKey, sourceDigest: e.sourceDigest })).sort((a, b) => compareCodePoint(a.itemKey, b.itemKey)),
  })

  withItemLocks(planningRoot, parsedEntries.map(e => e.parsed), 'import', () => {
    for (const entry of parsedEntries) {
      const cand = candidateMap.get(entry.itemKey)
      const current = readRecord(planningRoot, entry.parsed)
      if (current) {
        // 先检查是否同 requestId 重放/冲突
        const sameReq = current.history.find(h => h.requestId === requestId)
        if (sameReq) {
          if (sameReq.payloadHash === payloadHash && sameReq.action === 'import') {
            existing.push({ itemKey: entry.itemKey, revision: current.revision, idempotentReplay: true })
            continue
          }
          throw new BacklogConflictError(`requestId 重复但载荷冲突：${entry.itemKey}`, 'REQUEST_ID_CONFLICT')
        }
        if (current.source.digest !== cand.source.digest) {
          conflicts.push({ itemKey: entry.itemKey, reason: '已存在同键记录但来源摘要不符' })
          continue
        }
        existing.push({ itemKey: entry.itemKey, revision: current.revision, idempotentReplay: false })
        continue
      }
      const binding = preExistingArchiveBindings[entry.itemKey] || null
      if (binding && !SAFE_ARCHIVE_DIR.test(binding)) {
        throw new BacklogConflictError(`无效的既有归档绑定：${binding}`, 'INVALID_REQUEST')
      }
      const res = writeRecordLocked(planningRoot, entry.parsed, {
        expectedRevision: entry.expectedRevision ?? null,
        requestId,
        action: 'import',
        payloadHash,
        actor,
        basis: `历史导入确认（${cand.source.relPath}:${cand.source.line}）`,
        mutate: () => buildInitialRecord(cand, { preExistingArchiveBinding: binding }),
      })
      written.push({ itemKey: entry.itemKey, revision: res.record.revision })
    }
  })

  return { written, existing, conflicts }
}

/**
 * 读取切片新鲜证据文件的元数据（仅取切片号、结论、指纹与相对路径，绝不拷贝原始测试命令与绝对路径）。
 */
function readSliceEvidenceMeta(planningRoot, archiveDir, relEvidencePath) {
  if (!relEvidencePath || relEvidencePath.includes('..') || path.isAbsolute(relEvidencePath) || relEvidencePath.includes('\\')) {
    return { ok: false, reason: `非法的相对证据路径：${relEvidencePath}` }
  }
  const segs = relEvidencePath.split('/').filter(Boolean)
  if (segs[0] !== 'evidence' || segs.length !== 2 || !/^slice-[A-Za-z0-9._-]+\.md$/.test(segs[1])) {
    return { ok: false, reason: `切片证据路径必须为 evidence/slice-<id>.md：${relEvidencePath}` }
  }
  let buf
  try {
    buf = readRegularFileLimited(planningRoot, ['openspec', 'changes', 'archive', archiveDir, ...segs], MAX_FILE_BYTES)
  } catch (error) {
    return { ok: false, reason: `读取切片证据失败：${error.message}` }
  }
  if (!buf) return { ok: false, reason: `缺少切片证据文件：${relEvidencePath}` }
  const text = buf.toString('utf8')
  const sliceId = /^- Slice:\s*(\S+)\s*$/m.exec(text)?.[1] ?? null
  const result = /^- Result:\s*(PASS|PASS_WITH_BASELINE|FAIL)\s*$/m.exec(text)?.[1] ?? null
  const fingerprint = /^- Fingerprint:\s*(git-tree:[0-9a-f]{40,64})\s*$/m.exec(text)?.[1] ?? null
  if (!sliceId || !result || !fingerprint) {
    return { ok: false, reason: `切片证据缺少必需字段（Slice/Result/Fingerprint）：${relEvidencePath}` }
  }
  return {
    ok: true,
    meta: {
      sliceId,
      result,
      fingerprint,
      relPath: `openspec/changes/archive/${archiveDir}/${segs.join('/')}`,
    },
  }
}

/**
 * 对单次已归档的修复承接变更逐项核对结算（D6）：
 * - 只结算仍处于 fixing 且 active.repairId 匹配的关联项，绝不覆写已提前转态为 postponed/stopped 的项
 * - 核实承接归档、repairId、验证 PASS & Critical-Count 0、复合定位键 backlogChecks、已勾选任务、切片证据指纹与报告版本一致才转 solved
 * - 缺证据则回退 pending 并记录缺口
 */
export function reconcileArchivedRepair(planningRoot, archiveDir, { requestId = null, actor = 'archive-reconcile' } = {}) {
  const reconciled = { solved: [], reverted: [], preserved: [], staleSkipped: [], failed: [], warnings: [] }
  if (!SAFE_ARCHIVE_DIR.test(archiveDir)) return reconciled

  let propBuf
  try {
    propBuf = readRegularFileLimited(planningRoot, ['openspec', 'changes', 'archive', archiveDir, 'proposal.md'], MAX_FILE_BYTES)
  } catch (error) {
    reconciled.warnings.push(`读取归档提案失败（${archiveDir}）：${error.message}`)
    return reconciled
  }
  if (!propBuf) return reconciled
  const parsedProp = parseProposalSourceTable(propBuf.toString('utf8'))
  if (!parsedProp?.repairId || parsedProp.items.size === 0) return reconciled

  const repairId = parsedProp.repairId
  const changeName = archiveDir.slice(11)
  const created = readOpenspecCreated(planningRoot, ['openspec', 'changes', 'archive', archiveDir, '.openspec.yaml'])

  // 读取 tasks.md 与 verification.md
  let tasksMap = new Map()
  try {
    const tasksBuf = readRegularFileLimited(planningRoot, ['openspec', 'changes', 'archive', archiveDir, 'tasks.md'], MAX_FILE_BYTES)
    if (tasksBuf) tasksMap = inspectTasksInMarkdown(tasksBuf.toString('utf8'))
  } catch (error) {
    reconciled.warnings.push(`读取归档 tasks.md 失败：${error.message}`)
  }

  let verifyInfo = { verdict: null, criticalCount: null, fingerprint: null, checks: new Map() }
  let verifyDigest = null
  try {
    const verBuf = readRegularFileLimited(planningRoot, ['openspec', 'changes', 'archive', archiveDir, 'verification.md'], MAX_FILE_BYTES)
    if (verBuf) {
      verifyDigest = sha256(verBuf)
      verifyInfo = parseVerificationBacklogChecks(verBuf.toString('utf8'))
    }
  } catch (error) {
    reconciled.warnings.push(`读取归档 verification.md 失败：${error.message}`)
  }

  const reqId = requestId || `reconcile:${archiveDir}:${repairId}`
  const itemKeys = [...parsedProp.items.keys()].sort(compareCodePoint)

  for (const itemKey of itemKeys) {
    try {
      withItemLocks(planningRoot, [itemKey], 'reconcile', () => {
        const current = readRecord(planningRoot, itemKey)
        if (!current) {
          reconciled.warnings.push(`归档 ${archiveDir} 引用的问题 ${itemKey} 在清单中不存在，已跳过`)
          return
        }
        // 已提前转为已延期、不再处理或已解决的项绝不覆写！
        if (current.status !== 'fixing') {
          reconciled.preserved.push({ itemKey, status: current.status, reason: `当前状态已为 ${current.status}，保留原决定不覆写` })
          return
        }
        // 强校验 repairId 匹配（防止旧归档滞后恢复覆盖同名新承接）
        if (current.repair?.active?.repairId !== repairId) {
          reconciled.staleSkipped.push({
            itemKey,
            expectedRepairId: current.repair?.active?.repairId ?? null,
            archivedRepairId: repairId,
            reason: '承接实例 repairId 不匹配，标记旧承接失效并跳过',
          })
          return
        }

        // 逐项核实解决条件
        const check = verifyInfo.checks.get(itemKey)
        let gapReason = null
        let evidenceMeta = null

        if (!verifyDigest || verifyInfo.verdict !== 'PASS' || verifyInfo.criticalCount !== 0 || !verifyInfo.fingerprint) {
          gapReason = '承接变更缺少正式 PASS 且 Critical-Count 为 0 的验证报告'
        } else if (!check) {
          gapReason = '验证报告缺少该问题完整复合定位键的逐项核对记录'
        } else if (!check.passed) {
          gapReason = '验证报告中该问题核对未通过'
        } else {
          const taskEntry = check.taskId ? tasksMap.get(check.taskId) : null
          if (!taskEntry || !taskEntry.checked) {
            gapReason = `关联修复任务 ${check.taskId || '(空)'} 未在归档 tasks.md 中勾选`
          } else {
            const ev = readSliceEvidenceMeta(planningRoot, archiveDir, check.evidencePath)
            if (!ev.ok) {
              gapReason = ev.reason
            } else if (!['PASS', 'PASS_WITH_BASELINE'].includes(ev.meta.result)) {
              gapReason = `切片证据结论为 ${ev.meta.result}`
            } else if (ev.meta.fingerprint !== verifyInfo.fingerprint) {
              gapReason = `切片证据指纹（${ev.meta.fingerprint}）与验证报告指纹（${verifyInfo.fingerprint}）不一致`
            } else if (check.sliceFingerprint && check.sliceFingerprint !== ev.meta.fingerprint) {
              gapReason = '核对表记录的证据指纹与切片证据不一致'
            } else {
              evidenceMeta = ev.meta
            }
          }
        }

        const nextStatus = gapReason ? 'pending' : 'solved'
        const payloadHash = sha256({ archiveDir, repairId, itemKey, nextStatus, gapReason, evidenceMeta, verifyDigest })
        const archivedRepairSummary = {
          repairId,
          change: changeName,
          archiveDir,
          created,
          tasks: current.repair.active.tasks || [],
          taskVerified: check?.taskId || null,
          outcome: nextStatus === 'solved' ? 'solved' : 'reverted-no-evidence',
          gapReason,
          verifyVerdict: verifyInfo.verdict,
          verifyDigest,
          evidence: evidenceMeta, // 仅结构化元数据：sliceId, result, fingerprint, relPath，不含原始测试命令或绝对路径
          reconciledAt: new Date().toISOString(),
        }

        const writeRes = writeRecordLocked(planningRoot, itemKey, {
          expectedRevision: current.revision,
          requestId: reqId,
          action: nextStatus === 'solved' ? 'reconcile-solved' : 'reconcile-reverted',
          payloadHash,
          actor,
          basis: nextStatus === 'solved'
            ? `承接变更 ${archiveDir} 验证 PASS 并归档（任务 ${check.taskId}，证据 ${evidenceMeta.relPath}）`
            : `承接变更 ${archiveDir} 已归档但缺少同项解决证据：${gapReason}`,
          mutate: cur => ({
            ...cur,
            status: nextStatus,
            repair: {
              pending: null,
              active: null,
              history: [...(cur.repair?.history || []), archivedRepairSummary],
            },
          }),
        })

        if (nextStatus === 'solved') {
          reconciled.solved.push({ itemKey, revision: writeRes.record.revision, evidence: evidenceMeta })
        } else {
          reconciled.reverted.push({ itemKey, revision: writeRes.record.revision, gapReason })
        }
      })
    } catch (error) {
      reconciled.failed.push({ itemKey, error: error.message })
    }
  }

  return reconciled
}

/**
 * 归档后自动登记与修复结算（D2、D3、D6）。
 * sourceMode: 'auto'（归档出口默认调用）| 'copy-back'（工作树复制到主检出核对无差异后在主检出调用）
 */
export function registerAfterArchive(planningRoot, archiveTargetPath, { sourceMode = 'auto', requestId = null } = {}) {
  const archiveDir = path.basename(path.resolve(archiveTargetPath))
  const out = {
    archiveDir,
    skipped: false,
    skipReason: null,
    recoveryHint: null,
    registered: [],
    existing: [],
    failed: [],
    pendingChecks: [],
    reconciled: null,
    warnings: [],
  }

  if (!SAFE_ARCHIVE_DIR.test(archiveDir)) {
    out.warnings.push(`非法归档目录名：${archiveDir}`)
    return out
  }

  if (sourceMode === 'auto') {
    const wt = detectWorktreeArchiveMode(planningRoot, archiveTargetPath)
    if (wt.failClosed) {
      out.skipped = true
      out.skipReason = 'git-check-ignore-error'
      out.warnings.push(wt.warning)
      out.recoveryHint = `请核对归档目录并运行恢复登记：node backlog.mjs register --archive <主检出归档目录> --root <主检出规划根> --source-mode copy-back`
      return out
    }
    if (wt.isWorktree && wt.ignored) {
      out.skipped = true
      out.skipReason = 'worktree-ignored'
      out.recoveryHint = `当前规划库为工作树且归档目录被忽略，已跳过写入临时工作树。请将归档原子复制到主检出（${wt.mainCheckoutRoot}）并在主检出运行 /opsx:backlog 恢复登记`
      return out
    }
  }

  const arch = scanArchiveDirectory(planningRoot, archiveDir)
  out.warnings.push(...arch.warnings)
  const reqId = requestId || `archive-register:${archiveDir}`

  // 逐项登记本次归档中明确后续处理 / 技术延期的决定
  const sorted = [...arch.candidates].sort((a, b) => compareCodePoint(a.itemKey, b.itemKey))
  for (const cand of sorted) {
    try {
      withItemLocks(planningRoot, [cand.itemKey], 'register', () => {
        const current = readRecord(planningRoot, cand.itemKey)
        if (current) {
          if (current.source.digest !== cand.source.digest) {
            out.pendingChecks.push({ itemKey: cand.itemKey, reason: '已存在同键记录但来源摘要不符' })
            return
          }
          out.existing.push({ itemKey: cand.itemKey, revision: current.revision })
          return
        }
        const payloadHash = sha256({ archiveDir, itemKey: cand.itemKey, digest: cand.source.digest })
        const res = writeRecordLocked(planningRoot, cand.itemKey, {
          expectedRevision: null,
          requestId: reqId,
          action: 'register',
          payloadHash,
          actor: cand.decision.actor || 'archive',
          basis: `归档自动登记（${cand.source.relPath}:${cand.source.line}）`,
          mutate: () => buildInitialRecord(cand),
        })
        out.registered.push({ itemKey: cand.itemKey, revision: res.record.revision })
      })
    } catch (error) {
      out.failed.push({ itemKey: cand.itemKey, error: error.message })
    }
  }

  for (const amb of arch.ambiguous) {
    out.pendingChecks.push({ itemKey: `${archiveDir}/${amb.dimension}-${amb.id}`, reason: amb.reason })
  }

  // 核对本次归档是否也是修复承接变更
  out.reconciled = reconcileArchivedRepair(planningRoot, archiveDir, { requestId: `archive-reconcile:${archiveDir}` })
  out.warnings.push(...out.reconciled.warnings)
  if (out.reconciled.failed.length) {
    out.failed.push(...out.reconciled.failed)
  }

  return out
}

/**
 * 显式恢复（D3、D6）：只补缺失项或尚未结算的同 repairId 修复结果，绝不覆盖已有进度与较新决定。
 */
export function recoverBacklog(planningRoot, request = {}) {
  const { archiveDir = null, requestId = `recover:${Date.now()}`, actor = 'user' } = request
  const audited = auditBacklog(planningRoot, { onlyArchiveDir: archiveDir })
  const recovered = { registered: [], existing: [], reconciled: [], failed: [], skipped: [], warnings: [...audited.warnings] }

  for (const miss of audited.missingRegistrations) {
    const cand = miss.candidate
    try {
      withItemLocks(planningRoot, [cand.itemKey], 'recover', () => {
        const current = readRecord(planningRoot, cand.itemKey)
        if (current) {
          recovered.existing.push({ itemKey: cand.itemKey, revision: current.revision })
          return
        }
        const payloadHash = sha256({ recover: true, itemKey: cand.itemKey, digest: cand.source.digest })
        const res = writeRecordLocked(planningRoot, cand.itemKey, {
          expectedRevision: null,
          requestId,
          action: 'recover',
          payloadHash,
          actor,
          basis: `显式恢复缺失记录（${cand.source.relPath}:${cand.source.line}）`,
          mutate: () => buildInitialRecord(cand),
        })
        recovered.registered.push({ itemKey: cand.itemKey, revision: res.record.revision })
      })
    } catch (error) {
      recovered.failed.push({ itemKey: cand.itemKey, error: error.message })
    }
  }

  // 对未结算的修复归档执行核对结算
  const repairArchives = [...new Set(audited.unreconciledRepairs.map(u => u.repairArchiveDir))].sort(compareCodePoint)
  for (const rArch of repairArchives) {
    const recRes = reconcileArchivedRepair(planningRoot, rArch, { requestId: `${requestId}:reconcile:${rArch}`, actor })
    recovered.reconciled.push({ archiveDir: rArch, ...recRes })
    recovered.warnings.push(...recRes.warnings)
    if (recRes.failed.length) recovered.failed.push(...recRes.failed)
  }

  return recovered
}

/**
 * 只读列表查询（支持按来源、编号、状态、严重级别、维度、到期筛选；支持离库可移植读取）。
 */
export function listBacklog(planningRoot, filters = {}) {
  const today = filters.today || localTodayDate()
  const { items: rawItems, warnings } = scanBacklogRecords(planningRoot)
  const { activeNames } = listActiveChangeNames(planningRoot)
  const archiveRootExists = existsSync(path.join(planningRoot, 'openspec', 'changes', 'archive'))
  const archiveDirs = archiveRootExists ? scanAllArchives(planningRoot).archiveDirs : []
  const evalCtx = { today, activeNames, archiveDirs }

  const out = []
  for (const { itemKey, record } of rawItems) {
    if (filters.status && record.status !== filters.status) continue
    if (filters.dimension && record.source.dimension !== filters.dimension) continue
    if (filters.severity && record.problem.severity !== filters.severity) continue
    if (filters.id && record.source.id !== filters.id) continue
    if (filters.source && record.source.archiveDir !== filters.source && record.source.change !== filters.source) continue
    if (filters.repairChange && record.repair?.active?.change !== filters.repairChange) continue

    const reminderEval = evaluateReminder(record, evalCtx)
    if (filters.dueOnly && reminderEval.status !== 'due') continue
    if (filters.conditionType && (record.reminder?.type || 'none') !== filters.conditionType) continue

    const archiveExists = archiveDirs.includes(record.source.archiveDir)
    const dest = record.decision?.destination || '未建'
    const destSafe = dest === '未建' ? null : isSafeChangeId(dest)
    const destinationWarning = dest !== '未建'
      ? (destSafe
        ? `原技术评审延期记录指定去向「${dest}」，操作前请核对是否已有承接变更`
        : `原技术评审延期记录去向不合规（仅作展示，禁止作路径/命令参数）：${dest}`)
      : null

    out.push({
      itemKey,
      ...record,
      archiveMissing: !archiveExists,
      archiveNote: archiveExists ? null : '原归档目录不在当前规划库中，仅凭本地清单记录核对，不虚构原归档证据',
      reminderEval,
      destinationWarning,
      untrustedProblemText: wrapUntrustedText(`${record.problem.summary} | 建议：${record.problem.recommendation}`),
    })
  }

  return { root: planningRoot, today, items: out, warnings }
}

/**
 * 为可处理项（pending / postponed 且无 repair.pending）生成分组建议（只读）。
 */
export function suggestGroups(planningRoot, { today = localTodayDate() } = {}) {
  const { items, warnings } = listBacklog(planningRoot, { today })
  const actionable = items.filter(it => ['pending', 'postponed'].includes(it.status) && !it.repair?.pending)

  const byKey = new Map()
  for (const it of actionable) {
    const moduleKey = sanitizeControlChars(it.problem.modules || 'general', { singleLine: true }).split(/[、,\s]+/)[0] || 'general'
    const groupKey = `${it.source.change}::${moduleKey}`
    const group = byKey.get(groupKey) || {
      groupId: groupKey,
      sourceChange: it.source.change,
      module: moduleKey,
      reason: `同来源变更 ${it.source.change} 且同属模块 ${moduleKey}`,
      items: [],
      destinationWarnings: [],
    }
    group.items.push({
      itemKey: it.itemKey,
      revision: it.revision,
      severity: it.problem.severity,
      summary: it.problem.summary,
      destination: it.decision?.destination || '未建',
      reminderEval: it.reminderEval,
    })
    if (it.destinationWarning) {
      group.destinationWarnings.push({ itemKey: it.itemKey, destination: it.decision.destination, warning: it.destinationWarning })
    }
    byKey.set(groupKey, group)
  }

  return {
    root: planningRoot,
    actionableCount: actionable.length,
    groups: [...byKey.values()],
    actions: ['fix-all', 'fix-group', 'fix-selected', 'postpone', 'stop'],
    warnings,
  }
}

/**
 * 核验承接变更是否已合法移除某问题的全部关联任务（D5/D6）。
 * 若承接变更仍活跃：核验 tasks.md 不含该项任何关联任务，且对受管/已签署变更调用 review-write.mjs plan-check / verify-approval 拒绝裸删任务绕过规划修改登记。
 */
function verifyRepairTaskRemoval(planningRoot, record, { allowArchivedWithoutEvidence = true } = {}) {
  const active = record.repair?.active
  if (!active || !active.change) return { ok: true, archivedInstance: null }
  const changeName = active.change
  const activeChangeDir = walkSafeDir(planningRoot, ['openspec', 'changes', changeName], { create: false })
  if (activeChangeDir) {
    // 核验是否为同一承接实例（防同名重建）
    const propBuf = readRegularFileLimited(planningRoot, ['openspec', 'changes', changeName, 'proposal.md'], MAX_FILE_BYTES)
    const parsedProp = propBuf ? parseProposalSourceTable(propBuf.toString('utf8')) : null
    const created = readOpenspecCreated(planningRoot, ['openspec', 'changes', changeName, '.openspec.yaml'])
    if (parsedProp?.repairId && parsedProp.repairId !== active.repairId) {
      return { ok: false, reason: `活跃变更 ${changeName} 的 repairId 与当前记录不匹配（疑似同名重建），请人工核对` }
    }
    if (active.created && created && created !== active.created) {
      return { ok: false, reason: `活跃变更 ${changeName} 的创建日期不匹配（疑似同名重建），请人工核对` }
    }
    // 核验 tasks.md 是否已移除该项全部关联任务
    const tasksBuf = readRegularFileLimited(planningRoot, ['openspec', 'changes', changeName, 'tasks.md'], MAX_FILE_BYTES)
    if (!tasksBuf) {
      return { ok: false, reason: `无法读取承接变更 ${changeName} 的 tasks.md` }
    }
    const taskMap = inspectTasksInMarkdown(tasksBuf.toString('utf8'))
    const stillPresent = (active.tasks || []).filter(t => taskMap.has(t))
    if (stillPresent.length > 0) {
      return {
        ok: false,
        reason: `承接变更 ${changeName} 中仍存在该问题的关联任务（${stillPresent.join('、')}）。请先通过 /opsx:update 移除全部关联任务后再在清单调整状态`,
      }
    }

    // 对受管变更或已签署评审汇总的变更，调用 review-write.mjs plan-check 与 verify-approval 拒绝裸删任务绕过规划修改登记（失败关闭，不兜底空输出）
    const hasSummary = existsSync(path.join(activeChangeDir, 'review-summary.md'))
    const isManaged = existsSync(path.join(activeChangeDir, '.opsx', 'state.json'))
    const runReviewWriteCheck = (verb, isPass) => {
      const checkRes = spawnSync(process.execPath, [REVIEW_WRITE_BIN, verb, activeChangeDir], {
        cwd: planningRoot,
        encoding: 'utf8',
        timeout: 30000,
      })
      if (checkRes.error) {
        return {
          ok: false,
          reason: `承接变更 ${changeName} 的 ${verb} 核验执行失败（${checkRes.error.message}），拒绝修改状态`,
        }
      }
      const rawOut = (checkRes.stdout || '').trim()
      let parsed = null
      if (rawOut) {
        try { parsed = JSON.parse(rawOut) } catch { parsed = null }
      }
      if (checkRes.status !== 0 || !parsed || !isPass(parsed)) {
        const detail = parsed?.issues?.join('；')
          || parsed?.reason
          || (parsed?.verdict ? `verdict=${parsed.verdict}` : '')
          || (checkRes.stderr || rawOut || `退出码 ${checkRes.status}`).trim()
        return {
          ok: false,
          reason: `承接变更 ${changeName} 的规划修改未按流程登记（拒绝裸删任务，${verb}）：${detail}`,
        }
      }
      return { ok: true }
    }
    if (hasSummary || isManaged) {
      const pc = runReviewWriteCheck('plan-check', parsed =>
        parsed.command === 'plan-check'
        && (parsed.applicable === false || parsed.verdict === 'PASS')
        && (!Array.isArray(parsed.issues) || parsed.issues.length === 0))
      if (!pc.ok) return pc
    }
    if (isManaged) {
      const va = runReviewWriteCheck('verify-approval', parsed =>
        parsed.command === 'verify-approval' && parsed.ok === true)
      if (!va.ok) return va
    }
    return { ok: true, archivedInstance: null, viaActiveRemoval: true }
  }

  // 若活跃目录不存在，检查是否已归档（含移动间隙或同名归档）
  const { archiveDirs } = scanAllArchives(planningRoot)
  const matchedArchives = archiveDirs.filter(dir => dir.slice(11) === changeName)
  for (const archDir of matchedArchives) {
    const propBuf = readRegularFileLimited(planningRoot, ['openspec', 'changes', 'archive', archDir, 'proposal.md'], MAX_FILE_BYTES)
    const parsedProp = propBuf ? parseProposalSourceTable(propBuf.toString('utf8')) : null
    if (parsedProp?.repairId === active.repairId) {
      if (!allowArchivedWithoutEvidence) {
        return { ok: false, reason: `承接变更已归档（${archDir}），请先运行归档核对` }
      }
      const verBuf = readRegularFileLimited(planningRoot, ['openspec', 'changes', 'archive', archDir, 'verification.md'], MAX_FILE_BYTES)
      const ver = parseVerificationBacklogChecks(verBuf ? verBuf.toString('utf8') : '')
      if (ver.verdict === 'PASS' && ver.criticalCount === 0 && ver.checks.get(record.itemKey)?.passed) {
        return { ok: false, reason: `承接变更已归档（${archDir}）且存在该项通过证据，请运行恢复结算而非取消` }
      }
      return { ok: true, archivedInstance: archDir }
    }
  }

  return { ok: false, reason: `承接变更 ${changeName} 目录暂不可见且未核实到取消确认或匹配归档（防移动间隙/不可读误判），请确认后再操作` }
}

/**
 * 延期 / 不再处理 / 取消回到待处理（D5、D6）。
 */
export function updateDecisionStatus(planningRoot, targetStatus, request) {
  if (!['postponed', 'stopped', 'pending'].includes(targetStatus)) {
    throw new BacklogConflictError(`不支持的目标状态：${targetStatus}`, 'INVALID_REQUEST')
  }
  const { items = [], reason = '', reminder = undefined, requestId, actor = 'user', source = '交互会话', confirmCanceled = false } = request || {}
  if (!Array.isArray(items) || items.length === 0) {
    throw new BacklogConflictError('必须明确指定要更新的定位键与版本列表', 'INVALID_REQUEST')
  }
  if (!requestId || typeof requestId !== 'string' || !requestId.trim()) {
    throw new BacklogConflictError('必须提供非空 requestId', 'INVALID_REQUEST')
  }
  const cleanReason = redactSensitiveText(reason, { planningRoot, singleLine: true }).text
  if ((targetStatus === 'postponed' || targetStatus === 'stopped') && !cleanReason) {
    throw new BacklogConflictError(`${targetStatus === 'postponed' ? '继续延期' : '不再处理'}必须提供非空理由`, 'REASON_REQUIRED')
  }

  let validatedReminder = null
  if (targetStatus === 'postponed') {
    // 禁止静默沿用旧提醒条件：必须显式提供新条件（允许显式 { type: 'none' } 清除旧条件）
    if (!reminder) {
      throw new BacklogConflictError('继续延期必须显式指定新提醒条件（无条件请显式传入 { "type": "none" }），禁止静默沿用旧条件', 'REMINDER_REQUIRED')
    }
    const sanitizedReminder = redactObjectStrings(reminder, { planningRoot, singleLine: true }).value
    const checked = validateReminder(sanitizedReminder)
    if (!checked.ok) throw new BacklogConflictError(checked.error, 'INVALID_REMINDER')
    validatedReminder = checked.value
  }

  const parsedItems = items.map(it => ({ ...it, parsed: parseItemKey(it.itemKey), itemKey: parseItemKey(it.itemKey).canonicalKey }))
  const payloadHash = sha256({ targetStatus, cleanReason, validatedReminder, source, actor, confirmCanceled, items: parsedItems.map(i => i.itemKey).sort(compareCodePoint) })
  const updated = []

  withItemLocks(planningRoot, parsedItems.map(i => i.parsed), `decide-${targetStatus}`, () => {
    // 先全批预检，保证原子拒写
    const currents = new Map()
    for (const entry of parsedItems) {
      const cur = readRecord(planningRoot, entry.parsed)
      if (!cur) throw new BacklogConflictError(`记录不存在：${entry.itemKey}`, 'NOT_FOUND')
      const sameReq = cur.history.find(h => h.requestId === requestId)
      if (sameReq) {
        if (sameReq.payloadHash === payloadHash && sameReq.action === `decide-${targetStatus}`) {
          currents.set(entry.itemKey, { cur, idempotent: true })
          continue
        }
        throw new BacklogConflictError(`requestId 重复但载荷冲突：${entry.itemKey}`, 'REQUEST_ID_CONFLICT')
      }
      if (cur.revision !== entry.expectedRevision) {
        throw new BacklogConflictError(`版本冲突（${entry.itemKey}）：预期 ${entry.expectedRevision}，实际 ${cur.revision}`, 'REVISION_MISMATCH')
      }
      if (cur.repair?.pending) {
        throw new BacklogConflictError(`存在未完成的修复预占（${cur.repair.pending.requestId}），拒绝变更状态：${entry.itemKey}`, 'REPAIR_PENDING')
      }
      if (cur.status === 'solved' || cur.status === 'stopped') {
        throw new BacklogConflictError(`终态记录（${cur.status}）不允许转态：${entry.itemKey}`, 'TERMINAL_STATUS')
      }
      if (cur.status === 'fixing') {
        // 核验承接变更已移除任务或已核实取消
        const activeChange = cur.repair?.active?.change
        const activeDir = activeChange ? walkSafeDir(planningRoot, ['openspec', 'changes', activeChange], { create: false }) : null
        if (!activeDir && confirmCanceled) {
          // 显式确认承接变更已取消（例如目录已删且不在暂缓/归档）
          const { archiveDirs } = scanAllArchives(planningRoot)
          if (archiveDirs.some(d => d.slice(11) === activeChange)) {
            const verifyArch = verifyRepairTaskRemoval(planningRoot, { ...cur, itemKey: entry.itemKey })
            if (!verifyArch.ok) throw new BacklogConflictError(verifyArch.reason, 'REPAIR_ACTIVE_GUARD')
          }
        } else {
          const check = verifyRepairTaskRemoval(planningRoot, { ...cur, itemKey: entry.itemKey })
          if (!check.ok) throw new BacklogConflictError(check.reason, 'REPAIR_ACTIVE_GUARD')
        }
      } else if (targetStatus === 'pending') {
        throw new BacklogConflictError(`只有修复中（fixing）记录可回到待处理：${entry.itemKey}`, 'INVALID_TRANSITION')
      }
      currents.set(entry.itemKey, { cur, idempotent: false })
    }

    for (const entry of parsedItems) {
      const info = currents.get(entry.itemKey)
      if (info.idempotent) {
        updated.push({ itemKey: entry.itemKey, status: info.cur.status, revision: info.cur.revision, idempotentReplay: true })
        continue
      }
      const res = writeRecordLocked(planningRoot, entry.parsed, {
        expectedRevision: entry.expectedRevision,
        requestId,
        action: `decide-${targetStatus}`,
        payloadHash,
        actor,
        basis: `${sanitizeControlChars(source, { singleLine: true })}：${cleanReason}`,
        mutate: cur => {
          const repairHistory = [...(cur.repair?.history || [])]
          if (cur.repair?.active) {
            repairHistory.push({
              ...cur.repair.active,
              outcome: targetStatus === 'pending' ? 'canceled-or-removed' : `reassigned-${targetStatus}`,
              reason: cleanReason,
              closedAt: new Date().toISOString(),
            })
          }
          return {
            ...cur,
            status: targetStatus,
            ...(targetStatus === 'postponed' ? { reminder: validatedReminder } : {}),
            decision: {
              ...cur.decision,
              latestAction: targetStatus,
              latestReason: cleanReason,
              latestActor: actor,
              latestDate: localTodayDate(),
            },
            repair: {
              pending: null,
              active: null,
              history: repairHistory,
            },
          }
        },
      })
      updated.push({ itemKey: entry.itemKey, status: res.record.status, revision: res.record.revision, idempotentReplay: false })
    }
  })

  return { updated }
}

/**
 * 阶段 1：两阶段发起修复的预占（D5）。
 * 按规范键升序全批持锁预检（支持同 requestId 续办），支持测试故障注入 OPSX_BACKLOG_FAULT_AFTER_INDEX 返回已写/未写集合。
 */
export function reserveRepair(planningRoot, request) {
  const { items = [], proposedChange, requestId, actor = 'user', startedAt = new Date().toISOString() } = request || {}
  if (!Array.isArray(items) || items.length === 0) {
    throw new BacklogConflictError('预占必须指定至少一个问题', 'INVALID_REQUEST')
  }
  if (!isSafeChangeId(proposedChange)) {
    throw new BacklogConflictError(`非法承接变更名：${proposedChange}`, 'INVALID_CHANGE_NAME')
  }
  if (!requestId || typeof requestId !== 'string' || !requestId.trim()) {
    throw new BacklogConflictError('预占必须提供非空 requestId', 'INVALID_REQUEST')
  }

  // 去重并按码点升序
  const uniq = new Map()
  for (const it of items) {
    const parsed = parseItemKey(it.itemKey)
    if (uniq.has(parsed.canonicalKey)) {
      throw new BacklogConflictError(`同一批次包含重复问题：${parsed.canonicalKey}`, 'DUPLICATE_ITEM')
    }
    uniq.set(parsed.canonicalKey, { ...it, parsed, itemKey: parsed.canonicalKey })
  }
  const ordered = [...uniq.keys()].sort(compareCodePoint).map(k => uniq.get(k))
  const batchKeys = ordered.map(o => o.itemKey)
  const payloadHash = sha256({ action: 'reserve-repair', proposedChange, batchKeys, actor })
  const faultAfter = process.env.OPSX_BACKLOG_FAULT_AFTER_INDEX !== undefined
    ? Number(process.env.OPSX_BACKLOG_FAULT_AFTER_INDEX)
    : -1

  const written = []
  const alreadyReservedBySameRequest = []

  withItemLocks(planningRoot, ordered.map(o => o.parsed), 'reserve-repair', () => {
    // 1. 全批预检（任一不符则 0 写入、放锁报错）
    const states = new Map()
    for (const entry of ordered) {
      const cur = readRecord(planningRoot, entry.parsed)
      if (!cur) throw new BacklogConflictError(`记录不存在：${entry.itemKey}`, 'NOT_FOUND')

      // 防止将来源的前置变更误当作承接变更
      if (cur.reminder?.type === 'change' && cur.reminder.change === proposedChange) {
        throw new BacklogConflictError(`禁止把前置触发变更 ${proposedChange} 当作承接修复变更：${entry.itemKey}`, 'FORBIDDEN_PREDECESSOR_AS_REPAIR')
      }

      // 若已由同一 requestId 预占，支持续办幂等补齐
      if (cur.repair?.pending?.requestId === requestId) {
        if (cur.repair.pending.proposedChange !== proposedChange) {
          throw new BacklogConflictError(`同 requestId 预占目标变更冲突：${entry.itemKey}`, 'REQUEST_ID_CONFLICT')
        }
        states.set(entry.itemKey, { cur, alreadyDone: true })
        continue
      }

      if (cur.repair?.pending) {
        throw new BacklogConflictError(
          `问题 ${entry.itemKey} 已被其他请求预占（requestId=${cur.repair.pending.requestId}, change=${cur.repair.pending.proposedChange}）`,
          'ALREADY_RESERVED',
        )
      }
      if (cur.repair?.active || cur.status === 'fixing') {
        throw new BacklogConflictError(`问题 ${entry.itemKey} 已在修复中（${cur.repair?.active?.change || '未知'}），禁止重复承接`, 'ALREADY_FIXING')
      }
      if (!['pending', 'postponed'].includes(cur.status)) {
        throw new BacklogConflictError(`问题 ${entry.itemKey} 当前状态 ${cur.status} 不可发起修复`, 'INVALID_STATUS')
      }
      if (cur.revision !== entry.expectedRevision) {
        throw new BacklogConflictError(`版本冲突（${entry.itemKey}）：预期 ${entry.expectedRevision}，实际 ${cur.revision}`, 'REVISION_MISMATCH')
      }
      states.set(entry.itemKey, { cur, alreadyDone: false })
    }

    // 2. 逐项原子写入 repair.pending（保持业务状态不变，不新增第六种业务状态）
    for (let idx = 0; idx < ordered.length; idx++) {
      const entry = ordered[idx]
      const st = states.get(entry.itemKey)
      if (st.alreadyDone) {
        alreadyReservedBySameRequest.push({ itemKey: entry.itemKey, revision: st.cur.revision })
        continue
      }
      if (faultAfter >= 0 && idx >= faultAfter) {
        const unwritten = ordered.slice(idx).map(o => o.itemKey)
        throw new BacklogConflictError(
          `批量预占在第 ${idx + 1} 项写入时发生故障（requestId=${requestId}）`,
          'PARTIAL_RESERVE_IO_ERROR',
          {
            requestId,
            proposedChange,
            written: [...alreadyReservedBySameRequest, ...written],
            unwritten,
          },
        )
      }
      const res = writeRecordLocked(planningRoot, entry.parsed, {
        expectedRevision: entry.expectedRevision,
        requestId,
        action: 'reserve-repair',
        payloadHash,
        actor,
        basis: `预占发起修复变更 ${proposedChange}`,
        mutate: cur => ({
          ...cur,
          repair: {
            ...cur.repair,
            pending: {
              requestId,
              proposedChange,
              actor,
              startedAt,
              batchItems: batchKeys,
            },
            active: null,
          },
        }),
      })
      written.push({ itemKey: entry.itemKey, revision: res.record.revision })
    }
  })

  return {
    requestId,
    proposedChange,
    reserved: [...alreadyReservedBySameRequest, ...written],
    newlyWritten: written,
    resumedExisting: alreadyReservedBySameRequest,
  }
}

/**
 * 显式释放预占（禁止另一会话仅凭“目标目录不存在”自动释放；必须用户显式确认原会话已终止且目标目录不存在，再以 CAS 释放）。
 */
export function releasePendingRepair(planningRoot, request) {
  const { items = [], requestId, expectedRequestId, userConfirmedStopped = false, actor = 'user', reason = '' } = request || {}
  const targetReqId = expectedRequestId || requestId
  if (!userConfirmedStopped) {
    throw new BacklogConflictError('禁止仅凭目标目录不存在自动释放预占：必须由用户显式确认原会话已终止（userConfirmedStopped: true）', 'CONFIRM_REQUIRED')
  }
  if (!Array.isArray(items) || items.length === 0 || !targetReqId) {
    throw new BacklogConflictError('释放预占必须指定 items 与 expectedRequestId', 'INVALID_REQUEST')
  }
  const cleanReason = sanitizeControlChars(reason || '用户确认原会话已终止，释放未完成预占', { singleLine: true })
  const releaseReqId = `release:${targetReqId}:${request.releaseRequestId || Date.now()}`
  const parsedItems = items.map(i => ({ ...i, parsed: parseItemKey(i.itemKey), itemKey: parseItemKey(i.itemKey).canonicalKey }))
  const payloadHash = sha256({ action: 'release-pending', targetReqId, items: parsedItems.map(i => i.itemKey).sort(compareCodePoint), cleanReason })
  const released = []

  withItemLocks(planningRoot, parsedItems.map(i => i.parsed), 'release-pending', () => {
    const states = new Map()
    for (const entry of parsedItems) {
      const cur = readRecord(planningRoot, entry.parsed)
      if (!cur) throw new BacklogConflictError(`记录不存在：${entry.itemKey}`, 'NOT_FOUND')
      const sameReq = cur.history.find(h => h.requestId === releaseReqId)
      if (sameReq) {
        if (sameReq.payloadHash === payloadHash && sameReq.action === 'release-pending') {
          states.set(entry.itemKey, { cur, idempotent: true })
          continue
        }
        throw new BacklogConflictError(`releaseRequestId 重复但载荷冲突：${entry.itemKey}`, 'REQUEST_ID_CONFLICT')
      }
      if (cur.revision !== entry.expectedRevision) {
        throw new BacklogConflictError(`版本冲突（${entry.itemKey}）：预期 ${entry.expectedRevision}，实际 ${cur.revision}`, 'REVISION_MISMATCH')
      }
      if (!cur.repair?.pending || cur.repair.pending.requestId !== targetReqId) {
        throw new BacklogConflictError(`未找到匹配的预占（${entry.itemKey}, expectedRequestId=${targetReqId}）`, 'PENDING_MISMATCH')
      }
      const proposedChange = cur.repair.pending.proposedChange
      // 若提案目录已存在则拒绝释放（应改走续办或确认取消）
      if (walkSafeDir(planningRoot, ['openspec', 'changes', proposedChange], { create: false })) {
        throw new BacklogConflictError(`目标提案目录 openspec/changes/${proposedChange} 已存在，请检查或续办而非直接释放预占`, 'PROPOSAL_EXISTS')
      }
      states.set(entry.itemKey, { cur, idempotent: false })
    }

    for (const entry of parsedItems) {
      const st = states.get(entry.itemKey)
      if (st.idempotent) {
        released.push({ itemKey: entry.itemKey, revision: st.cur.revision, idempotentReplay: true })
        continue
      }
      const res = writeRecordLocked(planningRoot, entry.parsed, {
        expectedRevision: entry.expectedRevision,
        requestId: releaseReqId,
        action: 'release-pending',
        payloadHash,
        actor,
        basis: cleanReason,
        mutate: cur => ({
          ...cur,
          repair: {
            ...cur.repair,
            pending: null,
            history: [
              ...(cur.repair?.history || []),
              {
                repairId: targetReqId,
                change: cur.repair.pending.proposedChange,
                outcome: 'pending-released',
                reason: cleanReason,
                closedAt: new Date().toISOString(),
              },
            ],
          },
        }),
      })
      released.push({ itemKey: entry.itemKey, revision: res.record.revision, idempotentReplay: false })
    }
  })

  return { released, expectedRequestId: targetReqId }
}

/**
 * 阶段 2：提案与任务可核对后，全批持锁 CAS 清除 repair.pending、写入 repair.active 并转 fixing。
 */
export function commitRepair(planningRoot, request) {
  const { items = [], changeName, requestId, actor = 'user' } = request || {}
  if (!Array.isArray(items) || items.length === 0) {
    throw new BacklogConflictError('确认承接必须指定至少一个问题', 'INVALID_REQUEST')
  }
  if (!isSafeChangeId(changeName)) {
    throw new BacklogConflictError(`非法承接变更名：${changeName}`, 'INVALID_CHANGE_NAME')
  }
  if (!requestId || typeof requestId !== 'string' || !requestId.trim()) {
    throw new BacklogConflictError('确认承接必须提供 requestId（与预占相同）', 'INVALID_REQUEST')
  }

  // 核验承接变更目录、proposal.md 源问题表（含匹配 repairId）及 tasks.md 任务存在
  const changeDir = walkSafeDir(planningRoot, ['openspec', 'changes', changeName], { create: false })
  if (!changeDir) {
    throw new BacklogConflictError(`承接变更目录不存在：openspec/changes/${changeName}`, 'CHANGE_NOT_FOUND')
  }
  const propBuf = readRegularFileLimited(planningRoot, ['openspec', 'changes', changeName, 'proposal.md'], MAX_FILE_BYTES)
  if (!propBuf) throw new BacklogConflictError(`承接变更缺少 proposal.md：${changeName}`, 'PROPOSAL_MISSING')
  const parsedProp = parseProposalSourceTable(propBuf.toString('utf8'))
  if (!parsedProp || parsedProp.repairId !== requestId) {
    throw new BacklogConflictError(`承接提案缺少「## 来源遗留问题」或 Repair-ID 与 ${requestId} 不匹配`, 'PROPOSAL_REPAIR_ID_MISMATCH')
  }
  const tasksBuf = readRegularFileLimited(planningRoot, ['openspec', 'changes', changeName, 'tasks.md'], MAX_FILE_BYTES)
  if (!tasksBuf) throw new BacklogConflictError(`承接变更缺少 tasks.md：${changeName}`, 'TASKS_MISSING')
  const taskMap = inspectTasksInMarkdown(tasksBuf.toString('utf8'))
  const created = readOpenspecCreated(planningRoot, ['openspec', 'changes', changeName, '.openspec.yaml'])

  const ordered = items
    .map(i => ({ ...i, parsed: parseItemKey(i.itemKey), itemKey: parseItemKey(i.itemKey).canonicalKey }))
    .sort((a, b) => compareCodePoint(a.itemKey, b.itemKey))

  for (const entry of ordered) {
    if (!parsedProp.items.has(entry.itemKey)) {
      throw new BacklogConflictError(`承接提案源问题表未列出 ${entry.itemKey}`, 'ITEM_NOT_IN_PROPOSAL')
    }
    const declaredTasks = Array.isArray(entry.tasks) && entry.tasks.length ? entry.tasks : (parsedProp.items.get(entry.itemKey)?.tasks || [])
    if (!declaredTasks.length) {
      throw new BacklogConflictError(`问题 ${entry.itemKey} 缺少关联任务号`, 'TASKS_MISSING')
    }
    for (const t of declaredTasks) {
      if (!taskMap.has(t)) {
        throw new BacklogConflictError(`承接变更 tasks.md 中未找到任务 ${t}（对应 ${entry.itemKey}）`, 'TASK_NOT_FOUND')
      }
    }
    entry.resolvedTasks = declaredTasks
  }

  const commitReqId = `commit:${requestId}`
  const payloadHash = sha256({ action: 'commit-repair', changeName, requestId, items: ordered.map(o => ({ k: o.itemKey, tasks: o.resolvedTasks })) })
  const committed = []

  withItemLocks(planningRoot, ordered.map(o => o.parsed), 'commit-repair', () => {
    // 全批 CAS 校验：repair.pending 必须匹配且 revision 一致（若已被人工释放预占则必被拦下！）
    const states = new Map()
    for (const entry of ordered) {
      const cur = readRecord(planningRoot, entry.parsed)
      if (!cur) throw new BacklogConflictError(`记录不存在：${entry.itemKey}`, 'NOT_FOUND')
      const sameReq = cur.history.find(h => h.requestId === commitReqId)
      if (sameReq) {
        if (sameReq.payloadHash === payloadHash && sameReq.action === 'commit-repair') {
          states.set(entry.itemKey, { cur, idempotent: true })
          continue
        }
        throw new BacklogConflictError(`确认承接载荷冲突：${entry.itemKey}`, 'REQUEST_ID_CONFLICT')
      }
      if (cur.revision !== entry.expectedRevision) {
        throw new BacklogConflictError(`版本冲突（${entry.itemKey}）：预期 ${entry.expectedRevision}，实际 ${cur.revision}`, 'REVISION_MISMATCH')
      }
      if (!cur.repair?.pending || cur.repair.pending.requestId !== requestId || cur.repair.pending.proposedChange !== changeName) {
        throw new BacklogConflictError(`预占已失效或不匹配（${entry.itemKey}），拒绝转为修复中`, 'PENDING_MISMATCH')
      }
      states.set(entry.itemKey, { cur, idempotent: false })
    }

    for (const entry of ordered) {
      const st = states.get(entry.itemKey)
      if (st.idempotent) {
        committed.push({ itemKey: entry.itemKey, revision: st.cur.revision, idempotentReplay: true })
        continue
      }
      const res = writeRecordLocked(planningRoot, entry.parsed, {
        expectedRevision: entry.expectedRevision,
        requestId: commitReqId,
        action: 'commit-repair',
        payloadHash,
        actor,
        basis: `承接变更 ${changeName} 提案与任务（${entry.resolvedTasks.join('、')}）已核对`,
        mutate: cur => ({
          ...cur,
          status: 'fixing',
          repair: {
            ...cur.repair,
            pending: null,
            active: {
              repairId: requestId,
              change: changeName,
              created,
              tasks: entry.resolvedTasks,
              linkedAt: new Date().toISOString(),
            },
          },
        }),
      })
      committed.push({ itemKey: entry.itemKey, revision: res.record.revision, tasks: entry.resolvedTasks, idempotentReplay: false })
    }
  })

  return { changeName, repairId: requestId, committed }
}

/**
 * 渲染修复提案中的「## 来源遗留问题」Markdown 节（按 D5 转义 |、消换行、隔离行首门禁字段/标题/勾选前缀）。
 */
export function renderProposalSourceTable(planningRoot, { repairId, items = [] }) {
  if (!repairId || !/^[A-Za-z0-9._-]+$/.test(repairId)) {
    throw new BacklogConflictError(`非法 Repair-ID：${repairId}`, 'INVALID_REQUEST')
  }
  const rows = []
  for (const entry of items) {
    const parsed = parseItemKey(entry.itemKey)
    const rec = readRecord(planningRoot, parsed)
    if (!rec) throw new BacklogConflictError(`记录不存在：${parsed.canonicalKey}`, 'NOT_FOUND')
    const tasks = Array.isArray(entry.tasks) ? entry.tasks.join('、') : ''
    rows.push([
      `\`${parsed.canonicalKey}\``,
      escapeProposalTableCell(rec.problem.severity),
      escapeProposalTableCell(rec.problem.summary),
      escapeProposalTableCell(rec.problem.recommendation),
      escapeProposalTableCell(tasks),
    ])
  }
  const lines = [
    '## 来源遗留问题',
    '',
    `- Repair-ID: ${repairId}`,
    '',
    '| 定位键 | 严重级别 | 摘要 | 建议 | 关联任务 |',
    '| --- | --- | --- | --- | --- |',
    ...rows.map(r => `| ${r.join(' | ')} |`),
  ]
  return `${lines.join('\n')}\n`
}

export { buildBacklogSummary, auditBacklog }
