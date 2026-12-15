import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { digestText as digest, changedPlanning } from './opsx-state.mjs'

const requireThat = (ok, reason) => { if (!ok) throw new Error(reason) }

/** 文件缺失是可核对的版本；链接、目录或不可读对象不是。 */
function contents(root, file) {
  const path = join(root, file)
  try {
    if (file.includes('/')) {
      const parts = file.split('/').slice(0, -1)
      let cursor = root
      for (const part of parts) {
        cursor = join(cursor, part)
        requireThat(lstatSync(cursor).isDirectory(), `不可读取目录：${file}`)
      }
    }
    requireThat(lstatSync(path).isFile(), `不是普通文件：${file}`)
    return readFileSync(path)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}
const text = (root, file) => contents(root, file)?.toString('utf8') ?? null
const hash = (root, file) => { const bytes = contents(root, file); return bytes === null ? null : digest(bytes) }

function specPaths(root, rel = 'specs') {
  let entries
  try {
    requireThat(lstatSync(join(root, rel)).isDirectory(), `增量规格目录不可核对：${rel}`)
    entries = readdirSync(join(root, rel), { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
  return entries.flatMap(entry => {
    const path = `${rel}/${entry.name}`
    if (entry.isDirectory()) return specPaths(root, path)
    requireThat(entry.isFile(), `增量规格不是普通文件：${path}`)
    return [path]
  }).sort()
}
/**
 * 按评审规则排除首次实施基线及顶层勾选，不处理围栏内的示例。
 * 写码前估算行只在格式正确且紧接基线任务数行时排除；错位、格式错误或围栏内的估算文本仍计入任务内容摘要。
 */
function normalizedTasks(text) {
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? []
  let fence = null
  let heading = false
  let first = false
  let afterBaseline = false
  return lines.flatMap(line => {
    // 紧接基线任务数行的写码前估算行也是 apply 写入的进度记录（mvp-lock-owner-picks-and-estimate D4）。
    const followsBaseline = afterBaseline
    afterBaseline = false
    if (followsBaseline && /^写码前估算：文件 \d+ 个，行数 \d+ 行（\d{4}-\d{2}-\d{2} 首次 apply）(?:\r?\n)?$/.test(line)) return []
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (marker?.[0] === fence[0] && marker.length >= fence.length) fence = null
      return [line]
    }
    if (marker) { fence = marker; return [line] }
    if (!heading && /^# [^\n]/.test(line)) { heading = true; first = true; return [line] }
    if (first && line.trim()) {
      first = false
      if (/^基线任务数：\d+（\d{4}-\d{2}-\d{2} 首次 apply）(?:\r?\n)?$/.test(line)) { afterBaseline = true; return [] }
    }
    return [line.replace(/^- \[x\] /, '- [ ] ')]
  }).join('')
}
const taskContent = text => text === null ? null : digest(normalizedTasks(text))

export function planningSnapshot(root) {
  const tasks = contents(root, 'tasks.md')
  const planning = Object.fromEntries(['proposal.md', 'design.md', ...specPaths(root)].map(file => [file, hash(root, file)]))
  planning['tasks.md'] = tasks === null ? null : digest(tasks)
  return { planning, taskContent: taskContent(tasks?.toString('utf8') ?? null) }
}

export { contents, hash, text, specPaths, normalizedTasks, taskContent }

const numberedHeader = line => line.replace(/^##\s+(?:\d+\.\s*)?/, '').trim()
/** 结束行只能是同类标记、长度不短于起始标记，其后只有空白；带语言标记的行仍在代码块内。 */
function* unfencedIndices(lines, state = {}) {
  let fence = null
  for (let i = 0; i < lines.length; i++) {
    if (fence) {
      const closing = /^\s*(`{3,}|~{3,})\s*$/.exec(lines[i])?.[1]
      if (closing?.[0] === fence[0] && closing.length >= fence.length) fence = null
      continue
    }
    const marker = /^\s*(`{3,}|~{3,})/.exec(lines[i])?.[1]
    if (marker) { fence = marker; continue }
    yield i
  }
  state.open = fence !== null
}
/** 只认明确的二级节，保留行而不拆分叙述正文；标题示例不能充当实际报告。 */
function section(body, matches) {
  const lines = (body || '').split('\n')
  let start = -1
  let end = lines.length
  for (const i of unfencedIndices(lines)) {
    if (!/^#{1,2}\s/.test(lines[i])) continue
    if (start !== -1) { end = i; break }
    if (/^##\s/.test(lines[i]) && matches(numberedHeader(lines[i]))) start = i
  }
  return { lines, start, end, body: start === -1 ? '' : lines.slice(start + 1, end).join('\n') }
}
const cells = line => line.trim().slice(1, -1).split(/(?<!\\)\|/).map(cell => cell.trim().replace(/^`([^`]*)`$/, '$1'))
const tableRows = body => (body || '').split('\n').filter(line => /^\s*\|.*\|\s*$/.test(line)).map(line => ({ line, cells: cells(line) }))
function unfencedBody(body) {
  const lines = body.split('\n')
  const outside = new Set(unfencedIndices(lines))
  // 保留空行，避免把围栏前后的两张表拼在一起。
  return lines.map((line, i) => outside.has(i) ? line : '').join('\n')
}

/** 只读取本轮正文和最后一份已核对版本。 */
function planSections(body) {
  const blocks = unfencedBody(body).split(/^###[ \t]+([^\n]+)\n?/m)
  let verified
  for (let i = 1; i < blocks.length; i += 2) {
    if (blocks[i].trim().startsWith('已核对版本')) verified = blocks[i + 1]
  }
  return { top: blocks[0], verified }
}

const PLAN_FILES = ['proposal.md', 'design.md', 'tasks.md']
const PLAN_TIERS = new Set(['措辞', '条件落点', '范围收窄', '方案变更'])
const dividerCell = /^:?-+:?$/
function planField(body, key, pattern, label) {
  const entries = [...body.matchAll(new RegExp(`${key}[:：][ \\t]*([^。；\\r\\n]*)`, 'g'))]
  if (!entries.length) return null
  const value = entries[0][1].trim().replace(/^`([^`]*)`$/, '$1')
  requireThat(entries.length === 1 && pattern.test(value), `${label}的${key}无效`)
  return value
}

function planNumber(body, key, label) {
  const value = planField(body, key, /^(?:0|[1-9]\d*)$/, label)
  if (value === null) return null
  const number = Number(value)
  requireThat(Number.isSafeInteger(number), `${label}的${key}无效`)
  return number
}

function readPlanVersion(body, label) {
  const lines = (body ?? '').split('\n')
  // 按结构识别：两列表头、紧随分隔行、第二列为原始 SHA-256；首列标题不限用词。
  const isTable = line => /^\s*\|.*\|\s*$/.test(line ?? '')
  const isHeader = i => {
    const header = cells(lines[i])
    const divider = isTable(lines[i + 1]) ? cells(lines[i + 1]) : []
    return header.length === 2 && /SHA-256/i.test(header[1]) && divider.length === 2 && divider.every(cell => dividerCell.test(cell))
  }
  const headers = [...lines.keys()].filter(i => isTable(lines[i]) && isHeader(i))
  requireThat(headers.length > 0, `${label}缺少逐文件 SHA-256 表`)
  requireThat(headers.length === 1, `${label}有多张逐文件 SHA-256 表`)
  const [start] = headers
  const files = new Map()
  for (const line of lines.slice(start + 1)) {
    if (!/^\s*\|.*\|\s*$/.test(line)) break
    const row = cells(line)
    if (row.every(cell => dividerCell.test(cell))) continue
    const [file, sha] = row
    const validPath = PLAN_FILES.includes(file) || (file.startsWith('specs/') && !file.includes('\\') &&
      file.split('/').every(part => part && part !== '..' && part !== '.'))
    requireThat(row.length === 2 && validPath && /^[a-f0-9]{64}$/i.test(sha) && !files.has(file), `${label}的逐文件 SHA-256 行无效：${file}`)
    files.set(file, sha.toLowerCase())
  }
  requireThat(files.size, `${label}缺少逐文件 SHA-256`)
  const tasks = planField(body, '任务内容 SHA-256', /^[a-f0-9]{64}$/i, label)?.toLowerCase() ?? null
  return { files, tasks }
}

function planDifferences(record, current) {
  const asSnapshot = version => ({ planning: Object.fromEntries(version.files), taskContent: version.tasks })
  return changedPlanning(asSnapshot(record), asSnapshot(current))
}

function planRegistrations(body) {
  let last = 0
  const rows = tableRows(body).filter(row => row.cells[0] !== '序号' && !row.cells.every(cell => dividerCell.test(cell)))
  for (const { cells: row } of rows) {
    const number = Number(row[0])
    requireThat(row.length === 7 && /^[1-9]\d*$/.test(row[0]) && Number.isSafeInteger(number) && number > last &&
      PLAN_TIERS.has(row[5]), `规划修改登记行无效：${row[0]}`)
    last = number
  }
  return { rows: rows.map(row => row.cells), last }
}

function verifiedPlan(verified, last) {
  const checked = readPlanVersion(verified, '已核对版本')
  requireThat(planNumber(verified, '已核对登记的最后序号', '已核对版本') === last, '登记最后序号与已核对版本不一致')
  return checked
}

export { numberedHeader, unfencedIndices, section, cells, tableRows, unfencedBody, planSections, PLAN_FILES,
  planNumber, readPlanVersion, planDifferences, planRegistrations, verifiedPlan }
