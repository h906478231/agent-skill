/**
 * opsx 统一 CLI 端到端集成与单元测试（Seam: node skills/openspec-technical-review/scripts/opsx.mjs <subcommand>）。
 * 在临时 Git 仓库中通过真实进程调用验证各子命令退出码、状态文件、门禁阻断与故障恢复行为。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readOpsxState } from '../skills/openspec-technical-review/scripts/lib/opsx-state.mjs'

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
  // 为临时测试环境构造本机托管配置，将仓库 skills 根加入 trustedSkillRoots 供 progress.mjs 核验。
  const autopilotHome = path.join(dir, '.test-autopilot-home')
  mkdirSync(autopilotHome, { recursive: true })
  writeFileSync(
    path.join(autopilotHome, 'config.json'),
    JSON.stringify({ trustedSkillRoots: [SKILLS_ROOT], projects: [] }),
    'utf8'
  )
  return {
    dir,
    env: { ...process.env, OPENSPEC_TELEMETRY: '0', OPENSPEC_AUTOPILOT_HOME: autopilotHome },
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
  const slice = runOpsx(['slice-done', 'publish-demo', '01', '--cmd', 'true'], { cwd: repo.dir, env: repo.env })
  assert.equal(slice.status, 0, slice.stderr)
  writeFileSync(path.join(repo.dir, 'README.md'), '# 修改实现指纹\n')
  const stale = call('verify-publish', verifyInput({ ...claimed, issues: [] }))
  assert.equal(stale.status, 0, stale.stderr)
  assert.deepEqual(JSON.parse(stale.stdout), { verdict: 'FAIL', criticalCount: 1, fingerprint: fingerprint() })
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

test('具名修复须关联处理记录及实际任务，普通开放发现行不能作为依据', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const { root, call, snapshot, read } = publicationFixture(repo)
  const initial = call('review-publish', { expected: snapshot(), baselineSequence: 0, round: 'R1', roles: ['architecture'], findings: [] })
  assert.equal(initial.status, 0, initial.stderr)
  const approval = runApproveInPty(['approve', 'publish-demo'], { cwd: repo.dir, env: repo.env })
  assert.equal(approval.status, 0, approval.stdout || approval.stderr)
  const findings = [technicalFinding({ id: 'SPEC-01', severity: 'Major', actionCategory: 'fix-code' })]
  const quality = call('quality-publish', { findings, evidence: { 'spec-fidelity': {
    decisions: [['SPEC-01', '修复', 'owner 2026-12-10', '用户会话记录 1', '已有的关联任务 T1.1 仅供参考。新增关联任务 T1.2。旧任务 T1.1 仅供参考'],
      ['SPEC-01', '修复', 'owner 2026-12-10', '用户会话记录 2', '引用已有任务 T1.1'],
      ['SPEC-01', '修复', 'owner 2026-12-10', '用户会话记录 3', '独立切片的新增关联任务 T2.1'],
      ['SPEC-01', '修复', 'owner 2026-12-10', '用户会话记录 4', '新增关联任务 T1.2、T2.1']],
  } } })
  assert.equal(quality.status, 0, quality.stderr)
  const rows = read('review/spec-fidelity.md').split('\n')
  const locate = prefix => 'review/spec-fidelity.md:' + (rows.findIndex(line => line.startsWith(prefix)) + 1)
  const decide = source => runOpsx(['diff-check', 'publish-demo', '--tier', 'condition-landing', '--condition', 'SPEC-01', '--basis', source], { cwd: repo.dir, env: repo.env })
  const tasks = read('tasks.md')
  writeFileSync(path.join(root, 'tasks.md'), `${tasks}- [ ] T1.3 无关任务\n`)
  const before = read('.opsx/state.json')
  assert.equal(decide(locate('| SPEC-01 | 修复 |')).status, 1)
  const existingTask = 'review/spec-fidelity.md:' + (rows.findIndex(line => line.includes('引用已有任务 T1.1')) + 1)
  assert.equal(decide(existingTask).status, 1)
  const altered = tasks.replace('测试发布', '取消发布核对')
  const source = locate('| SPEC-01 | 修复 |')
  writeFileSync(path.join(root, 'tasks.md'), altered)
  assert.equal(decide(source).status, 1)
  writeFileSync(path.join(root, 'tasks.md'), `${altered}\n- [ ] T1.2 修正发布\n`)
  assert.equal(decide(source).status, 1)
  writeFileSync(path.join(root, 'tasks.md'), `${tasks}\n- [ ] T1.2 修正发布\n`)
  assert.equal(decide(locate('| SPEC-01 | Major |')).status, 1)
  assert.equal(read('.opsx/state.json'), before)
  const design = read('design.md')
  writeFileSync(path.join(root, 'design.md'), `${design}\n无关规划修改。\n`)
  assert.equal(decide(source).status, 1)
  assert.equal(read('.opsx/state.json'), before)
  writeFileSync(path.join(root, 'design.md'), design)
  const valid = decide(source)
  assert.equal(valid.status, 0, valid.stderr)
  assert.equal(JSON.parse(valid.stdout).record.basis, source)
  assert.match(read('review-summary.md'), /\| SPEC-01 \| 条件落点 \| review\/spec-fidelity\.md:\d+ \|/)
  const recorded = read('.opsx/state.json')
  assert.equal(decide(source).status, 0)
  assert.equal(read('.opsx/state.json'), recorded)
  const sliceSource = 'review/spec-fidelity.md:' + (rows.findIndex(line => line.includes('独立切片的新增关联任务 T2.1')) + 1)
  const sliced = `${tasks}\n##\tSlice 02 : 修正质量发布\nBlocked by: Slice 01\nSeam: CLI\nEvidence: evidence/slice-02.md\n\n- [ ] T2.1 修正质量发布\n  - 完成标准：CLI 用例通过\n`
  writeFileSync(path.join(root, 'tasks.md'), `${sliced}\n- [ ] T2.2 不相关任务\n`)
  assert.equal(decide(sliceSource).status, 1)
  assert.equal(read('.opsx/state.json'), recorded)
  writeFileSync(path.join(root, 'tasks.md'), sliced)
  const registeredSlice = decide(sliceSource)
  assert.equal(registeredSlice.status, 0, registeredSlice.stderr)
  assert.equal(JSON.parse(registeredSlice.stdout).record.basis, sliceSource)
  const multiple = 'review/spec-fidelity.md:' + (rows.findIndex(line => line.includes('新增关联任务 T1.2、T2.1')) + 1)
  const sliceState = read('.opsx/state.json')
  assert.equal(decide(multiple).status, 1)
  assert.equal(read('.opsx/state.json'), sliceState)
  writeFileSync(path.join(root, 'tasks.md'), sliced.replace('\n##\tSlice 02', '\n- [ ] T1.2 修正发布\n\n##\tSlice 02'))
  const both = decide(multiple)
  assert.equal(both.status, 0, both.stderr)
})

test('同一具名修复可在七个切片按各自分隔空行登记，拒绝夹带旧任务修改', t => {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const { root, call, snapshot, read } = publicationFixture(repo)
  const tasksFile = path.join(root, 'tasks.md')
  const slices = Array.from({ length: 7 }, (_, index) => {
    const number = index + 1
    return [
      `## Slice 0${number}: 核对发布`, 'Blocked by: 无', 'Seam: CLI', 'Evidence: evidence/slice-0' + number + '.md', '',
      `- [x] T${number}.1 保留既有处理`, ...(index >= 5 ? [''] : []), `- [x] T${number}.3 核对既有测试`,
    ].join('\n')
  })
  writeFileSync(tasksFile, `# Tasks\n\n${slices.join('\n\n')}\n`)
  const initial = call('review-publish', { expected: snapshot(), baselineSequence: 0, round: 'R1', roles: ['architecture'], findings: [] })
  assert.equal(initial.status, 0, initial.stderr)
  const approved = runApproveInPty(['approve', 'publish-demo'], { cwd: repo.dir, env: repo.env })
  assert.equal(approved.status, 0, approved.stdout || approved.stderr)
  const changes = slices.map((slice, index) => {
    const number = index + 1
    return slice.replace(`- [x] T${number}.3`, `\n- [ ] T${number}.2 修正接口\n  - 完成标准：CLI 通过\n\n- [x] T${number}.3`)
  })
  const ids = slices.map((_, i) => `T${i + 1}.2`).join('、')
  const extra = [...slices.slice(0, 6).map((_, i) => `T${i + 1}.2`), 'T8.1'].join('、')
  const finding = technicalFinding({ id: 'SPEC-01', severity: 'Major', actionCategory: 'add-task' })
  const published = call('quality-publish', { findings: [finding], evidence: { 'spec-fidelity': { decisions: [
    ['SPEC-01', '修复', 'owner 2026-12-10', '用户会话记录', `新增关联任务 ${ids}`],
    ['SPEC-01', '修复', 'owner 2026-12-10', '同时新增切片', `新增关联任务 ${extra}`],
  ] } } })
  assert.equal(published.status, 0, published.stderr)
  const line = read('review/spec-fidelity.md').split('\n').findIndex(line => line.includes('新增关联任务')) + 1
  const register = (source = line, ...flags) => runOpsx(['diff-check', 'publish-demo', '--tier', 'condition-landing', '--condition', 'SPEC-01', '--basis', `review/spec-fidelity.md:${source}`, ...flags],
    { cwd: repo.dir, env: repo.env })
  const state = read('.opsx/state.json')
  const valid = `# Tasks\n\n${changes.join('\n\n')}\n`
  writeFileSync(tasksFile, valid.replace('保留既有处理', '改写既有处理'))
  assert.equal(register().status, 1)
  assert.equal(read('.opsx/state.json'), state)
  writeFileSync(tasksFile, valid)
  const good = register()
  assert.equal(good.status, 0, good.stderr)
  assert.equal(JSON.parse(good.stdout).record.condition, 'SPEC-01')
  const extraLine = read('review/spec-fidelity.md').split('\n').findIndex(line => line.includes('同时新增切片')) + 1
  const validExtra = `# Tasks\n\n${[...changes.slice(0, 6), slices[6]].join('\n\n')}\n\n## Slice 08: 复核证据\nBlocked by: Slice 07\nSeam: CLI\nEvidence: evidence/slice-08.md\n\n- [ ] T8.1 核对重放\n`
  writeFileSync(tasksFile, validExtra)
  const addedSlice = register(extraLine)
  assert.equal(addedSlice.status, 0, addedSlice.stderr)
  const original = path.join(root, 'before-tasks.txt')
  writeFileSync(original, `# Tasks\n\n${slices.join('\n\n')}\n`)
  assert.equal(register(extraLine, '--tasks-before', original).status, 0)
  writeFileSync(original, validExtra)
  assert.equal(register(extraLine, '--tasks-before', original).status, 1)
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
  const ids = slices.map((_, i) => `T${i + 1}.2`).join('、')
  const finding = technicalFinding({ id: 'SPEC-01', severity: 'Major', actionCategory: 'add-task' })
  const quality = call('quality-publish', { findings: [finding], evidence: { 'spec-fidelity': { decisions: [
    ['SPEC-01', '修复', 'owner 2026-12-10', '用户会话记录', `新增关联任务 ${ids}`],
  ] } } })
  assert.equal(quality.status, 0, quality.stderr)
  const report = read('review/spec-fidelity.md')
  const line = report.split('\n').findIndex(value => value.includes('新增关联任务')) + 1
  const register = (env = repo.env) => runOpsx(['diff-check', 'publish-demo', '--tier', 'condition-landing', '--condition', 'SPEC-01',
    '--basis', `review/spec-fidelity.md:${line}`, '--tasks-before', original], { cwd: repo.dir, env, timeout: 7000 })
  const updated = slices.map((slice, i) => slice.replace(`- [x] T${i + 1}.3`, `- [ ] T${i + 1}.2 修正接口\n\n- [x] T${i + 1}.3`))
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

test('Slice 01: opsx check-plan 串联校验有效 MVP 无信号变更并写入分级，缺必选区块或 STE 阻断时退出码 1', () => {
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
    assert.equal(okRes.status, 0, `有效 MVP 无信号应通过，stderr=${okRes.stderr} stdout=${okRes.stdout}`)
    const overview = readFileSync(path.join(changeRoot, 'overview.md'), 'utf8')
    assert.match(overview, /^> 分级：方案类型 MVP；升级信号：无/m)
    const state = JSON.parse(readFileSync(path.join(changeRoot, '.opsx/state.json'), 'utf8'))
    assert.equal(state.tier, 'MVP')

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
