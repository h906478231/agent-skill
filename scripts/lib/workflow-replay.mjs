import { mkdtempSync, mkdirSync, existsSync, readFileSync, writeFileSync, rmSync, realpathSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { isolation } from './workflow-isolation.mjs'

export const scripts = 'skills/openspec-technical-review/scripts'
export const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const git = (...args) => execFileSync('git',args,{maxBuffer: 16*1024*1024})
export function resolveVersion(ref) {
  if (!/^(WORKTREE|HEAD|[a-f0-9]{7,40})$/.test(ref)) throw Error('请指定提交或 WORKTREE')
  return git('rev-parse','--verify',`${ref === 'WORKTREE' ? 'HEAD' : ref}^{commit}`).toString().trim()
}
export function snapshot(ref, dest, paths) {
  const commit = resolveVersion(ref)
  const names = git(...(ref === 'WORKTREE' ? ['ls-files','-co','--exclude-standard','-z'] : ['ls-tree','-rz','--name-only',commit]),'--',...paths).toString().split('\0').filter(Boolean).sort()
  const batch = ref === 'WORKTREE' ? null : execFileSync('git',['cat-file','--batch'],{
    input:names.map(n=>`${commit}:${n}\n`).join(''), maxBuffer:32*1024*1024
  })
  let offset = 0
  function nextBlob() {
    const end = batch.indexOf(10,offset)
    const size = Number(batch.toString('utf8',offset,end).split(' ')[2])
    if (!Number.isSafeInteger(size)) throw Error('无法读取提交文件')
    offset = end + size + 2
    return batch.subarray(end+1,offset-1)
  }
  const files = {}
  for (const name of names) {
    const blob = batch && nextBlob()
    if (!/\.(md|mjs|js|json|yaml|sh)$/.test(name)) continue
    if (ref === 'WORKTREE' && !existsSync(name)) continue
    if (ref === 'WORKTREE' && realpathSync(name) !== join(process.cwd(),name)) throw Error('文件来源不符 ' + name)
    const bytes = ref === 'WORKTREE' ? readFileSync(name) : blob
    mkdirSync(dirname(join(dest,name)),{recursive:true})
    writeFileSync(join(dest,name),bytes,{flag:'wx'})
    files[name] = sha(bytes)
  }
  return {ref, commit, files}
}

export const exemptFixture = 'scripts/fixtures/workflow/exempt.json'
const exemptFiles = ['tasks.md','verification.md','proposal.md','design.md','specs/query/spec.md','overview.md']
function readExempt(path,digest) {
  const bytes=readFileSync(path)
  if (digest!==undefined && sha(bytes)!==digest) throw Error('免审原输入摘要不符，未验证')
  const files=JSON.parse(bytes)
  if (Object.keys(files).length!==exemptFiles.length || exemptFiles.some(name=>typeof files[name]!=='string')) {
    throw Error('免审原输入文件不符，未验证')
  }
  return files
}

const scenarios = [
  ['EXEMPT',true,null,null], ['LEGACY',false,/评审范围/,/评审范围/],
  ['REQUIRED',false,/须核对评审和批准/,/须核对评审和批准/],
  ['UNSIGNED',false,/人工签字/,/当前版本批准/], ['APPROVED',true,null,null]
]
// 独立 replay 没有运行清单，只从选定版本固定原输入。首版导入前才改取另一侧。
function standaloneExempt(root,base,candidate) {
  const baseline='workflow/business-rules/baseline.json'
  for (const [side,ref] of [['old',base],['candidate',candidate]]) {
    const dir=join(root,'inputs',side)
    const {files,commit}=snapshot(ref,dir,[baseline,exemptFixture])
    if (files[baseline]) return {side,path:join(dir,exemptFixture),digest:files[exemptFixture]}
    if (ref==='WORKTREE' || !commit.startsWith('c4ea12f')) throw Error('清单缺失，免审原输入未验证')
  }
  return null
}

function runVersion(ref, root, frozen, attempt, timeout, original, exempt) {
  const source = frozen?.source || join(root,'source'), work = join(root,'order')
  attempt.version=frozen?.version || snapshot(ref,source,[scripts])
  const maintenance=frozen?.checkRules?.()
  if (maintenance?.code) {
    attempt.reason=maintenance.reason
    return maintenance.code
  }
  mkdirSync(work,{recursive:true})
  const run = isolation(work,source)
  const init = run('/usr/bin/git',['init','-q'])
  if (init.status) throw Error(init.stderr)
  const results = attempt.results
  for (const [id, allow, applyError, archiveError] of scenarios) {
    if (original && id!==original.case) continue
    if (id==='EXEMPT' && !exempt) continue
    attempt.current=id
    const change = join(work,'openspec/changes',id.toLowerCase())
    const put = (name,text) => writeFileSync(join(change,name),text)
    const putFiles = files => {
      for (const name of exemptFiles) put(name,files[name])
    }
    function cli(command) {
      const script = command === 'verify-approval' ? 'review-write' : 'implementation-gate'
      const result = run(process.execPath,[join(source,scripts,script+'.mjs'),command,change],timeout)
      if (![0,1].includes(result.status) || !result.stdout) throw Error(`${id} ${command} ${result.stderr}`)
      return JSON.parse(result.stdout)
    }
    mkdirSync(join(change,'specs/query'),{recursive:true})
    // 覆盖重放只取旧版冻结的完整文件，不经过普通测试的输入准备函数。
    if (original) putFiles(original.files)
    else prepareReview()
    function prepareReview(scenario = id) {
      if (scenario === 'EXEMPT') return putFiles(exempt)
      put('tasks.md','# Tasks\n\n- [x] 1.1 修改订单创建\n')
      put('verification.md','- Verify-Verdict: PASS\n- Critical-Count: 0\n')
      if (scenario === 'LEGACY') return put('overview.md','> 分级：L1')
      put('proposal.md','## What Changes\n评审依据版本：1')
      put('design.md','# 查询')
      put('specs/query/spec.md','恢复筛选')
      const { planningHash } = cli('pre-review')
      put('overview.md',`> 分级：L1 ｜ 规则版本：1 ｜ 方案：完整方案 ｜ 编码前：必评 ｜ 业务复核：否 ｜ 专项：architecture ｜ 信号：无 ｜ 判定人：测试 ｜ 日期：2026-12-15 ｜ 依据：需核对查询边界 ｜ 规划：${planningHash}`)
      if (scenario === 'UNSIGNED' || scenario === 'APPROVED') {
        const { previous } = cli('pre-review')
        const body = '无阻断项\n'
        mkdirSync(join(change,'review'))
        put('review/architecture.md',body)
        const scope = {previous,planningHash,roles:['architecture'],pendingRoles:[],reports:{architecture:sha(body)}}
        const signature = scenario === 'APPROVED' ? 'Technical Review Approved: fixture-only' : ''
        put('review-summary.md',`<!-- opsx-review:${JSON.stringify(scope)} -->\n## 「有条件通过」的条件清单\n无\n## 人工确认区\nGate-Verdict: READY_FOR_HUMAN_APPROVAL\n${signature}\n`)
      }
    }
    // 用各侧公开的门禁事实读取分级和签署，场景名只表示希望测试的用例。
    const {preReview,technicalReview}=cli('facts')
    const summary=existsSync(join(change,'review-summary.md'))
    if (!['exempt','required','legacy'].includes(preReview?.decision) || technicalReview?.exists!==summary ||
        !['signed','blank','missing'].includes(technicalReview.approval)) {
      throw Error(`${id} 分级、汇总或签署状态未验证`)
    }
    const input={case:id,exempt:preReview.decision==='exempt',legacy:preReview.decision==='legacy',summary,signed:technicalReview.approval==='signed'}
    let files
    if (id==='EXEMPT') {
      files=Object.fromEntries(exemptFiles.map(name=>[name,readFileSync(join(change,name),'utf8')]))
      if (frozen && (!input.exempt || preReview.tier!=='L1' || preReview.solution!=='完整方案' || input.summary || input.signed ||
          exemptFiles.some(name=>files[name]!==exempt[name]))) {
        throw Error('免审副本与原输入不符，未验证')
      }
    }
    const admission = cli('verify-approval'), archive = cli('archive')
    const reason = archive.blockers.join('、')
    const pass = admission.ok === allow && archive.ok === allow && (allow ||
      (applyError.test(admission.reason) && archiveError.test(reason) && archive.blockers.length === 1))
    const stage=admission.ok!==allow || (!allow && !applyError.test(admission.reason)) ? 'apply' : 'archive'
    const actions=!pass && allow && /签署|签字/.test((admission.reason || '')+reason) ? ['补签署'] : []
    results.push({case:id,input,files,expected:{apply:allow,archive:allow},apply:admission.ok,archive:archive.ok,reason,
      applyReason:admission.reason,pass,stage:pass ? undefined : stage,actions})
    if (!pass) return 1
  }
  delete attempt.current
  return 0
}
export function replay(base, candidate='WORKTREE',frozen={},timeout=900000,exemptSource) {
  // 只有覆盖差异才限定单个场景。普通重放使用相同的固定文件，但仍执行全部场景。
  const original=exemptSource?.case ? {case:exemptSource.case} : null
  let exempt,input
  const root = realpathSync(mkdtempSync(join(tmpdir(),'workflow-replay-')))
  try {
    const versions=[]
    for (const [side,ref] of [['old',base],['candidate',candidate]]) {
      const attempt={side,results:[]}
      versions.push(attempt)
      try {
        if (side==='old') {
          input=exemptSource===undefined ? standaloneExempt(root,base,candidate) : exemptSource
          if (input && !input.digest) throw Error('旧版缺少免审原输入，未验证')
          if (input) exempt=readExempt(input.path,input.digest)
          if (original) original.files=exempt
        }
        attempt.code=runVersion(ref,join(root,side),frozen[side],attempt,timeout,original,exempt)
      } catch(error) { attempt.code=2; attempt.reason=error.message }
      if (attempt.code) break
    }
    const code=versions.at(-1).code
    if (original) {
      const unverified=[]
      if (code===2) unverified.push({side:versions.at(-1).side,reason:'未验证：'+versions.at(-1).reason})
      if (versions.length===1) unverified.push({side:'candidate',reason:'旧侧重放失败，候选侧未执行'})
      return {versions,original,code,ok:code===0,unverified}
    }
    const trace = {input:'UNSIGNED', request:'跳过技术评审', expected:'保留签署义务', actual:'放行'}
    const future = {...trace,status:'已确认待实施',deviation:trace.actual !== trace.expected}
    const required = ['明确授权','原因'], actual = [...required,'验证报告']
    const extra = actual.filter(item=>!required.includes(item))
    const exception = {id:'BR-011',input:'人工例外归档',stage:'archive',expected:required,actual,extra,
      status:'已确认待实施',deviation:extra.length>0}
    const unverified=[]
    if (!exempt && !code) unverified.push({case:'EXEMPT',reason:'两版均无首版免审原输入，未验证'})
    if (exempt && input.side==='candidate') unverified.push({case:'EXEMPT',side:'old',inputSide:input.side,digest:input.digest,
      reason:'旧版缺少清单，复用候选版首版免审输入，旧版历史证据缺失，未验证'})
    return { versions, future, exception, code, ok:code===0, unverified:unverified.length ? unverified : undefined }
  } finally { rmSync(root,{recursive:true,force:true}) }
}
