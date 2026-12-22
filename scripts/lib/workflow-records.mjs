import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmSync, readdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { sha } from './workflow-replay.mjs'

export const hash = value => sha(JSON.stringify(value))
export function save(file,data) {
  const temp = `${file}.${randomUUID()}.tmp`
  writeFileSync(temp,JSON.stringify({data,digest:hash(data)},null,2)+'\n',{flag:'wx',mode:0o600})
  renameSync(temp,file)
}
export function load(file) {
  if (realpathSync(file) !== file) throw Error('记录路径不符')
  const {data,digest} = JSON.parse(readFileSync(file,'utf8'))
  if (hash(data) !== digest) throw Error('记录摘要不符 '+file)
  return data
}
export function claim(root,id) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)) throw Error('运行编号无效')
  const lock = join(root,id+'.lock')
  try { mkdirSync(lock,{mode:0o700}) } catch (e) {
    if (e.code==='EEXIST') throw Error('同一运行仍在运行或上次未正常释放，请先核实进程')
    throw e
  }
  const release = ()=>rmSync(lock,{recursive:true})
  try { writeFileSync(join(lock,'pid'),String(process.pid)) } catch (e) { release(); throw e }
  return release
}
export function usage(records) {
  const result = {known:0,unknown:[]}
  for (const r of records) r.attempts.forEach(({usage},index)=>{
    if (usage === null) result.unknown.push(`${r.key}/${r.sequence}/${index+1}`)
    else result.known += usage
  })
  return result
}
export function journal(dir) {
  const stages = join(dir,'stages')
  mkdirSync(stages,{recursive:true})
  const started = join(dir,'started.json')
  const records = []
  const path = i=>join(stages,String(i).padStart(6,'0')+'.json')
  const latest = ()=>records.length ? path(records.length) : null
  const previous = ()=>hash(records.at(-1) || null)
  for (const file of readdirSync(stages).filter(name=>name.endsWith('.json')).sort()) {
    if (path(records.length+1) !== join(stages,file)) throw Error('阶段记录不连续')
    const record = load(join(stages,file))
    if (record.previous !== previous()) throw Error('阶段记录不匹配')
    records.push(record)
  }
  function pending() {
    if (!existsSync(started)) return null
    const value = load(started)
    if (value.index === records.length && value.key === records.at(-1)?.key && value.sequence === records.at(-1)?.sequence) return null
    return value
  }
  function begin(record) {
    const {key,stage,sequence,attempts} = record
    save(started,{index:records.length+1,key,stage,sequence,attempts})
  }
  function commit(record) {
    record.previous = previous()
    const file = path(records.length+1)
    if (existsSync(file)) throw Error('阶段已提交')
    save(file,record)
    records.push(record)
  }
  return {records,begin,commit,pending,latest}
}
