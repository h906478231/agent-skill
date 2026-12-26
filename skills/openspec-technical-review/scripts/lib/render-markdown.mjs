/** 将评审输入的结构化数据转成固定 Markdown 结构，不读取工作区。 */
import { parseTables, section } from '../verify-report-fields.mjs'

import { REVIEW_ROLES as TECHNICAL_ROLES } from './pre-review.mjs'
import { digestText, planningVersion } from './opsx-state.mjs'
export { TECHNICAL_ROLES }
export const QUALITY_AXES = ['standards', 'spec-fidelity']
const ROLE_PREFIX = { business: 'BIZ', architecture: 'ARCH', concurrency: 'CONC', performance: 'PERF', database: 'DB', security: 'SEC', standards: 'STD', 'spec-fidelity': 'SPEC' }
const SEVERITIES = ['Blocker', 'Major', 'Minor']
const FINDING_COLUMNS = ['ID', '严重级别', '影响业务功能', '位置', '涉及代码模块', '一句话白话', '触发场景', '不修的后果', '建议修复', '闭环状态']
const LEDGER_COLUMNS = ['ID', '严重级别', '首次轮次', '状态', '处理轮次', '闭环依据']
const MACHINE_KEY = /^(?:[\s>*+`_-]|\d+[.)])*(?:Gate-Level|Gate-Verdict|Technical Review Approved|复核|Code Review Verdict|Carried Axis|Verify-Verdict|Critical-Count|Review-Conditions-SHA256|Review-Decisions-SHA256|Fingerprint)[\s*_`]*[:：]/i
const TRACK_SENTINEL = /\[opsx-track:/i
const SAFE_CHANGE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const SAFE_ARCHIVE_DIR = /^\d{4}-\d{2}-\d{2}-[A-Za-z0-9][A-Za-z0-9._-]*$/
const SAFE_EVIDENCE_PATH = /^evidence\/slice-[A-Za-z0-9._-]+\.md$/
const SAFE_TASK_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const GIT_TREE_FP = /^git-tree:[0-9a-f]{40,64}$/
const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/
const LOCATION = /[^\s`:：|]+:[1-9]\d*/
const TEST_NAME = /\b[A-Z][\w$]*[.#](?!(?:java|kt|kts|groovy|scala|js|mjs|cjs|jsx|ts|tsx|vue|py|go|rb|php|cs|swift|rs|c|cc|cpp|h|hpp|sql|sh|md|txt|json|ya?ml|xml|html|css|properties|gradle)\b)[a-z_$][\w$]*\b/
export const hasClosureLocation = text => LOCATION.test(text) || TEST_NAME.test(text)
const GOAL = /^\[(目标 [1-9]\d*|不命中|原有)\](?:\s|$)/
const MAX_FINDINGS = 100
const MAX_PK_ENTRIES = 100
const MAX_PK_PATH_BYTES = 256
const SHA256_LOWER = /^[0-9a-f]{64}$/
const PK_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/
const PK_ENCODED_TRAVERSAL_RE = /%2e|%2f|%5c|%00/i
const ACTION_LABELS = { 'fix-code': '修代码', 'add-task': '补任务', 'update-design': '改设计', 'fix-wording': '改措辞' }
const LEGACY_ACTIONS = { B: 'fix-code', C1: 'add-task', C2: 'update-design', C3: 'fix-wording' }
const QUALITY_STATUSES = ['open', 'closed', 'risk-accepted', 'false-positive']

function requireInput(condition, message) {
  if (!condition) throw new Error(message)
}

/** 自由文本只进入单元格或单行卡片，逐行检查机器字段及围栏配对。 */
function checkedText(value, field, { optional = false } = {}) {
  if (optional && value === undefined) return ''
  requireInput(typeof value === 'string' && value.trim(), `缺少有效字段：${field}`)
  const normalized = value.replace(/\r\n?/g, '\n')
  requireInput(!TRACK_SENTINEL.test(normalized), `正文含保留的跟踪标记哨兵前缀：${field}`)
  let fence = null
  for (const line of normalized.split('\n')) {
    requireInput(!MACHINE_KEY.test(line), `正文含门禁机器字段：${field}`)
    const marker = /^\s*(?:>[ \t]*|(?:[-+*]|\d+[.)])[ \t]+)*(`{3,}|~{3,})(.*)$/.exec(line)
    if (!marker) continue
    const [, delimiter, tail] = marker
    if (!fence) fence = delimiter
    else if (delimiter[0] === fence[0] && delimiter.length >= fence.length && !tail.trim()) fence = null
  }
  requireInput(!fence, `正文含未闭合的代码围栏：${field}`)
  return normalized.trim()
}

const cell = value => String(value ?? '').replace(/\\+(?=\|)/g, escapes => '&#92;'.repeat(escapes.length)).replace(/\|/g, '\\|').replace(/\r\n?|\n/g, '<br>')
const table = (columns, rows) => [columns, columns.map(() => '---'), ...rows].map(row => `| ${row.map(cell).join(' | ')} |`).join('\n')
const report = sections => sections.join('\n\n') + '\n'

function isCalendarDate(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? '')
  if (!m) return false
  const [y, mo, d] = m.slice(1).map(Number)
  const dt = new Date(Date.UTC(y, mo - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d
}

function normalizeTrackReminder(reminder, field, depth = 0) {
  requireInput(reminder && typeof reminder === 'object' && !Array.isArray(reminder), `${field}.reminder 须为对象`)
  const { type } = reminder
  if (type === 'none') return { type: 'none', raw: '' }
  if (type === 'date') {
    requireInput(isCalendarDate(reminder.date), `${field}.reminder.date 无效`)
    return { type: 'date', date: reminder.date, raw: reminder.raw !== undefined ? checkedText(reminder.raw, `${field}.reminder.raw`) : reminder.date }
  }
  if (type === 'change') {
    requireInput(typeof reminder.change === 'string' && SAFE_CHANGE_ID.test(reminder.change) && reminder.change !== 'archive', `${field}.reminder.change 无效`)
    return { type: 'change', change: reminder.change, raw: reminder.raw !== undefined ? checkedText(reminder.raw, `${field}.reminder.raw`) : reminder.change }
  }
  if (type === 'business') {
    const scenario = checkedText(reminder.scenario ?? reminder.raw, `${field}.reminder.scenario`)
    return { type: 'business', scenario, raw: scenario }
  }
  if (type === 'composite' && depth === 0) {
    const op = reminder.op === 'all' || reminder.op === 'any' ? reminder.op : null
    requireInput(Array.isArray(reminder.conditions) && reminder.conditions.length >= 2 && reminder.conditions.length <= 10, `${field}.reminder.conditions 须含 2 至 10 项`)
    const conditions = reminder.conditions.map((c, idx) => normalizeTrackReminder(c, `${field}.reminder.conditions[${idx}]`, 1))
    const raw = reminder.raw !== undefined ? checkedText(reminder.raw, `${field}.reminder.raw`) : conditions.map(c => c.raw).join('；')
    return { type: 'composite', op, conditions, raw }
  }
  throw new Error(`${field}.reminder 类型无效：${type}`)
}

function normalizeTracking(tracking, field) {
  if (tracking === undefined || tracking === null) return null
  requireInput(typeof tracking === 'object' && !Array.isArray(tracking) && typeof tracking.track === 'boolean', `${field}.tracking 须为含布尔 track 的对象`)
  if (!tracking.track) return { track: false }
  const reminder = tracking.reminder === undefined || tracking.reminder === null
    ? { type: 'none', raw: '' }
    : normalizeTrackReminder(tracking.reminder, field)
  return { track: true, reminder }
}

function formatTrackSuffix(tracking) {
  if (!tracking) return ''
  return ` [opsx-track:v1 ${JSON.stringify(tracking)}]`
}

/** 兼容读取历史前缀。新报告统一使用动作标签。 */
export function readActionCategory(value) {
  const legacy = /^\[根因 (B|C[1-3])\]/.exec(value)?.[1]
  if (legacy) return LEGACY_ACTIONS[legacy]
  const label = /^\[分类 ([^\]]+)\]/.exec(value)?.[1]
  return Object.keys(ACTION_LABELS).find(key => ACTION_LABELS[key] === label) ?? null
}

function objectArray(value, field, limit = MAX_FINDINGS) {
  requireInput(Array.isArray(value) && value.length <= limit && value.every(item => item && typeof item === 'object' && !Array.isArray(item)), `${field} 必须是至多 ${limit} 个对象的数组`)
  return value
}

export function normalizeFindings(input, roles, { quality = false } = {}) {
  const ids = new Set()
  return objectArray(input, 'findings').map(item => {
    const { id, severity } = item
    const role = item.role ?? (roles.length === 1 ? roles[0] : roles.find(name => id?.split?.('-')[0] === ROLE_PREFIX[name]))
    const prefix = ROLE_PREFIX[role]
    requireInput(roles.includes(role) && typeof id === 'string' && new RegExp(`^${prefix}-[0-9]{1,8}$`).test(id) && !ids.has(id), 'finding ID、所属维度或唯一性无效')
    ids.add(id)
    requireInput(SEVERITIES.includes(severity), `${id} 严重级别无效`)
    const fields = Object.fromEntries(['feature', 'location', 'modules', 'summary', 'trigger', 'impact', 'recommendation'].map(key => [key, checkedText(item[key], `${id}.${key}`)]))
    const goalRelation = GOAL.exec(fields.impact)?.[1] ?? null
    requireInput(LOCATION.test(fields.location), `${id} 位置须含文件和行号`)
    if (quality) {
      requireInput(severity !== 'Blocker' || /^\[B[1-5]\](?:\s|$)/.test(fields.trigger), `${id} 缺少 Blocker 判据`)
    } else {
      requireInput(/^\[T[1-4]\](?:\s|$)/.test(fields.trigger) && goalRelation, `${id} 缺少触发方式代码或目标关系`)
    }
    let actionCategory = null
    if (role === 'spec-fidelity') {
      const prefix = readActionCategory(fields.recommendation)
      actionCategory = item.actionCategory ?? prefix
      requireInput(Object.keys(ACTION_LABELS).includes(actionCategory) && (!prefix || prefix === actionCategory), `${id} 缺少有效动作类别或类别与前缀不一致`)
      fields.recommendation = `[分类 ${ACTION_LABELS[actionCategory]}] ${fields.recommendation.replace(/^\[(?:分类|根因) [^\]]+\]\s*/, '')}`
    }
    const status = quality ? item.status ?? 'open' : 'open'
    requireInput(QUALITY_STATUSES.includes(status), `${id} 闭环状态无效`)
    const closure = status === 'open' ? '' : checkedText(item.closure, `${id}.closure`)
    requireInput(status !== 'closed' || hasClosureLocation(closure), `${id} 闭环依据须为文件:行号或测试名`)
    const firstRound = quality ? item.firstRound ?? 'R1' : 'R1'
    const closedRound = status === 'open' ? '' : item.closedRound ?? firstRound
    requireInput(/^R[1-9]\d*$/.test(firstRound) && (!closedRound || /^R[1-9]\d*$/.test(closedRound)), `${id} 评审轮次无效`)
    return { id, role, severity, ...fields, goalRelation, actionCategory, status, closure, firstRound, closedRound }
  })
}

export const findingIndex = findings => findings.map(({ id, role, severity, goalRelation, actionCategory, status }) => ({ id, role, severity, goalRelation, actionCategory, status }))
export const openBlockers = (findings, quality = false) => findings.filter(item => item.status === 'open' && item.severity === 'Blocker' && (quality || item.goalRelation.startsWith('目标 ')))
const findingRow = item => [item.id, item.severity, item.feature, item.location, item.modules, item.summary, item.trigger, item.impact, item.recommendation, 'open']
const plainCard = text => cell(text.replace(/^\[(?:T[1-4]|B[1-5]|目标 \d+|原有|不命中|分类 [^\]]+)\]\s*/, ''))
const cards = findings => findings.map(item => `### ${item.id}\n\n- ${cell(item.summary)}\n- 何时发生：${plainCard(item.trigger)}\n- 后果：${plainCard(item.impact)}\n- 处理：${plainCard(item.recommendation)}`).join('\n\n')
const counts = findings => SEVERITIES.map(severity => findings.filter(item => item.status === 'open' && item.severity === severity).length)

/** 已移出开放 Findings 的条目从台账续入，动作类别按 ID 保留。 */
export function qualityHistory(body, role, updated, carried = false) {
  if (!body) return []
  const records = new Map()
  if (role === 'spec-fidelity') {
    for (const match of body.matchAll(/^- (SPEC-[0-9]+)[：:]\s*(\[(?:分类|根因) [^\]]+\])/gm)) records.set(match[1], readActionCategory(match[2]))
  }
  const rows = title => parseTables(section(body, title)).filter(row => /^(?:STD|SPEC)-[0-9]+$/.test(row.ID))
  const open = carried ? new Map(rows('Findings').filter(row => !QUALITY_STATUSES.slice(1).includes(row['闭环状态']?.toLowerCase()))
    .map(row => [row.ID, row])) : new Map()
  const previous = []
  const seen = new Set()
  for (const row of rows('Finding 台账')) {
    const { ID: id, 严重级别: severity, 首次轮次: firstRound, 状态, 闭环依据: closure } = row
    const status = 状态?.toLowerCase()
    const closedRound = row['闭环轮次'] ?? row['处理轮次']
    requireInput(!seen.has(id) && QUALITY_STATUSES.includes(status), `${id} 台账重复或状态无效`)
    seen.add(id)
    const current = updated.find(item => item.id === id)
    if (current) {
      requireInput(current.firstRound === firstRound, `${id} 必须保留首次评审轮次`)
      continue
    }
    requireInput(carried || status !== 'open', `${id} 仍开放，请在发布输入中保留该条或给出闭环依据`)
    const entry = { id, role, severity, goalRelation: null, actionCategory: records.get(id) ?? null, status, firstRound, closedRound, closure }
    if (status === 'open') {
      const finding = open.get(id)
      requireInput(finding?.['严重级别'] === severity, `${id} 缺少沿用的开放发现正文或严重级别不符`)
      const fields = Object.fromEntries(['feature', 'location', 'modules', 'summary', 'trigger', 'impact', 'recommendation']
        .map((key, index) => [key, finding[FINDING_COLUMNS[index + 2]]]))
      requireInput(Object.values(fields).every(Boolean), `${id} 缺少沿用的开放发现字段`)
      Object.assign(entry, fields, { actionCategory: entry.actionCategory ?? readActionCategory(fields.recommendation) })
      open.delete(id)
    }
    previous.push(entry)
  }
  requireInput(!open.size, '沿用的开放发现缺少台账')
  return previous
}

export function normalizeProjectKnowledge(input, allowedRoles) {
  if (input === undefined) return undefined
  requireInput(input && typeof input === 'object' && !Array.isArray(input), 'projectKnowledge 须为对象')
  const topKeys = Object.keys(input)
  requireInput(topKeys.every(k => k === 'batchFingerprint' || k === 'entries'), 'projectKnowledge 仅允许 batchFingerprint 与 entries 字段')
  requireInput(typeof input.batchFingerprint === 'string' && SHA256_LOWER.test(input.batchFingerprint), 'projectKnowledge.batchFingerprint 须为 64 位小写十六进制')
  requireInput(Array.isArray(input.entries) && input.entries.length >= 1 && input.entries.length <= MAX_PK_ENTRIES, `projectKnowledge.entries 须为 1 至 ${MAX_PK_ENTRIES} 条数组`)

  const seenPaths = new Set()
  const normalized = input.entries.map((entry, idx) => {
    requireInput(entry && typeof entry === 'object' && !Array.isArray(entry), `projectKnowledge.entries[${idx}] 须为对象`)
    const entryKeys = Object.keys(entry)
    requireInput(entryKeys.every(k => k === 'path' || k === 'sha256' || k === 'roles'), `projectKnowledge.entries[${idx}] 仅允许 path、sha256、roles 受控字段`)
    const { path: p, sha256: s, roles } = entry
    requireInput(typeof p === 'string' && p.length > 0 && Buffer.byteLength(p, 'utf8') <= MAX_PK_PATH_BYTES, `projectKnowledge.entries[${idx}].path 无效或超过 ${MAX_PK_PATH_BYTES} 字节`)
    requireInput(
      !/[\x00-\x1f\x7f|\\]/.test(p) &&
      !PK_SCHEME_RE.test(p) &&
      !PK_ENCODED_TRAVERSAL_RE.test(p) &&
      !p.startsWith('/') &&
      !p.endsWith('/') &&
      !p.includes('//'),
      `projectKnowledge.entries[${idx}].path 非规范单行相对路径`,
    )
    const segments = p.split('/')
    requireInput(segments.every(seg => seg.length > 0 && seg !== '.' && seg !== '..'), `projectKnowledge.entries[${idx}].path 含非法路径段`)
    requireInput(!seenPaths.has(p), `projectKnowledge.entries 包含重复路径：${p}`)
    seenPaths.add(p)
    requireInput(typeof s === 'string' && SHA256_LOWER.test(s), `projectKnowledge.entries[${idx}].sha256 须为 64 位小写十六进制`)
    requireInput(Array.isArray(roles) && roles.length >= 1 && new Set(roles).size === roles.length && roles.every(r => typeof r === 'string' && allowedRoles.includes(r)), `projectKnowledge.entries[${idx}].roles 无效`)
    return { path: p, sha256: s, roles: [...roles] }
  })

  requireInput(seenPaths.has('AGENTS.md'), 'projectKnowledge.entries 必须包含根 AGENTS.md')
  normalized.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const expectedFp = digestText(normalized.map(e => `${e.path}\0${e.sha256}\n`).join(''))
  requireInput(expectedFp === input.batchFingerprint, 'projectKnowledge.batchFingerprint 与 entries 规范算式不一致')
  return { batchFingerprint: input.batchFingerprint, entries: normalized }
}

function renderProjectKnowledgeSection(projectKnowledge) {
  if (!projectKnowledge) return ''
  return `## 项目知识输入\n\n批次指纹：\`${projectKnowledge.batchFingerprint}\`\n\n${table(
    ['规范相对路径', '内容 SHA-256', '适用角色'],
    projectKnowledge.entries.map(e => [e.path, e.sha256, e.roles.join('、')]),
  )}`
}

export function businessCoverage(value) {
  const rows = objectArray(value, 'businessCoverage', Number.MAX_SAFE_INTEGER)
  requireInput(rows.length, '业务复核必须提供覆盖依据')
  return rows.map((row, index) => {
    const required = ['rule', 'scenario', 'basis', 'conclusion']
    if (row.expectedResult !== undefined || row.designResult !== undefined || row.calculation === true) {
      required.push('expectedResult', 'designResult')
    }
    return required.map(field => checkedText(row[field], `businessCoverage[${index}].${field}`))
  })
}

/** 技术评审保留原始台账轮次与处理记录，写入端复核台账变更。 */
export function renderTechnicalReview(change, input, context) {
  const { roles, rerun, findings, closures, round, tier, expected, baselineSequence, conditions, pendingRoles = [] } = input
  const { priorRoles, registrations, pending, conditionReady } = context
  const reports = {}
  const dimensionRows = []
  const all = []
  for (const role of roles) {
    const prior = priorRoles[role]
    const updating = rerun.includes(role)
    requireInput(updating || pendingRoles.includes(role) || prior.present, `缺少沿用维度报告：${role}`)
    const open = updating ? findings.filter(item => item.role === role) : prior.open.map(row => {
      const [id, severity, feature, location, modules, summary, trigger, impact, recommendation] = row
      return { role, id, severity, feature, location, modules, summary, trigger, impact, recommendation,
        goalRelation: GOAL.exec(impact)?.[1] ?? '目标 1', actionCategory: null, status: 'open' }
    })
    all.push(...open)
    const active = open.filter(item => item.goalRelation.startsWith('目标 '))
    if (pendingRoles.includes(role)) {
      dimensionRows.push([role, '待执行', ...counts(active), '业务阻断，旧开放问题待复核'])
      continue
    }
    const verdict = openBlockers(active).length ? '打回' : conditions.some(item => item.role === role) || active.some(item => item.severity === 'Major') ? '有条件通过' : '通过'
    dimensionRows.push([`[${role}](review/${role}.md)`, verdict, ...counts(active), updating ? '本轮重跑' : input.previous ? `沿用上轮：${checkedText(input.reuseBasis?.[role], '沿用依据')}` : '沿用上轮'])
    if (!updating) continue
    const processed = closures.filter(item => item.role === role)
    const closed = prior.ledger.filter(row => row[3] !== 'open' && !open.some(item => item.id === row[0]))
      .map(row => row.map(value => value.replace(/\\\|/g, '|')))
    const records = []
    for (const item of processed) {
      const { id, status, basis, actor, date, source, reason, pickup, destination, tracking } = item
      const row = prior.open.find(row => row[0] === id)
      const old = prior.ledger.find(row => row[0] === id)
      requireInput(!open.some(finding => finding.id === id), `${id} 同时列为开放和已处理`)
      // 重放同一发布时，已落地的本轮决定保留原字节。
      if (!row && old?.[3] === status && old[4] === round) continue
      requireInput(row && row[1] !== 'Minor', `${id} 缺少可核对的上轮开放发现`)
      const decision = `${round}:${id}:${1 + (prior.decisions[`${round}:${id}`] ?? 0)}`
      closed.push([id, row[1], old?.[2] ?? prior.round, status, round, status === 'closed' ? basis : decision])
      records.push([
        `### ${id} · ${decision}`, '',
        `- 处理方式：${status}`, `- 闭环依据：${cell(basis)}`, `- 决定人与日期：${cell(actor)} ${cell(date)}`,
        `- 来源：${cell(source)}`, `- 理由：${cell(reason)}${formatTrackSuffix(tracking)}`,
        ...(pickup ? [`- 捡起条件：${cell(pickup)}`] : []),
        ...(destination ? [`- 去向：${cell(destination)}`] : []), '',
        table(FINDING_COLUMNS, []), prior.originalRows[id],
      ].join('\n'))
    }
    const ledger = open.filter(item => item.severity !== 'Minor').map(item => [item.id, item.severity, prior.ledger.find(row => row[0] === item.id)?.[2] ?? round, 'open', '', ''])
    reports[role] = report([
      `# ${role} 技术评审`,
      role === 'business' ? `## 业务规则覆盖\n\n${table(['规则', '场景', '依据', '结论', '预期结果', '方案结果'],
        input.businessCoverage.map(row => [...row, ...Array(6 - row.length).fill('')]))}` : '',
      `## Findings\n\n${table(FINDING_COLUMNS, open.map(findingRow))}${prior.retainedRows.length ? `\n${prior.retainedRows.join('\n')}` : ''}`,
      `## Finding 台账\n\n${table(LEDGER_COLUMNS, [...ledger, ...closed])}`,
      prior.records || records.length ? `## 处理记录\n\n${[prior.records.trim(), ...records].filter(Boolean).join('\n\n')}` : '',
      open.length ? `## 问题卡片\n\n${cards(open)}` : '',
      `## 结论\n\n${role} 评审结论：${verdict}`,
    ].filter(Boolean))
  }
  requireInput(all.length + closures.length <= MAX_FINDINGS, '含沿用维度的 findings 超过 100 条')
  const active = all.filter(item => item.goalRelation.startsWith('目标 '))
  const unlanded = active.some(item => item.severity === 'Major' && !conditions.some(condition => condition.finding === item.id && condition.role === item.role))
  requireInput(!pendingRoles.length || input.resolving || openBlockers(active).some(f => f.role === 'business'), '待执行专项缺少本轮业务阻断依据')
  const verdict = pendingRoles.length || openBlockers(active).length || unlanded || pending || !conditionReady ? 'BLOCKED' : 'READY_FOR_HUMAN_APPROVAL'
  const scope = input.previous && {
    previous: input.previous, round, tier, solution: input.solution, signals: input.signals, planningHash: planningVersion(expected), roles: [...roles].sort(), rerun, pendingRoles,
    reports: Object.fromEntries(roles.filter(role => !pendingRoles.includes(role)).map(role => [role, reports[role] ? digestText(reports[role]) : expected.reports[`review/${role}.md`]])),
  }
  const summary = report([
    `# 技术评审汇总（${change}）`,
    ...(scope ? [`评审轮次：${round}\n评审依据版本：1\n<!-- opsx-review:${JSON.stringify(scope)} -->`] : []),
    ...(scope ? [`未选专项依据：见 [overview.md](overview.md) 分级行的「依据」及所引场景（规划 ${scope.planningHash}，判定 ${scope.previous}）。`] : []),
    ...(roles.includes('business') ? ['业务覆盖：已核对重要规则、场景及依据，见[业务报告](review/business.md)。'] : []),
    `## 各维度结论一览表\n\n${table(['维度', '结论', 'Blocker 数', 'Major 数', 'Minor 数', '本轮状态'], dimensionRows)}`,
    `## 已确认风险详细清单\n\n${table(FINDING_COLUMNS, all.map(findingRow))}`,
    ...(all.length ? [`## 问题卡片\n\n${cards(all)}`] : []),
    `## 「有条件通过」的条件清单\n\n${conditions.length ? table(['条件ID', '来源维度', '来源 finding ID', '条件内容', '对应任务或行号', '状态'], conditions.map(item => [item.id, item.role, item.finding, item.wording, item.location, item.status])) : '无'}`,
    renderProjectKnowledgeSection(input.projectKnowledge),
    `## 评审输入版本\n\n登记基线序号：${baselineSequence}\n\n任务内容 SHA-256：\`${expected.taskContent}\`\n\n${table(['规划文件', '原始 SHA-256'], Object.entries(expected.planning).filter(([, sha]) => sha !== null))}`,
    ...(verdict === 'READY_FOR_HUMAN_APPROVAL' ? [`定稿轮：${round}`] : []),
    registrations,
    pending,
    `## 人工确认区\n\nGate-Level: ${tier}\nGate-Verdict: ${verdict}\nTechnical Review Approved: __________`,
  ].filter(Boolean))
  return { reports, summary, verdict, counts: counts(active), findings: all }
}

export function normalizeTechnicalClosures(input = [], roles) {
  const ids = new Set()
  return objectArray(input, 'closures').map(item => {
    const { id, role, status } = item
    requireInput(roles.includes(role) && typeof id === 'string' && new RegExp(`^${ROLE_PREFIX[role]}-[0-9]{1,8}$`).test(id) &&
      !ids.has(id) && ['closed', 'risk-accepted', 'false-positive', 'deferred'].includes(status), '技术评审处理的维度、ID 或状态无效')
    ids.add(id)
    const fields = Object.fromEntries(['basis', 'actor', 'date', 'source', 'reason', 'pickup', 'destination'].map(key => [
      key, checkedText(item[key], `${id}.${key}`, { optional: key === 'pickup' && ['closed', 'false-positive'].includes(status) || key === 'destination' && status !== 'deferred' }),
    ]))
    requireInput(status !== 'closed' || hasClosureLocation(fields.basis), `${id} 闭环依据须为文件:行号或测试名`)
    const tracking = normalizeTracking(item.tracking, id)
    requireInput(!tracking || ['deferred', 'risk-accepted'].includes(status), `${id} 只有 deferred 或 risk-accepted 可提交 tracking`)
    return { id, role, status, ...fields, ...(tracking ? { tracking } : {}) }
  })
}

export function normalizeConditions(input = []) {
  const ids = new Set()
  return objectArray(input, 'conditions').map(item => {
    const { id, role, finding, status } = item
    requireInput(typeof id === 'string' && /^(?:C-[A-Z]+-[0-9]{1,8}|R[0-9]+-C[0-9]+)$/.test(id) && !ids.has(id) && TECHNICAL_ROLES.includes(role) && new RegExp(`^${ROLE_PREFIX[role]}-[0-9]{1,8}$`).test(finding), '评审条件 ID、维度或来源无效')
    ids.add(id)
    requireInput(['待处理', '已写入', 'risk-accepted', 'false-positive', 'deferred'].includes(status), `${id} 条件状态无效`)
    return {
      id, role, finding, status, wording: checkedText(item.wording, `${id}.wording`),
      location: item.location === '' ? '' : checkedText(item.location, `${id}.location`, { optional: true }),
      landingText: checkedText(item.landingText, `${id}.landingText`, { optional: true }),
    }
  })
}

/** 双轴使用同一份 CLI 基线，按开放条目重算各自结论和汇总。 */
const QUALITY_SECTIONS = {
  coverage: ['规格覆盖矩阵', ['Requirement / Scenario', '实现位置', '验证证据（测试或 evidence 文件）', '状态']],
  deviations: ['设计偏离清单', ['偏离项（含对应 SPEC ID）', 'design 中有无', '建议：修复代码 / 用户决定']],
  closures: ['上轮闭环验证', ['ID', '复核结果', '证据']],
  decisions: ['处理记录', ['ID', '处理方式', '决定人与日期', '来源', '理由与依据']],
  suggestions: ['建议', ['建议']],
}

export function normalizeQualityEvidence(input = {}) {
  requireInput(input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).every(role => QUALITY_AXES.includes(role)), '双轴证据的评审轴无效')
  return Object.fromEntries(Object.entries(input).map(([role, evidence]) => {
    requireInput(evidence && typeof evidence === 'object' && !Array.isArray(evidence), '双轴证据须为对象')
    const prefix = ROLE_PREFIX[role]
    return [role, Object.fromEntries(Object.entries(evidence).map(([key, rows]) => {
      if (key === 'decisionTracking') {
        requireInput(rows && typeof rows === 'object' && !Array.isArray(rows), 'decisionTracking 须为对象')
        const entries = Object.entries(rows)
        requireInput(entries.length <= MAX_FINDINGS, 'decisionTracking 条目超过上限')
        return [key, Object.fromEntries(entries.map(([id, trackVal]) => {
          requireInput(new RegExp(`^${prefix}-[0-9]{1,8}$`).test(id), `decisionTracking ID 与轴不匹配：${id}`)
          return [id, normalizeTracking(trackVal, `${role}.decisionTracking.${id}`)]
        }))]
      }
      const columns = QUALITY_SECTIONS[key]?.[1]
      requireInput(columns && (!['coverage', 'deviations'].includes(key) || role === 'spec-fidelity') &&
        Array.isArray(rows) && rows.length <= MAX_FINDINGS, `无效的双轴证据：${key}`)
      return [key, rows.map(row => {
        requireInput(Array.isArray(row) && row.length === columns.length, `双轴证据列数无效：${key}`)
        return row.map(value => checkedText(value, key))
      })]
    }))]
  }))
}

// 回复定位标识同一次决定；重发旧回复不得越过后来的撤回或重开。
function qualityDecisions(prior, pending, axis, decisionTracking = null) {
  const existing = section(prior ?? '', '处理记录') ?? ''
  const history = new Map(), last = new Map()
  const key = (id, origin) => JSON.stringify([id, origin])
  for (const line of existing.split('\n')) {
    const fields = line.split(' | ')
    const id = /^\| ((?:STD|SPEC)-\d+)$/.exec(fields[0])?.[1]
    if (!id) continue
    history.set(key(id, fields[3]), line)
    last.set(id, line)
  }
  const result = []
  const append = row => {
    const identity = key(row[0], cell(row[3]))
    const line = `| ${row.map(cell).join(' | ')} |`
    if (history.has(identity)) {
      requireInput(history.get(identity) === line, `${row[0]} 回复来源与历史决定冲突，请核对本次回复`)
      return
    }
    history.set(identity, line)
    result.push(row)
  }
  for (const item of axis) {
    const old = last.get(item.id)
    const hash = digestText(`| ${findingRow(item).map(cell).join(' | ')} |`)
    if (old?.startsWith(`| ${item.id} | 修复 |`) && (item.status !== 'open' || !old.endsWith(`；发现 SHA-256：${hash} |`))) {
      // 这是核验状态，不是代替用户做决定。即便后来恢复相同正文也不能恢复旧授权。
      append([item.id, '依据失效', '—', `报告核对：${digestText(old)}`, '发现已关闭或原文不再匹配'])
    }
  }
  const trackingMap = decisionTracking && typeof decisionTracking === 'object' ? decisionTracking : {}
  const pendingIds = new Set((pending ?? []).map(row => row[0]))
  for (const trackedId of Object.keys(trackingMap)) {
    requireInput(pendingIds.has(trackedId), `decisionTracking 指向了未在本次 decisions 中出现的 ID：${trackedId}`)
  }
  for (const row of pending ?? []) {
    const item = axis.find(item => item.id === row[0])
    const track = trackingMap[row[0]] ?? null
    if (row[1] === '修复') {
      requireInput(!track, `${row[0]} 处理方式为「修复」，禁止附加 decisionTracking`)
      if (!/；任务 SHA-256：[a-f0-9]{64}$/.test(row[4])) { append(row); continue }
      requireInput(item?.status === 'open', `${row[0]} 须为本轴开放发现`)
      const hash = digestText(`| ${findingRow(item).map(cell).join(' | ')} |`)
      append([...row.slice(0, 4), `${row[4]}；发现 SHA-256：${hash}`])
      continue
    }
    if (track) {
      requireInput(row[1] === 'risk-accepted', `${row[0]} 只有 risk-accepted 决定可附加 decisionTracking`)
      append([...row.slice(0, 4), `${row[4]}${formatTrackSuffix(track)}`])
      continue
    }
    append(row)
  }
  return result
}

function qualitySections(prior, evidence = {}, axis) {
  const sections = []
  for (const [key, [heading, columns]] of Object.entries(QUALITY_SECTIONS)) {
    const pending = key === 'decisions' ? qualityDecisions(prior, evidence[key], axis, evidence.decisionTracking) : evidence[key]
    const existing = prior?.split(`\n## ${heading}\n`)[1]?.split(/\n## /)[0].trim()
    const append = !['coverage', 'deviations'].includes(key)
    if (!append && pending?.length === 0) {
      sections.push(`## ${heading}\n\n无。`)
      continue
    }
    if (!pending?.length && !existing) continue
    const rendered = pending?.length ? (key === 'suggestions' ? pending.map(([line]) => `- ${cell(line)}`).join('\n') : table(columns, pending)) : ''
    // 增量重跑可替换已合并的矩阵与偏离清单，历史决定、建议与闭环验证只追加。
    const body = append && existing && rendered && existing.includes(rendered) ? existing :
      [!rendered || append ? existing : '', rendered].filter(Boolean).join('\n\n')
    sections.push(`## ${heading}\n\n${body}`)
  }
  return sections
}

export function renderQualityReview(change, findings, baseline, { prior, evidence, carried = false, projectKnowledge } = {}) {
  const reports = {}
  const summaries = []
  for (const role of QUALITY_AXES) {
    const axis = findings.filter(item => item.role === role)
    const open = axis.filter(item => item.status === 'open')
    const blockers = openBlockers(open, true).length
    const verdict = blockers ? '打回' : open.some(item => item.severity === 'Major') ? '有条件通过' : '通过'
    if (!carried || role !== 'spec-fidelity') reports[role] = report([
      `# ${role}（${change}）`,
      `## Findings\n\n${table(FINDING_COLUMNS, open.map(findingRow))}`,
      `## Finding 台账\n\n${table(LEDGER_COLUMNS, axis.map(item => [item.id, item.severity, item.firstRound, item.status, item.closedRound, item.closure]))}`,
      ...(role === 'spec-fidelity' && axis.some(item => item.actionCategory) ? [`## 动作类别记录\n\n${axis.filter(item => item.actionCategory).map(item => `- ${item.id}：[分类 ${ACTION_LABELS[item.actionCategory]}]`).join('\n')}`] : []),
      ...(open.length ? [`## 问题卡片\n\n${cards(open)}`] : []),
      ...qualitySections(prior?.[role], evidence?.[role], axis),
      '## 结论',
      `${role} 结论：${verdict}`,
      baseline.trimEnd(),
    ])
    summaries.push([`[${role}](review/${role}.md)`, verdict, ...counts(open)])
  }
  const verdict = openBlockers(findings, true).length ? 'BLOCKED' : 'PASSED'
  const summary = report([
    `# 双轴评审汇总（${change}）`,
    `## 双轴结论\n\n${table(['评审轴', '结论', 'Blocker 数', 'Major 数', 'Minor 数'], summaries)}`,
    ...(findings.some(item => item.status === 'open') ? [`## 问题卡片\n\n${cards(findings.filter(item => item.status === 'open'))}`] : []),
    renderProjectKnowledgeSection(projectKnowledge),
    `${baseline.trimEnd()}${carried ? '\n- Carried Axis: spec-fidelity' : ''}\nCode Review Verdict: ${verdict}`,
  ].filter(Boolean))
  return { reports, summary, verdict, counts: counts(findings) }
}

/** 校验遗留问题完整复合定位键：<归档目录名>/<评审维度>-<问题编号>（拒绝短编号或越界路径）。 */
function validateBacklogItemKey(itemKey) {
  requireInput(typeof itemKey === 'string' && !itemKey.includes('\0') && !itemKey.includes('\\') && !itemKey.includes('..'),
    `backlogChecks.itemKey 非法：${itemKey}`)
  const parts = itemKey.split('/')
  requireInput(parts.length === 2 && SAFE_ARCHIVE_DIR.test(parts[0]),
    `backlogChecks.itemKey 必须为完整复合定位键 <归档目录名>/<评审维度>-<问题编号>（拒绝短编号）：${itemKey}`)
  const rest = parts[1]
  let matched = false
  for (const [dim, prefix] of Object.entries(ROLE_PREFIX)) {
    if (rest.startsWith(`${dim}-`)) {
      const id = rest.slice(dim.length + 1)
      requireInput(new RegExp(`^${prefix}-[0-9]{1,8}$`).test(id), `backlogChecks.itemKey 编号前缀与维度不匹配：${itemKey}`)
      matched = true
      break
    }
  }
  requireInput(matched, `backlogChecks.itemKey 评审维度无效：${itemKey}`)
  return itemKey
}

/** 验证引用 CLI 计算的条件依据与指纹，报告只渲染通过字段白名单。 */
export function normalizeVerification(input) {
  const issues = objectArray(input.issues, 'issues').map(item => {
    requireInput(['CRITICAL', 'WARNING', 'SUGGESTION'].includes(item.severity), '验证问题严重级别无效')
    return { severity: item.severity, message: checkedText(item.message, 'issue.message') }
  })
  const checks = objectArray(input.checks ?? [], 'checks').map(item => {
    requireInput(typeof item.passed === 'boolean', '验证核对项缺少布尔结果')
    return { passed: item.passed, name: checkedText(item.name, 'check.name'), evidence: checkedText(item.evidence, 'check.evidence', { optional: true }) }
  })
  const seenBacklogKeys = new Set()
  const backlogChecks = objectArray(input.backlogChecks ?? [], 'backlogChecks', MAX_FINDINGS).map(item => {
    const itemKey = validateBacklogItemKey(item.itemKey)
    requireInput(!seenBacklogKeys.has(itemKey), `backlogChecks 包含重复定位键：${itemKey}`)
    seenBacklogKeys.add(itemKey)
    requireInput(typeof item.taskId === 'string' && SAFE_TASK_ID.test(item.taskId), `backlogChecks.taskId 无效：${item.taskId}`)
    requireInput(typeof item.passed === 'boolean', `backlogChecks.passed 须为布尔值：${itemKey}`)
    requireInput(typeof item.evidencePath === 'string' && SAFE_EVIDENCE_PATH.test(item.evidencePath) && !item.evidencePath.includes('..'),
      `backlogChecks.evidencePath 须为相对切片路径 evidence/slice-<id>.md：${item.evidencePath}`)
    let sliceFingerprint = ''
    if (item.sliceFingerprint !== undefined && item.sliceFingerprint !== '') {
      requireInput(typeof item.sliceFingerprint === 'string' && GIT_TREE_FP.test(item.sliceFingerprint),
        `backlogChecks.sliceFingerprint 格式无效：${item.sliceFingerprint}`)
      sliceFingerprint = item.sliceFingerprint
    }
    return { itemKey, taskId: item.taskId, passed: item.passed, evidencePath: item.evidencePath, sliceFingerprint }
  })
  const scorecard = objectArray(input.scorecard ?? [], 'scorecard').map(item => [
    checkedText(item.dimension, 'scorecard.dimension'), checkedText(item.result, 'scorecard.result'),
  ])
  let mvpActual
  if (input.mvpActual !== undefined) {
    const value = input.mvpActual
    requireInput(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join() === 'files,lines' &&
      [value.files, value.lines].every(item => Number.isSafeInteger(item) && item >= 0), 'mvpActual 只接受 files 与 lines 两项非负安全整数')
    mvpActual = { files: value.files, lines: value.lines }
  }
  return {
    issues, checks, backlogChecks, scorecard, mvpActual,
    mode: checkedText(input.mode, 'mode', { optional: true }) || '全量',
    reuse: checkedText(input.specFidelityReuse, 'specFidelityReuse', { optional: true }) || '不复用（本轮独立核对）',
  }
}

const signed = value => value > 0 ? `+${value}` : String(value)
/** 整数运算：对百分比的绝对值四舍五入后再加符号，取整为 0 时写 0%。 */
function percent(diff, base) {
  if (base === 0) return '百分比不适用'
  const rounded = Math.floor((Math.abs(diff) * 200 + base) / (base * 2))
  return rounded === 0 ? '0%' : `${diff < 0 ? '-' : '+'}${rounded}%`
}
/** 对比小节只由 CLI 读取的数字与固定文字组成，不拼接锁原文，不参与结论。 */
function mvpComparison({ estimate, limits, actual }) {
  if (!estimate) return `## MVP 锁估算对比\n\n不适用：\`tasks.md\` 没有写码前估算行`
  const limit = (value, unit) => value === '不限' ? '不限' : `${value} ${unit}`
  const lineDiff = actual.lines - estimate.lines
  return [
    '## MVP 锁估算对比', '',
    `- 估算：文件 ${estimate.files} 个，行数 ${estimate.lines} 行`,
    `- 实际：文件 ${actual.files} 个，行数 ${actual.lines} 行`,
    `- 差距：文件 ${signed(actual.files - estimate.files)} 个，行数 ${signed(lineDiff)} 行（${percent(lineDiff, estimate.lines)}）`,
    limits ? `- 锁上限：文件 ${limit(limits.files, '个')}，行数 ${limit(limits.lines, '行')}` : '- 锁上限：无法确定（锁重复或格式不符）',
  ].join('\n')
}

export function renderVerification(change, { issues, checks, backlogChecks = [], conditions, fingerprint, scorecard, mode, reuse, comparison = null }) {
  const criticalCount = issues.filter(item => item.severity === 'CRITICAL').length
  const verdict = criticalCount || conditions.some(item => !item.current) || checks.some(item => !item.passed) || backlogChecks.some(item => !item.passed) ? 'FAIL' : 'PASS'
  return {
    verdict, criticalCount,
    report: report([
      `# Verification Report: ${change}`,
      `- Verify Mode: ${cell(mode)}\n- Spec Fidelity Reuse: ${cell(reuse)}`,
      `## Summary\n\n${table(['Dimension', 'Status'], [...scorecard, ['评审条件', conditions.every(item => item.current) ? '已闭环' : '存在未闭环条件']])}`,
      `## 核对\n\n${table(['检查项', '结果', '依据'], checks.map(item => [item.name, item.passed ? '通过' : '未通过', item.evidence]))}`,
      ...(backlogChecks.length ? [`## 遗留问题逐项核对\n\n${table(['问题定位键', '关联任务', '结果', '切片证据', '证据指纹'], backlogChecks.map(item => [
        `\`${item.itemKey}\``,
        `\`${item.taskId}\``,
        item.passed ? '通过' : '未通过',
        `\`${item.evidencePath}\``,
        item.sliceFingerprint ? `\`${item.sliceFingerprint}\`` : '',
      ]))}`] : []),
      `## 评审条件\n\n${conditions.length ? table(['条件', '条件原文', '映射任务或行号', '当前处理记录', '状态'], conditions.map(item => [
        item.id, item.wording, item.location, item.handling ? `${item.handling.path} · ${item.handling.decision}` : '', item.current ? '已闭环' : '未闭环',
      ])) : '无'}`,
      `## Issues\n\n${table(['严重级别', '问题'], issues.map(item => [item.severity, item.message]))}`,
      ...(comparison ? [mvpComparison(comparison)] : []),
      `## Final Assessment\n\n${verdict === 'PASS' ? '验证通过。' : `验证打回。CRITICAL ${criticalCount} 项，请处理报告中的开放条件或未通过检查。`}`,
      `- Fingerprint: ${fingerprint}\n- Verify-Verdict: ${verdict}\n- Critical-Count: ${criticalCount}`,
    ]),
  }
}
