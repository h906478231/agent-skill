/** 只解析报告字段，不决定是否允许发布或归档。 */
export const GIT_TREE_FINGERPRINT = /^git-tree:([0-9a-f]{40}|[0-9a-f]{64})$/
/** 切片标题可在冒号前留空格，证据读取与规划差异登记共用。 */
export const SLICE_HEADING = /^##\s+Slice\s+([\w.-]+)\s*[:：]\s*(.*)$/i

/** 去掉值两端的反引号与加粗标记。 */
export const clean = value => value.trim().replace(/^[`*]+|[`*]+$/g, '').trim()

export const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * 逐行读取 `- Key：value` 字段，返回首个匹配行的值；没有匹配行时返回 null，有该行但值为空时返回空串。
 * 不用 readField：它的冒号后 `\s*` 会跨行，值为空时读到下一行，空的判定人会被当成「- 日期：…」。
 */
export function findLineField(lines, key) {
  const pattern = new RegExp(`^\\s*(?:[-*]\\s+)?\\**${escapeRegExp(key)}\\**[ \\t]*[:：][ \\t]*(.*)$`)
  for (const line of lines) {
    const match = pattern.exec(line)
    if (match) return clean(match[1])
  }
  return null
}

export function readVerifyFields(report, verdictKey = 'Verify-Verdict', countKey = 'Critical-Count') {
  const lines = report?.split(/\r?\n/) ?? []
  const value = findLineField(lines, 'Fingerprint')
  const verdictValue = findLineField(lines, verdictKey)
  const countValue = findLineField(lines, countKey)
  // 与现有报告兼容：结论取首个词，计数读开头的十进制整数，允许尾随说明。
  const word = verdictValue?.match(/[A-Za-z_]+/)?.[0]
  const verdict = word === 'PASS' || word === 'FAIL' ? word : null
  const digits = countValue?.match(/^\d+/)?.[0]
  return {
    fingerprint: value && GIT_TREE_FINGERPRINT.test(value) ? value : null,
    verdictValue, countValue, verdict, criticalCount: digits === undefined ? null : Number(digits),
  }
}

/**
 * 定位 `## 标题` 区块（标题按包含匹配），到下一个一、二级标题为止。
 * @returns {{ start: number, end: number, lines: string[] }|null} start 为标题行，end 为区块后的首行（不含）。
 */
export function locateSection(text, title) {
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex(line => /^##\s/.test(line) && line.includes(title))
  if (start < 0) return null
  const end = lines.findIndex((line, i) => i > start && /^#{1,2}\s/.test(line))
  return { start, end: end < 0 ? lines.length : end, lines }
}

/** 取 `## 标题` 区块正文；不存在返回空串。 */
export function section(text, title) {
  const found = locateSection(text, title)
  return found ? found.lines.slice(found.start + 1, found.end).join('\n') : ''
}

/** 删除 `## 标题` 区块（含标题行），返回其余正文。 */
export function withoutSection(text, title) {
  const found = locateSection(text, title)
  return found ? [...found.lines.slice(0, found.start), ...found.lines.slice(found.end)].join('\n') : text
}

const isTableRow = line => /^\s*\|.*\|\s*$/.test(line)

/** 拆分表格行；`\|` 视为单元格内的竖线而非分隔符。 */
const tableCells = line => line.trim().replace(/^\||\|$/g, '').replace(/\\\|/g, '\u0000')
  .split('|').map(cell => clean(cell.replace(/\u0000/g, '|')))

/** 解析文本中的全部 Markdown 表格，返回以表头为键的行对象数组。 */
export function parseTables(text) {
  const rows = []
  const lines = text.split(/\r?\n/)
  for (let i = 0; i + 1 < lines.length; i += 1) {
    if (!isTableRow(lines[i]) || !/^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) continue
    const header = tableCells(lines[i])
    let j = i + 2
    for (; j < lines.length && isTableRow(lines[j]); j += 1) {
      const values = tableCells(lines[j])
      rows.push(Object.fromEntries(header.map((key, k) => [key, values[k] || ''])))
    }
    i = j - 1
  }
  return rows
}
