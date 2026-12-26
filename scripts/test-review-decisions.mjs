/**
 * 人工评审跳过决定（review-skip）与人工例外归档（manual-archive）集成测试。
 * Seam: S2（opsx CLI、hook、implementation-gate.mjs、progress.mjs）与 S3（review-write.mjs、finish、ci-check、backlog）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OPSX_BIN = path.join(REPO_ROOT, 'skills/openspec-technical-review/scripts/opsx.mjs')
const REVIEW_WRITE_BIN = path.join(REPO_ROOT, 'skills/openspec-technical-review/scripts/review-write.mjs')
const GATE_BIN = path.join(REPO_ROOT, 'skills/openspec-technical-review/scripts/implementation-gate.mjs')
const HOOK_BIN = path.join(REPO_ROOT, 'skills/openspec-technical-review/hooks/check-review-approval.sh')
const SKILLS_ROOT = path.join(REPO_ROOT, 'skills')

function createTempRepo(extraConfig = '') {
  const dir = mkdtempSync(path.join(tmpdir(), 'opsx-decision-test-'))
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['config', 'user.name', 'tigger'], { cwd: dir })
  execFileSync('git', ['config', 'user.email', 'tigger@example.com'], { cwd: dir })
  mkdirSync(path.join(dir, 'openspec/changes'), { recursive: true })
  writeFileSync(path.join(dir, 'openspec/config.yaml'), `schema: spec-driven\n${extraConfig}`, 'utf8')
  writeFileSync(path.join(dir, 'README.md'), '# demo\n', 'utf8')
  execFileSync('git', ['add', '.'], { cwd: dir })
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir })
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

function runApprovalHook(cwd, changeName, env) {
  const res = spawnSync('bash', [HOOK_BIN], {
    cwd,
    env: { ...process.env, ...(env ?? {}), CLAUDE_PROJECT_DIR: cwd },
    input: JSON.stringify({ tool_input: { command: `openspec apply ${changeName}` } }),
    encoding: 'utf8',
  })
  assert.equal(res.status, 0, res.stderr)
  const trimmed = res.stdout.trim()
  if (!trimmed) return { denied: false, reason: '' }
  const parsed = JSON.parse(trimmed)
  return {
    denied: parsed.hookSpecificOutput?.permissionDecision === 'deny',
    reason: parsed.hookSpecificOutput?.permissionDecisionReason ?? '',
  }
}

function createChangeFixture(t, { managed = true, change = 'demo-change', tier = 'L3', solution = '完整方案', roles = 'security', signals = 'security', business = '是', action = '必评' } = {}) {
  const repo = createTempRepo()
  t.after(repo.cleanup)
  const root = path.join(repo.dir, 'openspec/changes', change)
  if (managed) {
    const init = runOpsx(['init', change], { cwd: repo.dir, env: repo.env })
    assert.equal(init.status, 0, init.stderr)
  } else {
    mkdirSync(root, { recursive: true })
    writeFileSync(path.join(root, '.openspec.yaml'), 'schema: spec-driven\ncreated: 2026-12-20\n', 'utf8')
  }
  const write = (rel, body) => {
    const full = path.join(root, rel)
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, body, 'utf8')
  }
  const read = rel => readFileSync(path.join(root, rel), 'utf8')
  write('proposal.md', '> 一句话：测试人工跳过决定\n\n## 第一性原理分析\n目标：测试\n\n## What Changes\n\n评审依据版本：1\n\n- 变更项\n')
  write('design.md', '## 推荐方案\n选择完整方案。\n')
  write('tasks.md', '# Tasks: demo\n\n## Slice 01: 行为\nSeam: CLI\nEvidence: evidence/slice-01.md\n\n- [ ] 1.1 任务一\n')
  write('specs/demo/spec.md', '## ADDED Requirements\n\n### Requirement: Demo\nSystem SHALL work.\n')

  const gate = (cmd, ...args) => spawnSync(process.execPath, [GATE_BIN, cmd, root, '--repo', repo.dir, ...args], { cwd: repo.dir, env: repo.env, encoding: 'utf8' })
  const preReview = () => JSON.parse(gate('pre-review').stdout)
  const snapshot = () => JSON.parse(execFileSync(process.execPath, [REVIEW_WRITE_BIN, 'snapshot', root], { encoding: 'utf8', env: repo.env }))
  const makeTierLine = (overrides = {}) => {
    const pr = preReview()
    const tTier = overrides.tier ?? tier
    const tSol = overrides.solution ?? solution
    const tAct = overrides.action ?? action
    const tBiz = overrides.business ?? business
    const tRoles = overrides.roles ?? roles
    const tSignals = overrides.signals ?? signals
    return `> 分级：${tTier} ｜ 规则版本：1 ｜ 方案：${tSol} ｜ 编码前：${tAct} ｜ 业务复核：${tBiz} ｜ 专项：${tRoles} ｜ 信号：${tSignals} ｜ 判定人：测试 ｜ 日期：2026-12-20 ｜ 依据：涉及安全边界 ｜ 规划：${pr.planningHash}`
  }

  const submitTier = (overrides = {}) => {
    const line = makeTierLine(overrides)
    if (managed) {
      const pr = preReview()
      const res = runOpsx(['check-plan', change, '--pre-review'], {
        cwd: repo.dir, env: repo.env, input: JSON.stringify({ line, previous: pr.previous }),
      })
      assert.equal(res.status, 0, res.stderr)
    } else {
      write('overview.md', `${line}\n`)
    }
  }
  submitTier()

  const buildExpected = () => {
    const snap = snapshot()
    const pr = preReview()
    const decisionsPath = path.join(root, 'review-decisions.json')
    const seq = existsSync(decisionsPath) ? JSON.parse(readFileSync(decisionsPath, 'utf8')).sequence : 0
    return {
      dirIdentity: `${snap.directory.dev}:${snap.directory.ino}`,
      planningHash: pr.planningHash,
      previous: pr.previous,
      sequence: seq,
      instanceId: snap.instanceId ?? null,
    }
  }

  const decide = (payload, { extraArgs = [], env = repo.env } = {}) => runOpsx(['review-decision', change, ...extraArgs], {
    cwd: repo.dir,
    env,
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
  })

  const dialogueReq = (actionName, stages, quote = '跳过 demo-change 的技术评审，直接实施', overrides = {}) => ({
    action: actionName,
    stages,
    expected: buildExpected(),
    source: {
      channel: 'dialogue',
      sessionRef: 'session-2026-12-26-01',
      userQuote: quote,
      requestedStages: stages,
    },
    ...overrides,
  })

  return { repo, change, root, write, read, gate, preReview, snapshot, submitTier, buildExpected, decide, dialogueReq }
}

test('Task 1.1: 受管与非受管变更通过明确对话记录技术跳过、保留原 .openspec.yaml 字段并支持幂等重试与撤回', t => {
  for (const managed of [true, false]) {
    const f = createChangeFixture(t, { managed, change: managed ? 'managed-skip' : 'unmanaged-skip' })
    const yamlBefore = f.read('.openspec.yaml')
    const req = f.dialogueReq('skip', ['technical'])
    assert.equal(req.expected.instanceId, null)

    const res = f.decide(req)
    assert.equal(res.status, 0, `managed=${managed}: ${res.stderr}`)
    const out = JSON.parse(res.stdout)
    assert.equal(out.ok, true)
    assert.equal(out.sequence, 1)
    assert.match(out.instanceId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    assert.equal(out.idempotent, false)

    // .openspec.yaml 仅单行追加 opsx_instance_id，原行完整保留，非受管不创建 .opsx/state.json
    const yamlAfter = f.read('.openspec.yaml')
    assert.ok(yamlAfter.startsWith(yamlBefore.trimEnd()))
    assert.ok(yamlAfter.includes(`opsx_instance_id: ${out.instanceId}`))
    if (!managed) assert.equal(existsSync(path.join(f.root, '.opsx/state.json')), false)

    // 同一请求重试幂等返回，不递增序号
    const retry = f.decide(req)
    assert.equal(retry.status, 0, retry.stderr)
    const retryOut = JSON.parse(retry.stdout)
    assert.equal(retryOut.idempotent, true)
    assert.equal(retryOut.sequence, 1)
    assert.equal(JSON.parse(f.read('review-decisions.json')).records.length, 1)

    // 跨会话读取 facts 生效
    const facts1 = JSON.parse(f.gate('facts').stdout)
    assert.equal(facts1.reviewDecisions.stages.technical.skipEffective, true)
    assert.equal(facts1.reviewDecisions.stages.technical.requiredByRule, true)
    assert.equal(facts1.reviewDecisions.stages.technical.needsAction, false)

    // 撤回后恢复默认检查
    const revokeReq = f.dialogueReq('revoke', ['technical'], '撤回刚才的技术评审跳过决定')
    assert.equal(revokeReq.expected.sequence, 1)
    assert.equal(revokeReq.expected.instanceId, out.instanceId)
    const rev = f.decide(revokeReq)
    assert.equal(rev.status, 0, rev.stderr)
    assert.equal(JSON.parse(rev.stdout).sequence, 2)

    const facts2 = JSON.parse(f.gate('facts').stdout)
    assert.equal(facts2.reviewDecisions.stages.technical.skipEffective, false)
    assert.equal(facts2.reviewDecisions.stages.technical.needsAction, true)
  }
})

test('Task 1.1: 写 opsx_instance_id 后中断恢复（故障注入）、暂缓恢复与任务勾选均保持有效决定', t => {
  const f = createChangeFixture(t, { managed: true })
  const req = f.dialogueReq('skip', ['technical'])

  // 故障注入：第一步写完 opsx_instance_id 后中断，第二步未落盘
  const crashed = f.decide(req, { env: { ...f.repo.env, OPSX_FAULT_INJECT: 'after-instance-id' } })
  assert.equal(crashed.status, 1)
  assert.match(f.read('.openspec.yaml'), /^opsx_instance_id: [0-9a-f-]+$/m)
  const injectedId = /^opsx_instance_id: ([0-9a-f-]+)$/m.exec(f.read('.openspec.yaml'))[1]
  assert.equal(existsSync(path.join(f.root, 'review-decisions.json')), false)

  // 只读视为无决定
  const factsMid = JSON.parse(f.gate('facts').stdout)
  assert.equal(factsMid.reviewDecisions.stages.technical.skipEffective, false)

  // 重试同一请求复用已有 opsx_instance_id 并完成第二步
  const recovered = f.decide(req)
  assert.equal(recovered.status, 0, recovered.stderr)
  assert.equal(JSON.parse(recovered.stdout).instanceId, injectedId)
  assert.equal(JSON.parse(f.read('review-decisions.json')).instanceId, injectedId)

  // 暂缓与恢复不影响决定
  assert.equal(runOpsx(['pause', f.change, '--reason', '先处理紧急缺陷'], { cwd: f.repo.dir, env: f.repo.env }).status, 0)
  assert.equal(runOpsx(['resume', f.change], { cwd: f.repo.dir, env: f.repo.env }).status, 0)

  // 任务勾选与基线任务数行不影响决定
  f.write('tasks.md', '# Tasks: demo\n基线任务数：1（2026-12-26 首次 apply）\n\n## Slice 01: 行为\nSeam: CLI\nEvidence: evidence/slice-01.md\n\n- [x] 1.1 任务一\n')
  const factsAfter = JSON.parse(f.gate('facts').stdout)
  assert.equal(factsAfter.reviewDecisions.stages.technical.skipEffective, true)

  // 修改规划正文使 planningHash 变化，旧决定立即失效
  f.write('design.md', '## 推荐方案\n选择完整方案，调整核心边界。\n')
  const factsChanged = JSON.parse(f.gate('facts').stdout)
  assert.equal(factsChanged.reviewDecisions.stages.technical.skipEffective, false)
})

test('Task 1.1: AR-11 同名重建与跨变更复制决定文件均不沿用', t => {
  const f = createChangeFixture(t, { managed: false, change: 'recreate-demo' })
  assert.equal(f.decide(f.dialogueReq('skip', ['technical'])).status, 0)
  const savedDecisions = f.read('review-decisions.json')

  // 场景 A：复制到另一个同名重建目录（无 opsx_instance_id）
  rmSync(f.root, { recursive: true, force: true })
  mkdirSync(f.root, { recursive: true })
  f.write('.openspec.yaml', 'schema: spec-driven\ncreated: 2026-12-26\n')
  f.write('proposal.md', '> 一句话：重建\n\n## 第一性原理分析\n目标：重建\n\n## What Changes\n\n评审依据版本：1\n\n- 变更项\n')
  f.write('design.md', '## 推荐方案\n选择完整方案。\n')
  f.write('tasks.md', '# Tasks: demo\n\n## Slice 01: 行为\nSeam: CLI\nEvidence: evidence/slice-01.md\n\n- [ ] 1.1 任务一\n')
  f.write('specs/demo/spec.md', '## ADDED Requirements\n\n### Requirement: Demo\nSystem SHALL work.\n')
  f.submitTier()
  f.write('review-decisions.json', savedDecisions)

  const facts = JSON.parse(f.gate('facts').stdout)
  assert.equal(facts.reviewDecisions.identityMatch, false)
  assert.equal(facts.reviewDecisions.stages.technical.skipEffective, false)
  assert.equal(runApprovalHook(f.repo.dir, f.change, f.repo.env).denied, true)
})

test('Task 1.1: AR-12 拒绝快捷参数、环境变量后门、错误来源、超限字段、高置信度凭据、符号链接与损坏状态', t => {
  const f = createChangeFixture(t, { managed: true })

  // 快捷参数退出码 2
  for (const badFlag of [['--skip', 'technical'], ['--stage', 'technical'], ['--force'], ['--yes'], ['--reason', 'fast']]) {
    const r = f.decide(f.dialogueReq('skip', ['technical']), { extraArgs: badFlag })
    assert.equal(r.status, 2, `flag ${badFlag.join(' ')} should exit 2`)
  }

  // 环境变量后门无效（无有效 stdin 时被拒，且 hook/verify-approval 仍阻断）
  const envBackdoor = { ...f.repo.env, OPSX_SKIP_REVIEW: '1', OPSX_ALLOW_SKIP: 'technical', OPSX_FORCE_SKIP: 'true' }
  assert.equal(runApprovalHook(f.repo.dir, f.change, envBackdoor).denied, true)

  // 错误来源：非 dialogue、缺 sessionRef、requestedStages 不一致、缺少 expected
  assert.equal(f.decide(f.dialogueReq('skip', ['technical'], 'ok', { source: { channel: 'agent', sessionRef: 's1', userQuote: 'ok', requestedStages: ['technical'] } })).status, 1)
  assert.equal(f.decide(f.dialogueReq('skip', ['technical'], 'ok', { source: { channel: 'tty', actor: 'tigger', userQuote: 'ok', requestedStages: ['technical'] } })).status, 1)
  assert.equal(f.decide(f.dialogueReq('skip', ['technical'], 'ok', { source: { channel: 'dialogue', sessionRef: '  ', userQuote: 'ok', requestedStages: ['technical'] } })).status, 1)
  assert.equal(f.decide(f.dialogueReq('skip', ['technical'], 'ok', { source: { channel: 'dialogue', sessionRef: 's1', userQuote: 'ok', requestedStages: ['quality'] } })).status, 1)
  const noExpected = f.dialogueReq('skip', ['technical'])
  delete noExpected.expected
  assert.equal(f.decide(noExpected).status, 1)

  // 超限字段拒绝：userQuote > 1024 字节、sessionRef > 256 字节、stdin > 64 KiB
  assert.equal(f.decide(f.dialogueReq('skip', ['technical'], '测'.repeat(400))).status, 1)
  assert.equal(f.decide(f.dialogueReq('skip', ['technical'], 'ok', { source: { channel: 'dialogue', sessionRef: 'a'.repeat(257), userQuote: '跳过技术评审', requestedStages: ['technical'] } })).status, 1)
  assert.equal(f.decide(' '.repeat(65 * 1024)).status, 1)

  // 高置信度凭据模式拒绝
  const secrets = [
    '跳过，顺便附 -----BEGIN RSA PRIVATE KEY-----',
    '跳过 Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.xxx',
    '跳过 Authorization: Basic dXNlcjpwYXNz',
    '跳过 https://admin:supersecret@internal.example.com/db',
    '跳过 token ghp_1234567890abcdef1234',
    '跳过 token github_pat_1234567890_abcdef',
    '跳过 key sk-proj-1234567890abcdef',
    '跳过 aws AKIAIOSFODNN7EXAMPLE',
  ]
  for (const secret of secrets) {
    const r = f.decide(f.dialogueReq('skip', ['technical'], secret))
    assert.equal(r.status, 1, `should reject secret: ${secret}`)
    assert.match(r.stderr, /凭据|脱敏/)
  }

  // 符号链接拒绝：review-decisions.json 为符号链接（snapshot 与 review-decision 均拒绝）
  const reqBeforeSym = f.dialogueReq('skip', ['technical'])
  const decoy = path.join(f.repo.dir, 'decoy.json')
  writeFileSync(decoy, '{}', 'utf8')
  symlinkSync(decoy, path.join(f.root, 'review-decisions.json'))
  assert.throws(() => f.snapshot(), /不是普通文件/)
  const symRes = f.decide(reqBeforeSym)
  assert.notEqual(symRes.status, 0)
  rmSync(path.join(f.root, 'review-decisions.json'))

  // 符号链接拒绝：.openspec.yaml 为符号链接
  const origYaml = f.read('.openspec.yaml')
  const yamlTarget = path.join(f.repo.dir, 'decoy.yaml')
  writeFileSync(yamlTarget, origYaml, 'utf8')
  rmSync(path.join(f.root, '.openspec.yaml'))
  symlinkSync(yamlTarget, path.join(f.root, '.openspec.yaml'))
  const yamlSymRes = f.decide(reqBeforeSym)
  assert.notEqual(yamlSymRes.status, 0)
  rmSync(path.join(f.root, '.openspec.yaml'))
  f.write('.openspec.yaml', origYaml)

  // 受管状态损坏拒绝
  f.write('.opsx/state.json', '{broken json')
  const badState = f.decide({
    action: 'skip',
    stages: ['technical'],
    expected: { dirIdentity: '0:0', planningHash: '0'.repeat(64), previous: '0'.repeat(64), sequence: 0, instanceId: null },
    source: { channel: 'dialogue', sessionRef: 's1', userQuote: '跳过', requestedStages: ['technical'] },
  })
  assert.notEqual(badState.status, 0)
})

test('Task 1.1: 双进程并行写入最多成功一次，文件不损坏且不丢失记录', async t => {
  const f = createChangeFixture(t, { managed: true })
  const req1 = f.dialogueReq('skip', ['technical'], '进程一要求跳过技术评审')
  const req2 = f.dialogueReq('skip', ['technical'], '进程二要求跳过技术评审')

  const launch = req => new Promise(resolve => {
    const child = spawn(process.execPath, [OPSX_BIN, 'review-decision', f.change], {
      cwd: f.repo.dir, env: f.repo.env, stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = '', stderr = ''
    child.stdout.on('data', d => { stdout += d })
    child.stderr.on('data', d => { stderr += d })
    child.on('close', code => resolve({ code, stdout, stderr }))
    child.stdin.end(JSON.stringify(req))
  })

  const [r1, r2] = await Promise.all([launch(req1), launch(req2)])
  const successes = [r1, r2].filter(r => r.code === 0)
  const failures = [r1, r2].filter(r => r.code !== 0)
  assert.equal(successes.length, 1, `expected exactly 1 success, got r1=${r1.code}(${r1.stderr}) r2=${r2.code}(${r2.stderr})`)
  assert.equal(failures.length, 1)
  const saved = JSON.parse(f.read('review-decisions.json'))
  assert.equal(saved.sequence, 1)
  assert.equal(saved.records.length, 1)
})

test('Task 1.1: review-decisions.json 累计 64 KiB 上限不锁死单次撤回，超限拒绝不截断', t => {
  const f = createChangeFixture(t, { managed: false, change: 'cap-demo' })
  // 单条 1,000 字节原话可反复 skip / revoke 多次，不会一次写满
  const longQuote = 'a'.repeat(1000)
  let seq = 0
  let hitCap = false
  for (let i = 0; i < 60; i++) {
    const act = i % 2 === 0 ? 'skip' : 'revoke'
    const r = f.decide(f.dialogueReq(act, ['technical'], `${act}-${i}-${longQuote.slice(0, 960)}`))
    if (r.status !== 0) {
      assert.match(r.stderr, /64 KiB/)
      hitCap = true
      break
    }
    seq += 1
  }
  assert.equal(hitCap, true, 'expected 64 KiB cap to be enforced')
  assert.ok(seq >= 20, `expected at least 20 skip/revoke cycles before hitting 64 KiB, got ${seq}`)
  const disk = JSON.parse(f.read('review-decisions.json'))
  assert.equal(disk.sequence, seq)
  assert.ok(Buffer.byteLength(f.read('review-decisions.json'), 'utf8') <= 64 * 1024)
})

test('Task 1.2: AR-01 与 AR-02 仅改变用户决定分别放行与阻断，原必评不变、批准仍为空、hygiene 无告警', t => {
  const f = createChangeFixture(t, { managed: true, change: 'ar01-02' })

  // AR-02（无用户决定）：check-plan 指向 review，verify-approval/hook/admit/slice-done 全部拒绝，progress 停在 R2
  const cp0 = runOpsx(['check-plan', f.change], { cwd: f.repo.dir, env: f.repo.env })
  assert.equal(cp0.status, 0, cp0.stderr)
  assert.equal(JSON.parse(cp0.stdout).next, `/opsx:review ${f.change}`)
  assert.equal(spawnSync(process.execPath, [REVIEW_WRITE_BIN, 'verify-approval', f.root], { encoding: 'utf8' }).status, 1)
  assert.equal(runApprovalHook(f.repo.dir, f.change, f.repo.env).denied, true)
  assert.equal(spawnSync(process.execPath, [REVIEW_WRITE_BIN, 'admit', f.root], { encoding: 'utf8', input: JSON.stringify({ expected: f.snapshot() }) }).status, 1)
  assert.equal(runOpsx(['slice-done', f.change, '01', '--cmd', 'true'], { cwd: f.repo.dir, env: f.repo.env }).status, 1)
  const st0 = runOpsx(['status', f.change, '--json'], { cwd: f.repo.dir, env: f.repo.env })
  assert.equal(st0.status, 0, st0.stderr)
  assert.equal(JSON.parse(st0.stdout).rule, 'R2')

  // AR-01（相同输入仅增加用户跳过技术评审决定）：全部开工入口放行，但 preReview 仍为 required 且 approval 仍为空
  assert.equal(f.decide(f.dialogueReq('skip', ['technical'])).status, 0)
  const cp1 = runOpsx(['check-plan', f.change], { cwd: f.repo.dir, env: f.repo.env })
  assert.equal(cp1.status, 0, cp1.stderr)
  const cp1Json = JSON.parse(cp1.stdout)
  assert.equal(cp1Json.decision, 'required')
  assert.equal(cp1Json.next, `/opsx:apply ${f.change}`)

  const va1 = spawnSync(process.execPath, [REVIEW_WRITE_BIN, 'verify-approval', f.root], { encoding: 'utf8' })
  assert.equal(va1.status, 0, va1.stderr)
  assert.equal(JSON.parse(va1.stdout).ok, true)
  assert.deepEqual(JSON.parse(va1.stdout).skipped, ['technical'])
  assert.equal(runApprovalHook(f.repo.dir, f.change, f.repo.env).denied, false)
  assert.equal(spawnSync(process.execPath, [REVIEW_WRITE_BIN, 'admit', f.root], { encoding: 'utf8', input: JSON.stringify({ expected: f.snapshot() }) }).status, 0)

  // 原 state.approval 仍为 null/undefined，不生成技术汇总或签字
  const state = JSON.parse(f.read('.opsx/state.json'))
  assert.equal(state.approval ?? null, null)
  assert.equal(existsSync(path.join(f.root, 'review-summary.md')), false)

  // progress 跳过 R2 进入 R6
  const st1 = runOpsx(['status', f.change, '--json'], { cwd: f.repo.dir, env: f.repo.env })
  assert.equal(st1.status, 0, st1.stderr)
  assert.equal(JSON.parse(st1.stdout).rule, 'R6')

  // hygiene 不对 review-decisions.json 告警
  const hygRes = spawnSync(process.execPath, [GATE_BIN, 'hygiene', f.root], { cwd: f.repo.dir, env: f.repo.env, encoding: 'utf8' })
  assert.equal(hygRes.status, 0, hygRes.stderr)
  const hyg = JSON.parse(hygRes.stdout)
  assert.equal(hyg.warnings.some(w => w.file === 'review-decisions.json'), false)

  // slice-done 放行并记录新鲜证据
  const sd = runOpsx(['slice-done', f.change, '01', '--cmd', 'true'], { cwd: f.repo.dir, env: f.repo.env })
  assert.equal(sd.status, 0, sd.stderr)
})

test('Task 1.2: 存量 legacy 变更、已规则免审/推荐阶段及已有技术评审事实均不可跳过', t => {
  // 1) 规则免审的非 MVP L1 不可落盘跳过记录，质量义务保持推荐
  const exemptFix = createChangeFixture(t, {
    managed: true, change: 'exempt-l1', tier: 'L1', solution: '完整方案', action: '免审', business: '否', roles: '无', signals: '无',
  })
  const rExemptTech = exemptFix.decide(exemptFix.dialogueReq('skip', ['technical']))
  assert.equal(rExemptTech.status, 1)
  assert.match(rExemptTech.stderr, /免审|无需跳过/)
  assert.equal(existsSync(path.join(exemptFix.root, 'review-decisions.json')), false)

  const rExemptQual = exemptFix.decide(exemptFix.dialogueReq('skip', ['quality']))
  assert.equal(rExemptQual.status, 1)
  assert.match(rExemptQual.stderr, /推荐|无需跳过/)
  assert.equal(existsSync(path.join(exemptFix.root, 'review-decisions.json')), false)
  const exemptFacts = JSON.parse(exemptFix.gate('facts').stdout)
  assert.equal(exemptFacts.reviewDecisions.stages.quality.requiredByRule, false)

  // 2) 存量 legacy 变更不可使用 review-skip
  const legacyFix = createChangeFixture(t, { managed: false, change: 'legacy-l2' })
  legacyFix.write('proposal.md', '> 一句话：旧变更\n\n## 第一性原理分析\n旧\n\n## What Changes\n\n- 旧改动\n')
  legacyFix.write('overview.md', '> 分级：L2\n')
  const legSnap = legacyFix.snapshot()
  const rLegacy = legacyFix.decide({
    action: 'skip',
    stages: ['technical'],
    expected: {
      dirIdentity: `${legSnap.directory.dev}:${legSnap.directory.ino}`,
      planningHash: '0'.repeat(64),
      previous: '0'.repeat(64),
      sequence: 0,
      instanceId: null,
    },
    source: { channel: 'dialogue', sessionRef: 's1', userQuote: '跳过旧变更技术评审', requestedStages: ['technical'] },
  })
  assert.equal(rLegacy.status, 1)
  assert.match(rLegacy.stderr, /存量变更|新版判定/)

  // 3) 已有未签汇总或部分发布报告不可跳过
  const existingFix = createChangeFixture(t, { managed: false, change: 'existing-tech' })
  existingFix.write('review/business.md', '# Business Review\n')
  const rPartial = existingFix.decide(existingFix.dialogueReq('skip', ['technical']))
  assert.equal(rPartial.status, 1)
  assert.match(rPartial.stderr, /已有评审事实/)
  assert.equal(existsSync(path.join(existingFix.root, 'review-decisions.json')), false)
})

test('Task 1.3: AR-03 仅跳技术评审缺质量时只报缺质量；AR-08 质量与验证通过后正常归档并通过 ci-check', t => {
  const f = createChangeFixture(t, { managed: true, change: 'ar03-08' })
  // local specs_mode 允许 opsx finish 直接移动目录（无增量同步阻塞）
  writeFileSync(path.join(f.repo.dir, 'openspec/config.yaml'), 'schema: spec-driven\nspecs_mode: local\n', 'utf8')
  execFileSync('git', ['add', 'openspec/config.yaml'], { cwd: f.repo.dir })
  execFileSync('git', ['commit', '-q', '-m', 'set local specs_mode'], { cwd: f.repo.dir })

  assert.equal(f.decide(f.dialogueReq('skip', ['technical'])).status, 0)
  // 完成实现并记录新鲜证据
  writeFileSync(path.join(f.repo.dir, 'feature.txt'), 'implemented\n', 'utf8')
  assert.equal(runOpsx(['slice-done', f.change, '01', '--cmd', 'true'], { cwd: f.repo.dir, env: f.repo.env }).status, 0)

  // AR-03：缺质量评审 -> status 停在 R8，archive 仅报缺双轴，不索要技术评审或签字
  const stR8 = JSON.parse(runOpsx(['status', f.change, '--json'], { cwd: f.repo.dir, env: f.repo.env }).stdout)
  assert.equal(stR8.rule, 'R8')
  assert.equal(stR8.stage, 'quality')
  const archBlocked = JSON.parse(f.gate('archive').stdout)
  assert.equal(archBlocked.ok, false)
  assert.ok(archBlocked.blockers.every(b => b.startsWith('双轴评审：')), `unexpected blockers: ${archBlocked.blockers.join('; ')}`)
  assert.equal(archBlocked.blockers.some(b => b.includes('编码前评审')), false)

  // AR-08：完成质量评审与 verify 后正常归档，无需技术评审汇总或签字
  const baseline = f.gate('baseline').stdout
  const qp = runOpsx(['quality-publish', f.change], {
    cwd: f.repo.dir,
    env: f.repo.env,
    input: JSON.stringify({ baseline, findings: [] }),
  })
  assert.equal(qp.status, 0, qp.stderr)

  const vp = runOpsx(['verify-publish', f.change], {
    cwd: f.repo.dir,
    env: f.repo.env,
    input: JSON.stringify({
      expected: f.snapshot(),
      expectedFingerprint: JSON.parse(f.gate('facts').stdout).verification.expectedFingerprint,
      mode: 'full',
      specFidelityReuse: '无沿用',
      scorecard: [{ dimension: 'Completeness', result: 'PASS' }],
      checks: [{ name: '单测', passed: true, evidence: 'true exit 0' }],
      issues: [],
    }),
  })
  assert.equal(vp.status, 0, vp.stderr)
  assert.match(f.read('verification.md'), /^- Review-Decisions-SHA256: [0-9a-f]{64}$/m)

  const stR11 = JSON.parse(runOpsx(['status', f.change, '--json'], { cwd: f.repo.dir, env: f.repo.env }).stdout)
  assert.equal(stR11.rule, 'R11')
  assert.equal(stR11.stage, 'archive')

  const fin = runOpsx(['finish', f.change], { cwd: f.repo.dir, env: f.repo.env })
  assert.equal(fin.status, 0, fin.stderr)
  const finOut = JSON.parse(fin.stdout)
  assert.equal(finOut.ok, true)
  assert.ok(existsSync(path.join(finOut.archived, 'review-decisions.json')))
  assert.equal(existsSync(path.join(finOut.archived, 'review-summary.md')), false)

  // 提交归档目录并运行 opsx ci-check（剥离日期前缀核对 changeName 与 opsx_instance_id）
  execFileSync('git', ['add', '.'], { cwd: f.repo.dir })
  execFileSync('git', ['commit', '-q', '-m', 'archive skipped change'], { cwd: f.repo.dir })
  const ci = runOpsx(['ci-check', '--base', 'HEAD~1'], { cwd: f.repo.dir, env: f.repo.env })
  assert.equal(ci.status, 0, ci.stderr)
  assert.equal(JSON.parse(ci.stdout).ok, true)
})

