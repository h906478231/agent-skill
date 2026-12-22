import { readFileSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { isDeepStrictEqual as equal } from 'node:util'
import { cases } from './workflow-orders.mjs'
import { resolveVersion, snapshot, sha, exemptFixture } from './workflow-replay.mjs'

export const digest = value=>sha(JSON.stringify(value))
const baseline='workflow/business-rules/baseline.json'
const imported='359e1c7ac8aa7a03e974214890e574e3f371f1098beb95928fb5f09625dacfdb'
const testPath=/^scripts\/test-[\w-]+\.mjs$/
const paths=['scripts/workflow-rules.mjs','scripts/lib/workflow-coverage.mjs','scripts/lib/workflow-isolation.mjs',exemptFixture,baseline+'.pending.json','workflow/business-rules/reviews.json','scripts/test-workflow-orders.mjs','scripts/test-workflow-eval.mjs','scripts/test-workflow-rules.mjs',
  'scripts/lib/workflow-orders.mjs','scripts/lib/workflow-replay.mjs','scripts/fixtures/workflow/order/order.mjs']

// 这些文件只由发起端读取。不能挂载到被测工作流的隔离目录。
export function freezeCoverage(dir,plan) {
  const frozen={}
  for(const side of plan.base ? ['old','candidate','base'] : ['old','candidate']) {
    const root=join(dir,'coverage',side)
    const version=snapshot(plan[side],root,[baseline])
    const read=name=>version.files[name] ? JSON.parse(readFileSync(join(root,name))) : undefined
    const doc=read(baseline)
    const testsForSide=doc?.rules.flatMap(rule=>rule.tests || []).filter(name=>testPath.test(name)) || []
    const inputs=snapshot(version.ref==='WORKTREE' ? version.ref : version.commit,root,[...new Set([...paths,...testsForSide])])
    if (inputs.commit!==version.commit) throw Error('覆盖快照版本已变化')
    Object.assign(version.files,inputs.files)
    const pending=read(baseline+'.pending.json'), reviews=read('workflow/business-rules/reviews.json')
    for(const name of Object.keys(version.files)) {
      if (name.endsWith('.mjs') && !readFileSync(join(root,name),'utf8').trim()) version.files[name]=null
    }
    const associations={},links={}
    const tests=Object.keys(version.files).filter(name=>testPath.test(name)).map(name=>{
      const text=readFileSync(join(root,name),'utf8')
      associations[name]=testedCases(text)
      return text
    })
    const lines=tests.flatMap(text=>text.split('\n').flatMap(line=>line.split('], [')))
    const blocks=tests.flatMap(text=>text.match(/^test\(['"][^\n]*\n[\s\S]*?^\}\)/gm) || [])
    // 编号在标题时，把同一测试内没有编号的断言也计入该场景。
    for(const id of new Set(doc?.rules.flatMap(rule=>rule.cases))) {
      links[id]=digest([lines.filter(line=>line.includes("'"+id+"'")),
        blocks.filter(block=>block.startsWith(`test('${id} `) || block.startsWith(`test("${id} `))])
    }
    const proofs={}
    for (const decision of doc?.history || []) {
      for (const row of decision.activation?.results || []) {
        proofs[digest(row)]=evidenceDigest(row,version.ref==='WORKTREE' ? null : version.commit)
      }
    }
    frozen[side]={...version,doc,pending,reviews,links,associations,proofs}
  }
  return frozen
}
const replayCases=['EXEMPT','LEGACY','REQUIRED','UNSIGNED','APPROVED','HISTORY']
function testedCases(text) {
  const tests=text.split(/^test\(/m).slice(1).filter(body=>/\bassert[.(]/.test(body))
  return Object.keys(cases).filter(id=>tests.some(body=>
    body.startsWith(`'${id} `) || body.startsWith(`"${id} `) ||
    new RegExp(`\\b(?:observe|deviations)\\(\\s*['"]${id}['"]`).test(body) ||
    (body.includes(`'${id}'`) && /\bcases\[id\]\.expected|\bdeviations\(id,/.test(body))))
}
function frozenReader(side) {
  return Object.assign(name=>side.files[name],{associations:side.associations,proof:row=>side.proofs[digest(row)]})
}
export function compareCoverage({old,candidate}) {
  const before=old.doc, after=candidate.doc
  if (!before || !after) {
    // c4ea12f 之前没有清单。只认已锁定的首版导入，不能把工作区删除当作首次导入。
    const missing=!before ? old : candidate, present=before ? old : candidate
    const initial=missing.ref!=='WORKTREE' && missing.commit.startsWith('c4ea12f')
    if (!initial || (!after && candidate.ref==='WORKTREE') || (present.doc && present.files[baseline]!==imported)) {
      return {code:1,rows:[{issue:'清单缺失或首版导入摘要不符',side:!before?'old':'candidate'}]}
    }
    if (!present.doc) return {code:0,rows:[{status:'首版前无清单，覆盖未验证'}]}
    return coverage(present.doc,present.doc,frozenReader(present),frozenReader(present),present.pending)
  }
  const result=coverage(before,after,frozenReader(old),frozenReader(candidate),
    [...(old.pending||[]),...(candidate.pending||[])],candidate.reviews?.reviews)
  for (const row of result.rows) for (const item of row.scenarios||[]) {
    item.linkChanged=old.links[item.case]!==candidate.links[item.case]
  }
  return result
}

// 证据属于选定版本，不能拿当前工作区的同名文件补齐另一侧。
function evidenceDigest(row,ref) {
  const name=row?.evidence
  if (typeof name!=='string' || !/^[\w.-]+(?:\/[\w.-]+)*\.json$/.test(name) || name.split('/').some(p=>p.startsWith('.'))) return null
  try {
    if (!ref && (realpathSync(name)!==join(process.cwd(),name) || !statSync(name).isFile())) return null
    const bytes=ref ? execFileSync('git',['show',ref+':'+name],{stdio:['ignore','pipe','ignore']}) : readFileSync(name)
    const proof=JSON.parse(bytes)
    return proof.version===row.version && proof.case===row.case && proof.kind==='实测' && proof.pass===true ? sha(bytes) : null
  } catch { return null }
}
function verifiedResults(proof,readProof) {
  if (!/^[a-f0-9]{40}$/.test(proof?.version) || !Array.isArray(proof.results) || !proof.results.length) return false
  try { if (resolveVersion(proof.version)!==proof.version) return false } catch { return false }
  const ids=new Set()
  for (const r of proof.results) {
    if (!r?.case || ids.has(r.case) || r.kind!=='实测' || r.pass!==true || r.version!==proof.version || !readProof(r)) return false
    ids.add(r.case)
  }
  return true
}
export function activationValid(before,after,decision,readProof=evidenceDigest) {
  if (!before?.target || !after || (equal(before.target,after.target) && after.expect!==before.target.expect)) return true
  return proofCovers([...before.cases,...after.cases],decision,readProof)
}
function proofCovers(ids,decision,readProof) {
  const proof=decision?.activation
  return !!proof && proof.source===decision.source && verifiedResults(proof,readProof) &&
    ids.every(id=>proof.results.some(r=>r.case===id))
}
// 测试正文的等价性由人核实。摘要绑定两版、原场景和实际重放证据。
function scenarioEvidence(rule, id, readFile) {
  if (!rule?.cases.includes(id)) return null
  const order = Object.hasOwn(cases,id)
  const inputs = order ? ['scripts/lib/workflow-orders.mjs','scripts/fixtures/workflow/order/order.mjs'] : ['scripts/lib/workflow-replay.mjs']
  if (id==='EXEMPT') inputs.push(exemptFixture)
  const files = Object.fromEntries([...inputs,...rule.tests].map(name=>[name,readFile(name)]))
  return {input:rule.input,expected:rule.expect,forbid:rule.forbid,files}
}
function scenariosFor(before,after,left,right,reviews,added) {
  return [...new Set([...(before?.cases||[]),...(after?.cases||[])])].map(id=>{
    const a=scenarioEvidence(before,id,left), b=scenarioEvidence(after,id,right)
    const files=[...new Set([...Object.keys(a?.files||{}),...Object.keys(b?.files||{})])]
      .filter(name=>!b?.files[name] || a?.files[name]!==b.files[name])
    const key={id:before?.id || after.id,case:id,before:digest(a),after:digest(b)}
    const proof=reviews.find(r=>equal(r.key,key) && r.source?.trim() && r.replay?.pass===true && r.replay.case===id && r.replay.evidence?.trim())
    // 新规则没有原场景可重放，但仍须有新侧覆盖；规则级检查另核对新增决定。
    const registered=Object.hasOwn(cases,id) && cases[id].request?.trim() && Object.keys(cases[id].expected || {}).length
    const linked=replayCases.includes(id) || (registered && after?.tests.some(name=>right.associations[name]?.includes(id)))
    const incompleteNewRule=added && b && [b.input,b.expected,b.forbid].some(value=>typeof value!=='string' || !value.trim())
    const missing=!b || (!registered && !replayCases.includes(id)) || (added && !linked) || incompleteNewRule || Object.values(b.files).some(v=>!v)
    const originalChanged=before && (!a || (files.length && !proof))
    const issue=missing || originalChanged ? '原输入、独立预期或测试覆盖待核对' : undefined
    return {...key,files,issue,review:proof,original:a,current:b}
  })
}
export function fileReader(ref) {
  const cache=new Map()
  const associations={}
  function read(name){
    if (name!==exemptFixture && !/^scripts\/(?:test-[\w-]+\.mjs|lib\/workflow-(?:orders|replay)\.mjs|fixtures\/workflow\/order\/order\.mjs)$/.test(name)) return null
    if (!cache.has(name)) {
      let text
      try { text=ref ? execFileSync('git',['show',ref+':'+name],{encoding:'utf8',stdio:['ignore','pipe','ignore']}) : readFileSync(name,'utf8') }
      catch(e) { if(e.code!=='ENOENT' && e.status!==128) throw e }
      if (testPath.test(name)) associations[name]=testedCases(text || '')
      cache.set(name,text?.trim() ? sha(text) : null)
    }
    return cache.get(name)
  }
  return Object.assign(read,{associations,proof:row=>evidenceDigest(row,ref)})
}
export function coverage(old,next,originalFile,currentFile,pending=[],reviews=[]) {
  const rows=pending.map(conflict=>({...conflict,issue:'决定出处待核对'}))
  const byId = doc => new Map(doc.rules.map(r => [r.id, r]))
  const left = byId(old), right = byId(next)
  let failed = !!pending.length || right.size !== next.rules.length || !equal(old.history, next.history.slice(0,old.history.length))
  for (const id of new Set([...left.keys(), ...right.keys()])) {
    const before = left.get(id) ?? null, after = right.get(id) ?? null
    const valid = after && after.id && after.input && after.expect && after.forbid && after.cases?.length &&
      !after.skip && next.sources[after.decision] && after.tests?.length && after.tests.every(name => testPath.test(name) && currentFile(name))
    const { note: oldNote, ...a } = before || {}
    const { note: newNote, ...b } = after || {}
    const wording = equal(a,b) && oldNote !== newNote
    const decisions = next.history.filter(h => h.id === id && h.from === digest(before) && h.to === digest(after))
    const decision = decisions[0]
    const sources = [...new Set(decisions.map(h=>h.source))]
    // 新增后再比较同一版，仍须检查该规则的可执行用例和验证关联。
    const added=!before || next.history.some(h=>h.id===id && h.from===digest(null))
    const scenarios=scenariosFor(before,after,originalFile,currentFile,reviews,added)
    const changedSource = before && old.sources[before.decision] !== next.sources[before.decision]
    const changed = !equal(before,after) || !!changedSource
    const active=after && next.history.find(h=>h.id===id && h.activation && h.to===digest(after))
    const activationOk=before?.target ? activationValid(before,after,decision,currentFile.proof) :
      !active || proofCovers(after.cases,active,currentFile.proof)
    const issue = !valid || !activationOk || sources.length>1 || scenarios.some(s=>s.issue) ||
      (changed && !wording && !decision?.source?.trim()) || changedSource
    failed ||= !!issue
    rows.push({ id, status: !after ? '删除' : !before ? '新增' : changed ? '修改' : '保留',
      before: changed ? before : undefined, after: changed ? after : undefined,
      sources,scenarios,source: decision?.source || old.sources[before?.decision], issue: issue ? '覆盖或决定待核对' : undefined,
      target: after?.target, evidence: after?.coverage })
  }
  return {code:failed ? 1 : 0,rows}
}
