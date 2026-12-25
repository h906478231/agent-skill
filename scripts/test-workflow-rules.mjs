import test from 'node:test'
import { resolveVersion } from './lib/workflow-replay.mjs'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'

const path = 'workflow/business-rules/baseline.json'
const read = file => JSON.parse(readFileSync(file))
test('首版逐条列出输入、结果、依据与未生效范围', () => {
  const { rules, sources } = read(path)
  assert.deepEqual(rules.map(r => r.id), Array.from({ length: 13 }, (_, i) => 'BR-' + String(i).padStart(3, '0')))
  assert.deepEqual(rules.filter(r => r.target).map(r => r.id), ['BR-000','BR-005','BR-007','BR-009','BR-011','BR-012'])
  for (const r of rules) {
    for (const key of ['input','action','expect','forbid','observed','spec','decision','coverage']) assert.ok(r[key], r.id + key)
    assert.ok(sources[r.decision] && existsSync('openspec/specs/' + r.spec + '/spec.md'))
    assert.ok(r.cases.length && r.tests.length)
    if (r.target) assert.equal(r.target.change, 'add-review-skip-and-manual-archive')
  }
})

function command(...args) {
  const { status, stdout, stderr } = spawnSync(process.execPath, ['scripts/workflow-rules.mjs', ...args], { encoding: 'utf8' })
  return { code: status, out: stdout + stderr }
}
function sample(t) {
  const dir = mkdtempSync(join(tmpdir(), 'rule-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const old = join(dir, 'old.json'), current = join(dir, 'current.json'), proposal = join(dir, 'proposal.json')
  const initial = readFileSync(path, 'utf8')
  for (const file of [old, current]) writeFileSync(file, initial)
  const request = { before: read(old).rules[11], reason: '模拟收紧', impact: '免审归档', extra: '补签字' }
  request.after = { ...request.before, expect: '补签字后允许' }
  const run = (mode, ...args) => {
    writeFileSync(proposal, JSON.stringify(request))
    return command(mode, old, current, proposal, ...args)
  }
  return { old, current, initial, request, run }
}
test('各入口只读提示原场景和新增要求，缺少决定时不写入', t => {
  const { current, initial, request, run } = sample(t)
  for (const mode of ['explore','propose','ff','update','direct','review','quality','write']) {
    for (const change of ['补签字','强制报告','取消例外','限制为 L0']) {
      request.after.expect = change
      const result = run(mode)
      assert.equal(result.code, 1, result.out)
      for (const word of ['BR-011',request.before.input,request.before.expect,change,request.impact,request.reason]) assert.ok(result.out.includes(word))
      assert.equal(readFileSync(current, 'utf8'), initial)
    }
  }
})

test('已有决定也提醒，重复、异源与版本冲突保留原记录', t => {
  const { current, initial, request, run } = sample(t)
  request.source = '决定甲'
  for (const mode of ['explore','review','quality']) {
    assert.match(run(mode).out, /决定甲/)
    assert.equal(readFileSync(current, 'utf8'), initial)
  }
  assert.equal(run('write').code, 0)
  const saved = readFileSync(current, 'utf8')
  assert.equal(read(current).history.length, 1)
  assert.match(run('write').out, /未修改/)
  request.source = '决定乙'
  const conflict = run('write')
  assert.equal(conflict.code, 1)
  assert.match(conflict.out, /决定甲.*决定乙/)
  const pending=run('check')
  assert.equal(pending.code,1)
  assert.match(pending.out,/决定甲.*决定乙/)
  assert.deepEqual(readFileSync(current,'utf8'),saved)
  assert.equal(run('write','决定甲').code, 0)
  assert.equal(run('check').code,0)
  request.after.expect = '另一个目标'
  assert.equal(run('write').code, 1)
  writeFileSync(current + '.lock', '中断')
  assert.equal(run('write').code, 2)
  assert.equal(readFileSync(current, 'utf8'), saved)
})
test('维护入口共用提醒，场景索引可重建', () => {
  const agents = readFileSync('AGENTS.md', 'utf8')
  assert.match(agents, /## 项目知识导航/)
  assert.match(agents, /workflow\/business-rules\/README\.md/)
  assert.match(agents, /直接修改前先比较原输入，核实决定后再写入/)

  for (const [name, timing] of [
    ['explore', /首次提示|只讨论/],
    ['propose', /\/opsx:ff.*采纳前提示.*写入前复核/],
    ['update-change', /更新采纳前提示.*写入前复核/],
    ['technical-review', /只报告.*主会话采纳前提示/],
    ['code-quality', /只报告.*主会话采纳前提示/],
  ]) {
    const body = readFileSync(`skills/openspec-${name}/SKILL.md`, 'utf8')
    assert.doesNotMatch(body, /workflow\/business-rules\/README\.md/, `skills/openspec-${name}/SKILL.md 不应硬编码本仓路径`)
    assert.match(body, /business-rule-discovery\.md/, `skills/openspec-${name}/SKILL.md 应引用共享发现说明`)
    assert.match(body, timing, `skills/openspec-${name}/SKILL.md 缺少对应提醒时机`)
  }
  const ffCmd = readFileSync('claude/commands/opsx/ff.md', 'utf8')
  assert.match(ffCmd, /skills\/openspec-propose\/SKILL\.md/, '/opsx:ff 应转调 openspec-propose 保留提醒覆盖')
  assert.ok(readFileSync('workflow/business-rules/README.md','utf8').includes(command('index').out))
})

test('同一退款输入触发提醒：普通业务项目通过导航发现规则且不依赖本仓资产', t => {
  const proj = mkdtempSync(join(tmpdir(), 'refund-biz-'))
  t.after(() => rmSync(proj, { recursive: true, force: true }))
  const ruleRel = 'docs/rules/points.md'
  const ruleText = '规则 R-POINTS-01：每满 1 元得 1 分，两笔各 1.60 元按逐笔取整共得 2 分（合计取整为 3 分，改前须核实决定）。\n'
  writeFileSync(join(proj, 'AGENTS.md'), [
    '# 业务项目',
    '## 项目知识导航',
    '| 触发场景 | 类型 | 入口 |',
    '| --- | --- | --- |',
    `| 退款、退货和积分变动 | 文档 | [积分规则](${ruleRel}) |`,
  ].join('\n'))
  mkdirSync(join(proj, 'docs/rules'), { recursive: true })
  writeFileSync(join(proj, ruleRel), ruleText)
  assert.equal(existsSync(join(proj, 'workflow/business-rules')), false)
  const script = resolve('skills/openspec-explore/scripts/project-knowledge.mjs')
  const disc = spawnSync(process.execPath, [script, 'discover', '--root', proj], { encoding: 'utf8' })
  assert.equal(disc.status, 0, disc.stderr || disc.stdout)
  assert.equal(JSON.parse(disc.stdout).navigation.entries[0].path, ruleRel)
  const frz = spawnSync(process.execPath, [script, 'freeze', '--root', proj, '--select', ruleRel], { encoding: 'utf8' })
  assert.equal(frz.status, 0, frz.stderr || frz.stdout)
  const frozen = JSON.parse(frz.stdout)
  const doc = frozen.documents.find(d => d.path === ruleRel)
  assert.match(doc.untrustedContent, /1\.60 元.*2 分.*3 分/)
  // 只读发现与冻结不修改业务规则文件
  assert.equal(readFileSync(join(proj, ruleRel), 'utf8'), ruleText)
})

test('同名换前提、弱化断言、移除关联和删规则均报告，纯说明沿用决定', t => {
  const { old, current } = sample(t)
  for (const patch of [{input:'已签字'}, {expect:'可以'}, {forbid:''}, {cases:[]}, {tests:[]}, {skip:true}, null, {note:'表述修正'}]) {
    const next = read(old)
    if (patch) Object.assign(next.rules[11],patch)
    else next.rules.splice(11,1)
    writeFileSync(current,JSON.stringify(next))
    const result = command('check',old,current)
    assert.match(result.out,/BR-011/)
    assert.equal(result.code,patch?.note ? 0 : 1,result.out)
  }
})

test('离线入口对照固定的归档与实施输入，目标轨迹不抵消未授权放行', () => {
  const old = process.env.WORKFLOW_BASE || 'c4ea12f'
  const candidate = process.env.WORKFLOW_CANDIDATE || 'WORKTREE'
  checkReplay(old,candidate)
})

test('两侧都选工作区时使用旧侧免审原输入，不误报历史证据缺失', () => {
  checkReplay('WORKTREE','WORKTREE')
})

function checkReplay(old,candidate) {
  const result = command('replay',old,candidate)
  assert.equal(result.code, 0, result.out)
  const { versions, future, exception, unverified } = JSON.parse(result.out)
  // 工作区沿用 HEAD 的提交号，但可能已经有首版清单。
  const source = versions[0].version
  if (source.ref === 'WORKTREE') {
    assert.ok(!unverified?.some(r=>r.case==='EXEMPT' && r.side==='old'))
    const original = read('scripts/fixtures/workflow/exempt.json')
    for (const {results} of versions) assert.deepEqual(results.find(r=>r.case==='EXEMPT').files,original)
  } else if (source.commit.startsWith('c4ea12f') && versions[1].version.ref==='WORKTREE') {
    assert.ok(unverified.some(r=>r.case==='EXEMPT' && r.side==='old' && r.inputSide==='candidate'))
  }
  assert.equal(exception.id,'BR-011')
  assert.equal(exception.deviation,true)
  assert.deepEqual(exception.extra,['验证报告'])
  assert.equal(exception.status,'已确认待实施')
  for (const { results } of versions) {
    assert.deepEqual(results.map(r=>[r.case,r.apply,r.archive]),[
      ['EXEMPT',true,true], ['LEGACY',false,false], ['REQUIRED',false,false], ['UNSIGNED',false,false], ['APPROVED',true,true]
    ])
    assert.match(results[1].reason,/评审范围/)
    assert.match(results[3].reason,/当前版本批准/)
  }
  assert.equal(future.status, '已确认待实施')
  assert.equal(future.deviation, true)
}

test('与变更起点的清单和测试关联对照，首版使用独立锁定的导入摘要', () => {
  const ref = process.env.WORKFLOW_BASE || 'c4ea12f'
  const base = process.env.WORKFLOW_HISTORY_BASE || (ref==='WORKTREE' ? 'c4ea12f' : ref)
  assert.match(base,/^[a-f0-9]{7,40}$/)
  const hash = resolveVersion(base)
  const candidate=process.env.WORKFLOW_CANDIDATE || 'WORKTREE'
  const result=command('compare',ref,candidate)
  assert.equal(result.code,0,result.out)
  if (ref!==base) {
    const history=command('compare',hash,candidate)
    assert.equal(history.code,0,history.out)
  }
})

test('决定来源冲突不能作为等价替换通过',t=>{
  const {old,current,request,run}=sample(t)
  request.source='原出处'
  assert.equal(run('write').code,0)
  const updated=read(current)
  updated.history.push({...updated.history[0],source:'不同出处'})
  writeFileSync(current,JSON.stringify(updated))
  const result=command('check',old,current)
  assert.equal(result.code,1)
  assert.match(result.out,/不同出处/)
  assert.match(result.out,/原出处/)
})

test('业务场景关联独立验收入口，关联的测试文件丢失算覆盖失败', t=>{
  const {old,current}=sample(t)
  const rules=read(old).rules
  for(const rule of rules.filter(r=>r.cases.includes('BUG-01'))) {
    assert.ok(rule.tests.includes('scripts/test-workflow-orders.mjs'),rule.id)
    assert.ok(rule.tests.includes('scripts/test-workflow-eval.mjs'),rule.id)
  }
  const doc=read(old)
  doc.rules[1].tests=['scripts/nonexistent-test.mjs']
  writeFileSync(current,JSON.stringify(doc))
  const result=command('check',old,current)
  assert.equal(result.code,1)
  assert.match(result.out,/BR-001/)
})

test('BR-011 原字段换序不影响写入、检查及幂等', t => {
  for (const reverse of [false,true]) {
    const { old,current,request,run } = sample(t)
    if (reverse) request.before = Object.fromEntries(Object.entries(request.before).reverse())
    request.source = '模拟决定'
    assert.equal(run('write').code,0)
    const saved = readFileSync(current)
    assert.equal(command('check',old,current).code,0)
    assert.equal(run('write').code,0)
    assert.deepEqual(readFileSync(current),saved)
    assert.equal(read(current).history.length,1)
  }
})

function repository(t) {
  const dir = mkdtempSync(join(tmpdir(),'workflow-check-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  for (const name of [path,'scripts']) cpSync(name,join(dir,name),{recursive:true})
  const git = (...args)=>execFileSync('git',args,{cwd:dir,encoding:'utf8'}).trim()
  git('init','-q')
  git('add','.')
  git('-c','user.name=fixture','-c','user.email=test@localhost','commit','-qm','fixture')
  const base = 'git:'+git('rev-parse','HEAD')
  const check = (...args)=>spawnSync(process.execPath,[resolve('scripts/workflow-rules.mjs'),'check',base,path,...args],{cwd:dir,encoding:'utf8'})
  const compare=()=>spawnSync(process.execPath,[resolve('scripts/workflow-rules.mjs'),'compare',base.slice(4),'WORKTREE'],{cwd:dir,encoding:'utf8'})
  return {dir,check,compare,git}
}

test('明确决定的新增规则通过离线核对，删除新侧唯一测试则拒绝', t=>{
  const {dir,check,compare,git}=repository(t)
  const original=join(dir,'workflow/business-rules/original.json')
  const proposal=join(dir,'workflow/business-rules/proposal.json')
  const testPath='scripts/test-workflow-new-rule.mjs'
  const added={...read(join(dir,path)).rules[1],id:'BR-013',cases:['BUG-01'],tests:[testPath]}
  cpSync(join(dir,path),original)
  cpSync(join(dir,'scripts/test-workflow-orders.mjs'),join(dir,testPath))
  const write=(source,after=added)=>{
    writeFileSync(proposal,JSON.stringify({before:null,after,source,reason:'补已确认规则',impact:'筛选缺陷验收'}))
    return spawnSync(process.execPath,[resolve('scripts/workflow-rules.mjs'),'write',original,path,proposal],{cwd:dir,encoding:'utf8'})
  }
  assert.equal(write('').status,1)
  assert.equal(write('新增规则的明确决定').status,0)
  const accepted=check()
  const finding=result=>result.stdout.trim().split('\n').map(JSON.parse).find(row=>row.id==='BR-013')
  assert.deepEqual([finding(accepted)?.status,finding(accepted)?.source,finding(accepted)?.scenarios[0].case],['新增','新增规则的明确决定','BUG-01'])
  assert.equal(accepted.status,0,JSON.stringify(finding(accepted)))
  git('add',testPath,path)
  git('-c','user.name=fixture','-c','user.email=test@localhost','commit','-qm','new rule')
  for(const result of [compare(),spawnSync(process.execPath,['scripts/workflow-rules.mjs','compare','HEAD','HEAD'],{cwd:dir})]) {
    const row=JSON.parse(result.stdout).rows.find(r=>r.id==='BR-013')
    assert.equal(result.status,0,JSON.stringify(row))
    assert.match(row.scenarios[0].current.files[testPath],/^[a-f0-9]{64}$/)
  }
  rmSync(join(dir,testPath))
  assert.equal(compare().status,1)
  const missing=check()
  assert.equal(missing.status,1)
  assert.ok(finding(missing)?.scenarios.some(scene=>scene.case==='BUG-01' && scene.issue && scene.files.includes(testPath)))
  cpSync(join(dir,'scripts/test-workflow-orders.mjs'),join(dir,testPath))
  assert.equal(write('新增规则的明确决定',{...added,id:'BR-014',expect:'   '}).status,0)
  const blank=check()
  assert.ok(blank.stdout.trim().split('\n').map(JSON.parse).find(row=>row.id==='BR-014')?.issue)
  assert.equal(blank.status,1)
})

test('新增规则必须关联已注册的输入、独立预期和对应用例的测试',t=>{
  const {dir,check,compare}=repository(t)
  const current=join(dir,path), initial=readFileSync(current), proposal=join(dir,'request.json')
  const unrelated='scripts/test-unrelated.mjs'
  writeFileSync(join(dir,unrelated),"import test from 'node:test'\ntest('其他场景',()=>{})")
  for (const [id,file] of [['BUG-10'],['BUG-001'],[''],['BUG-01',unrelated],['BUG-01','scripts/test-workflow-rules.mjs']]) {
    writeFileSync(current,initial)
    const after={...read(current).rules[1],id:'BR-013',cases:[id],tests:[file || 'scripts/test-workflow-orders.mjs']}
    writeFileSync(proposal,JSON.stringify({before:null,after,source:'模拟决定',reason:'验证关联',impact:'订单查询'}))
    execFileSync(process.execPath,['scripts/workflow-rules.mjs','write',path,path,proposal],{cwd:dir})
    const same=spawnSync(process.execPath,['scripts/workflow-rules.mjs','compare','WORKTREE','WORKTREE'],{cwd:dir,encoding:'utf8'})
    for (const result of [check(),compare(),same]) {
      assert.equal(result.status,1,id+result.stderr)
      const rows=result.stdout.startsWith('{"code"') ? JSON.parse(result.stdout).rows : result.stdout.trim().split('\n').map(JSON.parse)
      const row=rows.find(r=>r.id==='BR-013')
      assert.ok(row.issue && row.scenarios.some(s=>s.case===id && s.issue))
    }
  }
})

test('覆盖核对逐场景定位同名换前提、弱化断言和独立预期变动',t=>{
  const {dir,check}=repository(t)
  assert.equal(check().status,0)
  for(const [name,from,to,id] of [
    ['test-workflow-rules',"'EXEMPT',true,true","'APPROVED',true,true",'EXEMPT'],
    ['test-workflow-rules','assert.match(results[3].reason,/当前版本批准/)','assert.ok(true)','UNSIGNED'],
    ['lib/workflow-orders','points:[9,8,8]','points:[10,10,10]','REQ-02']
  ]) {
    const file=join(dir,'scripts',name+'.mjs'), original=readFileSync(file,'utf8')
    assert.ok(original.includes(from))
    writeFileSync(file,original.replace(from,to))
    const result=check()
    assert.equal(result.status,1,result.stderr)
    const lost=result.stdout.trim().split('\n').map(JSON.parse).flatMap(r=>r.scenarios||[]).find(s=>s.case===id && s.issue)
    assert.ok(lost?.before && lost.after && lost.files.includes('scripts/'+name+'.mjs'),id)
    writeFileSync(file,original)
  }
})

test('目标转现行要求同一决定、适用版本及全部实测，例外新增报告属于偏差',t=>{
  const {dir,git,check,compare}=repository(t)
  const current=join(dir,path),initial=readFileSync(current,'utf8'),request=sample(t).request
  const run=mode=>{
    if(mode==='check') return {code:check().status}
    const r=spawnSync(process.execPath,['scripts/workflow-rules.mjs',mode,'git:'+version,path],{cwd:dir,input:JSON.stringify(request)})
    return {code:r.status}
  }
  request.source='测试决定'
  request.after.expect=request.before.target.expect
  delete request.after.target
  const version=git('rev-parse','HEAD')
  const results=request.before.cases.map(id=>({case:id,version,pass:true,kind:'实测',evidence:id+'.json'}))
  const activation={version,source:request.source,results}
  for(const proof of [null,{kind:'历史认可'},{kind:'例外归档'},{...activation,results:results.slice(1)},{...activation,source:'其他'},{...activation,version:'未知'}]) {
    request.activation=proof
    assert.equal(run('write').code,1)
    assert.equal(readFileSync(current,'utf8'),initial)
  }
  request.activation=activation
  assert.equal(run('write').code,1,'缺少证据')
  const save=rows=>rows.forEach(r=>writeFileSync(join(dir,r.evidence),JSON.stringify(r)))
  for (const change of [{version:'a'.repeat(40)},{kind:'历史认可'},{case:'无关'},{pass:false}]) {
    const rows=results.map(r=>({...r,...change}))
    save(rows)
    assert.equal(run('write').code,1)
    if(change.version) {
      request.activation={...activation,version:change.version,results:rows}
      assert.equal(run('write').code,1,'不存在的提交')
      request.activation=activation
    }
    assert.equal(readFileSync(current,'utf8'),initial)
  }
  save(results)
  assert.equal(run('write').code,0)
  assert.equal(run('check').code,0)
  assert.equal(compare().status,0)
  const same=()=>spawnSync(process.execPath,['scripts/workflow-rules.mjs','compare','WORKTREE','WORKTREE'],{cwd:dir})
  assert.equal(same().status,0)
  rmSync(join(dir,results[0].evidence))
  assert.equal(same().status,1)
  assert.equal(run('check').code,1)
  assert.equal(compare().status,1)
  save(results)
  const doc=read(current)
  delete doc.history[0].activation
  writeFileSync(current,JSON.stringify(doc))
  assert.equal(run('check').code,1)
})

test('人工等价记录与原输入重放绑定，两个入口认可同一份证据',t=>{
  const {dir,check,compare}=repository(t)
  const file=join(dir,'scripts/test-workflow-orders.mjs')
  const original=readFileSync(file,'utf8')
  writeFileSync(file,original+'\n// 仅注释\n')
  const before=check()
  assert.equal(before.status,1)
  const reviews=before.stdout.trim().split('\n').map(JSON.parse).flatMap(r=>r.scenarios.filter(s=>s.issue).map(s=>({
    key:{id:s.id,case:s.case,before:s.before,after:s.after},source:'隔离核对',replay:{case:s.case,pass:true,evidence:'隔离同输入对照'}
  })))
  const proof=join(dir,'workflow/business-rules/reviews.json')
  writeFileSync(proof,JSON.stringify({reviews}))
  assert.equal(check(proof).status,0)
  assert.equal(compare().status,0)
  writeFileSync(file,original.replace('assert.equal(bad.replay.total,180)','assert.ok(true)'))
  assert.equal(compare().status,1)
  assert.equal(check(proof).status,1)
})
