#!/usr/bin/env node
/**
 * OpenSpec 统一 CLI 入口（opsx）。
 *
 * 所属：skill openspec-technical-review。零第三方运行时依赖（Node.js >= 16.15）。
 * 子命令：init / status / check-plan / approve / slice-done / finish / cleanup / ci-check / pause / resume。
 * 退出码：0 成功；1 门禁阻断；2 参数或环境错误。
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, randomInt, randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { text as planningText, hash as fileHash, section, cells } from './lib/planning.mjs'
import { batchHash, matchesApproval, planningChain, verifiedBaseline, preReview, parseDecision, decisionRecord, requiredRoles, reviewScope } from './lib/pre-review.mjs'
import { changedPlanning, digestText, PLANNING_TIERS, planningVersion, prepareOpsxState, publicationMarker, readOpsxState, reportCommitted, reviewReceipt, unsignedReview } from './lib/opsx-state.mjs'
import { businessCoverage, findingIndex, normalizeConditions, normalizeFindings, normalizeProjectKnowledge, normalizeQualityEvidence, normalizeTechnicalClosures, normalizeVerification, QUALITY_AXES, qualityHistory, renderQualityReview, renderTechnicalReview, renderVerification, TECHNICAL_ROLES } from './lib/render-markdown.mjs'
import {
  DECISION_MAX_BYTES,
  REQUEST_MAX_BYTES,
  REVIEW_DECISIONS_FILE,
  ReviewDecisionError,
  buildTtyDecisionRequest,
  computeEffectiveQualityRequired,
  ensureInstanceIdUnlocked,
  evaluateReviewDecisions,
  logicalChangeName,
  readReviewDecisions,
  readStdinLimited,
  resolveRegularPath,
  sameDecisionIntent,
  validateDecisionRequest,
} from './lib/review-decisions.mjs'

/** 退出码常量：成功 / 门禁阻断 / 参数或环境错误。 */
const EXIT = Object.freeze({ OK: 0, BLOCKED: 1, ERROR: 2 })

/** 合法变更名与切片编号正则：禁止路径遍历与空白字符。 */
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/** 合法任务号正则：单行非空标识，防多行模板注入。 */
const SAFE_TASK_ID = /^[A-Za-z0-9._-]+$/

/** 发布载荷以原始 UTF-8 字节计数，保留一个探测超限的字节。 */
const PUBLISH_MAX_BYTES = 512 * 1024

/** 与 review-write.mjs 共用的目录锁名称。 */
const LOCK_NAME = '.review-write.lock'

/** 相对本脚本解析同仓库/同安装根内的既有门禁与检查脚本路径。 */
const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const SKILLS_ROOT = path.resolve(SCRIPTS_DIR, '../..')
const REVIEW_WRITE_BIN = path.join(SCRIPTS_DIR, 'review-write.mjs')
const GATE_BIN = path.join(SCRIPTS_DIR, 'implementation-gate.mjs')
const PROGRESS_BIN = path.join(SKILLS_ROOT, 'openspec-change-progress/scripts/progress.mjs')
const STE_LINT_BIN = path.join(SKILLS_ROOT, 'openspec-ste/scripts/ste-lint.mjs')
const CHANGE_MODEL_BIN = path.join(SKILLS_ROOT, 'openspec-change-overview/scripts/change-model.mjs')

/** 禁用 openspec 遥测，避免离线环境阻塞。 */
const CLI_ENV = { ...process.env, OPENSPEC_TELEMETRY: '0' }

/** 带退出码语义的受控错误。 */
class OpsxError extends Error {
  constructor(message, code = EXIT.ERROR) {
    super(message)
    this.code = code
  }
}

/** 校验标识合法性，非法时抛出退出码 2 错误。 */
function assertSafeId(value, label) {
  if (typeof value !== 'string' || !SAFE_ID.test(value)) {
    throw new OpsxError(`非法${label}：${String(value ?? '')}（仅允许字母、数字、点、下划线与短横线）`, EXIT.ERROR)
  }
  return value
}

/** 校验 --task 参数为单行合法标识。 */
function assertSafeTaskId(value) {
  if (typeof value !== 'string' || !SAFE_TASK_ID.test(value)) {
    throw new OpsxError(`非法任务号：${String(value ?? '')}（仅允许单行字母、数字、点、下划线与短横线）`, EXIT.ERROR)
  }
  return value
}

/** 解析项目根目录（优先 --repo，否则向上寻找最近含 openspec/ 或 .git 的目录，兜底 cwd）。 */
function resolveRepoRoot(explicitRepo) {
  if (explicitRepo) {
    const resolved = path.resolve(explicitRepo)
    if (!existsSync(resolved) || !lstatSync(resolved).isDirectory()) {
      throw new OpsxError(`指定仓库目录不存在：${explicitRepo}`, EXIT.ERROR)
    }
    return realpathSync(resolved)
  }
  let cursor = realpathSync(process.cwd())
  while (true) {
    if (existsSync(path.join(cursor, 'openspec')) || existsSync(path.join(cursor, '.git'))) return cursor
    const parent = path.dirname(cursor)
    if (parent === cursor) return realpathSync(process.cwd())
    cursor = parent
  }
}

/**
 * 解析并验证活跃变更真实目录：必须位于 `<repo>/openspec/changes/<change>` 且不是符号链接逃逸或 archive。
 */
function resolveActiveChangeRoot(repoRoot, changeName) {
  assertSafeId(changeName, '变更名')
  if (changeName === 'archive') throw new OpsxError('变更名不能为 archive', EXIT.ERROR)
  const changesDir = path.join(repoRoot, 'openspec', 'changes')
  if (!existsSync(changesDir) || !lstatSync(changesDir).isDirectory()) {
    throw new OpsxError(`未找到活跃变更目录：${changesDir}`, EXIT.ERROR)
  }
  const realChanges = realpathSync(changesDir)
  const target = path.join(realChanges, changeName)
  if (!existsSync(target)) throw new OpsxError(`变更不存在：${changeName}`, EXIT.ERROR)
  const stat = lstatSync(target)
  if (!stat.isDirectory()) throw new OpsxError(`变更路径不是真实目录：${target}`, EXIT.ERROR)
  const realTarget = realpathSync(target)
  if (path.dirname(realTarget) !== realChanges || path.basename(realTarget) === 'archive') {
    throw new OpsxError(`变更目录越出活跃目录边界：${changeName}`, EXIT.ERROR)
  }
  return realTarget
}

/** 返回目录 dev/ino 身份，用于锁内防目录替换核对。 */
function dirIdentity(dir) {
  const st = lstatSync(dir, { bigint: true })
  if (!st.isDirectory()) throw new OpsxError(`不是真实目录：${dir}`, EXIT.ERROR)
  return `${st.dev}:${st.ino}`
}

/** 与 review-write.mjs 同款的目录锁封装：独占创建 `.review-write.lock` 与 owner 标记。 */
function withLock(changeRoot, action) {
  const beforeId = dirIdentity(changeRoot)
  const lockDir = path.join(changeRoot, LOCK_NAME)
  try {
    mkdirSync(lockDir, { mode: 0o700 })
  } catch (err) {
    if (err.code === 'EEXIST') throw new OpsxError(`写入保护被占用：${lockDir}`, EXIT.BLOCKED)
    throw new OpsxError(`创建写入保护失败：${err.message}`, EXIT.ERROR)
  }
  const ownerPath = path.join(lockDir, 'owner')
  const token = `${process.pid} ${randomUUID()}\n`
  let fd
  try {
    fd = openSync(ownerPath, 'wx', 0o600)
    writeFileSync(fd, token)
    closeSync(fd)
    fd = undefined
  } catch (err) {
    if (fd !== undefined) {
      try { closeSync(fd) } catch { /* 保留原始错误 */ }
      try { unlinkSync(ownerPath) } catch { /* 保留原始错误 */ }
    }
    try { rmdirSync(lockDir) } catch { /* 保留原始错误 */ }
    throw new OpsxError(`初始化写入保护失败：${err.message}`, EXIT.ERROR)
  }
  try {
    if (dirIdentity(changeRoot) !== beforeId) {
      throw new OpsxError('取得写入保护时变更目录实例已变化', EXIT.BLOCKED)
    }
    return action()
  } finally {
    if (readFileSync(ownerPath, 'utf8') !== token) {
      throw new OpsxError('无法确认写入保护持有者', EXIT.ERROR)
    }
    unlinkSync(ownerPath)
    rmdirSync(lockDir)
  }
}

/** 同目录临时文件加 rename 原子替换。 */
function atomicWriteFile(filePath, content) {
  const tmp = `${filePath}.tmp.${randomUUID()}`
  try {
    writeFileSync(tmp, content, { flag: 'wx', mode: 0o600 })
    renameSync(tmp, filePath)
  } finally {
    try { unlinkSync(tmp) } catch (err) { if (err.code !== 'ENOENT') throw err }
  }
}

const readState = readOpsxState

/** 在已持锁前提下替换状态文件。 */
function writeStateUnlocked(changeRoot, state) {
  prepareOpsxState(changeRoot, state)(atomicWriteFile)
}

/** 调用 review-write.mjs snapshot 获取规划文件哈希与 taskContent 哈希。 */
function capturePlanningSnapshot(changeRoot) {
  const res = spawnSync(process.execPath, [REVIEW_WRITE_BIN, 'snapshot', changeRoot], {
    encoding: 'utf8',
    env: CLI_ENV,
  })
  if (res.status !== 0) {
    throw new OpsxError(`获取规划快照失败：${(res.stderr || res.stdout || '').trim()}`, EXIT.ERROR)
  }
  return JSON.parse(res.stdout)
}

/** 通过既有写入入口共享目录锁，避免 CLI 和写入端重复持锁。 */
function reviewWrite(verb, changeRoot, request, extra = []) {
  const result = spawnSync(process.execPath, [REVIEW_WRITE_BIN, verb, changeRoot, ...extra], {
    encoding: 'utf8', env: CLI_ENV, input: request && JSON.stringify(request), maxBuffer: 8 * 1024 * 1024,
  })
  if (result.error || result.status !== 0) {
    throw new OpsxError((result.stderr || result.stdout || result.error?.message || '评审写入入口失败').trim(), result.status === 1 ? EXIT.BLOCKED : EXIT.ERROR)
  }
  return JSON.parse(result.stdout)
}

function publicationArgs(command, argv) {
  const { positionals, flags } = parseArgs(argv, new Set(['--repo', ...(command === 'quality-publish' ? ['--base', '--since'] : [])]))
  if (positionals.length !== 1) throw new OpsxError(`用法：opsx ${command} <change> [--repo <dir>]`)
  const [change] = positionals
  const repo = resolveRepoRoot(flags['--repo'])
  const root = resolveActiveChangeRoot(repo, change)
  return { change, repo, root, flags }
}

function publicationInput(validate) {
  return validatedPublication(() => {
    const buffer = Buffer.alloc(PUBLISH_MAX_BYTES + 1)
    let size = 0
    while (size < buffer.length) {
      const count = readSync(0, buffer, size, buffer.length - size, null)
      if (!count) break
      size += count
    }
    if (size > PUBLISH_MAX_BYTES) throw new Error('JSON 输入超过 512 KiB 上限')
    const json = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size))
    return validate(JSON.parse(json))
  })
}

function validatedPublication(validate) {
  try { return validate() } catch (error) {
    throw new OpsxError(error.message, EXIT.BLOCKED)
  }
}

function cmdReviewPublish(argv) {
  const { change, root } = publicationArgs('review-publish', argv)
  const state = readState(root)
  const input = publicationInput(input => {
    const { roles, rerun = roles, round, expected, baselineSequence } = input
    if (!expected?.planning || !/^[a-f0-9]{64}$/.test(expected.taskContent) || !Number.isSafeInteger(baselineSequence) || baselineSequence < 0) {
      throw new Error('缺少分发前评审快照或登记基线序号，请按新输入重走评审')
    }
    if (!Array.isArray(roles) || !roles.length || new Set(roles).size !== roles.length || roles.some(role => !TECHNICAL_ROLES.includes(role)) || !/^R[1-9]\d*$/.test(round)) {
      throw new Error('评审维度或轮次无效')
    }
    if (!Array.isArray(rerun) || !rerun.length || new Set(rerun).size !== rerun.length || rerun.some(role => !roles.includes(role))) throw new Error('重跑维度无效')
    if (input.tier !== undefined && !['MVP', 'L1', 'L2', 'L3'].includes(input.tier)) throw new Error('技术评审分级无效')
    const fact = preReview(root, undefined, { forPublication: true })
    const versioned = fact.decision !== 'legacy'
    if (versioned && (fact.decision !== 'required' || fact.previous !== input.previous || expected.previous !== fact.previous ||
        input.tier !== fact.tier || JSON.stringify([...roles].sort()) !== JSON.stringify(requiredRoles(fact)))) {
      throw new Error('评审范围或判定已变化，请重新核对')
    }
    if (!versioned && roles.includes('business')) throw new Error('业务复核需要新版判定')
    if (!rerun.includes('business') && input.businessCoverage !== undefined) throw new Error('未重跑业务复核不能提交覆盖')
    const pendingRoles = input.pendingRoles ?? []
    if (!Array.isArray(pendingRoles) || new Set(pendingRoles).size !== pendingRoles.length ||
        pendingRoles.some(k => !roles.includes(k) || rerun.includes(k) || k === 'business') ||
        pendingRoles.length && !(versioned && rerun.includes('business'))) throw new Error('待执行专项与实跑范围不符')
    const old = versioned && reviewScope(planningText(root, 'review-summary.md'))
    const sortedPending = [...pendingRoles].sort()
    const oldSortedPending = old?.pendingRoles ? [...old.pendingRoles].sort() : []
    const resolving = old?.pendingRoles?.length > 0 && old.previous === fact.previous && old.round === round &&
      JSON.stringify(oldSortedPending) === JSON.stringify(sortedPending) && input.closures?.some(c => c.role === 'business')
    const reused = roles.filter(k => !rerun.includes(k) && !pendingRoles.includes(k))
    if (versioned && reused.length) {
      if (reused.some(k => !old?.reports?.[k] || old.pendingRoles.includes(k) || old.reports[k] !== expected.reports[`review/${k}.md`] ||
          !input.reuseBasis?.[k]?.trim())) throw new Error('缺少已执行角色的沿用依据')
    }
    if (input.conditions?.some(c => pendingRoles.includes(c.role))) throw new Error('待执行专项不可提交条件')
    const coverage = rerun.includes('business') ? businessCoverage(input.businessCoverage) : undefined
    const projectKnowledge = normalizeProjectKnowledge(input.projectKnowledge, TECHNICAL_ROLES)
    return { roles, rerun, round, expected, baselineSequence, pendingRoles, resolving, solution: fact.solution, signals: fact.signals, reuseBasis: input.reuseBasis, previous: versioned ? fact.previous : undefined, businessCoverage: coverage, tier: input.tier ?? state?.tier ?? 'MVP',
      findings: normalizeFindings(input.findings, rerun), closures: normalizeTechnicalClosures(input.closures, rerun), conditions: normalizeConditions(input.conditions),
      ...(projectKnowledge !== undefined ? { projectKnowledge } : {}) }
  })
  // resolving 由磁盘上的上次发布推导，不属于请求；中断后重放时它可能变化。
  const receipt = digestText(JSON.stringify({ ...input, resolving: undefined }))
  const diskSummary = planningText(root, 'review-summary.md')
  const reused = input.roles.filter(k => !input.rerun.includes(k) && !input.pendingRoles.includes(k))
  const replaying = Boolean(
    state &&
    diskSummary &&
    !reportCommitted(unsignedReview(diskSummary), state.technicalReview) &&
    reviewReceipt(diskSummary) === receipt,
  )
  let effectiveProjectKnowledge = input.projectKnowledge
  if (state) {
    const priorPK = state.technicalReview?.projectKnowledge ?? null
    if (replaying) {
      if (effectiveProjectKnowledge === undefined && /^## 项目知识输入[ \t]*$/m.test(diskSummary) && priorPK) {
        effectiveProjectKnowledge = priorPK
      }
    } else if (reused.length > 0 || input.resolving) {
      if (priorPK) {
        if (effectiveProjectKnowledge === undefined) {
          effectiveProjectKnowledge = priorPK
        } else if (effectiveProjectKnowledge.batchFingerprint !== priorPK.batchFingerprint) {
          throw new OpsxError('沿用角色或处理业务阻断期间项目知识批次指纹不一致，请按 BR-006 重核业务或全量重跑', EXIT.BLOCKED)
        }
      } else if (effectiveProjectKnowledge !== undefined) {
        throw new OpsxError('原评审批次无项目知识输入，沿用角色或处理业务阻断时禁止新增项目知识批次，请取消沿用并全量重跑', EXIT.BLOCKED)
      }
    }
  }
  const context = reviewWrite('publication-context', root)
  const submitted = input.conditions.filter(item => input.rerun.includes(item.role))
  const conflict = submitted.find(item => context.conditions.some(old =>
    old.id === item.id && (old.role !== item.role || old.finding && old.finding !== item.finding)))
  if (conflict) throw new OpsxError(`评审条件 ID 已属于其他来源：${conflict.id}`, EXIT.BLOCKED)
  const invalidCondition = submitted.find(item => item.status !== '待处理' &&
    !context.conditions.some(old => old.id === item.id))
  if (invalidCondition) throw new OpsxError(`首次上报的评审条件须为待处理：${invalidCondition.id}`, EXIT.BLOCKED)
  const retained = context.conditions.filter(item => input.roles.includes(item.role) && !submitted.some(next => next.id === item.id))
  const conditionLandings = Object.fromEntries(submitted.filter(item => item.landingText).map(item => [item.id, item.landingText]))
  input.conditions = [...submitted, ...retained].map(item => {
    const previous = context.conditions.find(old => old.id === item.id)
    if (item.status === '待处理') return { ...item, location: '' }
    return item.status === '已写入' && previous && (previous.landingChanged || previous.status === '待处理' || previous.location !== item.location) && !conditionLandings[item.id]
      ? { ...item, status: '待处理', location: '' } : item
  })
  const candidate = validatedPublication(() => renderTechnicalReview(change, { ...input, projectKnowledge: effectiveProjectKnowledge }, {
    ...context, conditionReady: input.conditions.every(item => item.status !== '待处理'),
  }))
  const { expected, roles, baselineSequence } = input
  const summary = state ? `${publicationMarker(receipt)}\n${candidate.summary}` : candidate.summary
  const statePatch = {
    technicalReview: {
      findings: findingIndex(candidate.findings),
      counts: candidate.counts,
      ...(effectiveProjectKnowledge ? { projectKnowledge: effectiveProjectKnowledge } : {}),
    },
  }
  const result = reviewWrite('publish', root, { expected, roles, baselineSequence, reports: candidate.reports, summary, receipt, statePatch, conditionLandings, previous: input.previous })
  process.stdout.write(`${JSON.stringify(result)}\n`)
  return EXIT.OK
}

function gateOutput(verb, root, repo, extra = [], allowBlocked = false) {
  const result = spawnSync(process.execPath, [GATE_BIN, verb, root, '--repo', repo, ...extra], { cwd: repo, env: CLI_ENV, encoding: 'utf8' })
  if (result.error || result.status !== 0 && !(allowBlocked && result.status === EXIT.BLOCKED)) throw new OpsxError((result.stderr || result.error?.message || `门禁 ${verb} 无法执行`).trim(), EXIT.ERROR)
  return result.stdout
}

function cmdQualityPublish(argv) {
  const { change, root, repo, flags } = publicationArgs('quality-publish', argv)
  const cleanBaseline = body => body.replace(/^- Baseline Recorded At:.*\n/m, '').trimEnd()
  const field = (body, key) => body.match(new RegExp(`^- ${key}: (\\S+)$`, 'm'))?.[1]
  const { expectedFingerprint, fixedBaseline, findings, evidence, carried, projectKnowledge } = publicationInput(input => {
    if (typeof input.baseline !== 'string' || !field(input.baseline, 'Fingerprint') || !field(input.baseline, 'Base Commit')) throw new Error('双轴发布需要评审前固定的基线')
    if (input.carriedAxis !== undefined && input.carriedAxis !== 'spec-fidelity') throw new Error('只有 Spec Fidelity 可以沿用')
    const carried = input.carriedAxis === 'spec-fidelity'
    const evidence = normalizeQualityEvidence(input.evidence)
    if (carried && evidence['spec-fidelity']) throw new Error('沿用 Spec Fidelity 时不可替换该轴证据')
    const projectKnowledge = normalizeProjectKnowledge(input.projectKnowledge, QUALITY_AXES)
    return { expectedFingerprint: input.expectedFingerprint, carried, evidence, projectKnowledge,
      fixedBaseline: cleanBaseline(input.baseline),
      findings: normalizeFindings(input.findings, carried ? ['standards'] : QUALITY_AXES, { quality: true }) }
  })
  const base = flags['--base'] ?? field(fixedBaseline, 'Base Commit')
  const since = flags['--since'] ?? field(fixedBaseline, 'Delta Since')
  const scope = [...(base ? ['--base', base] : []), ...(since ? ['--since', since] : [])]
  const decisionsBefore = fileHash(root, REVIEW_DECISIONS_FILE)
  return withLock(root, () => {
    const preNow = preReview(root)
    const stateCheck = preNow.decision === 'invalid' ? null : readState(root)
    const reviewDec = evaluateReviewDecisions(root, preNow, planningText(root, 'tasks.md') ?? '', stateCheck)
    if (!reviewDec.valid) throw new OpsxError(`评审跳过决定损坏：${reviewDec.error}`, EXIT.BLOCKED)
    if (reviewDec.fileHash !== decisionsBefore) {
      throw new OpsxError('评审跳过决定在核对期间已变化，请重新核对后发布', EXIT.BLOCKED)
    }
    if (reviewDec.stages.quality.skipEffective) {
      throw new OpsxError('质量评审当前处于人工跳过状态，请先撤回跳过决定后再发布双轴评审报告', EXIT.BLOCKED)
    }
    const baseline = cleanBaseline(gateOutput('baseline', root, repo, scope))
    const fingerprint = field(baseline, 'Fingerprint')
    if (fixedBaseline !== baseline || (expectedFingerprint !== undefined && expectedFingerprint !== fingerprint)) {
      throw new OpsxError('双轴评审的固定范围或指纹已变化，请重新评审', EXIT.BLOCKED)
    }
    if (carried) {
      if (!since || field(baseline, 'Delta Since') !== since) throw new OpsxError('沿用 Spec Fidelity 需要有效的增量基线', EXIT.BLOCKED)
      const check = JSON.parse(gateOutput('check-carried', root, repo, ['--to', fingerprint], true))
      if (check.issues.length) throw new OpsxError(check.issues.join('；'), EXIT.BLOCKED)
    }
    const state = readState(root)
    const reviewDir = path.join(root, 'review')
    if (existsSync(reviewDir) && !lstatSync(reviewDir).isDirectory()) throw new OpsxError('评审报告目录不是普通目录')
    const prior = {}
    for (const role of QUALITY_AXES) {
      const file = path.join(reviewDir, `${role}.md`)
      if (existsSync(file)) {
        if (!lstatSync(file).isFile()) throw new OpsxError(`评审报告不是普通文件：${role}`)
        prior[role] = readFileSync(file, 'utf8')
      }
    }
    const retained = validatedPublication(() => QUALITY_AXES.flatMap(role => qualityHistory(prior[role], role, findings, carried && role === 'spec-fidelity')))
    const all = [...findings, ...retained]
    if (all.length > 100) throw new OpsxError('含历史台账的 findings 超过 100 条', EXIT.BLOCKED)
    // 旧报告可保留开放问题，但不能在沿用时补造具名修复所需的原提交摘要。
    const carriedSpec = carried && reviewReceipt(prior['spec-fidelity'])
    if (state && carriedSpec && state.qualityReview?.reports?.['review/spec-fidelity.md']?.digest !== digestText(prior['spec-fidelity'])) {
      throw new OpsxError('沿用的规格轴缺少原发布依据', EXIT.BLOCKED)
    }
    let effectiveProjectKnowledge = projectKnowledge
    if (state && carried) {
      const priorPK = state.qualityReview?.projectKnowledge ?? null
      if (priorPK) {
        if (effectiveProjectKnowledge === undefined) {
          effectiveProjectKnowledge = priorPK
        } else if (effectiveProjectKnowledge.batchFingerprint !== priorPK.batchFingerprint) {
          throw new OpsxError('沿用 Spec Fidelity 时项目知识批次指纹不一致，请取消沿用并全量重跑双轴评审', EXIT.BLOCKED)
        }
      } else if (effectiveProjectKnowledge !== undefined) {
        throw new OpsxError('原双轴评审无项目知识输入，沿用 Spec Fidelity 时禁止新增项目知识批次，请取消沿用并全量重跑', EXIT.BLOCKED)
      }
    }
    const candidate = validatedPublication(() => renderQualityReview(change, all, baseline, { carried, evidence, prior, projectKnowledge: effectiveProjectKnowledge }))
    const receiptPayload = effectiveProjectKnowledge ? [baseline, all, effectiveProjectKnowledge] : [baseline, all]
    const receipt = publicationMarker(digestText(JSON.stringify(receiptPayload)))
    const reports = Object.entries({ ...candidate.reports, 'code-review-summary': candidate.summary }).map(([name, body]) =>
      [`review/${name}.md`, state ? `${receipt}\n${body}` : body])
    const commit = state && prepareOpsxState(root, { ...state, qualityReview: {
      verdict: candidate.verdict, counts: candidate.counts, fingerprint,
      findings: findingIndex(all), reports: Object.fromEntries([
        ...(carriedSpec ? [['review/spec-fidelity.md', state.qualityReview.reports['review/spec-fidelity.md']]] : []),
        ...reports.map(([file, body]) => [file, { digest: digestText(body) }]),
      ]),
      ...(effectiveProjectKnowledge ? { projectKnowledge: effectiveProjectKnowledge } : {}),
    } })
    try { mkdirSync(reviewDir) } catch (error) { if (error.code !== 'EEXIST') throw error }
    if (!lstatSync(reviewDir).isDirectory()) throw new OpsxError('评审报告目录不是普通目录')
    for (const [file, body] of reports) atomicWriteFile(path.join(root, file), body)
    if (commit && process.env.OPSX_FAULT_INJECT === 'before-state-commit') throw new OpsxError('故障注入：before-state-commit', EXIT.BLOCKED)
    if (commit) commit(atomicWriteFile)
    process.stdout.write(`${JSON.stringify({ verdict: candidate.verdict, fingerprint })}\n`)
    return EXIT.OK
  })
}

function cmdVerifyPublish(argv) {
  const { change, root, repo } = publicationArgs('verify-publish', argv)
  const input = publicationInput(value => {
    const { expected, expectedFingerprint } = value
    if (!expected?.planning || !expected?.reports || !/^git-tree:[0-9a-f]{40,64}$/.test(expectedFingerprint)) {
      throw new Error('验证发布需要开始核对时固定的快照和指纹')
    }
    return { ...normalizeVerification(value), expected, expectedFingerprint }
  })
  const { expected, expectedFingerprint } = input
  const facts = JSON.parse(gateOutput('facts', root, repo))
  const fingerprint = facts.verification.expectedFingerprint
  if (fingerprint !== expectedFingerprint) throw new OpsxError('实现指纹与 verify 核对版本不匹配', EXIT.BLOCKED)
  const { conditions, mvp } = reviewWrite('publication-context', root, undefined, ['--verify'])
  if (Object.entries(mvp.planning).some(([file, sha]) => sha !== expected.planning[file])) {
    throw new OpsxError('锁或写码前估算所在的规划与 verify 核对版本不匹配', EXIT.BLOCKED)
  }
  const measured = Boolean(mvp.present && mvp.estimate)
  if (measured !== (input.mvpActual !== undefined)) {
    throw new OpsxError(measured ? '有 MVP 锁且有写码前估算，须提交 mvpActual' : '没有 MVP 锁或写码前估算，不接受 mvpActual', EXIT.BLOCKED)
  }
  const issues = [...input.issues, ...facts.archive.evidence.issues.map(message => ({ severity: 'CRITICAL', message }))]
  const comparison = mvp.present ? { estimate: mvp.estimate, limits: mvp.limits, actual: input.mvpActual } : null
  const candidate = renderVerification(change, { ...input, issues, conditions, fingerprint, comparison })
  const statePatch = { verification: {} }
  const state = readState(root)
  const marked = state ? `${publicationMarker(digestText(JSON.stringify([expected, candidate.report])))}\n${candidate.report}` : candidate.report
  reviewWrite('verify', root, {
    expected, repo, report: marked, fingerprint, statePatch,
    conditions: conditions.map(item => ({ id: item.id, closed: item.current, handling: item.handling })),
  })
  process.stdout.write(`${JSON.stringify({ verdict: candidate.verdict, criticalCount: candidate.criticalCount, fingerprint })}\n`)
  return EXIT.OK
}

/** 格式化当天 YYYY-MM-DD 日期。 */
function todayDate() {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** 简易选项解析（避免外部依赖，保留位置参数与键值标志）。 */
function parseArgs(argv, valueFlags = new Set(), boolFlags = new Set()) {
  const positionals = []
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (valueFlags.has(token)) {
      const next = argv[++i]
      if (next === undefined) throw new OpsxError(`参数 ${token} 缺少取值`, EXIT.ERROR)
      flags[token] = next
    } else if (boolFlags.has(token)) {
      flags[token] = true
    } else if (token.startsWith('--')) {
      throw new OpsxError(`未知参数：${token}`, EXIT.ERROR)
    } else {
      positionals.push(token)
    }
  }
  return { positionals, flags }
}

/** 封装 `opsx init <change> [--task <id>] [--repo <dir>]`。 */
function cmdInit(argv) {
  const { positionals, flags } = parseArgs(argv, new Set(['--task', '--repo']))
  if (positionals.length !== 1) {
    throw new OpsxError('用法：opsx init <change> [--task <id>] [--repo <dir>]', EXIT.ERROR)
  }
  const changeName = assertSafeId(positionals[0], '变更名')
  if (changeName === 'archive') throw new OpsxError('变更名不能为 archive', EXIT.ERROR)
  const taskId = flags['--task'] !== undefined ? assertSafeTaskId(flags['--task']) : null
  const repoRoot = resolveRepoRoot(flags['--repo'])

  const changesDir = path.join(repoRoot, 'openspec', 'changes')
  mkdirSync(changesDir, { recursive: true })
  const changeDir = path.join(changesDir, changeName)
  if (existsSync(changeDir)) {
    throw new OpsxError(`变更已存在：${changeName}`, EXIT.ERROR)
  }

  // 优先调用原生 openspec new change（禁用 shell: true）；若本机无 openspec 则降级直接建骨架。
  const cliRes = spawnSync('openspec', ['new', 'change', changeName], {
    cwd: repoRoot,
    env: CLI_ENV,
    encoding: 'utf8',
  })
  if (cliRes.error && cliRes.error.code === 'ENOENT') {
    mkdirSync(changeDir, { recursive: true })
    writeFileSync(
      path.join(changeDir, '.openspec.yaml'),
      `schema: spec-driven\ncreated: ${todayDate()}\n`,
      'utf8'
    )
  } else if (cliRes.status !== 0) {
    throw new OpsxError(`openspec new change 失败：${(cliRes.stderr || cliRes.stdout || '').trim()}`, EXIT.ERROR)
  }

  const changeRoot = resolveActiveChangeRoot(repoRoot, changeName)
  // 在 .openspec.yaml 写入 opsx_managed: true，防止受管变更缺失 state.json 时静默降级。
  const metaPath = path.join(changeRoot, '.openspec.yaml')
  const metaRaw = existsSync(metaPath)
    ? readFileSync(metaPath, 'utf8')
    : `schema: spec-driven\ncreated: ${todayDate()}\n`
  const metaWithFlag = /^opsx_managed:/m.test(metaRaw)
    ? metaRaw
    : `${metaRaw.trimEnd()}\nopsx_managed: true\n`
  atomicWriteFile(metaPath, metaWithFlag)

  // 生成增强骨架 proposal.md（含任务号、摘要行、第一性原理分析区块）与初始 design.md（含方案对比骨架）。
  const taskLine = taskId ? `云舟任务：${taskId}\n\n` : ''
  const proposalPath = path.join(changeRoot, 'proposal.md')
  if (!existsSync(proposalPath)) {
    writeFileSync(
      proposalPath,
      `> 一句话：<简述本次变更解决的问题与交付成果>\n\n${taskLine}## Why\n\n<说明问题背景与业务痛点>\n\n## 第一性原理分析\n\n### 表面需求 vs 底层问题\n\n- 表面需求：<描述>\n- 底层问题：<描述>\n\n### 基本约束\n\n- <不可绕过的约束>\n\n### 必要性验证\n\n- 必要性结论：<必须做 / 暂缓>\n\n## What Changes\n\n1. <核心改动>\n\n## Capabilities\n\n### New Capabilities\n\n- <能力名>\n\n## Impact\n\n- <影响模块与测试范围>\n`,
      'utf8'
    )
  }

  const designPath = path.join(changeRoot, 'design.md')
  if (!existsSync(designPath)) {
    writeFileSync(
      designPath,
      `## Context\n\n<上下文>\n\n## Goals / Non-Goals\n\n**Goals:**\n- <目标>\n\n**Non-Goals:**\n- <非目标>\n\n## 候选方案交叉验证矩阵\n\n| 维度 | 方案 MVP（推荐） | 方案 B |\n|---|---|---|\n| 成本 | <评估> | <评估> |\n\n### 推荐方案及决策依据\n\n- **推荐**：方案 MVP（方案类型为 MVP）。\n\n## Decisions\n\n- <关键决策>\n\n## 测试 Seam 决策\n\n- <公共边界与测试分类>\n`,
      'utf8'
    )
  }

  const snap = capturePlanningSnapshot(changeRoot)
  withLock(changeRoot, () => {
    writeStateUnlocked(changeRoot, {
      schemaVersion: 1,
      changeName,
      taskId,
      tier: null,
      planningHashes: snap.planning,
      taskContentHash: snap.taskContent,
      approval: null,
      slices: {},
    })
  })
  process.stdout.write(JSON.stringify({ ok: true, change: changeName, changeRoot, taskId }) + '\n')
  return EXIT.OK
}

/** 封装 `opsx status [change] [--json] [--repo <dir>]`，复用 progress.mjs。 */
function cmdStatus(argv) {
  const { positionals, flags } = parseArgs(argv, new Set(['--repo']), new Set(['--json']))
  if (positionals.length > 1) {
    throw new OpsxError('用法：opsx status [change] [--json] [--repo <dir>]', EXIT.ERROR)
  }
  const changeName = positionals[0] ? assertSafeId(positionals[0], '变更名') : null
  const repoRoot = resolveRepoRoot(flags['--repo'])

  // 若指定了单变更，按 JSON 读取后过滤输出，避免重复实现推导规则。
  const wantJson = Boolean(flags['--json'])
  const runProgress = (extraArgs) =>
    spawnSync(process.execPath, [PROGRESS_BIN, ...extraArgs], {
      cwd: repoRoot,
      env: CLI_ENV,
      encoding: 'utf8',
    })

  const baseArgs = (wantJson || changeName) ? ['--json'] : []
  let res = runProgress(baseArgs)
  // 当从源码仓直接运行且默认门禁位于项目检出内时，若 ~/.tigger/skills 已安装则委托可信安装副本。
  const installedGate = path.join(homedir(), '.tigger/skills/openspec-technical-review/scripts/implementation-gate.mjs')
  if (res.status !== 0 && existsSync(installedGate) && (res.stderr || res.stdout).includes('安装来源无法核验')) {
    res = runProgress([...baseArgs, '--gate', installedGate])
  }
  if (res.status !== 0) {
    throw new OpsxError((res.stderr || res.stdout || 'progress.mjs 执行失败').trim(), EXIT.ERROR)
  }

  if (!changeName) {
    process.stdout.write(res.stdout)
    return EXIT.OK
  }
  const parsed = JSON.parse(res.stdout)
  const item = (parsed.active || []).find(entry => entry.change === changeName)
  if (!item) {
    throw new OpsxError(`未找到活跃变更：${changeName}`, EXIT.ERROR)
  }
  if (wantJson) {
    process.stdout.write(`${JSON.stringify(item, null, 2)}\n`)
  } else {
    process.stdout.write(
      `变更：${item.change} | 分级：${item.tier ?? '未判定'} | 阶段：${item.stage} | 任务：${item.tasks.done}/${item.tasks.total} | 下一步：${item.next}\n`
    )
  }
  return EXIT.OK
}

/** 只替换分级行，原样保留其他正文和行尾。 */
function submitDecision(root, candidate, before, state) {
  const { line, previous } = candidate ?? {}
  const old = preReview(root)
  if (previous === undefined || old.previous !== previous || !old.planningHash ||
    !/^评审依据版本：1[ \t]*$/m.test(planningText(root, 'proposal.md')) ||
    planningText(root, 'proposal.md').match(/^评审依据版本[:：]/gm)?.length !== 1 || old.managed && !state) {
    throw new OpsxError('缺少提案标记、规划不完整或原判定已变化，请重新核对', EXIT.BLOCKED)
  }
  const parsed = validatedPublication(() => parseDecision(line, old.planningHash))
  const summary = planningText(root, 'review-summary.md')
  const reviewed = reviewScope(summary)
  if (state && reviewed && /^定稿轮：R\d+$/m.test(summary) && reviewed.planningHash !== old.planningHash) {
    const updates = state.planningUpdates ?? []
    if (updates[updates.length - 1]?.version !== old.planningHash) {
      throw new OpsxError('定稿后须先运行 opsx diff-check 登记规划差异', EXIT.BLOCKED)
    }
  }
  const overview = planningText(root, 'overview.md') ?? ''
  const pattern = /^[ \t]*>?[ \t]*分级[ \t]*[:：][^\r\n]*/gm
  const count = overview.match(pattern)?.length ?? 0
  if (count > 1 || (parsed.decision === 'exempt' && (before.reports['review-summary.md'] || state?.technicalReview || state?.approval))) {
    throw new OpsxError('重复分级行或免审与已有评审、批准冲突', EXIT.BLOCKED)
  }
  const updated = count ? overview.replace(pattern, () => line) : `${line}\n${overview}`
  return withLock(root, () => {
    const now = capturePlanningSnapshot(root)
    if (JSON.stringify(now) !== JSON.stringify(before) || preReview(root).previous !== previous ||
        JSON.stringify(readState(root)) !== JSON.stringify(state) || (planningText(root, 'overview.md') ?? '') !== overview) {
      throw new OpsxError('检查期间规划、判定或发布版本已变化', EXIT.BLOCKED)
    }
    const commit = state && prepareOpsxState(root, { ...state, tier: parsed.tier, preReview: decisionRecord(line, old.planningHash) })
    atomicWriteFile(path.join(root, 'overview.md'), updated)
    if (commit && process.env.OPSX_FAULT_INJECT === 'after-tier-line') throw new OpsxError('写行后中断，请核实候选并显式重提', EXIT.BLOCKED)
    if (commit) commit(atomicWriteFile)
    return preReview(root)
  })
}

/** 无候选只读。不能用候选方案中出现的 MVP 字样签发免审。 */
function cmdCheckPlan(argv) {
  const { positionals, flags } = parseArgs(argv, new Set(['--repo']), new Set(['--pre-review']))
  if (positionals.length !== 1) {
    throw new OpsxError('用法：opsx check-plan <change> [--pre-review] [--repo <dir>]', EXIT.ERROR)
  }
  const changeName = assertSafeId(positionals[0], '变更名')
  const repoRoot = resolveRepoRoot(flags['--repo'])
  const changeRoot = resolveActiveChangeRoot(repoRoot, changeName)

  // 若存在 .opsx/state.json，先行校验其合法性（非软链接、≤ 64 KiB、有效 JSON）。
  const existingState = readState(changeRoot)

  const before = flags['--pre-review'] ? capturePlanningSnapshot(changeRoot) : null
  const proposalPath = path.join(changeRoot, 'proposal.md')
  const designPath = path.join(changeRoot, 'design.md')
  const issues = []
  if (!existsSync(proposalPath) || !readFileSync(proposalPath, 'utf8').trim()) {
    issues.push('缺少或为空：proposal.md')
  }
  if (!existsSync(designPath) || !readFileSync(designPath, 'utf8').trim()) {
    issues.push('缺少或为空：design.md')
  }
  if (issues.length) {
    process.stderr.write(`规划检查未通过：\n- ${issues.join('\n- ')}\n`)
    return EXIT.BLOCKED
  }

  const proposalText = readFileSync(proposalPath, 'utf8')
  const designText = readFileSync(designPath, 'utf8')
  if (!proposalText.includes('第一性原理分析')) issues.push('proposal.md 缺少「第一性原理分析」区块')
  if (!designText.includes('推荐方案')) issues.push('design.md 缺少「推荐方案」区块')

  // 运行 STE 检查（禁用 shell: true）。
  const steRes = spawnSync(process.execPath, [STE_LINT_BIN, 'check', changeRoot, '--repo', repoRoot], {
    cwd: repoRoot,
    env: CLI_ENV,
    encoding: 'utf8',
  })
  if (steRes.status === 2) {
    throw new OpsxError(`ste-lint 执行错误：${(steRes.stderr || steRes.stdout).trim()}`, EXIT.ERROR)
  }
  if (steRes.status !== 0) {
    issues.push(`STE 检查存在阻断项：${(steRes.stdout || steRes.stderr).trim()}`)
  }

  // 运行 change-model 检查（禁用 shell: true）。
  const cmRes = spawnSync(process.execPath, [CHANGE_MODEL_BIN, 'check', changeRoot, '--repo', repoRoot], {
    cwd: repoRoot,
    env: CLI_ENV,
    encoding: 'utf8',
  })
  if (cmRes.status === 2) {
    throw new OpsxError(`change-model 检查执行错误：${(cmRes.stderr || cmRes.stdout).trim()}`, EXIT.ERROR)
  }
  if (cmRes.status !== 0) {
    issues.push(`change-model 检查存在阻断项：${(cmRes.stdout || cmRes.stderr).trim()}`)
  }

  if (issues.length) {
    process.stderr.write(`规划检查未通过：\n- ${issues.join('\n- ')}\n`)
    return EXIT.BLOCKED
  }

  const fact = before ? submitDecision(changeRoot, publicationInput(value => value), before, existingState) : preReview(changeRoot)
  if (fact.decision === 'invalid' || fact.decision === 'legacy' && fact.needsReview) {
    throw new OpsxError(`${fact.reason}，请补查后提交明确判定`, EXIT.BLOCKED)
  }
  const decisions = evaluateReviewDecisions(changeRoot, fact, planningText(changeRoot, 'tasks.md') ?? '', existingState)
  if (!decisions.valid) {
    throw new OpsxError(`评审跳过决定损坏：${decisions.error}`, EXIT.BLOCKED)
  }
  const exempt = fact.decision === 'exempt'
  const techSkipped = Boolean(decisions.stages.technical.skipEffective)
  const next = (exempt || techSkipped) ? `/opsx:apply ${changeName}` : fact.needsReview ? `/opsx:review ${changeName}` : `opsx status ${changeName}`
  process.stdout.write(JSON.stringify({ ok: true, change: changeName, ...fact, exempt, reviewDecisions: decisions, next }) + '\n')
  return EXIT.OK
}

/** 调用 review-write.mjs plan-check --pre-sign 核对评审结论、条件状态、无待完成撤销与已评审规划输入。 */
function runPreSignPlanCheck(changeRoot) {
  const res = spawnSync(process.execPath, [REVIEW_WRITE_BIN, 'plan-check', changeRoot, '--pre-sign'], {
    encoding: 'utf8',
    env: CLI_ENV,
  })
  let parsed = null
  try { parsed = JSON.parse(res.stdout || '{}') } catch { /* 下方统一处理非 JSON 错误 */ }
  if (!parsed || parsed.command !== 'plan-check') {
    throw new OpsxError(`plan-check --pre-sign 执行失败：${(res.stderr || res.stdout || '').trim()}`, EXIT.BLOCKED)
  }
  if (!parsed.applicable) {
    throw new OpsxError('未找到 review-summary.md，不能执行 opsx approve', EXIT.BLOCKED)
  }
  if (parsed.verdict === 'BLOCKED' || (Array.isArray(parsed.issues) && parsed.issues.length > 0)) {
    throw new OpsxError(`评审前置核对未通过：${(parsed.issues || []).join('；') || 'BLOCKED'}`, EXIT.BLOCKED)
  }
  return parsed
}

/** 比较两份快照的规划文件哈希、任务内容哈希与 review-summary.md 哈希是否完全一致。 */
function snapshotsMatchForApproval(a, b) {
  if (a.directory.dev !== b.directory.dev || a.directory.ino !== b.directory.ino || a.directory.path !== b.directory.path) return false
  const keysA = Object.keys(a.planning).sort()
  const keysB = Object.keys(b.planning).sort()
  if (keysA.length !== keysB.length) return false
  if (!keysA.every((k, i) => k === keysB[i] && a.planning[k] === b.planning[k])) return false
  if (a.taskContent !== b.taskContent || a.previous !== b.previous) return false
  if (a.previous && JSON.stringify(a.reports) !== JSON.stringify(b.reports)) return false
  if (a.reports['review-summary.md'] !== b.reports['review-summary.md']) return false
  if (a.decisions !== b.decisions || a.instanceId !== b.instanceId) return false
  return true
}

/** 直接从控制终端 /dev/tty 展示提示并读取一行文本（支持自定义字节上限）。 */
function promptLineOnTty(promptText, command, maxBytes = 2048) {
  let fd
  try {
    fd = openSync('/dev/tty', 'r+')
  } catch {
    throw new OpsxError(`无法打开控制终端 /dev/tty；请在真实交互终端中运行 opsx ${command}`, EXIT.BLOCKED)
  }
  try {
    writeFileSync(fd, promptText, 'utf8')
    const chunks = []
    const buf = Buffer.alloc(1)
    while (true) {
      const n = readSync(fd, buf, 0, 1, null)
      if (n === 0) break
      if (buf[0] === 0x0a) break
      if (buf[0] === 0x0d) continue
      chunks.push(Buffer.from(buf))
      if (chunks.length >= maxBytes) break
    }
    return Buffer.concat(chunks).toString('utf8').trim()
  } finally {
    closeSync(fd)
  }
}

/**
 * 封装 `opsx review-decision <change> [--repo <dir>]`：
 * 严禁任何跳过/阶段/原因/免确认命令行快捷开关与环境变量后门。
 * 交互终端走 /dev/tty 选择；非交互仅接受带 expected CAS 与结构化 dialogue source 的 stdin JSON（≤ 64 KiB）。
 */
function cmdReviewDecision(argv) {
  const { positionals, flags } = parseArgs(argv, new Set(['--repo']))
  if (positionals.length !== 1) {
    throw new OpsxError('用法：opsx review-decision <change> [--repo <dir>]（禁止快捷开关，非交互经 stdin 传入 JSON）', EXIT.ERROR)
  }
  const changeName = assertSafeId(positionals[0], '变更名')
  const repoRoot = resolveRepoRoot(flags['--repo'])
  const changeRoot = resolveActiveChangeRoot(repoRoot, changeName)

  let req
  if (process.stdin.isTTY && process.stdout.isTTY) {
    const preBefore = preReview(changeRoot)
    if (preBefore.decision === 'invalid') throw new OpsxError(preBefore.reason, EXIT.BLOCKED)
    if (preBefore.decision === 'legacy') {
      throw new OpsxError('存量变更缺少有效新版判定，不可使用 review-skip，请先运行 /opsx:update 补齐新版判定或直接申请 manual-archive', EXIT.BLOCKED)
    }
    const stateBefore = readState(changeRoot)
    const evalBefore = evaluateReviewDecisions(changeRoot, preBefore, planningText(changeRoot, 'tasks.md') ?? '', stateBefore)
    if (!evalBefore.valid) throw new OpsxError(`评审跳过决定损坏：${evalBefore.error}`, EXIT.BLOCKED)
    const expected = {
      dirIdentity: dirIdentity(changeRoot),
      planningHash: preBefore.planningHash,
      previous: preBefore.previous,
      sequence: evalBefore.sequence,
      instanceId: evalBefore.instanceId,
      decisionsHash: evalBefore.fileHash,
    }
    const prompt = [
      `变更：${changeName}（分级：${preBefore.tier}）`,
      `技术评审：默认${evalBefore.stages.technical.requiredByRule ? '必评' : '免审'}，当前${evalBefore.stages.technical.skipEffective ? '已跳过' : '未跳过'}`,
      `质量评审：有效${evalBefore.stages.quality.requiredByRule ? '必需' : '推荐'}，当前${evalBefore.stages.quality.skipEffective ? '已跳过' : '未跳过'}`,
      '请输入操作与阶段（例如 skip technical / skip quality / skip both / revoke technical / revoke quality / revoke both，直接回车取消）：\n',
    ].join('\n')
    const answer = promptLineOnTty(prompt, 'review-decision', 1024)
    if (!answer) throw new OpsxError('已取消操作', EXIT.BLOCKED)
    const parts = answer.split(/\s+/)
    if (parts.length !== 2 || !['skip', 'revoke'].includes(parts[0]) || !['technical', 'quality', 'both'].includes(parts[1])) {
      throw new OpsxError(`无效输入：${answer}（期望格式：<skip|revoke> <technical|quality|both>）`, EXIT.BLOCKED)
    }
    const stages = parts[1] === 'both' ? ['technical', 'quality'] : [parts[1]]
    let actor
    try { actor = terminalUser(repoRoot) } catch { actor = process.env.USER || 'tty-user' }
    try {
      req = buildTtyDecisionRequest({ action: parts[0], stages, actor, userQuote: answer, expected })
    } catch (err) {
      throw new OpsxError(err.message, EXIT.BLOCKED)
    }
  } else {
    try {
      const rawText = readStdinLimited(REQUEST_MAX_BYTES, 'review-decision 请求')
      req = validateDecisionRequest(JSON.parse(rawText))
    } catch (err) {
      throw new OpsxError(err instanceof ReviewDecisionError ? err.message : `无效的 review-decision JSON 输入：${err.message}`, EXIT.BLOCKED)
    }
  }

  const output = withLock(changeRoot, () => {
    if (dirIdentity(changeRoot) !== req.expected.dirIdentity) {
      throw new OpsxError('变更目录实例在读取后已变化，请重新核对后重试', EXIT.BLOCKED)
    }
    const pre = preReview(changeRoot)
    if (pre.decision === 'invalid') throw new OpsxError(pre.reason, EXIT.BLOCKED)
    if (pre.decision === 'legacy') {
      throw new OpsxError('存量变更缺少有效新版判定，不可使用 review-skip，请先运行 /opsx:update 补齐新版判定或直接申请 manual-archive', EXIT.BLOCKED)
    }
    if (pre.planningHash !== req.expected.planningHash || pre.previous !== req.expected.previous) {
      throw new OpsxError('规划或默认分级判定在读取后已变化，请重新核对后重试', EXIT.BLOCKED)
    }
    let state = null
    try { state = readState(changeRoot) } catch (err) { throw new OpsxError(err.message, EXIT.BLOCKED) }
    const tasksText = planningText(changeRoot, 'tasks.md') ?? ''
    const evalNow = evaluateReviewDecisions(changeRoot, pre, tasksText, state)
    if (!evalNow.valid) throw new OpsxError(`评审跳过决定损坏：${evalNow.error}`, EXIT.BLOCKED)
    if (evalNow.instanceStatus === 'corrupted') {
      throw new OpsxError(`.openspec.yaml 实例标识损坏，拒绝写入决定`, EXIT.BLOCKED)
    }
    if (evalNow.exists && !evalNow.identityMatch) {
      throw new OpsxError(`决定记录身份与当前变更不匹配：${evalNow.identityError}`, EXIT.BLOCKED)
    }
    if (req.expected.instanceId !== null && evalNow.instanceId !== req.expected.instanceId) {
      throw new OpsxError('变更实例标识与预期不符，请重新核对后重试', EXIT.BLOCKED)
    }

    const parsedNow = readReviewDecisions(changeRoot)
    if (evalNow.sequence !== req.expected.sequence) {
      const lastRec = parsedNow.data?.records?.[parsedNow.data.records.length - 1]
      if (evalNow.sequence === req.expected.sequence + 1 && sameDecisionIntent(lastRec, req, pre.planningHash, pre.previous)) {
        return {
          ok: true,
          change: changeName,
          action: req.action,
          stages: req.stages,
          sequence: evalNow.sequence,
          instanceId: evalNow.instanceId,
          effectiveDigest: evalNow.effectiveDigest,
          idempotent: true,
        }
      }
      throw new OpsxError('决定记录在读取后已变化（CAS 冲突），请重新核对后重试', EXIT.BLOCKED)
    }
    if (req.expected.decisionsHash !== undefined && evalNow.fileHash !== req.expected.decisionsHash) {
      throw new OpsxError('决定文件摘要在读取后已变化（CAS 冲突），请重新核对后重试', EXIT.BLOCKED)
    }

    if (req.action === 'skip') {
      const technicalWillBeSkipped = req.stages.includes('technical') || evalNow.stages.technical.skipEffective
      const effQualReq = computeEffectiveQualityRequired({
        defaultQualityRequired: evalNow.stages.quality.defaultRequiredByRule,
        technicalRequiredByRule: pre.decision === 'required',
        technicalWillBeSkipped,
      })
      const conflicts = []
      if (req.stages.includes('technical')) {
        if (evalNow.stages.technical.hasExistingFacts) {
          conflicts.push(`technical 已有评审事实（${evalNow.stages.technical.existingFacts.join('、')}）`)
        } else if (pre.decision !== 'required') {
          conflicts.push('technical 已规则免审，无需跳过')
        } else if (evalNow.stages.technical.skipEffective) {
          conflicts.push('technical 已存在生效跳过决定')
        }
      }
      if (req.stages.includes('quality')) {
        if (evalNow.stages.quality.hasExistingFacts) {
          conflicts.push(`quality 已有评审事实（${evalNow.stages.quality.existingFacts.join('、')}）`)
        } else if (!effQualReq) {
          conflicts.push('quality 当前仅推荐（非必需），无需跳过')
        } else if (evalNow.stages.quality.skipEffective) {
          conflicts.push('quality 已存在生效跳过决定')
        }
      }
      if (conflicts.length > 0) {
        throw new OpsxError(`拒绝跳过决定（整批原子校验未通过）：${conflicts.join('；')}`, EXIT.BLOCKED)
      }
    } else {
      const conflicts = []
      for (const stage of req.stages) {
        if (!evalNow.stages[stage].skipEffective) {
          conflicts.push(`${stage} 当前没有生效的跳过决定`)
        }
      }
      if (conflicts.length > 0) {
        throw new OpsxError(`拒绝撤回决定：${conflicts.join('；')}`, EXIT.BLOCKED)
      }
    }

    // 双文件单提交点：第一步先确保 .openspec.yaml 存在 opsx_instance_id（绝不改写既有行），第二步原子替换 review-decisions.json。
    let instanceId
    try {
      instanceId = ensureInstanceIdUnlocked(changeRoot, atomicWriteFile).instanceId
    } catch (err) {
      throw new OpsxError(err.message, EXIT.BLOCKED)
    }
    if (process.env.OPSX_FAULT_INJECT === 'after-instance-id') {
      throw new OpsxError('故障注入：after-instance-id（已写 opsx_instance_id，未写 review-decisions.json）', EXIT.BLOCKED)
    }

    const nextSeq = evalNow.sequence + 1
    const nextRecord = {
      seq: nextSeq,
      action: req.action,
      stages: req.stages,
      planningHash: pre.planningHash,
      previous: pre.previous,
      recordedAt: new Date().toISOString(),
      source: req.source,
    }
    const nextPayload = {
      version: 1,
      changeName: logicalChangeName(changeRoot),
      instanceId,
      sequence: nextSeq,
      records: [...(parsedNow.data?.records ?? []), nextRecord],
    }
    const body = `${JSON.stringify(nextPayload, null, 2)}\n`
    if (Buffer.byteLength(body, 'utf8') > DECISION_MAX_BYTES) {
      throw new OpsxError(`${REVIEW_DECISIONS_FILE} 超过 64 KiB 上限，拒绝截断写入`, EXIT.BLOCKED)
    }
    try {
      resolveRegularPath(changeRoot, REVIEW_DECISIONS_FILE)
    } catch (err) {
      throw new OpsxError(err.message, EXIT.BLOCKED)
    }
    atomicWriteFile(path.join(changeRoot, REVIEW_DECISIONS_FILE), body)

    const after = evaluateReviewDecisions(changeRoot, pre, tasksText, state)
    return {
      ok: true,
      change: changeName,
      action: req.action,
      stages: req.stages,
      sequence: nextSeq,
      instanceId,
      effectiveDigest: after.effectiveDigest,
      idempotent: false,
    }
  })

  process.stdout.write(`${JSON.stringify(output)}\n`)
  return EXIT.OK
}

/** 直接从控制终端 /dev/tty 展示提示并读取一行确认码，不经管道读取。 */
function promptOnTty(promptText, command = 'approve') {
  let fd
  try {
    fd = openSync('/dev/tty', 'r+')
  } catch {
    throw new OpsxError(`无法打开控制终端 /dev/tty；请在真实交互终端中运行 opsx ${command}`, EXIT.BLOCKED)
  }
  try {
    writeFileSync(fd, promptText, 'utf8')
    const chunks = []
    const buf = Buffer.alloc(1)
    while (true) {
      const n = readSync(fd, buf, 0, 1, null)
      if (n === 0) break
      if (buf[0] === 0x0a) break // LF
      if (buf[0] === 0x0d) continue // CR
      chunks.push(Buffer.from(buf))
      if (chunks.length >= 128) break
    }
    return Buffer.concat(chunks).toString('utf8').trim()
  } finally {
    closeSync(fd)
  }
}

function terminalUser(repoRoot) {
  const local = spawnSync('git', ['-C', repoRoot, 'config', 'user.name'], { encoding: 'utf8', env: CLI_ENV })
  const name = local.stdout?.trim()
  if (local.status !== 0 || !name || /[\r\n]/.test(name)) throw new OpsxError('项目未设置可记录的 git user.name')
  return name
}

/** 将 review-summary.md 最后一个行首 `Technical Review Approved:` 行的签字值替换为批准人与日期。 */
function updateSummarySignature(summaryText, approver) {
  const lines = summaryText.split('\n')
  let targetIdx = -1
  for (let i = 0; i < lines.length; i++) {
    if (/^[-*>\s]*Technical Review Approved:/.test(lines[i])) targetIdx = i
  }
  if (targetIdx === -1) {
    throw new OpsxError('review-summary.md 缺少行首 Technical Review Approved: 签字行', EXIT.BLOCKED)
  }
  const prefixMatch = /^([-*>\s]*Technical Review Approved:)/.exec(lines[targetIdx])
  lines[targetIdx] = `${prefixMatch[1]} ${approver} ${todayDate()}`
  return lines.join('\n')
}

/**
 * 封装 `opsx approve <change> [--repo <dir>]`：
 * 仅支持真实终端 TTY 4 位确认码；输入期间不持锁；确认后在 .review-write.lock 内做 plan-check --pre-sign 与快照 CAS，
 * 固定按先 review-summary.md 后 .opsx/state.json 顺序原子提交。
 */
function cmdApprove(argv) {
  const { positionals, flags } = parseArgs(argv, new Set(['--repo']))
  if (positionals.length !== 1) {
    throw new OpsxError('用法：opsx approve <change> [--repo <dir>]', EXIT.ERROR)
  }
  const changeName = assertSafeId(positionals[0], '变更名')
  const repoRoot = resolveRepoRoot(flags['--repo'])
  const changeRoot = resolveActiveChangeRoot(repoRoot, changeName)

  // 非交互终端直接拒绝（退出码 1），不改任何文件。
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stderr.write(
      `拒绝非交互终端调用：请由负责人在真实交互终端中运行：\n  opsx approve ${changeName}\n`
    )
    return EXIT.BLOCKED
  }

  // 阶段 1（不持有 .review-write.lock）：校验 state.json 合法性、执行 plan-check --pre-sign 并固定展示快照。
  const existingState = readState(changeRoot)
  const displaySnap = capturePlanningSnapshot(changeRoot)
  const preCheck = runPreSignPlanCheck(changeRoot)
  if (!snapshotsMatchForApproval(displaySnap, capturePlanningSnapshot(changeRoot))) {
    throw new OpsxError('终端展示前规划或评审汇总已变化，请重新运行 opsx approve', EXIT.BLOCKED)
  }

  const digestSummary = Object.entries(displaySnap.planning)
    .filter(([, sha]) => sha !== null)
    .map(([file, sha]) => `  - ${file}: ${sha.slice(0, 12)}`)
    .join('\n')
  const rows = preCheck.rowsToConfirm ?? []
  const confirmRowsNote = rows.length ? `\n签字前请核对 ${rows.length} 条规划登记：\n${rows.map(row => `  #${row[0]} ${row[5]} ${row[3]} ${row[4]} ${row[6]}`).join('\n')}\n措辞不改变约定行为。条件落点对应已通过的条件。范围收窄移除范围并保留其余约定。\n` : ''
  const code = String(randomInt(1000, 10000))
  const answer = promptOnTty(
    `变更：${changeName}\n分级：${existingState?.tier ?? 'MVP'}\n规划文件摘要：\n${digestSummary}\n任务内容哈希：${String(displaySnap.taskContent || '').slice(0, 12)}${confirmRowsNote}\n请输入 4 位确认码 ${code} 完成批准：\n`
  )
  if (answer !== code) {
    throw new OpsxError('确认码不匹配，已取消批准', EXIT.BLOCKED)
  }

  // 阶段 2（确认码匹配后获取 .review-write.lock）：锁内重跑 plan-check --pre-sign 并与展示快照做 CAS 核对。
  return withLock(changeRoot, () => {
    runPreSignPlanCheck(changeRoot)
    const lockSnap = capturePlanningSnapshot(changeRoot)
    if (!snapshotsMatchForApproval(displaySnap, lockSnap)) {
      throw new OpsxError('等待确认期间规划或评审汇总已变化（CAS 核对失败），请重新运行 opsx approve', EXIT.BLOCKED)
    }
    const lockedState = readState(changeRoot)
    if (JSON.stringify(lockedState) !== JSON.stringify(existingState)) {
      throw new OpsxError('等待确认期间批准状态已变化，请重新运行 opsx approve', EXIT.BLOCKED)
    }

    const approver = terminalUser(repoRoot)

    // 固定双文件写入顺序：先原子替换 review-summary.md，最后原子替换 .opsx/state.json 作为提交点。
    const summaryPath = path.join(changeRoot, 'review-summary.md')
    const baseState = lockedState ?? {
      schemaVersion: 1,
      changeName,
      taskId: null,
      tier: 'MVP',
      planningHashes: {},
      taskContentHash: null,
      approval: null,
      slices: {},
    }
    const updates = (baseState.planningUpdates ?? []).map(row => row.status === 'pending-approval' ? { ...row, status: 'approved' } : row)
    const mirror = updates.length ? reviewWrite('planning-mirror', changeRoot, { updates }).summary : readFileSync(summaryPath, 'utf8')
    const updatedSummary = updateSummarySignature(mirror, approver)
    const receipt = reviewReceipt(updatedSummary)
    const previous = baseState.approval
    const changed = previous && (previous.reviewReceipt !== receipt && Boolean(lockSnap.previous) ||
      changedPlanning({ planning: previous.planningHashes, taskContent: previous.taskContentHash }, lockSnap).length > 0)
    const approvalHistory = changed ? [...(baseState.approvalHistory ?? []), previous] : baseState.approvalHistory
    const approvedAt = new Date().toISOString()
    const commit = prepareOpsxState(changeRoot, {
      ...baseState,
      planningHashes: lockSnap.planning,
      taskContentHash: lockSnap.taskContent,
      ...(baseState.planningUpdates && { planningUpdates: updates }),
      ...(approvalHistory && { approvalHistory }),
      ...(receipt && { technicalReview: { ...baseState.technicalReview, digest: digestText(unsignedReview(updatedSummary)) } }),
      approval: {
        approver,
        approvedAt,
        method: 'tty',
        ...(lockSnap.previous && { previous: lockSnap.previous }),
        planningHashes: lockSnap.planning,
        taskContentHash: lockSnap.taskContent,
        ...(receipt && { reviewReceipt: receipt }),
      },
    })
    atomicWriteFile(summaryPath, updatedSummary)
    if (process.env.OPSX_FAULT_INJECT === 'after-summary-write') {
      throw new OpsxError('故障注入：已在写入 review-summary.md 后、提交 .opsx/state.json 前中断', EXIT.BLOCKED)
    }
    commit(atomicWriteFile)
    process.stdout.write(JSON.stringify({ ok: true, change: changeName, approver, approvedAt, method: 'tty' }) + '\n')
    return EXIT.OK
  })
}

/** 调用 implementation-gate.mjs fingerprint 取当前 git-tree 实现指纹。 */
function getFingerprint(changeRoot, repoRoot) {
  const res = spawnSync(process.execPath, [GATE_BIN, 'fingerprint', changeRoot, '--repo', repoRoot], {
    cwd: repoRoot,
    env: CLI_ENV,
    encoding: 'utf8',
  })
  if (res.status !== 0) {
    throw new OpsxError(`获取实现指纹失败：${(res.stderr || res.stdout || '').trim()}`, EXIT.ERROR)
  }
  const fp = (res.stdout || '').trim()
  if (!/^git-tree:[0-9a-f]{40,}$/.test(fp)) {
    throw new OpsxError(`实现指纹格式无效：${fp}`, EXIT.ERROR)
  }
  return fp
}

function requireDiff(ok, message) {
  if (!ok) throw new OpsxError(message, EXIT.BLOCKED)
}

/** 汇总已替换而状态未提交时，只认能唯一还原旧提交的最后一行。 */
function committedSummary(summary, state, named) {
  const committed = body => digestText(unsignedReview(body)) === state.technicalReview?.digest
  if (committed(summary) || (!named && !reviewReceipt(summary) && !state.technicalReview?.digest)) return { original: summary }
  const part = section(summary, title => title === '定稿与签字后修改')
  const sequence = (state.planningUpdates?.length ?? 0) + 1
  const i = part.lines.findIndex((line, i) => i > part.start && i < part.end && line.startsWith(`| ${sequence} | `))
  requireDiff(part.start >= 0 && i > 0, '评审发布未提交，请先恢复原请求')
  const [, date, round] = cells(part.lines[i])
  const candidates = [part.lines.filter((_, j) => j !== i).join('\n')]
  if (sequence === 1) candidates.push(part.lines.filter((_, j) => j < part.start || j >= part.end).join('\n'))
  const matches = candidates.filter(committed)
  requireDiff(matches.length === 1 && /^\d{4}-\d\d-\d\d$/.test(date) && /^R\d+$/.test(round), '无法还原原评审汇总')
  return { original: matches[0], interrupted: { date, round } }
}

function namedLinkage(proof) {
  const items = proof.items.sort((a, b) => a.id < b.id ? -1 : 1)
  return { items, reportHashes: proof.reportHashes,
    condition: items.map(item => item.id).join('、'),
    basis: items.map(item => `review/${item.axis}.md:${item.line}`).join('、') }
}

/** 规划、批准、原始状态与引用报告在写入保护内再次逐字节核对。 */
function recordPlanningDiff(root, state, before, files, flags, baseline, context) {
  const { original, interrupted, replay, stateHash, items, named, previousVersion, activeApproval = state.approval } = context
  const tier = flags['--tier'] ?? 'design-change'
  requireDiff(Object.keys(PLANNING_TIERS).includes(tier), '规划差异的档位须为 wording、condition-landing、scope-narrowing 或 design-change')
  const version = planningVersion(before)
  const id = flags['--condition'], source = flags['--basis']
  const updates = state.planningUpdates ?? []
  const last = updates[updates.length - 1]
  const tasksBefore = flags['--tasks-before'] && path.resolve(flags['--tasks-before'])
  const priorHash = () => validatedPublication(() => {
    if (tasksBefore === undefined) return null
    const stat = lstatSync(tasksBefore)
    requireDiff(stat.isFile() && stat.size <= PUBLISH_MAX_BYTES, '--tasks-before 须为不超过 512 KiB 的普通文件')
    return digestText(readFileSync(tasksBefore))
  })
  const tasksHash = priorHash()
  const fixedFiles = named ? ['overview.md', ...QUALITY_AXES.map(axis => `review/${axis}.md`)] : []
  const fixedHashes = validatedPublication(() => fixedFiles.map(file => fileHash(root, file)))
  let linkage = {}, automatic = false
  if (named) {
    const baselineTaskContent = replay ? last.baselineTaskContent : baseline.taskContent
    const proof = reviewWrite('planning-landing', root, { items, files, baselineTaskContent, tasksBefore, replay })
    requireDiff(proof.taskContent === before.taskContent, '核对具名修复时任务内容已变化')
    linkage = { ...namedLinkage(proof), baselineTaskContent }
    const approval = activeApproval
    requireDiff(!approval || matchesApproval(original, approval), '评审汇总与原批准签署人不符')
    const decision = preReview(root, baseline, { summary: original })
    requireDiff(!decision.needsReview && !decision.pendingRoles?.length && ['legacy', 'required'].includes(decision.decision), decision.reason)
    automatic = proof.allPureFixCode && approval?.method === 'tty' && Boolean(approval.approver?.trim()) &&
      Number.isFinite(Date.parse(approval.approvedAt)) && approval.reviewReceipt === reviewReceipt(original) &&
      (decision.decision === 'legacy' || approval.previous === decision.previous) &&
      changedPlanning({ planning: approval.planningHashes, taskContent: approval.taskContentHash }, before).every(file => file === 'tasks.md')
  } else if (tier === 'condition-landing') {
    const condition = reviewWrite('publication-context', root).conditions.find(item => item.id === id)
    requireDiff(condition?.location && condition.status === '已写入' && !tasksBefore, '条件落点缺少已写入的条件')
    const target = condition.location.split(':')[0]
    requireDiff(files.length === 1 && files[0] === (target.endsWith('.md') ? target : 'tasks.md'), '条件落点须与本次规划差异的文件一致')
    linkage = { condition: condition.id, basis: condition.location }
  } else if (id || tasksBefore) {
    throw new OpsxError('--condition 和 --tasks-before 只用于条件落点', EXIT.BLOCKED)
  } else if (source !== undefined) {
    requireDiff(['wording', 'scope-narrowing'].includes(tier) && files.includes('design.md') &&
      /^用户选择：\S/.test(source) && !/[|\r\n]/.test(source), '运行假设依据须为设计措辞或收窄的单行用户选择')
    linkage = { basis: source }
  }
  const checkInputs = () => validatedPublication(() => {
    requireDiff(JSON.stringify(before) === JSON.stringify(capturePlanningSnapshot(root)) &&
      stateHash === fileHash(root, '.opsx/state.json') && tasksHash === priorHash(), '记账前规划或状态已变化，请重新运行 opsx diff-check')
    requireDiff(fixedFiles.every((file, i) => fixedHashes[i] === fileHash(root, file)), '记账前具名修复的报告已变化或分级文件已变化')
    for (const [file, hash] of Object.entries(linkage.reportHashes ?? {})) {
      requireDiff(fileHash(root, file) === hash && state.qualityReview?.reports?.[file]?.digest === hash,
        '记账前具名修复的报告已变化，请重新运行 opsx diff-check')
    }
  })
  return withLock(root, () => {
    checkInputs()
    if (replay) {
      requireDiff(!interrupted && (last.status !== 'auto-verified' || automatic) && last.tier === tier && last.condition === linkage.condition && last.basis === linkage.basis &&
        (!named || last.batchHash === batchHash({ ...last, ...linkage })), '当前规划版本已有其他登记')
      return last
    }
    const round = /^定稿轮：(R\d+)\s*$/m.exec(original)?.[1] ?? 'R1'
    const record = { sequence: (last?.sequence ?? 0) + 1, date: interrupted?.date ?? todayDate(), round, tier, files,
      previousVersion: previousVersion ?? planningVersion(baseline), version, taskContentHash: before.taskContent, ...linkage,
      status: automatic ? 'auto-verified' : 'pending-approval', requiresReReview: tier === 'design-change' }
    if (automatic) record.autoVerifiedReason = 'quality-fix-code-only'
    if (named) record.batchHash = batchHash(record)
    const next = [...updates, record]
    const summary = reviewWrite('planning-mirror', root, { updates: next, original, approved: automatic, named }).summary
    requireDiff(!interrupted || (interrupted.round === round && digestText(summary) === before.reports['review-summary.md']), '中断后仅允许原样重放')
    const commit = prepareOpsxState(root, { ...state, planningUpdates: next,
      ...(reviewReceipt(summary) && { technicalReview: { ...state.technicalReview, digest: digestText(unsignedReview(summary)) } }),
    })
    checkInputs()
    if (!interrupted) atomicWriteFile(path.join(root, 'review-summary.md'), summary)
    requireDiff(process.env.OPSX_FAULT_INJECT !== 'after-summary-write', '故障注入：登记汇总已写入，状态未提交')
    commit(atomicWriteFile)
    return record
  })
}

/** 从门禁已经核对的报告选最近的基线，变更终点由 facts 统一解析。 */
function codeDiffScope(changeRoot, repoRoot) {
  const facts = JSON.parse(gateOutput('facts', changeRoot, repoRoot))
  const verify = facts.verification
  const { review, evidence } = facts.archive
  const accepted = evidence.slices.filter(item => item.fingerprint && !['missing', 'incomplete', 'failed'].includes(item.status))
    .map(slice => [slice.fingerprint, Date.parse(slice.recordedAt) || 0])
  if (verify.verdict === 'PASS' && verify.fingerprint) accepted.push([verify.fingerprint, lstatSync(path.join(changeRoot, 'verification.md')).mtimeMs])
  if (review.verdict !== 'INCOMPLETE' && review.baseline?.Fingerprint && !review.issues.length) {
    accepted.push([review.baseline.Fingerprint, lstatSync(path.join(changeRoot, 'review/code-review-summary.md')).mtimeMs])
  }
  const baseline = accepted.sort((left, right) => right[1] - left[1])[0]?.[0] ?? null
  return { baseline, fingerprint: verify.expectedFingerprint }
}

/** 代码档位复用 classify 的确定性分类，生产等价修改单独走终端确认。 */
function recordCodeDiff(changeRoot, repoRoot, state, requested) {
  const directory = dirIdentity(changeRoot)
  const before = capturePlanningSnapshot(changeRoot)
  const { baseline, fingerprint } = codeDiffScope(changeRoot, repoRoot)
  if (!baseline) throw new OpsxError('缺少认可的验证、双轴评审或切片证据基线', EXIT.BLOCKED)
  const classify = JSON.parse(gateOutput('classify', changeRoot, repoRoot, ['--from', baseline, '--to', fingerprint], true))
  const files = [...classify.unrecordedComments, ...classify.unregistered]
  if (!files.length) return null
  const automatic = !classify.unregistered.length ? 'non-behavioral' : classify.unregistered.every(file => classify.testOnly.includes(file)) ? 'test-only' : null
  const tier = requested ?? automatic ?? 'behavioral'
  if (automatic ? tier !== automatic : !['equivalent', 'behavioral'].includes(tier)) {
    throw new OpsxError('指定档位与 classify 判定不符', EXIT.BLOCKED)
  }
  let confirmation = {}
  if (tier === 'equivalent') {
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new OpsxError('等价修改须通过真实终端 /dev/tty 确认', EXIT.BLOCKED)
    const code = String(randomInt(1000, 10000))
    const answer = promptOnTty(`等价修改：${files.map(file => JSON.stringify(file)).join('、')}\n请核对输入、输出、数据写入、外部调用与异常路径。\n请输入 4 位确认码 ${code} 完成确认：\n`, 'diff-check')
    if (answer !== code) throw new OpsxError('确认码不匹配，已取消等价修改登记', EXIT.BLOCKED)
    confirmation = { confirmedBy: terminalUser(repoRoot), confirmedAt: new Date().toISOString() }
  }
  return withLock(changeRoot, () => {
    const locked = codeDiffScope(changeRoot, repoRoot)
    const now = capturePlanningSnapshot(changeRoot)
    if (dirIdentity(changeRoot) !== directory || locked.fingerprint !== fingerprint || locked.baseline !== baseline || !snapshotsMatchForApproval(before, now) ||
      before.reports['verification.md'] !== now.reports['verification.md'] || JSON.stringify(state) !== JSON.stringify(readState(changeRoot))) {
      throw new OpsxError('记账前实现指纹或状态已变化，请重新运行 opsx diff-check', EXIT.BLOCKED)
    }
    const updates = state.codeUpdates ?? []
    const last = updates[updates.length - 1]
    if (last?.fingerprint === fingerprint && last.tier === tier) return last
    const record = { sequence: (last?.sequence ?? 0) + 1, tier, files, fingerprint, ...confirmation,
      ...(tier === 'behavioral' && { requiresTask: true, requiresEvidence: true, requiresReReview: true }),
    }
    writeStateUnlocked(changeRoot, { ...state, codeUpdates: [...updates, record] })
    return record
  })
}

function cmdDiffCheck(argv) {
  const { positionals, flags } = parseArgs(argv, new Set(['--repo', '--tier', '--condition', '--basis', '--tasks-before']), new Set(['--batch']))
  if (positionals.length !== 1) throw new OpsxError('用法：opsx diff-check <change> [--tier <tier>] [--batch] [--repo <dir>]')
  const batch = flags['--batch']
  requireDiff(!batch || (flags['--tier'] === 'condition-landing' && flags['--condition'] === undefined && flags['--basis'] === undefined),
    '--batch 只用于 condition-landing，不能与 --condition 或 --basis 混用')
  const named = batch || (flags['--tier'] === 'condition-landing' && /^(STD|SPEC)-/.test(flags['--condition']))
  const items = batch ? publicationInput(value => value) : [{ condition: flags['--condition'], basis: flags['--basis'] }]
  const repo = resolveRepoRoot(flags['--repo'])
  const root = resolveActiveChangeRoot(repo, positionals[0])
  const state = readState(root)
  requireDiff(state, 'diff-check 需要受管变更的 .opsx/state.json')
  const stateHash = fileHash(root, '.opsx/state.json')
  requireDiff(JSON.stringify(state) === JSON.stringify(readState(root)), '读取状态时版本已变化')
  const before = capturePlanningSnapshot(root)
  const summary = planningText(root, 'review-summary.md')
  let record
  if (summary && (state.approval || state.technicalReview)) {
    requireDiff(digestText(summary) === before.reports['review-summary.md'], '评审汇总已变化')
    const { original, interrupted } = committedSummary(summary, state, named)
    const finalized = /^定稿轮：R[1-9]\d*[ \t]*$/m.test(original) &&
      /^Gate-Verdict:[ \t]*READY_FOR_HUMAN_APPROVAL[ \t]*$/m.test(original) &&
      (!state.technicalReview || state.technicalReview.verdict === 'READY_FOR_HUMAN_APPROVAL')
    if (finalized) {
      const receipt = reviewReceipt(original)
      const activeApproval = state.approval && (!receipt || state.approval.reviewReceipt === receipt) ? state.approval : null
      const chain = validatedPublication(() => planningChain(original, state))
      const last = chain.rows[chain.rows.length - 1]
      const version = planningVersion(before)
      const sameVersion = Boolean(last && last.version === version)
      const replay = sameVersion && (named ? Boolean(last.batchHash) : !last.batchHash && last.status === 'pending-approval')
        ? true : undefined
      requireDiff(!(sameVersion && last.status === 'pending-approval' && !replay), '当前规划版本已有其他登记')
      if (replay && last.status !== 'pending-approval') {
        validatedPublication(() => verifiedBaseline(chain, activeApproval))
        requireDiff(activeApproval, '重放已核验批次缺少批准记录')
      }
      const hasPending = chain.rows.some(row => row.status === 'pending-approval')
      requireDiff(!(!replay && hasPending && named), '存在待批准的规划登记，请先完成原批准')
      let baseline, files, previousVersion
      if (replay) {
        baseline = before
        files = last.files
        previousVersion = last.previousVersion
      } else if (hasPending) {
        baseline = validatedPublication(() => verifiedBaseline(chain, activeApproval, { stopAtPending: true }))
        files = changedPlanning(baseline, before)
        if (!files.length && version !== chain.version) {
          const pendingStart = chain.rows.findIndex(row => row.status === 'pending-approval')
          files = [...new Set(chain.rows.slice(pendingStart).flatMap(row => row.files ?? []))].sort()
        }
        previousVersion = chain.version
      } else {
        baseline = validatedPublication(() => verifiedBaseline(chain, activeApproval))
        files = changedPlanning(baseline, before)
        previousVersion = planningVersion(baseline)
      }
      if (files.length) record = recordPlanningDiff(root, state, before, files, flags, baseline,
        { original, interrupted, replay, stateHash, items, named, previousVersion, activeApproval })
    }
  }
  if (!record) {
    requireDiff(!named && !flags['--condition'] && !flags['--basis'] && !flags['--tasks-before'] &&
      !Object.keys(PLANNING_TIERS).includes(flags['--tier']), '当前版本无待登记的规划差异')
    record = recordCodeDiff(root, repo, state, flags['--tier'])
  }
  process.stdout.write(`${JSON.stringify({ ok: true, record })}\n`)
  return EXIT.OK
}

/** 定位 tasks.md 中指定切片的起止行与标题/Seam 元数据。 */
function findSliceSection(tasksText, sliceId) {
  const lines = tasksText.split('\n')
  const headingRe = new RegExp(`^##\\s+Slice\\s+${sliceId.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}(?:\\s*[:：]\\s*(.*))?$`)
  const start = lines.findIndex(line => headingRe.test(line.trim()))
  if (start === -1) {
    throw new OpsxError(`tasks.md 中未找到 Slice ${sliceId}`, EXIT.ERROR)
  }
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i])) { end = i; break }
  }
  const headingMatch = headingRe.exec(lines[start].trim())
  const title = (headingMatch?.[1] || `Slice ${sliceId}`).trim()
  let seam = 'CLI'
  for (let i = start + 1; i < end; i++) {
    const m = /^Seam:\s*(.+)$/.exec(lines[i].trim())
    if (m) { seam = m[1].trim(); break }
  }
  return { lines, start, end, title, seam }
}

/** 获取工作区中非 openspec/ 的变更文件列表，供切片证据展示。 */
function listChangedWorktreeFiles(repoRoot) {
  const res = spawnSync('git', ['-C', repoRoot, 'status', '--porcelain'], { encoding: 'utf8', env: CLI_ENV })
  if (res.status !== 0) return ['(无法读取 git status)']
  const files = (res.stdout || '')
    .split('\n')
    .filter(Boolean)
    .map(line => line.slice(3).trim().replace(/^"(.*)"$/, '$1'))
    .filter(file => file && !file.startsWith('openspec/'))
  return files.length ? files : ['(工作区无未提交实现改动)']
}

/**
 * 封装 `opsx slice-done <change> <sliceId> --cmd "<testCmd>" [--repo <dir>]`：
 * 跑测前取 preFingerprint（不持锁）→ 执行测试校验退出码 0 → 跑测后核对 postFingerprint === preFingerprint
 * → 落盘阶段持 .review-write.lock 严格按 evidence/slice-<id>.md → .opsx/state.json → tasks.md 顺序原子替换。
 */
function requireAdmission(root) {
  const check = reviewWrite('verify-approval', root)
  if (!check.ok) throw new OpsxError(check.reason, EXIT.BLOCKED)
}

function cmdSliceDone(argv) {
  const { positionals, flags } = parseArgs(argv, new Set(['--cmd', '--repo']))
  if (positionals.length !== 2 || !flags['--cmd'] || !flags['--cmd'].trim()) {
    throw new OpsxError('用法：opsx slice-done <change> <sliceId> --cmd "<testCmd>" [--repo <dir>]', EXIT.ERROR)
  }
  const changeName = assertSafeId(positionals[0], '变更名')
  const sliceId = assertSafeId(positionals[1], '切片编号')
  const cmd = flags['--cmd']
  const repoRoot = resolveRepoRoot(flags['--repo'])
  const changeRoot = resolveActiveChangeRoot(repoRoot, changeName)

  // 校验 state.json 合法性与切片存在性。
  readState(changeRoot)
  requireAdmission(changeRoot)
  const tasksPath = path.join(changeRoot, 'tasks.md')
  if (!existsSync(tasksPath)) {
    throw new OpsxError(`缺少 tasks.md：${tasksPath}`, EXIT.ERROR)
  }
  const initialTasks = readFileSync(tasksPath, 'utf8')
  const sliceMeta = findSliceSection(initialTasks, sliceId)

  // 跑测前取指纹（不持锁）。
  const preFingerprint = getFingerprint(changeRoot, repoRoot)
  const testRes = spawnSync(cmd, { cwd: repoRoot, shell: true, stdio: 'inherit', env: CLI_ENV })
  if (testRes.error || testRes.signal || testRes.status !== 0) {
    process.stderr.write(`测试命令未通过（exit code ${testRes.status ?? 'signal'}），拒绝写入证据与勾选任务\n`)
    return EXIT.BLOCKED
  }

  // 跑测后重算指纹，防止测试期间工作区被并发修改。
  const postFingerprint = getFingerprint(changeRoot, repoRoot)
  if (postFingerprint !== preFingerprint) {
    process.stderr.write(
      `跑测期间工作区实现指纹发生变化（${preFingerprint} → ${postFingerprint}），拒绝写入证据与勾选任务，请重跑\n`
    )
    return EXIT.BLOCKED
  }

  const changedFiles = listChangedWorktreeFiles(repoRoot)
  const recordedAt = new Date().toISOString()
  const escapedCmd = cmd.replace(/\|/g, '\\|')
  const evidenceBody = `# Slice ${sliceId} 新鲜证据

- Slice: ${sliceId}
- Behavior: ${sliceMeta.title}
- Seam: ${sliceMeta.seam}
- Recorded At: ${recordedAt}
- Fingerprint: ${postFingerprint}
- Fingerprint Source: node implementation-gate.mjs fingerprint ${changeRoot}
- Result: PASS

## 变更文件
${changedFiles.map(file => `- ${file}`).join('\n')}

## 验证命令
| 命令 | 结果 | 摘要 |
|------|------|------|
| \`${escapedCmd}\` | PASS | exit code 0（由 opsx slice-done 自动执行并核对前后指纹一致） |

## 覆盖的验收行为
- Slice ${sliceId}（${sliceMeta.title}）→ \`${cmd}\`

## 剩余风险
- 无

## 豁免记录
| From Fingerprint | To Fingerprint | 变化文件 | 不影响本切片行为的理由 | 判定人 | 日期 |
|------------------|----------------|---------|--------------------|-------|------|
`

  // 落盘阶段持有 .review-write.lock，严格按 evidence → state.json → tasks.md 顺序原子替换。
  withLock(changeRoot, () => {
    requireAdmission(changeRoot)
    const evDir = path.join(changeRoot, 'evidence')
    if (existsSync(evDir)) {
      const st = lstatSync(evDir)
      if (!st.isDirectory() || st.isSymbolicLink()) {
        throw new OpsxError(`evidence 目录不能是符号链接或非目录：${evDir}`, EXIT.ERROR)
      }
    } else {
      mkdirSync(evDir, { mode: 0o755 })
    }
    const evPath = path.join(evDir, `slice-${sliceId}.md`)
    atomicWriteFile(evPath, evidenceBody)

    const currentTasks = readFileSync(tasksPath, 'utf8')
    const { lines, start, end } = findSliceSection(currentTasks, sliceId)
    for (let i = start + 1; i < end; i++) {
      lines[i] = lines[i].replace(/^- \[ \] /, '- [x] ')
    }
    const updatedTasks = lines.join('\n')

    const baseState = readState(changeRoot)
    const nextSlices = {
      ...(baseState?.slices && typeof baseState.slices === 'object' ? baseState.slices : {}),
      [sliceId]: { fingerprint: postFingerprint, exitCode: 0, command: cmd, recordedAt },
    }
    if (baseState) writeStateUnlocked(changeRoot, { ...baseState, slices: nextSlices })
    atomicWriteFile(tasksPath, updatedTasks)
  })

  process.stdout.write(
    JSON.stringify({ ok: true, change: changeName, slice: sliceId, fingerprint: postFingerprint, exitCode: 0 }) + '\n'
  )
  return EXIT.OK
}

/** 按 shared/specs-mode.md 读取 `<repoRoot>/openspec/config.yaml` 的顶层 `specs_mode`（默认 tracked）。 */
function readSpecsMode(repoRoot) {
  const cfgPath = path.join(repoRoot, 'openspec', 'config.yaml')
  if (!existsSync(cfgPath)) return 'tracked'
  const raw = readFileSync(cfgPath, 'utf8')
  const match = /^specs_mode:[ \t]*(.*)$/m.exec(raw)
  if (!match) return 'tracked'
  const cleaned = match[1].replace(/\s+#.*$/, '').trim().replace(/^['"]|['"]$/g, '')
  if (cleaned === 'local' || cleaned === 'tracked') return cleaned
  throw new OpsxError(`无效主规格模式配置：${cfgPath} 中 specs_mode 取值为 "${cleaned || 'null'}"（仅允许 local 或 tracked）`, EXIT.ERROR)
}

/** 递归检测目录下是否存在至少一个 `.md` 增量规格文件。 */
function hasDeltaSpecs(changeRoot) {
  const specsDir = path.join(changeRoot, 'specs')
  if (!existsSync(specsDir) || !lstatSync(specsDir).isDirectory()) return false
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (walk(full)) return true
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        return true
      }
    }
    return false
  }
  return walk(specsDir)
}

/**
 * 封装 `opsx finish <change> [--repo <dir>]`：
 * 校验归档前置门禁；local 模式或无增量规格按 not-needed 调用 review-write.mjs archive 并提示 /opsx:recap；
 * tracked 模式存在增量规格时失败关闭退出码 1 并提示运行 /opsx:archive。
 */
function cmdFinish(argv) {
  const { positionals, flags } = parseArgs(argv, new Set(['--repo']))
  if (positionals.length !== 1) {
    throw new OpsxError('用法：opsx finish <change> [--repo <dir>]', EXIT.ERROR)
  }
  const changeName = assertSafeId(positionals[0], '变更名')
  const repoRoot = resolveRepoRoot(flags['--repo'])
  const changeRoot = resolveActiveChangeRoot(repoRoot, changeName)

  requireAdmission(changeRoot)
  // 1. 核对实现阶段归档门禁（双轴评审、切片新鲜证据、verify 报告）。
  const gateRes = spawnSync(process.execPath, [GATE_BIN, 'archive', changeRoot, '--repo', repoRoot], {
    cwd: repoRoot,
    env: CLI_ENV,
    encoding: 'utf8',
  })
  if (gateRes.status === 2) {
    throw new OpsxError(`归档门禁执行错误：${(gateRes.stderr || gateRes.stdout).trim()}`, EXIT.ERROR)
  }
  if (gateRes.status !== 0) {
    process.stderr.write(`归档前置门禁未通过：\n${(gateRes.stdout || gateRes.stderr).trim()}\n`)
    return EXIT.BLOCKED
  }

  // 2. 读取 specs_mode；tracked 且含增量规格时失败关闭交回 /opsx:archive。
  const specsMode = readSpecsMode(repoRoot)
  const deltaExists = hasDeltaSpecs(changeRoot)
  if (specsMode === 'tracked' && deltaExists) {
    process.stderr.write(
      `当前为 tracked 主规格模式且变更含增量规格需同步，已安全退出。请运行：\n  /opsx:archive ${changeName}\n`
    )
    return EXIT.BLOCKED
  }

  // 3. local 模式或无增量规格：经 review-write.mjs archive 原子移动目录。
  const expected = capturePlanningSnapshot(changeRoot)
  const target = path.join(repoRoot, 'openspec', 'changes', 'archive', `${todayDate()}-${changeName}`)
  const reason = specsMode === 'local' ? 'specs_mode: local' : 'no delta specs'
  const archiveRes = spawnSync(process.execPath, [REVIEW_WRITE_BIN, 'archive', changeRoot], {
    cwd: repoRoot,
    env: CLI_ENV,
    input: JSON.stringify({ expected, repo: repoRoot, target, sync: { choice: 'not-needed', reason } }),
    encoding: 'utf8',
  })
  if (archiveRes.status !== 0) {
    process.stderr.write(`归档失败：${(archiveRes.stderr || archiveRes.stdout || '').trim()}\n`)
    return EXIT.BLOCKED
  }

  const archiveOut = JSON.parse(archiveRes.stdout)
  const archived = archiveOut.archived ?? target
  const backlog = archiveOut.backlog ?? null
  if (backlog && (backlog.skipped || (backlog.failed && backlog.failed.length > 0) || (backlog.warnings && backlog.warnings.length > 0))) {
    const notices = []
    if (backlog.skipped && backlog.recoveryHint) notices.push(backlog.recoveryHint)
    else if (backlog.skipped) notices.push(`遗留问题自动登记已跳过（${backlog.skipReason || '未知原因'}）`)
    if (backlog.failed?.length) {
      notices.push(`遗留问题登记失败 ${backlog.failed.length} 项：${backlog.failed.map(f => `${f.itemKey}（${f.error}）`).join('；')}。请修复权限或异常后运行 /opsx:backlog 恢复登记`)
    }
    if (backlog.warnings?.length) notices.push(`告警：${backlog.warnings.join('；')}`)
    process.stderr.write(`[backlog] 归档已成功，但遗留问题登记有提示：${notices.join(' | ')}\n`)
  }
  process.stdout.write(
    JSON.stringify({ ok: true, change: changeName, archived, sync: 'not-needed', next: `/opsx:recap ${changeName}`, ...(backlog ? { backlog } : {}) }) + '\n'
  )
  return EXIT.OK
}

/** 递归求目录内最新修改时间戳（不跟随软链接）。 */
function latestMtimeMs(dir) {
  let latest = lstatSync(dir).mtimeMs
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    const st = lstatSync(full)
    if (st.mtimeMs > latest) latest = st.mtimeMs
    if (st.isDirectory() && !st.isSymbolicLink()) {
      const sub = latestMtimeMs(full)
      if (sub > latest) latest = sub
    }
  }
  return latest
}

/** 变更状态文件与契约（读取规则只在门禁 readChangeState，retire-autopilot-keep-pause design D2）。 */
const CHANGE_STATE_FILE = 'change-state.json'
const CHANGE_STATE_VERSION = 1
const STATE_REASON_BYTES = 1024
const STATE_FILE_BYTES = 16 * 1024
const RESUME_REASON = '用户恢复推进'

/** 原因删除首尾空白后为 1 至 1,024 个 UTF-8 字节，超限不截短。 */
function stateReason(reason) {
  const text = typeof reason === 'string' ? reason.trim() : ''
  if (!text || Buffer.byteLength(text, 'utf8') > STATE_REASON_BYTES) {
    throw new OpsxError('请填写非敏感原因，去除首尾空白后为 1 至 1,024 个 UTF-8 字节', EXIT.ERROR)
  }
  return text
}

/** 用门禁 state 只读状态，不计算实现指纹；契约缺失或状态未知时不写入。 */
function readChangeStateFacts(repoRoot, changeRoot) {
  const res = spawnSync(process.execPath, [GATE_BIN, 'state', changeRoot, '--repo', repoRoot], { cwd: repoRoot, env: CLI_ENV, encoding: 'utf8' })
  let parsed = null
  try { parsed = JSON.parse(res.stdout) } catch { /* 下方统一报错 */ }
  if (res.status !== 0 || !parsed || parsed.changeStateVersion !== CHANGE_STATE_VERSION || !parsed.changeState) {
    const detail = (res.stderr || '').trim()
    throw new OpsxError(`门禁脚本没有给出变更状态契约 1，请同步 openspec-technical-review${detail ? `（${detail}）` : ''}`, EXIT.ERROR)
  }
  if (parsed.changeState.state === 'unknown') {
    throw new OpsxError(`变更状态无法核验，请先修复状态文件：${parsed.changeState.error}`, EXIT.ERROR)
  }
  return parsed
}

/**
 * 暂缓与恢复共用的写入（retire-autopilot-keep-pause design D2）。
 * 在变更目录的写入保护内核对目录实例与状态摘要，通过后原子替换；不检查其他变更或托管占用。
 * @returns {'unchanged'|'written'}
 */
function setChangeState(repoRoot, changeName, nextState, reason) {
  const changeRoot = resolveActiveChangeRoot(repoRoot, changeName)
  const text = stateReason(reason)
  const body = `${JSON.stringify({ version: CHANGE_STATE_VERSION, state: nextState, reason: text, updatedAt: new Date().toISOString() }, null, 2)}\n`
  if (Buffer.byteLength(body, 'utf8') > STATE_FILE_BYTES) throw new OpsxError('状态文件超过 16 KiB', EXIT.ERROR)
  const facts = readChangeStateFacts(repoRoot, changeRoot)
  const current = facts.changeState
  if (current.state === nextState && (nextState === 'enabled' || current.reason === text)) return 'unchanged'
  return withLock(changeRoot, () => {
    const dir = facts.changeDirectory
    const st = lstatSync(changeRoot, { bigint: true })
    if (!dir || String(st.dev) !== String(dir.dev) || String(st.ino) !== String(dir.ino)) {
      throw new OpsxError('变更目录在读取状态后已改变，请重试', EXIT.BLOCKED)
    }
    const file = path.join(changeRoot, CHANGE_STATE_FILE)
    let raw = null
    try {
      if (!lstatSync(file).isFile()) throw new OpsxError(`状态文件不是普通文件：${file}`, EXIT.ERROR)
      raw = readFileSync(file)
    } catch (err) {
      if (err instanceof OpsxError) throw err
      if (err.code !== 'ENOENT') throw new OpsxError(`状态文件不可读：${err.message}`, EXIT.ERROR)
    }
    const digest = raw === null ? null : createHash('sha256').update(raw).digest('hex')
    if (digest !== (current.digest ?? null)) throw new OpsxError('状态文件在读取后已修改，请重试', EXIT.BLOCKED)
    atomicWriteFile(file, body)
    return 'written'
  })
}

/** 封装 `opsx pause <change> --reason <原因> [--repo <dir>]`。 */
function cmdPause(argv) {
  const { positionals, flags } = parseArgs(argv, new Set(['--reason', '--repo']))
  if (positionals.length !== 1 || flags['--reason'] === undefined) {
    throw new OpsxError('用法：opsx pause <change> --reason <非敏感原因> [--repo <dir>]', EXIT.ERROR)
  }
  const [changeName] = positionals
  const result = setChangeState(resolveRepoRoot(flags['--repo']), changeName, 'paused', flags['--reason'])
  process.stdout.write(result === 'unchanged'
    ? `${changeName} 已是暂缓状态，原因相同，未改写。\n`
    : `已暂缓 ${changeName}。暂缓不隔离工作区代码。\n`)
  return EXIT.OK
}

/** 封装 `opsx resume <change> [--repo <dir>]`：恢复后显示当前进度，不启动阶段。 */
function cmdResume(argv) {
  const { positionals, flags } = parseArgs(argv, new Set(['--repo']))
  if (positionals.length !== 1) throw new OpsxError('用法：opsx resume <change> [--repo <dir>]', EXIT.ERROR)
  const [changeName] = positionals
  const repoRoot = resolveRepoRoot(flags['--repo'])
  const result = setChangeState(repoRoot, changeName, 'enabled', RESUME_REASON)
  const message = result === 'unchanged' ? `${changeName} 已是继续推进状态` : `已恢复 ${changeName} 的推进意愿`
  const prog = spawnSync(process.execPath, [PROGRESS_BIN, '--json'], { cwd: repoRoot, env: CLI_ENV, encoding: 'utf8' })
  let entry = null
  if (prog.status === 0) {
    try { entry = (JSON.parse(prog.stdout).active || []).find(item => item.change === changeName) || null } catch { /* 下方统一报错 */ }
  }
  if (!entry || entry.error) {
    const reason = entry?.error || (prog.status !== 0 ? (prog.stderr || prog.stdout || '').trim() : '进度中没有该变更')
    throw new OpsxError(`${message}，但读取当前进度失败：${reason}`, EXIT.ERROR)
  }
  const blockers = entry.blockers?.length ? entry.blockers.join('、') : '无'
  process.stdout.write(`${message}。阶段：${entry.stage}（${entry.rule}）；卡点：${blockers}；下一步：${entry.next}\n`)
  return EXIT.OK
}

/** 封装 `opsx cleanup [--days <N>] [--pause "<reason>"] [--repo <dir>]`。 */
function cmdCleanup(argv) {
  const { positionals, flags } = parseArgs(argv, new Set(['--days', '--pause', '--repo']))
  if (positionals.length !== 0) {
    throw new OpsxError('用法：opsx cleanup [--days <N>] [--pause "<reason>"] [--repo <dir>]', EXIT.ERROR)
  }
  const daysRaw = flags['--days'] ?? '14'
  if (!/^\d+$/.test(daysRaw)) {
    throw new OpsxError(`--days 必须为非负整数：${daysRaw}`, EXIT.ERROR)
  }
  const days = Number(daysRaw)
  const pauseReason = flags['--pause']
  const repoRoot = resolveRepoRoot(flags['--repo'])
  const changesDir = path.join(repoRoot, 'openspec', 'changes')
  if (!existsSync(changesDir) || !lstatSync(changesDir).isDirectory()) {
    process.stdout.write('无活跃变更目录。\n')
    return EXIT.OK
  }

  // 尽量复用 progress.mjs 获取阶段与下一步（不可用时降级显示 unknown，不阻断只读扫描）。
  const stageByChange = new Map()
  const prog = spawnSync(process.execPath, [PROGRESS_BIN, '--json'], { cwd: repoRoot, env: CLI_ENV, encoding: 'utf8' })
  if (prog.status === 0) {
    try {
      const parsed = JSON.parse(prog.stdout)
      for (const item of parsed.active || []) stageByChange.set(item.change, item)
    } catch { /* 忽略解析异常 */ }
  }

  const now = Date.now()
  const thresholdMs = days * 86400 * 1000
  const stale = []
  for (const entry of readdirSync(changesDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'archive' || entry.name.startsWith('.')) continue
    const full = path.join(changesDir, entry.name)
    const ageMs = now - latestMtimeMs(full)
    if (ageMs >= thresholdMs) {
      const info = stageByChange.get(entry.name)
      stale.push({
        change: entry.name,
        days: Math.floor(ageMs / (86400 * 1000)),
        stage: info?.stage ?? 'unknown',
        next: info?.next ?? '—',
      })
    }
  }

  if (stale.length === 0) {
    process.stdout.write(`未发现超过 ${days} 天未更新的活跃变更。\n`)
    return EXIT.OK
  }

  process.stdout.write('| 变更 | 未动天数 | 阶段 | 下一步 |\n|---|---:|---|---|\n')
  for (const row of stale) {
    process.stdout.write(`| ${row.change} | ${row.days} | ${row.stage} | ${row.next} |\n`)
  }

  if (pauseReason !== undefined) {
    if (!pauseReason.trim()) throw new OpsxError('--pause 理由不能为空', EXIT.ERROR)
    let failed = false
    for (const row of stale) {
      // 与 opsx pause 共用同一写入，一个变更失败不影响其余变更（retire-autopilot-keep-pause design D3）。
      try {
        setChangeState(repoRoot, row.change, 'paused', pauseReason)
      } catch (err) {
        failed = true
        process.stderr.write(`暂缓 ${row.change} 失败：${err.message}\n`)
      }
    }
    return failed ? EXIT.BLOCKED : EXIT.OK
  }
  return EXIT.OK
}

/** 封装 `opsx ci-check [--base <rev>] [--repo <dir>]`。 */
function cmdCiCheck(argv) {
  const { positionals, flags } = parseArgs(argv, new Set(['--base', '--repo']))
  if (positionals.length !== 0) {
    throw new OpsxError('用法：opsx ci-check [--base <rev>] [--repo <dir>]', EXIT.ERROR)
  }
  const base = flags['--base'] ?? 'origin/HEAD'
  const repoRoot = resolveRepoRoot(flags['--repo'])

  // 核对比较基准引用是否存在，缺失时返回退出码 2 并给出明确提示。
  const verifyBase = spawnSync('git', ['-C', repoRoot, 'rev-parse', '--verify', `${base}^{commit}`], {
    encoding: 'utf8',
    env: CLI_ENV,
  })
  if (verifyBase.status !== 0) {
    throw new OpsxError(`缺少比较基准引用：${base}（可通过 --base <rev> 指定有效提交或分支）`, EXIT.ERROR)
  }

  const diffRes = spawnSync('git', ['-C', repoRoot, 'diff', '--name-only', `${base}...HEAD`], {
    encoding: 'utf8',
    env: CLI_ENV,
  })
  if (diffRes.status !== 0) {
    throw new OpsxError(`git diff 失败：${(diffRes.stderr || '').trim()}`, EXIT.ERROR)
  }

  const touchedActive = new Set()
  const touchedArchived = new Set()
  for (const file of (diffRes.stdout || '').split('\n').filter(Boolean)) {
    const archMatch = /^openspec\/changes\/archive\/([^/]+)\//.exec(file)
    if (archMatch) { touchedArchived.add(archMatch[1]); continue }
    const actMatch = /^openspec\/changes\/([^/]+)\//.exec(file)
    if (actMatch && actMatch[1] !== 'archive') touchedActive.add(actMatch[1])
  }

  const ARCHIVE_DIR_ID = /^\d{4}-\d{2}-\d{2}-[A-Za-z0-9][A-Za-z0-9._-]*$/
  const changesBase = path.join(repoRoot, 'openspec', 'changes')
  const realChangesBase = existsSync(changesBase) ? realpathSync(changesBase) : null

  const issues = []
  const checked = []
  for (const [kind, names] of [['active', touchedActive], ['archive', touchedArchived]]) {
    for (const name of names) {
      if (kind === 'active' && (!SAFE_ID.test(name) || name === 'archive')) {
        issues.push(`${kind}:${name}: 活跃变更目录名不合法`)
        continue
      }
      if (kind === 'archive' && !ARCHIVE_DIR_ID.test(name)) {
        issues.push(`${kind}:${name}: 归档变更目录名不符合 YYYY-MM-DD-<name> 格式`)
        continue
      }
      const dir = path.join(repoRoot, 'openspec', 'changes', kind === 'archive' ? 'archive' : '', name)
      let st
      try { st = lstatSync(dir) } catch (err) {
        if (err.code === 'ENOENT') continue
        issues.push(`${kind}:${name}: 目录不可读（${err.message}）`)
        continue
      }
      if (st.isSymbolicLink() || !st.isDirectory()) {
        issues.push(`${kind}:${name}: 变更路径不是真实目录（禁止符号链接或非目录）`)
        continue
      }
      const realDir = realpathSync(dir)
      if (!realChangesBase || (!realDir.startsWith(`${realChangesBase}${path.sep}`))) {
        issues.push(`${kind}:${name}: 变更目录越出 openspec/changes 边界`)
        continue
      }
      const decision = preReview(dir)
      if (kind === 'archive' && decision.decision === 'legacy' && !decision.managed) continue
      checked.push(`${kind}:${name}`)
      try { requireAdmission(dir) } catch (error) { issues.push(`${kind}:${name}: ${error.message}`) }
    }
  }

  if (issues.length) {
    process.stderr.write(`CI 检查未通过：\n- ${issues.join('\n- ')}\n`)
    return EXIT.BLOCKED
  }
  process.stdout.write(JSON.stringify({ ok: true, base, checked }) + '\n')
  return EXIT.OK
}

function main() {
  const [subcommand, ...rest] = process.argv.slice(2)
  if (!subcommand || subcommand === '--help' || subcommand === '-h') {
    process.stdout.write(
      '用法：opsx <init|status|check-plan|approve|review-decision|review-publish|quality-publish|verify-publish|diff-check|slice-done|finish|cleanup|ci-check|pause|resume> [args...]\n'
    )
    return EXIT.OK
  }
  switch (subcommand) {
    case 'init': return cmdInit(rest)
    case 'status': return cmdStatus(rest)
    case 'check-plan': return cmdCheckPlan(rest)
    case 'approve': return cmdApprove(rest)
    case 'review-decision': return cmdReviewDecision(rest)
    case 'review-publish': return cmdReviewPublish(rest)
    case 'quality-publish': return cmdQualityPublish(rest)
    case 'verify-publish': return cmdVerifyPublish(rest)
    case 'diff-check': return cmdDiffCheck(rest)
    case 'slice-done': return cmdSliceDone(rest)
    case 'finish': return cmdFinish(rest)
    case 'cleanup': return cmdCleanup(rest)
    case 'ci-check': return cmdCiCheck(rest)
    case 'pause': return cmdPause(rest)
    case 'resume': return cmdResume(rest)
    default:
      throw new OpsxError(`未知子命令：${subcommand}`, EXIT.ERROR)
  }
}

try {
  process.exitCode = main()
} catch (err) {
  const code = err instanceof OpsxError ? err.code : EXIT.ERROR
  process.stderr.write(`${err.message}\n`)
  process.exitCode = code
}
