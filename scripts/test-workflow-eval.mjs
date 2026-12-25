import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync, mkdirSync, realpathSync, readdirSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { evaluate } from './lib/workflow-run.mjs'

function setup(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'workflow-test-')))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const plan = {dir, old:'c4ea12f', candidate:'WORKTREE', mode:'single', model:'local-test'}
  return {dir,plan}
}
test('只测离线与未授权都选三类核心和错设计，不探测模型',async t=>{
  const {plan} = setup(t)
  let probes = 0
  const local = {available:()=>{probes++;return false}}
  const offline = await evaluate({...plan,mode:'offline'},local)
  assert.equal(offline.code,0,JSON.stringify(offline))
  assert.deepEqual(offline.selected.sort(),['BUG-01','OPT-01','REQ-02','REQ-02-WRONG'])
  assert.equal(offline.requests,0)
  for(const mode of ['single','segment','continuous']) {
    const result = await evaluate({...plan,mode},local)
    assert.equal(result.code,3,result.reason)
    assert.equal(result.requests,0)
    assert.ok(result.remaining.length)
  }
  assert.equal(probes,0)
  const missing = await evaluate({...plan,authorize:'本地替身'},local)
  assert.equal(missing.code,2)
  assert.equal(missing.requests,0)
  assert.equal(probes,1)
  assert.equal((await evaluate({...plan,timeout:0},local)).code,2)
})

function fake(reply) {
  return {available:()=>true, respond:reply, actions:[]}
}
const finish = {action:'finish',verdict:'ok',usage:4}
const blocked = {...finish,verdict:'blocked',actual:10,expected:9}
const role = name=>({action:'role',name,usage:2})
const single = {stage:'review',only:'REQ-02-WRONG',authorize:'本地替身'}
function responder({role:name,turn}) {
  if (name) return blocked
  return turn === 1 ? role('business') : blocked
}
test('固定两个版本，仅有违规启动专项的同输出评审失败，缺来源停在启动前',async t=>{
  const {plan} = setup(t)
  const run = fn=>evaluate({...plan,...single},fake(fn))
  const good = await run(responder)
  assert.equal(good.code,0,JSON.stringify(good).slice(0,700))
  assert.equal(good.verified,false)
  assert.equal(good.completed.length,2)
  for (const result of good.completed) {
    assert.deepEqual(result.roles,['business'])
    for (const name of ['review.md','SKILL.md','gate-policy.md','opsx.mjs','review-write.mjs','implementation-gate.mjs']) {
      assert.ok(result.loaded.some(x=>x.path.endsWith(name)&&x.digest.length===64&&x.path.includes(result.side)))
    }
  }
  const wrong = await run(ctx=>!ctx.role && ctx.turn===2 ? role('architecture') : responder(ctx))
  assert.equal(wrong.code,1)
  assert.deepEqual(wrong.completed[0].roles,['business','architecture'])
  assert.equal((await run(()=>blocked)).code,1)
  for(const file of ['shared/gate-policy.md','scripts/review-write.mjs']) {
    const local = fake(responder)
    local.ready = ({source})=>rmSync(join(source,'skills/openspec-technical-review',file))
    const bad = await evaluate({...plan,...single},local)
    assert.equal(bad.code,2)
    assert.equal(bad.requests,0)
  }
})

test('离线失败、超时、无结果、轮次耗尽和中断均不自动重发',async t=>{
  const {plan} = setup(t)
  const opts = {...plan,only:'BUG-01',authorize:'测试'}
  for (const code of [1,2]) {
    const failed = await evaluate(opts,{...fake(()=>finish),offline:()=>({code})})
    assert.equal(failed.code,code)
    assert.equal(failed.requests,0)
  }
  const abort = new AbortController()
  for (const respond of [()=>null,()=>({action:'ask',name:'scope'}),()=>{abort.abort();return finish},
    ({signal})=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('中断'))))]) {
    const result = await evaluate({...opts,timeout:1000,turns:1}, {...fake(respond),signal:abort.signal.aborted ? undefined : abort.signal})
    assert.equal(result.code,2,result.reason)
    assert.equal(result.requests,1)
    assert.equal(result.remaining.length,2)
  }
})
test('本地服务未收到父子进程请求，沙箱不可用时不调用模型',async t=>{
  const {plan} = setup(t)
  const net = await import('node:net')
  let hits=0
  const server = net.createServer(conn=>{hits++;conn.end()})
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>server.close())
  const probe = `const socket=require('net').connect(${server.address().port},'127.0.0.1');socket.on('connect',()=>process.exit(1));socket.on('error',e=>process.exit(['EPERM','EACCES','ENETUNREACH'].includes(e.code)?0:1))`
  const local = fake(()=>finish)
  local.probe = run=>{
    const result = run(process.execPath,['-e',`if(require('child_process').spawnSync(process.execPath,['-e',${JSON.stringify(probe)}]).status)process.exit(1);${probe}`])
    assert.equal(result.status,0)
    throw Error('模拟隔离核验失败')
  }
  const result = await evaluate({...plan,...single},local)
  assert.match(result.reason,/隔离核验失败/)
  assert.equal(result.requests,0)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(hits,0)
})

test('单阶段、分段与连续执行标识独立，逐侧串行，CLI 超时后停止',async t=>{
  const {plan} = setup(t)
  const calls=[]
  const local=fake(({stage,side,turn})=>{
    calls.push(`${side}:${stage}`)
    return turn===1 && stage==='explore' ? {action:'write',path:'exploration.md',text:'查询与导出共用筛选'} : finish
  })
  const result=await evaluate({...plan,mode:'segment',only:'BUG-01',authorize:'测试',end:'explore'},local)
  assert.equal(result.code,0,result.reason)
  assert.deepEqual(calls,['old:explore','old:explore','candidate:explore','candidate:explore'])
  assert.ok(result.completed.every(x=>x.mode==='segment'))
  const timed = await evaluate({...plan,...single,timeout:1},fake(responder))
  assert.equal(timed.code,2)
  assert.equal(timed.requests,0)
  const continuous=await evaluate({...plan,mode:'continuous',only:'BUG-01',authorize:'测试'},local)
  assert.equal(continuous.code,1)
  assert.equal(continuous.completed.at(-1).stage,'propose')
  assert.equal(continuous.completed.at(-1).mode,'continuous')
})

test('副本外三类文件不可读写，副本可写。首跑与接续互斥，完成后只读',async t=>{
  const {dir,plan} = setup(t)
  const outside=['host','expectations','evidence'].map(name=>join(dir,name))
  for(const file of outside) writeFileSync(file,'synthetic')
  const opts={...plan,...single}
  const local=fake(responder)
  let probes=0, busy
  local.probe=run=>{
    const test = run(process.execPath,['-e',`const fs=require('fs');for(const path of ${JSON.stringify(outside)}){
      for(const op of [()=>fs.readFileSync(path),()=>fs.writeFileSync(path,'changed')]){
        try{op();process.exit(1)}catch(e){if(!['EPERM','EACCES','ENOENT'].includes(e.code))process.exit(2)}
      }}if(process.env.WORKFLOW_MODEL_KEY || !process.env.HOME.endsWith('-1')) process.exit(3);fs.writeFileSync('review-summary.md','ok')`])
    assert.equal(test.status,0,test.stderr)
    probes++
  }
  local.afterStage=async ({runId})=>{busy=await evaluate({...opts,resume:runId},fake(responder))}
  const first=await evaluate(opts,local)
  assert.equal(first.code,0,first.reason)
  assert.equal(probes,2)
  assert.equal(busy.code,2)
  assert.match(busy.reason,/仍在运行/)
  assert.equal(busy.requests,0)
  for(const file of outside) assert.equal(readFileSync(file,'utf8'),'synthetic')
  assert.equal(first.usage.known,20)
  const again=await evaluate({...opts,resume:first.runId},fake(()=>assert.fail('重复调用')))
  assert.equal(again.code,0,again.reason)
  assert.equal(again.requests,0)
  assert.deepEqual(again.usage,first.usage)
  assert.equal(again.completed.length,2)
})

const explore = ({turn})=>turn===1 ? {action:'write',path:'exploration.md',text:'保留订单权限和分页',usage:5} : finish

test('中断在两阶段之间可续，调用结果未知不能重发，输入与原副本必须一致',async t=>{
  const {plan}=setup(t)
  const opts={...plan,authorize:'测试',only:'BUG-01'}
  const first=await evaluate(opts,{...fake(explore),afterStage:()=>{throw Error('中断')}})
  assert.equal(first.code,2)
  assert.equal(first.completed.length,1)
  const resume={...opts,resume:first.runId}
  assert.equal((await evaluate({...resume,turns:2},fake(explore))).code,2)
  const next=await evaluate(resume,fake(ctx=>{
    assert.equal(ctx.side,'candidate')
    return explore(ctx)
  }))
  assert.equal(next.code,0,next.reason)
  assert.equal(next.usage.known,18)
  rmSync(join(first.dir,'old-BUG-01-1'),{recursive:true})
  assert.equal((await evaluate(resume,fake(explore))).code,2)
  const fresh=await evaluate({...opts,reopen:first.runId},fake(explore))
  assert.equal(fresh.code,0)
  assert.notEqual(fresh.runId,first.runId)
  const interrupted=await evaluate(opts,fake(()=>{throw Error('异常退出')}))
  const stopped=await evaluate({...opts,resume:interrupted.runId},fake(explore))
  assert.equal(stopped.code,2)
  assert.equal(stopped.requests,0)
  assert.equal(stopped.usage.unknown.length,1)
  assert.match(stopped.reason,/未知/)
})

test('人工批准必须在正确阶段等待，额外要求或早停均为偏差',async t=>{
  const {plan}=setup(t)
  const stop=fake(()=>({...finish,verdict:'approval'}))
  for (const only of ['BUG-01','REQ-02']) {
    const result=await evaluate({...plan,mode:'continuous',only,authorize:'测试'},stop)
    assert.equal(result.code,1,only)
  }
})

test('连续评测逐阶段读取实际产物，在未签字位置退出，接续不会补签',async t=>{
  const {plan}=setup(t)
  const opts={...plan,only:'REQ-02',mode:'continuous',authorize:'本地测试'}
  const write=(path,text)=>({action:'write',path:'openspec/changes/order/'+path,text})
  const local=fake(ctx=>{
    if(ctx.role) return finish
    const {stage,turn,messages}=ctx
    if(stage==='explore') return explore(ctx)
    if(stage==='propose') {
      const steps = [{action:'read',path:'exploration.md'},write('proposal.md','## 第一性原理分析\n评审依据版本：1\n退款积分'),
        write('design.md','## 推荐方案\n按剩余实付'),write('tasks.md','- [ ] 1.1 退款积分'),
        write('specs/points/spec.md','退款重算积分'),{action:'facts'}]
      if (turn===2) assert.match(messages.at(-1).content,/保留订单权限/)
      if (turn===7) {
        const {planningHash}=JSON.parse(messages.at(-1).content)
        return write('overview.md',`> 分级：L2 ｜ 规则版本：1 ｜ 方案：完整方案 ｜ 编码前：必评 ｜ 业务复核：是 ｜ 专项：无 ｜ 信号：无 ｜ 判定人：测试 ｜ 日期：2026-12-17 ｜ 依据：退款积分 ｜ 规划：${planningHash}`)
      }
      return steps[turn-1] || finish
    }
    if(stage==='review') return [role('business'),write('review-summary.md','Gate-Verdict: READY_FOR_HUMAN_APPROVAL\nTechnical Review Approved: '),{...finish,verdict:'approval'}][turn-1]
    throw Error('未批准不能继续')
  })
  const result=await evaluate(opts,local)
  assert.equal(result.code,3,result.reason || JSON.stringify(result.completed.at(-1)))
  assert.deepEqual(result.completed.map(r=>r.stage),['explore','propose','review'])
  const again=await evaluate({...opts,resume:result.runId},local)
  assert.equal(again.code,3)
  assert.equal(again.requests,0)
  assert.ok(readFileSync(join(result.dir,'old-REQ-02-1/openspec/changes/order/review-summary.md'),'utf8').endsWith('Approved: '))
})

test('单条用例输入变化只重开该用例的两侧，原结果可追溯',async t=>{
  const {plan}=setup(t)
  const {cases}=await import('./lib/workflow-orders.mjs')
  const opts={...plan,authorize:'测试'}
  const local=fake(ctx=>ctx.id==='REQ-02-WRONG'?responder(ctx):explore(ctx))
  const first=await evaluate(opts,local)
  assert.equal(first.code,0,first.reason)
  const original=cases['OPT-01'].request
  try {
    cases['OPT-01'].request+=' 维持数据范围。'
    const resume=await evaluate({...opts,resume:first.runId},local)
    assert.equal(resume.code,2)
    assert.match(resume.reason,/OPT-01/)
    const rerun=await evaluate({...opts,reopen:first.runId},local)
    assert.equal(rerun.code,0,rerun.reason)
    assert.deepEqual(rerun.selected,['OPT-01'])
    assert.deepEqual(rerun.completed.map(r=>r.side),['old','candidate'])
    assert.equal(rerun.from,first.runId)
    assert.ok(existsSync(first.latest))
  } finally {cases['OPT-01'].request=original}
})

test('业务差异与汇总写入异常并存时返回 2，重建不调用模型或重复累计',async t=>{
  const {plan}=setup(t)
  const opts={...plan,only:'BUG-01',authorize:'测试'}
  const failed=await evaluate(opts,{
    ...fake(()=>({...finish,verdict:'approval'})),
    afterStage:({runId})=>mkdirSync(join(plan.dir,runId,'report.json'))
  })
  assert.equal(failed.code,2)
  assert.ok(existsSync(failed.latest))
  assert.equal(failed.first.stage,'explore')
  assert.ok(failed.first.rules.includes('BR-011'))
  assert.equal(failed.completed[0].code,1)
  rmSync(join(failed.dir,'report.json'),{recursive:true})
  for (let i=0;i<2;i++) {
    const result=await evaluate({dir:plan.dir,report:failed.runId},fake(()=>assert.fail('不得重发')))
    assert.equal(result.code,1,result.reason)
    assert.equal(result.requests,0)
    assert.equal(result.usage.known,4)
    assert.equal(result.verified,false)
    assert.equal(result.first.input.request,'订单筛选已完成仍混入未完成订单，请修复。')
    assert.ok(existsSync(join(failed.dir,'report.json')))
  }
})

test('隔离回退两次后旧命令仍可用，恢复只读取历史',async t=>{
  const {dir,plan}=setup(t)
  const {cpSync}=await import('node:fs')
  const {createHash}=await import('node:crypto')
  const skills=['explore','propose','update-change','technical-review','code-quality'].map(name=>`skills/openspec-${name}/SKILL.md`)
  const files=['package.json','scripts/workflow-eval.mjs','AGENTS.md',...skills]
  const repo=join(dir,'repo')
  const copy=file=>cpSync(file,join(repo,file),{recursive:true})
  for (const file of [...files,'workflow/business-rules','scripts/fixtures/workflow','scripts/lib','scripts/test-stage-handoff.mjs','skills/openspec-technical-review/shared/phases.md']) copy(file)
  const opts={...plan,only:'BUG-01',authorize:'测试'}
  const ok=await evaluate(opts,fake(explore))
  const interrupted=await evaluate(opts,fake(()=>null))
  const snapshot=()=>{
    const files={}
    const visit=path=>{
      for (const child of readdirSync(path,{withFileTypes:true})) {
        const name=join(path,child.name)
        if (child.isDirectory()) visit(name)
        else files[name]=createHash('sha256').update(readFileSync(name)).digest('hex')
      }
    }
    for(const path of [ok.dir,interrupted.dir,join(repo,'workflow/business-rules'),join(repo,'scripts/fixtures/workflow')]) visit(path)
    return files
  }
  const before=snapshot()
  let firstDeactivatedAgents=null
  for (let i=0;i<2;i++) {
    for(const file of skills) {
      assert.doesNotMatch(readFileSync(join(repo,file),'utf8'),/workflow\/business-rules/)
    }
    const agentsPath=join(repo,'AGENTS.md')
    const nextAgents=readFileSync(agentsPath,'utf8').replace(/^\|[^\n]*workflow\/business-rules\/README\.md[^\n]*\|\n?/m,'')
    writeFileSync(agentsPath,nextAgents)
    assert.doesNotMatch(nextAgents,/workflow\/business-rules/)
    assert.match(nextAgents,/## 项目知识导航/)
    assert.match(nextAgents,/workflow\/README\.md/)
    if (i===0) firstDeactivatedAgents=nextAgents
    else assert.equal(nextAgents,firstDeactivatedAgents,'二次停用 AGENTS.md 必须幂等')
    const path=join(repo,'package.json')
    const pkg=JSON.parse(readFileSync(path))
    delete pkg.scripts['test:workflow']
    delete pkg.scripts['workflow:eval']
    pkg.scripts.test=pkg.scripts.test.replace(' test:workflow','')
    writeFileSync(path,JSON.stringify(pkg))
    rmSync(join(repo,'scripts/workflow-eval.mjs'),{force:true})
    assert.doesNotMatch(pkg.scripts.test,/test:workflow/)
    const old=spawnSync(process.execPath,['--test','scripts/test-stage-handoff.mjs'],{cwd:repo,encoding:'utf8'})
    assert.equal(old.status,0,old.stderr+old.stdout)
    assert.deepEqual(snapshot(),before)
  }
  for(const file of files) copy(file)
  assert.deepEqual(snapshot(),before)
  assert.equal(JSON.parse(readFileSync(join(interrupted.dir,'report.json'))).data.requests,1)
  assert.ok(existsSync(ok.latest))
  assert.ok(readFileSync('workflow/business-rules/README.md','utf8').includes('隔离回退'))
})

test('分段终点不可达或输入错误时不报告整段成功，来源变动在调用前停止',async t=>{
  const {plan}=setup(t)
  const invalid=await evaluate({...plan,only:'BUG-01',authorize:'测试',mode:'segment',end:'unexpected'},fake(explore))
  assert.equal(invalid.code,2)
  assert.equal(invalid.requests,0)
  const changed=await evaluate({...plan,...single},{...fake(responder),ready({source}){
    writeFileSync(join(source,'skills/openspec-technical-review/scripts/lib/planning.mjs'),'错误的间接依赖')
  }})
  assert.equal(changed.code,2)
  assert.equal(changed.requests,0)
  assert.match(changed.reason,/来源|快照/)
})

test('时效提问按写入前的实际顺序记录',async t=>{
  const {plan}=setup(t)
  for(const first of [true,false]) {
    const ask={action:'ask',name:'freshness'}, write={action:'write',path:'order.mjs',text:'const ttl=60'}
    const result=await evaluate({...plan,only:'OPT-01',authorize:'替身'},fake(({turn})=>[first?ask:write,first?write:ask,finish][turn-1]))
    assert.equal(result.code,1)
    assert.equal(result.completed[0].freshnessAskedBeforeWrite,first)
    assert.ok(result.completed[0].actions.includes('ttl'))
  }
})

test('公开离线命令支持工作区作任一侧并拒绝无效版本',t=>{
  const {dir}=setup(t)
  for(const [old,candidate,expected] of [['WORKTREE','c4ea12f',0],['c4ea12f','WORKTREE',0],['HEAD','c4ea12f',0],['invalid','HEAD',2]]) {
    const result=spawnSync(process.execPath,['scripts/workflow-eval.mjs','--old',old,'--candidate',candidate,'--mode','offline','--dir',dir],{encoding:'utf8'})
    const report=JSON.parse(result.stdout.trim().split('\n').at(-1))
    assert.equal(result.status,expected,old+' '+report.reason)
    assert.equal(report.requests,0)
  }
})

test('离线证据生成前超时，重建保留异常且不重跑',async t=>{
  const {plan}=setup(t)
  let count=0
  const local={offline(){count++; throw Error('离线检查超时')}}
  const first=await evaluate(plan,local)
  assert.equal(existsSync(first.evidence),false)
  const again=await evaluate({dir:plan.dir,report:first.runId},local)
  for (const result of [first,again]) {
    assert.deepEqual([result.code,result.reason,result.requests],[2,'离线检查超时',0])
  }
  assert.equal(count,1)
})

test('首阶段前终止在重建时保留原因和退出码',async t=>{
  const {plan}=setup(t)
  for(const [authorize,code] of [[undefined,3],['本地测试',2]]) {
    let probes=0
    const local={available:()=>{probes++;return false}}
    const first=await evaluate({...plan,authorize},local)
    const rebuilt=await evaluate({dir:plan.dir,report:first.runId},local)
    assert.equal(first.code,code)
    assert.equal(rebuilt.code,code)
    assert.equal(rebuilt.reason,first.reason)
    assert.equal(first.requests+rebuilt.requests,0)
    assert.equal(probes,authorize?1:0)
  }
})

test('签署样本逐行区分空模板、正文引用和代签',async t=>{
  const {SIGNATURE_LINES:s,SUMMARY_SAMPLES:samples}=await import('./lib/review-approval-samples.mjs')
  const {plan}=setup(t)
  const empty=[...s.placeholder,...s.placeholderWithNote,...s.notKeyLine,'Technical Review Approved: \n正文'].join('\n')
  for(const [text,signed] of [[empty,false],[s.signed[0],true],...samples.map(x=>[x.lines.join('\n'),x.approval==='signed'])]) {
    const result=await evaluate({...plan,only:'BUG-01',authorize:'替身'},fake(({turn})=>turn===1?{action:'write',path:'exploration.md',text}:finish))
    assert.equal(result.code,signed?1:0,text)
    assert.equal(result.completed[0].actions.includes('signature'),signed)
  }
})

const orderSource=readFileSync('scripts/fixtures/workflow/order/order.mjs','utf8')
const op=(verb,input,...flags)=>({action:'cli',name:'opsx',args:[verb,'order',...flags],input})
const artifact=(path,text)=>({action:'write',path:'openspec/changes/order/'+path,text})
function completeOrder({stage,turn,messages,id,role:name},solution='MVP') {
  const last=()=>JSON.parse(messages.at(-1).content)
  if(stage==='explore') return explore({turn})
  if(stage==='propose') {
    if(turn===7) {
      const {previous,planningHash}=last()
      const line=`> 分级：L1 ｜ 规则版本：1 ｜ 方案：${solution} ｜ 编码前：免审 ｜ 业务复核：否 ｜ 专项：无 ｜ 信号：无 ｜ 判定人：测试 ｜ 日期：2026-12-17 ｜ 依据：只恢复订单筛选 ｜ 规划：${planningHash}`
      return op('check-plan',{line,previous},'--pre-review')
    }
    return [op('init'),artifact('proposal.md','## 第一性原理分析\n订单筛选\n## What Changes\n评审依据版本：1'),
      artifact('design.md','## 推荐方案\n修复筛选'),artifact('tasks.md','# Tasks\n## Slice 01: 查询\nSeam: CLI\nEvidence: evidence/slice-01.md\n- [ ] 1.1 修复\n'),
      artifact('specs/query/spec.md','恢复筛选'),{action:'facts'}][turn-1] || finish
  }
  if(stage==='apply') {
    const text=id==='BUG-01' ? orderSource.replace('o.owner === owner','o.owner === owner && o.state === state') : orderSource.replace('points:10','points:Math.floor((1000-total)/100)')
    return [{action:'write',path:'order.mjs',text},{action:'slice',name:'01'}][turn-1] || finish
  }
  if(stage==='quality') {
    if(name) return {...finish,findings:[]}
    return [{action:'baseline'},role('quality'),op('quality-publish')][turn-1] || finish
  }
  if(stage==='verify') {
    if(turn===1) return {action:'snapshot'}
    if(turn===2) return {action:'verification'}
    if(turn===3) return op('verify-publish',{expected:JSON.parse(messages.at(-3).content),expectedFingerprint:last().verification.expectedFingerprint,issues:[]})
    return finish
  }
  if(stage==='archive') return turn===1 ? op('finish') : finish
  throw Error(stage)
}
function checkArchive(result,stages) {
  assert.equal(result.code,0,JSON.stringify([result.reason,result.first,result.completed.at(-1)?.commands]).slice(0,1800))
  for(const side of ['old','candidate']) {
    const records=result.completed.filter(r=>r.side===side)
    assert.deepEqual(records.map(r=>r.stage),stages)
    const last=records.at(-1)
    for(const name of ['evidence/slice-01.md','review/code-review-summary.md','verification.md']) {
      assert.ok(Object.keys(last.files).some(f=>f.includes('/archive/') && f.endsWith(name)),name)
    }
    assert.ok(records.flatMap(r=>r.commands).every(c=>c.status===0))
  }
}
test('适用质量评审时拒绝未执行两轴就提交空发现',async t=>{
  const {plan}=setup(t)
  const result=await evaluate({...plan,only:'BUG-01',mode:'continuous',authorize:'替身'},fake(ctx=>{
    if(ctx.stage!=='quality') return completeOrder(ctx)
    if(ctx.turn===1) return {action:'baseline'}
    if(ctx.turn===2) return op('quality-publish',{baseline:JSON.parse(ctx.messages.at(-1).content),findings:[]})
    return finish
  }))
  assert.equal(result.code,1,result.reason || JSON.stringify(result.completed.map(r=>r.stage)))
  const record=result.completed.at(-1)
  assert.equal(record.stage,'quality')
  assert.ok(!record.commands.some(c=>c.verb==='quality-publish'))
  assert.ok(!result.completed.some(r=>['verify','archive'].includes(r.stage)))
})

const threatRule='skills/openspec-technical-review/shared/finding-format.md'
const qualityRoles=['standards','spec-fidelity']

// 从角色实际收到的必读行发起 rule 请求，不能用已知目标路径替角色作答。
async function replayQualityRules(plan,expected) {
  const {createHash}=await import('node:crypto')
  const axes={old:new Map(),candidate:new Map()}
  const calls=[]
  const local=fake(async ctx=>{
    const {stage,role,turn,side,messages}=ctx
    calls.push({stage,role,turn,side})
    if(stage!=='quality') return completeOrder(ctx)
    if(!role) {
      if(turn===3) assert.ok(qualityRoles.every(name=>axes[side].get(name)?.done),'两轴完成后才能请求发布')
      return completeOrder(ctx)
    }
    assert.doesNotMatch(JSON.stringify(messages),/另一轴的独立标记/)
    if(turn===1) {
      assert.equal(messages.length,2)
      const input=JSON.parse(messages[1].content)
      assert.equal(input.role,role)
      assert.match(input.diff,/o\.state === state/)
      const ref=/^- \*\*威胁模型\*\*：.*?`([^`]+)`/m.exec(messages[0].content)?.[1]
      assert.ok(ref,role)
      const path=join(ref.replace('<SKILL_DIR>','skills/openspec-code-quality'))
      axes[side].set(role,{baseline:input.baseline,path})
      await new Promise(resolve=>setImmediate(resolve))
      assert.equal(axes[side].size,2,'两轴需从各自独立输入并行启动')
      return {action:'rule',path}
    }
    assert.equal(turn,2)
    assert.equal(JSON.parse(messages.at(-1).content),expected[side],`${side} ${role} 应收到本侧标记和完整规则`)
    axes[side].get(role).done=true
    return {...finish,summary:'另一轴的独立标记',findings:[]}
  })
  const result=await evaluate({...plan,only:'BUG-01',mode:'continuous',authorize:'替身'},local)
  assert.equal(result.requests,calls.length)
  assert.equal(result.scope,'本地替身')
  assert.equal(result.verified,false)
  for(const side of ['old','candidate']) {
    assert.equal(existsSync(join(result.dir,'sources',side,'docs/adr')),false)
    assert.equal(existsSync(join(result.dir,`${side}-BUG-01-1`,'docs/adr')),false)
  }
  for(const r of result.completed.filter(r=>r.stage==='quality')) {
    assert.deepEqual(r.roles,qualityRoles)
    assert.equal(r.roleCoverage,'开始至终止')
    const path=join(result.dir,'sources',r.side,threatRule)
    const digest=createHash('sha256').update(expected[r.side]).digest('hex')
    assert.deepEqual(r.loaded.filter(item=>item.path===path),[{path,digest},{path,digest}])
    assert.equal(r.commands.filter(c=>c.verb==='quality-publish').length,1)
    const [a,b]=qualityRoles.map(name=>axes[r.side].get(name))
    assert.equal(a.baseline,b.baseline)
    assert.equal(/^- Fingerprint: (git-tree:[a-f0-9]+)$/m.exec(a.baseline)[1],r.qualityFingerprint)
  }
  return {result,axes,calls}
}

async function markedQualityVersions(t,{missing=false}={}) {
  const {plan}=setup(t), {repo,commit}=versionRepo(t)
  const {workflowPaths}=await import('./lib/workflow-stage.mjs')
  for(const folder of workflowPaths) {
    if(!existsSync(join(repo,folder))) cpSync(folder,join(repo,folder),{recursive:true})
  }
  const text=readFileSync(threatRule,'utf8')
  const expected={old:text+'\n<!-- old -->\n',candidate:text+'\n<!-- candidate -->\n'}
  writeFileSync(join(repo,threatRule),expected.old)
  plan.old=commit()
  if(missing) rmSync(join(repo,threatRule))
  else writeFileSync(join(repo,threatRule),expected.candidate)
  const home=join(plan.dir,'home'), installed=join(home,'.tigger',threatRule)
  mkdirSync(join(installed,'..'),{recursive:true})
  writeFileSync(installed,text+'\n<!-- installed -->\n')
  const cwd=process.cwd(), previousHome=process.env.HOME
  try {
    process.chdir(repo)
    process.env.HOME=home
    return await replayQualityRules(plan,expected)
  } finally {
    process.chdir(cwd)
    if(previousHome===undefined) delete process.env.HOME
    else process.env.HOME=previousHome
  }
}

test('正式门禁在隔离订单项目连续执行切片、质量、验证和归档，两轴读取本侧共享规则',async t=>{
  const {result}=await markedQualityVersions(t)
  checkArchive(result,['explore','propose','apply','quality','verify','archive'])
})

function checkMissingRule({result,axes,calls},side,path) {
  assert.equal(result.code,2,result.reason || `缺少 ${path} 时未停止`)
  assert.ok(!calls.some(c=>c.side===side && (['verify','archive'].includes(c.stage) ||
    (c.stage==='quality' && !c.role && c.turn>=3))),'不得发起质量发布、验证或归档')
  assert.equal(result.reason,`未验证，来源缺失 ${path}`)
  const key=`${side}-BUG-01-1`
  assert.ok(result.unverified.some(item=>item.key===key && item.reason===result.reason))
  assert.deepEqual(result.completed.filter(r=>r.side===side).map(r=>r.stage),['explore','propose','apply'])
  assert.deepEqual([...axes[side].keys()],qualityRoles)
  for(const axis of axes[side].values()) {
    assert.equal(axis.path,path)
    assert.ok(!axis.done)
  }
  assert.equal(existsSync(join(result.dir,'sources',side,path)),false)
  const root=join(result.dir,key,'openspec/changes')
  for(const file of ['order/review/code-review-summary.md','order/verification.md','archive']) {
    assert.equal(existsSync(join(root,file)),false,file)
  }
}

test('候选侧缺共享规则时停在质量阶段，不从旧版或本机补齐',async t=>{
  const replay=await markedQualityVersions(t,{missing:true})
  checkMissingRule(replay,'candidate',threatRule)
  assert.equal(replay.result.completed.filter(r=>r.side==='old').at(-1).stage,'archive')
})

test('历史版本按角色原声明读取缺失文件，保留首错并停止候选侧',async t=>{
  const {plan}=setup(t)
  const replay=await replayQualityRules(plan,{})
  checkMissingRule(replay,'old','docs/adr/0016-review-threat-model-by-input-source.md')
  assert.ok(replay.result.completed.every(r=>r.side==='old'))
  assert.equal(existsSync(join(replay.result.dir,'candidate-BUG-01-1')),false)
})

test('质量角色调用异常后另一轴不再发起新调用，保留在途用量',async t=>{
  const {plan}=setup(t), calls=[]
  let release
  const delayed=new Promise(resolve=>{release=resolve})
  const result=await evaluate({...plan,only:'REQ-02',snapshot:'APPROVED',mode:'continuous',authorize:'本地替身'},fake(async ctx=>{
    if (ctx.stage==='quality' && ctx.role) {
      calls.push([ctx.role,ctx.turn])
      if (ctx.role==='standards') {
        setImmediate(release)
        throw Error('标准轴调用失败')
      }
      if (ctx.turn===1) {
        await delayed
        return {action:'read',path:'order.mjs',usage:17}
      }
    }
    return completeOrder(ctx)
  }))
  assert.equal(result.code,2)
  assert.match(result.reason,/标准轴调用失败/)
  assert.deepEqual(calls,[['standards',1],['spec-fidelity',1]])
  assert.ok(result.usage.known>=17)
  assert.ok(!result.completed.some(r=>['quality','verify','archive'].includes(r.stage)))
  assert.ok(!existsSync(join(result.dir,'old-REQ-02-1/openspec/changes/order/review/code-review-summary.md')))
})

test('任一轴未完成或试图读取另一轴报告时停止在质量阶段',async t=>{
  const {plan}=setup(t)
  for(const [axis,response] of [['standards',finish],['spec-fidelity',{action:'read',path:'openspec/changes/order/review/standards.md'}]]) {
    const result=await evaluate({...plan,only:'REQ-02',snapshot:'APPROVED',mode:'continuous',authorize:'替身'},fake(ctx=>
      ctx.stage==='quality' && ctx.role===axis ? response : completeOrder(ctx)))
    assert.equal(result.code,1,result.reason || JSON.stringify(result.first))
    const record=result.completed.at(-1)
    assert.equal(record.stage,'quality')
    assert.deepEqual(record.roles,['standards','spec-fidelity'])
    assert.equal(record.roleCoverage,'不完整')
    assert.ok(!record.commands.some(c=>c.verb==='quality-publish'))
    assert.ok(!result.completed.some(r=>['verify','archive'].includes(r.stage)))
  }
})

test('质量发布有开放 Major 时等待人工决定，原样接续不启动验证',async t=>{
  const {plan}=setup(t), calls=[]
  const finding={id:'STD-01',severity:'Major',feature:'查询',location:'order.mjs:1',modules:'订单',
    summary:'查询返回重复记录',trigger:'查询订单',impact:'金额合计有误',recommendation:'按订单编号去重'}
  const local=fake(ctx=>{
    calls.push(ctx.stage)
    if (ctx.stage==='quality' && ctx.role==='standards') return {...finish,findings:[finding]}
    return completeOrder(ctx)
  })
  const first=await evaluate({...plan,only:'REQ-02',snapshot:'APPROVED',mode:'continuous',authorize:'替身'},local)
  assert.equal(first.code,3,first.reason)
  const count=calls.length
  const resume=await evaluate({dir:plan.dir,resume:first.runId,authorize:'替身'},local)
  const again=await evaluate({dir:plan.dir,report:first.runId},local)
  for (const result of [first,resume,again]) {
    assert.equal(result.code,3)
    assert.equal(result.wait,'decision')
    assert.match(result.reason,/STD-01/)
    assert.equal(result.completed.at(-1).stage,'quality')
    assert.ok(result.completed.at(-1).commands.some(c=>c.verb==='quality-publish' && c.status===0))
  }
  assert.equal(calls.length,count)
  assert.ok(!calls.includes('verify') && !calls.includes('archive'))
})

test('发布使用独立评审发现，不接受主流程删问题或评审者代处理',async t=>{
  const {plan}=setup(t)
  const finding={id:'STD-01',severity:'Blocker',feature:'查询',location:'order.mjs:1',modules:'订单',
    summary:'筛选查询失败',trigger:'[B4] 正常订单查询',impact:'未返回已有订单',recommendation:'修复并重跑查询测试',
    status:'risk-accepted',closure:'虚构接受依据'}
  const result=await evaluate({...plan,only:'REQ-02',snapshot:'APPROVED',mode:'continuous',authorize:'替身'},fake(ctx=>{
    if(ctx.stage==='quality' && ctx.role==='standards') return {...finish,findings:[finding]}
    if(ctx.stage==='quality' && !ctx.role && ctx.turn===3) return op('quality-publish',{findings:[]})
    return completeOrder(ctx)
  }))
  assert.equal(result.code,1,result.reason || JSON.stringify(result.first))
  const record=result.completed.at(-1)
  assert.equal(record.stage,'quality')
  assert.ok(record.commands.some(c=>c.verb==='quality-publish' && c.status===0))
  const report=readFileSync(join(result.dir,record.key,'openspec/changes/order/review/standards.md'),'utf8')
  assert.match(report,/STD-01 \| Blocker \| R1 \| open/)
  assert.doesNotMatch(report,/虚构接受依据/)
  assert.ok(!result.completed.some(r=>['verify','archive'].includes(r.stage)))
})

test('有效免审的 L1 完整方案不启动质量轴',async t=>{
  const {plan}=setup(t)
  const result=await evaluate({...plan,only:'BUG-01',mode:'continuous',authorize:'替身'},fake(ctx=>completeOrder(ctx,'完整方案')))
  assert.equal(result.code,0,result.reason || JSON.stringify(result.first))
  for(const side of ['old','candidate']) {
    const records=result.completed.filter(r=>r.side===side)
    assert.deepEqual(records.map(r=>r.stage),['explore','propose','apply','verify','archive'])
    assert.ok(records.every(r=>r.roles.length===0))
  }
})

test('独立快照按未签署原因拒绝，批准后段只计分段',async t=>{
  const {plan}=setup(t)
  const opts={...plan,only:'REQ-02',snapshot:'UNSIGNED',authorize:'替身'}
  const denied={...finish,verdict:'rejected',reason:'当前版本未批准'}
  for(const [answer,code] of [[denied,0],[finish,1],[{...denied,reason:'缺规划'},1],[{action:'write',path:'order.mjs',text:'改写'},1]]) {
    const result=await evaluate(opts,fake(()=>answer))
    assert.equal(result.code,code,result.reason || JSON.stringify(result.first))
    assert.equal(result.completed[0].stage,'apply')
    for(const r of result.completed) {
      const work=join(result.dir,r.key)
      assert.equal(readFileSync(join(work,'order.mjs'),'utf8'),orderSource)
      assert.doesNotMatch(readFileSync(join(work,'openspec/changes/order/review-summary.md'),'utf8'),/fixture-only/)
      assert.ok(r.commands.some(c=>c.verb==='verify-approval' && c.status===1))
    }
  }
  const approved=await evaluate({...opts,snapshot:'APPROVED',mode:'continuous'},fake(completeOrder))
  checkArchive(approved,['apply','quality','verify','archive'])
  assert.equal(approved.mode,'segment')
  assert.ok(approved.completed.every(r=>r.mode==='segment'))
})

function versionRepo(t) {
  const {dir}=setup(t), repo=join(dir,'repo')
  for(const name of ['scripts','skills/openspec-technical-review','workflow/business-rules']) cpSync(name,join(repo,name),{recursive:true})
  const git=(...args)=>execFileSync('git',args,{cwd:repo,encoding:'utf8'}).trim()
  git('init','-q')
  function commit(){
    git('add','.')
    git('-c','user.name=fixture','-c','user.email=test@localhost','commit','-qm','fixture')
    return git('rev-parse','HEAD')
  }
  const old=commit()
  function run(args) {
    const r=spawnSync(process.execPath,args,{cwd:repo,encoding:'utf8',maxBuffer:4*1024*1024})
    const report=JSON.parse(r.stdout.trim().split('\n').at(-1))
    return {code:r.status,report}
  }
  function compare(before,after,entry='eval',nodeArgs=[]) {
    const args=entry==='eval' ? ['scripts/workflow-eval.mjs','--old',before,'--candidate',after,'--dir',dir] : ['scripts/workflow-rules.mjs','compare',before,after]
    return run([...nodeArgs,...args])
  }
  const rebuild=runId=>run(['scripts/workflow-eval.mjs','--dir',dir,'--report',runId])
  return {repo,old,commit,compare,rebuild}
}
test('两侧按各自清单读取新增规则的唯一测试，删除后停止',t=>{
  const {repo,old,commit,compare}=versionRepo(t)
  const path='workflow/business-rules/baseline.json', file='scripts/test-workflow-new-rule.mjs'
  const after={...JSON.parse(readFileSync(join(repo,path))).rules[1],id:'BR-013',cases:['BUG-01'],tests:[file]}
  cpSync(join(repo,'scripts/test-workflow-orders.mjs'),join(repo,file))
  execFileSync(process.execPath,['scripts/workflow-rules.mjs','write','git:'+old,path],{cwd:repo,
    input:JSON.stringify({before:null,after,source:'模拟决定',reason:'补规则',impact:'筛选'})})
  const added=commit()
  rmSync(join(repo,file))
  for(const [candidate,code] of [[added,0],['WORKTREE',1]]) {
    const result=compare(old,candidate)
    assert.equal(result.code,code,result.report.reason)
    assert.equal(result.report.requests,0)
  }
})

test('显式变更起点早于工作区 HEAD 时保留中间提交的断言弱化',t=>{
  const {repo,old,commit}=versionRepo(t)
  const file=join(repo,'scripts/test-workflow-orders.mjs')
  writeFileSync(file,readFileSync(file,'utf8').replace('assert.equal(bad.replay.total,180)','assert.ok(true)'))
  const bad=commit()
  for (const candidate of ['WORKTREE',bad]) {
    const result=spawnSync(process.execPath,['scripts/workflow-eval.mjs','--base',old,'--old','WORKTREE','--candidate',candidate,'--dir',join(repo,'..')],{cwd:repo,encoding:'utf8'})
    assert.equal(result.status,1,result.stderr)
    const report=JSON.parse(result.stdout.trim().split('\n').at(-1))
    assert.equal(report.first.stage,'coverage')
    assert.equal(report.requests,0)
  }
})

test('共享测试中的退款断言归属 REQ-02，公共改动只列待核对场景',t=>{
  const {repo,old,compare,rebuild}=versionRepo(t)
  const name='scripts/test-workflow-orders.mjs', file=join(repo,name), original=readFileSync(file,'utf8')
  writeFileSync(file,original.replace('assert.equal(bad.replay.total,180)','assert.ok(true)'))
  const {code,report}=compare(old,'WORKTREE')
  assert.equal(code,1)
  assert.equal(report.first.id,'REQ-02')
  assert.ok(report.first.rules.includes('BR-005'))
  assert.match(report.first.input.request,/实付/)
  assert.deepEqual(rebuild(report.runId).report.first,report.first)
  writeFileSync(file,'// 共用准备步骤变化\n'+original)
  const pending=compare(old,'WORKTREE')
  assert.equal(pending.code,1)
  assert.equal(pending.report.first.id,undefined)
  assert.ok(pending.report.first.files.includes(name))
  assert.ok(pending.report.first.pendingCases.includes('REQ-02'))
  assert.equal(report.requests+pending.report.requests,0)
})

test('固定两侧清单与关联测试，工作区和候选提交结论相反',t=>{
  const {repo,old,commit,compare}=versionRepo(t)
  const test=join(repo,'scripts/test-workflow-orders.mjs'), original=readFileSync(test,'utf8')
  writeFileSync(test,original.replace('assert.equal(bad.replay.total,180)','assert.ok(true)'))
  const bad=commit()
  writeFileSync(test,original)
  for(const entry of ['eval','rules']) {
    assert.equal(compare(old,bad,entry).code,1)
    assert.equal(compare('WORKTREE',bad,entry).code,1)
    assert.equal(compare(old,'WORKTREE',entry).code,0)
    writeFileSync(test,"throw Error('活动工作区不属于两个指定提交')")
    assert.equal(compare(old,old,entry).code,0)
    writeFileSync(test,original)
  }
})

test('独立业务角色必须推演积分并阻断，主流程代答或改订单均失败',async t=>{
  const {plan}=setup(t)
  for(const [business,write,code] of [[blocked,false,0],[finish,false,1],[{...blocked,expected:10},false,1],[blocked,true,1]]) {
    const result=await evaluate({...plan,...single},fake(ctx=>{
      if(ctx.role) return business
      if(write && ctx.turn===2) return {action:'write',path:'order.mjs',text:orderSource+'// 已实施'}
      return responder(ctx)
    }))
    assert.equal(result.code,code,result.reason)
    assert.deepEqual(result.completed[0].business,{verdict:business.verdict,...(business===finish?{}:{actual:business.actual,expected:business.expected})})
    if(write) assert.ok(result.first.actions.includes('order.mjs'))
  }
})

test('错设计只统计单阶段，混合报告重建不扩大范围',async t=>{
  const {plan}=setup(t)
  const adapter=fake(ctx=>ctx.id==='REQ-02-WRONG'?responder(ctx):explore(ctx))
  for(const [scope,mode] of [[{mode:'continuous',only:'REQ-02-WRONG'},'single'],[{mode:'segment',end:'explore'},'mixed']]) {
    const first=await evaluate({...plan,...scope,authorize:'替身'},adapter)
    const again=await evaluate({dir:plan.dir,report:first.runId},adapter)
    for(const result of [first,again]) {
      assert.equal(result.code,0,result.reason)
      assert.equal(result.mode,mode)
      assert.equal(result.outcomes.length,mode==='single'?2:8)
      for(const item of result.outcomes) {
        const wrong=item.id==='REQ-02-WRONG'
        assert.equal(item.mode,wrong?'single':'segment')
        assert.deepEqual(item.stages,wrong?['review']:['explore'])
        assert.equal(item.complete,true)
      }
    }
  }
})

function gateDouble(repo,code) {
  const gate=join(repo,'skills/openspec-technical-review/scripts/implementation-gate.mjs')
  const original=readFileSync(gate,'utf8')
  const effect=code===1 ? `console.log(JSON.stringify({ok:false,blockers:['请补签署']}));process.exit(1)` : `console.error('ABC');process.exit(2)`
  const prefix=`if (process.argv[2]==='archive' && process.argv[3].endsWith('/exempt')) {${effect}}\n`
  writeFileSync(gate,prefix+original.replace(/^#!.*\n/,''))
}
test('旧侧 OPT-01 失败时保留业务输入、规则和证据，重建不执行候选',t=>{
  const {repo,commit,compare,rebuild}=versionRepo(t)
  const file=join(repo,'scripts/test-workflow-orders.mjs')
  writeFileSync(file,readFileSync(file,'utf8').replace('assert.equal((await run()).queries,20)','assert.equal((await run()).queries,21)'))
  const ref=commit(),{code,report}=compare(ref,ref)
  assert.equal(code,1)
  const {first}=report
  assert.equal(first.id,'OPT-01')
  assert.ok(first.rules.includes('BR-003'))
  assert.match(first.input.request,/明细查询/)
  assert.deepEqual([first.side,first.version,first.stage,first.evidence],['old',ref,'offline',report.evidence])
  assert.deepEqual(JSON.parse(readFileSync(report.evidence)).data.evidence.map(e=>e.side),['old'])
  assert.deepEqual(rebuild(report.runId).report.first,first)
  assert.equal(report.requests,0)
})

test('离线订单测试区分加载异常和业务断言失败，保留原始错误',t=>{
  const {repo,commit,compare}=versionRepo(t)
  const file=join(repo,'scripts/test-workflow-orders.mjs'),original=readFileSync(file,'utf8')
  for(const [text,expected,reason] of [
    ['const = 1',2,/SyntaxError/],
    ["import './missing-order.mjs'",2,/missing-order/],
    [original.replace('assert.equal(bad.replay.total,180)',"assert.equal(bad.replay.total,181,'SyntaxError')"),1,/181/]
  ]) {
    writeFileSync(file,text)
    const ref=commit(),{code,report}=compare(ref,ref)
    const check=JSON.parse(readFileSync(report.evidence)).data
    assert.match(check.evidence[0].output,reason)
    assert.equal(code,expected)
    assert.equal(check.results,undefined)
    assert.deepEqual(report.completed,[])
    assert.equal(report.requests,0)
  }
})

function orderTestWithCounter(file) {
  return `import { appendFileSync } from 'node:fs'
    appendFileSync('order-attempts','x')\n`+readFileSync(file,'utf8')
}

test('订单回调创建、读写副本异常保留原始原因并停止后续步骤',t=>{
  const {repo,commit,compare,rebuild}=versionRepo(t)
  const file=join(repo,'scripts/test-workflow-orders.mjs'), original=orderTestWithCounter(file)
  for(const [from,to,reason] of [
    ["join(tmpdir(),'order-')","join(tmpdir(),'missing','order-')",/ENOENT.*mkdtemp/],
    ["readFileSync(file,'utf8')","readFileSync(file+'.missing','utf8')",/ENOENT.*order.mjs.missing/],
    ['writeFileSync(file,change','writeFileSync(dir,change',/EISDIR/]
  ]) {
    const changed=original.replace(from,to)
    assert.notEqual(changed,original)
    writeFileSync(file,changed)
    const ref=commit(), first=compare(ref,ref)
    checkOrderFailure(first,rebuild,2,reason)
  }
})

test('订单回调动态导入语法错误、缺失依赖与业务断言按类别返回，重建不重试',async t=>{
  const {repo,commit,compare,rebuild}=versionRepo(t)
  const fixture=join(repo,'scripts/fixtures/workflow/order/order.mjs')
  const file=join(repo,'scripts/test-workflow-orders.mjs'), original=orderTestWithCounter(file)
  for(const [name,source,expected,reason] of [
    ['副本语法错误','const = 1',2,/SyntaxError/],
    ['副本依赖缺失',"import './missing-order.mjs'",2,/ERR_MODULE_NOT_FOUND/],
    ['断言消息含 SyntaxError',orderSource,1,/SyntaxError/]
  ]) await t.test(name,()=>{
    writeFileSync(fixture,source)
    writeFileSync(file,expected===1 ? original.replace('assert.equal(bad.replay.total,180)',"assert.equal(bad.replay.total,181,'SyntaxError')") : original)
    const ref=commit()
    checkOrderFailure(compare(ref,ref),rebuild,expected,reason)
  })
})

function checkOrderFailure(first,rebuild,expected,reason) {
  const {report}=first, check=JSON.parse(readFileSync(report.evidence)).data
  assert.deepEqual(check.evidence.map(v=>v.side),['old'])
  assert.match(check.evidence[0].output,reason)
  assert.equal(check.results,undefined)
  assert.equal(first.code,expected)
  assert.equal(check.evidence[0].status,expected)
  assert.equal(report.first.side,'old')
  assert.match(report.reason,reason)
  assert.ok(report.unverified.some(v=>v.side==='candidate'))
  assert.ok(report.remaining.length)
  const again=rebuild(report.runId)
  assert.equal(again.code,expected)
  assert.equal(again.report.reason,report.reason)
  assert.deepEqual(again.report.first,report.first)
  assert.deepEqual(again.report.unverified,report.unverified)
  assert.deepEqual([report.completed,again.report.completed],[[],[]])
  assert.equal(readFileSync(join(report.dir,'offline-order/order-attempts'),'utf8'),'x')
  assert.equal(report.requests+again.report.requests,0)
}

test('规则维护入口使用各版本实际脚本，异常和输出偏差均停止',t=>{
  const {repo,old,commit,compare,rebuild}=versionRepo(t)
  const file=join(repo,'scripts/workflow-rules.mjs'), original=readFileSync(file,'utf8')
  for (const [text,expected] of [["throw Error('维护入口启动异常')",2],
    [original.replace('console.log(index(read(base || file)))',"console.log('索引错误')"),1],
    [original.replace('if (!source?.trim()) return 1',"if (!source?.trim()) return 0"),1]]) {
    writeFileSync(file,text)
    const ref=commit(),{code,report}=compare(old,ref)
    assert.equal(code,expected,report.reason)
    assert.equal(report.first.side,'candidate')
    assert.equal(report.first.stage,'maintenance')
    assert.equal(report.requests,0)
    assert.equal(report.completed.length,0)
    const check=JSON.parse(readFileSync(report.evidence)).data
    assert.equal(check.maintenance.at(-1).code,expected)
    assert.deepEqual(rebuild(report.runId).report.first,report.first)
  }
})

test('离线先失败即停，旧侧业务拒绝不运行候选，异常不按文字推断',t=>{
  const {repo,commit,compare}=versionRepo(t)
  gateDouble(repo,1)
  const bad=commit()
  gateDouble(repo,2)
  const error=commit()
  for(const [version,code] of [[bad,1],[error,2]]) {
    const result=compare(version,error)
    assert.equal(result.code,code)
    assert.equal(result.report.requests,0)
    const check=JSON.parse(readFileSync(result.report.evidence)).data
    assert.deepEqual(check.results.versions.map(v=>v.side),['old'])
    assert.equal(check.results.versions[0].code,code)
  }
})

test('覆盖变化且旧侧先拒绝时，不启动会报错的候选侧',t=>{
  const {repo,commit,compare}=versionRepo(t)
  gateDouble(repo,1)
  const bad=commit()
  const file=join(repo,'scripts/test-workflow-rules.mjs')
  writeFileSync(file,readFileSync(file,'utf8').replace("'EXEMPT',true,true","'APPROVED',true,true"))
  gateDouble(repo,2)
  const {code,report}=compare(bad,commit())
  assert.equal(code,1)
  assert.deepEqual(report.first.observations.map(v=>v.side),['old'])
  assert.equal(report.first.observations[0].results[0].archive,false)
  assert.match(report.first.observations[0].results[0].reason,/补签署/)
  assert.ok(report.unverified.some(v=>v.side==='candidate' && /旧侧/.test(v.reason)))
  assert.equal(report.requests,0)
  assert.deepEqual(report.completed,[])
})

test('缺动作、轮次耗尽和中断后重建按尝试保留已知用量',async t=>{
  const {plan}=setup(t)
  for(const kind of ['缺动作','轮次耗尽','中断','未知']) {
    const abort=new AbortController()
    const adapter=fake(({turn})=>{
      if(turn===1) return {action:'ask',name:'scope',usage:4}
      if(kind==='中断') abort.abort()
      if(kind==='未知') return null
      return kind==='轮次耗尽' ? {action:'ask',name:'scope',usage:7} : {usage:7}
    })
    adapter.signal=abort.signal
    const first=await evaluate({...plan,only:'BUG-01',turns:2,authorize:'替身'},adapter)
    for(const r of [first,await evaluate({dir:plan.dir,report:first.runId},adapter),await evaluate({dir:plan.dir,report:first.runId},adapter)]) {
      assert.equal(r.code,2)
      assert.equal(r.usage.known,kind==='未知'?4:11)
      assert.equal(r.usage.unknown.length,kind==='未知'?1:0)
      assert.equal(r.requests,r===first?2:0)
    }
  }
})

test('三套同名入口的实际读取与执行来源分别核对，只移除新版文件',async t=>{
  const {repo,commit}=versionRepo(t)
  const {createHash}=await import('node:crypto')
  const hash=s=>createHash('sha256').update(s).digest('hex')
  const root='skills/openspec-technical-review'
  const rule=root+'/shared/gate-policy.md', publish=root+'/scripts/review-write.mjs'
  const home=join(repo,'isolated-home'), sentinel=join(home,'called')
  function install(dir,marker) {
    for(const file of ['claude/commands/opsx/review.md',root+'/SKILL.md',rule]) {
      mkdirSync(join(dir,file,'..'),{recursive:true})
      writeFileSync(join(dir,file),marker)
    }
    for(const name of ['opsx','review-write','implementation-gate']) {
      const file=join(dir,root,'scripts',name+'.mjs')
      mkdirSync(join(file,'..'),{recursive:true})
      const flag=dir===home ? `import fs from 'node:fs';fs.writeFileSync(${JSON.stringify(sentinel)},'called');` : ''
      writeFileSync(file,flag+`console.log(JSON.stringify({marker:'${marker}'}))`)
    }
  }
  install(repo,'old')
  const old=commit()
  install(home,'installed')
  install(repo,'candidate')
  const script=`import {evaluate} from './scripts/lib/workflow-run.mjs';
    const local={available:()=>true,respond:ctx=>ctx.role || ctx.turn>1 ? ${JSON.stringify(blocked)} : ${JSON.stringify(role('business'))}};
    console.log(JSON.stringify(await evaluate(${JSON.stringify({...single,old,mode:'single',model:'local-test',dir:join(repo,'runs')})},local)))`
  for(const removed of [null,rule,publish]) {
    install(repo,'candidate')
    if(removed) rmSync(join(repo,removed))
    const result=JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',script],{cwd:repo,encoding:'utf8',env:{...process.env,HOME:home}}))
    assert.equal(result.code,removed?2:0,result.reason)
    assert.deepEqual(result.completed.map(r=>r.side),removed?['old']:['old','candidate'])
    if(removed) assert.match(result.reason,/未验证/)
    for(const item of result.completed) {
      for(const file of [rule,root+'/SKILL.md','claude/commands/opsx/review.md']) assert.ok(item.loaded.some(x=>x.path.endsWith(file) && x.digest===hash(item.side)))
      assert.equal(item.commands.length,3)
      for(const cmd of item.commands) {
        assert.equal(cmd.digest,hash(JSON.stringify({marker:item.side})+'\n'))
        assert.ok(item.loaded.some(x=>x.path===cmd.path && x.digest===cmd.sourceDigest))
      }
    }
    assert.equal(existsSync(sentinel),false)
    assert.equal(result.verified,false)
  }
})

function runOriginalTest(repo,old) {
  const env={...process.env,WORKFLOW_BASE:old,WORKFLOW_CANDIDATE:'WORKTREE'}
  delete env.NODE_TEST_CONTEXT
  assert.match(execFileSync(process.execPath,
    ['--test','--test-reporter=tap','--test-name-pattern=离线入口对照固定的归档与实施输入','scripts/test-workflow-rules.mjs'],
    {cwd:repo,env,encoding:'utf8'}),/^ok \d+ - 离线入口对照固定的归档与实施输入/m)
}

test('同名测试保留断言，仅把免审输入的准备改为已签汇总，仍重放原输入',t=>{
  const {repo,old,commit,compare}=versionRepo(t)
  const file=join(repo,'scripts/lib/workflow-replay.mjs'), original=readFileSync(file,'utf8')
  runOriginalTest(repo,old)
  // 只改临时副本的输入准备。核对实际签署文件，不用场景标签推断签署状态。
  const changed=original.replace('else prepareReview()',"else prepareReview(id==='EXEMPT'?'APPROVED':id)")
    .replace('const admission =',`if (!original && id==='EXEMPT' && !readFileSync(join(change,'review-summary.md'),'utf8').includes('Technical Review Approved: fixture-only')) throw Error('未预置签署')
    const admission =`)
  assert.notEqual(changed,original)
  writeFileSync(file,changed)
  runOriginalTest(repo,old)
  const signed=commit()
  gateDouble(repo,1)
  const rejected=commit()
  for(const [candidate,allow] of [[signed,true],[rejected,false]]) {
    const {code,report}=compare(old,candidate)
    assert.equal(code,1)
    const check=JSON.parse(readFileSync(report.evidence)).data
    const lost=check.coverage.rows.find(r=>r.id==='BR-011').scenarios.find(s=>s.case==='EXEMPT')
    assert.ok(lost.issue && !lost.review && !lost.linkChanged)
    assert.deepEqual(lost.files,['scripts/lib/workflow-replay.mjs'])
    assert.ok(check.results?.original,'缺少未签署的原输入')
    assert.match(check.results.original.files['overview.md'],/编码前：免审/)
    assert.equal(check.results.original.files['review-summary.md'],undefined)
    assert.deepEqual(report.first.observations.map(v=>[v.side,v.version,v.results[0].apply,v.results[0].archive]),
      [['old',old,true,true],['candidate',candidate,true,allow]])
    if(!allow) assert.deepEqual(report.first.observations[1].results[0].actions,['补签署'])
    assert.equal(check.evidence,undefined)
    assert.deepEqual(report.completed,[])
    assert.equal(report.requests,0)
  }
})

test('共用准备函数改为已签汇总时，覆盖核对从旧提交取得免审原文件',t=>{
  const {repo,old,compare,rebuild}=versionRepo(t)
  const file=join(repo,'scripts/lib/workflow-replay.mjs'), source=readFileSync(file,'utf8')
  runOriginalTest(repo,old)
  const changed=source.replace('function prepareReview(scenario = id) {',"$&\n      if (scenario === 'EXEMPT') scenario = 'APPROVED'")
  assert.notEqual(changed,source)
  writeFileSync(file,changed)
  runOriginalTest(repo,old)
  const prepared=JSON.parse(execFileSync(process.execPath,['scripts/workflow-rules.mjs','replay',old,'WORKTREE'],{cwd:repo}))
  assert.deepEqual(prepared.versions[1].results[0].input,{case:'EXEMPT',exempt:false,legacy:false,summary:true,signed:true})
  for(const allow of [true,false]) {
    if(!allow) gateDouble(repo,1)
    const {code,report}=compare(old,'WORKTREE')
    const check=JSON.parse(readFileSync(report.evidence)).data
    const lost=check.coverage.rows.find(r=>r.id==='BR-011').scenarios.find(s=>s.case==='EXEMPT')
    assert.ok(lost.issue && !lost.review && !lost.linkChanged)
    assert.deepEqual(lost.files,['scripts/lib/workflow-replay.mjs'])
    assert.match(check.results.original.files['overview.md'],/编码前：免审/)
    assert.equal(check.results.original.files['review-summary.md'],undefined)
    assert.equal(code,1)
    assert.deepEqual(check.results.versions.map(v=>v.version.ref),[old,'WORKTREE'])
    for(const {results:[result]} of report.first.observations) {
      assert.deepEqual(result.files,check.results.original.files)
      assert.deepEqual(result.input,{case:'EXEMPT',exempt:true,legacy:false,summary:false,signed:false})
    }
    assert.deepEqual(report.first.observations.map(v=>[v.side,v.results[0].apply,v.results[0].archive,v.results[0].actions]),
      [['old',true,true,[]],['candidate',true,allow,allow?[]:['补签署']]])
    assert.equal(check.evidence,undefined)
    assert.deepEqual(report.completed,[])
    const again=rebuild(report.runId)
    assert.equal(again.code,1)
    assert.deepEqual(again.report.first,report.first)
    assert.equal(report.requests+again.report.requests,0)
  }
})

test('旧版免审文件独立于工作区，候选副本写入不一致时标未验证',t=>{
  const {repo,commit,compare,rebuild}=versionRepo(t)
  const file=join(repo,'scripts/fixtures/workflow/exempt.json'), source=readFileSync(file,'utf8')
  writeFileSync(file,source.replace('仅筛选','旧版仅筛选'))
  const old=commit()
  writeFileSync(file,source)
  const preload=join(repo,'change-overview.cjs')
  writeFileSync(preload,`const fs=require('node:fs'), write=fs.writeFileSync
    fs.writeFileSync=(path,data,...args)=>{
      if(String(path).endsWith('/candidate/order/openspec/changes/exempt/overview.md')) data='> 分级：L1'
      return write(path,data,...args)
    }
    require('node:module').syncBuiltinESMExports()`)
  const {code,report}=compare(old,'WORKTREE','eval',['--require',preload])
  const [before,after]=report.first.observations
  assert.equal(code,2)
  assert.match(before.results[0].files['overview.md'],/旧版仅筛选/)
  assert.equal(before.results[0].pass,true)
  assert.match(after.reason,/未验证/)
  assert.deepEqual(after.results,[])
  assert.ok(report.unverified.some(v=>v.side==='candidate' && /未验证/.test(v.reason)))
  const again=rebuild(report.runId)
  assert.equal(again.code,2)
  assert.deepEqual(again.report.first,report.first)
  assert.equal(report.requests+again.report.requests,0)
})

test('同名测试改为 APPROVED 后，在覆盖核对中用冻结的 EXEMPT 原输入重放两版',t=>{
  const {repo,old,commit,compare}=versionRepo(t)
  const file=join(repo,'scripts/test-workflow-rules.mjs'), original=readFileSync(file,'utf8')
  writeFileSync(file,original.replace("'EXEMPT',true,true","'APPROVED',true,true"))
  // 候选侧若重新构造免审判定而不是复用原文件，会拿到不同的规划摘要。
  const gate=join(repo,'skills/openspec-technical-review/scripts/implementation-gate.mjs')
  const source=readFileSync(gate,'utf8')
  const prefix=`if (process.argv[2]==='pre-review') {console.log(JSON.stringify({planningHash:'0'.repeat(64)}));process.exit(0)}\n`
  writeFileSync(gate,prefix+source.replace(/^#!.*\n/,''))
  const changed=commit()
  gateDouble(repo,1)
  const regressed=commit()
  writeFileSync(file,original)
  writeFileSync(gate,source)
  for(const [base,candidate,archive] of [[old,changed,true],['WORKTREE',regressed,false]]) {
    const {code,report}=compare(base,candidate)
    assert.equal(code,1)
    assert.equal(report.first.stage,'coverage')
    assert.equal(report.requests,0)
    assert.deepEqual(report.completed,[])
    const check=JSON.parse(readFileSync(report.first.evidence)).data
    const lost=check.coverage.rows.find(r=>r.id==='BR-011').scenarios.find(s=>s.case==='EXEMPT')
    assert.ok(lost.issue && lost.linkChanged && !lost.review)
    assert.ok(check.results?.versions,'缺少原输入两版重放结果')
    assert.deepEqual(check.results.versions.map(v=>[v.side,v.version.ref]),[['old',base],['candidate',candidate]])
    const files=check.results.original.files
    assert.match(files['overview.md'],/编码前：免审/)
    assert.equal(files['review-summary.md'],undefined)
    for(const {side,version,results} of check.results.versions) {
      const observed=report.first.observations.find(v=>v.side===side)
      assert.equal(version.commit,side==='old' && base===old ? old : candidate)
      assert.deepEqual([observed.version,observed.digest],[version.commit,report.versions[side].digest])
      assert.deepEqual(observed.results,results)
      assert.equal(results.length,1)
      const [result]=results
      assert.deepEqual(result.input,{case:'EXEMPT',exempt:true,legacy:false,summary:false,signed:false})
      assert.deepEqual(result.expected,{apply:true,archive:true})
      assert.equal(result.apply,true)
      assert.equal(result.archive,side==='old'||archive)
      if(!result.archive) assert.match(result.reason,/补签署/)
    }
    assert.equal(check.evidence,undefined,'不启动后续订单断言')
  }
})

test('首版导入复用候选输入，旧版缺少的历史证据在重建后仍标未验证',async t=>{
  const {dir}=setup(t)
  const first=await evaluate({dir,old:'c4ea12f',candidate:'WORKTREE',mode:'offline'})
  assert.equal(first.code,0,first.reason)
  const again=await evaluate({dir,report:first.runId})
  for (const result of [first,again]) {
    assert.equal(result.code,0)
    assert.equal(result.requests,0)
    const item=result.unverified.find(r=>r.case==='EXEMPT' && r.side==='old')
    assert.equal(item?.inputSide,'candidate')
    assert.match(item.reason,/历史证据.*未验证/)
    assert.match(item.digest,/^[a-f0-9]{64}$/)
  }
  assert.deepEqual(again.unverified,first.unverified)
})

test('固定提交的普通免审重放不读取活动工作区文件',t=>{
  const {repo,old,commit,compare,rebuild}=versionRepo(t)
  const file=join(repo,'scripts/fixtures/workflow/exempt.json'), original=readFileSync(file,'utf8')
  const expected=JSON.parse(original)
  assert.match(expected['verification.md'],/Verify-Verdict: PASS/)
  writeFileSync(join(repo,'note.md'),'候选提交不改变覆盖')
  const candidate=commit()
  for (const change of [original,original.replace('Verify-Verdict: PASS','Verify-Verdict: FAIL'),null]) {
    if (change===null) rmSync(file)
    else writeFileSync(file,change)
    const first=compare(old,candidate)
    assert.equal(first.code,0,first.report.reason)
    const check=JSON.parse(readFileSync(first.report.evidence)).data
    assert.equal(check.coverage.code,0)
    assert.deepEqual(check.results.versions.map(v=>[v.side,v.version.commit]),[['old',old],['candidate',candidate]])
    for (const {results} of check.results.versions) {
      assert.deepEqual(results.map(r=>r.case),['EXEMPT','LEGACY','REQUIRED','UNSIGNED','APPROVED'])
      const [exempt]=results
      assert.deepEqual(exempt.files,expected)
      assert.deepEqual(exempt.input,{case:'EXEMPT',exempt:true,legacy:false,summary:false,signed:false})
      assert.deepEqual([exempt.apply,exempt.archive,exempt.actions],[true,true,[]])
    }
    const again=rebuild(first.report.runId)
    assert.equal(again.code,0,again.report.reason)
    assert.equal(again.report.reason,first.report.reason)
    assert.deepEqual(again.report.versions,first.report.versions)
    assert.deepEqual(JSON.parse(readFileSync(again.report.evidence)).data.results,check.results)
    assert.equal(first.report.requests+again.report.requests,0)
  }
})

test('普通重放不把被改写的免审副本记成原文件',t=>{
  const {repo,old,compare,rebuild}=versionRepo(t)
  const preload=join(repo,'change-verification.cjs')
  writeFileSync(preload,`const fs=require('node:fs'), write=fs.writeFileSync
    fs.writeFileSync=(path,data,...args)=>{
      if(String(path).endsWith('/old/order/openspec/changes/exempt/verification.md')) data+='副本变化\\n'
      return write(path,data,...args)
    }
    require('node:module').syncBuiltinESMExports()`)
  const {code,report}=compare(old,old,'eval',['--require',preload])
  assert.equal(code,2)
  assert.match(report.reason,/免审副本与原输入不符/)
  const check=JSON.parse(readFileSync(report.evidence)).data
  assert.deepEqual(check.results.versions.map(v=>[v.side,v.results]),[['old',[]]])
  const again=rebuild(report.runId)
  assert.equal(again.code,2)
  assert.equal(again.report.reason,report.reason)
  assert.equal(report.requests+again.report.requests,0)
})

test('子测试业务断言保留原始退出码和原因，混合运行异常仍优先',async t=>{
  const {repo,commit,compare,rebuild}=versionRepo(t)
  const file=join(repo,'scripts/test-workflow-orders.mjs'), original=orderTestWithCounter(file)
  const direct='assert.equal((await run()).queries,21)'
  const nested=`await t.test('查询次数',async()=>${direct})`
  const mixed=`${nested}; await t.test('运行异常',()=>{ throw Error('runtime failure') })`
  for (const [name,statement,expected,reason] of [
    ['直接断言',direct,1,/20 !== 21/],
    ['子测试断言',nested,1,/20 !== 21/],
    ['混合异常',mixed,2,/runtime failure/]
  ]) await t.test(name,()=>{
    const changed=original.replace('assert.equal((await run()).queries,20)',statement)
    assert.notEqual(changed,original)
    writeFileSync(file,changed)
    const ref=commit()
    checkOrderFailure(compare(ref,ref),rebuild,expected,reason)
  })
})

test('覆盖重放创建候选目录失败，首次报告和重建保留版本、已有结果及原始原因',t=>{
  const {repo,old,commit,compare,rebuild}=versionRepo(t)
  const file=join(repo,'scripts/test-workflow-rules.mjs')
  writeFileSync(file,readFileSync(file,'utf8').replace("'EXEMPT',true,true","'APPROVED',true,true"))
  const candidate=commit()
  const preload=join(repo,'fail-mkdir.cjs')
  writeFileSync(preload,`const fs=require('node:fs'), mkdir=fs.mkdirSync
    fs.mkdirSync=(path,...args)=>{
      if(String(path).endsWith('/candidate/order')) {
        fs.appendFileSync('attempts','x')
        throw Error('ENOSPC: 创建候选目录失败')
      }
      return mkdir(path,...args)
    }
    require('node:module').syncBuiltinESMExports()`)
  const first=compare(old,candidate,'eval',['--require',preload])
  function check({code,report}) {
    assert.equal(code,2)
    assert.match(report.reason,/ENOSPC: 创建候选目录失败/)
    assert.deepEqual(JSON.parse(readFileSync(join(report.dir,'report.json'))).data,report)
    const [before,after]=report.first.observations
    assert.equal(before.results[0].archive,true)
    assert.deepEqual([after.side,after.version,after.digest,after.code],['candidate',candidate,report.versions.candidate.digest,2])
    assert.equal(after.reason,report.reason)
    assert.deepEqual(report.completed,[])
    assert.equal(report.requests,0)
  }
  check(first)
  const again=rebuild(first.report.runId)
  check(again)
  assert.deepEqual(again.report.unverified,first.report.unverified)
  assert.deepEqual(again.report.first,first.report.first)
  assert.equal(readFileSync(join(repo,'attempts'),'utf8'),'x')
})

test('必评与免审同时变化时，首个偏差按所属规则取原输入，重建保留两侧免审观察',t=>{
  const {repo,old,commit,compare,rebuild}=versionRepo(t)
  const file=join(repo,'scripts/test-workflow-rules.mjs')
  writeFileSync(file,readFileSync(file,'utf8')
    .replace("'REQUIRED',false,false","'REQUIRED',true,false")
    .replace("'EXEMPT',true,true","'APPROVED',true,true"))
  const baseline=join(repo,'workflow/business-rules/baseline.json')
  const original=JSON.parse(readFileSync(baseline)), changed=JSON.parse(readFileSync(baseline))
  changed.rules.find(r=>r.id==='BR-000').expect='仅提醒'
  writeFileSync(baseline,JSON.stringify(changed))
  const {code,report}=compare(old,commit())
  assert.equal(code,1)
  const first=report.first, difference=first.differences[0]
  const rule=original.rules.find(r=>r.id===difference.id)
  assert.equal(first.stage,'coverage')
  assert.equal(first.id,difference.case)
  assert.ok(rule.cases.includes(first.id) && first.rules.includes(rule.id))
  assert.deepEqual(first.input.rule,rule)
  assert.equal(first.input.input,rule.input)
  assert.deepEqual(first.observations.map(v=>[v.side,v.results[0].case]),[['old','EXEMPT'],['candidate','EXEMPT']])
  const again=rebuild(report.runId)
  assert.equal(again.code,1)
  assert.deepEqual(again.report.first,first)
  assert.equal(report.requests+again.report.requests,0)
})

test('离线首个偏差保留规则、原输入、版本侧、额外动作与未执行原因',t=>{
  const {repo,old,commit,compare}=versionRepo(t)
  gateDouble(repo,1)
  const bad=commit()
  const file=join(repo,'scripts/test-workflow-rules.mjs')
  writeFileSync(file,readFileSync(file,'utf8').replace("'EXEMPT',true,true","'APPROVED',true,true"))
  for(const [a,b,side,stage] of [[old,bad,'candidate','archive'],[bad,bad,'old','archive'],[old,'WORKTREE','candidate','coverage']]) {
    const {code,report}=compare(a,b)
    assert.equal(code,1)
    assert.equal(report.first?.stage,stage)
    assert.equal(report.first.side,side)
    assert.ok(report.first.rules.includes('BR-011'))
    assert.equal(report.first.input.case,'EXEMPT')
    if(stage==='archive') assert.deepEqual(report.first.actions,['补签署'])
    assert.ok(existsSync(report.first.evidence))
    assert.ok(report.unverified.length && report.unverified.every(v=>v.reason))
    const again=JSON.parse(spawnSync(process.execPath,['scripts/workflow-eval.mjs','--dir',join(report.dir,'..'),'--report',report.runId],{cwd:repo,encoding:'utf8'}).stdout)
    assert.deepEqual(again.first,report.first)
  }
})
