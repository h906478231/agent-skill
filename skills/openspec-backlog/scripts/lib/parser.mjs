/**
 * 归档评审报告（技术评审与双轴质量评审）、来源清单（backlog-manifest.json）、
 * 提案源问题表与验证报告 backlogChecks 的线性/无回溯解析器。
 */
import { existsSync, lstatSync, readdirSync } from 'node:fs'
import path from 'node:path'

import {
  ALL_DIMENSIONS,
  DIMENSION_PREFIX,
  isSafeChangeId,
  isValidCalendarDate,
  MAX_FILE_BYTES,
  parseItemKey,
  QUALITY_DIMENSIONS,
  readRegularFileLimited,
  redactObjectStrings,
  redactSensitiveText,
  SAFE_ARCHIVE_DIR,
  sanitizeControlChars,
  TECH_DIMENSIONS,
  TRACK_SENTINEL_PREFIX,
  walkSafeDir,
} from './security.mjs'
import { compareCodePoint, sha256 } from './store.mjs'

export const MANIFEST_REL_PATH = 'evidence/attachments/backlog-manifest.json'
export const MANIFEST_VERSION = 1

/** 将 Markdown 表格行按未转义 | 拆分为单元格数组（线性扫描，无正则回溯）。 */
function splitTableRow(line) {
  const trimmed = line.trim()
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return null
  const inner = trimmed.slice(1, -1)
  const cells = []
  let current = ''
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]
    if (ch === '\\' && inner[i + 1] === '|') {
      current += '|'
      i++
    } else if (ch === '|') {
      cells.push(current.trim().replace(/<br>/gi, '\n'))
      current = ''
    } else {
      current += ch
    }
  }
  cells.push(current.trim().replace(/<br>/gi, '\n'))
  return cells
}

function isSeparatorRow(cells) {
  return cells.length > 0 && cells.every(c => /^:?-{3,}:?$/.test(c))
}

/** 推进 Markdown 代码围栏状态，返回 { fence, inside }（围栏行本身或围栏内部均为 inside: true）。 */
function stepFence(line, fence) {
  const fm = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
  if (fence) {
    const next = fm && fm[0] === fence[0] && fm.length >= fence.length ? null : fence
    return { fence: next, inside: true }
  }
  if (fm) return { fence: fm, inside: true }
  return { fence: null, inside: false }
}

/** 提取指定二级标题（## heading）的正文，忽略代码围栏。 */
export function extractSection(markdown, heading) {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  let fence = null
  let start = -1
  let end = lines.length
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const state = stepFence(line, fence)
    fence = state.fence
    if (state.inside) continue
    if (line.startsWith('## ')) {
      const title = line.slice(3).trim()
      if (start === -1) {
        if (title === heading) start = i + 1
      } else {
        end = i
        break
      }
    }
  }
  if (start === -1) return null
  return { text: lines.slice(start, end).join('\n'), startLine: start + 1 }
}

/** 提取正文中的所有 Markdown 表格为对象数组列表（保留表格出现顺序与行号）。 */
export function parseAllTables(sectionText, baseLine = 1) {
  if (!sectionText) return []
  const lines = sectionText.split('\n')
  const tables = []
  let fence = null
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const state = stepFence(line, fence)
    fence = state.fence
    if (state.inside) { i++; continue }
    const header = splitTableRow(line)
    const sep = i + 1 < lines.length ? splitTableRow(lines[i + 1]) : null
    if (header && sep && sep.length === header.length && isSeparatorRow(sep)) {
      const rows = []
      let j = i + 2
      while (j < lines.length) {
        const rowCells = splitTableRow(lines[j])
        if (!rowCells || rowCells.length !== header.length) break
        const obj = {}
        for (let k = 0; k < header.length; k++) obj[header[k]] = rowCells[k]
        rows.push({ row: obj, line: baseLine + j })
        j++
      }
      tables.push({ columns: header, rows })
      i = j
      continue
    }
    i++
  }
  return tables
}

/**
 * 校验并解析固定尾部的单一规范化跟踪标记：`[opsx-track:v1 {...}]`
 * 仅解析文本末尾（trimEnd 后）唯一一条标记；若正文中部出现哨兵前缀则视作格式非法。
 */
export function parseTrailingTrackMarker(text) {
  if (typeof text !== 'string') return { present: false, valid: true, marker: null, cleanText: '' }
  const trimmed = text.trimEnd()
  const firstIdx = trimmed.indexOf(TRACK_SENTINEL_PREFIX)
  if (firstIdx === -1) return { present: false, valid: true, marker: null, cleanText: text }
  const lastIdx = trimmed.lastIndexOf(TRACK_SENTINEL_PREFIX)
  if (firstIdx !== lastIdx || !trimmed.endsWith(']')) {
    return { present: true, valid: false, error: '跟踪标记必须唯一且位于固定尾部', marker: null, cleanText: text }
  }
  const token = trimmed.slice(lastIdx)
  if (!token.startsWith('[opsx-track:v1 ')) {
    return { present: true, valid: false, error: '不支持的跟踪标记版本或格式', marker: null, cleanText: text }
  }
  const jsonText = token.slice('[opsx-track:v1 '.length, -1)
  let parsed
  try {
    parsed = JSON.parse(jsonText)
  } catch (error) {
    return { present: true, valid: false, error: `跟踪标记 JSON 无效：${error.message}`, marker: null, cleanText: text }
  }
  const checked = validateTrackPayload(parsed)
  if (!checked.ok) {
    return { present: true, valid: false, error: checked.error, marker: null, cleanText: text }
  }
  const cleanText = trimmed.slice(0, lastIdx).trimEnd()
  return { present: true, valid: true, marker: checked.value, cleanText }
}

export function validateReminder(reminder) {
  if (!reminder || typeof reminder !== 'object' || Array.isArray(reminder)) {
    return { ok: false, error: 'reminder 须为对象' }
  }
  const { type } = reminder
  if (type === 'none') {
    return { ok: true, value: { type: 'none', raw: reminder.raw ? sanitizeControlChars(reminder.raw, { singleLine: true }) : '' } }
  }
  if (type === 'date') {
    if (!isValidCalendarDate(reminder.date)) return { ok: false, error: `无效日期提醒：${reminder.date}` }
    return { ok: true, value: { type: 'date', date: reminder.date, raw: sanitizeControlChars(reminder.raw || reminder.date, { singleLine: true }) } }
  }
  if (type === 'change') {
    if (!isSafeChangeId(reminder.change)) return { ok: false, error: `无效前置变更名：${reminder.change}` }
    const out = { type: 'change', change: reminder.change, raw: sanitizeControlChars(reminder.raw || reminder.change, { singleLine: true }) }
    if (reminder.boundArchiveDir) {
      if (!SAFE_ARCHIVE_DIR.test(reminder.boundArchiveDir)) return { ok: false, error: `无效绑定归档实例：${reminder.boundArchiveDir}` }
      out.boundArchiveDir = reminder.boundArchiveDir
    }
    return { ok: true, value: out }
  }
  if (type === 'business') {
    const scenario = sanitizeControlChars(reminder.scenario || reminder.raw || '', { singleLine: true })
    if (!scenario) return { ok: false, error: '业务场景提醒不能为空' }
    return { ok: true, value: { type: 'business', scenario, raw: scenario } }
  }
  if (type === 'composite') {
    const op = reminder.op === 'all' || reminder.op === 'any' ? reminder.op : null
    if (!Array.isArray(reminder.conditions) || reminder.conditions.length < 2 || reminder.conditions.length > 10) {
      return { ok: false, error: '组合条件必须包含 2 到 10 个子条件' }
    }
    const children = []
    for (const child of reminder.conditions) {
      const res = validateReminder(child)
      if (!res.ok || res.value.type === 'composite') return { ok: false, error: res.error || '不支持嵌套组合条件' }
      children.push(res.value)
    }
    return {
      ok: true,
      value: {
        type: 'composite',
        op,
        conditions: children,
        raw: sanitizeControlChars(reminder.raw || children.map(c => c.raw).join('；'), { singleLine: true }),
      },
    }
  }
  return { ok: false, error: `不支持的提醒条件类型：${type}` }
}

export function validateTrackPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, error: '跟踪载荷须为对象' }
  }
  if (typeof payload.track !== 'boolean') {
    return { ok: false, error: 'track 须为布尔值' }
  }
  if (!payload.track) return { ok: true, value: { track: false } }
  if (payload.reminder === undefined || payload.reminder === null) {
    return { ok: true, value: { track: true, reminder: { type: 'none', raw: '' } } }
  }
  const rem = validateReminder(payload.reminder)
  if (!rem.ok) return rem
  return { ok: true, value: { track: true, reminder: rem.value } }
}

/** 从自由文本（旧版捡起条件或复查触发阈值）提取合理的提醒结构（只做确定性解析，不确定归为 business）。 */
export function inferLegacyReminder(rawText) {
  const clean = sanitizeControlChars(rawText || '', { singleLine: true })
  if (!clean || clean === '无' || clean === '未指定' || clean === '无条件') {
    return { type: 'none', raw: '' }
  }
  // 匹配明确的 YYYY-MM-DD 日期且不带其他并列前置变更条件
  const dateMatches = clean.match(/\b\d{4}-\d{2}-\d{2}\b/g) || []
  const changeMatch = /(?:变更|前置变更|change)[：:\s]*`?([a-z][a-z0-9._-]{2,})`?(?:\s*(?:完成|归档|结束))?/i.exec(clean)
    || /\b([a-z][a-z0-9]+(?:-[a-z0-9]+){1,})\s*(?:变更)?(?:完成后|归档后|结束后)/.exec(clean)

  if (dateMatches.length === 1 && isValidCalendarDate(dateMatches[0]) && !changeMatch && clean.length <= 40) {
    return { type: 'date', date: dateMatches[0], raw: clean }
  }
  if (changeMatch && isSafeChangeId(changeMatch[1])) {
    const ch = changeMatch[1]
    if (dateMatches.length === 1 && isValidCalendarDate(dateMatches[0])) {
      const op = /或|任一/.test(clean) ? 'any' : /且|同时|并且/.test(clean) ? 'all' : null
      return {
        type: 'composite',
        op,
        conditions: [
          { type: 'change', change: ch, raw: ch },
          { type: 'date', date: dateMatches[0], raw: dateMatches[0] },
        ],
        raw: clean,
      }
    }
    return { type: 'change', change: ch, raw: clean }
  }
  return { type: 'business', scenario: clean, raw: clean }
}

const LEGACY_FOLLOWUP_POSITIVE = /(?:后续处理|后续再处理|后再处理|移到后续变更|后续变更处理|完成后[，, ]*重新处理|全部后续处理)/
const LEGACY_FOLLOWUP_NEGATIVE = /(?:不计划修复|不再处理|不再跟踪|永久接受|彻底放弃)/

function extractActorAndDate(text) {
  const clean = sanitizeControlChars(text || '', { singleLine: true })
  const m = /^(.*?)\s+(\d{4}-\d{2}-\d{2})$/.exec(clean)
  if (m) return { actor: m[1].trim(), date: m[2] }
  return { actor: clean, date: '' }
}

function extractInlineQualityFinding(reasonText, id, severity) {
  const clean = sanitizeControlChars(reasonText || '')
  const origIdx = clean.indexOf('原发现：')
  if (origIdx === -1) return null
  const slice = clean.slice(origIdx + '原发现：'.length)
  const trigIdx = slice.indexOf('触发：')
  const impIdx = slice.indexOf('后果：')
  const recIdx = slice.indexOf('原建议：')
  const headerPart = (trigIdx === -1 ? slice : slice.slice(0, trigIdx)).trim()
  const trigger = trigIdx === -1 ? '' : slice.slice(trigIdx + '触发：'.length, impIdx === -1 ? undefined : impIdx).trim()
  const impact = impIdx === -1 ? '' : slice.slice(impIdx + '后果：'.length, recIdx === -1 ? undefined : recIdx).trim()
  const recommendation = recIdx === -1 ? '' : slice.slice(recIdx + '原建议：'.length).trim()

  // 尝试解析「功能（location，modules）。摘要」
  let feature = headerPart
  let location = ''
  let modules = ''
  let summary = headerPart
  const parenMatch = /^([^（(]+)[（(]([^）)]+)[）)][。.\s]*(.*)$/.exec(headerPart)
  if (parenMatch) {
    feature = parenMatch[1].trim()
    const inside = parenMatch[2]
    const commaIdx = inside.search(/[，,]/)
    if (commaIdx !== -1) {
      location = inside.slice(0, commaIdx).trim()
      modules = inside.slice(commaIdx + 1).trim()
    } else {
      location = inside.trim()
    }
    summary = parenMatch[3].trim() || feature
  }
  return { id, severity, feature, location, modules, summary, trigger, impact, recommendation }
}

function buildProblemFromRow(row, planningRoot) {
  const raw = {
    severity: row['严重级别'] || '',
    feature: row['影响业务功能'] || '',
    location: row['位置'] || '',
    modules: row['涉及代码模块'] || '',
    summary: row['一句话白话'] || '',
    trigger: row['触发场景'] || '',
    impact: row['不修的后果'] || '',
    recommendation: row['建议修复'] || '',
  }
  let redacted = false
  const categories = new Set()
  const out = {}
  for (const [k, v] of Object.entries(raw)) {
    const r = redactSensitiveText(v, { planningRoot, singleLine: true })
    if (r.redacted) redacted = true
    for (const c of r.categories) categories.add(c)
    out[k] = r.text
  }
  return { problem: out, sensitiveRedacted: redacted, sensitiveCategories: [...categories] }
}

/** 解析技术评审与双轴质量评审报告共用的 Findings 与 Finding 台账基础结构。 */
function parseReviewReportBase({ archiveDir, dimension, markdown }) {
  const prefix = DIMENSION_PREFIX[dimension]
  const idRe = new RegExp(`^${prefix}-[0-9]{1,8}$`)
  const relPath = `openspec/changes/archive/${archiveDir}/review/${dimension}.md`
  const fileDigest = sha256(markdown)
  const candidates = []
  const excluded = []
  const ambiguous = []

  const findingsSec = extractSection(markdown, 'Findings')
  const openMap = new Map()
  if (findingsSec) {
    for (const tbl of parseAllTables(findingsSec.text, findingsSec.startLine)) {
      for (const { row, line } of tbl.rows) {
        if (idRe.test(row.ID)) openMap.set(row.ID, { row, line })
      }
    }
  }

  const ledgerSec = extractSection(markdown, 'Finding 台账')
  const ledgerMap = new Map()
  if (ledgerSec) {
    for (const tbl of parseAllTables(ledgerSec.text, ledgerSec.startLine)) {
      for (const { row, line } of tbl.rows) {
        if (!idRe.test(row.ID)) continue
        if (ledgerMap.has(row.ID)) {
          ambiguous.push({ archiveDir, dimension, id: row.ID, relPath, line, reason: 'Finding 台账存在重复 ID' })
          continue
        }
        ledgerMap.set(row.ID, { row, line })
      }
    }
  }

  return { idRe, relPath, fileDigest, openMap, ledgerMap, candidates, excluded, ambiguous }
}

/**
 * 解析单份技术评审维度报告。
 */
export function parseTechReport({ planningRoot, archiveDir, dimension, markdown }) {
  const { relPath, fileDigest, openMap, ledgerMap, candidates, excluded, ambiguous } = parseReviewReportBase({ archiveDir, dimension, markdown })

  // 解析 ## 处理记录 下的 ### <ID> · <decisionId> 块
  const recSec = extractSection(markdown, '处理记录')
  const recordsById = new Map()
  if (recSec) {
    const lines = recSec.text.split('\n')
    let current = null
    const flush = () => {
      if (!current) return
      const arr = recordsById.get(current.id) || []
      arr.push(current)
      recordsById.set(current.id, arr)
      current = null
    }
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      const h = /^###\s+([A-Z]+-\d+)\s*·\s*(\S+)\s*$/.exec(line.trim())
      if (h) {
        flush()
        current = { id: h[1], decisionId: h[2], line: recSec.startLine + i, fields: {}, rawLines: [] }
        continue
      }
      if (!current) continue
      current.rawLines.push(line)
      const f = /^- ([^：:]+)[：:]\s*(.*)$/.exec(line.trim())
      if (f) current.fields[f[1].trim()] = f[2].trim()
    }
    flush()
    for (const list of recordsById.values()) {
      for (const entry of list) {
        const tbls = parseAllTables(entry.rawLines.join('\n'), entry.line)
        const fRow = tbls[0]?.rows?.find(r => r.row.ID === entry.id)
        entry.findingRow = fRow?.row ?? null
      }
    }
  }

  // 逐条对照台账与处理记录
  for (const [id, { row: ledger, line: ledgerLine }] of ledgerMap.entries()) {
    const status = (ledger['状态'] || '').toLowerCase()
    const severity = ledger['严重级别'] || ''
    const recList = recordsById.get(id) || []
    const latestRec = recList.length ? recList[recList.length - 1] : null
    const latestAction = (latestRec?.fields['处理方式'] || '').toLowerCase()

    if (latestRec && /撤销/.test(latestAction)) {
      excluded.push({ archiveDir, dimension, id, severity, relPath, line: latestRec.line, reason: '最新处理记录已撤销' })
      continue
    }
    if (status === 'closed' || status === 'false-positive') {
      excluded.push({ archiveDir, dimension, id, severity, relPath, line: ledgerLine, reason: `技术评审已闭环（${status}）` })
      continue
    }
    if (status === 'open') {
      excluded.push({ archiveDir, dimension, id, severity, relPath, line: ledgerLine, reason: '未决定的开放项，无后续处理决定' })
      continue
    }

    if (status === 'deferred' || status === 'risk-accepted') {
      if (!latestRec) {
        ambiguous.push({ archiveDir, dimension, id, relPath, line: ledgerLine, reason: `台账为 ${status} 但缺少处理记录` })
        continue
      }
      if (latestAction !== status) {
        ambiguous.push({
          archiveDir, dimension, id, relPath, line: latestRec.line,
          reason: `台账状态（${status}）与最新处理记录（${latestAction || '空'}）不一致`,
        })
        continue
      }
      const rawReason = latestRec.fields['理由'] || ''
      const rawPickup = latestRec.fields['捡起条件'] || ''
      const rawSource = latestRec.fields['来源'] || ''
      const rawDestination = latestRec.fields['去向'] || '未建'
      if (!rawSource.trim()) {
        ambiguous.push({ archiveDir, dimension, id, relPath, line: latestRec.line, reason: '处理记录缺少决定来源' })
        continue
      }

      // 检查新版尾部规范化跟踪标记（允许挂在理由或捡起条件尾部）
      const reasonMarker = parseTrailingTrackMarker(rawReason)
      const pickupMarker = parseTrailingTrackMarker(rawPickup)
      if (!reasonMarker.valid || !pickupMarker.valid) {
        ambiguous.push({
          archiveDir, dimension, id, relPath, line: latestRec.line,
          reason: `跟踪标记格式非法：${reasonMarker.error || pickupMarker.error}`,
        })
        continue
      }
      const marker = reasonMarker.present ? reasonMarker.marker : (pickupMarker.present ? pickupMarker.marker : null)

      const isExplicitTrack = status === 'deferred'
        ? true
        : (marker ? marker.track === true : (LEGACY_FOLLOWUP_POSITIVE.test(`${rawSource} ${rawReason}`) && !LEGACY_FOLLOWUP_NEGATIVE.test(rawReason)))

      if (!isExplicitTrack) {
        excluded.push({ archiveDir, dimension, id, severity, relPath, line: latestRec.line, reason: '普通风险接受，未明确后续处理' })
        continue
      }

      const findingRow = latestRec.findingRow || openMap.get(id)?.row
      if (!findingRow) {
        ambiguous.push({ archiveDir, dimension, id, relPath, line: latestRec.line, reason: '缺少可核对的原发现正文' })
        continue
      }

      const { problem, sensitiveRedacted: pRedacted, sensitiveCategories: pCats } = buildProblemFromRow(findingRow, planningRoot)
      const { actor, date } = extractActorAndDate(latestRec.fields['决定人与日期'])
      const cleanReasonRes = redactSensitiveText(reasonMarker.cleanText, { planningRoot, singleLine: true })
      const cleanSourceRes = redactSensitiveText(rawSource, { planningRoot, singleLine: true })
      const cleanDestRes = redactSensitiveText(rawDestination, { planningRoot, singleLine: true })
      const cleanPickupRes = redactSensitiveText(pickupMarker.cleanText, { planningRoot, singleLine: true })

      const rawReminder = marker?.reminder
        ? marker.reminder
        : inferLegacyReminder(cleanPickupRes.text)
      const cleanReminderRes = redactObjectStrings(rawReminder, { planningRoot, singleLine: true })
      const reminder = cleanReminderRes.value

      const sensitiveCategories = [...new Set([
        ...pCats, ...cleanReasonRes.categories, ...cleanSourceRes.categories, ...cleanDestRes.categories, ...cleanPickupRes.categories, ...cleanReminderRes.categories,
      ])]
      const sensitiveRedacted = pRedacted || cleanReasonRes.redacted || cleanSourceRes.redacted || cleanDestRes.redacted || cleanPickupRes.redacted || cleanReminderRes.redacted

      const decisionDigest = sha256(JSON.stringify({
        archiveDir, dimension, id, status, decisionId: latestRec.decisionId,
        fileDigest, findingRow,
        rawReason: latestRec.fields['理由'], rawSource, rawPickup, rawDestination,
      }))

      candidates.push({
        itemKey: `${archiveDir}/${dimension}-${id}`,
        isNewFormat: Boolean(marker),
        sensitiveRedacted,
        sensitiveCategories,
        source: {
          change: archiveDir.slice(11),
          archiveDir,
          archiveDate: archiveDir.slice(0, 10),
          dimension,
          id,
          decisionId: latestRec.decisionId,
          reviewStatus: status,
          relPath,
          line: latestRec.line,
          fileDigest,
          digest: decisionDigest,
        },
        problem,
        decision: {
          actor: sanitizeControlChars(actor, { singleLine: true }),
          date: date || archiveDir.slice(0, 10),
          source: cleanSourceRes.text,
          reason: cleanReasonRes.text,
          destination: cleanDestRes.text || '未建',
        },
        reminder,
      })
    }
  }

  // 检查仅在 Findings 开放但不在台账中的 Minor
  for (const [id, { row, line }] of openMap.entries()) {
    if (ledgerMap.has(id)) continue
    excluded.push({ archiveDir, dimension, id, severity: row['严重级别'] || 'Minor', relPath, line, reason: '未决定的 Minor，无后续处理决定' })
  }

  return { candidates, excluded, ambiguous }
}

/**
 * 解析单份双轴质量评审报告（standards / spec-fidelity）。
 */
export function parseQualityReport({ planningRoot, archiveDir, dimension, markdown }) {
  const { idRe, relPath, fileDigest, openMap, ledgerMap, candidates, excluded, ambiguous } = parseReviewReportBase({ archiveDir, dimension, markdown })

  const decSec = extractSection(markdown, '处理记录')
  const decisionsById = new Map()
  if (decSec) {
    for (const tbl of parseAllTables(decSec.text, decSec.startLine)) {
      for (const { row, line } of tbl.rows) {
        if (!idRe.test(row.ID)) continue
        const arr = decisionsById.get(row.ID) || []
        arr.push({ row, line })
        decisionsById.set(row.ID, arr)
      }
    }
  }

  for (const [id, { row: ledger, line: ledgerLine }] of ledgerMap.entries()) {
    const status = (ledger['状态'] || '').toLowerCase()
    const severity = ledger['严重级别'] || ''
    const decList = decisionsById.get(id) || []
    const latestDec = decList.length ? decList[decList.length - 1] : null

    if (status === 'closed' || status === 'false-positive') {
      excluded.push({ archiveDir, dimension, id, severity, relPath, line: ledgerLine, reason: `质量评审已闭环（${status}）` })
      continue
    }
    if (status === 'open') {
      excluded.push({ archiveDir, dimension, id, severity, relPath, line: ledgerLine, reason: `未决定的 ${severity || '开放项'}，无后续处理决定` })
      continue
    }
    if (status === 'risk-accepted') {
      if (!latestDec) {
        ambiguous.push({ archiveDir, dimension, id, relPath, line: ledgerLine, reason: '台账为 risk-accepted 但缺少处理记录' })
        continue
      }
      const action = (latestDec.row['处理方式'] || '').toLowerCase()
      if (/撤销|失效/.test(action)) {
        excluded.push({ archiveDir, dimension, id, severity, relPath, line: latestDec.line, reason: `最新处理记录为 ${action}` })
        continue
      }
      if (action !== 'risk-accepted') {
        ambiguous.push({
          archiveDir, dimension, id, relPath, line: latestDec.line,
          reason: `台账为 risk-accepted 但最新处理记录为 ${action}`,
        })
        continue
      }

      const rawSource = latestDec.row['来源'] || ''
      const rawReason = latestDec.row['理由与依据'] || ''
      if (!rawSource.trim()) {
        ambiguous.push({ archiveDir, dimension, id, relPath, line: latestDec.line, reason: '处理记录缺少决定来源' })
        continue
      }

      const markerRes = parseTrailingTrackMarker(rawReason)
      if (!markerRes.valid) {
        ambiguous.push({ archiveDir, dimension, id, relPath, line: latestDec.line, reason: `跟踪标记格式非法：${markerRes.error}` })
        continue
      }

      let isExplicitTrack = false
      let rawReminder = { type: 'none', raw: '' }
      if (markerRes.present) {
        isExplicitTrack = markerRes.marker.track === true
        rawReminder = markerRes.marker.reminder || { type: 'none', raw: '' }
      } else {
        const combined = `${rawSource} ${rawReason}`
        isExplicitTrack = LEGACY_FOLLOWUP_POSITIVE.test(combined) && !LEGACY_FOLLOWUP_NEGATIVE.test(rawReason)
        if (isExplicitTrack) {
          const triggerMatch = /复查触发阈值[：:]\s*([^。]+)/.exec(rawReason)
          const cleanRemText = redactSensitiveText(triggerMatch ? triggerMatch[1] : rawReason, { planningRoot, singleLine: true }).text
          rawReminder = inferLegacyReminder(cleanRemText)
        }
      }

      if (!isExplicitTrack) {
        excluded.push({ archiveDir, dimension, id, severity, relPath, line: latestDec.line, reason: '普通风险接受，未明确后续处理' })
        continue
      }

      // 构建问题详情：优先取开放表，其次取处理记录内嵌「原发现：...」
      let problemObj
      let pRedacted = false
      let pCats = []
      const openFound = openMap.get(id)?.row
      if (openFound) {
        const built = buildProblemFromRow(openFound, planningRoot)
        problemObj = built.problem
        pRedacted = built.sensitiveRedacted
        pCats = built.sensitiveCategories
      } else {
        const inline = extractInlineQualityFinding(markerRes.cleanText, id, severity)
        if (!inline) {
          ambiguous.push({ archiveDir, dimension, id, relPath, line: latestDec.line, reason: '缺少可核对的原发现正文' })
          continue
        }
        const built = buildProblemFromRow({
          '严重级别': inline.severity,
          '影响业务功能': inline.feature,
          '位置': inline.location,
          '涉及代码模块': inline.modules,
          '一句话白话': inline.summary,
          '触发场景': inline.trigger,
          '不修的后果': inline.impact,
          '建议修复': inline.recommendation,
        }, planningRoot)
        problemObj = built.problem
        pRedacted = built.sensitiveRedacted
        pCats = built.sensitiveCategories
      }

      const { actor, date } = extractActorAndDate(latestDec.row['决定人与日期'])
      const cleanReasonRes = redactSensitiveText(markerRes.cleanText, { planningRoot, singleLine: true })
      const cleanSourceRes = redactSensitiveText(rawSource, { planningRoot, singleLine: true })
      const cleanReminderRes = redactObjectStrings(rawReminder, { planningRoot, singleLine: true })
      const reminder = cleanReminderRes.value
      const sensitiveCategories = [...new Set([...pCats, ...cleanReasonRes.categories, ...cleanSourceRes.categories, ...cleanReminderRes.categories])]
      const sensitiveRedacted = pRedacted || cleanReasonRes.redacted || cleanSourceRes.redacted || cleanReminderRes.redacted

      const decisionDigest = sha256(JSON.stringify({
        archiveDir, dimension, id, status, fileDigest,
        actorDate: latestDec.row['决定人与日期'],
        rawSource, rawReason,
      }))

      candidates.push({
        itemKey: `${archiveDir}/${dimension}-${id}`,
        isNewFormat: markerRes.present,
        sensitiveRedacted,
        sensitiveCategories,
        source: {
          change: archiveDir.slice(11),
          archiveDir,
          archiveDate: archiveDir.slice(0, 10),
          dimension,
          id,
          decisionId: `quality:${dimension}:${id}:${decList.length}`,
          reviewStatus: status,
          relPath,
          line: latestDec.line,
          fileDigest,
          digest: decisionDigest,
        },
        problem: problemObj,
        decision: {
          actor: sanitizeControlChars(actor, { singleLine: true }),
          date: date || archiveDir.slice(0, 10),
          source: cleanSourceRes.text,
          reason: cleanReasonRes.text,
          destination: '未建',
        },
        reminder,
      })
    }
  }

  return { candidates, excluded, ambiguous }
}

/**
 * 扫描单个归档目录的评审报告与可选来源清单。
 */
export function scanArchiveDirectory(planningRoot, archiveDir) {
  const candidates = []
  const excluded = []
  const ambiguous = []
  const warnings = []
  let manifest = null

  if (!SAFE_ARCHIVE_DIR.test(archiveDir)) {
    warnings.push(`跳过非规范归档目录名：${archiveDir}`)
    return { archiveDir, candidates, excluded, ambiguous, warnings, manifest }
  }

  // 读取可选来源清单 evidence/attachments/backlog-manifest.json
  try {
    const manifestBuf = readRegularFileLimited(
      planningRoot,
      ['openspec', 'changes', 'archive', archiveDir, 'evidence', 'attachments', 'backlog-manifest.json'],
      MAX_FILE_BYTES,
    )
    if (manifestBuf !== null) {
      const parsed = JSON.parse(manifestBuf.toString('utf8'))
      if (parsed && parsed.manifestVersion === MANIFEST_VERSION && parsed.targetArchiveDir === archiveDir) {
        manifest = parsed
      } else {
        warnings.push(`归档 ${archiveDir} 的来源清单版本或目标目录不匹配，已忽略并回退原报告核对`)
      }
    }
  } catch (error) {
    warnings.push(`读取归档 ${archiveDir} 来源清单失败：${error.message}`)
  }

  // 逐维度安全读取 review/<dim>.md（固定白名单枚举，不盲目遍历任意子目录）
  const actualReportDigests = {}
  for (const dimension of ALL_DIMENSIONS) {
    let buf
    try {
      buf = readRegularFileLimited(
        planningRoot,
        ['openspec', 'changes', 'archive', archiveDir, 'review', `${dimension}.md`],
        MAX_FILE_BYTES,
      )
    } catch (error) {
      warnings.push(`跳过不可读归档报告 ${archiveDir}/review/${dimension}.md：${error.message}`)
      continue
    }
    if (buf === null) continue
    const markdown = buf.toString('utf8')
    actualReportDigests[`review/${dimension}.md`] = sha256(markdown.replace(/\r\n?/g, '\n'))
    const parsed = TECH_DIMENSIONS.includes(dimension)
      ? parseTechReport({ planningRoot, archiveDir, dimension, markdown })
      : parseQualityReport({ planningRoot, archiveDir, dimension, markdown })
    candidates.push(...parsed.candidates)
    excluded.push(...parsed.excluded)
    ambiguous.push(...parsed.ambiguous)
  }

  // 双向核验来源清单中的报告键集合与 SHA-256 摘要，失配时忽略附件并记告警回退原报告核对（D1）
  if (manifest) {
    const reportsObj = manifest.reports
    if (!reportsObj || typeof reportsObj !== 'object' || Array.isArray(reportsObj)) {
      warnings.push(`归档 ${archiveDir} 的来源清单缺少有效 reports 摘要表，已忽略并回退原报告核对`)
      manifest = null
    } else {
      const manifestKeys = Object.keys(reportsObj).sort()
      const actualKeys = Object.keys(actualReportDigests).sort()
      const keysMatch = manifestKeys.length === actualKeys.length
        && manifestKeys.every((k, idx) => k === actualKeys[idx])
      if (!keysMatch) {
        warnings.push(`归档 ${archiveDir} 的来源清单报告摘要失配（报告键集合不一致），已忽略失配附件并回退原报告核对`)
        manifest = null
      } else {
        for (const rel of manifestKeys) {
          const expectedSha = reportsObj[rel]
          if (typeof expectedSha !== 'string' || actualReportDigests[rel] !== expectedSha) {
            warnings.push(`归档 ${archiveDir} 的来源清单报告摘要失配（${rel}），已忽略失配附件并回退原报告核对`)
            manifest = null
            break
          }
        }
      }
    }
  }

  return { archiveDir, candidates, excluded, ambiguous, warnings, manifest }
}

/**
 * 固定两层遍历 openspec/changes/archive/ 下的全部归档目录。
 */
export function scanAllArchives(planningRoot, { onlyArchiveDir = null } = {}) {
  const results = []
  const warnings = []
  let archiveRoot
  try {
    archiveRoot = walkSafeDir(planningRoot, ['openspec', 'changes', 'archive'], { create: false })
  } catch (error) {
    warnings.push(`无法读取归档根目录：${error.message}`)
    return { results, warnings, archiveDirs: [] }
  }
  if (!archiveRoot) return { results, warnings, archiveDirs: [] }

  let entries
  try {
    entries = readdirSync(archiveRoot, { withFileTypes: true }).sort((a, b) => compareCodePoint(a.name, b.name))
  } catch (error) {
    warnings.push(`无法列出归档目录：${error.message}`)
    return { results, warnings, archiveDirs: [] }
  }

  const archiveDirs = []
  const seenFold = new Map()
  for (const entry of entries) {
    const name = entry.name
    if (name.startsWith('.') || name.includes('.tmp.')) continue
    const fold = name.normalize('NFC').toLowerCase()
    if (seenFold.has(fold)) {
      warnings.push(`跳过大小写或规范化冲突归档目录：${name}`)
      continue
    }
    seenFold.set(fold, name)
    if (!SAFE_ARCHIVE_DIR.test(name)) continue
    const full = path.join(archiveRoot, name)
    let st
    try { st = lstatSync(full) } catch { continue }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      warnings.push(`跳过非普通归档目录：${name}`)
      continue
    }
    archiveDirs.push(name)
    if (onlyArchiveDir && name !== onlyArchiveDir) continue
    results.push(scanArchiveDirectory(planningRoot, name))
  }
  return { results, warnings, archiveDirs }
}

/**
 * 解析修复提案（proposal.md）中的源问题表（含 repairId 与完整 itemKey）。
 */
export function parseProposalSourceTable(proposalMarkdown) {
  if (!proposalMarkdown) return null
  const sec = extractSection(proposalMarkdown, '来源遗留问题')
  if (!sec) return null
  const repairIdMatch = /^- Repair-ID[：:]\s*([A-Za-z0-9._-]+)\s*$/m.exec(sec.text)
  const repairId = repairIdMatch ? repairIdMatch[1] : null
  const items = new Map()
  for (const tbl of parseAllTables(sec.text, sec.startLine)) {
    for (const { row } of tbl.rows) {
      const rawKey = (row['定位键'] || row['问题定位键'] || '').replace(/^`|`$/g, '').trim()
      if (!rawKey) continue
      try {
        const parsed = parseItemKey(rawKey)
        items.set(parsed.canonicalKey, {
          itemKey: parsed.canonicalKey,
          repairId,
          summary: row['摘要'] || row['问题'] || '',
          tasks: (row['关联任务'] || '').split(/[、,\s]+/).map(s => s.trim()).filter(Boolean),
        })
      } catch {
        // 忽略非法键行
      }
    }
  }
  return { repairId, items }
}

/**
 * 解析 verification.md 中由 opsx verify-publish 渲染的「遗留问题逐项核对」节。
 */
export function parseVerificationBacklogChecks(verifyMarkdown) {
  if (!verifyMarkdown) return { verdict: null, criticalCount: null, fingerprint: null, checks: new Map() }
  const verdict = /^- Verify-Verdict:\s*(PASS|FAIL)\s*$/m.exec(verifyMarkdown)?.[1] ?? null
  const countStr = /^- Critical-Count:\s*(\d+)\s*$/m.exec(verifyMarkdown)?.[1] ?? null
  const criticalCount = countStr !== null ? Number(countStr) : null
  const fingerprint = /^- Fingerprint:\s*(git-tree:[0-9a-f]{40,64})\s*$/m.exec(verifyMarkdown)?.[1] ?? null
  const checks = new Map()

  const sec = extractSection(verifyMarkdown, '遗留问题逐项核对')
  if (sec) {
    for (const tbl of parseAllTables(sec.text, sec.startLine)) {
      for (const { row } of tbl.rows) {
        const rawKey = (row['问题定位键'] || '').replace(/^`|`$/g, '').trim()
        if (!rawKey) continue
        try {
          const parsed = parseItemKey(rawKey)
          const taskId = (row['关联任务'] || '').replace(/^`|`$/g, '').trim()
          const resultText = (row['结果'] || '').trim()
          const evidencePath = (row['切片证据'] || '').replace(/^`|`$/g, '').trim()
          const sliceFingerprint = (row['证据指纹'] || '').replace(/^`|`$/g, '').trim()
          checks.set(parsed.canonicalKey, {
            itemKey: parsed.canonicalKey,
            taskId,
            passed: resultText === '通过',
            evidencePath,
            sliceFingerprint,
          })
        } catch {
          // 拒绝仅写短编号或非法定位键的行
        }
      }
    }
  }
  return { verdict, criticalCount, fingerprint, checks }
}

/** 读取 .openspec.yaml 中的 created 字段。 */
export function readOpenspecCreated(planningRoot, relSegments) {
  try {
    const buf = readRegularFileLimited(planningRoot, relSegments, 65536)
    if (!buf) return null
    return /^created:\s*(\S+)\s*$/m.exec(buf.toString('utf8'))?.[1] ?? null
  } catch {
    return null
  }
}

/** 检查 tasks.md 中是否存在指定任务号，返回 { exists, checked }。 */
export function inspectTasksInMarkdown(tasksMarkdown) {
  const map = new Map()
  if (!tasksMarkdown) return map
  const lines = tasksMarkdown.replace(/\r\n?/g, '\n').split('\n')
  let fence = null
  for (const line of lines) {
    const state = stepFence(line, fence)
    fence = state.fence
    if (state.inside) continue
    const m = /^- \[([ xX])\] ([A-Za-z0-9][A-Za-z0-9._-]*)(?:\s|$)/.exec(line)
    if (m) {
      map.set(m[2], { id: m[2], checked: m[1].toLowerCase() === 'x', line })
    }
  }
  return map
}
