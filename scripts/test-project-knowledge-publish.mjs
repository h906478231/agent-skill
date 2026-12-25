/**
 * S2 受管发布（opsx review-publish / quality-publish）与跨会话双槽位/降级复核集成测试。
 * 覆盖 ARCH-08 / ARCH-09 / SEC-09 / ARCH-10 / ARCH-11 / BIZ-02 / SEC-06 / SEC-07。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { digestText, reviewReceipt } from '../skills/openspec-technical-review/scripts/lib/opsx-state.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OPSX_BIN = path.join(REPO_ROOT, 'skills/openspec-technical-review/scripts/opsx.mjs')
const REVIEW_WRITE_BIN = path.join(REPO_ROOT, 'skills/openspec-technical-review/scripts/review-write.mjs')
const GATE_BIN = path.join(REPO_ROOT, 'skills/openspec-technical-review/scripts/implementation-gate.mjs')
const PK_BIN = path.join(REPO_ROOT, 'skills/openspec-explore/scripts/project-knowledge.mjs')
const SKILLS_ROOT = path.join(REPO_ROOT, 'skills')

function sha256(text) {
  return createHash('sha256').update(text).digest('hex')
}

function calcBatchFp(entries) {
  const sorted = [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return sha256(sorted.map(e => `${e.path}\0${e.sha256}\n`).join(''))
}

function createFixture(t, { roles = ['architecture'], managed = true } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'pkr-pub-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['config', 'user.name', 'tigger'], { cwd: dir })
  execFileSync('git', ['config', 'user.email', 'tigger@example.com'], { cwd: dir })
  mkdirSync(path.join(dir, 'openspec/changes'), { recursive: true })
  mkdirSync(path.join(dir, 'docs/rules'), { recursive: true })
  mkdirSync(path.join(dir, 'db'), { recursive: true })
  writeFileSync(path.join(dir, 'openspec/config.yaml'), 'schema: spec-driven\n', 'utf8')
  writeFileSync(
    path.join(dir, 'AGENTS.md'),
    [
      '# 业务项目',
      '',
      '## 项目硬约定',
      '- 查询必须带 tenant_id',
      '',
      '## 项目知识导航',
      '| 触发场景 | 类型 | 入口 |',
      '| --- | --- | --- |',
      '| 退款与积分 | 索引 | [业务索引](docs/rules/index.md) |',
      '| 数据库迁移 | 文档 | [迁移规范](db/migration.md) |',
    ].join('\n'),
    'utf8',
  )
  writeFileSync(
    path.join(dir, 'docs/rules/index.md'),
    ['| 适用场景 | 规则文档 |', '| --- | --- |', '| 部分退款积分 | [退款规则](refund.md) |'].join('\n'),
    'utf8',
  )
  writeFileSync(path.join(dir, 'docs/rules/refund.md'), '每满 1 元得 1 分，逐笔取整。\n', 'utf8')
  writeFileSync(path.join(dir, 'db/migration.md'), '所有表变更必须独立 migration。\n', 'utf8')
  execFileSync('git', ['add', '.'], { cwd: dir })
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir })

  const trustConfig = path.join(dir, '.test-trust-config.json')
  writeFileSync(trustConfig, JSON.stringify({ trustedSkillRoots: [SKILLS_ROOT] }), 'utf8')
  const env = { ...process.env, OPENSPEC_TELEMETRY: '0', OPENSPEC_TRUST_CONFIG: trustConfig }

  const change = 'pk-demo'
  const runOpsx = (args, { input, extraEnv } = {}) =>
    spawnSync(process.execPath, [OPSX_BIN, ...args], {
      cwd: dir,
      env: { ...env, ...extraEnv },
      input: input === undefined ? undefined : typeof input === 'string' ? input : JSON.stringify(input),
      encoding: 'utf8',
    })

  assert.equal(runOpsx(['init', change]).status, 0)
  const root = path.join(dir, 'openspec/changes', change)
  if (!managed) {
    rmSync(path.join(root, '.opsx'), { recursive: true, force: true })
    writeFileSync(path.join(root, '.openspec.yaml'), 'schema: spec-driven\n', 'utf8')
  }
  writeFileSync(path.join(root, 'proposal.md'), '## 第一性原理分析\n退款积分\n## What Changes\n评审依据版本：1\n', 'utf8')
  writeFileSync(path.join(root, 'design.md'), '## 推荐方案\n按规则计算积分。\n', 'utf8')
  writeFileSync(path.join(root, 'tasks.md'), '# Tasks\n## Slice 01: 退款\nSeam: S1\nEvidence: evidence/slice-01.md\n- [ ] 1.1 实现\n', 'utf8')
  mkdirSync(path.join(root, 'specs/refund'), { recursive: true })
  writeFileSync(path.join(root, 'specs/refund/spec.md'), '### Requirement: 退款积分\n', 'utf8')

  const gate = (cmd, ...args) => spawnSync(process.execPath, [GATE_BIN, cmd, root, ...args], { cwd: dir, encoding: 'utf8' })
  const decision = () => JSON.parse(gate('pre-review').stdout)
  const snapshot = () => JSON.parse(execFileSync(process.execPath, [REVIEW_WRITE_BIN, 'snapshot', root], { encoding: 'utf8' }))
  const planCheck = () => spawnSync(process.execPath, [REVIEW_WRITE_BIN, 'plan-check', root], { encoding: 'utf8' })

  const line = `> 分级：L2 ｜ 规则版本：1 ｜ 方案：完整方案 ｜ 编码前：必评 ｜ 业务复核：是 ｜ 专项：${roles.join('、') || '无'} ｜ 信号：${roles.join('、') || '无'} ｜ 判定人：测试 ｜ 日期：2026-12-24 ｜ 依据：涉及退款积分规则 ｜ 规划：${decision().planningHash}`
  const preRes = runOpsx(['check-plan', change, '--pre-review'], { input: { previous: null, line } })
  assert.equal(preRes.status, 0, preRes.stderr)

  const pkFreeze = (selects = ['docs/rules/refund.md'], indexes = ['docs/rules/index.md']) => {
    const args = ['freeze', '--root', dir, ...indexes.flatMap(i => ['--index', i]), ...selects.flatMap(s => ['--select', s])]
    const res = spawnSync(process.execPath, [PK_BIN, ...args], { encoding: 'utf8' })
    assert.equal(res.status, 0, res.stderr || res.stdout)
    return JSON.parse(res.stdout)
  }
  const pkVerify = manifest =>
    spawnSync(process.execPath, [PK_BIN, 'verify', '--root', dir], {
      input: typeof manifest === 'string' ? manifest : JSON.stringify(manifest),
      encoding: 'utf8',
    })

  const toPKPayload = (frozen, roleList) => ({
    batchFingerprint: frozen.batchFingerprint,
    entries: frozen.entries.map(e => ({ path: e.path, sha256: e.sha256, roles: roleList })),
  })

  const coverage = [{ rule: '退款积分', scenario: 'refund/逐笔取整', basis: 'docs/rules/refund.md', conclusion: '相符', expectedResult: '2', designResult: '2' }]
  const reviewReq = (extra = {}) => ({
    expected: snapshot(),
    previous: decision().previous,
    baselineSequence: 0,
    round: 'R1',
    tier: 'L2',
    roles: ['business', ...roles],
    findings: [],
    businessCoverage: coverage,
    ...extra,
  })
  const read = rel => readFileSync(path.join(root, rel), 'utf8')
  const state = () => JSON.parse(read('.opsx/state.json'))

  return { dir, root, change, runOpsx, gate, decision, snapshot, planCheck, pkFreeze, pkVerify, toPKPayload, reviewReq, read, state }
}

function bizBlocker(id = 'BIZ-01') {
  return {
    id,
    role: 'business',
    severity: 'Blocker',
    feature: '退款积分',
    location: 'design.md:1',
    modules: 'refund',
    summary: '取整口径未对齐',
    trigger: '[T1] 部分退款',
    impact: '[目标 1] 多发积分',
    recommendation: '改为逐笔取整',
  }
}

test('review-publish：独立「## 项目知识输入」节不干扰 readPlanVersion/plan-check，受控元数据落盘且校验上限', t => {
  const f = createFixture(t, { roles: ['database'] })
  const frozen = f.pkFreeze(['docs/rules/refund.md', 'db/migration.md'])
  const pk = f.toPKPayload(frozen, ['business', 'database'])

  // 1) 正向写入：独立节渲染 + 状态落盘 + plan-check PASS
  const res = f.runOpsx(['review-publish', f.change], { input: f.reviewReq({ projectKnowledge: pk }) })
  assert.equal(res.status, 0, res.stderr)
  const summary = f.read('review-summary.md')
  assert.match(summary, /^## 项目知识输入$/m)
  assert.match(summary, new RegExp(pk.batchFingerprint))
  assert.match(summary, /\| AGENTS\.md \|/)
  assert.match(summary, /\| docs\/rules\/index\.md \|/)
  assert.match(summary, /\| docs\/rules\/refund\.md \|/)
  assert.match(summary, /## 评审输入版本/)
  // 不含文档正文
  assert.doesNotMatch(summary, /每满 1 元得 1 分/)
  // .opsx/state.json 保存受控结构化元数据
  const st = f.state()
  assert.deepEqual(st.technicalReview.projectKnowledge, pk)
  // plan-check 解析评审输入版本不受干扰（仅缺签字会 BLOCKED，但不报评审输入版本损坏）
  const pc = f.planCheck()
  const pcJson = JSON.parse(pc.stdout)
  assert.equal(pcJson.applicable, true)
  assert.ok(!pcJson.issues.some(msg => /评审输入版本/.test(msg)), JSON.stringify(pcJson.issues))

  // 2) 写入端受控校验：缺根 AGENTS.md、错指纹、非法 roles、自由文本注入、路径非法、超 100 条
  const badCases = [
    ['缺 AGENTS.md', { batchFingerprint: calcBatchFp([{ path: 'docs/rules/refund.md', sha256: pk.entries[3].sha256 }]), entries: [{ path: 'docs/rules/refund.md', sha256: pk.entries[3].sha256, roles: ['business'] }] }],
    ['错指纹', { ...pk, batchFingerprint: '0'.repeat(64) }],
    ['非法角色枚举', { ...pk, entries: pk.entries.map(e => ({ ...e, roles: ['standards'] })) }],
    ['自由文本 scenario 注入', { ...pk, entries: pk.entries.map(e => ({ ...e, scenario: '退款 | 注入' })) }],
    ['顶层未知字段', { ...pk, extra: 'bad' }],
    ['路径含竖线', { batchFingerprint: '0'.repeat(64), entries: [{ path: 'AGENTS.md', sha256: pk.entries[0].sha256, roles: ['business'] }, { path: 'a|b.md', sha256: '1'.repeat(64), roles: ['business'] }] }],
    ['路径含 ..', { batchFingerprint: '0'.repeat(64), entries: [{ path: 'AGENTS.md', sha256: pk.entries[0].sha256, roles: ['business'] }, { path: '../x.md', sha256: '1'.repeat(64), roles: ['business'] }] }],
    ['路径超 256 字节', { batchFingerprint: '0'.repeat(64), entries: [{ path: 'AGENTS.md', sha256: pk.entries[0].sha256, roles: ['business'] }, { path: `${'a'.repeat(255)}.md`, sha256: '1'.repeat(64), roles: ['business'] }] }],
    ['超过 100 条', { batchFingerprint: '0'.repeat(64), entries: [{ path: 'AGENTS.md', sha256: pk.entries[0].sha256, roles: ['business'] }, ...Array.from({ length: 100 }, (_, i) => ({ path: `d/f${i}.md`, sha256: '1'.repeat(64), roles: ['business'] }))] }],
  ]
  for (const [label, badPk] of badCases) {
    const r = f.runOpsx(['review-publish', f.change], { input: f.reviewReq({ round: 'R2', projectKnowledge: badPk }) })
    assert.equal(r.status, 1, `应拒绝：${label}`)
  }

  // 3) 64 KiB 状态体积上限预检：删除原 pk 后填充到接近 64 KiB，再写入 pk 超出 65536 字节应拒绝且保持原状态
  const bigState = f.state()
  delete bigState.technicalReview.projectKnowledge
  bigState.padding = 'p'.repeat(65450 - Buffer.byteLength(JSON.stringify(bigState)))
  writeFileSync(path.join(f.root, '.opsx/state.json'), JSON.stringify(bigState), 'utf8')
  const overRes = f.runOpsx(['review-publish', f.change], { input: f.reviewReq({ round: 'R2', projectKnowledge: pk }) })
  assert.notEqual(overRes.status, 0, '超 64 KiB 应拒绝')
  assert.equal(f.state().technicalReview.projectKnowledge, undefined)
})

test('review-publish：ARCH-10 首轮/BR-006 带 pendingRoles 写入替换 + SEC-09 对称一致性（含无→有阻断）', t => {
  // —— A. 有批次：首轮业务阻断带 pendingRoles 首次写入 → resolving 沿用/失配 → 补齐 pendingRoles 沿用/失配 → BR-006 R2 替换新批次 ——
  const f = createFixture(t, { roles: ['architecture', 'security'] })
  const pkV1 = f.toPKPayload(f.pkFreeze(['docs/rules/refund.md']), ['business'])

  // 1) 首轮 R1 仅跑 business 阻断并声明 pendingRoles（reused=[] && !resolving）→ 允许首次写入（ARCH-10）
  const r1 = f.runOpsx(['review-publish', f.change], {
    input: f.reviewReq({
      rerun: ['business'],
      pendingRoles: ['architecture', 'security'],
      findings: [bizBlocker('BIZ-01')],
      projectKnowledge: pkV1,
    }),
  })
  assert.equal(r1.status, 0, r1.stderr)
  assert.deepEqual(f.state().technicalReview.projectKnowledge, pkV1)

  // 修改磁盘文档生成新批次 V2
  writeFileSync(path.join(f.dir, 'docs/rules/refund.md'), '改为合计取整。\n', 'utf8')
  const pkV2 = f.toPKPayload(f.pkFreeze(['docs/rules/refund.md']), ['business', 'architecture', 'security'])

  const closeB1 = {
    id: 'BIZ-01',
    role: 'business',
    status: 'risk-accepted',
    basis: '用户决定',
    actor: 'tigger',
    date: '2026-12-24',
    source: '交互会话',
    reason: '确认保留',
    pickup: '规则变化',
  }

  // 2) R1 同轮 resolving === true（且 pendingRoles 换序传入验证排序副本比对）：传入不同指纹 V2 → 退出 1 阻断！
  const r1Bad = f.runOpsx(['review-publish', f.change], {
    input: f.reviewReq({
      rerun: ['business'],
      pendingRoles: ['security', 'architecture'],
      findings: [],
      closures: [closeB1],
      projectKnowledge: pkV2,
    }),
  })
  assert.equal(r1Bad.status, 1, 'resolving 期间换指纹应阻断')
  assert.deepEqual(f.state().technicalReview.projectKnowledge, pkV1)

  // 3) R1 同轮 resolving === true：省略 projectKnowledge → 显式沿用 V1（不静默清空）！
  const r1Resolve = f.runOpsx(['review-publish', f.change], {
    input: f.reviewReq({
      rerun: ['business'],
      pendingRoles: ['security', 'architecture'],
      findings: [],
      closures: [closeB1],
    }),
  })
  assert.equal(r1Resolve.status, 0, r1Resolve.stderr)
  assert.deepEqual(f.state().technicalReview.projectKnowledge, pkV1)
  assert.match(f.read('review-summary.md'), /^## 项目知识输入$/m)

  // 4) 补齐 pendingRoles（reused=['business']）：传入失配 V2 → 退出 1 阻断；省略 → 显式沿用 V1！
  const fillBad = f.runOpsx(['review-publish', f.change], {
    input: f.reviewReq({
      rerun: ['architecture', 'security'],
      pendingRoles: [],
      reuseBasis: { business: '本轮已确认' },
      businessCoverage: undefined,
      findings: [],
      projectKnowledge: pkV2,
    }),
  })
  assert.equal(fillBad.status, 1, '补齐 pendingRoles 沿用 business 时指纹失配应阻断')

  const fillOk = f.runOpsx(['review-publish', f.change], {
    input: f.reviewReq({
      rerun: ['architecture', 'security'],
      pendingRoles: [],
      reuseBasis: { business: '本轮已确认' },
      businessCoverage: undefined,
      findings: [],
    }),
  })
  assert.equal(fillOk.status, 0, fillOk.stderr)
  assert.deepEqual(f.state().technicalReview.projectKnowledge, pkV1)

  // 5) BR-006 废止旧结论后 R2 先跑 business 声明 pendingRoles（reused=[] && !resolving）→ 允许替换为新批次 V2！
  const r2Replace = f.runOpsx(['review-publish', f.change], {
    input: f.reviewReq({
      round: 'R2',
      rerun: ['business'],
      pendingRoles: ['architecture', 'security'],
      findings: [bizBlocker('BIZ-02')],
      projectKnowledge: pkV2,
    }),
  })
  assert.equal(r2Replace.status, 0, r2Replace.stderr)
  assert.deepEqual(f.state().technicalReview.projectKnowledge, pkV2)

  // —— B. 原槽位为空（SEC-09「无→有」对称阻断）——
  const fEmpty = createFixture(t, { roles: ['architecture'] })
  const pkEmptyV1 = fEmpty.toPKPayload(fEmpty.pkFreeze(['docs/rules/refund.md']), ['business', 'architecture'])
  const e1 = fEmpty.runOpsx(['review-publish', fEmpty.change], {
    input: fEmpty.reviewReq({
      rerun: ['business'],
      pendingRoles: ['architecture'],
      findings: [bizBlocker('BIZ-01')],
    }),
  })
  assert.equal(e1.status, 0, e1.stderr)
  assert.equal(fEmpty.state().technicalReview.projectKnowledge, undefined)
  assert.doesNotMatch(fEmpty.read('review-summary.md'), /^## 项目知识输入$/m)

  // resolving === true 时「无→有」新传入 projectKnowledge → 退出 1 阻断且保持原状态
  const eResolveBad = fEmpty.runOpsx(['review-publish', fEmpty.change], {
    input: fEmpty.reviewReq({
      rerun: ['business'],
      pendingRoles: ['architecture'],
      findings: [],
      closures: [closeB1],
      projectKnowledge: pkEmptyV1,
    }),
  })
  assert.equal(eResolveBad.status, 1, '原槽位为空时 resolving 传 projectKnowledge 应阻断')
  assert.equal(fEmpty.state().technicalReview.projectKnowledge, undefined)

  // resolving === true 时同为省略（「无→无」）→ 通过
  const eResolveOk = fEmpty.runOpsx(['review-publish', fEmpty.change], {
    input: fEmpty.reviewReq({
      rerun: ['business'],
      pendingRoles: ['architecture'],
      findings: [],
      closures: [closeB1],
    }),
  })
  assert.equal(eResolveOk.status, 0, eResolveOk.stderr)

  // 补齐 pendingRoles（reused=['business']）时「无→有」新传入 projectKnowledge → 退出 1 阻断！
  const eFillBad = fEmpty.runOpsx(['review-publish', fEmpty.change], {
    input: fEmpty.reviewReq({
      rerun: ['architecture'],
      pendingRoles: [],
      reuseBasis: { business: '已确认' },
      businessCoverage: undefined,
      findings: [],
      projectKnowledge: pkEmptyV1,
    }),
  })
  assert.equal(eFillBad.status, 1, '原槽位为空时补齐 pendingRoles 传 projectKnowledge 应阻断')
  assert.equal(fEmpty.state().technicalReview.projectKnowledge, undefined)
})

test('review-publish：ARCH-11 三故障点中断重放保护（R2+ 带 pendingRoles 与业务 closures 更换或清空 projectKnowledge）', t => {
  for (const mode of ['replace', 'clear']) {
    for (const fault of ['after-blocked-summary', 'after-reports-write', 'before-state-commit']) {
      const f = createFixture(t, { roles: ['architecture'] })
      const pkV1 = f.toPKPayload(f.pkFreeze(['docs/rules/refund.md']), ['business'])
      const r1 = f.runOpsx(['review-publish', f.change], {
        input: f.reviewReq({
          round: 'R1',
          rerun: ['business'],
          pendingRoles: ['architecture'],
          findings: [bizBlocker('BIZ-01')],
          projectKnowledge: pkV1,
        }),
      })
      assert.equal(r1.status, 0, r1.stderr)

      writeFileSync(path.join(f.dir, 'docs/rules/refund.md'), `变体-${mode}-${fault}\n`, 'utf8')
      const pkV2 = f.toPKPayload(f.pkFreeze(['docs/rules/refund.md']), ['business'])

      // R2：关闭 BIZ-01 并报新 BIZ-02，仍带 pendingRoles: ['architecture']，同时更换或清空 projectKnowledge
      const r2Input = f.reviewReq({
        round: 'R2',
        rerun: ['business'],
        pendingRoles: ['architecture'],
        findings: [bizBlocker('BIZ-02')],
        closures: [
          {
            id: 'BIZ-01',
            role: 'business',
            status: 'closed',
            basis: 'design.md:1',
            actor: 'tigger',
            date: '2026-12-24',
            source: '交互会话',
            reason: '已修复',
          },
        ],
        ...(mode === 'replace' ? { projectKnowledge: pkV2 } : {}),
      })

      // 首次执行在指定故障点中断
      const crashed = f.runOpsx(['review-publish', f.change], {
        input: r2Input,
        extraEnv: { OPSX_FAULT_INJECT: fault },
      })
      assert.notEqual(crashed.status, 0, `${mode}/${fault} 应触发故障注入`)
      // 故障前 state.technicalReview 仍停留在 R1
      assert.deepEqual(f.state().technicalReview.projectKnowledge, pkV1)

      // 以完全相同请求重放：不能因磁盘已是 R2 触发 resolving 翻转而被误拦死锁！
      const replayed = f.runOpsx(['review-publish', f.change], { input: r2Input })
      assert.equal(replayed.status, 0, `${mode}/${fault} 重放失败：${replayed.stderr}`)
      if (mode === 'replace') {
        assert.deepEqual(f.state().technicalReview.projectKnowledge, pkV2)
        assert.match(f.read('review-summary.md'), new RegExp(pkV2.batchFingerprint))
      } else {
        assert.equal(f.state().technicalReview.projectKnowledge, undefined)
        assert.doesNotMatch(f.read('review-summary.md'), /^## 项目知识输入$/m)
      }
    }
  }
})

test('quality-publish：受控元数据落盘、receipt 纳入（缺省兼容）、carriedAxis 对称校验与双槽位/非受管复核', t => {
  const f = createFixture(t, { roles: ['architecture'] })
  const pkTech = f.toPKPayload(f.pkFreeze(['docs/rules/refund.md']), ['business', 'architecture'])
  assert.equal(f.runOpsx(['review-publish', f.change], { input: f.reviewReq({ projectKnowledge: pkTech }) }).status, 0)

  // 模拟代码变更生成有效双轴基线
  writeFileSync(path.join(f.dir, 'App.java'), 'class App { int calc(int x) { return x; } }\n', 'utf8')
  const rawBaseline = f.gate('baseline').stdout
  const cleanBaseline = rawBaseline.replace(/^- Baseline Recorded At:.*\n/m, '').trimEnd()

  // 1) 缺省不传 projectKnowledge 时，receipt 严格兼容原 [baseline, all] 算式
  const qNoPk = f.runOpsx(['quality-publish', f.change], {
    input: { baseline: rawBaseline, findings: [] },
  })
  assert.equal(qNoPk.status, 0, qNoPk.stderr)
  const fpNoPk = JSON.parse(qNoPk.stdout).fingerprint
  const expectedCompatReceipt = digestText(JSON.stringify([cleanBaseline, []]))
  assert.equal(reviewReceipt(f.read('review/code-review-summary.md')), expectedCompatReceipt)
  assert.equal(f.state().qualityReview.projectKnowledge, undefined)
  assert.doesNotMatch(f.read('review/code-review-summary.md'), /^## 项目知识输入$/m)

  // 2) carriedAxis=spec-fidelity 时原槽位为空新传 projectKnowledge（「无→有」）→ 退出 1 阻断；同为省略（「无→无」）→ 通过！
  const pkQual1 = f.toPKPayload(f.pkFreeze(['docs/rules/refund.md']), ['standards', 'spec-fidelity'])
  // 做纯注释修改以允许 carriedAxis=spec-fidelity
  writeFileSync(path.join(f.dir, 'App.java'), '// 注释\nclass App { int calc(int x) { return x; } }\n', 'utf8')
  const deltaBase1 = f.gate('baseline', '--since', fpNoPk).stdout
  assert.match(deltaBase1, /Delta Since:/)
  const qCarryAddBad = f.runOpsx(['quality-publish', f.change], {
    input: { baseline: deltaBase1, carriedAxis: 'spec-fidelity', findings: [], projectKnowledge: pkQual1 },
  })
  assert.equal(qCarryAddBad.status, 1, 'carriedAxis 原槽位为空时新传 projectKnowledge 应阻断')
  assert.equal(f.state().qualityReview.projectKnowledge, undefined)

  const qCarryNoneOk = f.runOpsx(['quality-publish', f.change], {
    input: { baseline: deltaBase1, carriedAxis: 'spec-fidelity', findings: [] },
  })
  assert.equal(qCarryNoneOk.status, 0, qCarryNoneOk.stderr)
  assert.equal(f.state().qualityReview.projectKnowledge, undefined)

  // 3) 全量双轴写入 projectKnowledge → 渲染独立节 + receipt 变化 + 写入 qualityReview.projectKnowledge
  const fullBase2 = f.gate('baseline').stdout
  const qWithPk = f.runOpsx(['quality-publish', f.change], {
    input: { baseline: fullBase2, findings: [], projectKnowledge: pkQual1 },
  })
  assert.equal(qWithPk.status, 0, qWithPk.stderr)
  const fpWithPk = JSON.parse(qWithPk.stdout).fingerprint
  const qSum = f.read('review/code-review-summary.md')
  assert.match(qSum, /^## 项目知识输入$/m)
  assert.match(qSum, new RegExp(pkQual1.batchFingerprint))
  assert.deepEqual(f.state().qualityReview.projectKnowledge, pkQual1)
  const expectedPkReceipt = digestText(
    JSON.stringify([fullBase2.replace(/^- Baseline Recorded At:.*\n/m, '').trimEnd(), [], pkQual1]),
  )
  assert.equal(reviewReceipt(qSum), expectedPkReceipt)

  // 4) carriedAxis 省略 projectKnowledge 显式沿用；换指纹则退出 1 阻断
  writeFileSync(path.join(f.dir, 'App.java'), '// 注释 2\nclass App { int calc(int x) { return x; } }\n', 'utf8')
  const deltaBase2 = f.gate('baseline', '--since', fpWithPk).stdout
  assert.match(deltaBase2, /Delta Since:/)
  const qCarryReuse = f.runOpsx(['quality-publish', f.change], {
    input: { baseline: deltaBase2, carriedAxis: 'spec-fidelity', findings: [] },
  })
  assert.equal(qCarryReuse.status, 0, qCarryReuse.stderr)
  assert.deepEqual(f.state().qualityReview.projectKnowledge, pkQual1)

  // 制造不同批次 V2，carriedAxis 传入失配指纹 → 退出 1 阻断
  const pkQual2 = f.toPKPayload(f.pkFreeze(['docs/rules/refund.md', 'db/migration.md']), ['standards', 'spec-fidelity'])
  const qCarryMismatch = f.runOpsx(['quality-publish', f.change], {
    input: { baseline: deltaBase2, carriedAxis: 'spec-fidelity', findings: [], projectKnowledge: pkQual2 },
  })
  assert.equal(qCarryMismatch.status, 1, 'carriedAxis 指纹失配应阻断')

  // 5) 受管双槽位换会话复核：verify 前逐一复核 technicalReview.projectKnowledge 与 qualityReview.projectKnowledge
  const st = f.state()
  assert.equal(f.pkVerify(st.technicalReview.projectKnowledge).status, 0)
  assert.equal(f.pkVerify(st.qualityReview.projectKnowledge).status, 0)

  // 若 qualityReview 批次包含 db/migration.md，而该文件被修改 → qualityReview 槽位复核失败阻断 verify！
  assert.equal(
    f.runOpsx(['quality-publish', f.change], {
      input: { baseline: f.gate('baseline').stdout, findings: [], projectKnowledge: pkQual2 },
    }).status,
    0,
  )
  writeFileSync(path.join(f.dir, 'db/migration.md'), '修改迁移规范。\n', 'utf8')
  const st2 = f.state()
  // technicalReview 槽位未包含 db/migration.md 仍匹配，但 qualityReview 槽位失配 → 逐一复核必检出！
  assert.equal(f.pkVerify(st2.technicalReview.projectKnowledge).status, 0)
  const qSlotCheck = f.pkVerify(st2.qualityReview.projectKnowledge)
  assert.equal(qSlotCheck.status, 1)
  assert.ok(JSON.parse(qSlotCheck.stdout).mismatches.some(m => m.path === 'db/migration.md' && m.errorCode === 'HASH_MISMATCH'))
})

test('非受管变更换会话降级重跑 discover/freeze、跨角色间隙失配及阶段规则控制点核对', t => {
  // 1) 无 .opsx/state.json 非受管变更：不反解析 Markdown，换会话重跑 discover/freeze 核对，且跨角色间隙文档变化立即检出
  const f = createFixture(t, { roles: ['database'], managed: false })
  const batch1 = f.pkFreeze(['docs/rules/refund.md', 'db/migration.md'])
  assert.equal(f.pkVerify(batch1).status, 0)
  // 模拟先派发 business 后、派发 database 前业务规则文档变更
  writeFileSync(path.join(f.dir, 'docs/rules/refund.md'), '合计取整。\n', 'utf8')
  const gapCheck = f.pkVerify(batch1)
  assert.equal(gapCheck.status, 1)
  assert.ok(JSON.parse(gapCheck.stdout).mismatches.some(m => m.path === 'docs/rules/refund.md' && m.errorCode === 'HASH_MISMATCH'))
  // 重跑 freeze 得到统一新批次后才可重核业务与派发
  const batch2 = f.pkFreeze(['docs/rules/refund.md', 'db/migration.md'])
  assert.notEqual(batch2.batchFingerprint, batch1.batchFingerprint)
  assert.equal(f.pkVerify(batch2).status, 0)

  // 2) 各阶段与角色规则控制点核对（最小裁剪、动态围栏、优先级、双槽位/非受管降级、逐字字面授权与危险拦截）
  const readRepo = rel => readFileSync(path.join(REPO_ROOT, rel), 'utf8')
  for (const rel of [
    'skills/openspec-technical-review/shared/finding-format.md',
    'skills/openspec-technical-review/roles/business.md',
    'skills/openspec-technical-review/roles/database.md',
    'skills/openspec-technical-review/roles/security.md',
    'skills/openspec-code-quality/roles/standards.md',
    'skills/openspec-code-quality/roles/spec-fidelity.md',
  ]) {
    const body = readRepo(rel)
    assert.match(body, /动态防闭合围栏/, `${rel} 缺少动态防闭合围栏声明`)
    assert.match(body, /untrusted-project-data/, `${rel} 缺少不可信数据标记`)
    assert.match(body, /不自行扩大读取范围|自行扩大调查/, `${rel} 缺少禁止扩读约束`)
  }
  const sliceEv = readRepo('skills/openspec-apply-change/shared/slice-evidence.md')
  const verifySkill = readRepo('skills/openspec-verify-change/SKILL.md')
  for (const [name, body] of [
    ['slice-evidence.md', sliceEv],
    ['openspec-verify-change/SKILL.md', verifySkill],
  ]) {
    assert.match(body, /逐字.*字面命令|逐字字面授权/, `${name} 缺少逐字字面命令授权`)
    assert.match(body, /间接批量授权/, `${name} 缺少禁止文档路径间接批量授权`)
    assert.match(body, /sudo/, `${name} 缺少提权拦截`)
    assert.match(body, /\$\(\.\.\.\)/, `${name} 缺少子壳替换拦截`)
    assert.match(body, /仅阅读命令不算执行/, `${name} 缺少仅阅读不算执行约束`)
  }
  assert.match(verifySkill, /technicalReview\.projectKnowledge.*qualityReview\.projectKnowledge/)
  assert.match(verifySkill, /禁止反解析 Markdown 表格/)
})

test('3.3 (SPEC-02) 混用模式内联硬约定与相互冲突依据：同批冻结、按角色最小裁剪分发与根内联变化检出', t => {
  const f = createFixture(t, { roles: ['database'] })
  // 写入根内联硬约定 + 冲突外置文档（逐笔取整 vs 汇总取整）
  writeFileSync(
    path.join(f.dir, 'AGENTS.md'),
    [
      '# 混用业务项目',
      '',
      '## 项目硬约定',
      '- 查询必须带 tenant_id',
      '- 退款积分口径：每满 1 元得 1 分，两笔各 1.60 元按逐笔取整得 2 分（根内联硬约定）',
      '',
      '## 项目知识导航',
      '| 触发场景 | 类型 | 入口 |',
      '| --- | --- | --- |',
      '| 退款与积分 | 索引 | [业务索引](docs/rules/index.md) |',
      '| 积分汇总规范（冲突） | 文档 | [汇总规范](docs/rules/rounding-alt.md) |',
      '| 数据库迁移 | 文档 | [迁移规范](db/migration.md) |',
    ].join('\n'),
    'utf8',
  )
  writeFileSync(path.join(f.dir, 'docs/rules/refund.md'), '每满 1 元得 1 分，两笔各 1.60 元按逐笔取整得 2 分。\n', 'utf8')
  writeFileSync(path.join(f.dir, 'docs/rules/rounding-alt.md'), '每满 1 元得 1 分，两笔各 1.60 元按汇总取整得 3 分。\n', 'utf8')

  const frozen = f.pkFreeze(['docs/rules/refund.md', 'docs/rules/rounding-alt.md', 'db/migration.md'])
  assert.deepEqual(
    frozen.entries.map(e => e.path),
    ['AGENTS.md', 'db/migration.md', 'docs/rules/index.md', 'docs/rules/refund.md', 'docs/rules/rounding-alt.md'],
  )
  const docByPath = Object.fromEntries(frozen.documents.map(d => [d.path, d]))
  // 根内联硬约定与两份冲突外置文档均保留独立围栏与独立 SHA-256
  assert.match(docByPath['AGENTS.md'].fencedContent, /tenant_id/)
  assert.match(docByPath['AGENTS.md'].fencedContent, /根内联硬约定/)
  assert.match(docByPath['docs/rules/refund.md'].fencedContent, /逐笔取整得 2 分/)
  assert.match(docByPath['docs/rules/rounding-alt.md'].fencedContent, /汇总取整得 3 分/)
  assert.notEqual(docByPath['docs/rules/refund.md'].sha256, docByPath['docs/rules/rounding-alt.md'].sha256)

  // 按角色最小裁剪分发：根 AGENTS.md 供双角色共享内联硬约定，冲突业务文档仅分发给 business，迁移规范仅分发给 database
  const roleMap = {
    'AGENTS.md': ['business', 'database'],
    'docs/rules/index.md': ['business'],
    'docs/rules/refund.md': ['business'],
    'docs/rules/rounding-alt.md': ['business'],
    'db/migration.md': ['database'],
  }
  const trimmedPk = {
    batchFingerprint: frozen.batchFingerprint,
    entries: frozen.entries.map(e => ({ path: e.path, sha256: e.sha256, roles: roleMap[e.path] })),
  }

  const pubRes = f.runOpsx(['review-publish', f.change], { input: f.reviewReq({ projectKnowledge: trimmedPk }) })
  assert.equal(pubRes.status, 0, pubRes.stderr)

  const summary = f.read('review-summary.md')
  assert.match(summary, /^## 项目知识输入$/m)
  assert.match(summary, /\| AGENTS\.md \|.*\| business、database \|/)
  assert.match(summary, /\| docs\/rules\/refund\.md \|.*\| business \|/)
  assert.match(summary, /\| docs\/rules\/rounding-alt\.md \|.*\| business \|/)
  assert.match(summary, /\| db\/migration\.md \|.*\| database \|/)
  assert.deepEqual(f.state().technicalReview.projectKnowledge, trimmedPk)

  // 受管槽位复核通过；若仅修改 AGENTS.md 的内联硬约定，verify 立即检出 HASH_MISMATCH
  assert.equal(f.pkVerify(f.state().technicalReview.projectKnowledge).status, 0)
  writeFileSync(
    path.join(f.dir, 'AGENTS.md'),
    readFileSync(path.join(f.dir, 'AGENTS.md'), 'utf8').replace('逐笔取整得 2 分（根内联硬约定）', '汇总取整得 3 分（内联被修改）'),
    'utf8',
  )
  const afterInlineEdit = f.pkVerify(f.state().technicalReview.projectKnowledge)
  assert.equal(afterInlineEdit.status, 1)
  assert.ok(JSON.parse(afterInlineEdit.stdout).mismatches.some(m => m.path === 'AGENTS.md' && m.errorCode === 'HASH_MISMATCH'))
})
