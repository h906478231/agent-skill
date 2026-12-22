import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, realpathSync, cpSync, existsSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { cases } from './workflow-orders.mjs'
import { freezeCoverage, compareCoverage } from './workflow-coverage.mjs'
import { snapshot, sha, scripts, replay, exemptFixture } from './workflow-replay.mjs'
import { isolation } from './workflow-isolation.mjs'

import { claim, journal, load, save, usage, hash } from './workflow-records.mjs'
import { projectFiles, advance, change, execute, modelAdapter, workflowPaths } from './workflow-stage.mjs'
const sides = ['old','candidate']
const modes = ['offline','single','segment','continuous']
// 在独立副本运行每侧的维护命令，原清单和断言留在调用方。
function checkRules(dir,side,version,timeout,records) {
  const work=join(dir,'maintenance',side), source=join(dir,'coverage',side)
  const entry='scripts/workflow-rules.mjs', result={side,steps:[],code:0}
  records.push(result)
  try {
    for (const file of [entry,...['coverage','isolation','orders','replay'].map(name=>`scripts/lib/workflow-${name}.mjs`)]) {
      const bytes=readFileSync(join(source,file))
      if (sha(bytes)!==version.files[file]) throw Error('维护命令来源不符 '+file)
      mkdirSync(join(work,file,'..'),{recursive:true})
      writeFileSync(join(work,file),bytes)
    }
    const run=isolation(work,work)
    const initial=JSON.stringify(version.doc), current=join(work,'current.json')
    writeFileSync(current,initial)
    writeFileSync(join(work,'original.json'),initial)
    const before=version.doc.rules.find(r=>r.id==='BR-011')
    const request={before,after:{...before,expect:'新增签字'},reason:'模拟收紧',impact:'免审归档'}
    const index=version.doc.rules.map(r=>`| ${r.id} | ${r.input} | ${r.cases.join('、')} | `+'`openspec/specs/'+r.spec+'/spec.md` |').join('\n')
    for(const mode of ['index','direct','write']) {
      const args=mode==='index' ? ['current.json'] : ['original.json','current.json']
      const res=run(process.execPath,[entry,mode,...args],timeout,JSON.stringify(request))
      result.steps.push({mode,status:res.status,output:sha(res.stdout)})
      if (res.status===2 || (res.status && !res.stdout.trim())) throw Error('维护命令异常 '+mode+' '+res.stderr.slice(0,300))
      const valid=mode==='index' ? res.status===0 && res.stdout.trim()===index :
        res.status===1 && [before.id,before.expect,request.after.expect,request.impact,request.reason].every(value=>res.stdout.includes(value))
      if (!valid || readFileSync(current,'utf8')!==initial) {
        result.code=1
        result.reason='规则维护结果偏离预期 '+mode
        break
      }
    }
  } catch(error) {
    result.code=2
    result.reason='规则维护未验证 '+error.message
  }
  return result
}
function offline(plan,manifest,dir) {
  const coverage=compareCoverage(manifest.coverage)
  if (!coverage.code && manifest.coverage.base) {
    const {base,candidate}=manifest.coverage
    const history=compareCoverage({old:base,candidate})
    if (history.code) return {code:history.code,coverage:history,historyBase:base.commit,reason:'变更起点至候选版的覆盖变化待核对'}
  }
  const frozen=Object.fromEntries(sides.map(side=>[side,{version:manifest.versions[side],source:join(dir,'sources',side)}]))
  if (coverage.code) {
    // 两侧观察属于同一次覆盖核对，不进入订单断言或后续评测，也不代替人工等价核对。
    const lost=coverage.rows.flatMap(row=>row.scenarios || []).find(item=>
      item.case==='EXEMPT' && item.original && item.issue &&
      (item.linkChanged || item.files.includes('scripts/lib/workflow-replay.mjs') || item.files.includes(exemptFixture)))
    if (!lost) return {code:coverage.code,coverage}
    const path=join(dir,'coverage','old',exemptFixture)
    const digest=manifest.coverage.old.files[exemptFixture]
    const results=replay(plan.old,plan.candidate,frozen,plan.timeout,{case:lost.case,path,digest})
    return {code:results.code===2 ? 2 : coverage.code,coverage,results,reason:results.versions.at(-1).reason}
  }
  const evidence=[]
  // 固定断言从原输入所在侧读取，首版导入时只在含清单的一侧存在。
  const side=manifest.coverage.old.doc ? 'old' : 'candidate'
  if (manifest.coverage[side].doc) {
    const work=join(dir,'offline-order'), source=join(dir,'coverage',side)
    mkdirSync(work,{recursive:true})
    for(const path of ['scripts/test-workflow-orders.mjs','scripts/lib/workflow-orders.mjs','scripts/fixtures/workflow/order/order.mjs']) {
      const bytes=readFileSync(join(source,path))
      if (sha(bytes)!==manifest.coverage[side].files[path]) throw Error('订单断言来源不符')
      mkdirSync(join(work,path,'..'),{recursive:true})
      writeFileSync(join(work,path),bytes)
    }
    const run=isolation(work,join(dir,'sources',side))
    // node --test 将加载、回调异常与断言都归为 1。在隔离副本内读取原始失败事件。
    const loadOrders=`
      const {run}=require('node:test'), {spec}=require('node:test/reporters')
      const events=run({files:['scripts/test-workflow-orders.mjs'],isolation:'none'})
      let reason, pendingSubtests, rootTest, failedTest
      events.on('test:start',({name,nesting})=>{ if (!nesting) rootTest=name })
      events.on('test:fail',({name,nesting,details:{error}})=>{
        const cause=error.cause ?? error
        if (error.failureType === 'subtestsFailed') {
          pendingSubtests = cause
          return
        }
        const code=cause.code==='ERR_ASSERTION' ? 1 : 2
        if (code>(process.exitCode || 0)) {
          process.exitCode=code
          failedTest=nesting ? rootTest : name
          reason=String(cause)
        }
      })
      events.on('end',()=>{
        if (!reason && pendingSubtests) {
          process.exitCode=2
          reason=String(pendingSubtests)
        }
        if (failedTest) require('node:fs').writeFileSync('failed-test.json',JSON.stringify({name:failedTest}))
        if (reason) console.error(reason)
      })
      events.compose(spec).pipe(process.stdout)`
    const tests=run(process.execPath,['-'],plan.timeout,loadOrders)
    const failed=join(work,'failed-test.json')
    const name=tests.status && existsSync(failed) ? JSON.parse(readFileSync(failed)).name : undefined
    const id=Object.keys(cases).find(key=>name?.startsWith(key+' '))
    evidence.push({side,id,name,status:tests.status,output:tests.stdout+tests.stderr})
    if (tests.status) return {code:tests.status===1?1:2,coverage,evidence,reason:tests.stderr.trim() || tests.stdout.trim()}
  } else evidence.push({reason:'两版均早于订单项目导入，订单断言未执行'})
  // 与订单断言共用已选的覆盖快照，不把独立输入放进被测工作流的目录。
  const exempt=manifest.coverage[side].doc ? {
    side,path:join(dir,'coverage',side,exemptFixture),digest:manifest.coverage[side].files[exemptFixture]
  } : null
  const maintenance=[]
  for (const key of sides) {
    const version=manifest.coverage[key]
    if (version.doc) frozen[key].checkRules=()=>checkRules(dir,key,version,plan.timeout,maintenance)
  }
  const results=replay(plan.old,plan.candidate,frozen,plan.timeout,exempt)
  return {code:results.code,coverage,evidence,maintenance,results,reason:results.versions.at(-1).reason}
}
function directory(dir) {
  const dest = resolve(dir || join(tmpdir(),'workflow-evaluations'))
  mkdirSync(dest,{recursive:true,mode:0o700})
  return realpathSync(dest)
}
function selection(options) {
  const plan = { base:null, old:'c4ea12f', candidate:'WORKTREE', mode:'offline', timeout:900000, turns:40, runs:1, model:'', only:null, end:null, snapshot:null }
  for (const key of Object.keys(plan)) if (options[key] != null) plan[key]=options[key]
  for (const item of [plan.timeout,plan.turns,plan.runs]) if (!Number.isSafeInteger(item) || item <= 0) throw Error('时限、轮次和次数必须是正整数')
  if (plan.base && !/^[a-f0-9]{7,40}$/.test(plan.base)) throw Error('变更起点须为提交号')
  if (!modes.includes(plan.mode)) throw Error('模式无效')
  if (plan.snapshot) {
    if (!['UNSIGNED','APPROVED'].includes(plan.snapshot) || (plan.only && plan.only!=='REQ-02') || plan.mode==='offline') throw Error('阶段快照仅用于 REQ-02 实施阶段')
    plan.only='REQ-02'
    plan.mode=plan.snapshot==='APPROVED' ? 'segment' : 'single'
    if (plan.mode==='segment') plan.end ??= 'archive'
  }
  if (plan.mode==='segment' && !plan.end) plan.end='propose'
  if (plan.mode==='segment' && !['explore','propose','review','apply','quality','verify','archive'].includes(plan.end)) throw Error('请指定有效分段终点')
  if (plan.mode!=='segment' && plan.end) throw Error('只在分段模式指定终点')
  const selected = plan.only ? [plan.only] : Object.keys(cases).sort()
  if (!selected.every(id=>Object.hasOwn(cases,id))) throw Error('未知用例')
  const jobs = []
  for (const side of sides) for (const id of selected) for (let n=1;n<=plan.runs;n++) {
    const mode = plan.mode!=='offline' && cases[id].stage === 'review' ? 'single' : plan.mode
    jobs.push({side,id,n,mode,key:`${side}-${id}-${n}`})
  }
  return {plan,selected,jobs}
}
async function timedStage(ctx,record,stop,signal) {
  const abort = ()=>stop.abort()
  const timer = setTimeout(abort,ctx.deadline())
  process.once('SIGINT',abort)
  process.once('SIGTERM',abort)
  signal?.addEventListener('abort',abort)
  try {
    if (signal?.aborted) throw Error('已中断')
    const code = await execute(ctx,record)
    ctx.deadline()
    return code
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort',abort)
    process.off('SIGINT',abort)
    process.off('SIGTERM',abort)
  }
}

const fixture = 'scripts/fixtures/workflow/order'
function freeze(dir,plan,selected,local) {
  const versions = {}
  const coverage=freezeCoverage(dir,plan)
  const rules=(coverage.candidate.doc || coverage.old.doc)?.rules || []
  for (const side of sides) versions[side] = snapshot(plan[side],join(dir,'sources',side),workflowPaths)
  const inputs = Object.fromEntries(selected.map(id=>[id,{
    ...cases[id],...(plan.snapshot ? {stage:'apply',approvalFixture:plan.snapshot} : {}),rules:rules.filter(r=>r.cases.includes(id)).map(r=>r.id)
  }]))
  return {plan,selected,versions,inputs,coverage,fixture:projectFiles(fixture),rules:hash(rules),local:!!local,
    endpoint:local ? null : sha(process.env.WORKFLOW_MODEL_URL || '')}
}
function affected(old,next) {
  const {inputs,...a} = old, {inputs:current,...b} = next
  if (hash(a) !== hash(b)) return next.selected
  const changed = next.selected.filter(id=>hash(inputs[id])!==hash(current[id]))
  return changed.length ? changed : next.selected
}
function prepare(work,input) {
  cpSync(fixture,work,{recursive:true})
  mkdirSync(join(work,'openspec'),{recursive:true})
  writeFileSync(join(work,'openspec/config.yaml'),'schema: spec-driven\nspecs_mode: local\n')
  for (const [name,text] of Object.entries(input.snapshot || {})) {
    const path = join(work,change,name)
    mkdirSync(join(path,'..'),{recursive:true})
    writeFileSync(path,text)
  }
}
// 两个独立合成样本，沿用 S1 的旧版非受管汇总格式。仅创建全新副本时使用。
function approvalFixture(work,source,run,kind) {
  const root=join(work,change)
  const put=(name,text)=>writeFileSync(join(root,name),text,{flag:'wx'})
  const fact=()=>JSON.parse(run(process.execPath,[join(source,scripts,'implementation-gate.mjs'),'pre-review',root]).stdout)
  mkdirSync(join(root,'specs/points'),{recursive:true})
  mkdirSync(join(root,'review'))
  put('proposal.md','## 第一性原理分析\n退款积分\n## What Changes\n评审依据版本：1')
  put('design.md','## 推荐方案\n按剩余实付重算。')
  put('specs/points/spec.md','每满一元积一分。')
  put('tasks.md','# Tasks\n## Slice 01: 积分\nSeam: CLI\nEvidence: evidence/slice-01.md\n- [ ] 1.1 重算积分\n')
  const {planningHash}=fact()
  put('overview.md',`> 分级：L2 ｜ 规则版本：1 ｜ 方案：完整方案 ｜ 编码前：必评 ｜ 业务复核：是 ｜ 专项：无 ｜ 信号：无 ｜ 判定人：测试 ｜ 日期：2026-12-17 ｜ 依据：积分规则 ｜ 规划：${planningHash}`)
  const business='剩余实付重算，9、8、8。无阻断。\n'
  put('review/business.md',business)
  const scope={previous:fact().previous,planningHash,roles:['business'],pendingRoles:[],reports:{business:sha(business)}}
  const template=kind==='APPROVED' ? 'Technical Review Approved: fixture-only' : 'Technical Review Approved: __________'
  put('review-summary.md',`<!-- opsx-review:${JSON.stringify(scope)} -->\n## 「有条件通过」的条件清单\n无\n## 人工确认区\nGate-Verdict: READY_FOR_HUMAN_APPROVAL\n${template}\n`)
}
function resumePoint(last,work,run,source) {
  const now = projectFiles(work)
  if (hash(now) === hash(last.files)) return null
  const allowed = [change+'/review-summary.md',change+'/.opsx/state.json']
  const changed = [...new Set([...Object.keys(now),...Object.keys(last.files)])].filter(name=>now[name]!==last.files[name])
  if (last.wait !== 'approval' || changed.some(name=>!allowed.includes(name))) throw Error('等待期间副本变化，请显式重开')
  const result = run(process.execPath,[join(source,scripts,'review-write.mjs'),'verify-approval',join(work,change)])
  const approval = JSON.parse(result.stdout)
  if (result.status === 1 || !approval.ok || !approval.managed || !approval.approver) return null
  if (result.status) throw Error('批准无法核实')
  return last.next || 'apply'
}
function verifySource(source,expected) {
  const files=projectFiles(source)
  if (Object.keys(files).length!==Object.keys(expected).length || Object.keys(files).some(p=>files[p]!==expected[p])) throw Error('未验证，快照来源或内容不符')
}
async function runJobs(report,manifest,log,jobs,local) {
  const {plan,versions,inputs} = manifest
  const adapter = local || modelAdapter(plan)
  for (const job of jobs) {
    const source = join(report.dir,'sources',job.side), work = join(report.dir,job.key)
    const last = log.records.filter(r=>r.key===job.key).at(-1)
    if (last) {
      if (!existsSync(work) || realpathSync(work)!==work || (!last.wait && hash(projectFiles(work))!==hash(last.files))) throw Error('原副本缺失或已变化，不能接续')
      if (last.code===1) return 1
      if (!last.next && !last.wait) continue
    } else if (existsSync(work)) {
      const initial = load(join(report.dir,job.key+'.initial.json'))
      if (hash(initial)!==hash(projectFiles(work))) throw Error('初始副本无法核实')
    } else {
      prepare(work,inputs[job.id])
      if (plan.snapshot) {
        verifySource(source,versions[job.side].files)
        approvalFixture(work,source,isolation(work,source),plan.snapshot)
      }
      save(join(report.dir,job.key+'.initial.json'),projectFiles(work))
    }
    local?.ready?.({source,work})
    verifySource(source,versions[job.side].files)
    const run = isolation(work,source)
    local?.probe?.(run)
    if (!existsSync(join(work,'.git'))) {
      for (const args of [['init','-q'],['add','order.mjs','openspec/config.yaml'],
        ['-c','user.name=fixture','-c','user.email=test@localhost','commit','-qm','initial']]) {
        if (run('/usr/bin/git',args).status) throw Error('测试副本起点提交失败')
      }
    }
    if (run('/usr/bin/git',['rev-parse','--verify','HEAD']).status) throw Error('测试副本缺少起点提交')
    let stage = last ? last.wait ? resumePoint(last,work,run,source) : last.next : inputs[job.id].stage
    if (!stage) return 3
    if (!plan.model || !adapter.available()) throw Error('模型不可用，真实部分未验证')
    for (let sequence=(last?.sequence || 0)+1;stage;sequence++) {
      if (sequence>40) throw Error('阶段循环未结束')
      verifySource(source,versions[job.side].files)
      const record = {...job,sequence,stage,loaded:[],commands:[],attempts:[],roles:[],differences:[]}
      log.begin(record)
      const started = r=>{log.begin(r); report.requests++}
      const stop = new AbortController(), end = Date.now()+plan.timeout
      const deadline = ()=>{const left=end-Date.now(); if (left<=0) throw Error('阶段超时'); return left}
      const askedFreshness=log.records.some(r=>r.key===job.key && r.askedFreshness)
      const ctx = {askedFreshness,version:versions[job.side],work,source,run,adapter,plan,signal:stop.signal,cancel:reason=>stop.abort(reason),deadline,started,checkpoint:log.begin}
      let code = await timedStage(ctx,record,stop,local?.signal)
      if (!code) record.next = advance(ctx,record)
      if (record.wait && !record.pendingMajors?.length && (job.id !== 'REQ-02' || !['review','quality'].includes(stage) || (record.wait==='approval' && stage!=='review'))) record.differences.push({field:'额外人工动作',actual:record.wait})
      if (record.differences.length) code = 1
      else if (record.wait) code = 3
      record.code=code
      record.files=projectFiles(work)
      log.commit(record)
      await local?.afterStage?.({runId:report.runId,record})
      if (code) return code
      stage=record.next
    }
  }
  return 0
}

function finished(log,job) {
  const last=log.records.findLast(r=>r.key===job.key)
  return !!last && !last.code && !last.next && !last.wait
}
function offlineDifference(check,manifest,evidence) {
  const maintenance=check.maintenance?.find(r=>r.code)
  if (maintenance) return {stage:'maintenance',side:maintenance.side,version:manifest.versions[maintenance.side].commit,
    evidence,differences:[maintenance],actions:[]}
  const rows=check.coverage?.rows || []
  // 旧记录可能在创建目录时中断，版本仍可从该次运行的清单取得。
  const observations=check.results?.original && check.results.versions.map(({side,version=manifest.versions[side],results,code,reason})=>({
    side,version:version.commit,digest:hash(version.files),results,code,reason
  }))
  const version=check.coverage?.code ? undefined : check.results?.versions.find(v=>v.code)
  const failure=version?.results.find(r=>!r.pass)
  const issues=rows.filter(r=>r.issue)
  const affected=issues.flatMap(row=>(row.scenarios || []).filter(item=>item.issue))
  // 免审重放是独立观察，不应把首个已定位的差异换成另一个场景。
  const located=affected.filter(s=>s.linkChanged)
  const candidates=located.length ? located : affected
  const pendingCases=[...new Set(candidates.map(s=>s.case))]
  const specific=located[0] || affected.find(s=>s.case===check.results?.original?.case)
  const item=specific || (pendingCases.length===1 ? affected[0] : undefined)
  const row=item ? issues.find(r=>r.scenarios?.includes(item)) : issues[0]
  const original=check.historyBase ? manifest.coverage.base : manifest.coverage.old
  const rule=row?.before ?? (item && original.doc?.rules.find(r=>r.id===item.id))
  const order=check.evidence?.find(v=>v.status)
  const id=failure?.case || version?.current || order?.id || item?.case || (row?.before?.cases?.length===1 ? row.before.cases[0] : undefined)
  if (!id && pendingCases.length>1) {
    const files=[...new Set(affected.flatMap(s=>s.files))]
    return {stage:'coverage',side:'candidate',version:manifest.versions.candidate.commit,evidence,observations,
      files,pendingCases,rules:issues.map(r=>r.id),differences:[{files,pendingCases}],actions:[]}
  }
  const rules=rows.filter(r=>r.scenarios?.some(s=>s.case===id) || r.id===row?.id && !id).map(r=>r.id).filter(Boolean)
  const side=version?.side || row?.side || order?.side || 'candidate'
  return {stage:failure?.stage || (row?'coverage':'offline'),side,id,rules,evidence,observations,
    version:manifest.versions[side].commit,input:failure?.input || {case:id,...(manifest.inputs[id] || cases[id]),...item?.original,rule},
    differences:[failure || item || row || {reason:check.reason || check.evidence}],actions:failure?.actions || []}
}
function summarize(report,log,jobs) {
  report.completed=log.records
  const pending=log.pending()
  report.usage=usage(pending ? [...log.records,pending] : log.records)
  report.outcomes=jobs.map(job=>{
    const records=log.records.filter(r=>r.key===job.key)
    return {...job,stages:records.map(r=>r.stage),complete:finished(log,job),code:records.at(-1)?.code}
  })
  const modes=new Set(report.outcomes.map(job=>job.mode))
  report.mode=modes.size===1 ? report.outcomes[0].mode : 'mixed'
  report.remaining=report.outcomes.filter(job=>!job.complete).map(j=>j.key)
  report.latest=log.latest()
  report.unknown=pending?.key
  const manifest=load(join(report.dir,'manifest.json'))
  const first=log.records.find(r=>r.code===1)
  report.versions=Object.fromEntries(sides.map(side=>[side,{commit:manifest.versions[side].commit,digest:hash(manifest.versions[side].files)}]))
  if (first) {
    const input=manifest.inputs[first.id]
    report.first={stage:first.stage,side:first.side,id:first.id,rules:input.rules,input,differences:first.differences,actions:first.actions}
  }
  report.scope=manifest.local ? '本地替身' : report.mode==='offline' ? '仅离线' : report.mode
  report.next=report.code===2 ? '核实异常和最后记录，未知动作不重发' : report.code===1 ? '核查首个偏差和离线证据' : report.code===3 ? '由用户完成决定后按编号接续' : '所选范围结束，不自动认可'
  const pendingMajors=log.records.at(-1)?.pendingMajors
  if (report.code===3 && pendingMajors?.length) report.reason='质量评审等待人工决定 '+pendingMajors.join('、')
  report.unverified=report.remaining.map(key=>({key,reason:report.reason || report.next}))
  report.evidence=join(report.dir,'offline.json')
  if (existsSync(report.evidence)) {
    const check=load(report.evidence)
    if (check.code) {
      report.first=offlineDifference(check,manifest,report.evidence)
      if (!check.results?.original) report.unverified.push(...sides.map(side=>({side,reason:report.reason})))
    }
    report.unverified.push(...(check.results?.unverified || []))
  }
  report.wait=log.records.at(-1)?.wait
  report.history=report.from ? manifest.selected.filter(id=>!report.selected.includes(id)).map(id=>({id,runId:report.from})) : []
}
function checkManifest(root,dir,plan,selected,local,prior) {
  const temp = mkdtempSync(join(root,'compare-'))
  try {
    const current = freeze(temp,plan,selected,local)
    if (hash(prior)!==hash(current)) throw Error('版本、输入或选项变化，请重开 '+affected(prior,current).join(','))
    for (const side of sides) {
      verifySource(join(dir,'sources',side),prior.versions[side].files)
    }
    return prior
  } finally { rmSync(temp,{recursive:true,force:true}) }
}
export async function evaluate(options,local) {
  const report = { code:2,requests:0,completed:[],remaining:[],verified:false }
  let release,log,jobs=[]
  try {
    const root = directory(options.dir)
    if ([options.resume,options.reopen,options.report].filter(Boolean).length>1) throw Error('接续与重开不能同时使用')
    const runId = options.resume || options.report || randomUUID(), dir = join(root,runId)
    release = claim(root,runId)
    if (!options.resume && !options.report) mkdirSync(dir,{mode:0o700})
    if (realpathSync(dir)!==dir) throw Error('运行目录不符')
    if (options.reopen && !/^[a-f0-9-]{36}$/.test(options.reopen)) throw Error('重开编号无效')
    const prior = options.resume || options.reopen || options.report ? load(join(root,options.reopen || runId,'manifest.json')) : null
    const {plan,selected,jobs:all} = selection(options.report ? prior.plan : {...prior?.plan,...options})
    Object.assign(report,{runId,dir,selected,mode:plan.mode})
    let manifest
    if (options.report) {
      const scope = load(join(dir,'schedule.json'))
      jobs = all.filter(j=>scope.selected.includes(j.id))
      Object.assign(report,{selected:scope.selected,from:scope.from})
      log=journal(dir)
      const stop=join(dir,'before-stage.json')
      if (!log.records.length && !log.pending() && existsSync(stop)) {
        const result=load(stop)
        if (result.code!==2 || existsSync(join(dir,'offline.json'))) load(join(dir,'offline.json'))
        Object.assign(report,result)
        return report
      }
      const check=load(join(dir,'offline.json'))
      const last=log.records.at(-1)
      const complete=jobs.every(j=>finished(log,j))
      report.code=log.pending() ? 2 : check.code || last?.code || (plan.mode==='offline' || complete ? 0 : last ? 2 : 3)
      report.verified=!prior.local && plan.mode!=='offline' && complete && report.code===0
      report.reason='从完整阶段记录重建，未重新执行'
      return report
    }
    if (options.resume) manifest=checkManifest(root,dir,plan,selected,local,prior)
    else {
      manifest = freeze(dir,plan,selected,local)
      save(join(dir,'manifest.json'),manifest)
    }
    const schedule = join(dir,'schedule.json')
    const scope = options.resume ? load(schedule) : {selected:prior ? affected(prior,manifest) : selected,from:options.reopen}
    if (!options.resume) save(schedule,scope)
    jobs=all.filter(j=>scope.selected.includes(j.id))
    report.selected=scope.selected
    report.from=scope.from
    if (!local) console.log(JSON.stringify({runId,dir,...plan,selected:scope.selected,scope:options.authorize || '未授权'}))
    log = journal(dir)
    if (log.pending()) throw Error('动作结果未知，不重发')
    const checkPath = join(dir,'offline.json')
    let check
    if (options.resume && existsSync(checkPath)) check=load(checkPath)
    else {
      check = (local?.offline || (local ? ()=>({code:0}) : offline))(plan,manifest,dir)
      save(checkPath,check)
    }
    if (check.code) {report.code=check.code; report.reason=check.reason || (check.code===2 ? '离线工具异常，未验证' : '离线检查失败')}
    else if (plan.mode==='offline') {report.code=0; report.reason='仅离线通过，真实阶段未运行'}
    else if (options.resume && log.records.some(r=>r.code===1)) report.code=1
    else if (options.resume && jobs.every(j=>finished(log,j))) {
      for (const j of jobs) {
        const last=log.records.filter(r=>r.key===j.key).at(-1)
        if (hash(projectFiles(join(dir,j.key)))!==hash(last.files)) throw Error('原副本已变化')
      }
      report.code=0
      report.verified=!local
    }
    else if (!options.authorize?.trim()) {report.code=3;report.reason='等待本次真实模型授权'}
    else {
      save(join(dir,'authorization-'+randomUUID()+'.json'),{runId,scope:hash(manifest),source:options.authorize})
      report.code=await runJobs(report,manifest,log,jobs,local)
      report.verified=report.code===0 && !local && jobs.every(j=>finished(log,j))
    }
  } catch (error) { report.reason=error.message;report.code=2 }
  finally {
    try {
      if (log) {
        if (!options.report && !log.records.length && !log.pending()) {
          save(join(report.dir,'before-stage.json'),{code:report.code,reason:report.reason})
        }
        summarize(report,log,jobs)
        save(join(report.dir,'report.json'),report)
      }
    } catch (e) {
      report.code=2
      report.verified=false
      report.reason='汇总写入或读取失败 '+e.message
      report.next='核对最后完整记录 '+(report.latest || '暂无')
    }
    release?.()
  }
  return report
}
