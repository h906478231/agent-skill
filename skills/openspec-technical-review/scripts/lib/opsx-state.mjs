/** 受管变更状态的读取、序列化限制与发布提交点。 */
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const STATE_MAX_BYTES = 64 * 1024
const STATE_FILE = '.opsx/state.json'
export const digestText = value => createHash('sha256').update(value).digest('hex')

export class OpsxStateError extends Error {}

function tryStat(target) {
  try { return lstatSync(target) } catch (error) { if (error.code === 'ENOENT') return null; throw error }
}

function statePath(root) {
  const file = join(root, STATE_FILE)
  const directory = tryStat(dirname(file))
  if (directory && !directory.isDirectory()) throw new OpsxStateError('.opsx 须为非符号链接目录')
  const existing = tryStat(file)
  if (existing && !existing.isFile()) throw new OpsxStateError('.opsx/state.json 须为非符号链接普通文件')
  if (existing?.size > STATE_MAX_BYTES) throw new OpsxStateError('.opsx/state.json 超过 64 KiB 上限')
  return { file, directory, existing }
}

/** 历史批准共享路径与摘要字典，读取后恢复每份原批准的文件集合。 */
function compactApprovalDigests(metadata, from, to) {
  const output = { ...metadata }
  const pattern = from === 'hex' ? /^[a-f0-9]{64}$/ : /^[A-Za-z0-9+/]{43}=$/
  for (const field of ['previous', 'reviewReceipt']) {
    if (pattern.test(metadata[field])) output[field] = Buffer.from(metadata[field], from).toString(to)
  }
  return output
}

function packApprovalHistory(history) {
  if (!Array.isArray(history) || !history.length) return history
  const files = [...new Set(history.flatMap(item => Object.keys(item.planningHashes)))].sort()
  const hashes = [...new Set(history.flatMap(item => [...Object.values(item.planningHashes), item.taskContentHash]))]
  const entries = history.map(({ planningHashes, taskContentHash, ...metadata }) => [
    // 版本摘要与发布凭据同为 32 字节；旧的十六进制历史仍可读。
    compactApprovalDigests(metadata, 'hex', 'base64'),
    hashes.indexOf(taskContentHash),
    files.map(file => Object.prototype.hasOwnProperty.call(planningHashes, file) ? hashes.indexOf(planningHashes[file]) : -1),
  ])
  // 32 字节摘要用 Base64 保存，避免每轮都修改多个文件时字典仍占满状态上限。
  return { files, hashes: hashes.map(hash => hash === null ? null : Buffer.from(hash, 'hex').toString('base64')), entries }
}

function unpackApprovalHistory(history) {
  if (Array.isArray(history)) return history
  const { files, hashes, entries } = history ?? {}
  const index = value => Number.isSafeInteger(value) && value >= 0 && value < hashes.length
  if (!Array.isArray(files) || !Array.isArray(hashes) || !Array.isArray(entries) ||
    files.some(file => typeof file !== 'string') || new Set(files).size !== files.length ||
    hashes.some(hash => hash !== null && !/^(?:[a-f0-9]{64}|[A-Za-z0-9+/]{43}=)$/.test(hash)) || entries.some(entry =>
      !Array.isArray(entry) || entry.length !== 3 || !entry[0] || typeof entry[0] !== 'object' || !index(entry[1]) ||
      !Array.isArray(entry[2]) || entry[2].length !== files.length || entry[2].some(value => value !== -1 && !index(value)))) {
    throw new OpsxStateError('.opsx/state.json 的历史批准索引无效')
  }
  const decoded = hashes.map(hash => hash?.length === 44 ? Buffer.from(hash, 'base64').toString('hex') : hash)
  return entries.map(([metadata, task, refs]) => ({
    ...compactApprovalDigests(metadata, 'base64', 'hex'), taskContentHash: decoded[task],
    planningHashes: Object.fromEntries(refs.flatMap((ref, i) => ref === -1 ? [] : [[files[i], decoded[ref]]])),
  }))
}

export function readOpsxState(root) {
  const { file, existing } = statePath(root)
  if (!existing) return null
  const raw = readFileSync(file)
  if (raw.length > STATE_MAX_BYTES) throw new OpsxStateError('.opsx/state.json 超过 64 KiB 上限')
  let data
  try { data = JSON.parse(raw.toString('utf8')) } catch { throw new OpsxStateError('.opsx/state.json JSON 格式无效') }
  if (data?.schemaVersion !== 1) throw new OpsxStateError('.opsx/state.json schemaVersion 无效')
  if (data.approvalHistory !== undefined) data.approvalHistory = unpackApprovalHistory(data.approvalHistory)
  return data
}

/** 在操作首个产物前序列化，超过上限时整个发布保持原状。 */
export function prepareOpsxState(root, state) {
  const { file, directory } = statePath(root)
  // 过渡版本的任务索引已由原摘要复核取代，写入时回收其空间。
  const { approvedTaskIndex, ...current } = state
  if (current.technicalReview?.taskIndex !== undefined) {
    current.technicalReview = { ...current.technicalReview }
    delete current.technicalReview.taskIndex
  }
  const body = `${JSON.stringify({ ...current, ...(state.approvalHistory !== undefined && {
    approvalHistory: packApprovalHistory(state.approvalHistory),
  }) })}\n`
  if (Buffer.byteLength(body) > STATE_MAX_BYTES) throw new OpsxStateError('.opsx/state.json 序列化体积超过 64 KiB 上限')
  return atomicWrite => {
    if (!directory) mkdirSync(dirname(file), { mode: 0o700 })
    atomicWrite(file, body)
  }
}

/** 发布标记和状态中的报告摘要配对，让读取方识别两次原子替换之间的中断。 */
export const publicationMarker = receipt => `<!-- opsx-publication:${receipt} -->`
export const publishedReport = body => /^<!-- opsx-publication:[a-f0-9]{64} -->$/m.test(body ?? '')
export function reportCommitted(body, metadata) {
  return !publishedReport(body) || metadata?.digest === digestText(body)
}

/** 终端签字只改签字字段，评审发布摘要与批准分别核对。 */
export const reviewReceipt = body => /^<!-- opsx-publication:([a-f0-9]{64}) -->$/m.exec(body ?? '')?.[1] ?? null
export const unsignedReview = body => body?.replace(/^Technical Review Approved:[^\n]*$/m, 'Technical Review Approved: __________')

export const PLANNING_TIERS = { wording: '措辞', 'condition-landing': '条件落点', 'scope-narrowing': '范围收窄', 'design-change': '方案变更' }
export const CODE_TIERS = { 'non-behavioral': '非行为', 'test-only': '仅测试', equivalent: '等价', behavioral: '行为' }

/** tasks.md 的勾选与基线记录不改变规划版本。 */
export function changedPlanning(before, after) {
  const keys = [...new Set([...Object.keys(before.planning), ...Object.keys(after.planning)])].sort()
  return keys.filter(file => {
    if ((before.planning[file] ?? null) === (after.planning[file] ?? null)) return false
    return file !== 'tasks.md' || !before.taskContent || before.taskContent !== after.taskContent
  })
}

export function planningVersion({ planning, taskContent }) {
  return digestText(JSON.stringify(Object.entries({ ...planning, 'tasks.md': taskContent }).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)))
}
