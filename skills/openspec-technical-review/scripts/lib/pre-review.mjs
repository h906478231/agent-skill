import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { digestText, planningVersion, readOpsxState, reportCommitted, reviewReceipt, unsignedReview } from './opsx-state.mjs'
import { hash, planningSnapshot, text, planNumber, planRegistrations, planSections, readPlanVersion, section, verifiedPlan } from './planning.mjs'

export const SPECIALTIES = ['architecture', 'concurrency', 'performance', 'database', 'security']
export const REVIEW_ROLES = [...SPECIALTIES, 'business']
export const requiredRoles = decision => [...decision.roles, ...(decision.business ? ['business'] : [])].sort()
export function reviewScope(summary) {
  const rows = (summary ?? '').split('\n').filter(line => line.startsWith('<!-- opsx-review:'))
  if (!rows.length) return null
  check(rows.length === 1 && rows[0].endsWith(' -->'), '汇总评审范围格式错误')
  return JSON.parse(rows[0].slice('<!-- opsx-review:'.length, -4))
}

const fields = ['分级', '规则版本', '方案', '编码前', '业务复核', '专项', '信号', '判定人', '日期', '依据', '规划']
const tierLine = /^\s*>?\s*分级\s*[:：]/
const marker = /^评审依据版本[:：]/m
const check = (ok, reason) => { if (!ok) throw new Error(reason) }

function legacyTier(lines) {
  const line = lines.find(l => tierLine.test(l))
  if (!line) return lines.some(l => /^\s*>?\s*方案类型\s*[:：]\s*MVP\b/i.test(l)) ? 'MVP' : null
  const first = line.split(/[｜|]/)[0]
  if (/\bMVP\b/i.test(first)) return 'MVP'
  return (first.match(/\bL[0-3]\b/i) ?? line.match(/\bL[0-3]\b/i))?.[0].toUpperCase() ?? null
}

function specialties(value) {
  const keys = value === '无' ? [] : value.split(/[,，、]/).map(v => v.trim())
  check(keys.length === new Set(keys).size && keys.every(k => SPECIALTIES.includes(k)), '专项或信号含重复或未知键')
  return keys.sort()
}

/** 信号按映射后的专项键传递，语义依据由规划作者和评审者核实。 */
export function parseDecision(line, planningHash) {
  check(typeof line === 'string' && !/[\r\n]/.test(line) && /^> 分级：/.test(line), '须提供唯一完整分级行')
  const values = new Map()
  for (const part of line.slice(2).split('｜')) {
    const at = part.indexOf('：')
    const key = part.slice(0, at).trim(), value = part.slice(at + 1).trim()
    check(at > 0 && fields.includes(key) && !values.has(key) && value, `分级字段为空、重复或未知：${key}`)
    values.set(key, value)
  }
  check(fields.every(k => values.has(k)), '分级行缺字段')
  const [tier, version, solution, action, biz, roleKeys, signalKeys, , date, basis, hash] = fields.map(k => values.get(k))
  check(version === '1' && /^L[0-3]$/.test(tier) && ['完整方案', 'MVP'].includes(solution), '规则版本、等级或方案无效')
  check(['免审', '必评'].includes(action) && ['是', '否'].includes(biz) && !['无', '—'].includes(basis), '判定或依据无效')
  check(/^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date), '判定日期无效')
  check(hash === planningHash && /^[a-f0-9]{64}$/.test(hash), '规划版本已过期，请重新核对依据')
  const roles = specialties(roleKeys), signals = specialties(signalKeys), business = biz === '是'
  check(signals.every(key => roles.includes(key)), '未包含信号必评专项')
  const required = business || roles.length > 0
  check(required === (action === '必评') && !(tier === 'L0' && required), '应审集合与判定不符')
  check(tier >= 'L2' ? required : !business && !signals.length, '等级与业务复核或技术信号不符')
  return { tier, solution, business, roles, signals, decision: required ? 'required' : 'exempt' }
}

export function decisionRecord(line, planningHash) {
  return { version: 1, planningHash, lineHash: digestText(line) }
}

/** 只有从评审基线到当前版本的非方案登记才允许沿用；角色与信号必须保持一致。 */
function needsReview(summary, scope, parsed, fact, state) {
  if (JSON.stringify(scope.roles) !== JSON.stringify(requiredRoles(parsed))) return true
  // 非受管的旧汇总只记录角色与两个版本，原版未变时不要求新版字段。
  if (!state && scope.planningHash === fact.planningHash) return scope.previous !== fact.previous
  if (parsed.tier !== scope.tier ||
      scope.solution !== parsed.solution || JSON.stringify(scope.signals) !== JSON.stringify(parsed.signals)) return true
  if (state) {
    const chain = planningChain(summary, state, { allowDesign: true })
    if (chain.rows.some(row => row.requiresReReview || row.tier === 'design-change')) return true
    return chain.version !== fact.planningHash || (!chain.rows.length && scope.previous !== fact.previous)
  }
  const input = planSections(section(summary, h => h.endsWith('评审输入版本')).body).top
  const base = planNumber(input, '登记基线序号', '评审输入版本')
  if (!Number.isSafeInteger(base)) return true
  const { top, verified } = planSections(section(summary, h => h === '定稿与签字后修改').body)
  const { rows, last } = planRegistrations(top)
  if (!verified || last <= base || (base && !rows.some(row => Number(row[0]) === base))) return true
  if (rows.some(row => Number(row[0]) > base && row[5] === '方案变更')) return true
  const checked = verifiedPlan(verified, last)
  return planningVersion({ planning: Object.fromEntries(checked.files), taskContent: checked.tasks }) !== fact.planningHash
}

/** 所有入口读同一份判定。即使首次分级或旧记录过期，也返回写入所需的版本。 */
export function preReview(root, snapshot, { forPublication = false, summary: priorSummary } = {}) {
  const fact = { decision: 'invalid', reason: '', tier: null, solution: null, business: null, roles: null,
    signals: null, managed: false, previous: null, planningHash: null, needsReview: false }
  try {
    const snap = snapshot ?? planningSnapshot(root)
    if (Object.values({ ...snap.planning, 'tasks.md': snap.taskContent }).every(Boolean) && Object.keys(snap.planning).some(p => p.endsWith('/spec.md'))) {
      fact.planningHash = planningVersion(snap)
    }
    const overview = text(root, 'overview.md') ?? ''
    const lines = overview.split(/\r?\n/), records = lines.filter(l => tierLine.test(l))
    const summary = priorSummary ?? text(root, 'review-summary.md'), proposal = text(root, 'proposal.md') ?? ''
    fact.managed = existsSync(join(root, '.opsx/state.json')) || /^opsx_managed:[ \t]*true[ \t]*$/m.test(text(root, '.openspec.yaml') ?? '')
    const state = readOpsxState(root)
    fact.managed ||= Boolean(state)
    const record = state?.preReview
    if (records.length || record !== undefined || state?.tier != null) {
      fact.previous = digestText(JSON.stringify([records, state?.tier, record]))
    }
    check(!fact.managed || state, '受管变更缺少 .opsx/state.json，请恢复')
    if (!marker.test(proposal) && !records.some(l => /规则版本|编码前|业务复核|｜\s*规划：/.test(l)) && record === undefined && !marker.test(summary ?? '') && !summary?.includes('<!-- opsx-review:')) {
      fact.tier = legacyTier(lines)
      const started = /^- \[x\] /m.test(text(root, 'tasks.md') ?? '')
      fact.needsReview = summary === null && fact.tier !== 'L0' && !(started && (!fact.tier || fact.tier === 'MVP'))
      return { ...fact, decision: 'legacy', reason: fact.needsReview ? '旧变更须核对评审范围' : '沿用旧版记录' }
    }
    check(proposal.split(/\r?\n/).filter(l => marker.test(l)).length === 1 && /^评审依据版本：1[ \t]*$/m.test(proposal), '缺少或无法识别提案评审依据版本')
    check(fact.planningHash, '规划不完整')
    check(records.length === 1, '分级行缺失或重复，请重新判定')
    let anchor = fact.planningHash
    if (!forPublication && record && summary && record.planningHash !== anchor) {
      const scope = reviewScope(summary)
      if (scope && reviewReceipt(summary) && reportCommitted(unsignedReview(summary), state.technicalReview)) {
        const chain = planningChain(summary, state)
        if (chain.rows.length && chain.version === anchor &&
            (record.planningHash === chain.start || chain.rows.some(row => row.version === record.planningHash))) {
          anchor = record.planningHash
        }
      }
    }
    const parsed = parseDecision(records[0], anchor)
    if (state) {
      const wanted = decisionRecord(records[0], anchor)
      check(state.tier === parsed.tier && Object.entries(wanted).every(([k,v]) => record?.[k] === v), '分级行与受管状态不符，请恢复')
    }
    if (parsed.decision === 'exempt') {
      check(summary === null && !state?.technicalReview && !state?.approval, '免审与评审汇总或批准记录冲突')
    } else {
      fact.needsReview = true
      if (!forPublication && summary !== null) {
        const scope = reviewScope(summary)
        if (scope) {
          check((!state?.technicalReview?.digest || reviewReceipt(summary)) && reportCommitted(unsignedReview(summary), state?.technicalReview), '评审发布未提交')
          check(!state || state.technicalReview?.previous === scope.previous, '评审发布与受管记录不符')
          fact.pendingRoles = scope.pendingRoles
          check(Array.isArray(scope.pendingRoles) && Array.isArray(scope.roles), '缺少评审执行范围')
          check(!scope.pendingRoles.length || /^Gate-Verdict: BLOCKED$/m.test(summary), '尚有待执行专项')
          check(!state || JSON.stringify(state.technicalReview.pendingRoles) === JSON.stringify(scope.pendingRoles), '待执行记录不符')
          for (const role of scope.roles) {
            check(REVIEW_ROLES.includes(role), '未知评审角色')
            if (!scope.pendingRoles.includes(role)) {
              check(scope.reports[role] && hash(root, `review/${role}.md`) === scope.reports[role], `缺少或改变应审报告：${role}`)
            }
          }
          fact.needsReview = needsReview(summary, scope, parsed, fact, state)
        }
      } else if (!forPublication) check(!state?.technicalReview, '缺少已发布汇总')
    }
    return { ...fact, ...parsed, reason: parsed.decision === 'required' ? '须核对评审和批准' : '已核对免审记录' }
  } catch (error) {
    return { ...fact, decision: 'invalid', reason: error.message }
  }
}

const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)

/** 批次只依赖提交时的证据，后续换版的质量报告不能改写历史。 */
export function batchHash({ previousVersion, version, items, reportHashes }) {
  return digestText(JSON.stringify([previousVersion, version, items.map(({ id, axis, line, action, taskHash }) =>
    [id, axis, line, action, taskHash]), Object.entries(reportHashes).sort()]))
}

function checkBatch(row, mirror) {
  const { items, reportHashes } = row
  check(row.tier === 'condition-landing' && row.files?.length === 1 && row.files[0] === 'tasks.md' &&
    sha(row.taskContentHash) && sha(row.baselineTaskContent) && sha(row.previousVersion) &&
    Array.isArray(items) && items.length && items.length <= 100 && reportHashes && items.every((item, i) =>
      (item.axis === 'standards' ? /^STD-\d+$/.test(item.id) && item.action === 'fix-code' :
        item.axis === 'spec-fidelity' && /^SPEC-\d+$/.test(item.id) && ['fix-code', 'add-task'].includes(item.action)) &&
      (!i || items[i - 1].id < item.id) && Number.isSafeInteger(item.line) && item.line > 0 && sha(item.taskHash) &&
      sha(reportHashes[`review/${item.axis}.md`])) && row.batchHash === batchHash(row), '具名修复批次依据不完整')
  check(row.condition === items.map(item => item.id).join('、') &&
    row.basis === items.map(item => `review/${item.axis}.md:${item.line}`).join('、') &&
    mirror?.[1] === row.date && mirror[2] === row.round && mirror[4] === row.condition && mirror[6] === row.basis &&
    mirror[3] === `tasks.md；批次 ${row.batchHash}；任务 ${row.taskContentHash}` && mirror[5] === '条件落点',
    '具名修复与评审汇总登记不一致')
  if (row.status === 'auto-verified') check(row.autoVerifiedReason === 'quality-fix-code-only' &&
    items.every(item => item.action === 'fix-code'), '自动核验仅适用于纯代码修复')
}

/** 以本轮评审输入为起点。旧登记缺前版时只允许有人工批准凭据的版本。 */
export function planningChain(summary, state, { allowDesign = false } = {}) {
  const input = planSections(section(summary, h => h.endsWith('评审输入版本')).body).top
  const base = planNumber(input, '登记基线序号', '评审输入版本')
  const original = readPlanVersion(input, '评审输入版本')
  const reviewed = { planning: Object.fromEntries(original.files), taskContent: original.tasks }
  const start = planningVersion(reviewed)
  const scope = reviewScope(summary)
  const updates = state.planningUpdates ?? []
  check(Number.isSafeInteger(base) && base <= updates.length && (!scope || scope.planningHash === start) &&
    updates.every((row, index) => row.sequence === index + 1), '评审输入或登记序号不连续')
  const rows = updates.slice(base)
  const mirrors = planRegistrations(planSections(section(summary, h => h === '定稿与签字后修改').body).top).rows
  check(mirrors.filter(row => Number(row[0]) > base).length === rows.length, '登记与评审汇总行数不符')
  let version = start, task = reviewed.taskContent
  for (const row of rows) {
    check(sha(row.version) && row.version !== version &&
      ((!row.requiresReReview && ['condition-landing', 'wording', 'scope-narrowing'].includes(row.tier)) ||
        (allowDesign && row.tier === 'design-change' && row.requiresReReview)) &&
      ['pending-approval', 'approved', 'auto-verified'].includes(row.status), '存在方案变更或登记无效，请按当前规划重走受影响维度')
    if (row.previousVersion === undefined && row.status === 'approved') {
      const approvals = [...(state.approvalHistory ?? []), state.approval]
      check(approvals.some(a => a?.method === 'tty' && planningVersion(approvalSnapshot(a)) === row.version), '旧登记缺少可核对的版本')
    } else check(row.previousVersion === version, '登记前后版本不连续')
    if (row.status === 'auto-verified' || row.items || row.batchHash) {
      checkBatch(row, mirrors.find(m => m[0] === String(row.sequence)))
      check(!task || row.baselineTaskContent === task, '具名修复前版任务不连续')
    }
    task = row.taskContentHash
    version = row.version
  }
  return { reviewed, start, rows, version }
}

const approvalSnapshot = approval => ({ planning: approval.planningHashes, taskContent: approval.taskContentHash })

/** 汇总的提交摘要不含签字值，因此使用原批准时还须核实最后一行。 */
export function matchesApproval(summary, approval) {
  const line = summary.split('\n').filter(line => /^[-*>\s]*Technical Review Approved:/.test(line)).pop()
  const [, actor, date] = /^Technical Review Approved: (.+) (\d{4}-\d\d-\d\d)$/.exec(line) ?? []
  return Boolean(actor && actor === approval?.approver && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date))
}

/** 最后一次人工批准之后，只可沿用逐条重算通过的纯修复。 */
export function verifiedBaseline(chain, approval, { stopAtPending = false } = {}) {
  const baseline = approval ? approvalSnapshot(approval) : chain.reviewed
  const anchor = planningVersion(baseline)
  let lastApproved = -1
  for (let i = chain.rows.length - 1; i >= 0; i--) {
    if (chain.rows[i].status === 'approved') { lastApproved = i; break }
  }
  check(lastApproved >= 0 ? chain.rows[lastApproved].version === anchor : anchor === chain.start, '不能定位唯一的批准版本')
  const index = lastApproved + 1
  check(!(stopAtPending ? chain.rows.slice(0, index) : chain.rows).some(row => row.status === 'pending-approval'), '存在待批准的规划登记')
  let current = baseline
  for (const row of chain.rows.slice(index)) {
    if (stopAtPending && row.status === 'pending-approval') break
    check(approval && row.status === 'auto-verified' && row.baselineTaskContent === current.taskContent &&
      row.previousVersion === planningVersion(current), '批准后的登记不是连续纯修复')
    current = { planning: { ...baseline.planning, 'tasks.md': null }, taskContent: row.taskContentHash }
    check(row.version === planningVersion(current), '自动核验的任务版本不一致')
  }
  return current
}
