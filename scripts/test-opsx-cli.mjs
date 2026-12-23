/**
 * opsx 统一 CLI 端到端集成与单元测试（Seam: node skills/openspec-technical-review/scripts/opsx.mjs <subcommand>）。
 * 在临时 Git 仓库中通过真实进程调用验证各子命令退出码、状态文件、门禁阻断与故障恢复行为。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readOpsxState, prepareOpsxState } from '../skills/openspec-technical-review/scripts/lib/opsx-state.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OPSX_BIN = path.join(REPO_ROOT, 'skills/openspec-technical-review/scripts/opsx.mjs')
const GATE_BIN = path.join(REPO_ROOT, 'skills/openspec-technical-review/scripts/implementation-gate.mjs')
const SKILLS_ROOT = path.join(REPO_ROOT, 'skills')

/** 创建带初始提交与最小 openspec/config.yaml 的临时 Git 仓库。 */
function createTempRepo(extraConfig = '') {
  const dir = mkdtempSync(path.join(tmpdir(), 'opsx-cli-test-'))
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['config', 'user.name', 'tigger'], { cwd: dir })
  execFileSync('git', ['config', 'user.email', 'tigger@example.com'], { cwd: dir })
  mkdirSync(path.join(dir, 'openspec/changes'), { recursive: true })
  writeFileSync(path.join(dir, 'openspec/config.yaml'), `schema: spec-driven\n${extraConfig}`, 'utf8')
  writeFileSync(path.join(dir, 'README.md'), '# demo\n', 'utf8')
  execFileSync('git', ['add', '.'], { cwd: dir })
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir })
  // 为临时测试环境构造信任配置，将仓库 skills 根加入 trustedSkillRoots 供 progress.mjs 核验。
  const trustConfig = path.join(dir, '.test-trust-config.json')
  writeFileSync(trustConfig, JSON.stringify({ trustedSkillRoots: [SKILLS_ROOT] }), 'utf8')
  return {
    dir,
    env: { ...process.env, OPENSPEC_TELEMETRY: '0', OPENSPEC_TRUST_CONFIG: trustConfig },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

function runOpsx(args, { cwd, env, input, timeout } = {}) {
  return spawnSync(process.execPath, [OPSX_BIN, ...args], {
    cwd,
    env: env ?? { ...process.env, OPENSPEC_TELEMETRY: '0' },
    input,
    timeout,
    encoding: 'utf8',
  })
}

function publicationFixture(repo) {
  const change = 'publish-demo'
  const init = runOpsx(['init', change], { cwd: repo.dir, env: repo.env })
  assert.equal(init.status, 0, init.stderr)
  const root = path.join(repo.dir, 'openspec/changes', change)
  writeFileSync(path.join(root, 'tasks.md'), '# Tasks: publish-demo\n\n- [x] T1.1 测试发布\n', 'utf8')
  const snapshot = () => JSON.parse(execFileSync(process.execPath, [REVIEW_WRITE_BIN, 'snapshot', root], { encoding: 'utf8' }))
  const gate = (command, ...args) => spawnSync(process.execPath, [GATE_BIN, command, root, ...args], { cwd: repo.dir, encoding: 'utf8' })
  const qualityInput = fields => ({ baseline: gate('baseline').stdout, ...fields })
  const call = (command, input, env = repo.env) => runOpsx([command, change], {
    cwd: repo.dir, env, input: typeof input === 'string' ? input :
      JSON.stringify(command === 'quality-publish' && input.baseline === undefined ? qualityInput(input) : input),
  })
  const verifyInput = fields => ({ expected: snapshot(), expectedFingerprint: JSON.parse(gate('facts').stdout).verification.expectedFingerprint, ...fields })
  const read = file => readFileSync(path.join(root, file), 'utf8')
  return { root, call, snapshot, read, gate, qualityInput, verifyInput }
}

function ruleFixture(t, managed = true) {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const f = publicationFixture(repo)
  const write = (name, body) => writeFileSync(path.join(f.root, name), body)
  if (!managed) {
    rmSync(path.join(f.root, '.opsx'), { recursive: true })
    write('.openspec.yaml', 'schema: spec-driven\n')
  }
  write('proposal.md', '## 第一性原理分析\n目标：修复筛选\n## What Changes\n评审依据版本：1\n')
  write('design.md', '## 推荐方案\n候选 A 是 MVP，选择完整方案 B。\n')
  write('tasks.md', '# Tasks\n## Slice 01: 筛选\nSeam: CLI\nEvidence: evidence/slice-01.md\n- [ ] 1.1 修复\n')
  mkdirSync(path.join(f.root, 'specs/query'), { recursive: true })
  write('specs/query/spec.md', '筛选恢复')
  const decision = () => JSON.parse(f.gate('pre-review').stdout)
  const line = (selection = '分级：L1 ｜ 规则版本：1 ｜ 方案：完整方案 ｜ 编码前：免审 ｜ 业务复核：否 ｜ 专项：无 ｜ 信号：无') =>
    `> ${selection} ｜ 判定人：测试 ｜ 日期：2026-12-15 ｜ 依据：只恢复列表筛选，分页和权限不变 ｜ 规划：${decision().planningHash}`
  const run = (command, args = [], input, env = repo.env) => runOpsx([command, 'publish-demo', ...args], { cwd: repo.dir, env, input: JSON.stringify(input) })
  const verify = () => spawnSync(process.execPath, [REVIEW_WRITE_BIN, 'verify-approval', f.root], { encoding: 'utf8' })
  const denied = () => runApprovalHook(repo.dir, 'publish-demo').denied
  return { ...f, repo, write, decision, line, run, verify, denied }
}

test('开工判定：无汇总只放行当前版本的明确免审，旧候选不能在换角色后准入', t => {
  const f = ruleFixture(t, false)
  assert.equal(f.verify().status, 1)
  assert.equal(f.denied(), true)
  f.write('overview.md', f.line())
  assert.equal(f.verify().status, 0)
  assert.equal(f.denied(), false)
  assert.equal(JSON.parse(f.run('status', ['--json']).stdout).rule, 'R6')
  const admit = expected => spawnSync(process.execPath, [REVIEW_WRITE_BIN, 'admit', f.root], { encoding: 'utf8', input: JSON.stringify({ expected }) })
  const original = f.snapshot()
  assert.equal(admit(original).status, 0)
  f.write('overview.md', f.line().replace('L1', 'L2').replace('免审', '必评').replace('复核：否', '复核：是'))
  assert.equal(admit(original).status, 1)
  assert.equal(f.verify().status, 1)
  assert.equal(f.denied(), true)
  assert.equal(JSON.parse(f.run('status', ['--json']).stdout).rule, 'R2')
  assert.equal(f.run('slice-done', ['01', '--cmd', 'true']).status, 1)
  assert.equal(f.run('finish').status, 1)
  assert.equal(existsSync(path.join(f.root, 'evidence/slice-01.md')), false)
})

test('开工判定：CI 对活动与新归档的必评无汇总一致拒绝', t => {
  for (const managed of [true, false]) {
    const f = ruleFixture(t, managed)
    const git = (...args) => execFileSync('git', args, { cwd: f.repo.dir })
    f.write('overview.md', f.line().replace('L1', 'L2').replace('免审', '必评').replace('复核：否', '复核：是'))
    for (const area of ['active', 'archive']) {
      if (area === 'archive') {
        mkdirSync(path.join(f.root, '../archive'), { recursive: true })
        git('mv', 'openspec/changes/publish-demo', 'openspec/changes/archive/publish-demo')
      }
      git('add', 'openspec')
      git('commit', '-qm', area)
      const ci = runOpsx(['ci-check', '--base', 'HEAD~1'], { cwd: f.repo.dir, env: f.repo.env })
      assert.equal(ci.status, 1, ci.stderr)
      assert.ok((ci.stdout + ci.stderr).includes(`${area}:publish-demo`))
    }
  }
})

test('开工判定：正常受管状态也不能把必评缺汇总变成已批准', t => {
  const f = ruleFixture(t)
  assert.equal(f.denied(), true)
  assert.equal(f.verify().status, 1)
  assert.equal(f.run('slice-done', ['01', '--cmd', 'true']).status, 1)
  assert.equal(f.run('finish').status, 1)
  assert.equal(JSON.parse(f.read('.opsx/state.json')).approval, null)
  rmSync(path.join(f.root, '.opsx/state.json'))
  assert.equal(f.denied(), true)
  assert.equal(f.decision().managed, true)
})

test('提交判定：候选必须显式提交，保留正文与批准基线，拒绝旧摘要', t => {
  for (const managed of [true, false]) {
    const f = ruleFixture(t, managed)
    f.write('overview.md', '# 总览\n> 分级：未判定\n## 保留内容\n')
    const before = managed && JSON.parse(f.read('.opsx/state.json'))
    assert.equal(f.run('check-plan').status, 1)
    const submit = input => f.run('check-plan', ['--pre-review'], input)
    const old = { line: f.line(), previous: f.decision().previous }
    assert.equal(submit({ line: old.line }).status, 1)
    const result = submit(old)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(JSON.parse(result.stdout).exempt, true)
    assert.equal(f.read('overview.md'), `# 总览\n${old.line}\n## 保留内容\n`)
    assert.equal(f.verify().status, 0)
    assert.equal(submit(old).status, 1)
    f.write('tasks.md', f.read('tasks.md').replace('[ ]', '[x]'))
    assert.equal(f.run('check-plan').status, 0)
    if (managed) {
      const state = JSON.parse(f.read('.opsx/state.json'))
      assert.equal(state.approval, null)
      assert.deepEqual(state.planningHashes, before.planningHashes)
      assert.equal(state.tier, 'L1')
    } else assert.equal(existsSync(path.join(f.root, '.opsx')), false)
  }
})

test('提交判定：写行中断须显式重提，状态超限不得先替换总览', t => {
  const f = ruleFixture(t)
  const submit = (input, env) => f.run('check-plan', ['--pre-review'], input, env)
  const input = { line: f.line(), previous: null }
  assert.equal(submit(input, { ...f.repo.env, OPSX_FAULT_INJECT: 'after-tier-line' }).status, 1)
  assert.equal(f.verify().status, 1)
  assert.equal(submit(input).status, 1)
  assert.equal(submit({ ...input, previous: f.decision().previous }).status, 0)
  assert.equal(f.verify().status, 0)
  const state = JSON.parse(f.read('.opsx/state.json'))
  delete state.preReview
  state.padding = 'a'.repeat(65500 - Buffer.byteLength(JSON.stringify(state)))
  f.write('.opsx/state.json', JSON.stringify(state))
  const before = f.read('overview.md')
  assert.equal(submit({ line: input.line.replace('L1', 'L0'), previous: f.decision().previous }).status, 2)
  assert.equal(f.read('overview.md'), before)
})

test('免审失效：锁内仅记录提案差异，中断、并发与重复恢复不得复用旧判定', t => {
  for (const managed of [true, false]) {
    const f = ruleFixture(t, managed)
    const old = { line: f.line(), previous: null }
    assert.equal(f.run('check-plan', ['--pre-review'], old).status, 0)
    const expected = f.snapshot()
    const proposal = f.read('proposal.md') + '导出共用查询，影响待查。\n'
    const record = () => spawnSync(process.execPath, [REVIEW_WRITE_BIN, 'publish', f.root], {
      input: JSON.stringify({ expected, previous: expected.previous, planning: { 'proposal.md': proposal } }), encoding: 'utf8',
    })
    const result = record()
    assert.equal(result.status, 0, result.stderr)
    assert.equal(f.read('proposal.md'), proposal)
    assert.equal(f.decision().decision, 'invalid')
    assert.equal(f.denied(), true)
    assert.equal(f.run('check-plan', ['--pre-review'], { ...old, previous: expected.previous }).status, 1)
    assert.equal(record().status, 1)
    assert.equal(f.read('proposal.md'), proposal)
    assert.equal(existsSync(path.join(f.root, 'review-summary.md')), false)
    assert.equal(f.run('check-plan', ['--pre-review'], { line: f.line().replace('只恢复列表筛选', '列表与导出已补查'), previous: f.decision().previous }).status, 0)
    assert.equal(record().status, 1)
  }
})

function businessFixture(t, roles = [], managed = true) {
  const f = ruleFixture(t, managed)
  const line = f.line().replace('L1', 'L2').replace('免审', '必评').replace('复核：否', '复核：是')
    .replace('专项：无', `专项：${roles.join('、') || '无'}`).replace('只恢复列表筛选，分页和权限不变', '退款改变积分规则，见退款/退一元')
  const submit = f.run('check-plan', ['--pre-review'], { previous: null, line })
  assert.equal(submit.status, 0, submit.stderr)
  const coverage = [{ rule: '退款积分', scenario: '退款/退一元', basis: '用户决定 | 退款规则', conclusion: '相符', expectedResult: '10', designResult: '10' }]
  const request = (extra = {}) => ({ expected: f.snapshot(), previous: f.decision().previous, baselineSequence: 0,
    round: 'R1', tier: 'L2', roles: ['business', ...roles], findings: [], businessCoverage: coverage, ...extra })
  const approve = () => runApproveInPty(['approve', 'publish-demo'], { cwd: f.repo.dir, env: f.repo.env })
  return { ...f, line, request, approve }
}

test('业务复核：唯一角色也须提供覆盖、发布报告并经终端批准', t => {
  const f = businessFixture(t)
  assert.equal(f.call('review-publish', f.request({ businessCoverage: [] })).status, 1)
  const result = f.call('review-publish', f.request())
  assert.equal(result.status, 0, result.stderr)
  assert.match(f.read('review/business.md'), /退款积分.*退一元.*10.*10/)
  assert.deepEqual(JSON.parse(f.gate('hygiene').stdout).warnings, [])
  assert.match(f.read('review-summary.md'), /业务覆盖.*review\/business.md/)
  assert.equal(f.decision().needsReview, false)
  assert.equal(f.verify().status, 1)
  assert.equal(JSON.parse(f.run('status', ['--json']).stdout).rule, 'R5')
  assert.ok(JSON.parse(f.gate('archive').stdout).blockers.some(reason => reason.includes('编码前评审')))

  const approval = f.approve()
  assert.equal(approval.status, 0, approval.stdout + approval.stderr)
  assert.equal(f.verify().status, 0)
  rmSync(path.join(f.root, 'review/business.md'))
  assert.equal(f.decision().decision, 'invalid')
  assert.equal(f.verify().status, 1)
  assert.equal(f.denied(), true)
})

test('业务复核：撤销 BIZ 接受记录后按原问题重算，报告仍可再审', t => {
  const f = businessFixture(t)
  const finding = technicalFinding({ id: 'BIZ-01', impact: '[目标 1] 退券资格未定' })
  assert.equal(f.call('review-publish', f.request({ findings: [finding] })).status, 0)
  const closure = { id: 'BIZ-01', role: 'business', status: 'risk-accepted', basis: '用户决定', actor: 'owner',
    date: '2026-12-15', source: 'fixture', reason: '范围有限', pickup: '权益改变' }
  const second = f.call('review-publish', f.request({ round: 'R2', closures: [closure] }))
  assert.equal(second.status, 0, second.stderr)
  const act = verb => spawnSync(process.execPath, [REVIEW_WRITE_BIN, verb, f.root], {
    input: JSON.stringify({ ...closure, expected: f.snapshot(), roles: ['business'], decision: 'R2:BIZ-01:1' }), encoding: 'utf8',
  })
  for (const verb of ['withdraw', 'recover']) {
    const res = act(verb)
    assert.equal(res.status, 0, res.stderr)
  }
  assert.match(f.read('review-summary.md'), /Gate-Verdict: BLOCKED/)
  assert.match(f.read('review/business.md'), /BIZ-01 .*Blocker .*R1 .*open/)
  assert.equal(f.verify().status, 1)
  assert.equal(f.decision().decision, 'required')
  assert.equal(JSON.parse(f.run('status', ['--json']).stdout).rule, 'R3')
})

test('部分发布：业务阻断时专项只列待执行，补齐前不能批准或复用旧专项', t => {
  const f = businessFixture(t, ['concurrency'])
  mkdirSync(path.join(f.root, 'review'), { recursive: true })
  f.write('review/concurrency.md', '# 旧报告，不是本轮结果')
  const partial = f.request({ rerun: ['business'], pendingRoles: ['concurrency'],
    findings: [technicalFinding({ id: 'BIZ-01', impact: '[目标 1] 退券规则未定' })] })
  for (const bad of [{ findings: [] }, { pendingRoles: ['business'] }, { pendingRoles: [] }, { roles: ['business'] },
    { pendingRoles: ['concurrency', 'concurrency'] }, { rerun: partial.roles }, { previous: 'f'.repeat(64) }]) {
    const res = f.call('review-publish', { ...partial, ...bad })
    assert.equal(res.status, 1, JSON.stringify(bad))
  }
  const first = f.call('review-publish', partial)
  assert.equal(first.status, 0, first.stderr)
  assert.match(f.read('review-summary.md'), /待执行/)
  assert.doesNotMatch(f.read('review-summary.md'), /review[/]concurrency.md/)
  assert.deepEqual(JSON.parse(f.gate('facts').stdout).technicalReview.pendingRoles, ['concurrency'])
  assert.equal(JSON.parse(f.run('status', ['--json']).stdout).rule, 'R3')
  assert.equal(f.verify().status, 1)
  const closures = [{ id: 'BIZ-01', role: 'business', status: 'closed', actor: 'owner', date: '2026-12-15',
    source: '测试', reason: '规则已确认', basis: 'design.md:1' }]
  assert.equal(f.call('review-publish', f.request({ round: 'R2', rerun: ['business'], closures })).status, 1)
  const complete = f.call('review-publish', f.request({ round: 'R2', closures }))
  assert.equal(complete.status, 0, complete.stderr)
  assert.equal(JSON.parse(complete.stdout).verdict, 'READY_FOR_HUMAN_APPROVAL')
  assert.deepEqual(JSON.parse(f.gate('facts').stdout).technicalReview.pendingRoles, [])
})

test('部分发布：业务覆盖转义与同版中断重放，不可漏掉计算结果', t => {
  const f = businessFixture(t, ['security'])
  const original = f.request()
  const row = original.businessCoverage[0]
  for (const bad of [{ ...row, designResult: '' }, { ...row, basis: '' }, { ...row, rule: 'Gate-Level: L0' }]) {
    assert.equal(f.call('review-publish', { ...original, businessCoverage: [bad] }).status, 1)
  }
  assert.equal(f.call('review-publish', original, { ...f.repo.env, OPSX_FAULT_INJECT: 'before-state-commit' }).status, 1)
  assert.equal(f.verify().status, 1)
  assert.equal(f.call('review-publish', original).status, 0)
  assert.ok(f.read('review/business.md').includes('用户决定 \u005c| 退款规则'))
  const old = f.request({ round: 'R2' })
  assert.equal(f.run('check-plan', ['--pre-review'], { previous: old.previous, line: f.line.replace('专项：security', '专项：database') }).status, 0)
  assert.equal(f.call('review-publish', old).status, 1)
  assert.equal(f.decision().needsReview, true)
})

test('判定和批准：措辞与撤回说明仍保留原必评记录，重新批准而非重审', t => {
  const f = businessFixture(t)
  assert.equal(f.call('review-publish', f.request()).status, 0)
  assert.equal(f.approve().status, 0)
  const initial = JSON.parse(f.read('.opsx/state.json')).approval
  const plan = f.read('design.md')
  for (const tier of ['wording', 'scope-narrowing', 'design-change']) {
    f.write('design.md', plan + { wording: '原方案说明。', 'scope-narrowing': '', 'design-change': '新增规则' }[tier])
    const diff = f.run('diff-check', ['--tier', tier])
    assert.equal(diff.status, 0, diff.stderr)
    const update = f.run('check-plan', ['--pre-review'], { previous: f.decision().previous,
      line: f.line.replace(/[a-f0-9]{64}$/, f.decision().planningHash) })
    assert.equal(update.status, 0, update.stderr)
    assert.equal(f.verify().status, 1)
    assert.equal(f.decision().needsReview, tier === 'design-change', tier)
    if (tier !== 'design-change') {
      const approved = f.approve()
      assert.equal(approved.status, 0, approved.stdout + approved.stderr)
      assert.equal(f.verify().status, 0)
      assert.deepEqual(readOpsxState(f.root).approvalHistory[0], initial)
    } else assert.equal(JSON.parse(f.run('status', ['--json']).stdout).rule, 'R2')
  }
})

test('判定和批准：终端确认期间切换判定，或批准后跳过登记均拒绝', t => {
  const f = businessFixture(t)
  assert.equal(f.call('review-publish', f.request()).status, 0)
  const changed = runApproveInPty(['approve', 'publish-demo'], { cwd: f.repo.dir, env: f.repo.env,
    modifyBeforeCodeFile: path.join(f.root, 'overview.md'), modifyBeforeCodeContent: `\n${f.line}\n` })
  assert.equal(changed.status, 1)
  assert.equal(JSON.parse(f.read('.opsx/state.json')).approval, null)
  f.write('overview.md', f.line + '\n')
  assert.equal(f.approve().status, 0)
  const old = f.decision().previous
  f.write('design.md', f.read('design.md') + '新说明')
  const update = f.run('check-plan', ['--pre-review'], { previous: old, line: f.line.replace(/[a-f0-9]{64}$/, f.decision().planningHash) })
  assert.equal(update.status, 1)
  assert.match(update.stderr, /diff-check/)
  assert.equal(f.decision().previous, old)
})

test('场景验收：免审保留双轴覆盖与动作，缺少等值边界证据不得发布通过', t => {
  const f = ruleFixture(t)
  const submit = f.run('check-plan', ['--pre-review'], { previous: null, line: f.line().replace('完整方案', 'MVP') })
  assert.equal(submit.status, 0, submit.stderr)
  const finding = technicalFinding({ id: 'SPEC-01', severity: 'Major', actionCategory: 'add-task', summary: '缺少等值回归' })
  const result = f.call('quality-publish', { findings: [finding], evidence: {
    'spec-fidelity': { coverage: [['筛选/等值', 'query.js:1', '缺等值输入', '未覆盖']] },
  } })
  assert.equal(result.status, 0, result.stderr)
  assert.match(f.read('review/spec-fidelity.md'), /筛选[/]等值.*缺等值输入/)
  assert.match(f.read('review/spec-fidelity.md'), /分类 补任务/)
  const verify = f.call('verify-publish', f.verifyInput({
    checks: [{ name: '筛选/等值', evidence: '缺等值输入', passed: false }],
    issues: [{ severity: 'CRITICAL', message: '缺少筛选结果与分页回归' }],
  }))
  assert.equal(verify.status, 0, verify.stderr)
  assert.equal(JSON.parse(verify.stdout).verdict, 'FAIL')
  assert.match(f.read('verification.md'), /筛选[/]等值.*未通过.*缺等值输入/)
  assert.match(f.read('verification.md'), /Review-Conditions-SHA256: [a-f0-9]{64}/)
})

test('部分发布：第三轮处理业务阻断后同轮补跑，不得提前批准或重跑业务', t => {
  const f = businessFixture(t, ['concurrency'])
  const partial = { round: 'R3', rerun: ['business'], pendingRoles: ['concurrency'] }
  const finding = technicalFinding({ id: 'BIZ-01', impact: '[目标 1] 退券规则未定' })
  assert.equal(f.call('review-publish', f.request({ ...partial, findings: [finding] })).status, 0)
  const closure = { id: 'BIZ-01', role: 'business', status: 'risk-accepted', basis: '用户决定', actor: 'owner',
    date: '2026-12-15', source: 'fixture', reason: '仅演示', pickup: '正式启用时' }
  const resolve = f.call('review-publish', f.request({ ...partial, closures: [closure] }))
  assert.equal(resolve.status, 0, resolve.stderr)
  assert.equal(JSON.parse(resolve.stdout).verdict, 'BLOCKED')
  assert.equal(f.verify().status, 1)
  const previous = f.read('review/business.md')
  const resume = f.request({ round: 'R3', rerun: ['concurrency'], businessCoverage: undefined, reuseBasis: { business: '已接受 R3:BIZ-01:1，同版覆盖完整' } })
  assert.equal(f.call('review-publish', { ...resume, round: 'R4' }).status, 1)
  const done = f.call('review-publish', resume)
  assert.equal(done.status, 0, done.stderr)
  assert.equal(JSON.parse(done.stdout).verdict, 'READY_FOR_HUMAN_APPROVAL')
  assert.equal(f.read('review/business.md'), previous)
})

function registration(snapshot, last = 1, tier = '措辞') {
  const files = Object.entries(snapshot.planning).map(([file, sha]) => `| \`${file}\` | \`${sha}\` |`)
  return ['## 15. 定稿与签字后修改', '', '| 序号 | 日期 | 轮次 | 文件:行号 | 关联 | 规划档位 | 说明 |',
    '|---|---|---|---|---|---|---|', `| 1 | 2026-12-15 | R1 | design.md:1 | — | ${tier} | 用户选择：${tier} |`,
    '', '### 已核对版本', '', '| 文件 | 原始 SHA-256 |', '|---|---|', ...files,
    `任务内容 SHA-256：\`${snapshot.taskContent}\`。已核对登记的最后序号：${last}。`, ''].join('\n')
}

test('STD-02 非受管判定和规划检查共用带编号标题、反引号表及末序号', t => {
  const f = businessFixture(t, [], false)
  assert.equal(f.call('review-publish', f.request()).status, 0)
  const original = f.read('review-summary.md').replace('__________', 'owner')
  f.write('design.md', f.read('design.md') + '说明')
  const current = f.snapshot()
  const summary = last => original.replace('## 人工确认区', registration(current, last) + '\n## 人工确认区')
  f.write('review-summary.md', summary(1))
  assert.equal(f.run('check-plan', ['--pre-review'], { previous: current.previous,
    line: f.line.replace(/[a-f0-9]{64}$/, f.decision().planningHash) }).status, 0)
  const check = () => JSON.parse(spawnSync(process.execPath, [REVIEW_WRITE_BIN, 'plan-check', f.root], { encoding: 'utf8' }).stdout)
  assert.equal(f.decision().needsReview, false)
  assert.equal(check().verdict, 'NEED_CONFIRM')
  f.write('review-summary.md', summary(0))
  assert.notEqual(f.verify().status, 0)
  assert.equal(check().verdict, 'BLOCKED')
})

test('STD-01 迁移首轮旧决定后报告摘要与实际正文一致，能够批准', t => {
  const f = businessFixture(t, ['architecture'])
  mkdirSync(path.join(f.root, 'review'), { recursive: true })
  f.write('review/architecture.md', ['# 架构 R1', '## Findings',
    '| ARCH-01 | Major | 查询 | design.md:1 | query | 约束 | [T1] 测试 | [目标 1] 风险 | 保留 | risk-accepted |',
    '## 处理记录', '> **risk accepted**：ARCH-01', '> 理由：测试', '> 触发阈值：范围变化', '> 接受人：owner 日期：2026-12-15', ''].join('\n'))
  const result = f.call('review-publish', f.request({ round: 'R2' }))
  assert.equal(result.status, 0, result.stderr)
  assert.match(f.read('review/architecture.md'), /旧决定标识：R1:ARCH-01:1/)
  assert.equal(f.decision().decision, 'required', f.decision().reason)
  assert.equal(f.approve().status, 0)
  assert.equal(f.verify().status, 0)
})

function registerUnmanaged(f, planning, tier = '措辞') {
  const expected = f.snapshot()
  const next = { ...expected, planning: { ...expected.planning } }
  for (const [file, body] of Object.entries(planning)) {
    next.planning[file] = createHash('sha256').update(body).digest('hex')
    if (file === 'tasks.md') next.taskContent = next.planning[file]
  }
  const summary = f.read('review-summary.md').replace('## 人工确认区', registration(next, 1, tier) + '\n## 人工确认区')
  const submit = text => spawnSync(process.execPath, [REVIEW_WRITE_BIN, 'publish', f.root], { encoding: 'utf8',
    input: JSON.stringify({ expected, previous: expected.previous, roles: ['business'], reports: {}, summary: text, planning }) })
  assert.equal(submit(summary.replace('Technical Review Approved: owner', 'Technical Review Approved: __________')).status, 1)
  assert.equal(submit(summary.replace('业务覆盖：', '替换结论：')).status, 1)
  const result = submit(summary)
  assert.equal(result.status, 0, result.stderr)
  assert.match(f.read('review-summary.md'), /Technical Review Approved: owner/)
}

test('SPEC-01 非受管仅改措辞不重发业务报告，保留签字和原结论', t => {
  const f = businessFixture(t, [], false)
  assert.equal(f.call('review-publish', f.request()).status, 0)
  f.write('review-summary.md', f.read('review-summary.md').replace('__________', 'owner'))
  const prior = f.read('review/business.md')
  registerUnmanaged(f, { 'design.md': f.read('design.md') + '措辞调整' })
  assert.equal(f.verify().status, 1)
  const result = f.run('check-plan', ['--pre-review'], { previous: f.decision().previous,
    line: f.line.replace(/[a-f0-9]{64}$/, f.decision().planningHash) })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(f.verify().status, 0)
  assert.equal(f.read('review/business.md'), prior)
  assert.equal(existsSync(path.join(f.root, '.opsx')), false)
})

test('SPEC-02 冻结待执行项不能在修改规格并重判后沿用旧业务报告', t => {
  const f = businessFixture(t, ['concurrency'])
  const partial = { round: 'R3', rerun: ['business'], pendingRoles: ['concurrency'] }
  const finding = technicalFinding({ id: 'BIZ-01', impact: '[目标 1] 退券未定' })
  assert.equal(f.call('review-publish', f.request({ ...partial, findings: [finding] })).status, 0)
  const closure = { id: 'BIZ-01', role: 'business', status: 'risk-accepted', basis: '用户决定', actor: 'owner',
    date: '2026-12-15', source: 'fixture', reason: '仅演示', pickup: '正式启用时' }
  assert.equal(f.call('review-publish', f.request({ ...partial, closures: [closure] })).status, 0)
  f.write('specs/query/spec.md', '改变退券资格')
  assert.equal(f.run('check-plan', ['--pre-review'], { previous: f.decision().previous,
    line: f.line.replace(/[a-f0-9]{64}$/, f.decision().planningHash) }).status, 0)
  const before = [f.read('review-summary.md'), f.read('.opsx/state.json')]
  const resume = f.request({ round: 'R3', rerun: ['concurrency'], businessCoverage: undefined, reuseBasis: { business: '原报告' } })
  assert.equal(f.call('review-publish', resume).status, 1)
  assert.deepEqual([f.read('review-summary.md'), f.read('.opsx/state.json')], before)
})

test('STD-03 SPEC-03 冻结部分发布在三个中断点仅可原样重放', t => {
  for (const fault of ['after-blocked-summary', 'after-reports-write', 'before-state-commit']) {
    const f = businessFixture(t, ['concurrency'])
    const req = f.request({ round: 'R3', rerun: ['business'], pendingRoles: ['concurrency'],
      findings: [technicalFinding({ id: 'BIZ-01', impact: '[目标 1] 待确认' })] })
    assert.equal(f.call('review-publish', req, { ...f.repo.env, OPSX_FAULT_INJECT: fault }).status, 1)
    assert.equal(f.verify().status, 1)
    for (let i = 0; i < 2; i++) {
      const again = f.call('review-publish', req)
      assert.equal(again.status, 0, again.stderr)
      assert.equal(JSON.parse(again.stdout).verdict, 'BLOCKED')
      assert.deepEqual(JSON.parse(f.read('.opsx/state.json')).technicalReview.pendingRoles, ['concurrency'])
    }
    assert.equal(f.call('review-publish', { ...req, expected: f.snapshot() }).status, 1)
  }
})

test('SPEC-05 待执行专项原问题和条件在部分发布、撤销恢复及补评中保留', t => {
  const f = businessFixture(t, ['concurrency'])
  const findings = ['Blocker', 'Major'].map((severity, index) => technicalFinding({ id: `CONC-0${index + 1}`, severity, impact: '[目标 1] 时序未定' }))
  const condition = { id: 'R1-C01', role: 'concurrency', finding: 'CONC-02', wording: '验证交错', status: '待处理', location: '' }
  const accepted = technicalFinding({ id: 'BIZ-02', impact: '[目标 1] 旧问题' })
  assert.equal(f.call('review-publish', f.request({ findings: [...findings, accepted], conditions: [condition] })).status, 0)
  const partial = f.request({ round: 'R2', rerun: ['business'], pendingRoles: ['concurrency'],
    findings: [technicalFinding({ id: 'BIZ-01', impact: '[目标 1] 业务待确认' })],
    closures: [{ id: 'BIZ-02', role: 'business', status: 'risk-accepted', actor: 'owner', basis: '用户决定', date: '2026-12-15', source: '测试', reason: '演示', pickup: '上线' }] })
  const response = f.call('review-publish', partial)
  assert.equal(response.status, 0, response.stderr)
  function checkPending() {
    const text = f.read('review-summary.md')
    assert.match(text, /CONC-01 .*Blocker/)
    assert.match(text, /CONC-02 .*Major/)
    assert.match(text, /R1-C01/)
    assert.doesNotMatch(text, /review[/]concurrency.md/)
    const ids = JSON.parse(f.read('.opsx/state.json')).technicalReview.findings.map(row => row.id)
    assert.ok(ids.includes('CONC-01') && ids.includes('CONC-02'))
  }
  checkPending()
  for (const cmd of ['withdraw', 'recover']) {
    const response = spawnSync(process.execPath, [REVIEW_WRITE_BIN, cmd, f.root], { encoding: 'utf8',
      input: JSON.stringify({ ...partial.closures[0], decision: 'R2:BIZ-02:1', expected: f.snapshot(), roles: partial.roles }) })
    assert.equal(response.status, 0, response.stderr)
  }
  checkPending()
  assert.equal(f.call('review-publish', f.request({ round: 'R3' })).status, 1)
})

test('SPEC-08 仅业务和仅技术的汇总都能定位同版未选依据', t => {
  for (const business of [true, false]) {
    const f = ruleFixture(t)
    const line = f.line().replace('L1', 'L2').replace('免审', '必评').replace('只恢复列表筛选，分页和权限不变', '未选专项依据见设计的影响范围')
      .replace('复核：否', business ? '复核：是' : '复核：否').replace('专项：无', business ? '专项：无' : '专项：database')
    assert.equal(f.run('check-plan', ['--pre-review'], { line, previous: null }).status, 0)
    const result = f.call('review-publish', { expected: f.snapshot(), previous: f.decision().previous,
      baselineSequence: 0, round: 'R1', tier: 'L2', roles: [business ? 'business' : 'database'], findings: [],
      businessCoverage: business ? [{ rule: '退款', scenario: '退款/退券', basis: '用户决定', conclusion: '相符' }] : undefined })
    assert.equal(result.status, 0, result.stderr)
    assert.match(f.read('review-summary.md'), /未选专项依据.*overview\.md.*分级行/)
    assert.ok(f.read('review-summary.md').includes(f.decision().planningHash))
  }
})

test('SPEC-06 受管运行假设复用 basis 记录用户选择，措辞收窄重签，放宽重审', t => {
  const f = businessFixture(t)
  const setUsers = value => f.write('design.md', `## 推荐方案\n完整方案\n## 运行假设\n- 用户：${value}\n- 威胁模型：按 ADR-0016\n- 规模上限：订单 100 笔`)
  const submit = () => f.run('check-plan', ['--pre-review'], { previous: f.decision().previous,
    line: f.line.replace(/[a-f0-9]{64}$/, f.decision().planningHash) })
  setUsers('10 人')
  assert.equal(submit().status, 0)
  assert.equal(f.call('review-publish', f.request()).status, 0)
  assert.equal(f.approve().status, 0)
  for (const [value, tier, basis] of [
    ['十人', 'wording', '用户选择：原值 10 人，新值十人，含义不变'],
    ['5 人', 'scope-narrowing', '用户选择：原值十人，新值 5 人，触发阈值：人数超过 5 人'],
    ['20 人', 'design-change'],
  ]) {
    setUsers(value)
    if (basis) assert.equal(f.run('diff-check', ['--tier', tier, '--basis', basis + '\n无效']).status, 1)
    const res = f.run('diff-check', ['--tier', tier, ...(basis ? ['--basis', basis] : [])])
    assert.equal(res.status, 0, res.stderr)
    assert.equal(JSON.parse(res.stdout).record.basis, basis)
    if (basis) assert.ok(f.read('review-summary.md').includes(basis))
    assert.equal(submit().status, 0)
    assert.equal(f.verify().status, 1)
    assert.equal(f.decision().needsReview, !basis)
    if (basis) assert.equal(f.approve().status, 0)
  }
})

test('SPEC-11 仅删除计费修改时保留筛选、原报告和签字义务，条件失效时拒绝', t => {
  for (const managed of [true, false]) {
    const f = businessFixture(t, [], managed)
    const retained = { 'proposal.md': f.read('proposal.md'), 'design.md': '## 推荐方案\n恢复筛选，保留权限。\n',
      'specs/query/spec.md': '恢复列表筛选，保留权限。\n', 'tasks.md': '- [ ] 1.1 验证筛选和权限\n' }
    for (const [file, text] of Object.entries(retained)) {
      f.write(file, text + (file === 'tasks.md' ? '- [ ] 1.2 验证计费取整' : '计费由逐笔取整改为累计取整。'))
    }
    const submit = () => f.run('check-plan', ['--pre-review'], { previous: f.decision().previous,
      line: f.line.replace('退款改变积分规则，见退款/退一元', '原计费与筛选；保留原评审记录').replace(/[a-f0-9]{64}$/, f.decision().planningHash) })
    assert.equal(submit().status, 0)
    const issue = technicalFinding({ id: 'BIZ-01', severity: 'Major', impact: '[目标 1] 保留权限' })
    const condition = { id: 'R1-C01', role: 'business', finding: 'BIZ-01', wording: '保留筛选权限', status: '待处理', location: '' }
    const review = fields => f.call('review-publish', f.request({ businessCoverage: [{ rule: '计费', scenario: '计费/取整',
      basis: '用户决定', conclusion: '一致', expectedResult: '10', designResult: '10' }], findings: [issue], conditions: [{ ...condition, ...fields }] }))
    assert.equal(JSON.parse(review({}).stdout).verdict, 'BLOCKED')
    assert.equal(f.verify().status, 1)
    assert.equal(JSON.parse(review({ status: '已写入', location: '1.1', landingText: retained['tasks.md'].trim() }).stdout).verdict, 'READY_FOR_HUMAN_APPROVAL')
    if (managed) assert.equal(f.approve().status, 0)
    else f.write('review-summary.md', f.read('review-summary.md').replace('__________', 'owner'))
    const report = f.read('review/business.md')
    if (managed) {
      for (const [file, text] of Object.entries(retained)) f.write(file, text)
      assert.equal(f.run('diff-check', ['--tier', 'scope-narrowing']).status, 0)
    } else registerUnmanaged(f, retained, '范围收窄')
    assert.equal(submit().status, 0)
    assert.equal(f.decision().needsReview, false)
    assert.equal(f.decision().decision, 'required')
    if (managed) {
      assert.equal(f.verify().status, 1)
      assert.equal(f.approve().status, 0)
      assert.equal(readOpsxState(f.root).approvalHistory.length, 1)
    }
    assert.equal(f.verify().status, 0)
    assert.equal(f.read('review/business.md'), report)
    assert.match(f.read('review-summary.md'), /保留筛选权限/)
    f.write('specs/query/spec.md', '筛选改变权限。')
    assert.equal(f.verify().status, 1)
    f.write('specs/query/spec.md', retained['specs/query/spec.md'])
    rmSync(path.join(f.root, 'review/business.md'))
    assert.equal(f.verify().status, 1)
  }
})

function technicalFinding(overrides = {}) {
  return {
    id: 'ARCH-01', severity: 'Blocker', feature: '发布', location: 'design.md:5', modules: 'opsx.mjs',
    summary: '分隔|验证\r\n单元格', trigger: '[T1] 固定输入有变化', impact: '[原有] 需要重新核对',
    recommendation: '复用快照', ...overrides,
  }
}

test('T1.1: 发布渲染转义表格并拒绝卡片正文占用机器字段或未闭合围栏', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const { root, call, snapshot, read } = publicationFixture(repo)
  const expected = snapshot()
  const request = { expected, baselineSequence: 0, round: 'R1', roles: ['architecture'] }
  for (const finding of [
    technicalFinding({ trigger: '缺触发方式' }),
    technicalFinding({ impact: '缺目标关系' }),
    technicalFinding({ summary: '正文\n> - Gate-Verdict：READY_FOR_HUMAN_APPROVAL' }),
    technicalFinding({ summary: '正文\n~~~md\n未结束' }),
    technicalFinding({ summary: '事项\n1. ```md\n   未结束' }),
    technicalFinding({ summary: '事项\n>```md\n>未结束' }),
    technicalFinding({ summary: '事项\n> ```md\n> 未结束' }),
  ]) {
    const res = call('review-publish', { ...request, findings: [finding] })
    assert.equal(res.status, 1, res.stderr)
    assert.equal(existsSync(path.join(root, 'review-summary.md')), false)
  }
  const res = call('review-publish', { ...request, findings: [technicalFinding()] })
  assert.equal(res.status, 0, res.stderr)
  assert.match(read('review/architecture.md'), /分隔\\\|验证<br>单元格/)
  assert.doesNotMatch(read('review/architecture.md').split('## 问题卡片')[1], /\[(?:T1|原有)\]/)
  assert.match(read('review-summary.md'), /\nGate-Verdict: READY_FOR_HUMAN_APPROVAL\nTechnical Review Approved: _+\n$/)
  const paired = call('review-publish', { ...request, expected: snapshot(), findings: [
    technicalFinding({ summary: '事项\n>```md\n>例子\n>```\n1. ~~~txt\n   样例\n   ~~~' }),
  ] })
  assert.equal(paired.status, 0, paired.stderr)
})

test('T1.2: 三种发布以固定格式写入并在中断后重放同一输入', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const { root, call, snapshot, read, gate, verifyInput } = publicationFixture(repo)
  const gateWrite = (command, input) => spawnSync(process.execPath, [REVIEW_WRITE_BIN, command, root], { encoding: 'utf8', input })
  const technical = { expected: snapshot(), baselineSequence: 0, round: 'R1', roles: ['architecture'], findings: [technicalFinding()] }
  const stateBefore = read('.opsx/state.json')
  const qualityRequest = { findings: [] }
  const files = ['review-summary.md', 'review/architecture.md', 'review/standards.md', 'review/spec-fidelity.md', 'review/code-review-summary.md', 'verification.md']
  const readAll = () => [...files.map(read), read('.opsx/state.json')]
  for (const [command, getRequest] of [
    ['review-publish', () => technical],
    ['quality-publish', () => qualityRequest],
    ['verify-publish', () => verifyInput({ issues: [] })],
  ]) {
    const normal = call(command, getRequest())
    assert.equal(normal.status, 0, normal.stderr)
  }
  const withoutFault = readAll()
  for (const file of files) rmSync(path.join(root, file))
  writeFileSync(path.join(root, '.opsx/state.json'), stateBefore)
  for (const fault of ['after-blocked-summary', 'after-reports-write', 'before-state-commit']) {
    const failed = call('review-publish', technical, { ...repo.env, OPSX_FAULT_INJECT: fault })
    assert.equal(failed.status, 1, failed.stderr)
    if (fault !== 'before-state-commit') assert.match(read('review-summary.md'), /^Gate-Verdict: BLOCKED$/m)
    assert.equal(read('.opsx/state.json'), stateBefore)
    assert.equal(gateWrite('plan-check').status, 1)
    assert.equal(gateWrite('verify-approval').status, 1)
    const archive = gateWrite('archive', JSON.stringify({
      expected: snapshot(), repo: repo.dir, sync: { choice: 'not-needed' },
      target: path.join(root, '../archive/2026-12-10-publish-demo'),
    }))
    assert.equal(archive.status, 1, archive.stderr)
    assert.match(archive.stderr, /技术评审发布未提交/)
    assert.equal(existsSync(path.join(root, '.review-write.lock')), false)
  }
  const review = call('review-publish', technical)
  assert.equal(review.status, 0, review.stderr)
  const summary = read('review-summary.md')
  const replay = call('review-publish', { findings: technical.findings, ...technical, model: 'second-model' })
  assert.equal(replay.status, 0, replay.stderr)
  assert.equal(read('review-summary.md'), summary)
  const fault = { ...repo.env, OPSX_FAULT_INJECT: 'before-state-commit' }
  const beforeQuality = read('.opsx/state.json')
  assert.equal(call('quality-publish', qualityRequest, fault).status, 1)
  assert.equal(read('.opsx/state.json'), beforeQuality)
  assert.match(gate('review').stdout, /发布未提交/)
  assert.match(gate('archive').stdout, /发布未提交/)
  const quality = call('quality-publish', qualityRequest)
  assert.equal(quality.status, 0, quality.stderr)
  assert.match(read('review/code-review-summary.md'), /Code Review Verdict: PASSED/)
  const verifyRequest = verifyInput({ issues: [] })
  const beforeVerify = read('.opsx/state.json')
  assert.equal(call('verify-publish', verifyRequest, fault).status, 1)
  assert.equal(read('.opsx/state.json'), beforeVerify)
  assert.match(gate('archive').stdout, /verify 报告发布未提交/)
  const verify = call('verify-publish', verifyRequest)
  assert.equal(verify.status, 0, verify.stderr)
  assert.match(read('verification.md'), /Verify-Verdict: PASS\n- Critical-Count: 0\n\n- Review-Conditions-SHA256: [0-9a-f]{64}\n$/)
  assert.equal(JSON.parse(read('.opsx/state.json')).verification.verdict, 'PASS')
  const completed = [read('verification.md'), read('.opsx/state.json')]
  assert.equal(call('verify-publish', verifyRequest).status, 0)
  assert.deepEqual([read('verification.md'), read('.opsx/state.json')], completed)
  assert.deepEqual(readAll(), withoutFault)
})

test('首报非法条件在写入前拒绝，待处理条件跨三个中断点重放', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const { root, call, snapshot, read } = publicationFixture(repo)
  const condition = { id: 'C-ARCH-01', role: 'architecture', finding: 'ARCH-01', wording: '核对发布边界', location: 'design.md:1' }
  const expected = snapshot()
  const input = { expected, baselineSequence: 0, round: 'R1', roles: ['architecture'],
    findings: [technicalFinding({ severity: 'Major', impact: '[目标 1] 核对缺失' })] }
  const state = read('.opsx/state.json')
  const faults = ['after-blocked-summary', 'after-reports-write', 'before-state-commit']
  for (const fault of faults) {
    const invalid = call('review-publish', { ...input, conditions: [{ ...condition, status: '已写入', landingText: '## Context' }] },
      { ...repo.env, OPSX_FAULT_INJECT: fault })
    assert.equal(invalid.status, 1, invalid.stderr)
    assert.match(invalid.stderr, /首次上报的评审条件须为待处理/)
    assert.equal(read('.opsx/state.json'), state)
    assert.equal(existsSync(path.join(root, 'review-summary.md')), false)
  }
  const pending = { ...input, conditions: [{ ...condition, status: '待处理', location: '' }] }
  for (const fault of faults) {
    const interrupted = call('review-publish', pending, { ...repo.env, OPSX_FAULT_INJECT: fault })
    assert.equal(interrupted.status, 1, interrupted.stderr)
    assert.match(interrupted.stderr, /故障注入/)
    assert.equal(read('.opsx/state.json'), state)
  }
  const published = call('review-publish', pending)
  assert.equal(published.status, 0, published.stderr)
  assert.equal(JSON.parse(published.stdout).verdict, 'BLOCKED')
  const reports = ['review-summary.md', 'review/architecture.md', '.opsx/state.json']
  const before = reports.map(read)
  const replay = call('review-publish', pending)
  assert.equal(replay.status, 0, replay.stderr)
  assert.deepEqual(reports.map(read), before)
  writeFileSync(path.join(root, 'design.md'), '## 新规划\n')
  assert.equal(call('review-publish', pending).status, 1)
  assert.deepEqual(reports.map(read), before)
})

test('SPEC-07 新版 100 条业务问题、50 条修改和批准历史不超限且能无损还原', t => {
  const f = businessFixture(t)
  for (let i = 1; i < 5; i++) {
    mkdirSync(path.join(f.root, `specs/demo-${i}`))
    f.write(`specs/demo-${i}/spec.md`, `规格 ${i}`)
  }
  const submit = f.run('check-plan', ['--pre-review'], { previous: f.decision().previous,
    line: f.line.replace(/[a-f0-9]{64}$/, f.decision().planningHash) })
  assert.equal(submit.status, 0, submit.stderr)
  const files = Object.keys(f.snapshot().planning)
  const hash = (key, i) => createHash('sha256').update(`${key}:${i}`).digest('hex')
  const approval = i => ({ approver: 'owner', approvedAt: `2026-12-10T10:${String(i).padStart(2, '0')}:00Z`, method: 'tty',
    planningHashes: Object.fromEntries(files.map(file => [file, hash(file, i)])), taskContentHash: hash('tasks', i),
    previous: hash('previous', i), reviewReceipt: hash('review', i) })
  const state = { ...readOpsxState(f.root), approval: approval(50), approvalHistory: Array.from({ length: 50 }, (_, i) => approval(i)),
    planningUpdates: Array.from({ length: 50 }, (_, i) => ({ sequence: i + 1, round: 'R1', date: '2026-12-10', tier: 'wording',
      status: 'approved', files, version: hash('version', i), requiresReReview: false })) }
  prepareOpsxState(f.root, state)(writeFileSync)
  const findings = Array.from({ length: 100 }, (_, i) => technicalFinding({ id: `BIZ-${i + 1}` }))
  const result = f.call('review-publish', f.request({ baselineSequence: 50, findings }))
  assert.equal(result.status, 0, result.stderr)
  const raw = f.read('.opsx/state.json')
  assert.ok(Buffer.byteLength(raw) <= 65536)
  assert.ok(!raw.includes('用户决定'))
  assert.deepEqual(readOpsxState(f.root).approvalHistory, state.approvalHistory)
  assert.deepEqual(readOpsxState(f.root).planningUpdates, state.planningUpdates)
  assert.equal(readOpsxState(f.root).technicalReview.findings.length, 100)
})

test('T1.3: 100 findings、50 条更新及历次批准共存，状态按 64 KiB 边界提交', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const { root, call, snapshot, read } = publicationFixture(repo)
  const stateFile = path.join(root, '.opsx/state.json')
  const rejectBefore = () => [read('.opsx/state.json'), read('review-summary.md'), read('review/architecture.md')]
  for (let i = 0; i < 5; i++) {
    const dir = path.join(root, 'specs', `demo-${i}`)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'spec.md'), `# 规格 ${i}\n`)
  }
  const slices = Array.from({ length: 10 }, (_, slice) => {
    const id = String(slice + 1).padStart(2, '0')
    const tasks = Array.from({ length: 10 }, (_, task) => `- [ ] T${slice + 1}.${task + 1} 验证发布场景`)
    return [`## Slice ${id}: 发布场景`, 'Blocked by: 无', 'Seam: CLI', `Evidence: evidence/slice-${id}.md`, '', ...tasks].join('\n')
  })
  writeFileSync(path.join(root, 'tasks.md'), `# Tasks\n\n${slices.join('\n\n')}\n`)
  const expected = snapshot()
  const hashes = (file, version) => createHash('sha256').update(`${file}:${version}`).digest('hex')
  const approval = index => ({
    approver: 'owner', approvedAt: `2026-12-10T10:${String(index).padStart(2, '0')}:00Z`, method: 'tty',
    planningHashes: Object.fromEntries(Object.keys(expected.planning).map(file => [file, hashes(file, index)])),
    taskContentHash: hashes('tasks-content', index),
    reviewReceipt: hashes('review', index),
  })
  const state = { ...JSON.parse(read('.opsx/state.json')), approval: approval(50), approvalHistory: Array.from({ length: 50 }, (_, i) => approval(i)),
    planningUpdates: Array.from({ length: 50 }, (_, i) => ({ sequence: i + 1, round: 'R1', date: '2026-12-10', tier: 'wording',
      status: 'approved', files: Object.keys(expected.planning), version: hashes('version', i) })),
  }
  const save = data => writeFileSync(stateFile, `${JSON.stringify(data)}\n`)
  save(state)
  const content = '完整正文只保存在评审报告'.repeat(30)
  const findings = Array.from({ length: 100 }, (_, i) => technicalFinding({ id: `ARCH-${i + 1}`, summary: content }))
  const request = { expected, baselineSequence: 50, round: 'R1', roles: ['architecture'], findings }
  const published = call('review-publish', request)
  assert.equal(published.status, 0, published.stderr)
  const compact = JSON.parse(read('.opsx/state.json'))
  assert.equal(compact.technicalReview.findings.length, 100)
  assert.equal(compact.planningUpdates.length, 50)
  assert.deepEqual(compact.approval, state.approval)
  assert.deepEqual(readOpsxState(root).approvalHistory, state.approvalHistory)
  assert.ok(Buffer.byteLength(read('.opsx/state.json')) < 65536)
  assert.ok(!read('.opsx/state.json').includes(content))
  assert.ok(read('review/architecture.md').includes(content))
  const padding = 65536 - Buffer.byteLength(`${JSON.stringify({ ...compact, pad: '' })}\n`)
  const { technicalReview: _, ...withoutResult } = compact
  save({ ...withoutResult, approvedTaskIndex: { sections: ['b'.repeat(5000)] } })
  const migrated = call('review-publish', request)
  assert.equal(migrated.status, 0, migrated.stderr)
  assert.equal(Object.hasOwn(JSON.parse(read('.opsx/state.json')), 'approvedTaskIndex'), false)
  assert.deepEqual(readOpsxState(root).approvalHistory, state.approvalHistory)
  save({ ...withoutResult, pad: 'x'.repeat(padding) })
  const boundary = call('review-publish', request)
  assert.equal(boundary.status, 0, boundary.stderr)
  assert.equal(Buffer.byteLength(read('.opsx/state.json')), 65536)
  save({ ...withoutResult, pad: 'x'.repeat(padding + 1) })
  const before = rejectBefore()
  const overflow = call('review-publish', request)
  assert.equal(overflow.status, 2, overflow.stderr)
  assert.deepEqual(rejectBefore(), before)
})

test('T1.4: 按分发前快照核对文件集合、原始摘要、任务内容和登记基线', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const { root, call, snapshot, read } = publicationFixture(repo)
  const delta = path.join(root, 'specs/demo/spec.md')
  mkdirSync(path.dirname(delta), { recursive: true })
  writeFileSync(delta, '# 固定规格\n')
  const expected = snapshot()
  const request = { expected, baselineSequence: 0, round: 'R1', roles: ['architecture'], findings: [] }
  const initialState = read('.opsx/state.json')
  const reject = input => {
    const result = call('review-publish', input)
    assert.equal(result.status, 1, result.stderr)
    assert.equal(read('.opsx/state.json'), initialState)
    assert.equal(existsSync(path.join(root, 'review-summary.md')), false)
  }
  reject({ ...request, expected: undefined })
  reject({ ...request, baselineSequence: 1 })
  reject({ ...request, expected: { ...expected, taskContent: '0'.repeat(64) } })
  const extra = path.join(root, 'specs/demo/extra.md')
  writeFileSync(extra, '# 额外文件\n')
  reject(request)
  rmSync(extra)
  rmSync(delta)
  reject(request)
  writeFileSync(delta, '# 规格已改写\n')
  reject(request)
  writeFileSync(delta, '# 固定规格\n')
  const good = call('review-publish', request)
  assert.equal(good.status, 0, good.stderr)
  const summary = read('review-summary.md')
  for (const [file, sha] of Object.entries(expected.planning).filter(([, sha]) => sha)) {
    assert.ok(summary.includes(`| ${file} | ${sha} |`), `${file} 摘要须原样转录`)
  }
  assert.ok(summary.includes(`任务内容 SHA-256：\`${expected.taskContent}\``))
  assert.match(summary, /^登记基线序号：0$/m)
})

test('T1.5: 发布使用 CLI 重算的开放问题数、裁决与当前指纹，并拒绝使用过期证据', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const { root, call, snapshot, read, verifyInput } = publicationFixture(repo)
  const claimed = { verdict: 'PASS', criticalCount: 0, counts: [0, 0, 0], fingerprint: `git-tree:${'0'.repeat(40)}` }
  const technical = call('review-publish', {
    ...claimed, expected: snapshot(), baselineSequence: 0, round: 'R1', roles: ['architecture'],
    findings: [technicalFinding({ impact: '[目标 1] 发布受阻' })],
  })
  assert.equal(technical.status, 0, technical.stderr)
  assert.equal(JSON.parse(technical.stdout).verdict, 'BLOCKED')
  assert.deepEqual(JSON.parse(read('.opsx/state.json')).technicalReview.counts, [1, 0, 0])
  const quality = call('quality-publish', {
    ...claimed, findings: [technicalFinding({ id: 'STD-01', trigger: '[B1] 内容不可定位' })],
  })
  assert.equal(quality.status, 0, quality.stderr)
  const qualityResult = JSON.parse(quality.stdout)
  assert.equal(qualityResult.verdict, 'BLOCKED')
  const fingerprint = () => execFileSync(process.execPath, [GATE_BIN, 'fingerprint', root], { cwd: repo.dir, encoding: 'utf8' }).trim()
  assert.equal(qualityResult.fingerprint, fingerprint())
  assert.deepEqual(JSON.parse(read('.opsx/state.json')).qualityReview.counts, [1, 0, 0])
  const critical = call('verify-publish', verifyInput({ ...claimed, issues: [{ severity: 'CRITICAL', message: '缺少验收条件' }] }))
  assert.equal(critical.status, 0, critical.stderr)
  assert.deepEqual(JSON.parse(critical.stdout), { verdict: 'FAIL', criticalCount: 1, fingerprint: fingerprint() })
  writeFileSync(path.join(root, 'tasks.md'), '# Tasks\n\n## Slice 01: 验证\nSeam: CLI\nEvidence: evidence/slice-01.md\n\n- [ ] T1.1 验证发布\n')
  const blocked = runOpsx(['slice-done', 'publish-demo', '01', '--cmd', 'true'], { cwd: repo.dir, env: repo.env })
  assert.equal(blocked.status, 1)
  assert.match(blocked.stderr, /裁决不允许/)
  // 在独立的已免审变更上验证过期证据，不能为验证准备而越过前面的阻断裁决。
  const cleanRepo = createTempRepo()
  t.after(cleanRepo.cleanup)
  const clean = publicationFixture(cleanRepo)
  writeFileSync(path.join(clean.root, 'overview.md'), '> 分级：L0 豁免')
  writeFileSync(path.join(clean.root, 'tasks.md'), read('tasks.md'))
  const slice = runOpsx(['slice-done', 'publish-demo', '01', '--cmd', 'true'], { cwd: cleanRepo.dir, env: cleanRepo.env })
  assert.equal(slice.status, 0, slice.stderr)
  writeFileSync(path.join(cleanRepo.dir, 'README.md'), '# 修改实现指纹\n')
  const stale = clean.call('verify-publish', clean.verifyInput({ ...claimed, issues: [] }))
  assert.equal(stale.status, 0, stale.stderr)
  assert.deepEqual(JSON.parse(stale.stdout), { verdict: 'FAIL', criticalCount: 1, fingerprint: clean.gate('fingerprint').stdout.trim() })
})

test('T1.6: 三个发布命令按原始 stdin 字节数接受 524,288 并拒绝 524,289', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const { root, call, snapshot, read, verifyInput, qualityInput } = publicationFixture(repo)
  const cases = [
    ['review-publish', { expected: snapshot(), baselineSequence: 0, round: 'R1', roles: ['architecture'], findings: [] }, 'review-summary.md'],
    ['quality-publish', qualityInput({ findings: [] }), 'review/code-review-summary.md'],
    ['verify-publish', { issues: [] }, 'verification.md'],
  ]
  for (const [command, input, file] of cases) {
    const json = JSON.stringify({ ...(command === 'verify-publish' ? verifyInput(input) : input), model: '模型' })
    const boundary = json + ' '.repeat(524288 - Buffer.byteLength(json))
    const res = call(command, boundary)
    assert.equal(res.status, 0, res.stderr)
    const before = [read('.opsx/state.json'), read(file), snapshot()]
    const overflow = call(command, boundary + ' ')
    assert.equal(overflow.status, 1, overflow.stderr)
    assert.match(overflow.stderr, /512 KiB/)
    assert.deepEqual([read('.opsx/state.json'), read(file), snapshot()], before)
    assert.equal(existsSync(path.join(root, '.review-write.lock')), false)
  }
})

test('T2.1: 质量发布统一读旧根因和新动作，闭环后按 ID 保留类别', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const { call, read, root } = publicationFixture(repo)
  const items = [
    ['[根因 B] 修正代码', '修代码'], ['[根因 C1] 补任务', '补任务'],
    ['[根因 C2] 修改规划', '改设计'], ['[根因 C3] 更新文字', '改措辞'],
  ]
  const findings = items.map(([recommendation], i) => technicalFinding({ id: `SPEC-0${i + 1}`, severity: 'Major', recommendation }))
  findings.push(technicalFinding({ id: 'SPEC-05', severity: 'Major', recommendation: '调整原决策', actionCategory: 'update-design', status: 'closed', closure: 'proposal.md:1' }))
  const res = call('quality-publish', { findings })
  assert.equal(res.status, 0, res.stderr)
  const report = read('review/spec-fidelity.md')
  for (const [[, label], i] of items.map((item, i) => [item, i + 1])) assert.ok(report.includes(`- SPEC-0${i}：[分类 ${label}]`), label)
  assert.ok(report.includes('- SPEC-05：[分类 改设计]'))
  assert.ok(!report.split('## Finding 台账')[0].includes('SPEC-05'))
  assert.match(report, /\| SPEC-05 \| Major \| R1 \| closed \| R1 \| proposal.md:1 \|/)
  const review = spawnSync(process.execPath, [GATE_BIN, 'review', root], { cwd: repo.dir, encoding: 'utf8' })
  assert.equal(review.status, 0, review.stdout || review.stderr)
  const next = call('quality-publish', { findings: findings.slice(0, 4) })
  assert.equal(next.status, 0, next.stderr)
  assert.match(read('review/spec-fidelity.md'), /- SPEC-05：\[分类 改设计\]/)
})

test('T2.2: diff-check 自动记账仅测试与纯注释，规划修改需要新的终端批准', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const { root, call, snapshot, read } = publicationFixture(repo)
  const source = path.join(repo.dir, 'App.java')
  writeFileSync(source, 'class App {}\n')
  const invoke = (...args) => runOpsx(args, { cwd: repo.dir, env: repo.env })
  const approved = call('review-publish', { expected: snapshot(), baselineSequence: 0, round: 'R1', roles: ['architecture'], findings: [] })
  assert.equal(approved.status, 0, approved.stderr)
  const sign = () => runApproveInPty(['approve', 'publish-demo'], { cwd: repo.dir, env: repo.env })
  const first = sign()
  assert.equal(first.status, 0, first.stdout || first.stderr)
  const state = () => JSON.parse(read('.opsx/state.json'))
  const initial = state().approval
  const quality = call('quality-publish', { findings: [] })
  assert.equal(quality.status, 0, quality.stderr)
  writeFileSync(source, '// 纯注释\nclass App {}\n')
  const override = invoke('diff-check', 'publish-demo', '--tier', 'behavioral')
  assert.equal(override.status, 1, override.stderr)
  assert.deepEqual(state().codeUpdates ?? [], [])
  const comment = invoke('diff-check', 'publish-demo')
  assert.equal(comment.status, 0, comment.stderr)
  assert.equal(state().codeUpdates.at(-1).tier, 'non-behavioral')
  writeFileSync(path.join(repo.dir, 'test-app.mjs'), 'export const checked = true\n')
  const testOnly = invoke('diff-check', 'publish-demo')
  assert.equal(testOnly.status, 0, testOnly.stderr)
  assert.equal(state().codeUpdates.at(-1).tier, 'test-only')
  const profile = path.join(root, 'proposal.md')
  writeFileSync(profile, `${read('proposal.md')}\n补充说明。\n`)
  const rejected = invoke('diff-check', 'publish-demo', '--tier', 'condition-landing')
  assert.equal(rejected.status, 1, rejected.stderr)
  const plan = invoke('diff-check', 'publish-demo', '--tier', 'wording')
  assert.equal(plan.status, 0, plan.stderr)
  assert.equal(state().planningUpdates.at(-1).status, 'pending-approval')
  assert.deepEqual(state().approval, initial)
  assert.match(read('review-summary.md'), /\| 1 \|.*\| 措辞 \|/)
  const check = () => spawnSync(process.execPath, [REVIEW_WRITE_BIN, 'verify-approval', root], { encoding: 'utf8' })
  assert.equal(check().status, 1)
  const second = sign()
  assert.equal(second.status, 0, second.stdout || second.stderr)
  assert.equal(check().status, 0, check().stdout)
  assert.deepEqual(readOpsxState(root).approvalHistory, [initial])
  assert.notEqual(state().approval.planningHashes['proposal.md'], initial.planningHashes['proposal.md'])
})

test('T2.3: 规划差异、代码分类和终端确认后发生漂移时锁内拒绝记账', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const { root, call, snapshot, read } = publicationFixture(repo)
  const technical = () => ({ expected: snapshot(), baselineSequence: 0, round: 'R1', roles: ['architecture'], findings: [] })
  assert.equal(call('review-publish', technical()).status, 0)
  const sign = runApproveInPty(['approve', 'publish-demo'], { cwd: repo.dir, env: repo.env })
  assert.equal(sign.status, 0, sign.stdout || sign.stderr)
  assert.equal(call('quality-publish', { findings: [] }).status, 0)
  const invoke = (tier, env = repo.env) => runOpsx(['diff-check', 'publish-demo', '--tier', tier], { cwd: repo.dir, env })
  const preload = path.join(root, 'test-lock-race.cjs')
  // 夹具在锁创建后改输入，将漂移固定在分类或确认之后，避免依赖定时等待。
  writeFileSync(preload, `const fs = require('node:fs')\nconst mkdir = fs.mkdirSync\nfs.mkdirSync = (name, ...args) => {\n  const result = mkdir(name, ...args)\n  if (process.argv[2] === 'diff-check' && String(name).endsWith('/.review-write.lock')) {\n    fs.appendFileSync(process.env.TEST_RACE_FILE, '\\n// drift\\n')\n  }\n  return result\n}\nrequire('node:module').syncBuiltinESMExports()\n`)
  const race = file => ({ ...repo.env, TEST_RACE_FILE: file, NODE_OPTIONS: `--require=${preload}` })
  const before = [read('.opsx/state.json'), read('review-summary.md')]
  const proposal = path.join(root, 'proposal.md')
  const original = read('proposal.md')
  writeFileSync(proposal, `${original}\n拟改规划\n`)
  const planning = invoke('wording', race(proposal))
  assert.equal(planning.status, 1, planning.stderr)
  assert.match(planning.stderr, /记账前规划或状态已变化/)
  assert.deepEqual([read('.opsx/state.json'), read('review-summary.md')], before)
  writeFileSync(proposal, original)
  const source = path.join(repo.dir, 'README.md')
  writeFileSync(source, '# 更新实现\n')
  const behavioral = invoke('behavioral', race(source))
  assert.equal(behavioral.status, 1, behavioral.stderr)
  assert.match(behavioral.stderr, /记账前实现指纹或状态已变化/)
  assert.deepEqual([read('.opsx/state.json'), read('review-summary.md')], before)
  const nonTty = invoke('equivalent')
  assert.equal(nonTty.status, 1, nonTty.stderr)
  assert.match(nonTty.stderr, /真实终端/)
  const equivalent = runApproveInPty(['diff-check', 'publish-demo', '--tier', 'equivalent'], { cwd: repo.dir, env: race(source) })
  assert.equal(equivalent.status, 1, equivalent.stdout || equivalent.stderr)
  assert.match(equivalent.stdout, /记账前实现指纹或状态已变化/)
  assert.deepEqual([read('.opsx/state.json'), read('review-summary.md')], before)
  const matching = invoke('behavioral')
  assert.equal(matching.status, 0, matching.stderr)
  const record = JSON.parse(matching.stdout).record
  assert.ok(record.requiresTask && record.requiresEvidence && record.requiresReReview)
  const state = JSON.parse(read('.opsx/state.json'))
  const old = JSON.parse(before[0])
  assert.deepEqual(state.qualityReview, old.qualityReview)
  assert.deepEqual(state.approval, old.approval)
})

test('存量技术评审中断后仍可重放，且不创建受管状态', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const { root, call, snapshot, read } = publicationFixture(repo)
  rmSync(path.join(root, '.opsx'), { recursive: true })
  writeFileSync(path.join(root, '.openspec.yaml'), 'schema: spec-driven\n')
  const input = { expected: snapshot(), baselineSequence: 0, round: 'R1', roles: ['architecture'], findings: [] }
  const fault = { ...repo.env, OPSX_FAULT_INJECT: 'after-blocked-summary' }
  assert.equal(call('review-publish', input, fault).status, 1)
  assert.match(read('review-summary.md'), /^Gate-Verdict: BLOCKED$/m)
  const result = call('review-publish', input)
  assert.equal(result.status, 0, result.stderr)
  assert.match(read('review-summary.md'), /^Gate-Verdict: READY_FOR_HUMAN_APPROVAL$/m)
  assert.doesNotMatch(read('review-summary.md'), /opsx-publication/)
  assert.equal(existsSync(path.join(root, '.opsx/state.json')), false)
})

test('技术评审增量保留沿用报告和裁决，重跑可登记上轮原发现的闭环', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const { root, call, snapshot, read } = publicationFixture(repo)
  const publish = fields => call('review-publish', { expected: snapshot(), baselineSequence: 0, ...fields })
  const roles = ['architecture', 'concurrency']
  const item = technicalFinding({ impact: '[目标 1] 发布受阻' })
  const initial = publish({ round: 'R1', roles, findings: [item] })
  assert.equal(initial.status, 0, initial.stderr)
  const architecture = read('review/architecture.md')
  const before = [read('review-summary.md'), read('.opsx/state.json'), architecture]
  const omitted = publish({ round: 'R2', roles: ['concurrency'], findings: [] })
  assert.equal(omitted.status, 1, omitted.stderr)
  assert.match(omitted.stderr, /不能省略.*architecture/)
  assert.deepEqual([read('review-summary.md'), read('.opsx/state.json'), read('review/architecture.md')], before)
  const changed = publish({ round: 'R2', roles, rerun: ['concurrency'], findings: [] })
  assert.equal(changed.status, 0, changed.stderr)
  assert.equal(read('review/architecture.md'), architecture)
  assert.equal(JSON.parse(changed.stdout).verdict, 'BLOCKED')
  assert.match(read('review-summary.md'), /\| \[architecture\]\(review\/architecture\.md\) \| 打回 \| 1 .*沿用上轮/)
  const summary = read('review-summary.md')
  assert.equal(publish({ round: 'R3', roles: [...roles, 'security'], rerun: ['concurrency'], findings: [] }).status, 1)
  assert.equal(read('review-summary.md'), summary)
  const closed = publish({ round: 'R3', roles, rerun: ['architecture'], findings: [], closures: [{
    id: item.id, role: 'architecture', status: 'closed', basis: 'design.md:1', actor: 'arch-reviewer',
    date: '2026-12-10', source: 'R3 原维度复核', reason: '复核新设计的发布顺序',
  }] })
  assert.equal(closed.status, 0, closed.stderr)
  assert.equal(JSON.parse(closed.stdout).verdict, 'READY_FOR_HUMAN_APPROVAL')
  assert.match(read('review/architecture.md'), /\| ARCH-01 \| Blocker \| R1 \| closed \| R3 \| design.md:1 \|/)
  assert.match(read('review/architecture.md'), /### ARCH-01 · R3:ARCH-01:1[\s\S]*原维度复核[\s\S]*分隔\\\|验证/)
  const approved = runApproveInPty(['approve', 'publish-demo'], { cwd: repo.dir, env: repo.env })
  assert.equal(approved.status, 0, approved.stdout || approved.stderr)
  const checked = spawnSync(process.execPath, [REVIEW_WRITE_BIN, 'verify-approval', root], { encoding: 'utf8' })
  assert.equal(checked.status, 0, checked.stdout)
})

test('技术评审发布拒绝省略尚有目标 Major 和待处理条件的维度', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const { call, snapshot, read } = publicationFixture(repo)
  const roles = ['architecture', 'concurrency']
  const findings = [technicalFinding({ severity: 'Major', impact: '[目标 1] 尚待处理' })]
  const conditions = [{ id: 'C-ARCH-01', role: 'architecture', finding: 'ARCH-01', wording: '核对实现边界', status: '待处理' }]
  const publish = fields => call('review-publish', { expected: snapshot(), baselineSequence: 0, ...fields })
  const initial = publish({ round: 'R1', roles, findings, conditions })
  assert.equal(initial.status, 0, initial.stderr)
  assert.equal(JSON.parse(initial.stdout).verdict, 'BLOCKED')
  const files = ['review-summary.md', 'review/architecture.md', 'review/concurrency.md', '.opsx/state.json']
  const before = files.map(read)
  const omitted = publish({ round: 'R2', roles: ['concurrency'], findings: [] })
  assert.equal(omitted.status, 1, omitted.stderr)
  assert.deepEqual(files.map(read), before)
  const carried = publish({ round: 'R2', roles, rerun: ['concurrency'], findings: [] })
  assert.equal(carried.status, 0, carried.stderr)
  assert.equal(JSON.parse(carried.stdout).verdict, 'BLOCKED')
  assert.match(read('review-summary.md'), /C-ARCH-01.*核对实现边界.*待处理/)
  const landed = [{ ...conditions[0], status: '已写入', location: 'design.md:1', landingText: '## Context' }]
  const closed = publish({ round: 'R3', roles, rerun: ['architecture'], findings: [], conditions: landed, closures: [{
    id: 'ARCH-01', role: 'architecture', status: 'closed', basis: 'design.md:1', actor: 'reviewer',
    date: '2026-12-10', source: 'R3 原维度复核', reason: '设计已写明边界',
  }] })
  assert.equal(closed.status, 0, closed.stderr)
  assert.equal(JSON.parse(closed.stdout).verdict, 'READY_FOR_HUMAN_APPROVAL')
  const prior = files.map(read)
  const movedWithoutProof = publish({ round: 'R4', roles, rerun: ['architecture'], findings: [],
    conditions: [{ ...landed[0], location: 'design.md:3', landingText: undefined }] })
  assert.equal(movedWithoutProof.status, 0, movedWithoutProof.stderr)
  assert.equal(JSON.parse(movedWithoutProof.stdout).verdict, 'BLOCKED')
  assert.match(read('review-summary.md'), /C-ARCH-01.*待处理/)
  for (const [index, file] of files.entries()) writeFileSync(path.join(snapshot().directory.path, file), prior[index])
  writeFileSync(path.join(snapshot().directory.path, 'design.md'), `\n${read('design.md')}`)
  const invalidated = files.map(read)
  const omittedAfterChange = publish({ round: 'R4', roles: ['concurrency'], findings: [] })
  assert.equal(omittedAfterChange.status, 1, omittedAfterChange.stderr)
  assert.deepEqual(files.map(read), invalidated)
  writeFileSync(path.join(snapshot().directory.path, 'design.md'), `## 无关标题\n${read('design.md')}`)
  const omittedAfterReplacement = publish({ round: 'R4', roles: ['concurrency'], findings: [] })
  assert.equal(omittedAfterReplacement.status, 1, omittedAfterReplacement.stderr)
  assert.deepEqual(files.map(read), invalidated)
  const conflict = publish({ round: 'R4', roles, rerun: ['concurrency'], findings: [], conditions: [
    { ...landed[0], role: 'concurrency', finding: 'CONC-01' },
  ] })
  assert.equal(conflict.status, 1, conflict.stderr)
  assert.match(conflict.stderr, /评审条件 ID 已属于其他来源/)
  assert.deepEqual(files.map(read), invalidated)
  const badProofWithBlocker = publish({
    round: 'R4', roles, findings: [technicalFinding({ id: 'CONC-01', role: 'concurrency', impact: '[目标 1] 独立阻断' })],
    conditions: landed,
  })
  assert.equal(badProofWithBlocker.status, 1, badProofWithBlocker.stderr)
  assert.match(badProofWithBlocker.stderr, /缺少重新核对的落点原文/)
  assert.deepEqual(files.map(read), invalidated)
  const retained = publish({ round: 'R4', roles, rerun: ['architecture'], findings: [] })
  assert.equal(retained.status, 0, retained.stderr)
  assert.equal(JSON.parse(retained.stdout).verdict, 'BLOCKED')
  assert.match(read('review-summary.md'), /C-ARCH-01.*待处理/)
  const denied = spawnSync(process.execPath, [REVIEW_WRITE_BIN, 'plan-check', snapshot().directory.path, '--pre-sign'], { encoding: 'utf8' })
  assert.equal(denied.status, 1)
  assert.equal(publish({ round: 'R5', roles, rerun: ['architecture'], findings: [], conditions: landed }).status, 1)
  writeFileSync(path.join(snapshot().directory.path, 'design.md'), read('design.md').replace('## 无关标题', '## 核对实现边界'))
  const confirmed = publish({ round: 'R5', roles, rerun: ['architecture'], findings: [],
    conditions: [{ ...landed[0], landingText: '## 核对实现边界' }] })
  assert.equal(confirmed.status, 0, confirmed.stderr)
  assert.equal(JSON.parse(confirmed.stdout).verdict, 'READY_FOR_HUMAN_APPROVAL')
})

test('质量发布使用固定终点和增量基线，沿用规格轴原字节', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const { root, call, read, gate } = publicationFixture(repo)
  const git = (...args) => execFileSync('git', args, { cwd: repo.dir, encoding: 'utf8' }).trim()
  const base = git('rev-parse', 'HEAD')
  const source = path.join(repo.dir, 'App.java')
  writeFileSync(source, 'class App { boolean loaded = true; }\n')
  git('add', 'App.java')
  git('commit', '-q', '-m', '实现')
  const head = git('rev-parse', 'HEAD')
  const tasks = read('tasks.md')
  const setHead = commit => writeFileSync(path.join(root, 'tasks.md'), `${tasks}\n## 变更终点\n\n- 提交：${commit}\n- 判定人：owner\n`)
  setHead(head)
  const baseline = gate('baseline', '--base', base).stdout
  const evidence = { 'spec-fidelity': {
    coverage: [['发布', 'App.java:1', '测试用例', '通过'], ['旧场景', 'App.java:1', '旧用例', '通过']],
    deviations: [['SPEC-01', '已写明', '复核'], ['旧偏离项', '已修复', '移出']],
    decisions: [['SPEC-01', '核对', 'reviewer 2026-12-10', 'R1', '按设计']],
  } }
  const findings = [technicalFinding({ id: 'SPEC-01', severity: 'Major', actionCategory: 'fix-code', trigger: '正常发布适用范围', summary: '沿用开放发现' })]
  const quality = call('quality-publish', { findings, baseline, evidence })
  assert.equal(quality.status, 0, quality.stderr)
  assert.match(read('review/spec-fidelity.md'), /规格覆盖矩阵[\s\S]*设计偏离清单[\s\S]*处理记录/)
  const retained = call('quality-publish', { findings, baseline })
  assert.equal(retained.status, 0, retained.stderr)
  assert.match(read('review/spec-fidelity.md'), /设计偏离清单\n\n\|/)
  const reduced = call('quality-publish', { findings, baseline, evidence: { 'spec-fidelity': {
    coverage: evidence['spec-fidelity'].coverage.slice(0, 1), deviations: evidence['spec-fidelity'].deviations.slice(0, 1),
  } } })
  assert.equal(reduced.status, 0, reduced.stderr)
  assert.doesNotMatch(read('review/spec-fidelity.md'), /旧场景|旧偏离项/)
  const cleared = call('quality-publish', { findings, baseline, evidence: { 'spec-fidelity': { deviations: [] } } })
  assert.equal(cleared.status, 0, cleared.stderr)
  const spec = read('review/spec-fidelity.md')
  assert.match(spec, /设计偏离清单\n\n无。/)
  const fingerprint = JSON.parse(quality.stdout).fingerprint
  writeFileSync(source, 'class App { boolean loaded = !false; }\n')
  git('add', 'App.java')
  git('commit', '-q', '-m', '等价表达式')
  setHead(git('rev-parse', 'HEAD'))
  writeFileSync(path.join(repo.dir, 'README.md'), '终点之后的文件变化\n')
  const delta = gate('baseline', '--base', base, '--since', fingerprint).stdout
  const blocked = call('quality-publish', { findings: [], baseline: delta, carriedAxis: 'spec-fidelity' })
  assert.equal(blocked.status, 1, blocked.stderr)
  const equivalent = runApproveInPty(['diff-check', 'publish-demo', '--tier', 'equivalent'], { cwd: repo.dir, env: repo.env })
  assert.equal(equivalent.status, 0, equivalent.stdout || equivalent.stderr)
  assert.deepEqual(readOpsxState(root).codeUpdates[0].files, ['App.java'])
  const update = call('quality-publish', { findings: [], baseline: delta, carriedAxis: 'spec-fidelity' })
  assert.equal(update.status, 0, update.stderr)
  assert.equal(read('review/spec-fidelity.md'), spec)
  const summary = read('review/code-review-summary.md')
  assert.match(summary, /\| \[spec-fidelity\]\(review\/spec-fidelity\.md\) \| 有条件通过 \| 0 \| 1 \| 0 \|/)
  assert.match(summary, /### SPEC-01[\s\S]*沿用开放发现/)
  assert.match(summary, /Delta Since: git-tree:[a-f0-9]+\n- Delta Files:\n  - App\.java[\s\S]*Carried Axis: spec-fidelity/)
  assert.equal(gate('review').status, 0, gate('review').stdout)
  assert.equal(call('quality-publish', { findings: [], baseline }).status, 1)
  const state = read('.opsx/state.json')
  const missing = call('quality-publish', JSON.stringify({ findings: [], expectedFingerprint: JSON.parse(update.stdout).fingerprint }))
  assert.equal(missing.status, 1, missing.stderr)
  assert.match(missing.stderr, /评审前固定的基线/)
  assert.deepEqual([read('review/code-review-summary.md'), read('review/spec-fidelity.md'), read('.opsx/state.json')], [summary, spec, state])
})

test('等价增量沿用旧报告中带反引号的开放 Blocker，保持原字节和阻断', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const { root, call, read, gate, qualityInput } = publicationFixture(repo)
  const stateFile = path.join(root, '.opsx/state.json')
  const finding = technicalFinding({ id: 'SPEC-01', actionCategory: 'fix-code', trigger: '[B4] 旧报告需要复核', summary: '沿用旧报告阻断项' })
  const input = qualityInput({ findings: [finding] })
  const initial = call('quality-publish', input)
  assert.equal(initial.status, 0, initial.stderr)
  const { fingerprint } = JSON.parse(initial.stdout)
  const spec = read('review/spec-fidelity.md').replace(/^<!-- opsx-publication:.*\n/, '')
    .replaceAll('| SPEC-01 |', '| `SPEC-01` |')
  writeFileSync(path.join(root, 'review/spec-fidelity.md'), spec)
  writeFileSync(path.join(repo.dir, 'App.java'), 'class App { boolean enabled; }\n')
  const equivalent = runApproveInPty(['diff-check', 'publish-demo', '--tier', 'equivalent'], { cwd: repo.dir, env: repo.env })
  assert.equal(equivalent.status, 0, equivalent.stdout || equivalent.stderr)
  assert.equal(JSON.parse(read('.opsx/state.json')).codeUpdates[0].tier, 'equivalent')
  const baseline = gate('baseline', '--since', fingerprint).stdout
  const result = call('quality-publish', { findings: [], baseline, carriedAxis: 'spec-fidelity' })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(result.stdout).verdict, 'BLOCKED')
  assert.equal(read('review/spec-fidelity.md'), spec)
  assert.match(read('review/code-review-summary.md'), /### SPEC-01[\s\S]*沿用旧报告阻断项/)
  const checked = JSON.parse(gate('review').stdout)
  assert.equal(checked.verdict, 'BLOCKED')
  assert.deepEqual(checked.issues, [])
  assert.equal(existsSync(stateFile), true)
  assert.equal(readOpsxState(root).qualityReview.reports['review/spec-fidelity.md'], undefined)
})

test('质量闭环缺少可定位依据时在产物首写前拒绝', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const { root, call, read } = publicationFixture(repo)
  const before = read('.opsx/state.json')
  const finding = technicalFinding({ id: 'STD-01', status: 'closed', closure: '已经确认', trigger: '[B4] 发布失败' })
  assert.equal(call('quality-publish', { findings: [finding] }).status, 1)
  assert.equal(read('.opsx/state.json'), before)
  assert.equal(existsSync(path.join(root, 'review/standards.md')), false)
})

test('验证先固定快照及适用指纹，拒绝发布前变更并保留评分与条件原文', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const { root, call, snapshot, read, verifyInput } = publicationFixture(repo)
  const condition = { id: 'C-ARCH-01', role: 'architecture', finding: 'ARCH-01', wording: '核对已写入任务', location: 'T1.1', status: '已写入' }
  const review = call('review-publish', { expected: snapshot(), baselineSequence: 0, round: 'R1', roles: ['architecture'], findings: [], conditions: [condition] })
  assert.equal(review.status, 1, review.stderr)
  assert.match(review.stderr, /首次上报/)
  const pending = call('review-publish', { expected: snapshot(), baselineSequence: 0, round: 'R1', roles: ['architecture'], findings: [],
    conditions: [{ ...condition, status: '待处理', location: '' }] })
  assert.equal(pending.status, 0, pending.stderr)
  assert.equal(JSON.parse(pending.stdout).verdict, 'BLOCKED')
  assert.match(read('review-summary.md'), /C-ARCH-01.*\|  \| 待处理 \|/)
  const denied = runApproveInPty(['approve', 'publish-demo'], { cwd: repo.dir, env: repo.env })
  assert.equal(denied.status, 1, denied.stdout || denied.stderr)
  const rechecked = call('review-publish', { expected: snapshot(), baselineSequence: 0, round: 'R2', roles: ['architecture'], findings: [],
    conditions: [{ ...condition, landingText: '- [ ] T1.1 测试发布' }] })
  assert.equal(rechecked.status, 0, rechecked.stderr)
  assert.equal(JSON.parse(rechecked.stdout).verdict, 'READY_FOR_HUMAN_APPROVAL')
  const request = verifyInput({ issues: [], scorecard: [{ dimension: '完整性', result: '1/1' }] })
  const verification = call('verify-publish', request)
  assert.equal(verification.status, 0, verification.stderr)
  const report = read('verification.md')
  assert.match(report, /Summary[\s\S]*完整性 \| 1\/1[\s\S]*核对已写入任务[\s\S]*Final Assessment/)
  const state = read('.opsx/state.json')
  const fresh = verifyInput({ issues: [] })
  const design = read('design.md')
  writeFileSync(path.join(root, 'design.md'), `${design}\n规划变化\n`)
  assert.equal(call('verify-publish', fresh).status, 1)
  writeFileSync(path.join(root, 'design.md'), design)
  writeFileSync(path.join(repo.dir, 'README.md'), '实现变化\n')
  assert.equal(call('verify-publish', fresh).status, 1)
  assert.deepEqual([read('verification.md'), read('.opsx/state.json')], [report, state])
})

// fix-v2-mvp-estimates-and-review-locations D2、D3：验证报告按同版规划省略、写不适用或写出 MVP 锁估算对比。
const MVP_SECTION = '## MVP 锁估算对比'
function mvpLock({ files = '8 个（含测试文件）', lines = '120 行（新增 + 删除，含测试文件）', eol = '\n' } = {}) {
  return ['## MVP 锁', '', '- 确认：tigger / 2026-12-14，原话「先做最小方案」（会话）', `- 文件上限：${files}`, `- 行数上限：${lines}`,
    '- 统计起点：abc1234', '- 保留行为：无', '- 调整记录：无', ''].join(eol)
}
function mvpTasks(estimate, { eol = '\n', between = '' } = {}) {
  const head = ['# Tasks: publish-demo', '基线任务数：1（2026-12-14 首次 apply）']
  if (between) head.push(between)
  if (estimate) head.push(estimate)
  return [...head, '', '- [x] T1.1 测试发布', ''].join(eol)
}
const estimateLine = (files, lines) => `写码前估算：文件 ${files} 个，行数 ${lines} 行（2026-12-14 首次 apply）`
function mvpFixture(repo) {
  const fixture = publicationFixture(repo)
  const proposal = fixture.read('proposal.md')
  const write = (file, body) => writeFileSync(path.join(fixture.root, file), body, 'utf8')
  const plan = ({ lock = '', tasks = mvpTasks('') } = {}) => { write('proposal.md', `${proposal}\n${lock}`); write('tasks.md', tasks) }
  const section = () => fixture.read('verification.md').split(MVP_SECTION)[1]?.split('\n## ')[0]
  const unchanged = () => [fixture.read('verification.md'), fixture.read('.opsx/state.json')]
  return { ...fixture, write, plan, section, unchanged }
}

test('验证发布按同版规划省略、写不适用或写出 MVP 锁估算对比', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const { root, call, read, verifyInput, plan, section, unchanged } = mvpFixture(repo)
  const context = (...extra) => JSON.parse(execFileSync(process.execPath, [REVIEW_WRITE_BIN, 'publication-context', root, ...extra], { encoding: 'utf8' }))
  plan({ lock: '正文提到 MVP 锁。\n\n```md\n## MVP 锁\n\n- 文件上限：8 个\n```\n' })
  const ordinary = context()
  const { mvp, ...rest } = context('--verify')
  assert.equal(ordinary.mvp, undefined)
  assert.deepEqual(rest, ordinary)
  assert.equal(mvp.present, false)
  const plain = call('verify-publish', verifyInput({ issues: [] }))
  assert.equal(plain.status, 0, plain.stderr)
  assert.ok(!read('verification.md').includes(MVP_SECTION))
  let before = unchanged()
  assert.equal(call('verify-publish', verifyInput({ issues: [], mvpActual: { files: 1, lines: 1 } })).status, 1)
  assert.deepEqual(unchanged(), before)

  const notApplicable = '不适用：`tasks.md` 没有写码前估算行'
  for (const tasks of [
    mvpTasks(''),
    mvpTasks('写码前估算：文件 7 个，行数 82 行'),
    mvpTasks(estimateLine(7, 82), { between: '' }).replace('首次 apply）\n写码前', '首次 apply）\n\n写码前'),
    mvpTasks('```text\n写码前估算：文件 7 个，行数 82 行（2026-12-14 首次 apply）\n```'),
    `${mvpTasks('')}\n${estimateLine(7, 82)}\n`,
  ]) {
    plan({ lock: mvpLock(), tasks })
    const res = call('verify-publish', verifyInput({ issues: [] }))
    assert.equal(res.status, 0, res.stderr)
    assert.equal(section().trim(), notApplicable)
    assert.equal(read('verification.md').split(MVP_SECTION).length, 2)
    assert.deepEqual(JSON.parse(res.stdout).verdict, 'PASS')
    assert.match(read('verification.md'), /Verify-Verdict: PASS\n- Critical-Count: 0\n/)
    before = unchanged()
    assert.equal(call('verify-publish', verifyInput({ issues: [], mvpActual: { files: 7, lines: 103 } })).status, 1)
    assert.deepEqual(unchanged(), before)
  }

  for (const eol of ['\n', '\r\n']) {
    plan({ lock: mvpLock({ eol }), tasks: mvpTasks(estimateLine(7, 82), { eol }) })
    before = unchanged()
    assert.equal(call('verify-publish', verifyInput({ issues: [] })).status, 1)
    assert.deepEqual(unchanged(), before)
    const res = call('verify-publish', verifyInput({ issues: [], mvpActual: { files: 7, lines: 103 } }))
    assert.equal(res.status, 0, res.stderr)
    assert.equal(JSON.parse(res.stdout).verdict, 'PASS')
    assert.deepEqual(section().trim().split('\n'), [
      '- 估算：文件 7 个，行数 82 行', '- 实际：文件 7 个，行数 103 行', '- 差距：文件 0 个，行数 +21 行（+26%）', '- 锁上限：文件 8 个，行数 120 行',
    ])
    const report = read('verification.md')
    assert.ok(report.indexOf(MVP_SECTION) < report.indexOf('## Final Assessment'))
    assert.match(report, /Verify-Verdict: PASS\n- Critical-Count: 0\n\n- Review-Conditions-SHA256: [0-9a-f]{64}\n$/)
    assert.ok(!read('.opsx/state.json').includes('估算'))
  }
})

test('MVP 锁估算对比的数值边界、拒绝条件、版本变化与重放', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const { root, call, read, write, snapshot, gate, verifyInput, plan, section, unchanged } = mvpFixture(repo)
  const lines = () => section().trim().split('\n')
  const publish = (input, status = 0) => {
    const res = call('verify-publish', verifyInput(input))
    assert.equal(res.status, status, res.stderr)
    return res
  }

  plan({ lock: mvpLock({ files: '8 个', lines: '60 行' }), tasks: mvpTasks(estimateLine(7, 52)) })
  const failing = publish({ issues: [{ severity: 'CRITICAL', message: '已有失败' }], mvpActual: { files: 6, lines: 39 } })
  assert.deepEqual(JSON.parse(failing.stdout), { ...JSON.parse(failing.stdout), verdict: 'FAIL', criticalCount: 1 })
  assert.equal(lines()[2], '- 差距：文件 -1 个，行数 -13 行（-25%）')
  assert.match(read('verification.md'), /Verify-Verdict: FAIL\n- Critical-Count: 1\n/)

  for (const [limit, expected] of [['+15/−6（不含测试文件）', '21 行'], ['+15/-6', '21 行']]) {
    plan({ lock: mvpLock({ files: '不限', lines: limit }), tasks: mvpTasks(estimateLine(1, 0)) })
    publish({ issues: [], mvpActual: { files: 1, lines: 3 } })
    assert.deepEqual(lines().slice(2), ['- 差距：文件 0 个，行数 +3 行（百分比不适用）', `- 锁上限：文件 不限，行数 ${expected}`])
  }
  for (const [estimate, actual, text] of [[40, 39, '-1 行（-3%）'], [1000, 1001, '+1 行（0%）'], [40, 40, '0 行（0%）']]) {
    plan({ lock: mvpLock(), tasks: mvpTasks(estimateLine(2, estimate)) })
    publish({ issues: [], mvpActual: { files: 2, lines: actual } })
    assert.equal(lines()[2], `- 差距：文件 0 个，行数 ${text}`)
  }

  for (const lock of [
    `${mvpLock()}\n${mvpLock()}`,
    mvpLock({ files: '不限', lines: '不限' }),
    mvpLock({ lines: '约 120 行' }),
    mvpLock().replace('- 行数上限：120 行（新增 + 删除，含测试文件）\n', '- 行数上限：120 行\n- 行数上限：90 行\n'),
  ]) {
    plan({ lock, tasks: mvpTasks(estimateLine(7, 82)) })
    const res = publish({ issues: [], mvpActual: { files: 7, lines: 103 } })
    assert.equal(JSON.parse(res.stdout).verdict, 'PASS')
    assert.deepEqual(lines().slice(2), ['- 差距：文件 0 个，行数 +21 行（+26%）', '- 锁上限：无法确定（锁重复或格式不符）'])
    assert.ok(!section().includes('约'))
  }

  plan({ lock: mvpLock(), tasks: mvpTasks(estimateLine(7, 82)) })
  publish({ issues: [], mvpActual: { files: 7, lines: 103 } })
  const before = unchanged()
  for (const mvpActual of [
    { files: 7 }, { files: -1, lines: 3 }, { files: 1.5, lines: 3 }, { files: '7', lines: 3 },
    { files: Number.MAX_SAFE_INTEGER + 1, lines: 3 }, { files: 7, lines: 103, estimate: 82 }, null, [7, 103],
  ]) {
    publish({ issues: [], mvpActual }, 1)
    assert.deepEqual(unchanged(), before)
  }

  const stale = verifyInput({ issues: [], mvpActual: { files: 7, lines: 103 } })
  const tasks = read('tasks.md')
  write('tasks.md', tasks.replace('行数 82 行', '行数 83 行'))
  assert.equal(snapshot().taskContent, stale.expected.taskContent)
  assert.equal(call('verify-publish', stale).status, 1)
  write('tasks.md', tasks)
  const proposal = read('proposal.md')
  write('proposal.md', proposal.replace('120 行（', '130 行（'))
  assert.equal(call('verify-publish', stale).status, 1)
  write('proposal.md', proposal)
  write('../../../README.md', '实现变化\n')
  assert.equal(call('verify-publish', stale).status, 1)
  assert.deepEqual(unchanged(), before)

  const request = verifyInput({ issues: [], mvpActual: { files: 7, lines: 110 } })
  const fault = { ...repo.env, OPSX_FAULT_INJECT: 'before-state-commit' }
  assert.equal(call('verify-publish', request, fault).status, 1)
  assert.equal(read('.opsx/state.json'), before[1])
  assert.equal(call('verify-publish', { ...request, mvpActual: { files: 7, lines: 111 } }).status, 1)
  assert.equal(call('verify-publish', request).status, 0)
  const done = unchanged()
  assert.equal(call('verify-publish', request).status, 0)
  assert.deepEqual(unchanged(), done)
  assert.equal(read('verification.md').split(MVP_SECTION).length, 2)
  assert.match(read('verification.md'), /\n- Fingerprint: git-tree:[0-9a-f]+\n- Verify-Verdict: PASS\n- Critical-Count: 0\n\n- Review-Conditions-SHA256: [0-9a-f]{64}\n$/)
  assert.ok(!read('.opsx/state.json').includes('估算'))
  assert.equal(JSON.parse(gate('facts').stdout).verification.verdict, 'PASS')
  assert.ok(root)
})

test('定稿后可在首次批准前登记，并从切片基线区分连续两次代码修改', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const { root, call, snapshot, read, gate } = publicationFixture(repo)
  const invoke = (...args) => runOpsx(args, { cwd: repo.dir, env: repo.env })
  writeFileSync(path.join(root, 'tasks.md'), '# Tasks\n\n## Slice 01: 验证\nSeam: CLI\nEvidence: evidence/slice-01.md\n\n- [ ] T1.1 测试发布\n')
  const review = call('review-publish', { expected: snapshot(), baselineSequence: 0, round: 'R1', roles: ['architecture'], findings: [] })
  assert.equal(review.status, 0, review.stderr)
  writeFileSync(path.join(root, 'proposal.md'), `${read('proposal.md')}\n补充排版说明。\n`)
  const planning = invoke('diff-check', 'publish-demo', '--tier', 'wording')
  assert.equal(planning.status, 0, planning.stderr)
  assert.equal(JSON.parse(planning.stdout).record.tier, 'wording')
  assert.equal(readOpsxState(root).approval, null)
  const signed = runApproveInPty(['approve', 'publish-demo'], { cwd: repo.dir, env: repo.env })
  assert.equal(signed.status, 0, signed.stdout || signed.stderr)
  const slice = invoke('slice-done', 'publish-demo', '01', '--cmd', 'true')
  assert.equal(slice.status, 0, slice.stderr)
  const baseline = readOpsxState(root).slices['01'].fingerprint
  writeFileSync(path.join(repo.dir, 'app.js'), 'export const changed = true\n')
  const first = invoke('diff-check', 'publish-demo', '--tier', 'behavioral')
  assert.equal(first.status, 0, first.stderr)
  writeFileSync(path.join(repo.dir, 'test-app.js'), 'export const tested = true\n')
  const next = invoke('diff-check', 'publish-demo')
  assert.equal(next.status, 0, next.stderr)
  const state = readOpsxState(root)
  assert.deepEqual(state.codeUpdates.map(({ tier, files }) => ({ tier, files })), [
    { tier: 'behavioral', files: ['app.js'] }, { tier: 'test-only', files: ['test-app.js'] },
  ])
  const classified = gate('classify', '--from', baseline)
  assert.equal(classified.status, 0, classified.stderr || classified.stdout)
  assert.deepEqual(JSON.parse(classified.stdout).registered.map(({ file, id }) => [file, id]), [['app.js', '1'], ['test-app.js', '2']])
})

test('条件落点登记保留原条件及文件依据，旧批准失效直到重新批准', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const { root, call, snapshot, read } = publicationFixture(repo)
  const condition = { id: 'C-ARCH-01', role: 'architecture', finding: 'ARCH-01', wording: '明确发布条件',
    location: 'design.md:1', status: '已写入' }
  const initial = call('review-publish', { expected: snapshot(), baselineSequence: 0, round: 'R1', roles: ['architecture'],
    findings: [technicalFinding({ severity: 'Major', impact: '[目标 1] 条件没有说明' })],
    conditions: [{ ...condition, status: '待处理', location: '' }] })
  assert.equal(initial.status, 0, initial.stderr)
  assert.equal(JSON.parse(initial.stdout).verdict, 'BLOCKED')
  const fixed = call('review-publish', { expected: snapshot(), baselineSequence: 0, round: 'R2', roles: ['architecture'],
    findings: [technicalFinding({ severity: 'Major', impact: '[目标 1] 条件没有说明' })],
    conditions: [{ ...condition, landingText: '## Context' }] })
  assert.equal(fixed.status, 0, fixed.stderr)
  const approve = () => runApproveInPty(['approve', 'publish-demo'], { cwd: repo.dir, env: repo.env })
  assert.equal(approve().status, 0)
  const oldApproval = readOpsxState(root).approval
  writeFileSync(path.join(root, 'design.md'), read('design.md').replace('## Context', '## 发布条件'))
  const diff = id => runOpsx(['diff-check', 'publish-demo', '--tier', 'condition-landing', '--condition', id], { cwd: repo.dir, env: repo.env })
  const before = read('.opsx/state.json')
  assert.equal(diff('C-ARCH-02').status, 1)
  assert.equal(read('.opsx/state.json'), before)
  const registered = diff(condition.id)
  assert.equal(registered.status, 0, registered.stderr)
  assert.match(read('review-summary.md'), /\| C-ARCH-01 \| 条件落点 \| design\.md:1 \|/)
  assert.deepEqual(readOpsxState(root).approval, oldApproval)
  const verifyApproval = () => spawnSync(process.execPath, [REVIEW_WRITE_BIN, 'verify-approval', root], { encoding: 'utf8' })
  assert.equal(verifyApproval().status, 1)
  const signed = approve()
  assert.equal(signed.status, 0, signed.stdout || signed.stderr)
  assert.match(signed.stdout, /C-ARCH-01 design\.md:1/)
  assert.equal(verifyApproval().status, 0)
  assert.deepEqual(readOpsxState(root).approvalHistory, [oldApproval])
})

const specReport = 'review/spec-fidelity.md'
const specTask = '- [ ] T1.2 修正发布 SPEC-01 design.md:5'
const sliceTask = '##\tSlice 02 : 修正质量发布\nBlocked by: Slice 01\nSeam: CLI\nEvidence: evidence/slice-02.md\n\n- [ ] T2.1 修正质量发布 SPEC-01 design.md:5\n  - 完成标准：CLI 用例通过'

function fixDecision(ids, block, { id = 'SPEC-01', reply = 1, reason = '按已确认的范围修正发布', method = 'AskUserQuestion' } = {}) {
  return [id, '修复', 'owner 2026-12-10', `${method}，交互会话：回复 ${reply}`,
    `${reason}；新增关联任务 ${ids}；任务 SHA-256：${sha256(block)}`]
}

function namedFixFixture(t, { approved = false, tasks } = {}) {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const { root, call, snapshot, read } = publicationFixture(repo)
  const write = (name, body) => writeFileSync(path.join(root, name), body)
  if (tasks) write('tasks.md', tasks)
  const original = read('tasks.md')
  const baselineTaskContent = snapshot().taskContent
  if (approved) {
    const initial = call('review-publish', { expected: snapshot(), baselineSequence: 0, round: 'R1', roles: ['architecture'], findings: [] })
    assert.equal(initial.status, 0, initial.stderr)
    const approval = runApproveInPty(['approve', 'publish-demo'], { cwd: repo.dir, env: repo.env })
    assert.equal(approval.status, 0, approval.stdout || approval.stderr)
  }
  const publish = (decisions, actionCategory = 'fix-code', standards = []) => {
    const findings = [technicalFinding({ id: 'SPEC-01', severity: 'Major', actionCategory })]
    const evidence = { 'spec-fidelity': { decisions } }
    if (standards.length) {
      findings.push(technicalFinding({ id: 'STD-01', severity: 'Major' }))
      evidence.standards = { decisions: standards }
    }
    const quality = call('quality-publish', { findings, evidence })
    assert.equal(quality.status, 0, quality.stderr)
  }
  const locate = (needle = '回复 1', file = specReport) => {
    const line = read(file).split('\n').findIndex(row => row.includes(needle)) + 1
    assert.ok(line, needle)
    return `${file}:${line}`
  }
  const decide = (source, ...flags) => runOpsx(['diff-check', 'publish-demo', '--tier', 'condition-landing', '--condition', 'SPEC-01', '--basis', source, ...flags], { cwd: repo.dir, env: repo.env })
  const landing = request => spawnSync(process.execPath, [REVIEW_WRITE_BIN, 'planning-landing', root], {
    encoding: 'utf8', input: JSON.stringify({ files: ['tasks.md'], baselineTaskContent, ...request }),
  })
  const records = () => [read('.opsx/state.json'), approved && read('review-summary.md')]
  return { root, write, read, original, publish, locate, decide, landing, records, snapshot }
}

for (const action of ['fix-code', 'add-task']) test(`planning-landing 一次还原双轴新增任务并核对 ${action}、报告和任务原文摘要`, t => {
  const f = namedFixFixture(t)
  const std = '- [ ] T1.3 STD-01 design.md:5 修复错误处理\n  - 完成标准：接口返回原错误'
  f.publish([fixDecision('T1.2', specTask, { method: '整表确认' })], action,
    [fixDecision('T1.3', std, { id: 'STD-01', method: '整表确认' })])
  const standard = 'review/standards.md'
  const items = [{ condition: 'SPEC-01', basis: f.locate() }, { condition: 'STD-01', basis: f.locate('回复 1', standard) }]
  const tasks = `${f.original}\n${std}\n${specTask}\n`
  f.write('tasks.md', tasks)
  const before = f.records()
  const result = f.landing({ items })
  assert.equal(result.status, 0, result.stderr)
  const proof = JSON.parse(result.stdout)
  assert.equal(proof.allPureFixCode, action === 'fix-code')
  assert.deepEqual(proof.reportHashes, { [specReport]: sha256(f.read(specReport)), [standard]: sha256(f.read(standard)) })
  assert.equal(proof.taskContent, f.snapshot().taskContent)
  assert.deepEqual(proof.items, [
    { id: 'SPEC-01', axis: 'spec-fidelity', line: Number(items[0].basis.split(':')[1]), action, taskHash: sha256(specTask) },
    { id: 'STD-01', axis: 'standards', line: Number(items[1].basis.split(':')[1]), action: 'fix-code', taskHash: sha256(std) },
  ])
  for (const input of [[], [items[0]], [items[0], ...items], [...items, ...Array(99).fill(items[0])],
    [{ ...items[0], other: 1 }, items[1]], [items[0], { ...items[1], basis: items[0].basis }]]) {
    assert.equal(f.landing({ items: input }).status, 1)
  }
  assert.equal(f.landing({ items, id: 'SPEC-01', source: f.locate() }).status, 1)
  f.write('tasks.md', tasks.replaceAll('- [ ]', '- [x]'))
  assert.equal(f.landing({ items }).status, 1)
  const replay = f.landing({ items, replay: true })
  assert.equal(replay.status, 0, replay.stderr)
  assert.deepEqual(JSON.parse(replay.stdout), proof)
  f.write('tasks.md', tasks.replace('返回原错误', '吞掉错误'))
  assert.equal(f.landing({ items, replay: true }).status, 1)
  assert.deepEqual(f.records(), before)
})

test('planning-landing 不接受未提交、索引冲突、非正式表格或不完整的具名修复依据', t => {
  const f = namedFixFixture(t)
  f.publish([fixDecision('T1.2', specTask)])
  const request = { id: 'SPEC-01', source: f.locate() }
  f.write('tasks.md', `${f.original}${specTask}\n`)
  const report = f.read(specReport)
  const good = f.landing(request)
  assert.equal(good.status, 0, good.stderr)
  assert.equal(JSON.parse(good.stdout).file, specReport)
  assert.equal(JSON.parse(good.stdout).reportHash, sha256(report))
  const state = f.read('.opsx/state.json')
  const reject = (body, alter = () => {}) => {
    const current = JSON.parse(state)
    current.qualityReview.reports[specReport].digest = sha256(body)
    alter(current.qualityReview)
    f.write(specReport, body)
    f.write('.opsx/state.json', JSON.stringify(current))
    const before = f.records()
    assert.equal(f.landing(request).status, 1)
    assert.deepEqual(f.records(), before)
  }
  reject(report.replace(/^<!-- opsx-publication:.* -->/, ''))
  reject(report, q => { delete q.reports[specReport].digest })
  reject(report, q => { q.reports[specReport].digest = '0'.repeat(64) })
  reject(report, q => { q.findings[0].status = 'closed' })
  reject(report, q => { q.findings[0].actionCategory = 'add-task' })
  reject(report.replace('| R1 | open |', '| R1 | closed |'))
  reject(report.replace('- SPEC-01：[分类 修代码]', '- SPEC-01：[分类 补任务]'))
  reject(report.replace('复用快照', '改动发现描述'))
  reject(report.replace('处理方式', '示例'))
  reject(report.replace('## 处理记录\n\n', '## 处理记录\n```\n').replace('## 结论', '```\n## 结论'))
  reject(report.replace('回复 1', ''))
  reject(report.replace('## 结论', `${report.split('\n').find(line => line.includes('回复 1'))}\n\n## 结论`))
  reject(report.replace('新增关联任务 T1.2', '新增关联任务 T1.3；新增关联任务 T1.2'))
  reject(report.replace('owner 2026-12-10', '— 2026-12-10'))
  reject(report.replace('owner 2026-12-10', 'owner 2026-02-30'))
  reject(report.replace('owner 2026-12-10', '2026-12-10'))
  reject(report.replace('AskUserQuestion，交互会话：回复 1', '用户会话记录 1'))
  reject(report.replace(/；任务 SHA-256：[a-f0-9]{64}/, ''))
  reject(report.replace('新增关联任务 T1.2', '新增关联任务 T1.2、T1.2'))
  for (const wrong of [specTask.replace('SPEC-01', 'SPEC-010'), specTask.replace('design.md:5', 'design.md:50'),
    specTask.replace('design.md:5', 'other-design.md:5'), `${specTask}\n  - [ ] T1.3 独立指令`]) {
    f.write('tasks.md', `${f.original}${wrong}\n`)
    reject(report.replace(sha256(specTask), sha256(wrong)))
  }
})

test('planning-landing 后批须保留前批任务，重放仍核对原文件与末次决定', t => {
  const f = namedFixFixture(t)
  f.publish([fixDecision('T1.2', specTask)])
  const first = { id: 'SPEC-01', source: f.locate() }
  const prior = `${f.original}${specTask}\n`
  f.write('tasks.md', prior)
  const result = f.landing(first)
  assert.equal(result.status, 0, result.stderr)
  const next = specTask.replace('T1.2', 'T1.3')
  f.publish([fixDecision('T1.3', next, { reply: 2 })])
  assert.equal(f.landing({ ...first, replay: true }).status, 1)
  const request = { id: 'SPEC-01', source: f.locate('回复 2'), baselineTaskContent: JSON.parse(result.stdout).taskContent }
  f.write('tasks.md', `${f.original}${next}\n`)
  assert.equal(f.landing(request).status, 1)
  f.write('tasks.md', `${prior.replace('- [ ]', '- [x]')}${next}\n`)
  const accepted = f.landing(request)
  assert.equal(accepted.status, 0, accepted.stderr)
  const replay = { ...request, replay: true, tasksBefore: path.join(f.root, 'before-tasks.txt') }
  f.write('before-tasks.txt', prior)
  assert.equal(f.landing(replay).status, 0)
  f.write('before-tasks.txt', f.original)
  assert.equal(f.landing(replay).status, 1)
})

test('具名修复须关联处理记录及实际任务，普通开放发现行不能作为依据', t => {
  const f = namedFixFixture(t, { approved: true })
  f.publish([fixDecision('T1.2', specTask, { reason: '已有的关联任务 T1.1 仅供参考。旧任务 T1.1 仅供参考' })])
  const source = f.locate()
  const altered = f.original.replace('测试发布', '取消发布核对')
  const valid = `${f.original}\n${specTask}\n`
  const before = f.records()
  for (const invalid of [`${f.original}- [ ] T1.3 无关任务\n`, altered, `${altered}\n${specTask}\n`,
    valid.replace('- [ ]', '- [x]'), valid.replace('修正发布', '取消发布'), `${valid}  - 额外指令\n`,
    `${valid}  - [ ] T1.4 额外子项\n`, `${f.original}\n\`\`\`\n${specTask}\n\`\`\`\n`, `${valid}${specTask}\n`]) {
    f.write('tasks.md', invalid)
    assert.equal(f.decide(source).status, 1, invalid)
  }
  f.write('tasks.md', valid)
  assert.equal(f.decide(f.locate('| SPEC-01 | Major |')).status, 1)
  assert.deepEqual(f.records(), before)
  const design = f.read('design.md')
  f.write('design.md', `${design}\n无关规划修改。\n`)
  assert.equal(f.decide(source).status, 1)
  assert.deepEqual(f.records(), before)
  f.write('design.md', design)
  const registered = f.decide(source)
  assert.equal(registered.status, 0, registered.stderr)
  assert.equal(JSON.parse(registered.stdout).record.basis, source)
  assert.equal(JSON.parse(registered.stdout).record.status, 'auto-verified')
  assert.match(f.read('review-summary.md'), /\| SPEC-01 \| 条件落点 \| review\/spec-fidelity\.md:\d+ \|/)
  const recorded = f.records()
  assert.equal(f.decide(source).status, 0)
  assert.deepEqual(f.records(), recorded)
})

test('具名修复保留多行历史，后续误报、接受、撤回、引用旧任务及同日换任务均使旧行失效', t => {
  const f = namedFixFixture(t, { approved: true })
  const old = fixDecision('T1.2', specTask)
  const swapped = specTask.replace('T1.2', 'T1.3')
  f.write('tasks.md', `${f.original}${specTask}\n`)
  for (const [i, action] of ['误报', '接受风险', '撤回', '修复', '修复'].entries()) {
    const reply = i * 2 + 2
    const last = i === 4 ? fixDecision('T1.3', swapped, { reply }) :
      ['SPEC-01', action, 'owner 2026-12-10', `AskUserQuestion，交互会话：回复 ${reply}`, '引用已有任务 T1.1']
    f.publish([[...old.slice(0, 3), `AskUserQuestion，交互会话：回复 ${reply - 1}`, old[4]], last])
    const before = f.records()
    assert.equal(f.decide(f.locate(`回复 ${reply - 1} |`)).status, 1)
    assert.equal(f.decide(f.locate(`回复 ${reply} |`)).status, 1)
    assert.deepEqual(f.records(), before)
  }
  assert.equal(f.read(specReport).match(/AskUserQuestion，交互会话：回复 /g).length, 10)
  f.write('tasks.md', `${f.original}${swapped}\n`)
  const registered = f.decide(f.locate('回复 10 |'))
  assert.equal(registered.status, 0, registered.stderr)
  f.publish([fixDecision('T1.2', specTask, { reply: 11 })])
  const before = f.records()
  f.write('tasks.md', `${f.original}${specTask}\n`)
  assert.equal(f.decide(f.locate('回复 11 |')).status, 1)
  assert.deepEqual(f.records(), before)
})

for (const both of [false, true]) test(`具名修复独立登记${both ? '多个任务及新切片' : '新切片'}，标题和证据也须绑定原文`, t => {
  const f = namedFixFixture(t, { approved: true })
  f.publish([fixDecision(both ? 'T1.2、T2.1' : 'T2.1', both ? `${specTask}\n${sliceTask}` : sliceTask, { reason: '独立切片的修复' })])
  const source = f.locate()
  const sliced = `${f.original}\n${both ? `${specTask}\n\n` : ''}${sliceTask}\n`
  const before = f.records()
  for (const invalid of [`${sliced}\n- [ ] T2.2 不相关任务\n`, sliced.replace('Seam: CLI', 'Seam: 其他'),
    sliced.replace('修正质量发布', '另一个标题'), sliced.replace(`${specTask}\n\n`, '') + (both ? '' : '额外指令\n')]) {
    f.write('tasks.md', invalid)
    assert.equal(f.decide(source).status, 1)
    assert.deepEqual(f.records(), before)
  }
  f.write('tasks.md', sliced)
  const registered = f.decide(source)
  assert.equal(registered.status, 0, registered.stderr)
  assert.equal(JSON.parse(registered.stdout).record.basis, source)
})

for (const extra of [false, true]) test(`同一具名修复可在七个切片按各自分隔空行登记，拒绝夹带旧任务修改（${extra ? '含新切片' : '已有切片'}）`, t => {
  const slices = Array.from({ length: 7 }, (_, index) => {
    const number = index + 1
    return [
      `## Slice 0${number}: 核对发布`, 'Blocked by: 无', 'Seam: CLI', 'Evidence: evidence/slice-0' + number + '.md', '',
      `- [x] T${number}.1 保留既有处理`, ...(index >= 5 ? [''] : []), `- [x] T${number}.3 核对既有测试`,
    ].join('\n')
  })
  const f = namedFixFixture(t, { approved: true, tasks: `# Tasks\n\n${slices.join('\n\n')}\n` })
  const ids = slices.map((_, i) => `T${i + 1}.2`)
  const blocks = ids.map(id => `- [ ] ${id} 修正接口 SPEC-01 design.md:5\n  - 完成标准：CLI 通过`)
  const changes = slices.map((slice, i) => slice.replace(`- [x] T${i + 1}.3`, `\n${blocks[i]}\n\n- [x] T${i + 1}.3`))
  if (extra) {
    ids[6] = 'T8.1'
    blocks[6] = '## Slice 08: 复核证据\nBlocked by: Slice 07\nSeam: CLI\nEvidence: evidence/slice-08.md\n\n- [ ] T8.1 核对重放 SPEC-01 design.md:5'
    changes[6] = slices[6]
    changes.push(blocks[6])
  }
  f.publish([fixDecision(ids.join('、'), blocks.join('\n'), { reason: extra ? '同时新增切片' : '逐处修正接口' })], 'add-task')
  const source = f.locate()
  const before = f.records()
  const valid = `# Tasks\n\n${changes.join('\n\n')}\n`
  f.write('tasks.md', valid.replace('保留既有处理', '改写既有处理'))
  assert.equal(f.decide(source).status, 1)
  assert.deepEqual(f.records(), before)
  f.write('tasks.md', valid)
  const good = f.decide(source)
  assert.equal(good.status, 0, good.stderr)
  assert.equal(JSON.parse(good.stdout).record.condition, 'SPEC-01')
  assert.equal(JSON.parse(good.stdout).record.status, 'pending-approval')
  if (extra) {
    const original = path.join(f.root, 'before-tasks.txt')
    f.write('before-tasks.txt', f.original)
    assert.equal(f.decide(source, '--tasks-before', original).status, 0)
    f.write('before-tasks.txt', valid)
    assert.equal(f.decide(source, '--tasks-before', original).status, 1)
  }
})

test('原任务文件参与批量落点核对，拒绝末段旧任务变化及锁内报告漂移', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const { root, call, snapshot, read } = publicationFixture(repo)
  const taskFile = path.join(root, 'tasks.md')
  const original = path.join(root, 'before-tasks.txt')
  const slices = Array.from({ length: 24 }, (_, index) => {
    const n = index + 1
    return [`## Slice ${n}: 核对发布`, 'Blocked by: 无', 'Seam: CLI', `Evidence: evidence/slice-${n}.md`, '',
      `- [x] T${n}.1 保留既有处理`, ...(n < 24 ? [''] : []), `- [x] T${n}.3 核对既有测试`].join('\n')
  })
  const planningText = `# Tasks\n\n${slices.join('\n\n')}\n`
  writeFileSync(taskFile, planningText)
  writeFileSync(original, planningText)
  const review = call('review-publish', { expected: snapshot(), baselineSequence: 0, round: 'R1', roles: ['architecture'], findings: [] })
  assert.equal(review.status, 0, review.stderr)
  const sign = runApproveInPty(['approve', 'publish-demo'], { cwd: repo.dir, env: repo.env })
  assert.equal(sign.status, 0, sign.stderr)
  const ids = slices.map((_, i) => `T${i + 1}.2`)
  const blocks = ids.map(id => `- [ ] ${id} 修正接口 SPEC-01 design.md:5`)
  const finding = technicalFinding({ id: 'SPEC-01', severity: 'Major', actionCategory: 'add-task' })
  const quality = call('quality-publish', { findings: [finding], evidence: { 'spec-fidelity': { decisions: [
    fixDecision(ids.join('、'), blocks.join('\n')),
  ] } } })
  assert.equal(quality.status, 0, quality.stderr)
  const report = read('review/spec-fidelity.md')
  const line = report.split('\n').findIndex(value => value.includes('新增关联任务')) + 1
  const register = (env = repo.env) => runOpsx(['diff-check', 'publish-demo', '--tier', 'condition-landing', '--condition', 'SPEC-01',
    '--basis', `review/spec-fidelity.md:${line}`, '--tasks-before', original], { cwd: repo.dir, env, timeout: 7000 })
  const updated = slices.map((slice, i) => slice.replace(`- [x] T${i + 1}.3`, `${blocks[i]}\n\n- [x] T${i + 1}.3`))
  const valid = `# Tasks\n\n${updated.join('\n\n')}\n`
  writeFileSync(taskFile, valid.replace('T24.1 保留既有处理', 'T24.1 改写既有处理'))
  const before = [read('.opsx/state.json'), read('review-summary.md')]
  const rejected = register()
  assert.equal(rejected.status, 1, rejected.error?.message || rejected.stderr)
  assert.deepEqual([read('.opsx/state.json'), read('review-summary.md')], before)
  writeFileSync(taskFile, valid)
  const preload = path.join(root, 'test-landing-drift.cjs')
  writeFileSync(preload, [
    "const fs = require('node:fs')",
    'const mkdir = fs.mkdirSync',
    'fs.mkdirSync = (dir, ...args) => {',
    '  const result = mkdir(dir, ...args)',
    "  if (process.argv[2] === 'diff-check' && String(dir).endsWith('/.review-write.lock')) fs.appendFileSync(process.env.TEST_REPORT, '\\n报告漂移\\n')",
    '  return result',
    '}',
    "require('node:module').syncBuiltinESMExports()",
  ].join('\n'))
  const file = path.join(root, 'review/spec-fidelity.md')
  const drift = register({ ...repo.env, NODE_OPTIONS: `--require=${preload}`, TEST_REPORT: file })
  assert.equal(drift.status, 1, drift.error?.message || drift.stderr)
  assert.match(drift.stderr, /具名修复的报告已变化/)
  assert.deepEqual([read('.opsx/state.json'), read('review-summary.md')], before)
  writeFileSync(file, report)
  const accepted = register()
  assert.equal(accepted.status, 0, accepted.error?.message || accepted.stderr)
})

test('Slice 01: opsx init 生成增强骨架、opsx_managed 标记与 .opsx/state.json，且 hygiene 零告警', () => {
  const repo = createTempRepo()
  try {
    const res = runOpsx(['init', 'demo-change', '--task', '97425'], { cwd: repo.dir, env: repo.env })
    assert.equal(res.status, 0, `init 应成功退出 0，stderr=${res.stderr}`)

    const changeRoot = path.join(repo.dir, 'openspec/changes/demo-change')
    const meta = readFileSync(path.join(changeRoot, '.openspec.yaml'), 'utf8')
    assert.match(meta, /^opsx_managed:\s*true$/m, '.openspec.yaml 应包含 opsx_managed: true')

    const proposal = readFileSync(path.join(changeRoot, 'proposal.md'), 'utf8')
    assert.match(proposal, /云舟任务：97425/, 'proposal.md 应包含云舟任务号')
    assert.match(proposal, /^> 一句话：/m, 'proposal.md 应包含摘要行占位')
    assert.match(proposal, /## 第一性原理分析/, 'proposal.md 应包含第一性原理分析区块')

    const statePath = path.join(changeRoot, '.opsx/state.json')
    assert.equal(existsSync(statePath), true, '应生成 .opsx/state.json')
    const state = JSON.parse(readFileSync(statePath, 'utf8'))
    assert.equal(state.schemaVersion, 1)
    assert.equal(state.changeName, 'demo-change')
    assert.equal(state.taskId, '97425')
    assert.equal(state.approval, null)
    assert.equal(typeof state.planningHashes['proposal.md'], 'string')

    // 校验 implementation-gate.mjs hygiene 对 .opsx/state.json 零告警
    const hygiene = spawnSync(process.execPath, [GATE_BIN, 'hygiene', changeRoot], { cwd: repo.dir, encoding: 'utf8' })
    assert.equal(hygiene.status, 0, hygiene.stderr)
    const hygieneJson = JSON.parse(hygiene.stdout)
    assert.deepEqual(hygieneJson.warnings, [], `.opsx/state.json 不应触发 hygiene 告警: ${hygiene.stdout}`)
  } finally {
    repo.cleanup()
  }
})

test('Slice 01: opsx check-plan 串联校验但不因 MVP 字样自动写入分级，缺必选区块或 STE 阻断时退出码 1', () => {
  const repo = createTempRepo()
  try {
    writeFileSync(
      path.join(repo.dir, 'CONTEXT.md'),
      '# Demo\n\n## Language\n\n**Allowed Term（术语）**:\n说明。\n_Avoid_: 禁用旧词\n',
      'utf8'
    )
    const initRes = runOpsx(['init', 'mvp-ok'], { cwd: repo.dir, env: repo.env })
    assert.equal(initRes.status, 0, initRes.stderr)

    const changeRoot = path.join(repo.dir, 'openspec/changes/mvp-ok')
    writeFileSync(
      path.join(changeRoot, 'proposal.md'),
      '> 一句话：最小文案优化\n\n## Why\n改善日志可读性。\n\n## 第一性原理分析\n只改文案。\n\n## What Changes\n1. 调整日志文案。\n',
      'utf8'
    )
    writeFileSync(
      path.join(changeRoot, 'design.md'),
      '## Goals / Non-Goals\n目标：最小文案优化。\n\n## 候选方案交叉验证矩阵\n| 维度 | 方案 MVP |\n|---|---|\n| 成本 | 低 |\n\n### 推荐方案及决策依据\n- **推荐**：方案 MVP（方案类型为 MVP），未命中升级信号。\n\n## 测试 Seam 决策\n单元测试。\n',
      'utf8'
    )
    writeFileSync(path.join(changeRoot, 'tasks.md'), '# Tasks: mvp-ok\n\n- [ ] T1.1 调整日志文案\n', 'utf8')

    const okRes = runOpsx(['check-plan', 'mvp-ok'], { cwd: repo.dir, env: repo.env })
    assert.equal(okRes.status, 1, '无判定不得自动免审')
    assert.equal(existsSync(path.join(changeRoot, 'overview.md')), false)
    assert.equal(JSON.parse(readFileSync(path.join(changeRoot, '.opsx/state.json'), 'utf8')).tier, null)

    // 写入 CONTEXT.md 禁用别名应触发 STE 阻断，退出码 1
    writeFileSync(
      path.join(changeRoot, 'proposal.md'),
      '> 一句话：使用禁用旧词\n\n## Why\n测试禁用旧词拦截。\n\n## 第一性原理分析\n测试。\n',
      'utf8'
    )
    const steFail = runOpsx(['check-plan', 'mvp-ok'], { cwd: repo.dir, env: repo.env })
    assert.equal(steFail.status, 1, 'STE 禁用别名应退出码 1 阻断')

    // 缺少第一性原理分析区块应退出码 1 阻断
    writeFileSync(path.join(changeRoot, 'proposal.md'), '> 一句话：缺区块\n\n## Why\n无分析。\n', 'utf8')
    const missingSection = runOpsx(['check-plan', 'mvp-ok'], { cwd: repo.dir, env: repo.env })
    assert.equal(missingSection.status, 1, '缺第一性原理分析应退出码 1 阻断')
  } finally {
    repo.cleanup()
  }
})

test('Slice 01: opsx status 输出进度视图并支持 --json 与按变更名过滤', () => {
  const repo = createTempRepo()
  try {
    const initRes = runOpsx(['init', 'status-demo'], { cwd: repo.dir, env: repo.env })
    assert.equal(initRes.status, 0, initRes.stderr)

    const res = runOpsx(['status', 'status-demo', '--json'], { cwd: repo.dir, env: repo.env })
    assert.equal(res.status, 0, `status --json 应成功，stderr=${res.stderr}`)
    const data = JSON.parse(res.stdout)
    assert.equal(data.change, 'status-demo')
    assert.ok(typeof data.stage === 'string' && data.stage.length > 0)
  } finally {
    repo.cleanup()
  }
})

test('Slice 01: 非法参数、路径遍历、符号链接与超 64 KiB 的 .opsx/state.json 均返回退出码 2', () => {
  const repo = createTempRepo()
  try {
    // 路径遍历变更名
    assert.equal(runOpsx(['init', '../escape'], { cwd: repo.dir, env: repo.env }).status, 2)
    // 多行 --task
    assert.equal(runOpsx(['init', 'bad-task', '--task', '123\n## inject'], { cwd: repo.dir, env: repo.env }).status, 2)
    // 非法 sliceId
    assert.equal(runOpsx(['slice-done', 'demo', '../../tasks', '--cmd', 'true'], { cwd: repo.dir, env: repo.env }).status, 2)

    // 正常初始化后替换为符号链接 state.json -> 退出码 2
    assert.equal(runOpsx(['init', 'sym-demo'], { cwd: repo.dir, env: repo.env }).status, 0)
    const changeRoot = path.join(repo.dir, 'openspec/changes/sym-demo')
    const outside = path.join(repo.dir, 'outside.json')
    writeFileSync(outside, '{"schemaVersion":1}\n', 'utf8')
    const stateFile = path.join(changeRoot, '.opsx/state.json')
    rmSync(stateFile)
    symlinkSync(outside, stateFile)
    const symRes = runOpsx(['check-plan', 'sym-demo'], { cwd: repo.dir, env: repo.env })
    assert.equal(symRes.status, 2, `符号链接 state.json 应退出码 2，实际=${symRes.status} stderr=${symRes.stderr}`)

    // 替换为超 64 KiB state.json -> 退出码 2
    rmSync(stateFile)
    writeFileSync(stateFile, JSON.stringify({ schemaVersion: 1, pad: 'x'.repeat(70000) }), 'utf8')
    const bigRes = runOpsx(['check-plan', 'sym-demo'], { cwd: repo.dir, env: repo.env })
    assert.equal(bigRes.status, 2, `超 64 KiB state.json 应退出码 2，实际=${bigRes.status} stderr=${bigRes.stderr}`)
  } finally {
    repo.cleanup()
  }
})

const REVIEW_WRITE_BIN = path.join(REPO_ROOT, 'skills/openspec-technical-review/scripts/review-write.mjs')
const HOOK_BIN = path.join(REPO_ROOT, 'skills/openspec-technical-review/hooks/check-review-approval.sh')

/** 构造可供 opsx approve 测试的已定稿（READY_FOR_HUMAN_APPROVAL、未签字）变更。 */
function createReadyChange(repo, name) {
  assert.equal(runOpsx(['init', name], { cwd: repo.dir, env: repo.env }).status, 0)
  const changeRoot = path.join(repo.dir, 'openspec/changes', name)
  writeFileSync(
    path.join(changeRoot, 'proposal.md'),
    '> 一句话：测试批准门禁\n\n## Why\n验证防代签。\n\n## 第一性原理分析\n需要终端确认。\n\n## What Changes\n1. 增加批准。\n',
    'utf8'
  )
  writeFileSync(
    path.join(changeRoot, 'design.md'),
    '## Context\n测试。\n\n## Goals / Non-Goals\n目标。\n\n## 候选方案交叉验证矩阵\n| 维度 | 方案 MVP |\n|---|---|\n| 成本 | 低 |\n\n### 推荐方案及决策依据\n- 方案 MVP。\n\n## 测试 Seam 决策\nCLI。\n',
    'utf8'
  )
  writeFileSync(
    path.join(changeRoot, 'tasks.md'),
    `# Tasks: ${name}\n\n## Slice 01: 测试切片\nSeam: CLI\nEvidence: evidence/slice-01.md\n\n- [ ] T1.1 实现功能\n- [ ] T1.2 补充测试\n`,
    'utf8'
  )
  const snap = JSON.parse(execFileSync(process.execPath, [REVIEW_WRITE_BIN, 'snapshot', changeRoot], { encoding: 'utf8' }))
  const rows = Object.entries(snap.planning)
    .filter(([, sha]) => sha !== null)
    .map(([file, sha]) => `| ${file} | ${sha} |`)
    .join('\n')
  const summary = `# 技术评审汇总（${name}）

## 门禁裁决

**READY_FOR_HUMAN_APPROVAL**

## 评审输入版本

| 文件 | 原始 SHA-256 |
|---|---|
${rows}

- 任务内容 SHA-256：${snap.taskContent}
- 登记基线序号：0

## 定稿与签字后修改

定稿轮：R1

| 序号 | 日期 | 轮次 | 文件:行号 | 关联 | 规划档位 | 说明 |
|---|---|---|---|---|---|---|

## 人工确认区

Gate-Level: MVP
Gate-Verdict: READY_FOR_HUMAN_APPROVAL
Technical Review Approved: __________
`
  writeFileSync(path.join(changeRoot, 'review-summary.md'), summary, 'utf8')
  return changeRoot
}

/**
 * 通过 Python pty.fork 在真实控制终端（stdin/stdout/dev/tty 均为真实 TTY）中运行 opsx approve。
 * 可选在读到 4 位确认码提示后、发送确认码前执行 onPrompt 回调（用于测试锁内 CAS）。
 */
function runApproveInPty(args, { cwd, env, modifyBeforeCodeFile, modifyBeforeCodeContent } = {}) {
  const py = `
import os, pty, re, select, sys, time
pid, fd = pty.fork()
if pid == 0:
    os.execvpe(sys.argv[1], sys.argv[1:], os.environ)
out = b""
sent = False
deadline = time.time() + 15
while time.time() < deadline:
    r, _, _ = select.select([fd], [], [], 0.1)
    if fd in r:
        try:
            chunk = os.read(fd, 4096)
        except OSError:
            break
        if not chunk:
            break
        out += chunk
        if not sent:
            m = re.search("确认码 (\\d{4})".encode("utf-8"), out)
            if m and b"\\n" in out[m.end():]:
                mod_file = os.environ.get("TEST_MODIFY_FILE", "")
                if mod_file:
                    with open(mod_file, "a", encoding="utf-8") as f:
                        f.write(os.environ.get("TEST_MODIFY_TEXT", ""))
                os.write(fd, m.group(1) + b"\\n")
                sent = True
    wpid, status = os.waitpid(pid, os.WNOHANG)
    if wpid == pid:
        while True:
            r2, _, _ = select.select([fd], [], [], 0.05)
            if fd not in r2:
                break
            try:
                c = os.read(fd, 4096)
            except OSError:
                break
            if not c:
                break
            out += c
        code = os.waitstatus_to_exitcode(status)
        sys.stdout.buffer.write(out)
        sys.exit(code)
wpid, status = os.waitpid(pid, 0)
sys.stdout.buffer.write(out)
sys.exit(os.waitstatus_to_exitcode(status))
`
  const runEnv = { ...(env ?? process.env), OPENSPEC_TELEMETRY: '0' }
  if (modifyBeforeCodeFile) {
    runEnv.TEST_MODIFY_FILE = modifyBeforeCodeFile
    runEnv.TEST_MODIFY_TEXT = modifyBeforeCodeContent ?? '\n<!-- modified -->\n'
  }
  return spawnSync('python3', ['-c', py, process.execPath, OPSX_BIN, ...args], {
    cwd,
    env: runEnv,
    encoding: 'utf8',
  })
}

function runApprovalHook(repoDir, changeName) {
  const res = spawnSync('bash', [HOOK_BIN], {
    cwd: repoDir,
    env: { ...process.env, CLAUDE_PROJECT_DIR: repoDir },
    input: JSON.stringify({ tool_input: { command: `openspec apply ${changeName}` } }),
    encoding: 'utf8',
  })
  assert.equal(res.status, 0, res.stderr)
  const out = res.stdout.trim()
  return { denied: out.includes('"permissionDecision": "deny"') || out.includes('"permissionDecision":"deny"'), output: out }
}

test('Slice 02: opsx approve 非 TTY 管道调用被拒绝，真实 TTY 输入 4 位确认码后绑定哈希且勾选任务仍放行', () => {
  const repo = createTempRepo()
  try {
    const changeRoot = createReadyChange(repo, 'approve-demo')

    // 非 TTY 管道调用必须退出码 1 且不改文件
    const nonTty = runOpsx(['approve', 'approve-demo'], { cwd: repo.dir, env: repo.env, input: '1234\n' })
    assert.equal(nonTty.status, 1, `非 TTY 调用应返回 1，实际=${nonTty.status}`)
    assert.match(nonTty.stderr + nonTty.stdout, /opsx approve approve-demo/)
    assert.equal(JSON.parse(readFileSync(path.join(changeRoot, '.opsx/state.json'), 'utf8')).approval, null)

    // 偷改 Markdown 签字行但 state.approval 仍为空 -> hook 与 verify-approval 均拒绝
    const sumPath = path.join(changeRoot, 'review-summary.md')
    const origSum = readFileSync(sumPath, 'utf8')
    writeFileSync(sumPath, origSum.replace('Technical Review Approved: __________', 'Technical Review Approved: Codex 记录'), 'utf8')
    assert.equal(runApprovalHook(repo.dir, 'approve-demo').denied, true, '偷改签字行应被 hook 拦截')
    const factsForged = JSON.parse(execFileSync(process.execPath, [GATE_BIN, 'facts', changeRoot], { cwd: repo.dir, encoding: 'utf8' }))
    assert.equal(factsForged.technicalReview.approval, 'blank', '偷改签字行 facts 应报 blank')

    // 还原空白签字行后在真实 TTY 中完成签署
    writeFileSync(sumPath, origSum, 'utf8')
    const ttyRes = runApproveInPty(['approve', 'approve-demo'], { cwd: repo.dir, env: repo.env })
    assert.equal(ttyRes.status, 0, `真实 TTY 签署应成功，output=${ttyRes.stdout} stderr=${ttyRes.stderr}`)

    const state = JSON.parse(readFileSync(path.join(changeRoot, '.opsx/state.json'), 'utf8'))
    assert.equal(state.approval?.approver, 'tigger')
    assert.equal(state.approval?.method, 'tty')
    assert.equal(typeof state.approval?.taskContentHash, 'string')
    assert.match(readFileSync(sumPath, 'utf8'), /Technical Review Approved:\s*tigger/)
    assert.equal(runApprovalHook(repo.dir, 'approve-demo').denied, false, '真实 TTY 签署后 hook 应放行')

    // 模拟首次 apply 写入基线任务数并勾选 T1.1 -> taskContentHash 放行，不误阻断
    const tasksPath = path.join(changeRoot, 'tasks.md')
    const tasksTxt = readFileSync(tasksPath, 'utf8')
    writeFileSync(
      tasksPath,
      tasksTxt
        .replace('# Tasks: approve-demo\n', '# Tasks: approve-demo\n基线任务数：2（2026-12-10 首次 apply）\n')
        .replace('- [ ] T1.1 实现功能', '- [x] T1.1 实现功能'),
      'utf8'
    )
    assert.equal(runApprovalHook(repo.dir, 'approve-demo').denied, false, '勾选任务后 hook 应继续放行')
    const factsSigned = JSON.parse(execFileSync(process.execPath, [GATE_BIN, 'facts', changeRoot], { cwd: repo.dir, encoding: 'utf8' }))
    assert.equal(factsSigned.technicalReview.approval, 'signed', '勾选任务后 facts 应仍为 signed')
  } finally {
    repo.cleanup()
  }
})

test('Slice 02: 未评审规划改动、等待输入期间改规划（锁内 CAS）与双文件写入中断故障注入均失败关闭并可幂等恢复', () => {
  const repo = createTempRepo()
  try {
    // 1. 未评审规划改动 -> TTY 批准前置 plan-check --pre-sign 拒绝
    const cr1 = createReadyChange(repo, 'unreviewed-edit')
    writeFileSync(path.join(cr1, 'design.md'), `${readFileSync(path.join(cr1, 'design.md'), 'utf8')}\n新增未评审内容\n`, 'utf8')
    const r1 = runApproveInPty(['approve', 'unreviewed-edit'], { cwd: repo.dir, env: repo.env })
    assert.equal(r1.status, 1, `未评审改动应被拒绝，实际=${r1.status} out=${r1.stdout}`)

    // 2. 等待输入期间修改 design.md -> 锁内 CAS 拒绝
    const cr2 = createReadyChange(repo, 'cas-conflict')
    const r2 = runApproveInPty(['approve', 'cas-conflict'], {
      cwd: repo.dir,
      env: repo.env,
      modifyBeforeCodeFile: path.join(cr2, 'design.md'),
      modifyBeforeCodeContent: '\n等待期间被修改\n',
    })
    assert.equal(r2.status, 1, `等待期间修改规划应被锁内 CAS 拒绝，实际=${r2.status} out=${r2.stdout}`)
    assert.equal(JSON.parse(readFileSync(path.join(cr2, '.opsx/state.json'), 'utf8')).approval, null)

    // 3. 双文件写入间故障注入：review-summary.md 已写入但 .opsx/state.json 未提交 -> 失败关闭；重跑幂等完成
    const cr3 = createReadyChange(repo, 'crash-recovery')
    const r3 = runApproveInPty(['approve', 'crash-recovery'], {
      cwd: repo.dir,
      env: { ...repo.env, OPSX_FAULT_INJECT: 'after-summary-write' },
    })
    assert.equal(r3.status, 1, '故障注入应中断返回 1')
    assert.match(readFileSync(path.join(cr3, 'review-summary.md'), 'utf8'), /Technical Review Approved:\s*tigger/)
    assert.equal(JSON.parse(readFileSync(path.join(cr3, '.opsx/state.json'), 'utf8')).approval, null)
    assert.equal(runApprovalHook(repo.dir, 'crash-recovery').denied, true, '双文件半完成时 hook 必须失败关闭')

    const retry = runApproveInPty(['approve', 'crash-recovery'], { cwd: repo.dir, env: repo.env })
    assert.equal(retry.status, 0, `重跑 opsx approve 应幂等完成，out=${retry.stdout}`)
    assert.equal(runApprovalHook(repo.dir, 'crash-recovery').denied, false, '重跑完成后 hook 应放行')

    // 4. 带 opsx_managed: true 但缺失 .opsx/state.json -> 失败关闭，不静默降级
    rmSync(path.join(cr3, '.opsx'), { recursive: true, force: true })
    assert.equal(runApprovalHook(repo.dir, 'crash-recovery').denied, true, '受管变更缺 state.json 必须失败关闭')
  } finally {
    repo.cleanup()
  }
})

test('Slice 03: opsx slice-done 失败阻断、跑测中代码改动指纹漂移阻断、通过后原子写证据并勾选任务且 evidence 新鲜通过', () => {
  const repo = createTempRepo()
  try {
    assert.equal(runOpsx(['init', 'slice-demo'], { cwd: repo.dir, env: repo.env }).status, 0)
    const changeRoot = path.join(repo.dir, 'openspec/changes/slice-demo')
    writeFileSync(
      path.join(changeRoot, 'tasks.md'),
      '# Tasks: slice-demo\n\n## Slice 01: 验证切片\nSeam: CLI\nEvidence: evidence/slice-01.md\n\n- [ ] T1.1 完成编码\n- [ ] T1.2 完成测试\n',
      'utf8'
    )

    writeFileSync(path.join(changeRoot, 'overview.md'), '> 分级：L0 豁免')
    // 1. 测试失败 -> 退出码 1，不勾选任务
    const failRes = runOpsx(['slice-done', 'slice-demo', '01', '--cmd', 'node -e "process.exit(1)"'], { cwd: repo.dir, env: repo.env })
    assert.equal(failRes.status, 1, '测试失败应返回 1')
    assert.equal(existsSync(path.join(changeRoot, 'evidence/slice-01.md')), false)
    assert.match(readFileSync(path.join(changeRoot, 'tasks.md'), 'utf8'), /- \[ \] T1\.1/)

    // 2. 测试期间修改代码文件导致指纹漂移 -> 退出码 1，不写证据、不勾选任务
    const driftCmd = 'node -e "require(\'fs\').writeFileSync(\'README.md\', \'changed during test\\n\')"'
    const driftRes = runOpsx(['slice-done', 'slice-demo', '01', '--cmd', driftCmd], { cwd: repo.dir, env: repo.env })
    assert.equal(driftRes.status, 1, `跑测期间代码改动应返回 1，实际=${driftRes.status} stderr=${driftRes.stderr}`)
    assert.equal(existsSync(path.join(changeRoot, 'evidence/slice-01.md')), false)
    assert.match(readFileSync(path.join(changeRoot, 'tasks.md'), 'utf8'), /- \[ \] T1\.1/)

    // 3. 测试通过且指纹不变 -> 写证据、更新 state.json、勾选任务，且 implementation-gate.mjs evidence 返回 0 fresh
    const passCmd = 'node -e "console.log(\'ok\')"'
    const passRes = runOpsx(['slice-done', 'slice-demo', '01', '--cmd', passCmd], { cwd: repo.dir, env: repo.env })
    assert.equal(passRes.status, 0, `slice-done 应通过，stderr=${passRes.stderr}`)

    const evText = readFileSync(path.join(changeRoot, 'evidence/slice-01.md'), 'utf8')
    assert.ok(evText.includes(passCmd), '证据应原样记录测试命令')
    assert.match(evText, /exit code 0|退出码 0/, '证据应记录退出码 0')
    const tasksAfter = readFileSync(path.join(changeRoot, 'tasks.md'), 'utf8')
    assert.match(tasksAfter, /- \[x\] T1\.1/)
    assert.match(tasksAfter, /- \[x\] T1\.2/)
    const state = JSON.parse(readFileSync(path.join(changeRoot, '.opsx/state.json'), 'utf8'))
    assert.equal(state.slices['01']?.exitCode, 0)

    const evCheck = spawnSync(process.execPath, [GATE_BIN, 'evidence', changeRoot, '--repo', repo.dir], { cwd: repo.dir, encoding: 'utf8' })
    assert.equal(evCheck.status, 0, `evidence 门禁应通过，stdout=${evCheck.stdout} stderr=${evCheck.stderr}`)
    assert.equal(JSON.parse(evCheck.stdout).slices[0].status, 'fresh')
  } finally {
    repo.cleanup()
  }
})

/** 构造通过归档前置检查（L0 豁免 + 新鲜证据 + verification.md PASS）的已完成变更。 */
function createArchiveReadyChange(repo, name, { withDeltaSpec = true } = {}) {
  assert.equal(runOpsx(['init', name], { cwd: repo.dir, env: repo.env }).status, 0)
  const changeRoot = path.join(repo.dir, 'openspec/changes', name)
  writeFileSync(
    path.join(changeRoot, 'overview.md'),
    '> 分级：L0 豁免 ｜ 判定人：opsx check-plan ｜ 日期：2026-12-10 ｜ 依据：最小文案\n',
    'utf8'
  )
  writeFileSync(
    path.join(changeRoot, 'tasks.md'),
    `# Tasks: ${name}\n\n## Slice 01: 收口切片\nSeam: CLI\nEvidence: evidence/slice-01.md\n\n- [ ] T1.1 完成任务\n`,
    'utf8'
  )
  if (withDeltaSpec) {
    mkdirSync(path.join(changeRoot, 'specs/demo-cap'), { recursive: true })
    writeFileSync(path.join(changeRoot, 'specs/demo-cap/spec.md'), '## ADDED Requirements\n\n### Requirement: Demo\nSHALL work.\n', 'utf8')
  }
  assert.equal(runOpsx(['slice-done', name, '01', '--cmd', 'node -e "process.exit(0)"'], { cwd: repo.dir, env: repo.env }).status, 0)
  const fp = execFileSync(process.execPath, [GATE_BIN, 'fingerprint', changeRoot, '--repo', repo.dir], { encoding: 'utf8' }).trim()
  writeFileSync(
    path.join(changeRoot, 'verification.md'),
    `# Verify Report\n\n- Fingerprint: ${fp}\n- Verify-Verdict: PASS\n- Critical-Count: 0\n`,
    'utf8'
  )
  return changeRoot
}

test('Slice 03: opsx finish 在 local 模式一键归档，在 tracked 模式有增量规格时安全退出码 1 并提示 /opsx:archive', () => {
  // 1. local 模式 -> 一键归档成功
  const localRepo = createTempRepo('specs_mode: local\n')
  try {
    createArchiveReadyChange(localRepo, 'finish-local', { withDeltaSpec: true })
    const res = runOpsx(['finish', 'finish-local'], { cwd: localRepo.dir, env: localRepo.env })
    assert.equal(res.status, 0, `local 模式 finish 应成功，stderr=${res.stderr} stdout=${res.stdout}`)
    const out = JSON.parse(res.stdout)
    assert.equal(out.ok, true)
    assert.equal(out.sync, 'not-needed')
    assert.match(out.next, /\/opsx:recap finish-local/)
    assert.equal(existsSync(path.join(localRepo.dir, 'openspec/changes/finish-local')), false)
    assert.equal(existsSync(out.archived), true)
  } finally {
    localRepo.cleanup()
  }

  // 2. 默认 tracked 模式且存在增量规格 -> 失败关闭退出码 1，不移动目录
  const trackedRepo = createTempRepo()
  try {
    const cr = createArchiveReadyChange(trackedRepo, 'finish-tracked', { withDeltaSpec: true })
    const res = runOpsx(['finish', 'finish-tracked'], { cwd: trackedRepo.dir, env: trackedRepo.env })
    assert.equal(res.status, 1, `tracked 模式有增量规格应失败关闭返回 1，实际=${res.status}`)
    assert.match(res.stderr + res.stdout, /\/opsx:archive finish-tracked/)
    assert.equal(existsSync(cr), true, '失败关闭不得移动变更目录')
  } finally {
    trackedRepo.cleanup()
  }
})

test('Slice 03: opsx cleanup 默认只读扫描超期变更，opsx ci-check 支持 --base 且缺基准退出码 2', () => {
  const repo = createTempRepo()
  try {
    assert.equal(runOpsx(['init', 'stale-change'], { cwd: repo.dir, env: repo.env }).status, 0)
    const staleRoot = path.join(repo.dir, 'openspec/changes/stale-change')
    const oldTime = new Date(Date.now() - 20 * 86400 * 1000)
    // 将变更目录内文件与目录 mtime 回拨 20 天
    for (const rel of ['', '.openspec.yaml', 'proposal.md', 'design.md', '.opsx', '.opsx/state.json']) {
      const p = rel ? path.join(staleRoot, rel) : staleRoot
      if (existsSync(p)) utimesSync(p, oldTime, oldTime)
    }

    const cleanRes = runOpsx(['cleanup', '--days', '14'], { cwd: repo.dir, env: repo.env })
    assert.equal(cleanRes.status, 0, `cleanup 应成功，stderr=${cleanRes.stderr}`)
    assert.match(cleanRes.stdout, /stale-change/)
    assert.equal(existsSync(path.join(staleRoot, 'change-state.json')), false, '默认 cleanup 不得修改文件')

    // ci-check 缺少默认 origin/HEAD -> 明确提示并退出码 2
    const missingBase = runOpsx(['ci-check'], { cwd: repo.dir, env: repo.env })
    assert.equal(missingBase.status, 2, `缺 origin/HEAD 应返回 2，实际=${missingBase.status}`)
    assert.match(missingBase.stderr, /origin\/HEAD/)

    // 提交一个偷改 Markdown 签字行但 state.approval 为空的受管变更 -> ci-check --base HEAD~1 返回 1
    writeFileSync(
      path.join(staleRoot, 'review-summary.md'),
      'Gate-Verdict: READY_FOR_HUMAN_APPROVAL\nTechnical Review Approved: Codex 记录\n',
      'utf8'
    )
    execFileSync('git', ['add', '.'], { cwd: repo.dir })
    execFileSync('git', ['commit', '-q', '-m', 'add forged change'], { cwd: repo.dir })
    const ciFail = runOpsx(['ci-check', '--base', 'HEAD~1'], { cwd: repo.dir, env: repo.env })
    assert.equal(ciFail.status, 1, `ci-check 应拦截偷改签字行，实际=${ciFail.status} stderr=${ciFail.stderr}`)
  } finally {
    repo.cleanup()
  }
})

/*
 * retire-autopilot-keep-pause Slice 02：opsx pause / resume 与 cleanup --pause（Seam：opsx CLI，spec change-pause、unified-opsx-cli）。
 * 读取后被修改、目录被替换与进度结果用复制的脚本树替换门禁或进度脚本模拟，其余场景使用真实门禁。
 */

/** 在临时仓库中创建只含 tasks.md 的活跃变更，返回变更目录的真实路径。 */
function pauseChange(repo, name = 'demo', tasks = '# Tasks\n\n- [x] 1.1 已完成\n- [ ] 1.2 未完成\n') {
  const root = path.join(repo.dir, 'openspec/changes', name)
  mkdirSync(root, { recursive: true })
  writeFileSync(path.join(root, 'tasks.md'), tasks, 'utf8')
  return realpathSync(root)
}

/** 合法的状态文件正文。 */
const stateBody = (state, reason, updatedAt = '2026-12-01T00:00:00.000Z') =>
  `${JSON.stringify({ version: 1, state, reason, updatedAt }, null, 2)}\n`

/** 复制 opsx 所在脚本目录；可把门禁换成输出 FAKE_STATE 的替身，或在同一树中放入输出 FAKE_PROGRESS 的进度替身。 */
function opsxCopy(t, { gateShim = false, progressShim = false } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'opsx-copy-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const scripts = path.join(root, 'openspec-technical-review/scripts')
  cpSync(path.join(SKILLS_ROOT, 'openspec-technical-review/scripts'), scripts, { recursive: true })
  if (gateShim) writeFileSync(path.join(scripts, 'implementation-gate.mjs'), "process.stdout.write(process.env.FAKE_STATE || '')\n")
  if (progressShim) {
    const progress = path.join(root, 'openspec-change-progress/scripts/progress.mjs')
    mkdirSync(path.dirname(progress), { recursive: true })
    writeFileSync(progress, "if (process.env.FAKE_PROGRESS_FAIL) { process.stderr.write('进度视图失败'); process.exit(2) }\nprocess.stdout.write(process.env.FAKE_PROGRESS || '')\n")
  }
  const bin = path.join(scripts, 'opsx.mjs')
  return (args, { cwd, env }) => spawnSync(process.execPath, [bin, ...args], { cwd, env, encoding: 'utf8' })
}

/** 门禁替身的 state 输出：目录身份取真实目录，可传 ino 覆盖以模拟同名新目录。 */
function fakeState(changeRoot, changeState, { ino } = {}) {
  const st = lstatSync(changeRoot, { bigint: true })
  return JSON.stringify({ command: 'state', change: path.basename(changeRoot), changeStateVersion: 1,
    changeDirectory: { path: changeRoot, dev: String(st.dev), ino: ino ?? String(st.ino) },
    changeState: { state: 'enabled', reason: null, updatedAt: null, error: null, digest: null, ...changeState } })
}

const sha256 = body => createHash('sha256').update(body).digest('hex')

test('Slice 02: opsx pause 暂缓历史变更、未配置托管也可用、重复不改写、不同原因更新、原因超限退出 2', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const root = pauseChange(repo)
  const tasksBefore = readFileSync(path.join(root, 'tasks.md'), 'utf8')
  // 未配置托管的仓库可以暂缓：HOME 指向空目录，没有 ~/.openspec-autopilot。
  const emptyHome = mkdtempSync(path.join(tmpdir(), 'opsx-empty-home-'))
  t.after(() => rmSync(emptyHome, { recursive: true, force: true }))
  const env = { ...repo.env, HOME: emptyHome }
  const first = runOpsx(['pause', 'demo', '--reason', '  等待接口方确认  '], { cwd: repo.dir, env })
  assert.equal(first.status, 0, first.stderr)
  assert.match(first.stdout, /暂缓不隔离工作区代码/)
  const file = path.join(root, 'change-state.json')
  const written = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(written.version, 1)
  assert.equal(written.state, 'paused')
  assert.equal(written.reason, '等待接口方确认')
  assert.match(written.updatedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  assert.equal(readFileSync(path.join(root, 'tasks.md'), 'utf8'), tasksBefore)
  // 门禁读取写入的文件为 paused。
  const facts = JSON.parse(execFileSync(process.execPath, [GATE_BIN, 'state', root, '--repo', repo.dir], { encoding: 'utf8' }))
  assert.equal(facts.changeState.state, 'paused')
  // 重复暂缓不产生文件变化。
  const bytes = readFileSync(file)
  const again = runOpsx(['pause', 'demo', '--reason', '等待接口方确认'], { cwd: repo.dir, env })
  assert.equal(again.status, 0, again.stderr)
  assert.deepEqual(readFileSync(file), bytes)
  // 同状态不同原因更新原因与时间。
  const other = runOpsx(['pause', 'demo', '--reason', '季度规划后再处理'], { cwd: repo.dir, env })
  assert.equal(other.status, 0, other.stderr)
  const updated = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(updated.state, 'paused')
  assert.equal(updated.reason, '季度规划后再处理')
  // 原因超限不写状态文件。
  const current = readFileSync(file)
  const tooLong = runOpsx(['pause', 'demo', '--reason', '长'.repeat(400)], { cwd: repo.dir, env })
  assert.equal(tooLong.status, 2, tooLong.stderr)
  assert.deepEqual(readFileSync(file), current)
  // 缺少原因或变更不存在时退出 2。
  assert.equal(runOpsx(['pause', 'demo'], { cwd: repo.dir, env }).status, 2)
  assert.equal(runOpsx(['pause', 'missing', '--reason', 'x'], { cwd: repo.dir, env }).status, 2)
})

test('Slice 02: opsx pause 遇到状态未知、软链接与目录锁占用时不写入', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const root = pauseChange(repo)
  const file = path.join(root, 'change-state.json')
  // 状态未知时不覆盖。
  writeFileSync(file, '{', 'utf8')
  const broken = runOpsx(['pause', 'demo', '--reason', 'x'], { cwd: repo.dir, env: repo.env })
  assert.equal(broken.status, 2, broken.stderr)
  assert.match(broken.stderr, /修复状态文件/)
  assert.equal(readFileSync(file, 'utf8'), '{')
  // 状态文件是软链接：不写文件，不跟随链接。
  rmSync(file)
  const target = path.join(repo.dir, 'elsewhere.json')
  writeFileSync(target, stateBody('enabled', '外部'), 'utf8')
  symlinkSync(target, file)
  const linked = runOpsx(['pause', 'demo', '--reason', 'x'], { cwd: repo.dir, env: repo.env })
  assert.equal(linked.status, 2, linked.stderr)
  assert.ok(lstatSync(file).isSymbolicLink())
  assert.equal(readFileSync(target, 'utf8'), stateBody('enabled', '外部'))
  rmSync(file)
  // 变更目录锁被占用：退出 1，不写状态文件，不删除该锁。
  mkdirSync(path.join(root, '.review-write.lock'))
  const locked = runOpsx(['pause', 'demo', '--reason', 'x'], { cwd: repo.dir, env: repo.env })
  assert.equal(locked.status, 1, locked.stderr)
  assert.equal(existsSync(file), false)
  assert.ok(existsSync(path.join(root, '.review-write.lock')))
})

test('Slice 02: opsx pause 在读取后文件被修改、缺失文件被创建、目录被替换或门禁没有状态契约时不写入', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const root = pauseChange(repo)
  const file = path.join(root, 'change-state.json')
  const run = opsxCopy(t, { gateShim: true })
  const call = fake => run(['pause', 'demo', '--reason', '新原因'], { cwd: repo.dir, env: { ...repo.env, FAKE_STATE: fake } })
  // 快照之后状态文件被修改：门禁读到旧内容的摘要，磁盘上已是另一个进程写入的内容。
  const older = stateBody('enabled', '用户恢复推进')
  const newer = stateBody('paused', '另一个进程')
  writeFileSync(file, newer, 'utf8')
  const changed = call(fakeState(root, { state: 'enabled', reason: '用户恢复推进', digest: sha256(older) }))
  assert.equal(changed.status, 1, changed.stderr)
  assert.match(changed.stderr, /状态文件在读取后已修改/)
  assert.equal(readFileSync(file, 'utf8'), newer)
  // 快照之后缺失的文件被创建：门禁读到缺文件，取得保护时文件已存在。
  const created = call(fakeState(root, { digest: null }))
  assert.equal(created.status, 1, created.stderr)
  assert.equal(readFileSync(file, 'utf8'), newer)
  // 同名新目录不能接受旧快照：读取到的目录实例与保护内目录不同。
  rmSync(file)
  const replaced = call(fakeState(root, { digest: null }, { ino: '1' }))
  assert.equal(replaced.status, 1, replaced.stderr)
  assert.equal(existsSync(file), false)
  // 门禁副本没有状态契约。
  const legacy = call(JSON.stringify({ command: 'state', change: 'demo' }))
  assert.equal(legacy.status, 2, legacy.stderr)
  assert.match(legacy.stderr, /同步 openspec-technical-review/)
  assert.equal(existsSync(file), false)
})

test('Slice 02: opsx resume 写入 enabled 后显示当前进度，已继续推进时不创建文件，进度失败时退出 2 且不写回 paused', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const root = pauseChange(repo)
  const file = path.join(root, 'change-state.json')
  const run = opsxCopy(t, { progressShim: true })
  const progressOf = entry => JSON.stringify({ active: [{ change: 'demo', error: null, ...entry }] })
  const call = (extra = {}) => run(['resume', 'demo'], { cwd: repo.dir, env: { ...repo.env, ...extra } })
  // 恢复后仍需处理证据过期：输出 R7 的卡点与下一步，不修改证据。
  writeFileSync(file, stateBody('paused', '等待确认'), 'utf8')
  const r7 = call({ FAKE_PROGRESS: progressOf({ stage: 'apply', rule: 'R7', blockers: ['切片证据过期'], next: '/opsx:apply demo' }) })
  assert.equal(r7.status, 0, r7.stderr)
  assert.match(r7.stdout, /已恢复 demo 的推进意愿。阶段：apply（R7）；卡点：切片证据过期；下一步：\/opsx:apply demo/)
  const resumed = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(resumed.state, 'enabled')
  assert.equal(resumed.reason, '用户恢复推进')
  assert.equal(existsSync(path.join(root, 'evidence')), false)
  // 恢复后评审仍被阻断：输出 R3，不把恢复作为门禁通过。
  writeFileSync(file, stateBody('paused', '等待确认'), 'utf8')
  const r3 = call({ FAKE_PROGRESS: progressOf({ stage: 'review', rule: 'R3', blockers: ['技术评审 BLOCKED'], next: '/opsx:update demo' }) })
  assert.equal(r3.status, 0, r3.stderr)
  assert.match(r3.stdout, /（R3）/)
  // 已继续推进的变更重复恢复：缺少状态文件时不创建。
  rmSync(file)
  const idle = call({ FAKE_PROGRESS: progressOf({ stage: 'apply', rule: 'R6', blockers: [], next: '/opsx:apply demo' }) })
  assert.equal(idle.status, 0, idle.stderr)
  assert.match(idle.stdout, /demo 已是继续推进状态/)
  assert.equal(existsSync(file), false)
  // 恢复后读取进度失败：退出 2，状态已恢复，不写回 paused。
  writeFileSync(file, stateBody('paused', '等待确认'), 'utf8')
  const failed = call({ FAKE_PROGRESS_FAIL: '1' })
  assert.equal(failed.status, 2, failed.stderr)
  assert.match(failed.stderr, /已恢复 demo 的推进意愿，但读取当前进度失败/)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).state, 'enabled')
})

test('Slice 02: pause 与 resume 是 opsx 子命令；cleanup --pause 暂缓全部超期变更，单个失败时继续并退出 1', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  // Pause and resume are opsx subcommands：使用真实门禁与进度视图。
  const root = pauseChange(repo, 'demo-change')
  const paused = runOpsx(['pause', 'demo-change', '--reason', '等待接口方确认'], { cwd: repo.dir, env: repo.env })
  assert.equal(paused.status, 0, paused.stderr)
  assert.equal(JSON.parse(readFileSync(path.join(root, 'change-state.json'), 'utf8')).state, 'paused')
  const resumed = runOpsx(['resume', 'demo-change'], { cwd: repo.dir, env: repo.env })
  assert.equal(resumed.status, 0, resumed.stderr)
  assert.match(resumed.stdout, /下一步：/)
  assert.equal(JSON.parse(readFileSync(path.join(root, 'change-state.json'), 'utf8')).state, 'enabled')
  rmSync(root, { recursive: true, force: true })
  // Cleanup pauses every stale change in process。
  const roots = ['stale-a', 'stale-b'].map(name => pauseChange(repo, name))
  const target = path.join(repo.dir, 'outside.json')
  writeFileSync(target, stateBody('enabled', '外部'), 'utf8')
  symlinkSync(target, path.join(roots[1], 'change-state.json'))
  const oldTime = new Date(Date.now() - 20 * 86400 * 1000)
  for (const dir of roots) {
    for (const rel of ['tasks.md', '']) utimesSync(path.join(dir, rel), oldTime, oldTime)
    if (dir === roots[1]) execFileSync('touch', ['-h', '-t', '202611010000', path.join(dir, 'change-state.json')])
  }
  const cleaned = runOpsx(['cleanup', '--days', '14', '--pause', '季度规划后再处理'], { cwd: repo.dir, env: repo.env })
  assert.equal(cleaned.status, 1, cleaned.stderr)
  assert.match(cleaned.stderr, /暂缓 stale-b 失败/)
  const a = JSON.parse(readFileSync(path.join(roots[0], 'change-state.json'), 'utf8'))
  assert.equal(a.state, 'paused')
  assert.equal(a.reason, '季度规划后再处理')
  assert.ok(lstatSync(path.join(roots[1], 'change-state.json')).isSymbolicLink())
  assert.equal(readFileSync(target, 'utf8'), stateBody('enabled', '外部'))
})

const batchArgs = ['--tier', 'condition-landing', '--batch']
function batchFixture(t, { signed = true } = {}) {
  const f = businessFixture(t)
  const result = f.call('review-publish', f.request())
  assert.equal(result.status, 0, result.stderr)
  if (signed) assert.equal(f.approve().status, 0)
  const snapshot = () => [f.read('review-summary.md'), f.read('.opsx/state.json')]
  const state = () => readOpsxState(f.root)
  const publish = (round, actions = ['standards', 'fix-code']) => {
    const findings = [], evidence = {}, tasks = []
    for (const [i, action] of actions.entries()) {
      const axis = action === 'standards' ? 'standards' : 'spec-fidelity'
      const id = `${axis === 'standards' ? 'STD' : 'SPEC'}-${i + 1}`
      findings.push(technicalFinding({ id, severity: 'Major', actionCategory: action === 'standards' ? undefined : action }))
      const key = `T${round + 1}.${i + 1}`, block = `- [ ] ${key} ${id} design.md:5 修正发布`
      tasks.push(block)
      evidence[axis] ??= { decisions: [] }
      evidence[axis].decisions.push(fixDecision(key, block, { id, reply: round, method: '整表确认' }))
    }
    const quality = f.call('quality-publish', { findings, evidence })
    assert.equal(quality.status, 0, quality.stderr)
    const items = findings.map(({ id }) => {
      const file = id.startsWith('STD') ? 'review/standards.md' : specReport
      const line = f.read(file).split('\n').findIndex(row => row.startsWith(`| ${id} | 修复 |`) && row.includes(`回复 ${round} |`)) + 1
      assert.ok(line)
      return { condition: id, basis: `${file}:${line}` }
    })
    f.write('tasks.md', f.read('tasks.md') + tasks.join('\n') + '\n')
    return items
  }
  const batch = (items, env) => f.run('diff-check', batchArgs, items, env)
  return { ...f, publish, batch, state, records: snapshot }
}

test('批量登记：两轮纯修复只各写一条，重放不增加记录，补任务整批待批准', t => {
  const f = batchFixture(t)
  const initial = f.state().approval
  for (const round of [1, 2, 3]) {
    const items = f.publish(round, round === 3 ? ['standards', 'add-task'] : undefined)
    const result = f.batch(items)
    assert.equal(result.status, 0, result.stderr)
    const rows = f.state().planningUpdates
    assert.equal(rows.length, round)
    const row = rows.at(-1)
    assert.equal(row.status, round === 3 ? 'pending-approval' : 'auto-verified')
    assert.equal(row.autoVerifiedReason, round === 3 ? undefined : 'quality-fix-code-only')
    assert.equal(row.taskContentHash, f.snapshot().taskContent)
    assert.equal(row.items.length, 2)
    assert.ok(f.read('review-summary.md').includes(row.batchHash))
    assert.deepEqual(f.state().approval, initial)
    const registered = f.records()
    const replay = f.batch(items.reverse())
    assert.equal(replay.status, 0, replay.stderr)
    assert.deepEqual(JSON.parse(replay.stdout).record, row)
    assert.deepEqual(f.records(), registered)
  }
})

test('批量登记：无效条目、夹带、非法输入及状态超限不写入，100 项可在载荷上限内提交', t => {
  const f = batchFixture(t)
  const items = f.publish(1, Array(100).fill('standards'))
  const run = (input, ...extra) => runOpsx(['diff-check', 'publish-demo', ...batchArgs, ...extra], { cwd: f.repo.dir, env: f.repo.env, input })
  const before = f.records()
  const json = JSON.stringify(items).padEnd(524288)
  for (const data of ['[]', '{}', json + ' ', Buffer.from([0xff]), JSON.stringify([...items, items[0]]),
    JSON.stringify([...items.slice(0, -1), items[0]]), JSON.stringify([...items.slice(1), { ...items[0], basis: 'review/standards.md:2' }])]) {
    assert.equal(run(data).status, 1)
  }
  for (const flag of ['--condition', '--basis']) assert.equal(run('[]', flag, 'X').status, 1)
  const tasks = f.read('tasks.md')
  f.write('tasks.md', `${tasks}- [ ] T3.1 未说明的修改\n`)
  assert.equal(f.batch(items).status, 1)
  f.write('tasks.md', tasks)
  assert.deepEqual(f.records(), before)
  f.write('.opsx/state.json', JSON.stringify({ ...f.state(), pad: 'x'.repeat(65000 - Buffer.byteLength(before[1])) }))
  const padded = f.records()
  assert.equal(f.batch(items).status, 2)
  assert.deepEqual(f.records(), padded)
  f.write('.opsx/state.json', before[1])
  const result = run(json)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(f.state().planningUpdates[0].items.length, 100)
  assert.ok(Buffer.byteLength(f.records()[1]) <= 65536)
})

test('批量登记：锁内报告漂移拒绝整批；每轮中断后只允许原输入恢复', t => {
  const f = batchFixture(t)
  const preload = path.join(f.root, 'drift.cjs')
  f.write('drift.cjs', `const fs = require('node:fs'), mkdir = fs.mkdirSync
fs.mkdirSync = (dir, ...args) => {
  const result = mkdir(dir, ...args)
  if (String(dir).endsWith('/.review-write.lock')) fs.appendFileSync(process.env.TEST_REPORT, 'drift')
  return result
}
require('node:module').syncBuiltinESMExports()`)
  for (const round of [1, 2]) {
    const items = f.publish(round)
    const before = f.records()
    for (const file of [specReport, 'review/standards.md']) {
      const old = f.read(file)
      const drift = f.batch(items, { ...f.repo.env, NODE_OPTIONS: `--require=${preload}`, TEST_REPORT: path.join(f.root, file) })
      assert.equal(drift.status, 1, drift.stderr)
      assert.match(drift.stderr, /具名修复的报告已变化/)
      assert.deepEqual(f.records(), before)
      f.write(file, old)
    }
    const failed = f.batch(items, { ...f.repo.env, OPSX_FAULT_INJECT: 'after-summary-write' })
    assert.equal(failed.status, 1, failed.stderr)
    const interrupted = f.records()
    assert.notEqual(interrupted[0], before[0])
    assert.equal(interrupted[1], before[1])
    assert.equal(f.verify().status, 1)
    assert.equal(f.denied(), true)
    assert.ok(JSON.parse(f.gate('archive').stdout).blockers.some(reason => reason.includes('编码前评审')))
    assert.equal(f.run('diff-check', ['--tier', 'wording']).status, 1)
    assert.equal(f.batch(items.slice(1)).status, 1)
    assert.deepEqual(f.records(), interrupted)
    const recovered = f.batch(items)
    assert.equal(recovered.status, 0, recovered.stderr)
    assert.equal(f.records()[0], interrupted[0])
    assert.equal(f.batch(items).status, 0)
    assert.equal(f.state().planningUpdates.length, round)
  }
})

test('批量登记：两个进程同批或异批竞争不覆盖已提交批次', async t => {
  const f = batchFixture(t)
  function start(items) {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [OPSX_BIN, 'diff-check', 'publish-demo', ...batchArgs], { cwd: f.repo.dir, env: f.repo.env })
      child.on('error', reject)
      child.on('close', resolve)
      child.stdin.end(JSON.stringify(items))
    })
  }
  for (const round of [1, 2]) {
    let items, other
    if (round === 1) items = other = f.publish(round, ['fix-code', 'fix-code'])
    else {
      // 同一任务确实对应两条发现。任一单项独立提交均合法，胜出后另一项不得替换。
      const block = '- [ ] T3.1 SPEC-1 SPEC-2 design.md:5 同处修正发布'
      const ids = ['SPEC-1', 'SPEC-2']
      const findings = ids.map(id => technicalFinding({ id, severity: 'Major', actionCategory: 'fix-code' }))
      const decisions = ids.map(id => fixDecision('T3.1', block, { id, reply: 2 }))
      const result = f.call('quality-publish', { findings, evidence: { 'spec-fidelity': { decisions } } })
      assert.equal(result.status, 0, result.stderr)
      f.write('tasks.md', f.read('tasks.md') + block + '\n')
      ;[items, other] = ids.map(id => {
        const line = f.read(specReport).split('\n').findIndex(row => row.startsWith(`| ${id} | 修复 |`) && row.includes('回复 2 |')) + 1
        const batch = [{ condition: id, basis: `${specReport}:${line}` }]
        const proof = spawnSync(process.execPath, [REVIEW_WRITE_BIN, 'planning-landing', f.root], { encoding: 'utf8',
          input: JSON.stringify({ items: batch, files: ['tasks.md'], baselineTaskContent: f.state().planningUpdates[0].taskContentHash }) })
        assert.equal(proof.status, 0, proof.stderr)
        return batch
      })
    }
    const codes = await Promise.all([start(items), start(other)])
    assert.ok(codes.includes(0) && codes.every(code => [0, 1].includes(code)), JSON.stringify(codes))
    const registered = f.records()
    if (round === 2) {
      assert.deepEqual([...codes].sort(), [0, 1])
      assert.equal(f.batch(codes[0] ? items : other).status, 1)
    }
    assert.equal(f.batch(codes[0] ? other : items).status, 0)
    assert.deepEqual(f.records(), registered)
    assert.equal(f.state().planningUpdates.length, round)
  }
})

test('质量决定：重复发布不重排历史，重开后须有本次回复，改设计和改措辞不得进入修复', t => {
  const f = batchFixture(t)
  const items = f.publish(1, ['fix-code'])
  const block = '- [ ] T2.1 SPEC-1 design.md:5 修正发布'
  const reply = n => fixDecision('T2.1', block, { id: 'SPEC-1', reply: n, method: '整表确认' })
  const publish = (decisions, overrides) => {
    const request = { findings: [technicalFinding({ id: 'SPEC-1', severity: 'Major', actionCategory: 'fix-code', ...overrides })],
      evidence: { 'spec-fidelity': { decisions } } }
    const result = f.call('quality-publish', request)
    assert.equal(result.status, 0, result.stderr)
  }
  const old = f.read(specReport)
  publish([reply(1)])
  assert.equal(f.read(specReport), old)
  publish([], { status: 'closed', closure: 'design.md:5' })
  publish([reply(1)])
  assert.equal(f.batch(items).status, 1)
  for (const [i, actionCategory] of ['fix-wording', 'update-design', 'fix-code'].entries()) {
    publish([reply(2 + i)], { actionCategory })
    const line = f.read(specReport).split('\n').findIndex(row => row.includes(`回复 ${2 + i} |`)) + 1
    const result = f.batch([{ condition: 'SPEC-1', basis: `${specReport}:${line}` }])
    assert.equal(result.status, i === 2 ? 0 : 1, result.stderr)
  }
})

function checkPlan(f, preSign = false) {
  const result = spawnSync(process.execPath, [REVIEW_WRITE_BIN, 'plan-check', f.root, ...(preSign ? ['--pre-sign'] : [])], { encoding: 'utf8' })
  const plan = JSON.parse(result.stdout)
  assert.equal(result.status, plan.verdict === 'PASS' ? 0 : 1, result.stdout)
  return plan
}

function checkAdmissionPaths(f, granted) {
  const status = granted ? 0 : 1
  const verified = f.verify()
  assert.equal(verified.status, status, verified.stdout)
  const admit = spawnSync(process.execPath, [REVIEW_WRITE_BIN, 'admit', f.root], { encoding: 'utf8', input: JSON.stringify({ expected: f.snapshot() }) })
  assert.equal(admit.status, status, admit.stderr)
  assert.equal(f.denied(), !granted)
  assert.equal(JSON.parse(f.gate('archive').stdout).blockers.some(reason => reason.includes('编码前评审')), !granted)
  const git = (...args) => execFileSync('git', args, { cwd: f.repo.dir })
  git('add', 'openspec')
  git('commit', '-qm', '核对批准入口')
  const ci = runOpsx(['ci-check', '--base', 'HEAD~1'], { cwd: f.repo.dir, env: f.repo.env })
  assert.equal(ci.status, status, ci.stdout + ci.stderr)
  assert.match(ci.stdout + ci.stderr, /active:publish-demo/)
}

test('批量准入：纯修复直通共同入口，补任务整批重签一次，分级和历史稳定', t => {
  const f = batchFixture(t)
  const original = f.state().approval
  const overview = f.read('overview.md')
  const previous = f.decision().previous
  const registered = f.batch(f.publish(1))
  assert.equal(registered.status, 0, registered.stderr)
  assert.equal(f.decision().previous, previous)
  assert.equal(checkPlan(f).verdict, 'PASS')
  checkAdmissionPaths(f, true)
  assert.deepEqual(f.state().approval, original)
  assert.equal(f.state().approvalHistory, undefined)
  const second = f.batch(f.publish(2, ['standards', 'add-task']))
  assert.equal(second.status, 0, second.stderr)
  assert.equal(f.decision().previous, previous)
  const pending = checkPlan(f, true)
  assert.equal(pending.verdict, 'NEED_CONFIRM')
  assert.deepEqual(pending.rowsToConfirm.map(row => row[0]), ['2'])
  checkAdmissionPaths(f, false)
  const signed = f.approve()
  assert.equal(signed.status, 0, signed.stderr + signed.stdout)
  assert.equal(f.read('overview.md'), overview)
  assert.equal(f.decision().previous, previous)
  assert.equal(f.state().approval.previous, previous)
  assert.deepEqual(f.state().approvalHistory, [original])
  assert.deepEqual(f.state().planningUpdates.map(row => row.status), ['auto-verified', 'approved'])
  checkAdmissionPaths(f, true)
  assert.equal(f.batch(f.publish(3)).status, 0)
  assert.equal(f.verify().status, 0)
  assert.equal(f.state().approvalHistory.length, 1)
})

test('批量准入：首签不能省略，断链、凭据不符、待执行专项、撤销及未登记修改均阻断', t => {
  const f = batchFixture(t, { signed: false })
  const first = f.batch(f.publish(1))
  assert.equal(first.status, 0, first.stderr)
  assert.equal(f.state().planningUpdates[0].status, 'pending-approval')
  assert.equal(checkPlan(f, true).verdict, 'NEED_CONFIRM')
  checkAdmissionPaths(f, false)
  const approved = f.approve()
  assert.equal(approved.status, 0, approved.stderr + approved.stdout)
  assert.equal(f.state().approvalHistory, undefined)
  assert.equal(f.batch(f.publish(2)).status, 0)
  const [summary, state] = f.records()
  for (const mutate of [s => s.planningUpdates.shift(), s => s.planningUpdates[1].previousVersion = 'a'.repeat(64),
    s => s.planningUpdates[1].items[0].action = 'add-task', s => s.planningUpdates[1].taskContentHash = 'a'.repeat(64),
    s => s.planningUpdates[1].status = 'approved', s => s.approval.reviewReceipt = 'b'.repeat(64),
    s => s.approval = null, s => s.technicalReview.pendingRoles = ['security']]) {
    const broken = JSON.parse(state)
    mutate(broken)
    f.write('.opsx/state.json', JSON.stringify(broken))
    assert.equal(f.verify().status, 1, String(mutate))
    assert.equal(checkPlan(f).verdict, 'BLOCKED', String(mutate))
  }
  const revoked = summary.replace('## 人工确认区', '## 待完成的撤销\n\n| finding ID | 原决定标识 | 维度 |\n|---|---|---|\n| BIZ-01 | R1:BIZ-01:1 | business |\n\n## 人工确认区')
  const next = JSON.parse(state)
  next.technicalReview.digest = sha256(revoked.replace(/^Technical Review Approved:.*$/m, 'Technical Review Approved: __________'))
  f.write('review-summary.md', revoked)
  f.write('.opsx/state.json', JSON.stringify(next))
  assert.equal(checkPlan(f, true).verdict, 'BLOCKED')
  checkAdmissionPaths(f, false)
  f.write('review-summary.md', summary)
  f.write('.opsx/state.json', state)
  f.write('design.md', f.read('design.md') + '\n新增机制\n')
  assert.equal(f.decision().decision, 'invalid')
  assert.equal(f.run('check-plan', ['--pre-review']).status, 1)
  assert.equal(checkPlan(f, true).verdict, 'BLOCKED')
  assert.equal(f.approve().status, 1)
  checkAdmissionPaths(f, false)
  const redesign = f.run('diff-check', ['--tier', 'design-change'])
  assert.equal(redesign.status, 0, redesign.stderr)
  assert.equal(f.decision().decision, 'invalid')
  assert.equal(f.run('check-plan', ['--pre-review']).status, 1)
  assert.equal(checkPlan(f, true).verdict, 'BLOCKED')
  assert.equal(f.approve().status, 1)
  checkAdmissionPaths(f, false)
})


test('具名修复登记和重放核对原签字、两轴快照和上批镜像', t => {
  const f = batchFixture(t)
  const items = f.publish(1, ['fix-code'])
  const [summary, state] = f.records()
  const wrong = body => body.replace(/^Technical Review Approved:.*$/m, 'Technical Review Approved: other 2026-12-10')
  const reject = () => {
    const before = f.records()
    assert.equal(f.batch(items).status, 1)
    assert.deepEqual(f.records(), before)
  }
  f.write('review-summary.md', wrong(summary))
  reject()
  f.write('review-summary.md', summary)
  const preload = path.join(f.root, 'change-on-lock.cjs')
  f.write('change-on-lock.cjs', `const fs = require('node:fs'), mkdir = fs.mkdirSync
fs.mkdirSync = (dir, ...args) => {
  const result = mkdir(dir, ...args)
  if (String(dir).endsWith('/.review-write.lock')) fs.appendFileSync(process.env.CHANGED, 'drift')
  return result
}
require('node:module').syncBuiltinESMExports()`)
  for (const file of ['overview.md', 'review/standards.md']) {
    const old = f.read(file)
    const res = f.batch(items, { ...f.repo.env, NODE_OPTIONS: `--require=${preload}`, CHANGED: path.join(f.root, file) })
    assert.equal(res.status, 1, res.stderr)
    assert.deepEqual(f.records(), [summary, state])
    f.write(file, old)
  }
  assert.equal(f.batch(items).status, 0)
  const [registered, committed] = f.records()
  f.write('review-summary.md', wrong(registered))
  reject()
  f.write('review-summary.md', registered)
  for (const change of [s => s.approval = null, s => s.planningUpdates[0].basis = 'review/spec-fidelity.md:1',
    s => s.planningUpdates[0].baselineTaskContent = 'a'.repeat(64)]) {
    const stale = JSON.parse(committed)
    change(stale)
    f.write('.opsx/state.json', JSON.stringify(stale))
    assert.equal(f.verify().status, 1, String(change))
    reject()
  }
})

test('待批准规划登记支持非具名重放及批准前继续登记措辞与方案变更', t => {
  const f = batchFixture(t)
  f.write('design.md', f.read('design.md') + '\n措辞补充 1。\n')
  const first = f.run('diff-check', ['--tier', 'wording'])
  assert.equal(first.status, 0, first.stderr)
  const firstRecord = JSON.parse(first.stdout).record
  assert.equal(firstRecord.sequence, 1)
  assert.equal(firstRecord.status, 'pending-approval')

  // 相同规划版本重跑非具名 diff-check 幂等返回；换档位拒绝。
  const snapshot1 = f.records()
  const replay = f.run('diff-check', ['--tier', 'wording'])
  assert.equal(replay.status, 0, replay.stderr)
  assert.deepEqual(JSON.parse(replay.stdout).record, firstRecord)
  assert.deepEqual(f.records(), snapshot1)
  assert.equal(f.run('diff-check', ['--tier', 'scope-narrowing']).status, 1)

  // 批准前继续修改规划并追加第二条 pending-approval 措辞登记，一次 opsx approve 全部批准。
  f.write('design.md', f.read('design.md') + '\n措辞补充 2。\n')
  const second = f.run('diff-check', ['--tier', 'wording'])
  assert.equal(second.status, 0, second.stderr)
  const secondRecord = JSON.parse(second.stdout).record
  assert.equal(secondRecord.sequence, 2)
  assert.equal(secondRecord.previousVersion, firstRecord.version)
  assert.equal(secondRecord.status, 'pending-approval')
  const approved = f.approve()
  assert.equal(approved.status, 0, approved.stderr + approved.stdout)
  assert.deepEqual(f.state().planningUpdates.map(row => row.status), ['approved', 'approved'])
  assert.equal(f.verify().status, 0)

  // 存在待批准措辞登记时继续改动并升级为 design-change，解除 diff-check 与 pre-review 死锁。
  f.write('design.md', f.read('design.md') + '\n措辞补充 3。\n')
  assert.equal(f.run('diff-check', ['--tier', 'wording']).status, 0)
  f.write('design.md', f.read('design.md') + '\n新增方案机制。\n')
  const redesign = f.run('diff-check', ['--tier', 'design-change'])
  assert.equal(redesign.status, 0, redesign.stderr)
  const redesignRecord = JSON.parse(redesign.stdout).record
  assert.equal(redesignRecord.sequence, 4)
  assert.equal(redesignRecord.requiresReReview, true)
  assert.equal(f.approve().status, 1)
  const updated = f.run('check-plan', ['--pre-review'], {
    previous: f.decision().previous,
    line: f.line.replace(/[a-f0-9]{64}$/, f.decision().planningHash),
  })
  assert.equal(updated.status, 0, updated.stderr)
  assert.equal(JSON.parse(updated.stdout).needsReview, true)
})

test('未定稿 BLOCKED 评审拒绝非具名规划差异登记且零写入', t => {
  const f = businessFixture(t)
  const blocked = f.call('review-publish', f.request({
    findings: [technicalFinding({ id: 'BIZ-01', role: 'business', severity: 'Blocker', impact: '[目标 1] 阻断发布' })],
  }))
  assert.equal(blocked.status, 0, blocked.stderr)
  assert.match(f.read('review-summary.md'), /^Gate-Verdict: BLOCKED$/m)
  assert.doesNotMatch(f.read('review-summary.md'), /^定稿轮：R\d+$/m)
  const before = [f.read('review-summary.md'), f.read('.opsx/state.json')]
  f.write('design.md', f.read('design.md') + '\n修改阻断项。\n')
  for (const tier of ['wording', 'scope-narrowing', 'design-change']) {
    const res = f.run('diff-check', ['--tier', tier])
    assert.equal(res.status, 1, tier)
    assert.deepEqual([f.read('review-summary.md'), f.read('.opsx/state.json')], before)
  }
})

test('非具名规划登记写汇总后中断支持原样重跑恢复（含重审续登）', t => {
  const f = batchFixture(t)
  f.write('design.md', f.read('design.md') + '\n非具名中断恢复测试 1。\n')
  const faultEnv = { ...f.repo.env, OPSX_FAULT_INJECT: 'after-summary-write' }
  const failed = f.run('diff-check', ['--tier', 'wording'], undefined, faultEnv)
  assert.equal(failed.status, 1)
  assert.equal((f.state().planningUpdates ?? []).length, 0)
  assert.match(f.read('review-summary.md'), /\| 1 \|.*\| 措辞 \|/)

  // 中断后换档位拒绝；原样重跑完成状态提交并可正常批准。
  assert.equal(f.run('diff-check', ['--tier', 'scope-narrowing']).status, 1)
  const recovered = f.run('diff-check', ['--tier', 'wording'])
  assert.equal(recovered.status, 0, recovered.stderr)
  assert.equal(f.state().planningUpdates.length, 1)
  assert.equal(f.approve().status, 0)

  // 经方案变更重审定稿（沿用已有定稿与签字后修改节）后，下一条非具名登记中断同样可恢复。
  f.write('design.md', f.read('design.md') + '\n触发重审的新机制。\n')
  assert.equal(f.run('diff-check', ['--tier', 'design-change']).status, 0)
  const refresh = f.run('check-plan', ['--pre-review'], {
    previous: f.decision().previous,
    line: f.line.replace(/[a-f0-9]{64}$/, f.decision().planningHash),
  })
  assert.equal(refresh.status, 0, refresh.stderr)
  const r2 = f.call('review-publish', f.request({ round: 'R2', baselineSequence: 2 }))
  assert.equal(r2.status, 0, r2.stderr)

  f.write('design.md', f.read('design.md') + '\n重审后首条措辞中断恢复。\n')
  const failed2 = f.run('diff-check', ['--tier', 'wording'], undefined, faultEnv)
  assert.equal(failed2.status, 1)
  assert.equal(f.state().planningUpdates.length, 2)
  const recovered2 = f.run('diff-check', ['--tier', 'wording'])
  assert.equal(recovered2.status, 0, recovered2.stderr)
  assert.equal(f.state().planningUpdates.length, 3)
  assert.equal(f.approve().status, 0)
})

test('已有 pending-approval 规划登记时提交新具名批次明确拒绝且零写入，原批次仍支持幂等重放', t => {
  const f = batchFixture(t)
  const firstItems = f.publish(1, ['standards', 'add-task'])
  const first = f.batch(firstItems)
  assert.equal(first.status, 0, first.stderr)
  const firstRecord = JSON.parse(first.stdout).record
  assert.equal(firstRecord.status, 'pending-approval')

  // 原 pending-approval 具名批次仍可幂等重放。
  const replay = f.batch(firstItems)
  assert.equal(replay.status, 0, replay.stderr)
  assert.deepEqual(JSON.parse(replay.stdout).record, firstRecord)

  // 批准前新增第二批具名修复并提交：须明确拒绝提示先完成原批准，且零写入。
  const secondItems = f.publish(2, ['standards', 'fix-code'])
  const beforeSecond = f.records()
  const second = f.batch(secondItems)
  assert.equal(second.status, 1)
  assert.match(second.stderr, /存在待批准的规划登记，请先完成原批准/)
  assert.deepEqual(f.records(), beforeSecond)

  // 已有待批准措辞登记时提交新具名批次同样明确拒绝且零写入。
  const g = batchFixture(t)
  g.write('design.md', g.read('design.md') + '\n待批措辞。\n')
  assert.equal(g.run('diff-check', ['--tier', 'wording']).status, 0)
  const namedItems = g.publish(1, ['standards', 'fix-code'])
  const beforeNamed = g.records()
  const blocked = g.batch(namedItems)
  assert.equal(blocked.status, 1)
  assert.match(blocked.stderr, /存在待批准的规划登记，请先完成原批准/)
  assert.deepEqual(g.records(), beforeNamed)
})

test('auto-verified 后连续两次 wording 续登不混入 tasks.md，且批准前改回基线原文不死锁', t => {
  // 场景 1：auto-verified 推进基线后，连续两次待批 wording 续登的 files 均只包含 design.md。
  const f = batchFixture(t)
  const autoItems = f.publish(1, ['standards', 'fix-code'])
  const auto = f.batch(autoItems)
  assert.equal(auto.status, 0, auto.stderr)
  assert.equal(JSON.parse(auto.stdout).record.status, 'auto-verified')

  const baseDesign = f.read('design.md')
  f.write('design.md', baseDesign + '\n措辞续登 1。\n')
  const w1 = f.run('diff-check', ['--tier', 'wording'])
  assert.equal(w1.status, 0, w1.stderr)
  assert.deepEqual(JSON.parse(w1.stdout).record.files, ['design.md'])

  f.write('design.md', baseDesign + '\n措辞续登 2。\n')
  const w2 = f.run('diff-check', ['--tier', 'wording'])
  assert.equal(w2.status, 0, w2.stderr)
  assert.deepEqual(JSON.parse(w2.stdout).record.files, ['design.md'])
  assert.equal(f.approve().status, 0)
  assert.equal(f.verify().status, 0)

  // 场景 2：批准前将 design.md 改回基线原文，diff-check 汇总待批文件继续登记，解除与 approve 的互锁。
  const approvedDesign = f.read('design.md')
  f.write('design.md', approvedDesign + '\n临时措辞改动。\n')
  const temp = f.run('diff-check', ['--tier', 'wording'])
  assert.equal(temp.status, 0, temp.stderr)
  assert.equal(JSON.parse(temp.stdout).record.status, 'pending-approval')

  f.write('design.md', approvedDesign)
  const reverted = f.run('diff-check', ['--tier', 'wording'])
  assert.equal(reverted.status, 0, reverted.stderr)
  const revertedRecord = JSON.parse(reverted.stdout).record
  assert.deepEqual(revertedRecord.files, ['design.md'])
  assert.equal(revertedRecord.status, 'pending-approval')
  assert.equal(f.approve().status, 0)
  assert.equal(f.verify().status, 0)

  // 回退批准后仍可正常承接新一轮 auto-verified 纯修复批次（验证批准锚点唯一性）。
  const nextItems = f.publish(2, ['standards', 'fix-code'])
  const nextAuto = f.batch(nextItems)
  assert.equal(nextAuto.status, 0, nextAuto.stderr)
  assert.equal(JSON.parse(nextAuto.stdout).record.status, 'auto-verified')
  assert.equal(f.verify().status, 0)
})

test('add-archived-finding-backlog Slice 05: opsx verify-publish 支持 10 条 checks + 100 项复合定位键 backlogChecks，拒绝短编号', t => {
  const f = batchFixture(t)
  const expected = f.snapshot()
  const fp = execFileSync(process.execPath, [GATE_BIN, 'fingerprint', f.root, '--repo', f.repo.dir], { cwd: f.repo.dir, encoding: 'utf8' }).trim()

  const checks10 = Array.from({ length: 10 }, (_, i) => ({ name: `检查 ${i + 1}`, passed: true, evidence: 'ok' }))
  // 1. 仅写短编号（STD-01）必须被拒绝
  const badRes = runOpsx(['verify-publish', 'publish-demo', '--repo', f.repo.dir], {
    cwd: f.repo.dir,
    env: f.repo.env,
    input: JSON.stringify({
      expected,
      expectedFingerprint: fp,
      scorecard: [{ dimension: '完备性', result: '通过' }],
      issues: [],
      checks: checks10,
      backlogChecks: [{ itemKey: 'STD-01', taskId: '1.1', passed: true, evidencePath: 'evidence/slice-01.md', sliceFingerprint: fp }],
    }),
  })
  assert.equal(badRes.status, 1)
  assert.match(badRes.stderr, /完整复合定位键|短编号/)

  // 2. 同批 10 条常规 checks + 100 项完整复合定位键 backlogChecks 发布成功并渲染表格
  const backlog100 = Array.from({ length: 100 }, (_, i) => ({
    itemKey: `2026-12-22-src-change/standards-STD-${String(i + 1).padStart(2, '0')}`,
    taskId: '1.1',
    passed: true,
    evidencePath: 'evidence/slice-01.md',
    sliceFingerprint: fp,
  }))
  const okRes = runOpsx(['verify-publish', 'publish-demo', '--repo', f.repo.dir], {
    cwd: f.repo.dir,
    env: f.repo.env,
    input: JSON.stringify({
      expected,
      expectedFingerprint: fp,
      scorecard: [{ dimension: '完备性', result: '通过' }],
      issues: [],
      checks: checks10,
      backlogChecks: backlog100,
    }),
  })
  assert.equal(okRes.status, 0, okRes.stderr)
  const verMd = f.read('verification.md')
  assert.ok(verMd.includes('## 遗留问题逐项核对'))
  assert.ok(verMd.includes('`2026-12-22-src-change/standards-STD-100`'))
})
