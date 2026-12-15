import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { digestText, planningVersion, readOpsxState, reportCommitted, unsignedReview } from './opsx-state.mjs'
import { hash, planningSnapshot, text, planNumber, planRegistrations, planSections, section, verifiedPlan } from './planning.mjs'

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
  if (scope.previous === fact.previous && scope.planningHash === fact.planningHash) return false
  if (scope.planningHash === fact.planningHash || parsed.tier !== scope.tier ||
      scope.solution !== parsed.solution || JSON.stringify(scope.signals) !== JSON.stringify(parsed.signals)) return true
  const input = planSections(section(summary, h => h.endsWith('评审输入版本')).body).top
  const base = planNumber(input, '登记基线序号', '评审输入版本')
  if (!Number.isSafeInteger(base)) return true
  if (state) {
    const rows = (state.planningUpdates ?? []).filter(row => row.sequence > base)
    return !rows.length || rows[rows.length - 1].version !== fact.planningHash || rows.some((row, i) =>
      row.sequence !== base + i + 1 || row.requiresReReview || !['condition-landing', 'scope-narrowing', 'wording'].includes(row.tier))
  }
  const { top, verified } = planSections(section(summary, h => h === '定稿与签字后修改').body)
  const { rows, last } = planRegistrations(top)
  if (!verified || last <= base || (base && !rows.some(row => Number(row[0]) === base))) return true
  if (rows.some(row => Number(row[0]) > base && row[5] === '方案变更')) return true
  const checked = verifiedPlan(verified, last)
  return planningVersion({ planning: Object.fromEntries(checked.files), taskContent: checked.tasks }) !== fact.planningHash
}

/** 所有入口读同一份判定。即使首次分级或旧记录过期，也返回写入所需的版本。 */
export function preReview(root, snapshot, { forPublication = false } = {}) {
  const fact = { decision: 'invalid', reason: '', tier: null, solution: null, business: null, roles: null,
    signals: null, managed: false, previous: null, planningHash: null, needsReview: false }
  try {
    const snap = snapshot ?? planningSnapshot(root)
    if (Object.values(snap.planning).every(Boolean) && Object.keys(snap.planning).some(p => p.endsWith('/spec.md'))) {
      fact.planningHash = planningVersion(snap)
    }
    const overview = text(root, 'overview.md') ?? ''
    const lines = overview.split(/\r?\n/), records = lines.filter(l => tierLine.test(l))
    const summary = text(root, 'review-summary.md'), proposal = text(root, 'proposal.md') ?? ''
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
    const parsed = parseDecision(records[0], fact.planningHash)
    if (state) {
      const wanted = decisionRecord(records[0], fact.planningHash)
      check(state.tier === parsed.tier && Object.entries(wanted).every(([k,v]) => record?.[k] === v), '分级行与受管状态不符，请恢复')
    }
    if (parsed.decision === 'exempt') {
      check(summary === null && !state?.technicalReview && !state?.approval, '免审与评审汇总或批准记录冲突')
    } else {
      fact.needsReview = true
      if (!forPublication && summary !== null) {
        const scope = reviewScope(summary)
        if (scope) {
          check(reportCommitted(unsignedReview(summary), state?.technicalReview), '评审发布未提交')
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
