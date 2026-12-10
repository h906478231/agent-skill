/**
 * opsx 统一 CLI 端到端集成与单元测试（Seam: node skills/openspec-technical-review/scripts/opsx.mjs <subcommand>）。
 * 在临时 Git 仓库中通过真实进程调用验证各子命令退出码、状态文件、门禁阻断与故障恢复行为。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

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

function runOpsx(args, { cwd, env, input } = {}) {
  return spawnSync(process.execPath, [OPSX_BIN, ...args], {
    cwd,
    env: env ?? { ...process.env, OPENSPEC_TELEMETRY: '0' },
    input,
    encoding: 'utf8',
  })
}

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
