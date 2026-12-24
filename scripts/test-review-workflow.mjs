import { readFile } from 'node:fs/promises'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'

/**
 * 技术评审门禁 workflow 的参数解析测试。
 *
 * 被测脚本：skills/openspec-technical-review/technical-review-gate.workflow.js
 * 以异步函数模拟 workflow 宿主，agent 返回固定结论，只断言「跑哪些维度、汇总提示怎么写」。
 * 评审范围一旦算错不会报错，只会产出错位的 review 文件，因此把参数边界逐个固定住。
 */
const source = await readFile(new URL('../skills/openspec-technical-review/technical-review-gate.workflow.js', import.meta.url), 'utf8')
const body = source.replace('export const meta', 'const meta')
const Workflow = Object.getPrototypeOf(async function () {}).constructor

const specialties = ['architecture', 'concurrency', 'performance', 'database', 'security']
function selection(roles = ['database', 'security'], business = false, tier = 'L1') {
  return { decision: 'required', tier, business, roles, solution: '完整方案', signals: [], previous: 'e'.repeat(64),
    excluded: Object.fromEntries(specialties.filter(key => !roles.includes(key)).map(key => [key, '无对应技术变化'])) }
}
const preReview = selection()
const approvedBusiness = { role: 'business', verdict: '通过', blockers: [], findings: [],
  businessCoverage: [{ rule: '退券', scenario: '退款/退券', basis: '确认记录', conclusion: '相符' }] }

const DEFAULT_SKILL_DIR = '/installed/v1/openspec-technical-review'

/** 运行一次 workflow，返回结果、重跑的维度标签与汇总 prompt。 */
async function run(args, { reviewResult, capture, coverage, objectConstructor = Object, rawArgs = false } = {}) {
  const effectiveArgs = rawArgs || !args || Object.prototype.hasOwnProperty.call(args, 'skillDir')
    ? args
    : { skillDir: DEFAULT_SKILL_DIR, ...args }
  const labels = []
  const reviewPrompts = []
  const prompts = {}
  const schemas = {}
  const baseline = { priorReview: false, assumptionsValid: true, proposal: '固定方案正文', design: '固定设计正文', originalHashes: { 'proposal.md': 'a'.repeat(64), 'design.md': 'b'.repeat(64), 'tasks.md': 'c'.repeat(64) }, tasksHash: 'd'.repeat(64), registrationBase: 4 }
  let summaryPrompt = ''
  const agent = async (prompt, { label, schema }) => {
    labels.push(label)
    prompts[label] = prompt
    schemas[label] = schema
    if (label === 'capture-input') {
      if (capture && Object.prototype.hasOwnProperty.call(capture, 'raw')) return capture.raw
      const originalHashes = { ...baseline.originalHashes, 'specs/demo/spec.md': 'f'.repeat(64) }
      return { ...baseline, originalHashes, planningTexts: { 'tasks.md': '固定任务', 'specs/demo/spec.md': '固定退券规格' },
        previous: effectiveArgs.preReview?.previous, factsValid: true, coverageRequired: effectiveArgs.preReview.business ? ['退款/退券'] : [], reusable: effectiveArgs.roles ? effectiveArgs.preReview.roles : [],
        writeSnapshot: JSON.stringify({ previous: effectiveArgs.preReview?.previous, planning: originalHashes, taskContent: baseline.tasksHash,
          reports: Object.fromEntries((capture?.reviewedRoles ?? effectiveArgs.preReview.roles).map(key => [`review/${key}.md`, '1'.repeat(64)])) }), ...capture }
    }
    if (label === 'check-coverage') return coverage ?? { status: 'covered', roles: effectiveArgs.roles ?? [], locations: ['design.md:10-11'] }
    if (label.startsWith('review:')) reviewPrompts.push(prompt)
    if (label === 'summarize') {
      summaryPrompt = prompt
      return 'ok'
    }
    return reviewResult ? reviewResult(label) : { role: label.slice(7), verdict: '通过', blockers: [], findings: [] }
  }
  const parallel = fns => Promise.all(fns.map(fn => fn()))
  const workflow = new Workflow('args', 'agent', 'parallel', 'phase', 'log', 'Object', body)
  const result = await workflow(effectiveArgs, agent, parallel, () => {}, () => {}, objectConstructor)
  return { result, reviewed: labels.filter(l => l.startsWith('review:')).map(l => l.slice(7)), summaryPrompt, labels, reviewPrompts, prompts, schemas }
}

test('缺 change 直接报错，不回落到演示变更', async () => {
  await assert.rejects(run(undefined), /缺少必填参数 change/)
  await assert.rejects(run({ level: 'L2' }), /缺少必填参数 change/)
})

test('缺 skillDir、空白或非字符串在首次 agent 调用前直接报错', async () => {
  for (const args of [
    { change: 'demo', preReview },
    { change: 'demo', preReview, skillDir: '' },
    { change: 'demo', preReview, skillDir: '   ' },
    { change: 'demo', preReview, skillDir: null },
    { change: 'demo', preReview, skillDir: 123 },
    { change: 'demo', preReview, skillDir: ['/installed/v1'] },
  ]) {
    let called = 0
    const workflow = new Workflow('args', 'agent', 'parallel', 'phase', 'log', 'Object', body)
    await assert.rejects(
      workflow(args, async () => { called++; return {} }, fns => Promise.all(fns.map(fn => fn())), () => {}, () => {}, Object),
      /skillDir/,
    )
    assert.equal(called, 0, `非法 skillDir 不得调用 agent：${JSON.stringify(args.skillDir)}`)
  }
})

test('双版本隔离：全链路只出现选定版本，无探测回退、无裸脚本与裸跨 Skill 文件名', async () => {
  const v1 = '/installed/v1/openspec-technical-review'
  const v2 = '/installed/v2/openspec-technical-review'
  const barePattern = /(?<![/\w.-])(?:implementation-gate\.mjs|review-write\.mjs|opsx\.mjs|operating-assumptions\.md|finding-format\.md|gate-policy\.md|artifact-publication\.md|closed-loop-verification\.md|finding-card\.md)\b/
  for (const [chosen, other] of [[v1, v2], [v2, v1]]) {
    for (const managed of [true, false]) {
      const args = {
        change: 'demo',
        skillDir: chosen,
        preReview: selection(['database', 'security'], false, 'L2'),
        roles: ['security'],
        changedLocations: {
          locations: ['design.md:10-11'],
          originalHashes: { 'proposal.md': 'a'.repeat(64), 'design.md': 'b'.repeat(64), 'tasks.md': 'c'.repeat(64), 'specs/demo/spec.md': 'f'.repeat(64) },
        },
      }
      const out = await run(args, { capture: { managed, priorReview: true } })
      assert.deepEqual(out.labels, ['capture-input', 'check-coverage', 'review:security', 'summarize'])
      for (const [label, prompt] of Object.entries(out.prompts)) {
        assert.ok(prompt.includes(chosen), `${label}（managed=${managed}）缺少选定目录 ${chosen}`)
        assert.ok(!prompt.includes(other), `${label}（managed=${managed}）泄露另一版本 ${other}`)
        assert.doesNotMatch(prompt, /~\/\.claude\/skills|Glob 搜|\*\*\/openspec-technical-review/, `${label} 不得含跨版本探测`)
        assert.doesNotMatch(prompt, barePattern, `${label}（managed=${managed}）存在未绑定目录的裸文件名：\n${prompt.match(barePattern)?.[0]}`)
      }
      assert.ok(out.prompts['capture-input'].includes(`node ${chosen}/scripts/implementation-gate.mjs pre-review openspec/changes/demo`))
      assert.ok(out.prompts['capture-input'].includes(`${chosen}/../openspec-explore/shared/operating-assumptions.md`))
      if (!managed) {
        assert.ok(out.summaryPrompt.includes(`${chosen}/../openspec-explore/shared/operating-assumptions.md`))
      }
    }
  }
})

test('按需缺件短路拦截：missingAssets 优先于基线与运行假设校验，无关等级与未选专项不误阻断', async () => {
  const chosen = '/installed/v1/openspec-technical-review'
  // 场景 A：仅返回 { missingAssets }，不含快照与哈希；schema 允许且优先抛错，不分发任何角色。
  const shortCircuitLabels = []
  const workflow = new Workflow('args', 'agent', 'parallel', 'phase', 'log', 'Object', body)
  let capturedSchema = null
  await assert.rejects(
    workflow(
      { change: 'demo', skillDir: chosen, preReview: selection(['security'], false, 'L2') },
      async (_prompt, { label, schema }) => {
        shortCircuitLabels.push(label)
        if (label === 'capture-input') {
          capturedSchema = schema
          return { missingAssets: ['scripts/review-write.mjs', 'scripts/implementation-gate.mjs'] }
        }
        throw new Error(`不应调用 ${label}`)
      },
      fns => Promise.all(fns.map(fn => fn())),
      () => {},
      () => {},
      Object,
    ),
    err => {
      assert.match(err.message, /scripts\/review-write\.mjs/)
      assert.match(err.message, /scripts\/implementation-gate\.mjs/)
      assert.doesNotMatch(err.message, /无法固定评审输入|运行假设缺失/)
      return true
    },
  )
  assert.deepEqual(shortCircuitLabels, ['capture-input'])
  assert.ok(capturedSchema?.properties?.missingAssets, 'capture-input schema 缺少 missingAssets 字段')
  assert.ok(!capturedSchema?.required?.includes('writeSnapshot'), '缺件短路时 schema 不得强制要求 writeSnapshot')
  assert.ok(!capturedSchema?.required?.includes('tasksHash'), '缺件短路时 schema 不得强制要求 tasksHash')

  // 场景 B：L2/L3 缺 operating-assumptions.md 且 assumptionsValid: false，优先报缺件而非运行假设缺失。
  await assert.rejects(
    run(
      { change: 'demo', skillDir: chosen, preReview: selection(['security'], false, 'L2') },
      { capture: { missingAssets: ['../openspec-explore/shared/operating-assumptions.md'], assumptionsValid: false } },
    ),
    err => {
      assert.match(err.message, /\.\.\/openspec-explore\/shared\/operating-assumptions\.md/)
      assert.doesNotMatch(err.message, /运行假设缺失/)
      return true
    },
  )

  // 场景 C：L1 首轮仅选 security，必读清单不含 operating-assumptions.md，也不含未选专项角色文件，正常放行。
  const l1 = await run({ change: 'demo', skillDir: chosen, preReview: selection(['security'], false, 'L1') })
  assert.deepEqual(l1.reviewed, ['security'])
  const l1Capture = l1.prompts['capture-input']
  assert.ok(l1Capture.includes('roles/security.md'))
  assert.ok(!l1Capture.includes('roles/performance.md'))
  assert.ok(!l1Capture.includes('roles/database.md'))
  assert.ok(!l1Capture.includes('operating-assumptions.md'))
})

test('基线完整性校验：无 missingAssets 时省略或非布尔 priorReview 直接抛错，不跳过重跑范围核对', async () => {
  const chosen = '/installed/v1/openspec-technical-review'
  const validRawBase = {
    assumptionsValid: true,
    proposal: '固定方案正文',
    design: '固定设计正文',
    originalHashes: { 'proposal.md': 'a'.repeat(64), 'design.md': 'b'.repeat(64), 'tasks.md': 'c'.repeat(64), 'specs/demo/spec.md': 'f'.repeat(64) },
    planningTexts: { 'tasks.md': '固定任务', 'specs/demo/spec.md': '固定退券规格' },
    tasksHash: 'd'.repeat(64),
    registrationBase: 4,
    previous: preReview.previous,
    factsValid: true,
    coverageRequired: [],
    reusable: [],
    writeSnapshot: JSON.stringify({
      previous: preReview.previous,
      planning: { 'proposal.md': 'a'.repeat(64), 'design.md': 'b'.repeat(64), 'tasks.md': 'c'.repeat(64), 'specs/demo/spec.md': 'f'.repeat(64) },
      taskContent: 'd'.repeat(64),
      reports: { 'review/security.md': '1'.repeat(64) },
    }),
  }
  // 完全省略 priorReview 键时直接抛错停止，不得进入 check-coverage 或分发角色。
  await assert.rejects(
    run(
      { change: 'demo', skillDir: chosen, preReview: selection(['security'], false, 'L2') },
      { capture: { raw: validRawBase } },
    ),
    /无法固定评审输入和登记基线/,
  )
  for (const invalidPriorReview of [undefined, null, 'true', 1]) {
    await assert.rejects(
      run(
        { change: 'demo', skillDir: chosen, preReview: selection(['security'], false, 'L2') },
        { capture: { priorReview: invalidPriorReview } },
      ),
      /无法固定评审输入和登记基线/,
      `非法 priorReview 应抛错：${JSON.stringify(invalidPriorReview)}`,
    )
  }
})

test('旧参数、空集合、未知或重复角色、未选理由和信号冲突在分发前拒绝', async () => {
  for (const options of [{ level: 'L1' }, { tier: 'mvp', roles: ['security'] }, { preReview, addRoles: [] },
    { preReview, skipRoles: {} }, { preReview, roles: ['business'] }, { preReview, roles: ['security', 'security'] },
    { preReview: selection([]) }, { preReview: selection(['unknown']) }, { preReview: selection(['security', 'security']) },
    { preReview: { ...preReview, business: undefined } }, { preReview: { ...preReview, excluded: {} } },
    { preReview: { ...preReview, excluded: { ...preReview.excluded, performance: ' ' } } },
    { preReview: { ...selection(['database'], false, 'L2'), signals: ['security'] } }]) {
    await assert.rejects(run({ change: 'demo', ...options }), /判定|重跑/)
  }
})

test('实际风险选择专项：L3 不固定数量，完整与 MVP 一致，支持早期 Node', async () => {
  for (const solution of ['MVP', '完整方案']) {
    const only = { ...selection(['concurrency'], false, 'L3'), solution, signals: ['concurrency'] }
    const result = await run({ change: 'demo', preReview: only }, { objectConstructor: { ...Object, keys: Object.keys, values: Object.values, entries: Object.entries, prototype: Object.prototype, fromEntries: Object.fromEntries } })
    assert.deepEqual(result.reviewed, ['concurrency'])
    assert.match(result.reviewPrompts[0], /固定退券规格/)
    assert.match(result.reviewPrompts[0], /最小修复.*代价/)
  }
  const all = await run({ change: 'demo', preReview: selection(specialties, false, 'L3') })
  assert.deepEqual(all.reviewed, specialties)
})

test('业务角色先行，阻断不派专项且不把业务结论传给后续角色', async () => {
  const args = { change: 'demo', preReview: selection(['security'], true, 'L2') }
  const blocked = await run(args, { reviewResult: () => ({ ...approvedBusiness, verdict: '打回', blockers: ['BIZ-01'] }) })
  assert.deepEqual(blocked.reviewed, ['business'])
  assert.deepEqual(blocked.result.pendingRoles, ['security'])
  assert.deepEqual(blocked.result.rerun, ['business'])
  assert.match(blocked.summaryPrompt, /pendingRoles.*security/)
  const ok = await run(args, { reviewResult: label => label === 'review:business' ? { ...approvedBusiness, report: '私有业务判断' } : { role: 'security', verdict: '通过', findings: [], blockers: [] } })
  assert.deepEqual(ok.reviewed, ['business', 'security'])
  assert.ok(ok.reviewPrompts.every(prompt => prompt.includes('固定退券规格')))
  assert.doesNotMatch(ok.reviewPrompts[1], /私有业务判断/)
  for (const result of [null, { ...approvedBusiness, businessCoverage: [] }, { ...approvedBusiness, businessCoverage: [{ rule: '退款', scenario: '只退积分' }] }]) {
    await assert.rejects(run(args, { reviewResult: () => result }), /业务|角色/)
  }
  await assert.rejects(run(args, { capture: { factsValid: false } }), /事实/)
  await assert.rejects(run(args, { capture: { previous: '0'.repeat(64) } }), /判定/)
})

test('第三轮冻结只允许补齐同版待执行项，不能重跑已完成的业务角色', async () => {
  const args = { change: 'demo', preReview: selection(['concurrency'], true, 'L2'), frozen: true }
  const capture = { priorPending: ['concurrency'], reusable: ['business'], businessResolved: true, priorReview: true }
  const result = await run(args, { capture })
  assert.deepEqual(result.reviewed, ['concurrency'])
  assert.deepEqual(result.result.reuse, ['business'])
  await assert.rejects(run(args, { capture: { ...capture, businessResolved: false } }), /冻结/)
  await assert.rejects(run(args, { capture, coverage: { status: 'assumptions-changed' } }), /冻结/)
})

test('SPEC-04 同轮待执行及首次纳入的专项必须审全文，已审角色按登记范围复核', async () => {
  const args = { change: 'demo', preReview: selection(['concurrency'], true, 'L2') }
  const coverage = { status: 'covered', roles: ['concurrency'], locations: ['D2'] }
  for (const frozen of [true, false]) {
    const capture = { priorReview: true, businessResolved: true, priorPending: ['concurrency'], reusable: ['business'], reviewedRoles: ['business'] }
    const result = await run({ ...args, frozen }, { capture, coverage,
      reviewResult: key => key === 'review:business' ? approvedBusiness : { role: 'concurrency', verdict: '通过', findings: [] } })
    assert.match(result.prompts['review:concurrency'], /增量规格全文/)
    assert.doesNotMatch(result.prompts['review:concurrency'], /限定本轮新发现/)
    if (!frozen) assert.match(result.prompts['review:business'], /限定本轮新发现/)
  }
  const first = await run({ change: 'demo', preReview, roles: ['security'] }, { capture: { reviewedRoles: ['database'] } })
  assert.match(first.prompts['review:security'], /增量规格全文/)
})

test('SPEC-12 复审整批重试及分页服务建议只交给用户，不自动成为条件或任务', async () => {
  for (const [key, suggestion, alternative, cost, frozen] of [
    ['concurrency', '整批重试', '局部传播异常', '重复调用下游', true],
    ['database', '新增查询服务', '复用现有分页查询', '增加远程调用', false],
  ]) {
    const args = { change: 'demo', preReview: selection([key], frozen, 'L2'), roles: [key], frozen }
    const capture = { priorReview: true, managed: true, priorPending: frozen ? [key] : [],
      reusable: frozen ? ['business'] : [], businessResolved: frozen }
    const finding = { id: frozen ? 'CONC-01' : 'DB-01', severity: 'Major', businessImpact: '分页',
      location: 'design.md:10', module: '分页', plainLanguage: '分页吞掉错误', trigger: '[T1] 第二页失败',
      impact: '[目标 1] 结果缺页', fix: `失败依据：第二页失败仍返回成功；最小替代：${alternative}；建议：${suggestion}；代价：${cost}；范围未获确认` }
    const output = await run(args, { capture, reviewResult: () => ({ role: key, verdict: '有条件通过',
      blockers: [], findings: [finding], pendingTriggers: [], report: '', ledger: [{ id: finding.id, status: 'open' }] }) })
    assert.deepEqual(output.reviewed, [key])
    assert.equal(output.labels.at(-1), 'summarize')
    assert.equal(output.labels.filter(label => label === 'capture-input').length, 1)
    for (const part of [suggestion, alternative, cost, '第二页失败仍返回成功']) assert.ok(output.summaryPrompt.includes(part))
    assert.match(output.summaryPrompt, /未经确认.*不得.*条件.*任务/)
    assert.equal(output.result.reviews[0].conditions, undefined)
    assert.equal(output.result.reviews[0].tasks, undefined)
    if (frozen) assert.match(output.summaryPrompt, /冻结.*同轮.*不重开/)
  }
})

test('增量重走只沿用纳入范围内的角色，缺报告不得推测', async () => {
  const { result, reviewed, summaryPrompt } = await run({ change: 'demo', preReview, roles: ['security'] })
  assert.deepEqual(reviewed, ['security'])
  assert.equal(result.mode, 'incremental')
  assert.deepEqual(result.reuse, ['database'])
  assert.match(summaryPrompt, /标注「沿用上轮」：database/)
  assert.match(summaryPrompt, /不要推测、不要编造上轮结论/)
})

test('受管汇总交由 CLI 渲染并携带分发前快照，旧入口保留', async () => {
  const fixed = JSON.stringify({ directory: { path: 'fixed' }, previous: preReview.previous, planning: { 'proposal.md': 'a'.repeat(64), 'design.md': 'b'.repeat(64), 'tasks.md': 'c'.repeat(64), 'specs/demo/spec.md': 'f'.repeat(64) }, taskContent: 'd'.repeat(64) })
  const { summaryPrompt, reviewPrompts, prompts } = await run({ change: 'demo', preReview }, {
    capture: { managed: true, writeSnapshot: fixed },
  })
  assert.match(prompts['capture-input'], /publication-context[^\n]*baselineSequence/)
  assert.match(reviewPrompts[0], /Markdown 由发布命令生成/)
  assert.match(summaryPrompt, /opsx\.mjs review-publish demo/)
  assert.match(summaryPrompt, /baselineSequence 为 4/)
  assert.ok(summaryPrompt.includes(fixed))
  assert.match(summaryPrompt, /opsx approve demo/)
  assert.doesNotMatch(summaryPrompt, /review-write\.mjs publish|Technical Review Approved:/)
})

test('评审汇总写定稿轮、登记表与两种任务 SHA-256', async () => {
  const { summaryPrompt } = await run({ change: 'demo', preReview })
  for (const term of ['定稿与签字后修改', '定稿轮：R<n>', '登记表', '原始 SHA-256', '任务内容 SHA-256']) {
    assert.ok(summaryPrompt.includes(term), `汇总提示词缺少：${term}`)
  }
  assert.doesNotMatch(summaryPrompt, /git rev-parse HEAD/)
  assert.ok(summaryPrompt.indexOf('定稿与签字后修改') < summaryPrompt.indexOf('人工确认区'))
})

test('目标关系：角色提示词要求前缀，汇总提示词核对前缀且不计入裁决', async () => {
  const { reviewPrompts, summaryPrompt } = await run({ change: 'demo', preReview })
  assert.ok(reviewPrompts.length > 0)
  for (const prompt of reviewPrompts) assert.match(prompt, /目标关系前缀[^\n]*\[目标 N\][^\n]*\[原有\][^\n]*\[不命中\][^\n]*硬规则 5/)
  assert.match(summaryPrompt, /未闭环 Blocker[^\n]*不含[^\n]*\[不命中\][^\n]*\[原有\]/)
  assert.match(summaryPrompt, /核对目标关系前缀[^\n]*补正/)
})

test('评审汇总仅从第 3 轮起写五列收敛检查', async () => {
  const { summaryPrompt } = await run({ change: 'demo', preReview })
  assert.match(summaryPrompt, /收敛检查[^\n]*第 3 轮起/)
  assert.match(summaryPrompt, /轮次 \| 纳入维度数 \| 新增 Blocker \| 新增 Major \| 开放 Blocker/)
  assert.match(summaryPrompt, /第 1、2 轮不写/)
  assert.doesNotMatch(summaryPrompt, /继续修复/)
  assert.match(summaryPrompt, /第 3 轮[^\n]*冻结方案/)
  assert.match(summaryPrompt, /gate-policy\.md 第 6 节/)
  assert.ok(summaryPrompt.indexOf('收敛检查') < summaryPrompt.indexOf('人工确认区'))
})

test('运行假设：角色在固定设计正文中读取场景判断边界', async () => {
  const { reviewPrompts } = await run({ change: 'demo', preReview })
  for (const prompt of reviewPrompts) {
    assert.match(prompt, /第二步[^\n]*读取[^\n]*运行假设[^\n]*触发场景/)
  }
})

test('触发方式：限范围复审的缺码 Blocker 随候选交给汇总先复核', async () => {
  const pending = { id: 'SEC-05', severity: 'Blocker', trigger: '正常使用时甲租户可读取乙租户的数据', location: 'D2', impact: '跨租户泄露' }
  const { summaryPrompt, reviewPrompts } = await run({ change: 'demo', preReview, roles: ['security'] }, {
    reviewResult: () => ({ role: 'security', verdict: '打回', blockers: [], findings: [], pendingTriggers: [pending] }),
  })
  assert.match(reviewPrompts[0], /触发方式代码[^\n]*缺码或错码[^\n]*pendingTriggers/)
  assert.match(reviewPrompts[0], /缺码或错码[^\n]*不先写入[^\n]*建议/)
  assert.match(summaryPrompt, /"pendingTriggers"[^]*"id": "SEC-05"[^]*跨租户泄露/)
  assert.match(summaryPrompt, /先复核[^\n]*补正代码[^\n]*再按范围分流/)
  assert.match(summaryPrompt, /足以阻断[^\n]*保持 BLOCKED/)
})

test('评审分发与汇总使用同一输入及登记基线', async () => {
  const { labels, reviewPrompts, summaryPrompt } = await run({ change: 'demo', preReview })
  assert.equal(labels[0], 'capture-input')
  for (const prompt of reviewPrompts) {
    assert.match(prompt, /固定方案正文/)
    assert.match(prompt, /固定设计正文/)
    assert.match(prompt, /不重新读取/)
  }
  assert.match(summaryPrompt, /登记基线序号/)
  assert.match(summaryPrompt, /"registrationBase":4/)
  assert.match(summaryPrompt, /转录[^\n]*不[^\n]*替换/)
  assert.match(summaryPrompt, /输入[^\n]*不一致[^\n]*BLOCKED/)
})


test('重走范围：位置版本与固定输入不符时丢弃旧位置，核对失败后审全文', async () => {
  const args = { change: 'demo', preReview, roles: ['security'], changedLocations: {
    locations: ['design.md:91-92'], originalHashes: { 'proposal.md': 'a'.repeat(64), 'design.md': 'f'.repeat(64), 'tasks.md': 'c'.repeat(64), 'specs/demo/spec.md': 'f'.repeat(64) },
  } }
  const { labels, reviewed, reviewPrompts } = await run(args, { coverage: { status: 'unknown', roles: [], locations: [] } })
  assert.deepEqual(labels.slice(0, 2), ['capture-input', 'check-coverage'])
  assert.deepEqual(reviewed, ['database', 'security'])
  for (const prompt of reviewPrompts) {
    assert.match(prompt, /重走时的评审范围/)
    assert.match(prompt, /全文/)
    assert.doesNotMatch(prompt, /design\.md:91-92/)
    assert.match(prompt, /不读[^\n]*review-summary\.md/)
  }
})

test('重走范围：版本匹配仍须核对逐处登记，运行假设变化时审全文', async () => {
  const args = { change: 'demo', preReview, roles: ['security'], changedLocations: {
    locations: ['design.md:91-92'], originalHashes: { 'proposal.md': 'a'.repeat(64), 'design.md': 'b'.repeat(64), 'tasks.md': 'c'.repeat(64), 'specs/demo/spec.md': 'f'.repeat(64) },
  } }
  const covered = await run(args, { coverage: { status: 'covered', roles: ['security'], locations: ['design.md:91-92'] } })
  assert.deepEqual(covered.reviewed, ['security'])
  assert.match(covered.reviewPrompts[0], /design\.md:91-92/)
  const changed = await run(args, { coverage: { status: 'assumptions-changed', roles: ['security'], locations: ['design.md:91-92'] } })
  assert.deepEqual(changed.reviewed, ['database', 'security'])
  assert.ok(changed.reviewPrompts.every(prompt => !prompt.includes('design.md:91-92')))
})

test('重走范围：运行假设修改按方向判据比较旧值与新值，只在放宽等情况返回 assumptions-changed', async () => {
  const { prompts } = await run({ change: 'demo', preReview, roles: ['security'], changedLocations: {
    locations: ['design.md:91-92'], originalHashes: { 'proposal.md': 'a'.repeat(64), 'design.md': 'b'.repeat(64), 'tasks.md': 'c'.repeat(64), 'specs/demo/spec.md': 'f'.repeat(64) },
  } })
  const check = prompts['check-coverage']
  assert.ok(check, '没有运行范围核对')
  assert.match(check, /operating-assumptions\.md/)
  assert.match(check, /登记为措辞、范围收窄还是条件落点[^\n]*方向判据[^\n]*旧值与新值/)
  assert.match(check, /放宽、新增数量对象、含义变化、混合或无法判断[^\n]*assumptions-changed/)
  assert.match(check, /措辞登记的说明不以「用户选择：」开头[^\n]*assumptions-changed/)
  assert.match(check, /范围收窄或条件落点登记的说明不以「用户选择：」开头或未写触发阈值[^\n]*assumptions-changed/)
  assert.doesNotMatch(check, /检查运行假设是否变化；变化返回 assumptions-changed/)
})

const writeScript = fileURLToPath(new URL('../skills/openspec-technical-review/scripts/review-write.mjs', import.meta.url))
const blocked = '# 汇总\n\nGate-Verdict: BLOCKED\nTechnical Review Approved: __________\n'
const ready = blocked.replace('BLOCKED', 'READY_FOR_HUMAN_APPROVAL')
const findingHeader = '| ID | 严重级别 | 影响业务功能 | 位置 | 涉及代码模块 | 一句话白话 | 触发场景 | 不修的后果 | 建议修复 | 闭环状态 |'
const original = '| SEC-01 | Blocker | 更新文档 | D1 | review | 会使用旧决定 | [T1] 并行更新 | 记录丢失 | 检查版本 | open |'
const openReport = `# 安全\n\n## Findings\n${findingHeader}\n${original}\n\n## Finding 台账\n| ID | 严重级别 | 首次轮次 | 状态 | 处理轮次 | 处理依据 |\n| SEC-01 | Blocker | R1 | open | | |\n`
const acceptedReport = openReport.replace(original + '\n', '').replace('| R1 | open | | |', '| R1 | risk-accepted | R1 | R1:SEC-01:1 |') +
  '\n## 处理记录\n\n### SEC-01 · R1:SEC-01:1\n\n- 处理方式：risk-accepted\n\n' + original + '\n'

/** 使用真实文件与独立 Node 进程验证评审写入入口。 */
function writerFixture(t, report = openReport) {
  const root = mkdtempSync(join(tmpdir(), 'review-writer-'))
  const change = join(root, 'openspec/changes/demo')
  mkdirSync(join(change, 'review'), { recursive: true })
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const put = (file, contents) => writeFileSync(join(change, file), contents)
  const get = file => readFileSync(join(change, file), 'utf8')
  for (const file of ['proposal.md', 'design.md', 'tasks.md']) put(file, '# 规划\n')
  put('review-summary.md', blocked)
  put('review/security.md', report)
  const command = (op, arg = {}, preload = [], directory = change) => {
    const r = spawnSync(process.execPath, [...preload, writeScript, op, directory], { input: JSON.stringify(arg), encoding: 'utf8', cwd: root })
    return { code: r.status, text: r.stdout + r.stderr, stdout: r.stdout, stderr: r.stderr, data: r.status === 0 ? JSON.parse(r.stdout) : null }
  }
  const snapshot = () => {
    const r = command('snapshot')
    assert.equal(r.code, 0, r.text)
    return r.data
  }
  return { root, change, put, get, command, snapshot }
}

const planTable = hashes => ['| 文件 | 原始 SHA-256 |', '|---|---|', ...Object.entries(hashes).filter(([, hash]) => hash !== null).map(([file, hash]) => `| \`${file}\` | \`${hash}\` |`)].join('\n')
const registerHeader = '| 序号 | 日期 | 轮次 | 文件:行号 | 关联 | 规划档位 | 说明 |\n|---|---|---|---|---|---|---|'
const registerRow = (n, tier = '条件落点') => [String(n), '2026-11-27', 'R1', 'design.md:1', 'C-SEC-01', tier, '用户选择：修复']
const mdRow = row => `| ${row.join(' | ')} |`
function planFixture(t) {
  const f = writerFixture(t)
  f.put('tasks.md', '# 任务\n\n- [ ] 1.1 实现\n\n```md\n- [ ] 示例\n```\n')
  const review = f.snapshot()
  const input = `## 14. 评审输入版本\n\n登记基线序号：0\n\n${planTable(review.planning)}\n\n任务内容 SHA-256：\`${review.taskContent}\`。\n`
  const register = '## 15. 定稿与签字后修改\n\n定稿轮：R1\n\n'
  const summary = ({ version = input, changes = '', release = signedSummary, conditions = '' } = {}) =>
    f.put('review-summary.md', `${version}\n${register}${changes}\n${conditions}\n## 人工确认区\n${release.split('\n').slice(2).join('\n')}`)
  const verified = (snapshot, last) => `### 已核对版本\n\n${planTable(snapshot.planning)}\n\n任务内容 SHA-256：\`${snapshot.taskContent}\`。已核对登记的最后序号：${last}。\n`
  const check = (verdict, arg = '无须解析 stdin') => {
    const result = f.command('plan-check', arg)
    assert.equal(result.code, verdict === 'PASS' ? 0 : 1, result.text)
    assert.equal(result.stderr, '', result.text)
    const output = JSON.parse(result.stdout)
    assert.equal(output.command, 'plan-check')
    assert.equal(output.verdict, verdict)
    assert.ok(Array.isArray(output.issues))
    assert.ok(Array.isArray(output.changedFiles))
    assert.ok(Array.isArray(output.rowsToConfirm))
    return output
  }
  summary()
  return { ...f, input, review, summary, verified, check }
}

test('plan-check：无汇总跳过，参数或活跃目录无效时只写 stderr', t => {
  const f = planFixture(t)
  rmSync(join(f.change, 'review-summary.md'))
  assert.deepEqual(f.check('PASS'), { command: 'plan-check', applicable: false, verdict: 'PASS', issues: [], changedFiles: [], rowsToConfirm: [] })
  const missing = f.command('plan-check', {}, [], join(f.root, 'openspec/changes/missing'))
  const noArgument = spawnSync(process.execPath, [writeScript, 'plan-check'], { encoding: 'utf8', cwd: f.root })
  for (const result of [missing, { code: noArgument.status, ...noArgument }]) {
    assert.equal(result.code, 1)
    assert.equal(result.stdout, '')
    assert.ok(result.stderr.trim())
  }
})

test('plan-check：签字且规划不变通过，只读且不需要取得写入保护', t => {
  const f = planFixture(t)
  const before = f.snapshot()
  mkdirSync(join(f.change, '.review-write.lock'))
  assert.deepEqual(f.check('PASS'), {
    command: 'plan-check', applicable: true, verdict: 'PASS', issues: [], changedFiles: [], rowsToConfirm: [],
    inputs: { summary: before.reports['review-summary.md'], planning: before.planning },
  })
  assert.deepEqual(f.snapshot(), before)
  assert.deepEqual(readdirSync(f.change).sort(), ['.review-write.lock', 'design.md', 'proposal.md', 'review', 'review-summary.md', 'tasks.md'])
  assert.deepEqual(readdirSync(join(f.change, '.review-write.lock')), [])
})

test('plan-check：NEED_CONFIRM 的输入摘要不因磁盘恢复而匹配原快照', t => {
  const f = planFixture(t)
  const originalSummary = f.get('review-summary.md')
  const originalDesign = f.get('design.md')
  const original = f.snapshot()
  const design = '# 临时保存的设计\n'
  const spec = '# 临时保存的规格\n'
  const specPath = 'specs/new-cap/spec.md'
  mkdirSync(join(f.change, 'specs/new-cap'), { recursive: true })
  f.put('design.md', design)
  f.put(specPath, spec)
  const row = registerRow(1)
  row[3] += `, ${specPath}:1`
  f.summary({ changes: `${registerHeader}\n${mdRow(row)}\n${f.verified(f.snapshot(), 1)}` })
  const checkedSummary = f.get('review-summary.md')
  const decision = f.check('NEED_CONFIRM')

  f.put('design.md', originalDesign)
  f.put('review-summary.md', originalSummary)
  rmSync(join(f.change, specPath))
  assert.deepEqual(f.snapshot(), original)
  const sha = body => createHash('sha256').update(body).digest('hex')
  assert.deepEqual(decision.rowsToConfirm, [row])
  assert.deepEqual(decision.inputs, {
    summary: sha(checkedSummary),
    planning: { ...original.planning, 'design.md': sha(design), [specPath]: sha(spec) },
  })
  assert.notEqual(decision.inputs.summary, original.reports['review-summary.md'])
  assert.notDeepEqual(decision.inputs.planning, original.planning)
})

test('plan-check：按最终裁决和签字拦截，并拒绝待完成的撤销', t => {
  const f = planFixture(t)
  for (const release of [signedSummary + '\nGate-Verdict: BLOCKED\n', ready, signedSummary + '\n> Technical Review Approved: 　 __（签字）\n']) {
    f.summary({ release })
    assert.ok(f.check('BLOCKED').issues.length)
  }
  f.summary({ conditions: '## 待完成的撤销\n\n| finding ID | 原决定标识 | 维度 |\n|---|---|---|\n| SEC-01 | R1:SEC-01:1 | security |\n' })
  assert.match(f.check('BLOCKED').issues.join(' '), /撤销/)
})

test('plan-check：拒绝无效 SHA-256 和历史小节代替本轮输入', t => {
  const f = planFixture(t)
  const history = `### R1 历史输入\n\n${planTable({ 'design.md': 'f'.repeat(64) })}\n`
  f.summary({ version: f.input + history })
  assert.deepEqual(f.check('PASS').rowsToConfirm, [])
  for (const version of [f.input.replace(f.review.planning['design.md'], 'abcdef'), '## 评审输入版本\n\n' + history]) {
    f.summary({ version })
    assert.match(f.check('BLOCKED').issues.join(' '), /SHA-256|评审输入版本/)
  }
})

test('plan-check：围栏内的标题、版本字段和表格不改变正式登记的核对结果', t => {
  const f = planFixture(t)
  f.put('design.md', '# 已更新设计\n')
  const row = registerRow(1)
  const versionExample = '````md\n### 历史小节示例\n```\n登记基线序号：9\n' + planTable(f.review.planning) + '\n````\n\n'
  const registrationExample = `~~~md\n${registerHeader}\n${mdRow(registerRow(8, '方案变更'))}\n~~~\n`
  const verifiedExample = `~~~md\n${f.verified(f.review, 8)}~~~\n`
  f.summary({
    version: f.input.replace('登记基线序号：0', versionExample + '登记基线序号：0'),
    changes: `${registrationExample}\n${registerHeader}\n${mdRow(row)}\n\n${f.verified(f.snapshot(), 1)}\n${verifiedExample}`,
  })
  assert.deepEqual(f.check('NEED_CONFIRM').rowsToConfirm, [row])
})

test('plan-check：围栏内表格不能代替缺失的正式逐文件表', t => {
  const f = planFixture(t)
  f.summary({ version: `## 评审输入版本\n\n~~~md\n${planTable(f.review.planning)}\n~~~\n` })
  assert.match(f.check('BLOCKED').issues.join(' '), /评审输入版本.*逐文件 SHA-256 表/)
})

test('plan-check：带语言标记的同长度围栏行不结束代码块，示例不能代替正式表', t => {
  const f = planFixture(t)
  for (const marker of ['```', '~~~']) {
    const example = `${marker}md\n${marker}js\n### 示例标题\n登记基线序号：9\n${planTable({ 'design.md': 'f'.repeat(64) })}\n${marker}\n\n`
    f.summary({ version: f.input.replace('登记基线序号：0', example + '登记基线序号：0') })
    assert.deepEqual(f.check('PASS').changedFiles, [], marker)
    f.summary({ version: `## 14. 评审输入版本\n\n${example}登记基线序号：0\n` })
    assert.match(f.check('BLOCKED').issues.join(' '), /逐文件 SHA-256 表/, marker)
  }
})

test('plan-check：旧汇总有到文件末尾仍未结束的代码块时阻断，不当作没有登记', t => {
  const f = planFixture(t)
  const version = `# 技术评审汇总：demo（R2，2026-11-27）\n\n${f.input.replace('登记基线序号：0\n', '')}`
  const nested = '### R1 历史输入\n\n```\n```js\nconsole.log(1)\n```\n```\n'
  const row = registerRow(1, '方案变更')
  row[2] = 'R3'
  f.summary({ version: version + nested, changes: `${registerHeader}\n${mdRow(row)}\n` })
  const before = f.snapshot()
  assert.match(f.check('BLOCKED').issues.join(' '), /未结束的代码块/)
  assert.deepEqual(f.snapshot(), before)
})

test('plan-check：旧汇总的「规划文件」表头不需要可选字段', t => {
  const f = planFixture(t)
  const table = planTable(f.review.planning).replace('| 文件 |', '| 规划文件 |')
  f.summary({ version: `## 评审输入版本\n\n${table}\n` })
  assert.deepEqual(f.check('PASS').changedFiles, [])
})

test('plan-check：旧表头仍要求相对路径、完整哈希和唯一的版本表', t => {
  const f = planFixture(t)
  const table = planTable(f.review.planning).replace('| 文件 |', '| 规划文件 |')
  const invalid = [
    [table.replace('`design.md`', '`/design.md`'), /逐文件 SHA-256 行无效/],
    [table.replace(f.review.planning['design.md'], 'abcdef'), /逐文件 SHA-256 行无效/],
    [`${planTable(f.review.planning)}\n\n${table}`, /多张逐文件 SHA-256 表/],
  ]
  for (const [markdown, issue] of invalid) {
    f.summary({ version: `## 评审输入版本\n\n${markdown}\n` })
    assert.match(f.check('BLOCKED').issues.join(' '), issue)
  }
})

test('plan-check：按两列表结构识别唯一的版本表，首列标题不限于已知用词', t => {
  const f = planFixture(t)
  const legacy = planTable(f.review.planning).replace('| 文件 |', '| 规划输入 |')
  f.summary({ version: `## 评审输入版本\n\n${legacy}\n` })
  assert.deepEqual(f.check('PASS').rowsToConfirm, [])
  const conflicting = legacy.replace(f.review.planning['design.md'], 'e'.repeat(64))
  f.summary({ version: `## 评审输入版本\n\n${planTable(f.review.planning)}\n\n${conflicting}\n` })
  assert.match(f.check('BLOCKED').issues.join(' '), /多张逐文件 SHA-256 表/)
  for (const version of [
    `## 评审输入版本\n\n说明\n\n### R1 历史输入\n\n${legacy}\n`,
    `## 评审输入版本\n\n说明\n\n## 附录\n\n${legacy}\n`,
    `## 评审输入版本\n\n~~~md\n${legacy}\n~~~\n`,
  ]) {
    f.summary({ version })
    assert.match(f.check('BLOCKED').issues.join(' '), /缺少逐文件 SHA-256 表/)
  }
  const design = `| \`design.md\` | \`${f.review.planning['design.md']}\` |`
  for (const row of [
    design.replace('`design.md`', '`/design.md`'),
    design.replace('`design.md`', '`specs/../design.md`'),
    design.replace('`design.md`', '`notes.md`'),
    design.replace('`design.md`', '`specs/x\\\\spec.md`'),
    design.replace(f.review.planning['design.md'], 'g'.repeat(64)),
    `${design}\n${design}`,
  ]) {
    f.summary({ version: `## 评审输入版本\n\n${legacy.replace(design, row)}\n` })
    assert.match(f.check('BLOCKED').issues.join(' '), /逐文件 SHA-256 行无效/, row)
  }
})

test('plan-check：规划文件增删均计入差异，没有有效核对记录则阻断', t => {
  const f = planFixture(t)
  mkdirSync(join(f.change, 'specs/new-cap'), { recursive: true })
  f.put('specs/new-cap/spec.md', '# 新规格\n')
  rmSync(join(f.change, 'proposal.md'))
  f.summary({ changes: `${registerHeader}\n${mdRow(registerRow(1))}\n${f.verified(f.review, 1)}` })
  assert.deepEqual(f.check('BLOCKED').changedFiles, ['proposal.md', 'specs/new-cap/spec.md'])
  f.summary({ version: f.input.replace('登记基线序号：0\n', '') })
  assert.match(f.check('BLOCKED').issues.join(' '), /登记基线序号/)
  f.summary()
  assert.match(f.check('BLOCKED').issues.join(' '), /已核对版本/)
})

test('plan-check：基线行和顶层勾选不改任务内容，正文或示例改动算差异', t => {
  const f = planFixture(t)
  const original = f.get('tasks.md')
  const progress = original.replace('# 任务\n', '# 任务\n基线任务数：1（2026-11-27 首次 apply）\n').replace('- [ ] 1.1', '- [x] 1.1')
  f.put('tasks.md', progress)
  assert.deepEqual(f.check('PASS').changedFiles, [])
  // mvp-lock-owner-picks-and-estimate D4：紧接基线行的写码前估算行是进度记录，位置不对时算任务修改。
  const estimate = '写码前估算：文件 2 个，行数 10 行（2026-11-27 首次 apply）\n'
  f.put('tasks.md', progress.replace('首次 apply）\n', `首次 apply）\n${estimate}`))
  assert.deepEqual(f.check('PASS').changedFiles, [])
  f.put('tasks.md', progress.replace('- [x] 1.1 实现\n', `- [x] 1.1 实现\n${estimate}`))
  assert.deepEqual(f.check('BLOCKED').changedFiles, ['tasks.md'])
  f.put('tasks.md', progress)
  f.summary({ version: f.input.split('任务内容 SHA-256：')[0] })
  assert.deepEqual(f.check('BLOCKED').changedFiles, ['tasks.md'])
  f.summary()
  for (const edit of [progress.replace('1.1 实现', '1.1 验证'), progress.replace('- [ ] 示例', '- [x] 示例')]) {
    f.put('tasks.md', edit)
    assert.deepEqual(f.check('BLOCKED').changedFiles, ['tasks.md'])
  }
})

test('plan-check：无实质差异也拒绝错误登记序号或评审后的方案变更', t => {
  const f = planFixture(t)
  f.summary({ version: f.input.replace('序号：0', '序号：5') })
  assert.match(f.check('BLOCKED').issues.join(' '), /登记基线序号.*5/)
  for (const rows of [[registerRow(1, '方案变更')], [registerRow(0)], [registerRow(2), registerRow(1)], [registerRow(1), registerRow(1)]]) {
    f.summary({ changes: [registerHeader, ...rows.map(mdRow)].join('\n') })
    assert.ok(f.check('BLOCKED').issues.length)
  }
  f.summary({ version: f.input.replace('序号：0', '序号：1'), changes: `${registerHeader}\n${mdRow(registerRow(1, '方案变更'))}\n` })
  assert.equal(f.check('PASS').applicable, true)
})

test('plan-check：无效或重复基线被拦截，不视为缺少基线', t => {
  const f = planFixture(t)
  for (const value of ['-1', '9007199254740992', '0\n登记基线序号：1']) {
    f.summary({ version: f.input.replace('登记基线序号：0', `登记基线序号：${value}`) })
    assert.match(f.check('BLOCKED').issues.join(' '), /登记基线序号无效/)
  }
})

test('plan-check：旧汇总仅拦截可确定晚于本轮输入的方案变更', t => {
  const f = planFixture(t)
  const version = f.input.replace('登记基线序号：0\n', '')
  const withRound = `# 技术评审汇总：demo（R2）\n\n${version}`
  const withRoundField = `# 技术评审汇总：demo\n\n> 评审轮次：R2（全量重走）\n\n${version}`
  const rows = [1, 2, 3].map(round => {
    const row = registerRow(round, '方案变更')
    row[2] = `R${round}`
    return mdRow(row)
  })
  for (const input of [withRound, withRoundField]) {
    // 定稿轮由 fixture 保持为 R1；它不是当前评审输入的轮次。
    f.summary({ version: input, changes: [registerHeader, ...rows.slice(0, 2)].join('\n') })
    assert.deepEqual(f.check('PASS').rowsToConfirm, [])
    f.summary({ version: input, changes: [registerHeader, ...rows].join('\n') })
    assert.match(f.check('BLOCKED').issues.join(' '), /方案变更登记：#3；/)
  }
  f.summary({ version, changes: [registerHeader, ...rows].join('\n') })
  assert.deepEqual(f.check('PASS').rowsToConfirm, [])
  f.put('design.md', '# 旧记录无法证明已核对此变更\n')
  assert.match(f.check('BLOCKED').issues.join(' '), /缺少登记基线序号/)
})

test('plan-check：旧汇总只在同轮登记日期可确认更晚时纳入，基线存在时只按序号', t => {
  const f = planFixture(t)
  const version = f.input.replace('登记基线序号：0\n', '')
  const sameRound = date => {
    const row = registerRow(1, '方案变更')
    row[1] = date
    row[2] = 'R2'
    return `${registerHeader}\n${mdRow(row)}\n`
  }
  for (const preamble of ['# 技术评审汇总：demo（R2，2026-11-27）\n\n', '# 技术评审汇总：demo（R2）\n\n- 评审日期：2026-11-27\n\n']) {
    f.summary({ version: preamble + version, changes: sameRound('2026-11-28') })
    assert.match(f.check('BLOCKED').issues.join(' '), /方案变更登记：#1；/)
  }
  const uncertain = [
    ['# 技术评审汇总：demo（R2，2026-11-27）\n\n', '2026-11-27'],
    ['# 技术评审汇总：demo（R2）\n\n', '2026-11-28'],
    ['# 技术评审汇总：demo（R2，2026-02-30）\n\n', '2026-11-28'],
    ['# 技术评审汇总：demo（R2，2026-11-27）\n\n', '2026-13-01'],
    ['# 技术评审汇总：demo（R2，2026-11-27）\n\n> 日期：2026-11-26\n\n', '2026-11-28'],
    ['# 技术评审汇总：demo（R2）\n\n## 历史\n\n评审日期：2026-11-27\n\n', '2026-11-28'],
  ]
  for (const [preamble, date] of uncertain) {
    f.summary({ version: preamble + version, changes: sameRound(date) })
    assert.deepEqual(f.check('PASS').rowsToConfirm, [], preamble + date)
  }
  const original = f.get('design.md')
  f.put('design.md', '# 实质修改\n')
  f.summary({ version: uncertain[0][0] + version, changes: sameRound(uncertain[0][1]) })
  assert.match(f.check('BLOCKED').issues.join(' '), /缺少登记基线序号/)
  f.put('design.md', original)
  const later = registerRow(2, '条件落点')
  later[1] = '2026-11-26'
  later[2] = 'R2'
  const withBase = `# 技术评审汇总：demo（R2，2026-11-27）\n\n${f.input.replace('序号：0', '序号：1')}`
  f.summary({ version: withBase, changes: `${sameRound('2026-11-28')}${mdRow(later)}\n` })
  assert.deepEqual(f.check('PASS').rowsToConfirm, [])
  later[5] = '方案变更'
  f.summary({ version: withBase, changes: `${sameRound('2026-11-28')}${mdRow(later)}\n` })
  assert.match(f.check('BLOCKED').issues.join(' '), /方案变更登记：#2；/)
})

test('plan-check：已核对版本取最后一节，必须匹配文件和登记末序号', t => {
  const f = planFixture(t)
  f.put('design.md', '# 已更新设计\n')
  const row = registerRow(2)
  const rows = `${registerHeader}\n${mdRow(registerRow(1, '方案变更'))}\n${mdRow(row)}\n\n`
  const version = f.input.replace('序号：0', '序号：1')
  const current = f.snapshot()
  for (const section of [f.verified(current, 1), f.verified(f.review, 2)]) {
    f.summary({ version, changes: rows + section })
    assert.match(f.check('BLOCKED').issues.join(' '), /已核对/)
  }
  f.summary({ version, changes: rows + f.verified(f.review, 1) + '\n' + f.verified(current, 2) })
  const decision = f.check('NEED_CONFIRM')
  assert.deepEqual(decision.changedFiles, ['design.md'])
  assert.deepEqual(decision.rowsToConfirm, [row])
})

test('plan-check：返回 NEED_CONFIRM 后，admit 只允许任务勾选变化', t => {
  const f = planFixture(t)
  const beforeTask = f.get('tasks.md')
  const afterDesign = '# 已变更的设计\n'
  const row = mdRow(registerRow(1))
  f.put('design.md', afterDesign)
  f.summary({ changes: `${registerHeader}\n${row}\n${f.verified(f.snapshot(), 1)}` })
  const before = f.get('review-summary.md')
  const expected = f.snapshot()
  assert.equal(f.check('NEED_CONFIRM').rowsToConfirm.length, 1)
  f.put('design.md', '# 再次修改设计\n')
  assert.equal(f.command('admit', { expected }).code, 1)
  f.put('design.md', afterDesign)
  f.put('review-summary.md', before.replace(row, row.replace('用户选择：修复', '用户选择：再次修复')))
  assert.equal(f.command('admit', { expected }).code, 1)
  f.put('review-summary.md', before)
  f.put('tasks.md', beforeTask.replace('- [ ] 1.1', '- [x] 1.1'))
  assert.equal(f.command('admit', { expected }).code, 0)
})

test('plan-check：规划 PASS 不等于最终准入，待处理条件由 admit 阻断', t => {
  const f = planFixture(t)
  f.summary({ conditions: pendingCondition })
  const expected = f.snapshot()
  assert.equal(f.check('PASS').applicable, true)
  const admitted = f.command('admit', { expected })
  assert.equal(admitted.code, 1)
  assert.match(admitted.stderr, /R1-C01/)
})

test('受保护发布：旧 ID 被等量行替换或开放台账漏列时保留报告', t => {
  const f = writerFixture(t)
  for (const candidate of [openReport.replaceAll('SEC-01', 'SEC-02'), openReport.replace(original + '\n', '')]) {
    const result = f.command('publish', { expected: f.snapshot(), roles: ['security'], summary: ready, reports: { security: candidate } })
    assert.equal(result.code, 1, result.text)
    assert.match(result.text, /SEC-01/)
    assert.equal(f.get('review/security.md'), openReport)
    assert.equal(f.get('review-summary.md'), blocked)
  }
})

test('受保护发布：撤销先完成，旧候选不能覆写；占用保护时第二个进程不写', t => {
  const f = writerFixture(t, acceptedReport)
  const before = f.snapshot()
  const lock = join(f.change, '.review-write.lock')
  mkdirSync(lock)
  const args = { expected: before, roles: ['security'], summary: ready, reports: { security: acceptedReport } }
  const busy = f.command('publish', args)
  assert.equal(busy.code, 1, busy.text)
  assert.match(busy.text, /占用/)
  assert.equal(f.get('review-summary.md'), blocked)
  rmSync(lock, { recursive: true })
  const withdraw = f.command('withdraw', { expected: before, role: 'security', id: 'SEC-01', decision: 'R1:SEC-01:1', actor: '用户', reason: '已复核', date: '2026-11-25' })
  assert.equal(withdraw.code, 0, withdraw.text)
  assert.match(f.get('review/security.md'), /撤销人：用户/)
  assert.ok(f.get('review/security.md').split('## Finding 台账')[0].includes(original))
  assert.match(f.get('review-summary.md'), /SEC-01.*R1:SEC-01:1/)
  assert.equal(f.command('publish', args).code, 1)
  assert.match(f.get('review-summary.md'), /Gate-Verdict: BLOCKED/)
  const recover = f.command('recover', { expected: f.snapshot(), role: 'security', id: 'SEC-01', decision: 'R1:SEC-01:1', roles: ['security'] })
  assert.equal(recover.code, 0, recover.text)
  assert.doesNotMatch(f.get('review-summary.md'), /SEC-01.*R1:SEC-01:1/)
  assert.match(f.get('review-summary.md'), /Gate-Verdict: BLOCKED/)
})


test('撤销恢复：两处状态须开放，重算全部纳入维度且保留其他待完成撤销', t => {
  const f = writerFixture(t, acceptedReport)
  const major = original.replaceAll('SEC-01', 'ARCH-01').replace('Blocker', 'Major')
  f.put('review/architecture.md', `## Findings\n${findingHeader}\n${major}\n`)
  f.put('review-summary.md', `## 4. 门禁裁决\n\n旧结论\n\n## 5. 各维度结论一览表\n\n| 维度 | 结论 | Blocker | Major | Minor | 本轮范围 |\n|---|---|---|---|---|---|\n| 架构 | 通过 | 0 | 0 | 0 | 重审 |\n| 安全 | 通过 | 0 | 0 | 0 | 重审 |\n\n## 7. 已确认风险详细清单\n\n无。\n\n## 待完成的撤销\n\n| finding ID | 原决定标识 | 维度 |\n|---|---|---|\n| ARCH-02 | R1:ARCH-02:1 | architecture |\n\n## 有条件通过的条件清单\n\n| 条件ID | 来源维度 | 来源 finding ID | 条件内容 | 对应任务或行号 | 状态 |\n|---|---|---|---|---|---|\n| C01 | security | SEC-01 | 核对原记录 | 1.1 | risk-accepted |\n\n## 人工确认区\n\n${blocked.split('\n\n')[1]}`)
  const request = { role: 'security', id: 'SEC-01', decision: 'R1:SEC-01:1', actor: '用户', reason: '已复核', date: '2026-11-25' }
  const withdrawn = f.command('withdraw', { expected: f.snapshot(), ...request })
  assert.equal(withdrawn.code, 0, withdrawn.text)
  const pending = f.get('review-summary.md')
  const restored = f.get('review/security.md')
  f.put('review/security.md', restored.replace(original, original.replace(' | open |', ' | risk-accepted |')))
  const bad = f.command('recover', { expected: f.snapshot(), ...request, roles: ['security', 'architecture'] })
  assert.equal(bad.code, 1, bad.text)
  assert.equal(f.get('review-summary.md'), pending)
  f.put('review/security.md', restored)
  const result = f.command('recover', { expected: f.snapshot(), ...request, roles: ['security', 'architecture'] })
  assert.equal(result.code, 0, result.text)
  const summary = f.get('review-summary.md')
  assert.match(summary, /\| 安全 \| 打回 \| 1 \| 0 \| 0 \|/)
  assert.match(summary, /\| 架构 \| 有条件通过 \| 0 \| 1 \| 0 \|/)
  assert.ok(summary.includes(original) && summary.includes(major))
  assert.match(summary, /ARCH-02.*R1:ARCH-02:1/)
  assert.match(summary, /\| C01 .*\|\s*\| 待处理 \|/)
  assert.doesNotMatch(summary, /SEC-01.*R1:SEC-01:1/)
  assert.match(summary, /^Gate-Verdict: BLOCKED$/m)
})

test('撤销恢复：前缀为原有的 Blocker 不使维度打回，没有前缀的仍打回', t => {
  for (const [impact, conclusion, reason] of [['[原有] 记录丢失', '有条件通过', '开放 Major 待条件处理'], ['记录丢失', '打回', '仍有开放 Blocker']]) {
    const row = original.replace('| 记录丢失 |', `| ${impact} |`)
    const accepted = acceptedReport.replaceAll(original, row)
    const f = writerFixture(t, accepted)
    f.put('review-summary.md', `## 4. 门禁裁决\n\n旧结论\n\n## 5. 各维度结论一览表\n\n| 维度 | 结论 | Blocker | Major | Minor | 本轮范围 |\n|---|---|---|---|---|---|\n| 安全 | 通过 | 0 | 0 | 0 | 重审 |\n\n## 人工确认区\n\n${blocked.split('\n\n')[1]}`)
    const request = { role: 'security', id: 'SEC-01', decision: 'R1:SEC-01:1', actor: '用户', reason: '已复核', date: '2026-11-25' }
    assert.equal(f.command('withdraw', { expected: f.snapshot(), ...request }).code, 0)
    const result = f.command('recover', { expected: f.snapshot(), ...request, roles: ['security'] })
    assert.equal(result.code, 0, result.text)
    const summary = f.get('review-summary.md')
    assert.match(summary, new RegExp(`\\| 安全 \\| ${conclusion} \\| 1 \\| 0 \\| 0 \\|`), impact)
    assert.ok(summary.includes(reason), `${impact}：门禁原因缺少「${reason}」`)
    if (conclusion !== '打回') assert.ok(!summary.includes('仍有开放 Blocker'), impact)
    assert.match(summary, /^Gate-Verdict: BLOCKED$/m)
  }
})

test('撤销恢复：另一维度没有开放 Blocker 也保留独立打回理由', t => {
  const f = writerFixture(t, acceptedReport)
  const reason = '上一轮的恢复证据尚未核对'
  const architecture = `## Findings\n${findingHeader}\n\n## 架构评审结论：打回\n\n${reason}。\n`
  f.put('review/architecture.md', architecture)
  f.put('review-summary.md', `## 4. 门禁裁决\n\n${reason}。\n\n## 5. 各维度结论一览表\n\n| 维度 | 结论 | Blocker | Major | Minor | 本轮范围 |\n|---|---|---|---|---|---|\n| 架构 | 打回 | 0 | 0 | 0 | 重审 |\n| 安全 | 通过 | 0 | 0 | 0 | 重审 |\n\n${blocked.split('\n\n')[1]}`)
  const request = { role: 'security', id: 'SEC-01', decision: 'R1:SEC-01:1', actor: '用户', reason: '已复核', date: '2026-11-25' }
  const withdrawn = f.command('withdraw', { expected: f.snapshot(), ...request })
  assert.equal(withdrawn.code, 0, withdrawn.text)
  const result = f.command('recover', { expected: f.snapshot(), ...request, roles: ['security', 'architecture'] })
  assert.equal(result.code, 0, result.text)
  const summary = f.get('review-summary.md')
  assert.match(summary, /\| 安全 \| 打回 \| 1 \| 0 \| 0 \|/)
  assert.match(summary, /\| 架构 \| 打回 \| 0 \| 0 \| 0 \|/)
  assert.match(summary, /架构.*上一轮的恢复证据尚未核对/)
  assert.match(summary, /^Gate-Verdict: BLOCKED$/m)
  assert.equal(f.get('review/architecture.md'), architecture)
})

test('撤销恢复：同次撤销留痕缺少人员、原因或日期时不清除待完成记录', t => {
  const f = writerFixture(t, acceptedReport)
  const request = { role: 'security', id: 'SEC-01', decision: 'R1:SEC-01:1', actor: '用户', reason: '已复核', date: '2026-11-25' }
  const withdrawn = f.command('withdraw', { expected: f.snapshot(), ...request })
  assert.equal(withdrawn.code, 0, withdrawn.text)
  const pending = f.get('review-summary.md')
  const restored = f.get('review/security.md')
  for (const field of ['撤销人', '撤销原因', '撤销日期']) {
    const incomplete = restored.replace(new RegExp(`^- ${field}：[^\\n]+\\n`, 'm'), '')
    f.put('review/security.md', incomplete)
    const result = f.command('recover', { expected: f.snapshot(), ...request, roles: ['security'] })
    assert.equal(result.code, 1, `${field}：${result.text}`)
    assert.match(result.text, /撤销恢复依据不符/)
    assert.equal(f.get('review-summary.md'), pending)
    assert.equal(f.get('review/security.md'), incomplete)
  }
  f.put('review/security.md', restored)
  const recovered = f.command('recover', { expected: f.snapshot(), ...request, roles: ['security'] })
  assert.equal(recovered.code, 0, recovered.text)
  assert.equal(recovered.data.recovered, 'SEC-01')
})

test('受保护发布：再次处理不得沿用已撤销记录', t => {
  const history = acceptedReport.split('## 处理记录')[1] + '\n- 撤销人：用户\n- 撤销原因：复核\n- 撤销日期：2026-11-25\n'
  const current = openReport + '\n## 处理记录' + history
  const candidate = current.replace(original + '\n', '').replace('| R1 | open | | |', '| R1 | risk-accepted | R2 | R2:SEC-01:2 |')
  const second = '\n### SEC-01 · R2:SEC-01:2\n\n- 处理方式：risk-accepted\n- 决定人与日期：用户 / 2026-11-26\n- 来源：本轮回复\n- 理由：已复核\n- 捡起条件：条件变化\n\n' + original + '\n'
  for (const [report, code] of [[candidate, 1], [candidate + second.replace('- 理由：已复核\n', ''), 1], [candidate + second, 0]]) {
    const f = writerFixture(t, current)
    const result = f.command('publish', { expected: f.snapshot(), roles: ['security'], summary: ready, reports: { security: report } })
    assert.equal(result.code, code, result.text)
    assert.equal(f.get('review/security.md'), code ? current : report)
  }
})

test('受保护发布：前提变化后重开须有本次决定或闭环依据', t => {
  const required = '- 决定人与日期：用户 / 2026-11-26\n- 来源：本轮回复\n- 理由：已复核\n- 捡起条件：条件变化\n'
  const historical = acceptedReport.replace('- 处理方式：risk-accepted\n', `- 处理方式：risk-accepted\n${required}`)
  const history = historical.split('## 处理记录')[1]
  const reopened = openReport + '\n## 处理记录' + history
  const acceptAgain = historical
  const newDecision = `\n### SEC-01 · R2:SEC-01:2\n\n- 处理方式：risk-accepted\n${required}\n${original}\n`
  const accepted = acceptAgain.replace('| risk-accepted | R1 | R1:SEC-01:1 |', '| risk-accepted | R2 | R2:SEC-01:2 |') + newDecision
  const closeAgain = historical.replace('| risk-accepted | R1 | R1:SEC-01:1 |', '| closed | R2 | design.md:2 |')
  const newClosure = `\n### SEC-01 · R2:SEC-01:2\n\n- 处理方式：closed\n- 闭环依据：design.md:2\n\n${original}\n`
  for (const [candidate, code] of [[acceptAgain, 1], [accepted, 0], [closeAgain, 1],
    [closeAgain + newClosure.replace('design.md:2', 'design.md:3'), 1], [closeAgain + newClosure, 0]]) {
    const f = writerFixture(t, reopened)
    const result = f.command('publish', { expected: f.snapshot(), roles: ['security'], summary: ready, reports: { security: candidate } })
    assert.equal(result.code, code, result.text)
    assert.equal(f.get('review/security.md'), code ? reopened : candidate)
    if (code) assert.match(f.get('review-summary.md'), /^Gate-Verdict: BLOCKED$/m)
  }
})

test('撤销旧报告：具名决定先阻断，有完整原发现时恢复同 ID', t => {
  const legacy = `# 安全\n\n## Findings\n${findingHeader}\n|---|---|---|---|---|---|---|---|---|---|\n\n> **risk accepted**：SEC-01\n> 理由：已核对\n> 触发阈值：原条件变化\n> 接受人：用户  日期：2026-11-25\n`
  for (const withOriginal of [false, true]) {
    const f = writerFixture(t, withOriginal ? legacy.replace('\n\n> **risk accepted**', `\n${original.replace(' | open |', ' | risk-accepted |')}\n\n> **risk accepted**`) : legacy)
    f.put('review-summary.md', ready.replace('__________', '测试签字'))
    const request = { role: 'security', id: 'SEC-01', decision: 'R1:SEC-01:1', actor: '用户', reason: '已复核', date: '2026-11-26' }
    const result = f.command('withdraw', { expected: f.snapshot(), ...request })
    assert.equal(result.code, withOriginal ? 0 : 1, result.text)
    assert.match(f.get('review-summary.md'), /^Gate-Verdict: BLOCKED$/m)
    assert.match(f.get('review-summary.md'), /SEC-01.*R1:SEC-01:1/)
    if (!withOriginal) {
      assert.equal(f.get('review/security.md'), legacy)
      assert.match(result.text, /缺少完整原发现/)
    } else {
      const report = f.get('review/security.md')
      assert.ok(report.includes(original) && report.includes('> **risk accepted**：SEC-01'))
      const recovered = f.command('recover', { expected: f.snapshot(), ...request, roles: ['security'] })
      assert.equal(recovered.code, 0, recovered.text)
      assert.doesNotMatch(f.get('review-summary.md'), /SEC-01.*R1:SEC-01:1/)
    }
  }
})

test('撤销旧报告：恢复一条后可继续发布并撤销第二条具名决定', t => {
  const accepted = original.replace(' | open |', ' | risk-accepted |')
  const second = original.replaceAll('SEC-01', 'SEC-02')
  const quote = id => `> **risk accepted**：${id}\n> 理由：已核对\n> 触发阈值：原条件变化\n> 接受人：用户  日期：2026-11-25\n`
  for (const withOriginal of [true, false]) {
    const rows = withOriginal ? `${accepted}\n${second.replace(' | open |', ' | risk-accepted |')}` : accepted
    const legacy = `# 安全 R1\n\n## Findings\n${findingHeader}\n|---|---|---|---|---|---|---|---|---|---|\n${rows}\n\n${quote('SEC-01')}\n${quote('SEC-02')}`
    const f = writerFixture(t, legacy)
    const runDecision = (op, id, decision = `R1:${id}:1`) => f.command(op, { expected: f.snapshot(), role: 'security', id,
      decision, actor: '用户', reason: '已复核', date: '2026-11-26', roles: ['security'] })
    let result = runDecision('withdraw', 'SEC-01')
    assert.equal(result.code, 0, result.text)
    result = runDecision('recover', 'SEC-01')
    assert.equal(result.code, 0, result.text)
    const afterFirst = f.get('review/security.md')
    const publication = { expected: f.snapshot(), roles: ['security'], summary: f.get('review-summary.md') }
    result = f.command('publish', { ...publication, reports: { security: afterFirst.replace(quote('SEC-02'), '') } })
    assert.equal(result.code, 1, result.text)
    assert.match(result.text, /旧处理记录或原发现：SEC-02/)
    assert.equal(f.get('review/security.md'), afterFirst)
    result = f.command('publish', publication)
    assert.equal(result.code, 0, result.text)
    assert.equal(f.get('review/security.md'), afterFirst)
    const nextRound = afterFirst.replace('# 安全 R1', '# 安全 R2')
    result = f.command('publish', { ...publication, reports: { security: nextRound } })
    assert.equal(result.code, 0, result.text)
    assert.equal(f.get('review/security.md'), nextRound)
    const pendingBefore = f.get('review-summary.md')
    const current = { ...publication, expected: f.snapshot() }
    const origin = /^- 旧决定标识：R1:SEC-02:1\n/m
    assert.match(nextRound, origin)
    for (const candidate of [nextRound.replace(origin, ''), nextRound.replace(origin, '- 旧决定标识：R2:SEC-02:1\n')]) {
      result = f.command('publish', { ...current, reports: { security: candidate } })
      assert.equal(result.code, 1, result.text)
      assert.match(result.text, /候选改动了旧决定标识/)
      assert.equal(f.get('review/security.md'), nextRound)
    }
    result = runDecision('withdraw', 'SEC-02', 'R2:SEC-02:1')
    assert.equal(result.code, 1, result.text)
    assert.equal(f.get('review-summary.md'), pendingBefore)
    const unbound = writerFixture(t, nextRound.replace(origin, ''))
    result = unbound.command('withdraw', { expected: unbound.snapshot(), role: 'security', id: 'SEC-02',
      decision: 'R2:SEC-02:1', actor: '用户', reason: '已复核', date: '2026-11-26' })
    assert.equal(result.code, 1, result.text)
    assert.match(result.text, /缺少可核对的旧决定原轮次/)
    assert.equal(unbound.get('review-summary.md'), blocked)
    result = runDecision('withdraw', 'SEC-02')
    assert.equal(result.code, withOriginal ? 0 : 1, result.text)
    assert.match(f.get('review-summary.md'), /SEC-02.*R1:SEC-02:1/)
    if (withOriginal) {
      result = runDecision('recover', 'SEC-02')
      assert.equal(result.code, 0, result.text)
      const report = f.get('review/security.md')
      assert.ok(report.includes(original) && report.includes(second))
      assert.match(report, /^\| SEC-02 \| Blocker \| R1 \| open \|/m)
      assert.match(report, /### SEC-01 · R1:SEC-01:1/)
      assert.doesNotMatch(f.get('review-summary.md'), /SEC-02.*R1:SEC-02:1/)
    } else {
      assert.match(result.text, /缺少完整原发现/)
      assert.equal(f.get('review/security.md'), nextRound)
    }
  }
})

test('撤销旧报告：无轮次标题、已有处理记录节或先发布迁移时保留各条原决定标识', t => {
  const accepted = id => original.replaceAll('SEC-01', id).replace(' | open |', ' | risk-accepted |')
  const quote = id => `> **risk accepted**：${id}\n> 理由：已核对\n> 触发阈值：原条件变化\n> 接受人：用户  日期：2026-11-25\n`
  const table = `## Findings\n${findingHeader}\n|---|---|---|---|---|---|---|---|---|---|\n`
  const decide = (f, op, id, decision) => f.command(op, { expected: f.snapshot(), role: 'security', id, decision,
    actor: '用户', reason: '已复核', date: '2026-11-26', roles: ['security'] })
  const rejected = (f, id, decision) => {
    const summary = f.get('review-summary.md')
    const report = f.get('review/security.md')
    const result = decide(f, 'withdraw', id, decision)
    assert.equal(result.code, 1, `${decision}：${result.text}`)
    assert.equal(f.get('review-summary.md'), summary)
    assert.equal(f.get('review/security.md'), report)
  }
  const restore = (f, id, decision) => {
    for (const op of ['withdraw', 'recover']) {
      const result = decide(f, op, id, decision)
      assert.equal(result.code, 0, `${op} ${decision}：${result.text}`)
    }
    assert.match(f.get('review/security.md'), new RegExp(`^\\| ${id} \\| Blocker \\| ${decision.split(':')[0]} \\| open \\|`, 'm'))
  }
  const publish = (f, report) => f.command('publish', { expected: f.snapshot(), roles: ['security'],
    summary: f.get('review-summary.md'), reports: { security: report } })

  // 无轮次标题：两条决定各自的处理节写明原轮次，不用第一条的轮次推定第二条。
  const untitled = writerFixture(t, `# 安全评审（demo）\n\n${table}${accepted('SEC-01')}\n${accepted('SEC-02')}\n\n` +
    `## R1 具名风险接受\n\n${quote('SEC-01')}\n## R2 具名风险接受\n\n${quote('SEC-02')}`)
  rejected(untitled, 'SEC-01', 'R2:SEC-01:1')
  restore(untitled, 'SEC-01', 'R1:SEC-01:1')
  assert.match(untitled.get('review/security.md'), /^- 旧决定标识：R2:SEC-02:1$/m)
  for (const decision of ['R1:SEC-02:1', 'R3:SEC-02:1']) rejected(untitled, 'SEC-02', decision)
  restore(untitled, 'SEC-02', 'R2:SEC-02:1')

  // 首轮报告已有处理记录节：首次撤销仍绑定其余旧决定，换轮次后按原标识撤销。
  const recorded = writerFixture(t, `# 安全 R1\n\n${table}${accepted('SEC-01')}\n${accepted('SEC-02')}\n\n## 处理记录\n\n${quote('SEC-01')}\n${quote('SEC-02')}`)
  restore(recorded, 'SEC-01', 'R1:SEC-01:1')
  assert.match(recorded.get('review/security.md'), /^- 旧决定标识：R1:SEC-02:1$/m)
  let result = publish(recorded, recorded.get('review/security.md').replace('# 安全 R1', '# 安全 R2'))
  assert.equal(result.code, 0, result.text)
  rejected(recorded, 'SEC-02', 'R2:SEC-02:1')
  restore(recorded, 'SEC-02', 'R1:SEC-02:1')

  // 先普通发布迁入台账：写入入口按旧报告写原标识，拒绝候选改号；缺原发现时保留待完成记录。
  const legacy = `# 安全 R1\n\n${table}${accepted('SEC-01')}\n\n${quote('SEC-01')}\n${quote('SEC-02')}`
  const ledger = '\n## Finding 台账\n\n| ID | 严重级别 | 首次轮次 | 状态 | 处理轮次 | 处理依据 |\n|---|---|---|---|---|---|\n'
  const migrated = writerFixture(t, legacy)
  result = publish(migrated, `${legacy}${ledger}\n## 处理记录\n\n- 旧决定标识：R1:SEC-01:1\n- 旧决定标识：R2:SEC-02:1\n`)
  assert.equal(result.code, 1, result.text)
  assert.match(result.text, /候选改动了旧决定标识/)
  assert.equal(migrated.get('review/security.md'), legacy)
  result = publish(migrated, legacy + ledger)
  assert.equal(result.code, 0, result.text)
  const published = migrated.get('review/security.md')
  assert.ok(published.startsWith(legacy + ledger))
  assert.match(published, /^- 旧决定标识：R1:SEC-01:1$/m)
  assert.match(published, /^- 旧决定标识：R1:SEC-02:1$/m)
  result = publish(migrated, published.replace('# 安全 R1', '# 安全 R2'))
  assert.equal(result.code, 0, result.text)
  rejected(migrated, 'SEC-01', 'R2:SEC-01:1')
  restore(migrated, 'SEC-01', 'R1:SEC-01:1')
  const beforeMissing = migrated.get('review/security.md')
  result = decide(migrated, 'withdraw', 'SEC-02', 'R1:SEC-02:1')
  assert.equal(result.code, 1, result.text)
  assert.match(result.text, /缺少完整原发现/)
  assert.match(migrated.get('review-summary.md'), /SEC-02.*R1:SEC-02:1/)
  assert.equal(migrated.get('review/security.md'), beforeMissing)
})

test('撤销旧报告：原样沿用已接受的 Minor 及旧闭环行', t => {
  const accepted = original.replace(' | open |', ' | risk-accepted |')
  const minor = accepted.replaceAll('SEC-01', 'SEC-02').replace('Blocker', 'Minor')
  const closed = original.replaceAll('SEC-01', 'SEC-03').replace(' | open |', ' | closed |')
  const quote = id => `> **risk accepted**：${id}\n> 理由：已核对\n> 接受人：用户  日期：2026-11-25\n`
  const f = writerFixture(t, `# 安全 R1\n\n## Findings\n${findingHeader}\n${accepted}\n${minor}\n${closed}\n\n${quote('SEC-01')}\n${quote('SEC-02')}`)
  const request = { role: 'security', id: 'SEC-01', decision: 'R1:SEC-01:1', actor: '用户', reason: '已复核', date: '2026-11-26', roles: ['security'] }
  for (const action of ['withdraw', 'recover']) {
    const result = f.command(action, { expected: f.snapshot(), ...request })
    assert.equal(result.code, 0, result.text)
  }
  const historical = f.get('review/security.md')
  const publish = report => f.command('publish', { expected: f.snapshot(), roles: ['security'],
    summary: f.get('review-summary.md'), reports: { security: report } })
  for (const candidate of [historical.replace(minor, minor.replace('D1', 'D2')),
    historical.replace(closed, closed.replace('D1', 'D2')),
    historical.replace(closed, `${closed}\n${closed.replace('SEC-03', 'SEC-04')}`),
    historical.replace(quote('SEC-02'), quote('SEC-02').replace('已核对', '改写理由'))]) {
    const result = publish(candidate)
    assert.equal(result.code, 1, result.text)
    assert.equal(f.get('review/security.md'), historical)
  }
  const result = publish(historical)
  assert.equal(result.code, 0, result.text)
  assert.equal(f.get('review/security.md'), historical)
})

test('受保护发布：删除已核对的整份增量规格，失败时保留阻断', t => {
  for (const fail of [true, false]) {
    const f = writerFixture(t, acceptedReport)
    const spec = 'specs/example/spec.md'
    mkdirSync(join(f.change, 'specs/example'), { recursive: true })
    f.put(spec, '# 待移出的规格\n')
    f.put('review-summary.md', ready)
    const inject = join(f.root, 'fail-delete.cjs')
    writeFileSync(inject, `const fs = require('node:fs'); const { syncBuiltinESMExports } = require('node:module');
      const unlink = fs.unlinkSync; fs.unlinkSync = path => {
        if (path.endsWith(${JSON.stringify(spec)})) throw new Error('测试：规格删除失败');
        return unlink(path);
      }; syncBuiltinESMExports();`)
    const result = f.command('publish', { expected: f.snapshot(), roles: ['security'], summary: ready, planning: { [spec]: null } }, fail ? ['--require', inject] : [])
    assert.equal(result.code, fail ? 1 : 0, result.text)
    assert.equal(f.get('review-summary.md'), fail ? blocked : ready)
    if (fail) assert.match(f.get(spec), /待移出的规格/)
    else assert.throws(() => f.get(spec), { code: 'ENOENT' })
  }
})

test('受保护发布：角色写入失败时保留阻断，待完成撤销拒绝下一候选', t => {
  const f = writerFixture(t, acceptedReport)
  const expected = f.snapshot()
  f.put('review-summary.md', blocked.replace('Gate-Verdict', '## 待完成的撤销\n\n| finding ID | 原决定标识 | 维度 |\n| SEC-01 | R1:SEC-01:1 | security |\n\n## 人工确认区\n\nGate-Verdict'))
  const request = { expected: f.snapshot(), roles: ['security'], summary: ready, reports: { security: acceptedReport } }
  const result = f.command('publish', request)
  assert.equal(result.code, 1, result.text)
  assert.match(result.text, /待完成的撤销/)
  assert.notDeepEqual(expected, request.expected)
  assert.match(f.get('review-summary.md'), /Gate-Verdict: BLOCKED/)
  assert.equal(f.get('review/security.md'), acceptedReport)
})


test('受保护发布：首次阻断替换失败不写角色，角色替换失败不发布可签字裁决', t => {
  const f = writerFixture(t, acceptedReport)
  f.put('review-summary.md', ready)
  const inject = join(f.root, 'fail-rename.cjs')
  for (const target of ['review-summary.md', 'review/security.md']) {
    writeFileSync(inject, `const fs = require('node:fs'); const { syncBuiltinESMExports } = require('node:module');
      const rename = fs.renameSync; fs.renameSync = (from, to) => {
        if (to.endsWith(${JSON.stringify(target)})) throw new Error('测试：拒绝替换');
        return rename(from, to);
      }; syncBuiltinESMExports();`)
    const result = f.command('publish', { expected: f.snapshot(), roles: ['security'], summary: ready,
      reports: { security: acceptedReport + '\n本轮候选\n' } }, ['--require', inject])
    assert.equal(result.code, 1, result.text)
    assert.match(result.text, /测试：拒绝替换/)
    assert.equal(f.get('review/security.md'), acceptedReport)
    assert.equal(f.get('review-summary.md'), target === 'review-summary.md' ? ready : blocked)
  }
})

test('撤销：首写失败不碰角色；角色写入失败后不能发布可签字候选', t => {
  const f = writerFixture(t, acceptedReport)
  const signed = ready.replace('__________', '本机测试签字')
  f.put('review-summary.md', signed)
  const inject = join(f.root, 'fail-withdraw.cjs')
  const request = { role: 'security', id: 'SEC-01', decision: 'R1:SEC-01:1', actor: '用户', reason: '已复核', date: '2026-11-25' }
  for (const target of ['review-summary.md', 'review/security.md']) {
    writeFileSync(inject, `const fs = require('node:fs'); const { syncBuiltinESMExports } = require('node:module');
      const rename = fs.renameSync; fs.renameSync = (from, to) => {
        if (to.endsWith(${JSON.stringify(target)})) throw new Error('测试：拒绝替换');
        return rename(from, to);
      }; syncBuiltinESMExports();`)
    assert.equal(f.command('withdraw', { ...request, expected: f.snapshot() }, ['--require', inject]).code, 1)
    assert.equal(f.get('review/security.md'), acceptedReport)
    if (target === 'review-summary.md') assert.equal(f.get('review-summary.md'), signed)
  }
  const pending = f.get('review-summary.md')
  assert.match(pending, /SEC-01.*R1:SEC-01:1/)
  assert.match(pending, /Gate-Verdict: BLOCKED/)
  assert.match(pending, /旧批准（仅供追溯）：Technical Review Approved: 本机测试签字/)
  assert.match(pending, /^Technical Review Approved: __________$/m)
  assert.equal(f.command('publish', { expected: f.snapshot(), roles: ['security'], reports: { security: acceptedReport }, summary: pending.replace('BLOCKED', 'READY_FOR_HUMAN_APPROVAL') }).code, 1)
  assert.equal(f.command('recover', { ...request, expected: f.snapshot(), roles: ['security'] }).code, 1)
  assert.equal(f.get('review-summary.md'), pending)
})


test('受保护发布：最后复核后，另一进程不能撤销直到发布结束', t => {
  const f = writerFixture(t, acceptedReport)
  const expected = f.snapshot()
  const inject = join(f.root, 'compete.cjs')
  const outcome = join(f.root, 'competition.json')
  const request = { role: 'security', id: 'SEC-01', decision: 'R1:SEC-01:1', actor: '用户', reason: '复核', date: '2026-11-25', expected }
  writeFileSync(inject, `const fs = require('node:fs'); const { syncBuiltinESMExports } = require('node:module');
    const { spawnSync } = require('node:child_process'); const rename = fs.renameSync; let attempted = false;
    fs.renameSync = (from, to) => {
      if (!attempted && to.endsWith('review-summary.md')) {
        attempted = true;
        const result = spawnSync(process.execPath, ${JSON.stringify([writeScript, 'withdraw', f.change])}, {
          input: ${JSON.stringify(JSON.stringify(request))}, encoding: 'utf8', cwd: ${JSON.stringify(f.root)} });
        fs.writeFileSync(${JSON.stringify(outcome)}, JSON.stringify({ code: result.status, error: result.stderr }));
      }
      return rename(from, to);
    }; syncBuiltinESMExports();`)
  const result = f.command('publish', { expected, roles: ['security'], summary: ready, reports: { security: acceptedReport } }, ['--require', inject])
  assert.equal(result.code, 0, result.text)
  const competing = JSON.parse(readFileSync(outcome, 'utf8'))
  assert.equal(competing.code, 1)
  assert.match(competing.error, /占用/)
  assert.equal(f.get('review-summary.md'), ready)
  assert.equal(f.get('review/security.md'), acceptedReport)
})


test('定稿：汇总先阻断并转交待处理条件，运行假设变化不进入签字分支', async () => {
  const { summaryPrompt } = await run({ change: 'demo', preReview })
  assert.match(summaryPrompt, /新条件[^\n]*待处理[^\n]*来源 finding ID/)
  assert.match(summaryPrompt, /修复是否新增机制/)
  assert.match(summaryPrompt, /收窄[^\n]*接受风险[^\n]*先处理条件再定稿/)
  const item16 = summaryPrompt.split('\n').find(line => line.startsWith('16)'))
  assert.match(item16, /运行假设放宽[^\n]*BLOCKED[^\n]*全量重审/)
  assert.doesNotMatch(summaryPrompt, /运行假设有变化须保持 BLOCKED/)
  assert.match(summaryPrompt, /归入假设外观察[^\n]*只适用于本轮新发现的待核对条目/)
  assert.match(summaryPrompt, /交主会话[^\n]*BLOCKED/)
})


const signedSummary = ready.replace('__________', '本机测试签字')
const pendingCondition = '## 有条件通过的条件清单\n\n| 条件ID | 来源维度 | 来源 finding ID | 条件内容 | 对应任务或行号 | 状态 |\n|---|---|---|---|---|---|\n| R1-C01 | security | SEC-01 | 核对原记录 | | 待处理 |\n'

test('apply 最终准入：无条件也复核撤销顺序，不写任务基线', t => {
  const f = writerFixture(t, acceptedReport)
  f.put('review-summary.md', signedSummary)
  const expected = f.snapshot()
  const admitted = f.command('admit', { expected })
  assert.equal(admitted.code, 0, admitted.text)
  assert.equal(admitted.data.admitted, true)
  const withdraw = f.command('withdraw', { expected, role: 'security', id: 'SEC-01', decision: 'R1:SEC-01:1', actor: '用户', reason: '复核', date: '2026-11-25' })
  assert.equal(withdraw.code, 0, withdraw.text)
  assert.equal(f.command('admit', { expected }).code, 1)
  assert.equal(f.command('admit', { expected: f.snapshot() }).code, 1)
  assert.equal(f.get('tasks.md'), '# 规划\n')
  assert.equal(admitted.data.admitted, true)
})

test('apply 最终准入：仅允许任务进度变化，并阻断定稿后待处理条件', t => {
  const f = writerFixture(t, acceptedReport)
  const tasks = '# 任务\n\n- [ ] 1.1 核对原记录\n'
  f.put('tasks.md', tasks)
  f.put('review-summary.md', signedSummary)
  const expected = f.snapshot()
  f.put('tasks.md', tasks.replace('# 任务\n', '# 任务\n基线任务数：1（2026-11-25 首次 apply）\n').replace('- [ ]', '- [x]'))
  assert.equal(f.command('admit', { expected }).code, 0)
  f.put('tasks.md', tasks.replace('原记录', '别的记录'))
  assert.equal(f.command('admit', { expected }).code, 1)
  f.put('review-summary.md', `${pendingCondition}\n## 定稿与签字后修改\n\n定稿轮：R1\n\n## 人工确认区\n${signedSummary.split('\n').slice(2).join('\n')}`)
  const pending = f.command('admit', { expected: f.snapshot() })
  assert.equal(pending.code, 1, pending.text)
  assert.match(pending.text, /R1-C01/)
})


const gateScript = fileURLToPath(new URL('../skills/openspec-technical-review/scripts/implementation-gate.mjs', import.meta.url))
function archiveFixture(t) {
  const f = writerFixture(t, acceptedReport)
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: f.root, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim()
  }
  git('init', '-q')
  writeFileSync(join(f.root, '.gitignore'), '/openspec/changes/\n')
  writeFileSync(join(f.root, 'implementation.txt'), '实现一\n')
  git('add', '.')
  git('-c', 'user.name=测试', '-c', 'user.email=test@example.invalid', 'commit', '-qm', '初始')
  const head = git('rev-parse', 'HEAD')
  f.put('review-summary.md', signedSummary)
  const fingerprint = (rev = null) => {
    const result = spawnSync(process.execPath, [gateScript, 'fingerprint', f.change, '--repo', f.root, ...(rev ? ['--rev', rev] : [])], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim()
  }
  const verified = rev => `# 验证\n\n- Fingerprint: ${fingerprint(rev)}\n- Verify-Verdict: PASS\n- Critical-Count: 0\n\n### 评审条件\n\n无。\n`
  f.put('verification.md', verified())
  const target = join(f.root, 'openspec/changes/archive/2026-11-25-demo')
  const main = join(f.root, 'openspec/specs')
  mkdirSync(main)
  const args = requested => ({ expected: f.snapshot(), repo: f.root, target, sync: requested ?? { choice: 'not-needed' } })
  return { ...f, git, head, fingerprint, verified, target, main, args }
}

test('受支持 Node 16 不含 Object.hasOwn 时仍可准入、发布与同步', t => {
  const f = archiveFixture(t)
  const inject = join(f.root, 'node16.cjs')
  writeFileSync(inject, 'delete Object.hasOwn')
  const preload = ['--require', inject]
  const sync = syncPlan(f)
  for (const [verb, args] of [
    ['admit', { expected: f.snapshot() }],
    ['publish', { expected: f.snapshot(), roles: ['security'], summary: signedSummary }],
    ['sync', sync],
  ]) {
    const result = f.command(verb, args, preload)
    assert.equal(result.code, 0, result.text)
  }
})

test('链接规划目录与独立规划仓均按选定实现仓发布并归档', t => {
  for (const linked of [true, false]) {
    const impl = archiveFixture(t)
    const plan = writerFixture(t, acceptedReport)
    const init = spawnSync('git', ['init', '-q'], { cwd: plan.root, encoding: 'utf8' })
    assert.equal(init.status, 0, init.stderr)
    plan.put('review-summary.md', signedSummary)
    const alias = linked ? join(impl.root, 'openspec/changes/linked') : plan.change
    if (linked) symlinkSync(plan.change, alias, 'dir')
    const snapshot = plan.command('snapshot', {}, [], alias)
    assert.equal(snapshot.code, 0, snapshot.text)
    assert.equal(plan.command('admit', { expected: snapshot.data }, [], alias).code, 0)
    const fingerprint = impl.fingerprint()
    const published = plan.command('verify', { expected: snapshot.data, repo: impl.root, fingerprint, report: impl.verified() }, [], alias)
    assert.equal(published.code, 0, published.text)
    const target = join(plan.root, 'openspec/changes/archive/2026-11-26-demo')
    const archive = { expected: plan.snapshot(), repo: impl.root, target, sync: { choice: 'not-needed' } }
    writeFileSync(join(impl.root, 'implementation.txt'), '验后修改')
    assert.match(plan.command('archive', archive, [], alias).text, /指纹.*不匹配/)
    writeFileSync(join(impl.root, 'implementation.txt'), '实现一\n')
    if (linked) {
      const other = writerFixture(t, acceptedReport)
      rmSync(alias)
      symlinkSync(other.change, alias, 'dir')
      assert.equal(plan.command('archive', archive, [], alias).code, 1)
      rmSync(alias)
      symlinkSync(plan.change, alias, 'dir')
    }
    const moved = plan.command('archive', archive, [], alias)
    assert.equal(moved.code, 0, moved.text)
    assert.ok(existsSync(join(target, 'verification.md')))
    assert.ok(!existsSync(plan.change))
  }
})

test('旧五列条件按任务或规划行准入及归档，新表缺来源仍拒绝', t => {
  const f = archiveFixture(t)
  const old = '## 有条件通过的条件清单\n\n| 条件ID | 来源维度 | 条件内容 | 对应任务或行号 | 状态 |\n|---|---|---|---|---|\n| C1 | security | 核对任务 | 1.1 | 待实现 |\n| C2 | security | 核对设计 | design.md:1 | 待修改 |\n'
  const summary = `${old}\n定稿轮：R1\n\n${signedSummary}`
  f.put('review-summary.md', summary)
  f.put('tasks.md', '- [ ] 1.1 核对原记录\n')
  const admitted = f.command('admit', { expected: f.snapshot() })
  assert.equal(admitted.code, 0, admitted.text)
  assert.match(f.command('archive', f.args()).text, /未闭环.*C1/)
  f.put('review-summary.md', summary.replace('来源维度 | 条件内容', '来源维度 | 来源 finding ID | 条件内容').replaceAll('| security | 核对', '| security | | 核对').replaceAll(/待实现|待修改/g, '已写入'))
  assert.match(f.command('admit', { expected: f.snapshot() }).text, /评审条件 C1/)
  assert.match(f.command('archive', f.args()).text, /未闭环.*C1/)
  f.put('review-summary.md', summary)
  f.put('tasks.md', '- [x] 1.1 核对原记录\n')
  const verify = f.command('verify', { expected: f.snapshot(), repo: f.root, fingerprint: f.fingerprint(), report: f.verified(), conditions: [{ id: 'C1', closed: true }, { id: 'C2', closed: true }] })
  assert.equal(verify.code, 0, verify.text)
  const archived = f.command('archive', f.args())
  assert.equal(archived.code, 0, archived.text)
})

test('无定稿轮的旧五列条件按落点验证和归档，不限制状态文字', t => {
  const f = archiveFixture(t)
  const old = '## 有条件通过的条件清单\n\n| 条件ID | 来源维度 | 条件内容 | 对应任务或行号 | 状态 |\n|---|---|---|---|---|\n| C1 | security | 核对任务 | 1.1 | 人工核验完成 |\n| C2 | security | 核对设计 | design.md:1 | 已复核正文 |\n'
  const summary = `${old}\n${signedSummary}`
  f.put('tasks.md', '- [x] 1.1 核对原记录\n')
  const verify = () => f.command('verify', { expected: f.snapshot(), repo: f.root, fingerprint: f.fingerprint(),
    report: f.verified(), conditions: [{ id: 'C1', closed: true }, { id: 'C2', closed: true }] })
  const noSource = summary.replace('来源维度 | 条件内容', '来源维度 | 来源 finding ID | 条件内容')
    .replaceAll('| security | 核对', '| security | | 核对').replace(/人工核验完成|已复核正文/g, '已写入')
  for (const malformed of [summary.replace('| 1.1 |', '| |'), noSource, `${summary}\n定稿轮：R1\n`]) {
    f.put('review-summary.md', malformed)
    const result = verify()
    assert.equal(result.code, 1, result.text)
    assert.match(result.text, /verify 条件依据不匹配：C1/)
    assert.match(f.command('archive', f.args()).text, /未闭环.*C1/)
  }
  f.put('review-summary.md', summary)
  const verified = verify()
  assert.equal(verified.code, 0, verified.text)
  const archived = f.command('archive', f.args())
  assert.equal(archived.code, 0, archived.text)
  assert.ok(existsSync(join(f.target, 'verification.md')))
})

test('归档只核对本轮纳入维度，保留未纳入维度的历史报告', t => {
  const f = archiveFixture(t)
  const historical = openReport.replaceAll('SEC-01', 'CONC-01')
  f.put('review/concurrency.md', historical)
  const summary = `${signedSummary}\n## 5. 各维度结论一览表\n\n| 维度 | 结论 | Blocker | Major | Minor | 本轮范围 |\n|---|---|---|---|---|---|\n| [安全](review/security.md) | 通过 | 0 | 0 | 0 | 本轮重跑 |\n| [并发](review/concurrency.md) | 打回 | 1 | 0 | 0 | 沿用上轮 |\n`
  f.put('review-summary.md', summary)
  assert.match(f.command('archive', f.args()).text, /concurrency.*开放 Blocker/)
  f.put('review-summary.md', summary.replace('打回 | 1 | 0 | 0 | 沿用上轮', '— | — | — | — | 未纳入'))
  const result = f.command('archive', f.args())
  assert.equal(result.code, 0, result.text)
  assert.equal(readFileSync(join(f.target, 'review/concurrency.md'), 'utf8'), historical)
})

test('verify 与归档共用字段格式，发布拒绝缺字段或 PASS 计数非零', t => {
  const f = archiveFixture(t)
  const fingerprint = f.fingerprint()
  const report = f.verified().replace(`Fingerprint: ${fingerprint}`, `**Fingerprint**：\`${fingerprint}\``)
    .replace('Verify-Verdict: PASS', '**Verify-Verdict**：\`PASS\`').replace('Critical-Count: 0', '**Critical-Count**：\`0\`')
  const publish = candidate => f.command('verify', { expected: f.snapshot(), repo: f.root, fingerprint, report: candidate })
  const before = f.get('verification.md')
  for (const invalid of [report.replace(/- \*\*Critical-Count.*\n/, ''), report.replace('\`0\`', '\`1\`'), report.replace('\`0\`', '\`0.5\`')]) {
    assert.equal(publish(invalid).code, 1)
    assert.equal(f.get('verification.md'), before)
  }
  const failed = publish(report.replace('PASS', 'FAIL'))
  assert.equal(failed.code, 0, failed.text)
  assert.match(f.command('archive', f.args()).text, /报告未通过/)
  const passed = publish(report)
  assert.equal(passed.code, 0, passed.text)
  const moved = f.command('archive', f.args())
  assert.equal(moved.code, 0, moved.text)
})

test('写保护标记失败保留原错误并可重试', t => {
  const f = archiveFixture(t)
  const inject = join(f.root, 'fail-owner.cjs')
  writeFileSync(inject, `const fs = require('node:fs'); const { syncBuiltinESMExports } = require('node:module');
    const write = fs.writeFileSync; fs.writeFileSync = (target, body, options) => {
      if ((typeof target === 'string' && target.endsWith('/.review-write.lock/owner')) ||
          (typeof target === 'number' && /^\\d+ [a-f0-9-]+\\n$/.test(body))) {
        if (typeof target === 'string') write(target, '', options);
        throw Object.assign(new Error('测试：保护标记空间不足'), { code: 'ENOSPC' });
      }
      return write(target, body, options);
    }; syncBuiltinESMExports();`)
  const args = { expected: f.snapshot() }
  const result = f.command('admit', args, ['--require', inject])
  assert.equal(result.code, 1, result.text)
  assert.match(result.text, /保护标记空间不足/)
  assert.ok(!existsSync(join(f.change, '.review-write.lock')))
  assert.equal(f.command('admit', args).code, 0)
})

test('归档最后复核：报告未变但实现已变，不移动也不留下同步记录', t => {
  const f = archiveFixture(t)
  const args = f.args(syncPlan(f))
  writeFileSync(join(f.root, 'implementation.txt'), '实现二\n')
  const result = f.command('archive', args)
  assert.equal(result.code, 1, result.text)
  assert.match(result.text, /指纹.*不匹配/)
  assert.ok(existsSync(f.change))
  assert.ok(!existsSync(f.target))
  assert.ok(!existsSync(join(f.change, 'archive-sync.md')))
  assert.ok(!existsSync(join(f.main, 'alpha/spec.md')))
})

test('归档最后复核：有效变更终点与缺失报告指纹分别处理', t => {
  const f = archiveFixture(t)
  f.put('verification.md', '# 缺失指纹\n')
  assert.match(f.command('archive', f.args()).text, /指纹缺失|无法读取/)
  assert.ok(!existsSync(join(f.change, 'archive-sync.md')))
  f.put('tasks.md', `# 任务\n\n## 变更终点\n\n- 提交：${f.head}\n- 判定人：用户\n- 日期：2026-11-25\n- 依据：之后改动与本变更无关\n`)
  f.put('verification.md', f.verified(f.head))
  writeFileSync(join(f.root, 'implementation.txt'), '终点后的实现\n')
  const moved = f.command('archive', f.args())
  assert.equal(moved.code, 0, moved.text)
  assert.ok(!existsSync(f.change))
  assert.ok(existsSync(f.target))
  assert.ok(!existsSync(join(f.target, '.review-write.lock')))
})

test('归档最后复核：旧变更带用户原话且没有 verify 报告时免去报告核对，新变更、当天创建、原话为空或有报告时拒绝', t => {
  // 场景取自 spec legacy-change-archive；分界日期 2026-10-23（exempt-legacy-change-verification design D1、D4）。
  const f = archiveFixture(t)
  rmSync(join(f.change, 'verification.md'))
  const legacy = (created, legacyVerification = '验证已通过') => {
    f.put('.openspec.yaml', `schema: spec-driven\ncreated: ${created}\n`)
    return f.command('archive', { ...f.args({ choice: 'skip', reason: '旧变更' }), legacyVerification })
  }
  for (const [created, quote] of [['2026-11-01', '验证已通过'], ['2026-10-23', '验证已通过'], ['2026-10-20', ' ']]) {
    const refused = legacy(created, quote)
    assert.equal(refused.code, 1, refused.text)
    assert.ok(existsSync(f.change) && !existsSync(join(f.change, 'archive-sync.md')), created)
  }
  f.put('verification.md', '# 缺失指纹\n')
  assert.equal(legacy('2026-10-20').code, 1)
  rmSync(join(f.change, 'verification.md'))
  assert.match(f.command('archive', f.args()).text, /指纹缺失|无法读取/)
  const moved = legacy('2026-10-20')
  assert.equal(moved.code, 0, moved.text)
  assert.ok(!existsSync(f.change) && existsSync(join(f.target, 'archive-sync.md')))
})

test('verify 发布与归档：新报告拒绝旧归档，先移动时 verify 不追写', t => {
  const f = archiveFixture(t)
  const oldArchive = f.args()
  const oldVerify = { expected: f.snapshot(), repo: f.root, fingerprint: f.fingerprint(), report: f.verified() + '\n新报告\n' }
  const publish = f.command('verify', oldVerify)
  assert.equal(publish.code, 0, publish.text)
  assert.equal(f.command('archive', oldArchive).code, 1)
  assert.equal(f.command('archive', f.args()).code, 0)
  assert.equal(f.command('verify', oldVerify).code, 1)
  assert.ok(!existsSync(f.change))
  assert.match(readFileSync(join(f.target, 'verification.md'), 'utf8'), /新报告/)
})


function syncPlan(f) {
  const sha = value => createHash('sha256').update(value).digest('hex')
  const delta = {}, files = {}
  for (const name of ['alpha', 'beta']) {
    mkdirSync(join(f.change, 'specs', name), { recursive: true })
    const file = `${name}/spec.md`
    f.put(`specs/${file}`, `增量 ${name}\n`)
    delta[`specs/${file}`] = sha(`增量 ${name}\n`)
    const content = `目标 ${name}\n`
    files[file] = { before: null, target: sha(content), content }
  }
  return { choice: 'sync', delta, files }
}

test('首次归档选择跳过也保留理由，但不能据此补写主规格', t => {
  const f = archiveFixture(t)
  syncPlan(f)
  const reason = '本轮不发布主规格'
  const result = f.command('archive', f.args({ choice: 'skip', reason }))
  assert.equal(result.code, 0, result.text)
  assert.equal(result.data.sync, 'skip')
  const record = readFileSync(join(f.target, 'archive-sync.md'), 'utf8')
  assert.ok(record.includes(reason))
  assert.match(f.command('resume-sync', {}, [], f.target).text, /没有同步授权/)
  assert.ok(!existsSync(join(f.main, 'alpha/spec.md')))
})

test('归档同步：移动失败不写主规格，跳过重试不沿用上次选择', t => {
  const f = archiveFixture(t)
  const plan = syncPlan(f)
  const inject = join(f.root, 'archive-fail.cjs')
  const kind = join(f.root, 'reject-kind')
  writeFileSync(inject, `const fs = require('node:fs'); const { syncBuiltinESMExports } = require('node:module');
    const rename = fs.renameSync; fs.renameSync = (from, to) => {
      if (to.endsWith(fs.readFileSync(${JSON.stringify(kind)}, 'utf8'))) throw new Error('测试拒绝归档写入');
      return rename(from, to);
    }; syncBuiltinESMExports();`)
  for (const suffix of ['archive-sync.md', '2026-11-25-demo']) {
    writeFileSync(kind, suffix)
    f.put('verification.md', f.verified())
    const outcome = f.command('archive', f.args(plan), ['--require', inject])
    assert.equal(outcome.code, 1, outcome.text)
    assert.match(outcome.text, /测试拒绝归档写入/)
    assert.ok(existsSync(f.change) && !existsSync(f.target))
    assert.ok(!existsSync(join(f.change, '.review-write.lock')))
    assert.ok(!existsSync(join(f.main, 'alpha/spec.md')))
  }
  assert.match(f.get('archive-sync.md'), /pending/)
  assert.equal(f.command('resume-sync', {}).code, 1)
  const moved = f.command('archive', f.args({ choice: 'skip', reason: '本次不更新主规格' }))
  assert.equal(moved.code, 0, moved.text)
  assert.match(readFileSync(join(f.target, 'archive-sync.md'), 'utf8'), /状态：skip/)
  assert.equal(f.command('resume-sync', {}, [], f.target).code, 1)
  assert.ok(!existsSync(join(f.main, 'alpha/spec.md')))
})

test('归档同步：移动成功才可续办，写一半后不覆写后来版本', t => {
  const f = archiveFixture(t)
  const plan = syncPlan(f)
  const inject = join(f.root, 'sync-fail.cjs')
  writeFileSync(inject, `const fs = require('node:fs'); const { syncBuiltinESMExports } = require('node:module');
    const rename = fs.renameSync; fs.renameSync = (from, to) => {
      if (to.endsWith('/beta/spec.md')) throw new Error('测试：同步中断');
      return rename(from, to);
    }; syncBuiltinESMExports();`)
  f.put('verification.md', f.verified())
  const moved = f.command('archive', f.args(plan))
  assert.equal(moved.code, 0, moved.text)
  assert.ok(!existsSync(join(f.main, 'alpha/spec.md')))
  const busy = join(f.main, '.main-spec-sync.lock')
  mkdirSync(busy)
  assert.match(f.command('resume-sync', {}, [], f.target).text, /占用/)
  rmSync(busy, { recursive: true })
  const interrupted = f.command('resume-sync', {}, ['--require', inject], f.target)
  assert.match(interrupted.text, /同步中断/)
  assert.match(readFileSync(join(f.target, 'archive-sync.md'), 'utf8'), /状态：pending/)
  assert.equal(readFileSync(join(f.main, 'alpha/spec.md'), 'utf8'), '目标 alpha\n')
  writeFileSync(join(f.main, 'beta/spec.md'), '他人更新\n')
  assert.match(f.command('resume-sync', {}, [], f.target).text, /须重新确认/)
  assert.equal(readFileSync(join(f.main, 'beta/spec.md'), 'utf8'), '他人更新\n')
  rmSync(join(f.main, 'beta/spec.md'))
  const done = f.command('resume-sync', {}, [], f.target)
  assert.equal(done.code, 0, done.text)
  assert.match(readFileSync(join(f.target, 'archive-sync.md'), 'utf8'), /状态：synced/)
  assert.equal(readFileSync(join(f.main, 'beta/spec.md'), 'utf8'), '目标 beta\n')
  assert.ok(!existsSync(f.change))
})

test('独立同步：主规格保护占用时不写，解除后无需归档记录', t => {
  const f = archiveFixture(t)
  const plan = syncPlan(f)
  const busy = join(f.main, '.main-spec-sync.lock')
  mkdirSync(busy)
  assert.match(f.command('sync', plan).text, /占用/)
  assert.ok(!existsSync(join(f.main, 'alpha/spec.md')))
  rmSync(busy, { recursive: true })
  const done = f.command('sync', plan)
  assert.equal(done.code, 0, done.text)
  assert.equal(readFileSync(join(f.main, 'alpha/spec.md'), 'utf8'), '目标 alpha\n')
  assert.ok(existsSync(f.change) && !existsSync(join(f.change, 'archive-sync.md')))
})


test('归档复核后：并行撤销不能写，归档后两类发布均不重建原目录', t => {
  const f = archiveFixture(t)
  const injection = join(f.root, 'archive-race.cjs')
  const resultFile = join(f.change, 'competition.json')
  const withdraw = { expected: f.snapshot(), role: 'security', id: 'SEC-01', decision: 'R1:SEC-01:1', actor: '用户', reason: '复核', date: '2026-11-25' }
  writeFileSync(injection, `const fs = require('node:fs'); const { syncBuiltinESMExports } = require('node:module');
    const { spawnSync } = require('node:child_process'); const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (to.endsWith('2026-11-25-demo')) {
        const result = spawnSync(process.execPath, ${JSON.stringify([writeScript, 'withdraw', f.change])}, { input: ${JSON.stringify(JSON.stringify(withdraw))}, encoding: 'utf8' });
        fs.writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify({ code: result.status, error: result.stderr }));
      }
      return rename(from, to);
    }; syncBuiltinESMExports();`)
  f.put('verification.md', f.verified())
  const done = f.command('archive', f.args(), ['--require', injection])
  assert.equal(done.code, 0, done.text)
  const competed = JSON.parse(readFileSync(join(f.target, 'competition.json'), 'utf8'))
  assert.equal(competed.code, 1)
  assert.match(competed.error, /占用/)
  assert.equal(f.command('withdraw', withdraw).code, 1)
  assert.ok(!existsSync(f.change) && !existsSync(join(f.target, '.review-write.lock')))
  assert.equal(readFileSync(join(f.target, 'review/security.md'), 'utf8'), acceptedReport)
})

test('归档持有保护时第二进程不能发布 verify 报告', t => {
  const f = archiveFixture(t)
  const report = f.get('verification.md')
  const candidate = { expected: f.snapshot(), repo: f.root, fingerprint: f.fingerprint(), report: report + '\n另一个候选报告\n' }
  const inject = join(f.change, 'verify-during-archive.cjs')
  const outcome = join(f.root, 'verify-during-archive.json')
  writeFileSync(inject, `const fs = require('node:fs'); const { syncBuiltinESMExports } = require('node:module');
    const { spawnSync } = require('node:child_process'); const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (to.endsWith('2026-11-25-demo')) {
        const child = spawnSync(process.execPath, ${JSON.stringify([writeScript, 'verify', f.change])}, { input: ${JSON.stringify(JSON.stringify(candidate))}, encoding: 'utf8' });
        fs.writeFileSync(${JSON.stringify(outcome)}, JSON.stringify({ code: child.status, error: child.stderr }));
      }
      return rename(from, to);
    }; syncBuiltinESMExports();`)
  const moved = f.command('archive', f.args(), ['--require', inject])
  assert.equal(moved.code, 0, moved.text)
  const second = JSON.parse(readFileSync(outcome, 'utf8'))
  assert.equal(second.code, 1)
  assert.match(second.error, /写入保护被占用/)
  assert.equal(readFileSync(join(f.target, 'verification.md'), 'utf8'), report)
})

test('归档：没有关联条件的待完成撤销也拒绝移动', t => {
  const f = archiveFixture(t)
  const request = { expected: f.snapshot(), role: 'security', id: 'SEC-01', decision: 'R1:SEC-01:1', actor: '用户', reason: '复核', date: '2026-11-25' }
  assert.equal(f.command('withdraw', request).code, 0)
  const result = f.command('archive', f.args())
  assert.match(result.text, /待完成的撤销：SEC-01/)
  assert.ok(existsSync(f.change) && !existsSync(f.target))
})


test('verify 与归档只认可当前处理记录并拒绝失效报告', t => {
  const f = archiveFixture(t)
  const condition = pendingCondition.replace('| | 待处理 |', '| review/security.md | risk-accepted |')
  f.put('review-summary.md', `${condition}\n## 定稿与签字后修改\n\n定稿轮：R1\n\n## 人工确认区\n${signedSummary.split('\n').slice(2).join('\n')}`)
  const admitted = f.command('admit', { expected: f.snapshot() })
  assert.equal(admitted.code, 0, admitted.text)
  const body = acceptedReport.split('### SEC-01 · R1:SEC-01:1\n')[1]
  const handling = { path: 'review/security.md', decision: 'R1:SEC-01:1', hash: createHash('sha256').update(body).digest('hex') }
  const conditions = [{ id: 'R1-C01', closed: true, handling }]
  const publish = f.command('verify', { expected: f.snapshot(), repo: f.root, fingerprint: f.fingerprint(), report: f.verified(), conditions })
  assert.equal(publish.code, 0, publish.text)
  assert.match(f.get('verification.md'), /Review-Conditions-SHA256:/)
  f.put('review/security.md', acceptedReport + '\n- 理由：记录有更新\n')
  const mismatch = f.command('archive', f.args())
  assert.match(mismatch.text, /条件或处理记录与 verify 报告不匹配/)
  f.put('review/security.md', acceptedReport + '\n- 撤销人：用户\n')
  assert.match(f.command('archive', f.args()).text, /未闭环.*R1-C01/)
  assert.match(f.command('admit', { expected: f.snapshot() }).text, /评审条件 R1-C01/)
  assert.ok(existsSync(f.change) && !existsSync(f.target))
})


test('运行假设：必选等级不合规时不分发，L1 不要求该区块', async () => {
  const options = { capture: { assumptionsValid: false } }
  await assert.rejects(run({ change: 'demo', preReview: selection(['security'], false, 'L2') }, options), /运行假设[^\n]*停止分发/)
  await assert.rejects(run({ change: 'demo', preReview: { ...selection(['security'], false, 'L2'), solution: 'MVP' } }, options), /运行假设[^\n]*停止分发/)
  assert.deepEqual((await run({ change: 'demo', preReview }, options)).reviewed, ['database', 'security'])
})
