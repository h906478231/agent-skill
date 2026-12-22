import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync, rmdirSync, rmSync } from 'node:fs'
import { coverage, activationValid, digest, freezeCoverage, compareCoverage, fileReader } from './lib/workflow-coverage.mjs'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { replay } from './lib/workflow-replay.mjs'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { isDeepStrictEqual as equal } from 'node:util'

const [mode, base, file = 'workflow/business-rules/baseline.json', proposal, confirmed] = process.argv.slice(2)
const read = name => JSON.parse(readFileSync(name, 'utf8'))
function original(ref) {
  if (!ref?.startsWith('git:')) return read(ref)
  const commit = ref.slice(4)
  if (!/^[a-f0-9]{7,40}$/.test(commit)) throw Error('请指定变更起点提交')
  return JSON.parse(execFileSync('git', ['show', `${commit}:workflow/business-rules/baseline.json`]))
}
function index({ rules }) {
  return rules.map(r => `| ${r.id} | ${r.input} | ${r.cases.join('、')} | \`openspec/specs/${r.spec}/spec.md\` |`).join('\n')
}
const conflicts = file + '.pending.json'
function replaceJSON(path, value) {
  const tmp = `${path}.${randomUUID()}`
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' })
    renameSync(tmp, path)
  } finally { rmSync(tmp, { force: true }) }
}
function compare(old, current, request) {
  const { before, after, impact, extra, reason, source } = request
  const id = before?.id ?? after?.id
  const previous = old.rules.find(r => r.id === id) ?? null
  if (!id || !equal(previous, before) || (after !== null && after.id !== id) || !reason || !impact) throw Error('缺少原输入、影响或理由，或编号不一致')
  const actual = current.rules.find(r => r.id === id) ?? null
  const from = digest(previous), to = digest(equal(actual, after) ? actual : after)
  const record = current.history.find(h => h.id === id && h.from === from && h.to === to)
  console.log(JSON.stringify({ id, before, after, impact, extra, reason, tests: (after ?? before).tests,
    originalSource: record?.source ?? old.sources[before?.decision], source: source || '缺少业务决定' }))
  if (equal(actual, after)) {
    if (record && source !== record.source && source?.trim()) {
      if (mode === 'write') {
        const pending = existsSync(conflicts) ? read(conflicts) : []
        const entry = {id,from,to,original:record.source,source}
        const rest = pending.filter(p=>!equal(p,entry))
        if (confirmed === record.source && rest.length < pending.length) {
          if (rest.length) replaceJSON(conflicts,rest)
          else rmSync(conflicts)
          console.log('已核实，沿用原决定'); return 0
        }
        if (rest.length === pending.length) replaceJSON(conflicts,[...rest,entry])
      }
      console.error('决定出处冲突，须核实两处来源'); return 1
    }
    console.log('未修改，沿用原决定'); return 0
  }
  if (!equal(actual, before)) { console.error('原版本冲突'); return 1 }
  if (!source?.trim()) return 1
  if (!activationValid(previous,after,request)) { console.error('目标生效缺少决定、适用版本或对应实测'); return 1 }
  if (mode !== 'write') return 0
  const rules = current.rules.filter(r => r.id !== id)
  if (after) rules.push(after)
  current.rules = rules.sort((a,b) => a.id.localeCompare(b.id))
  current.history.push({ id, from, to, source, reason, impact, extra, activation:request.activation })
  replaceJSON(file,current)
  console.log('已写入，按清单重建索引\n' + index(current))
  return 0
}
function main() {
  if (mode === 'replay') {
    const result = replay(base,process.argv[4])
    console.log(JSON.stringify(result))
    return result.code
  }
  if (mode === 'compare') {
    const dir=mkdtempSync(join(tmpdir(),'rule-compare-'))
    try {
      const result=compareCoverage(freezeCoverage(dir,{old:base,candidate:process.argv[4] || 'WORKTREE'}))
      console.log(JSON.stringify(result))
      return result.code
    } finally { rmSync(dir,{recursive:true,force:true}) }
  }
  if (mode === 'check') {
    const result=coverage(original(base),read(file),fileReader(base.startsWith('git:') ? base.slice(4) : null),
      fileReader(),existsSync(conflicts) ? read(conflicts) : [],proposal ? read(proposal).reviews : [])
    for (const row of result.rows) console.log(JSON.stringify(row))
    return result.code
  }
  if (mode === 'index') { console.log(index(read(base || file))); return 0 }
  if (!['explore','propose','ff','update','direct','review','quality','write'].includes(mode)) throw Error('未知维护入口')
  const old = original(base), request = read(proposal || 0)
  if (mode !== 'write') return compare(old, read(file), request)
  const lock = file + '.lock'
  mkdirSync(lock)
  try { return compare(old, read(file), request) } finally { rmdirSync(lock) }
}
try { process.exitCode = main() } catch (error) { console.error(error.message); process.exitCode = 2 }
