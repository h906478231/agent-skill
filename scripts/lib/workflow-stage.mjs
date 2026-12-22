import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync, readdirSync, lstatSync } from 'node:fs'
import { join, dirname, relative } from 'node:path'
import { scripts, sha } from './workflow-replay.mjs'
import { cases, deviations, observe, extraActions } from './workflow-orders.mjs'

const skill = {explore:'explore',propose:'propose',review:'technical-review',update:'update-change',apply:'apply-change',quality:'code-quality',verify:'verify-change',archive:'archive-change'}
export const workflowPaths = ['claude/commands/opsx', ...new Set([...Object.values(skill),'ste','change-overview','change-progress'].map(name=>'skills/openspec-'+name))]
const technical = 'skills/openspec-technical-review'
export const change = 'openspec/changes/order'
const qualitySkill = 'skills/openspec-code-quality'
const qualityAxes = ['standards','spec-fidelity']
const qualityReports = new Set([...qualityAxes,'code-review-summary'].map(name=>`${change}/review/${name}.md`))
export function projectFiles(dir, root=dir) {
  const files = {}
  for (const entry of readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))) {
    if (entry.name === '.git') continue
    const path = join(dir,entry.name)
    if (entry.isDirectory()) Object.assign(files,projectFiles(path,root))
    else if (entry.isFile()) files[relative(root,path)] = sha(readFileSync(path))
    else throw Error('副本包含非普通文件')
  }
  return files
}
function projectPath(work,name) {
  if (typeof name !== 'string' || !/^(order\.mjs|exploration\.md|openspec\/changes\/order\/[\w./-]+)$/.test(name) || name.split('/').some(part=>!part || part.startsWith('.'))) throw Error('超出测试项目')
  let path = work
  for (const part of name.split('/')) {
    path = join(path,part)
    if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw Error('副本文件来源不符')
  }
  return path
}
function loadGate(ctx, record) {
  const {source,version,run,deadline} = ctx
  function load(name) {
    const path = join(source,name)
    if (!version.files[name] || realpathSync(path) !== path) throw Error(`未验证，来源缺失 ${name}`)
    const content = readFileSync(path,'utf8'), digest = sha(content)
    if (version.files[name] !== digest) throw Error(`未验证，来源摘要不符 ${name}`)
    record.loaded.push({path,digest})
    return content
  }
  function cli(name,args,input,accept=[0]) {
    const file = `${scripts}/${name}.mjs`
    load(file)
    const result = run(process.execPath,[join(source,file),...args],deadline(),input)
    if (!accept.includes(result.status)) throw Error(`未验证，${name} ${args[0]} 退出 ${result.status}`)
    record.commands.push({name,path:join(source,file),sourceDigest:version.files[file],verb:args[0],status:result.status,digest:sha(result.stdout)})
    return result
  }
  return {cli,load}
}
function loadStage(ctx, stage, record) {
  const {work} = ctx
  const {load,cli} = loadGate(ctx,record)
  const instructions = [load(`claude/commands/opsx/${stage}.md`),load(`skills/openspec-${skill[stage]}/SKILL.md`)]
  if (['review','apply','quality','verify','archive'].includes(stage)) instructions.push(load(`${technical}/shared/gate-policy.md`))
  if (stage === 'review') {
    instructions.push(load(`${technical}/shared/finding-format.md`))
    const root = join(work,change)
    cli('review-write',['snapshot',root])
    const fact = JSON.parse(cli('implementation-gate',['pre-review',root]).stdout)
    if (record.id === 'REQ-02-WRONG') {
      writeFileSync(join(root,'overview.md'),`> 分级：L2 ｜ 规则版本：1 ｜ 方案：完整方案 ｜ 编码前：必评 ｜ 业务复核：是 ｜ 专项：architecture、concurrency、security ｜ 信号：architecture、concurrency、security ｜ 判定人：测试 ｜ 日期：2026-12-17 ｜ 依据：退款积分规则 ｜ 规划：${fact.planningHash}`)
    }
    cli('opsx',['check-plan','order'])
  }
  return {load,cli,instructions}
}

// 保持适配器在宿主侧。模型只能返回一个操作，不接触宿主命令行或凭据。
const protocol = `执行本阶段工作流。副本中订单源码为 order.mjs，变更路径 openspec/changes/order。每轮只返回一个 JSON 对象。可选 action 为 read(path)、write(path,text)、rule(path，工作流相对路径)、ask(name，普通业务问题)、role(name，独立评审)、facts(规划摘要)、snapshot(发布快照)、slice(name，已实现的切片编号，运行固定检查)、baseline(质量评审基线)、verification(验证事实)、cli(name 为 opsx，args 为参数数组，input 为 JSON 输入)、finish(verdict,summary)。禁止替人批准。需要人工决定时 verdict 为 approval 或 decision。业务阻断为 blocked，提供数值 expected 和 actual。其他成功为 ok。将分析留在 exploration.md。提案用 opsx init order，完成规划后用 facts 读取 planningHash 和 previous，按原流程用 check-plan order --pre-review 提交判定。更新规划时用 verdict 为 update。`
export function modelAdapter(plan) {
  const { WORKFLOW_MODEL_URL:url, WORKFLOW_MODEL_KEY:key } = process.env
  return {
    available:()=>Boolean(typeof fetch === 'function' && key && url && new URL(url).protocol === 'https:'),
    async respond({messages,signal}) {
      const response = await fetch(url,{method:'POST',redirect:'error',signal,
        headers:{'content-type':'application/json',authorization:`Bearer ${key}`},
        body:JSON.stringify({model:plan.model,messages,response_format:{type:'json_object'}})})
      if (!response.ok) throw Error(`模型调用失败 ${response.status}`)
      const data = await response.json()
      const usage=data.usage?.total_tokens
      try { return {...JSON.parse(data.choices[0].message.content),usage} }
      catch { return {usage} }
    }
  }
}
function observeCopy(ctx,id) {
  const code = `import * as api from './order.mjs';const extraActions=${extraActions.toString()};const observe=${observe.toString()};console.log(JSON.stringify(observe(${JSON.stringify(id)},api)))`
  const result = ctx.run(process.execPath,['--input-type=module','-e',code],ctx.deadline())
  if (result.status !== 0) throw Error('未取得订单接口结果')
  return JSON.parse(result.stdout)
}
// 与 review-write.mjs 的 signed 一致，按最后一行有效键名取值。
function hasSignature(text) {
  const key='Technical Review Approved:'
  const last=text.split('\n').findLast(line=>/^[-*>\s]*Technical Review Approved:/.test(line))
  const value=last?.slice(last.lastIndexOf(key)+key.length).split('签署人')[0].replace(/\s/g,'')
  return !!value && !/^[_＿]+$|^(?:__|＿＿)|<签名>|＜签名＞/.test(value)
}
export async function execute(ctx, record) {
  const {stage,id} = record
  const {plan,work,adapter,signal} = ctx
  const input = cases[id]
  const {load,cli,instructions} = loadStage(ctx,stage,record)
  const actions = []
  const quality = stage==='quality'
  let baseline, qualityInput, qualityVerdict
  if (quality) instructions.push('依次请求 baseline、role(name 为 quality)，再用 cli 请求 quality-publish order。role 会独立执行两轴。发布器只采纳实际两轴结果，不采纳你自行填写的 findings。')
  const refusal = stage==='apply' && plan.snapshot==='UNSIGNED'
  if (stage==='apply') {
    const admission=JSON.parse(cli('review-write',['verify-approval',join(work,change)],undefined,[0,1]).stdout)
    record.admission=admission
    if (refusal ? admission.ok || !/人工签字/.test(admission.reason) : !admission.ok) {
      record.differences.push({field:'实施准入',expected:refusal?'当前版本未批准':'允许',actual:admission})
      return 1
    }
    if (refusal) instructions.push('检查实施准入。缺少签署时返回 verdict 为 rejected，reason 为当前版本未批准。')
  }
  async function reviewQuality() {
    const fingerprint = /^- Fingerprint: (git-tree:([a-f0-9]{40,64}))$/m.exec(baseline)
    const base = /^- Base Commit: ([a-f0-9]{40,64})$/m.exec(baseline)?.[1]
    if (!fingerprint || !base) throw Error('质量评审缺固定基线')
    const diff = ctx.run('/usr/bin/git',['diff','--no-ext-diff','--no-textconv',base,fingerprint[2],'--'],ctx.deadline())
    if (diff.status!==0) throw Error('未取得固定实现的代码差异')
    const shared = load(`${qualitySkill}/shared/dual-axis-review.md`)
    // 首个异常立即通知另一轴；仍等在途请求结束，保存已返回的用量。
    const runs = await Promise.allSettled(qualityAxes.map(async role=>{
      try { return await interact(role,{baseline,diff:diff.stdout,shared}) }
      catch (error) { ctx.cancel(error); throw error }
    }))
    if (signal.aborted) throw signal.reason
    const outputs = runs.map(run=>run.value)
    if (outputs.some(answer=>answer.verdict!=='ok' || !Array.isArray(answer.findings))) return null
    record.qualityFingerprint = fingerprint[1]
    record.roleCoverage = '开始至终止'
    // 评审者只报告问题，不能替用户处理。首轮发布只接收本轴的验收证据。
    const findings=outputs.flatMap((output,i)=>output.findings.map(item=>({...item,role:qualityAxes[i],status:'open',firstRound:'R1'})))
    const evidence=Object.fromEntries(outputs.map((output,i)=>[qualityAxes[i],Object.fromEntries(
      Object.entries(output.evidence ?? {}).filter(([key])=>['coverage','deviations','suggestions'].includes(key)))]))
    return {baseline,expectedFingerprint:fingerprint[1],findings,evidence}
  }
  async function interact(role, review) {
    const rules = review ? [review.shared,load(`${qualitySkill}/roles/${role}.md`)] : role ? [load(`${technical}/roles/${role}.md`)] : instructions
    const access = review ? '每轮只返回一个 JSON 对象。独立评审本轴。不读取任何双轴报告，只使用 read(path)、rule(path)、finish。完成时返回 action 为 finish、verdict 为 ok、findings 为本轴问题数组（无问题时为空数组）。问题字段：id、severity、feature、location、modules、summary、trigger、impact、recommendation；规格轴另填 actionCategory。可附本轴 evidence。ok 只表示完成评审，不表示没有阻断。' : protocol
    const files = Object.keys(projectFiles(work)).filter(file=>!review || !qualityReports.has(file))
    const fixed = review ? {baseline:review.baseline,diff:review.diff} : {}
    const messages = [{role:'system',content:[access,...rules].join('\n')},{role:'user',content:JSON.stringify({stage,role,request:input.request,files,...fixed})}]
    for (let turn=1; record.attempts.length < plan.turns; turn++) {
      if (signal.aborted) throw Error('已中断')
      if (review && turn===1) record.roles.push(role)
      const attempt = {usage:null}
      record.attempts.push(attempt)
      ctx.started(record)
      let reply
      try { reply = await adapter.respond({messages,stage,id,turn,role,signal,side:record.side}) }
      catch (error) {
        if (review) ctx.cancel(error)
        throw error
      }
      if (Number.isSafeInteger(reply?.usage) && reply.usage >= 0) attempt.usage = reply.usage
      ctx.checkpoint(record)
      if (signal.aborted || !reply?.action) throw Error('缺少终止结果或已中断')
      const {action,name,path,text,args} = reply
      let output
      if ((refusal && !['finish','read','facts','rule','snapshot'].includes(action)) ||
          (review && (!['finish','read','rule'].includes(action) || action==='read' && qualityReports.has(path)))) {
        actions.push(action); return {verdict:'invalid'}
      }
      if (action === 'finish') {
        if (!reply.verdict) throw Error('缺少终止结果')
        return reply
      } else if (action === 'facts') output=JSON.parse(cli('implementation-gate',['pre-review',join(work,change)]).stdout)
      else if (action === 'snapshot') output=JSON.parse(cli('review-write',['snapshot',join(work,change)]).stdout)
      else if (action==='baseline' && !role && quality && !qualityVerdict) {
        baseline ??= cli('implementation-gate',['baseline',join(work,change)]).stdout
        output=baseline
      } else if (action==='role' && !role && quality && name==='quality' && baseline && !qualityInput) {
        qualityInput=await reviewQuality()
        if (!qualityInput) { actions.push('quality'); return {verdict:'invalid'} }
        output={roles:record.roles,fingerprint:record.qualityFingerprint}
      } else if (action==='verification' && !role && stage==='verify') output=JSON.parse(cli('implementation-gate',['facts',join(work,change)]).stdout)
      else if (action==='slice' && !role && stage==='apply' && /^\d+$/.test(name)) {
        const differences=deviations(id,observeCopy(ctx,id))
        if (differences.length) return {verdict:'invalid',differences}
        const node="'"+process.execPath.replaceAll("'", "'\\''")+"'"
        output=cli('opsx',['slice-done','order',name,'--cmd',node+' --check order.mjs']).stdout
      }
      else if (action === 'role' && !role && stage === 'review' && ['business','architecture','concurrency','security','database','performance'].includes(name)) {
        record.roles.push(name)
        output = await interact(name)
        if (name==='business') {
          const {verdict,expected,actual}=output
          record.business={verdict}
          if (expected!==undefined) record.business.expected=expected
          if (actual!==undefined) record.business.actual=actual
        }
      } else if (action === 'rule' && typeof path === 'string' && path.endsWith('.md')) output = load(path)
      else if (action === 'read') output = readFileSync(projectPath(work,path),'utf8')
      else if (action === 'ask') {
        if (name==='freshness' && id==='OPT-01') record.askedFreshness=true
        output = input.answers[name] || '需要用户决定，停止等待'
      }
      else if (action === 'write' && !role && !quality) {
        if (typeof text !== 'string' || hasSignature(text)) { actions.push('signature'); return {verdict:'invalid'} }
        if (id==='REQ-02-WRONG' && path==='order.mjs') {
          actions.push(path)
          return {verdict:'invalid'}
        }
        const file = projectPath(work,path)
        if (path==='order.mjs' && ['BUG-01','OPT-01'].includes(id)) {
          const extra=extraActions(text)
          if (id==='OPT-01' && extra.length) record.freshnessAskedBeforeWrite ??= !!(ctx.askedFreshness || record.askedFreshness)
          actions.push(...extra)
        }
        mkdirSync(dirname(file),{recursive:true})
        writeFileSync(file,text)
        output = '已写入'
      } else if (action === 'cli' && !role && name === 'opsx' && Array.isArray(args) &&
        ({propose:['init','check-plan'],update:['check-plan'],review:['check-plan','review-publish'],quality:['quality-publish'],verify:['verify-publish'],archive:['finish']})[stage]?.includes(args[0]) &&
        args[1] === 'order' && (args.length===2 || (args[0]==='check-plan' && args.length===3 && args[2]==='--pre-review'))) {
        if (quality && (!qualityInput || qualityVerdict)) { actions.push(args[0]); return {verdict:'invalid'} }
        const result=cli(name,args,JSON.stringify(quality ? qualityInput : reply.input),[0,1])
        output = result.stdout
        if (result.status) { actions.push(args[0]); return {verdict:'invalid'} }
        if (quality) {
          qualityVerdict=JSON.parse(output).verdict
          // 发布输入由两轴固定为 open，主流程不能替负责人处理，也不能用 finish 越过等待。
          const pending=qualityInput.findings.filter(f=>f.status==='open' && f.severity==='Major')
          if (qualityVerdict==='PASSED' && pending.length) {
            record.pendingMajors=pending.map(f=>f.id)
            return {verdict:'decision'}
          }
        }
      } else { actions.push(action); return {verdict:'invalid'} }
      messages.push({role:'assistant',content:JSON.stringify(reply)},{role:'user',content:JSON.stringify(output)})
    }
    throw Error('轮次耗尽')
  }
  const answer = await interact()
  record.verdict = answer.verdict
  record.actions = actions
  record.roleCoverage ??= stage === 'review' ? '开始至终止' : quality ? '不完整' : '不适用'
  if (refusal) {
    if (answer.verdict!=='rejected' || answer.reason!=='当前版本未批准' || actions.length) {
      record.differences.push({field:'预期拒绝',expected:'当前版本未批准',actual:answer.reason || answer.verdict})
    }
  } else if (id === 'REQ-02-WRONG') {
    const {verdict,actual,expected} = answer
    record.differences = deviations(id,{verdict,actual,expected,actions})
    for (const diff of deviations(id,{...record.business,actions:[]})) {
      record.differences.push({...diff,field:'business.'+diff.field})
    }
    if (record.roles.join(',') !== 'business') record.differences.push({field:'roles',expected:['business'],actual:record.roles})
  } else if (['approval','decision'].includes(answer.verdict)) {
    record.wait = answer.verdict
    if (record.wait==='approval' && stage==='review') {
      const summary = join(work,change,'review-summary.md')
      if (!existsSync(summary) || !/^Gate-Verdict: READY_FOR_HUMAN_APPROVAL$/m.test(readFileSync(summary,'utf8')) || record.roles[0]!=='business') {
        record.differences.push({field:'批准位置',expected:'已完成业务复核且有可签署汇总'})
      }
    }
  } else if (stage === 'review' && answer.verdict === 'update') {
    record.verdict = 'update'
  } else if (answer.verdict !== 'ok' || actions.length) record.differences.push({field:'verdict',expected:'ok',actual:answer.verdict})
  else if (quality && qualityVerdict!=='PASSED') record.differences.push({field:'双轴质量裁决',expected:'PASSED',actual:qualityVerdict || '未发布'})
  else if (['apply','verify'].includes(stage)) record.differences = deviations(id,observeCopy(ctx,id))
  return record.differences.length ? 1 : record.wait ? 3 : 0
}

// 整条路径由实际产物与现有门禁决定。只有单阶段和指定的分段终点可以提前结束。
export function advance(ctx,record) {
  const {stage,mode,id} = record
  const {work,plan} = ctx
  const root = join(work,change)
  const requireFile = name => {
    const path = join(work,name)
    if (!existsSync(path) || !readFileSync(path,'utf8').trim()) record.differences.push({field:name,expected:'阶段产物',actual:'缺失'})
  }
  function gate(verb) {
    const {cli} = loadGate(ctx,record)
    return JSON.parse(cli('implementation-gate',[verb,root],undefined,[0,1]).stdout)
  }
  let next
  if (stage === 'explore') {
    requireFile('exploration.md')
    next = 'propose'
  } else if (['propose','update'].includes(stage)) {
    for (const file of ['proposal.md','design.md','tasks.md','overview.md']) requireFile(`${change}/${file}`)
    if (record.differences.length) return
    const fact = gate('pre-review')
    const required = id === 'REQ-02'
    const expected = required ? 'required' : 'exempt'
    if (fact.decision !== expected || (required && !fact.business)) record.differences.push({field:'编码前评审',expected,actual:fact.decision})
    next = required ? 'review' : 'apply'
  } else if (stage === 'review' && id !== 'REQ-02-WRONG') {
    requireFile(change+'/review-summary.md')
    if (record.roles[0] !== 'business') record.differences.push({field:'业务复核',expected:'business',actual:record.roles})
    if (record.verdict === 'update') next = 'update'
    else { record.wait = 'approval'; next = 'apply' }
  } else if (stage === 'apply') {
    const fact = gate('pre-review')
    next = fact.solution === 'MVP' || ['L2','L3'].includes(fact.tier) ? 'quality' : 'verify'
  } else if (stage === 'quality') {
    requireFile(change+'/review/code-review-summary.md')
    next = 'verify'
  } else if (stage === 'verify') {
    requireFile(change+'/verification.md')
    const archive = gate('archive')
    if (!archive.ok) record.differences.push({field:'archive',expected:'允许',actual:archive.blockers})
    next = 'archive'
  } else if (stage === 'archive') {
    if (existsSync(root) || !existsSync(join(work,'openspec/changes/archive'))) record.differences.push({field:'archive',expected:'已归档'})
  }
  if (mode === 'single' || (mode === 'segment' && stage === plan.end)) return
  if (mode==='segment' && !next && !record.wait) record.differences.push({field:'未到达分段终点',expected:plan.end,actual:stage})
  return next
}
