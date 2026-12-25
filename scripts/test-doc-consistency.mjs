import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'

/**
 * 规则副本与事实源的一致性测试。
 *
 * 流程文档（workflow/）是面向人的完整汇总，刻意复制了部分规则正文；workflow 脚本也把分级映射写成常量。
 * 此前 finding 字段数、汇总项数、矩阵维度都因「只改了一处」而漂移。这里把带「📌 同步副本」标注的区块
 * 与对应事实源逐项比对，任一侧改动而另一侧没跟上，测试即失败。
 */
const read = rel => readFile(new URL(`../${rel}`, import.meta.url), 'utf8')

test('业务规则：按任务目的限定分析范围，先找偏差来源再选方案', async () => {
  const rules = await read('skills/openspec-explore/shared/first-principles.md')
  assert.match(await read('skills/openspec-explore/SKILL.md'), /任务目的.*first-principles/)
  for (const example of [/共用查询.*直接调用方.*不排查/, /积分.*旧设计.*更正设计/, /退券.*请用户/, /缓存.*时效.*未定/, /存量订单.*生效/, /混合任务.*并集/, /并发.*60.*100/, /禁止发货.*通知/, /满减.*折扣.*顺序/]) {
    assert.match(rules, example)
  }
})

test('业务规则：直接提案、ff 与更新都在分级或写入前双向核对', async () => {
  assert.ok((await read('claude/commands/opsx/ff.md')).includes('openspec-propose/SKILL.md'))
  for (const skill of ['propose', 'update-change']) {
    const entry = await read(`skills/openspec-${skill}/SKILL.md`)
    assert.match(entry, /(?:首次分级前|写入前).*first-principles.md.*双向核对.*免审/)
  }
  const rules = await read('skills/openspec-explore/shared/first-principles.md')
  for (const requirement of [/原文.*决策.*保留行为/, /脱敏.*版本/, /导出.*调用方/, /退款.*等值/, /缓存.*同步任务.*分页/, /最小修复.*失败/, /索引预检/, /传播.*空页/, /权限回归.*不得后移/]) {
    assert.match(rules, requirement)
  }
})

test('业务复核独立核对事实和用户授权，无发现仍交付场景覆盖', async () => {
  const role = await read('skills/openspec-technical-review/roles/business.md')
  for (const rule of ['未参与设计', '固定输入', '导出', '会员降级', '退券', 'businessCoverage', 'expectedResult', 'designResult', 'BIZ-', '缺陷复现']) {
    assert.ok(role.includes(rule), rule)
  }
})

test('场景证据：免审也查回归，优化不能漏行，存量订单检查等值边界', async () => {
  const phase = await read(`${REVIEW_RULES}/phase6-verification.md`)
  for (const terms of [/输入.*预期.*实际结果/, /筛选.*分页.*权限/, /加速.*漏行/, /存量订单.*生效时刻/, /反例.*重复操作.*副作用/,
    /业务复核.*CRITICAL/, /state.planningUpdates/, /checks.*issues/]) assert.match(phase, terms)
  assert.match(await read('skills/openspec-verify-change/SKILL.md'), /免审.*回归.*场景/)
  assert.match(await read('skills/openspec-code-quality/shared/dual-axis-review.md'), /MVP.*L1.*双轴/)
})

const GATE_LEVELS = 'skills/openspec-technical-review/shared/gate-levels.md'
const PROCESS_DOC = 'workflow/OpenSpec-AI-研发流程.md'
const ROLE_KEYS = ['architecture', 'concurrency', 'performance', 'database', 'security']

/**
 * git 边界说明（guard-agent-git-on-artifacts）。
 * 命令与 skill 曾写「产物提交 git」，执行 agent 把这句生命周期说明当作步骤，对被 .gitignore 忽略的
 * openspec/ 执行了 git add -f。下列文件说明变更目录产物的去向时，必须逐字带这句话；改措辞时全部文件一起改。
 */
const GIT_GUARD = '不执行 `git add` 或 `git commit`。项目 `.gitignore` 忽略 `openspec/` 时，不得用 `git add -f` 加入产物。是否提交由用户决定。'
const GIT_GUARD_FILES = [
  'claude/commands/opsx/review.md',
  'claude/commands/opsx/quality.md',
  'claude/commands/opsx/overview.md',
  'claude/commands/opsx/explain.md',
  'claude/commands/opsx/video.md',
  'claude/commands/opsx/recap.md',
  'claude/commands/opsx/archive.md',
  'skills/openspec-code-quality/SKILL.md',
  'skills/openspec-code-quality/shared/dual-axis-review.md',
  'skills/openspec-apply-change/shared/slice-evidence.md',
  // 登记表与验收部署文档的规则文件各有「产物的 git 边界」一节。写字面量：CHANGE_RULES 在下文定义，此处引用会抛出 ReferenceError。
  'skills/openspec-apply-change/shared/post-implementation-changes.md',
  'skills/openspec-apply-change/shared/deployment-document.md',
  'skills/openspec-discussion-sync/SKILL.md',
  'skills/openspec-change-overview/SKILL.md',
  'skills/openspec-change-recap/SKILL.md',
  // archive 第 7 步生成完成清单：git 边界句写在本仓自加的第 7 步内，不修改上游原文。
  'skills/openspec-archive-change/SKILL.md',
  // 事实预调研写入变更根目录的 research.md（add-fact-research D7；move-fact-research-to-research-md D4）。
  'skills/openspec-fact-research/SKILL.md',
  'claude/commands/opsx/research.md',
  // 面向人的流程文档保留「门禁产物提交 git」的策略，同时写明 agent 不执行提交、以项目 .gitignore 为准。
  PROCESS_DOC,
  'workflow/quickstart-guide.md',
]
/**
 * 完成清单的 git 边界（add-change-recap，评审条件 C-03）。recap.mjs check 对没有被 git 忽略的完成清单只告警，
 * 给出建议规则；规则文本必须写明 agent 不修改 .gitignore，避免 agent 按告警把规则写入团队共享的 .gitignore。
 * 只检查下列文件，不修改 GIT_GUARD 常量：其他产物的规则文本没有 .gitignore 告警，不要求这句话。
 */
const GITIGNORE_GUARD = '不修改 `.gitignore`'
const GITIGNORE_GUARD_FILES = [
  'claude/commands/opsx/recap.md',
  'skills/openspec-change-recap/SKILL.md',
  'claude/commands/opsx/archive.md',
  'skills/openspec-archive-change/SKILL.md',
]
/** 扫描范围只含 agent 读取的命令与 skill；workflow/、docs/ 面向人，按策略写「提交 git」是正确内容。 */
const AGENT_READ_DIRS = ['claude/commands', 'skills']
/** 项目级资产（CONTEXT.md、docs/adr/）在 openspec/ 之外，不随变更归档，保留「提交 git」的说明。 */
const PROJECT_ASSET_MARK = '项目级资产'

/** 递归列出 dir（相对仓库根）下的文件，跳过 node_modules；不用 readdir 的 recursive 选项，兼容 Node 16。 */
async function listFiles(dir) {
  const files = []
  for (const entry of await readdir(new URL(`../${dir}/`, import.meta.url), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') files.push(...(await listFiles(rel)))
    } else {
      files.push(rel)
    }
  }
  return files
}

/** 取标题之后第一段以 prefix 开头的连续行（列表或表格）。 */
function firstRun(markdown, heading, prefix) {
  const rest = markdown.split(heading)[1]
  assert.ok(rest, `缺少标题：${heading}`)
  const lines = rest.split('\n')
  const start = lines.findIndex(l => l.startsWith(prefix))
  assert.ok(start >= 0, `${heading} 之后没有以 ${prefix} 开头的行`)
  const end = lines.findIndex((l, i) => i > start && !l.startsWith(prefix))
  return lines.slice(start, end === -1 ? undefined : end).join('\n')
}

/** 取以 firstLine 开头的 ```markdown 代码块正文。 */
function fencedBlock(markdown, firstLine) {
  const match = [...markdown.matchAll(/```markdown\n([\s\S]*?)```/g)].find(m => m[1].startsWith(firstLine))
  assert.ok(match, `缺少以「${firstLine}」开头的 markdown 代码块`)
  return match[1]
}

const REVIEW_RULES = 'skills/openspec-technical-review/shared'
const OPERATING_ASSUMPTIONS = 'skills/openspec-explore/shared/operating-assumptions.md'

test('运行假设：事实源定义三行模板及分级和规模判据', async () => {
  const rules = await read(OPERATING_ASSUMPTIONS)
  const template = fencedBlock(rules, '## 运行假设')
  assert.deepEqual([...template.matchAll(/^- (.+?)：/gm)].map(match => match[1]), ['用户', '威胁模型', '规模上限'])
  assert.match(rules, /L2、L3.*不论方案/)
  assert.match(rules, /L0、L1.*不检查/)
  assert.match(rules, /无数量对象/)
  assert.match(rules, /方案变更/)
  assert.match(await read('CONTEXT.md'), /运行假设）\*\*:\n[^\n]*用户、威胁模型、规模上限/)
})

/** 方向判据表与三行示例的表头：只允许出现在 operating-assumptions.md。 */
const DIRECTION_TABLES = [/^\| 方向 \| 判据 \| 规划档位 \| 重走范围 \|$/m, /^\| 行 \| 收窄 \| 放宽 \|$/m]

test('运行假设修改：事实源按措辞、收窄、放宽确定重走范围，收窄由用户选择并留痕', async () => {
  const rules = await read(OPERATING_ASSUMPTIONS)
  const section = rules.split('## 修改运行假设\n')[1]?.split('\n## ')[0]
  assert.ok(section, '缺少「修改运行假设」一节')
  for (const table of DIRECTION_TABLES) assert.match(section, table)
  for (const direction of ['措辞', '收窄', '放宽']) assert.match(section, new RegExp(`^\\| ${direction} \\|`, 'm'), direction)
  for (const row of ['用户', '威胁模型', '规模上限']) assert.match(section, new RegExp(`^\\| ${row} \\|[^\\n]*\\|[^\\n]*\\|$`, 'm'), row)
  assert.match(section, /^\| 放宽 \|[^\n]*方案变更[^\n]*全部纳入维度/m)
  assert.match(section, /既有收窄又有放宽[^\n]*无法判断[^\n]*按放宽处理/)
  assert.match(section, /收窄[^\n]*用户选择[^\n]*「用户选择：」[^\n]*原值、新值与触发阈值/)
  assert.match(section, /措辞[^\n]*用户选择[^\n]*「用户选择：」/)
  assert.match(section, /「agent 判定：」[^\n]*措辞[^\n]*收窄[^\n]*按放宽处理/)
  assert.match(section, /显示原值、新值与所依据的方向判据行/)
  assert.match(section, /收窄不关闭开放的 finding/)
  assert.match(section, /已有的开放 Blocker 与 Major[^\n]*不因[^\n]*收窄后的假设外[^\n]*改变状态/)
  assert.match(section, /放宽[^\n]*引用该行收窄的 risk accepted[^\n]*改回 `open`/)
  assert.doesNotMatch(rules, /三行任一行修改都按/)
})

test('运行假设修改：第 5 节范围收窄判据包含用户选择的运行假设收窄', async () => {
  const policy = await read(`${REVIEW_RULES}/gate-policy.md`)
  let fence = null
  const headings = []
  for (const line of policy.split('\n')) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (marker && !fence) fence = marker[1]
    else if (marker && marker[1][0] === fence?.[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = null
    else if (!fence && /^## \d+\./.test(line)) headings.push(line)
  }
  assert.equal(fence, null, '门禁规则需要关闭所有代码围栏')
  assert.ok(headings.some(line => line.startsWith('## 5.')) && headings.some(line => line.startsWith('## 6.')))
  const section = policy.split('## 5. 定稿与签字后修改')[1]?.split('\n## 6.')[0]
  assert.ok(section, '缺少第 5 节')
  assert.match(section, /^\| 范围收窄 \|[^\n]*用户选择的运行假设收窄[^\n]*operating-assumptions\.md/m)
})

test('运行假设：无仓库决策文档时，三个角色和模板读取同一份威胁模型', async t => {
  const root = await mkdtemp(join(tmpdir(), 'review-rules-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const shared = `${REVIEW_RULES}/finding-format.md`
  const roles = ['skills/openspec-technical-review/roles/security.md',
    'skills/openspec-code-quality/roles/spec-fidelity.md', 'skills/openspec-code-quality/roles/standards.md']
  for (const file of [shared, ...roles, OPERATING_ASSUMPTIONS, PROCESS_DOC]) {
    const target = join(root, file)
    await mkdir(dirname(target), { recursive: true })
    await copyFile(new URL(`../${file}`, import.meta.url), target)
    const text = await readFile(target, 'utf8')
    assert.doesNotMatch(text, /docs\/adr\/0016/, file)
    if (file === shared) continue
    if (roles.includes(file)) {
      const ref = /^- \*\*威胁模型\*\*：.*?`<SKILL_DIR>\/([^`]+)`「运行假设与威胁模型」/m.exec(text)
      assert.ok(ref, file)
      assert.equal(resolve(dirname(dirname(target)), ref[1]), join(root, shared), file)
    } else {
      const ref = /\[运行假设与威胁模型\]\(([^)]+)#运行假设与威胁模型\)/.exec(text)
      assert.ok(ref, file)
      assert.equal(resolve(dirname(target), ref[1]), join(root, shared), file)
    }
    if (file === OPERATING_ASSUMPTIONS) assert.match(fencedBlock(text, '## 运行假设'), /^- 威胁模型：按技能共享规则$/m)
  }
  // 项目存在含义不同的同名 ADR 时，威胁模型仍只来自已安装的 finding-format.md，不读取项目 ADR。
  await mkdir(join(root, 'docs/adr'), { recursive: true })
  await writeFile(join(root, 'docs/adr/0016-unrelated.md'), '# 项目自定义 ADR-0016\n\n与威胁模型无关。\n')
  const format = await readFile(join(root, shared), 'utf8')
  const section = format.split('## 运行假设与威胁模型\n')[1]?.split('\n## ')[0]
  assert.ok(section, '缺少运行假设与威胁模型一节')
  const mapping = parseLegacyThreatModelMapping(format)
  assert.equal(mapping.ok, true, `finding-format.md 缺少合法的旧字段兼容映射表：${JSON.stringify(mapping)}`)
  assert.match(section, /^- 约束流程内 agent.*出错.*走捷径.*不会有意伪造.*必须报告.*有意伪造默认不计入裁决/m)
  assert.match(section, /^- 外部输入与对外发送的内容按攻击者评审.*外部文本交给流程内 agent 的入口也算外部输入/m)
  assert.match(section, /^- 运行假设明确列出要防有意伪造的检查时，针对这些检查按攻击者评审/m)
})

test('安全评审基线：从项目 config.yaml 的 context 与 CONTEXT.md 读取，不写死 lokra', async () => {
  const role = await read('skills/openspec-technical-review/roles/security.md')
  assert.doesNotMatch(role, /lokra|Sa-Token|LokraEncUtil/i)
  assert.match(role, /基线：先读项目 `openspec\/config\.yaml` 的 `context` 与项目根 `CONTEXT\.md`[^\n]*两处都没有写明时，只按下方审查清单审查，不套用其他项目的基线/)
})

test('质量评审继续使用双轴触发判据、台账与报告格式', async () => {
  const format = await read(`${REVIEW_RULES}/finding-format.md`)
  assert.match(format, /触发方式代码、目标关系前缀、跨轮 Finding 台账和两个当轮附录只适用于技术评审/)
  assert.match(format, /双轴质量评审[^\n]*\[B1\][^\n]*\[B5\][^\n]*双轴台账/)
})

test('重走范围：登记覆盖核对失败时不沿用，并限制范围外 Blocker', async () => {
  const closed = await read(`${REVIEW_RULES}/closed-loop-verification.md`)
  const section = closed.split('## 重走时的评审范围\n')[1]?.split('\n## ')[0]
  assert.ok(section, '缺少重走时的评审范围')
  for (const expected of ['自改-R<n>', '落在 design 的哪一节', '定稿与签字后修改', '原始 SHA-256', '漏登记', '旧正文', '不沿用', '全文评审', '数据损坏', '外部安全越权', '建议']) {
    assert.ok(section.includes(expected), expected)
  }
  assert.match(section, /子 agent[^\n]*不读[^\n]*review-summary\.md/)
  const policy = await read(`${REVIEW_RULES}/gate-policy.md`)
  const verdict = policy.split('## 1. 门禁裁决')[1].split('\n## 2.')[0]
  assert.match(verdict, /Blocker 与 Major[^\n]*按不修的后果/)
  assert.match(verdict, /条件原文[^\n]*修复是否新增机制/)
  assert.match(policy, /^\|[^\n]*放宽运行假设[^\n]*全量重走/m)
})

test('技术评审台账：保留六列、五种状态与完整原发现', async () => {
  const format = await read(`${REVIEW_RULES}/finding-format.md`)
  const ledger = format.split('## Finding 台账\n')[1]?.split('\n## ')[0]
  assert.ok(ledger, '缺少技术评审台账')
  assert.match(ledger, /ID \| 严重级别 \| 首次轮次 \| 状态 \| 处理轮次 \| 处理依据/)
  assert.match(ledger, /Minor[^\n]*不进台账/)
  assert.match(ledger, /Findings[^\n]*只列[^\n]*open/)
  assert.match(ledger, /open[^\n]*closed[^\n]*risk-accepted[^\n]*false-positive[^\n]*deferred/)
  assert.match(ledger, /deferred[^\n]*不计入/)
  const closed = await read(`${REVIEW_RULES}/closed-loop-verification.md`)
  assert.match(closed, /闭环的 Blocker 与 Major[^\n]*台账/)
  assert.match(closed, /完整原发现[^\n]*处理记录/)
})

test('完成清单：技术评审只读取台账中的遗留行', async () => {
  const text = await read('skills/openspec-change-recap/shared/recap-format.md')
  assert.match(text, /技术评审[^\n]*只读[^\n]*Finding 台账/)
  assert.match(text, /open[^\n]*risk-accepted[^\n]*deferred/)
  assert.match(text, /closed[^\n]*范围收窄/)
  assert.match(text, /不读取[^\n]*假设外观察[^\n]*建议[^\n]*没有台账/)
})

test('定稿：处理表有四项，先处理条件再提示签字', async () => {
  const rules = await read(`${REVIEW_RULES}/gate-policy.md`)
  const step = rules.split('### 定稿前处理开放 finding\n')[1]?.split('\n### ')[0]
  assert.ok(step, '缺少定稿前条件处理')
  const table = firstRun(step, '处理方式', '|')
  for (const word of ['修复', 'risk accepted', '误报', '移到后续变更']) assert.ok(table.includes(word), word)
  assert.doesNotMatch(table, /改变技术决策/)
  assert.match(step, /超过 4 条[^\n]*表/)
  assert.match(step, /修复[^\n]*放宽运行假设[^\n]*全量重走/)
  const conditions = rules.split('## 1. 门禁裁决')[1].split('## 2.')[0]
  assert.match(conditions, /待处理[^]*已写入[^]*risk-accepted[^]*false-positive[^]*deferred/)
  assert.match(conditions, /缺来源[^\n]*Blocker/)
})

const TIER_TABLE = '| 规划档位 | 判据 |'

/** 只读取事实源指定小节，不让其他章节中的同名词满足断言。 */

test('apply 按原快照中的汇总格式分流，新版核对失败不转旧版', async () => {
  const gate = await read(`${REVIEW_RULES}/apply-gate-check.md`)
  assert.match(gate, /汇总.*SHA-256.*原快照/)
  assert.match(gate, /代码围栏.*历史小节.*`登记基线序号`.*`0`/)
  assert.match(gate, /无效、重复.*停止.*不按旧版处理/)
  assert.match(gate, /未写 `登记基线序号`.*逐文件.*旧版核对/)
  assert.match(gate, /退出码.*不匹配.*停止.*不转旧版/)
})

test('新版 apply 在采信裁决或显示登记行前比较实际核对的输入摘要', async () => {
  const gate = await read(`${REVIEW_RULES}/apply-gate-check.md`)
  const proof = gate.split('### 新版核对')[1].split('###')[0]
  assert.match(proof, /实际读取.*原始字节/)
  assert.match(proof, /`inputs.summary`.*`reports\["review-summary\.md"\]`/)
  assert.match(proof, /`inputs.planning`.*原快照.*完整路径集合.*摘要/)
  assert.match(proof, /缺失.*不一致.*停止.*不重新取快照.*不转旧版/)
  assert.match(proof, /采信 `PASS` 或显示 `NEED_CONFIRM`.*之前/)
  assert.match(proof, /前后.*哈希.*不得代替/)
})

test('旧版 apply 只在规划及方案变更先后可核实时使用原快照准入', async () => {
  const gate = await read(`${REVIEW_RULES}/apply-gate-check.md`)
  const legacy = gate.split('### 旧版核对')[1]?.split('\n## ')[0]
  assert.ok(legacy, '缺少旧版人工核对规则')
  assert.match(legacy, /原快照.*`planning`/)
  assert.match(legacy, /方案变更.*评审输入之后.*停止/)
  assert.match(legacy, /先后.*无法核实.*即使.*哈希一致.*停止/)
  assert.match(legacy, /实质差异.*停止/)
  assert.match(legacy, /AskUserQuestion/)
  assert.match(legacy, /原快照.*`admit`/)
})

test('规划登记：verify 核对条件原文与收窄范围，错误记 CRITICAL', async () => {
  const text = await read(`${REVIEW_RULES}/phase6-verification.md`)
  assert.ok(text.includes('gate-policy.md` 第 5 节'))
  assert.ok(!text.includes(TIER_TABLE))
  for (const term of ['条件原文', '涉及代码模块', '保留的 design、specs、tasks', 'CRITICAL', '登记序号', '文件:行号']) {
    assert.ok(text.includes(term), `verify 缺少：${term}`)
  }
})

test('规划登记：verify 按条件落点的两种来源核对', async () => {
  const text = await read(`${REVIEW_RULES}/phase6-verification.md`)
  const section = text.split('## 核对签字后规划修改的档位\n')[1]?.split('\n## ')[0]
  assert.ok(section)
  assert.match(section, /汇总条件[^\n]*条件原文/)
  assert.match(section, /在实现中修复[^\n]*用户选择[^\n]*finding[^\n]*任务内容/)
  assert.match(section, /无独立条件编号[^\n]*不因此判为不合规/)
  assert.match(section, /超出用户选择[^\n]*CRITICAL/)
})

test('运行假设修改：verify 核对收窄与措辞登记由用户选择，收窄写阈值且只收窄', async () => {
  const text = await read(`${REVIEW_RULES}/phase6-verification.md`)
  const section = text.split('## 核对签字后规划修改的档位\n')[1]?.split('\n## ')[0]
  assert.ok(section)
  assert.match(section, /范围收窄行或条件落点行修改运行假设[^\n]*「用户选择：」[^\n]*原值、新值与触发阈值[^\n]*只收窄/)
  assert.match(section, /措辞行修改运行假设[^\n]*「用户选择：」[^\n]*含义不变/)
  assert.match(section, /operating-assumptions\.md/)
  for (const table of DIRECTION_TABLES) assert.doesNotMatch(text, table)
})

test('运行假设修改：ADR-0019 取代 grill Q9，两份流程文档只在放宽时全量重审', async () => {
  const adr = await read('docs/adr/0019-operating-assumption-change-by-direction.md')
  assert.match(adr, /^# ADR-0019: /)
  assert.match(adr, /取代[^\n]*grill Q9/)
  assert.ok(adr.includes('任一行修改都全量重审'), 'ADR 缺少被取代的决定原文')
  for (const file of ['workflow/OpenSpec-工作流速览.md', PROCESS_DOC]) {
    const text = await read(file)
    assert.match(text, /放宽运行假设[^\n]*全量重审/, file)
    assert.doesNotMatch(text, /修改运行假设 →|运行假设改变则先全量重审/, file)
  }
})

test('规划登记：统一语言区分定稿轮、签字后规划修改登记与规划档位', async () => {
  const text = await read('CONTEXT.md')
  for (const term of ['定稿轮', '签字后规划修改登记', '规划档位', '修改档位']) {
    const section = text.split(`（${term}）**:`)[1]?.split('\n\n')[0]
    assert.ok(section?.includes('_Avoid_:'), `术语缺少定义或禁用别名：${term}`)
  }
})

test('收敛检查：第 6 节限定触发条件与关闭 Blocker 的前提', async () => {
  const text = await read(`${REVIEW_RULES}/gate-policy.md`)
  const section = text.split('## 6. 收敛检查')[1]
  assert.ok(section)
  assert.ok(section.includes('| 轮次 | 纳入维度数 | 新增 Blocker | 新增 Major | 开放 Blocker |'))
  assert.match(section, /第 3 轮起/)
  assert.match(section, /第 3 轮[^\n]*结果起冻结方案[^\n]*BLOCKED/)
  assert.doesNotMatch(section, /不少于上一轮|继续修复/)
  assert.match(section, /第 3 轮起[^\n]*开放 Major[^\n]*不提供「修复」/)
  assert.match(await read(`${REVIEW_RULES}/closed-loop-verification.md`), /第 3 轮评审结果之后[^\n]*不再[^\n]*维度评审/)
  assert.match(section, /只计本轮的新编号/)
  assert.match(section, /「位置」[^\n]*「涉及代码模块」[^\n]*保留的 design、specs、tasks/)
  assert.ok(section.includes('范围收窄 #<登记序号>，已移除：<位置>'))
})

// mvp-lock-owner-picks-and-estimate D1、D2：原话与保留行为写出处，agent 提议的保留行为由用户勾选才写入锁。

// mvp-lock-owner-picks-and-estimate D3–D5：写码前估算写入 tasks.md，评审版本不受估算行影响，verify 写估算对比。

// fix-v2-mvp-estimates-and-review-locations D1：首次 apply 的对比值与写入值是同一组含累计修改的合计值。
const MVP_LOCK_RULES = 'skills/openspec-explore/shared/mvp-lock.md'
const lockRow = (text, writer) => text.split('\n').find(line => line.startsWith(`| ${writer} |`))

test('MVP 锁：首次 apply 用含累计修改的同一合计值对比上限并写入估算行', async () => {
  const lock = await read(MVP_LOCK_RULES)
  const row = lockRow(lock, 'apply')
  assert.ok(row, `${MVP_LOCK_RULES} 缺少 apply 行`)
  assert.match(row, /全部未勾选任务[^|]*加上累计改动[^|]*合计值/)
  assert.match(row, /对比上限与写入估算行都用这一合计值/)
  const example = lock.split('\n').find(line => line.includes('首次估算示例'))
  assert.ok(example, `${MVP_LOCK_RULES} 缺少非零累计示例`)
  assert.match(example, /已累计改 2 个文件、12 行[^\n]*另外 5 个文件、40 行[^\n]*都用文件 7 个、行数 52 行/)
  const apply = (await read('skills/openspec-apply-change/SKILL.md')).split('\n').find(line => line.includes('**基线任务数'))
  assert.match(apply, /加上累计修改[^\n]*对比上限与写入估算行用同一合计值/)
  assert.ok(apply.includes('mvp-lock.md'))
})

// fix-v2-mvp-estimates-and-review-locations D3、C-ARCH-01：验证取实际值的口径只写在 mvp-lock.md，其他规则文件引用它。
async function ruleFiles(dir) {
  const entries = await readdir(new URL(`../${dir}`, import.meta.url), { withFileTypes: true })
  const nested = await Promise.all(entries.map(entry => entry.isDirectory() ? ruleFiles(`${dir}/${entry.name}`)
    : entry.name.endsWith('.md') ? [`${dir}/${entry.name}`] : []))
  return nested.flat()
}

test('MVP 锁：验证取实际值的统计口径只在 mvp-lock.md 维护', async () => {
  const lock = await read(MVP_LOCK_RULES)
  const row = lockRow(lock, 'verify')
  assert.ok(row, `${MVP_LOCK_RULES} 缺少 verify 行`)
  for (const pattern of [/统计起点/, /变更终点/, /未跟踪/, /测试文件/, /exclude\)openspec/, /统计起点不可读时停止取数，不填零/]) assert.match(row, pattern)
  const files = [...await ruleFiles('skills'), ...await ruleFiles('claude')]
  const mentions = []
  for (const file of files) {
    if (/git diff --numstat|git ls-files --others/.test(await read(file))) mentions.push(file)
  }
  assert.deepEqual(mentions, [MVP_LOCK_RULES])
  const verify = (await read('skills/openspec-verify-change/SKILL.md')).split('\n').find(line => line.includes('MVP 锁估算对比'))
  assert.match(verify, /按 `\.\.\/openspec-explore\/shared\/mvp-lock\.md` 取 `mvpActual`/)
  assert.match(verify, /没有锁时不写该小节/)
  const publication = (await read(`${REVIEW_RULES}/artifact-publication.md`)).split('## 验证')[1].split('\n## ')[0]
  assert.match(publication, /`mvpActual: \{files, lines\}`/)
  assert.match(publication, /只在锁与写码前估算行均存在时提交/)
  assert.match(publication, /没有锁时不写「MVP 锁估算对比」/)
})

test('MVP 锁：用户没有提出也没有勾选保留行为时写「无」', async () => {
  const lock = await read(MVP_LOCK_RULES)
  assert.match(lock, /「保留行为」只写用户提出或勾选的行为[^\n]*用户没有提出也没有勾选时写「无」/)
  assert.match(lock, /agent 不自行修改上限与保留行为，不自行增加保留行为/)
})

test('各入口不再加载已废弃的独立编排 skill', async () => {
  const removedSkill = 'openspec-orchestration'
  const skills = await readdir(new URL('../skills/', import.meta.url))
  assert.ok(!skills.includes(removedSkill))
  const entries = [
    ...(await listFiles('workflow')).filter(f => f.endsWith('.workflow.js')),
    ...(await listFiles('claude/commands/opsx')).filter(f => f.endsWith('.md')),
    ...(await listFiles('claude/agents')).filter(f => f.endsWith('.md')),
    ...(await listFiles('skills')).filter(f => /^skills\/[^/]+\/SKILL\.md$/.test(f)),
  ]
  for (const file of entries) {
    assert.ok(!(await read(file)).includes(removedSkill), `${file} 不应引用已废弃的编排 skill`)
  }
})

test('签字操作说明：流程文档说明签字行从行首写起，取最后一行', async () => {
  const processDoc = await read(PROCESS_DOC)
  const format = processDoc.split('**签字格式**：')[1]?.split('\n---')[0]
  assert.ok(format, `${PROCESS_DOC} 缺少签字格式`)
  for (const word of ['行首', '最后一行']) assert.ok(format.includes(word), `${PROCESS_DOC} 的签字格式缺少：${word}`)
})

test('工作流读取判定且所有专项共享同版规格和最小修复要求', async () => {
  const workflow = await read('skills/openspec-technical-review/technical-review-gate.workflow.js')
  assert.doesNotMatch(workflow, /const LEVEL_ROLES/)
  assert.match(workflow, /args.preReview/)
  for (const role of ROLE_KEYS) {
    assert.ok(workflow.includes(`key: '${role}'`))
    assert.match(await read(`skills/openspec-technical-review/roles/${role}.md`), /同版提案.*增量规格.*最小修复.*代价/)
  }
})

test('分级按行为增量和重要规则选择角色，免审也固定版本，保留双轴要求', async () => {
  const rules = await read(GATE_LEVELS)
  for (const term of ['本次新增或修改的行为', '不算命中', '不自动继承', '取最高等级', '信号映射', '非空客观理由',
    '退券', '分摊余数', '存量订单', '重试', '普通列表', '优惠顺序', '退款文案', '业务复核', '禁止跳过',
    '评审依据版本：1', 'check-plan', '--pre-review', 'previous', 'planningHash', '双轴评审', 'review-summary.md']) assert.ok(rules.includes(term), term)
  const doc = await read(PROCESS_DOC)
  assert.equal(firstRun(doc, '### 分级对照表', '|'), firstRun(rules, '## 统一分级', '|'))
  for (const skill of ['propose', 'update-change']) assert.match(await read(`skills/openspec-${skill}/SKILL.md`), /check-plan.*--pre-review/)
  assert.match(await read('skills/openspec-change-overview/SKILL.md'), /原样.*分级行|分级行.*原样/)
})

test('升级信号：流程文档清单与 gate-levels.md 逐条一致，判定流程图条数一致', async () => {
  const [source, doc] = await Promise.all([read(GATE_LEVELS), read(PROCESS_DOC)])
  const expected = firstRun(source, '## 触发升级的信号', '- ')
  assert.equal(firstRun(doc, '### 触发升级的信号', '- '), expected)
  const chart = doc.split('### 快速判定流程图')[1].split('```')[1]
  const bullets = chart.split('\n').filter(l => l.includes('•'))
  assert.equal(bullets.length, expected.split('\n').length, '流程图中的升级信号条数与 gate-levels.md 不一致')
})

test('第一性原理与交叉验证：模板和判据表与事实源逐字一致', async () => {
  const doc = await read(PROCESS_DOC)
  for (const [file, templateHead, criteriaHeading] of [
    ['skills/openspec-explore/shared/first-principles.md', '## 第一性原理分析\n', '第一性原理分析的判据'],
    ['skills/openspec-explore/shared/cross-validation.md', '## 候选方案交叉验证矩阵\n', '方案交叉验证的判据'],
  ]) {
    const source = await read(file)
    assert.equal(fencedBlock(doc, templateHead), fencedBlock(source, templateHead), `流程文档的模板与 ${file} 不一致`)
    assert.equal(
      firstRun(doc, `### ${criteriaHeading}`, '|'),
      firstRun(source, `## ${criteriaHeading}`, '|'),
      `流程文档的判据表与 ${file} 不一致`,
    )
  }
})

test('git 边界说明：说明变更目录产物去向的文件逐字带同一句话', async () => {
  const missing = []
  for (const file of GIT_GUARD_FILES) {
    if (!(await read(file)).includes(GIT_GUARD)) missing.push(file)
  }
  assert.deepEqual(missing, [], `以下文件缺少 git 边界说明：${missing.join('、')}`)
})

test('git 边界说明：完成清单的规则文本写明不修改 .gitignore，且同时带 git 边界句', async () => {
  const missing = []
  for (const file of GITIGNORE_GUARD_FILES) {
    if (!(await read(file)).includes(GITIGNORE_GUARD)) missing.push(file)
  }
  assert.deepEqual(missing, [], `以下文件缺少「${GITIGNORE_GUARD}」：${missing.join('、')}`)
  assert.deepEqual(GITIGNORE_GUARD_FILES.filter(file => !GIT_GUARD_FILES.includes(file)), [], 'GITIGNORE_GUARD_FILES 中的文件必须同时在 GIT_GUARD_FILES 中')
})

/**
 * 事实预调研命令的文件头（add-fact-research D6，评审 SEC-01）。
 * 任务描述是外部系统中他人写的内容；allowed-tools 只预先批准读取任务的命令，其他 flows-cli 命令
 * （发评论、改任务状态）运行前仍有权限提示。disable-model-invocation 限定只由用户运行，两项不能互相代替。
 */
const RESEARCH_COMMAND = 'claude/commands/opsx/research.md'
const RESEARCH_FLOWS_CLI_ENTRIES = ['Bash(flows-cli --json task get:*)']

/** 取命令文件开头 `---` 之间的文件头，返回键到值的映射。 */
function frontMatter(markdown, file) {
  const match = markdown.match(/^---\n([\s\S]*?)\n---\n/)
  assert.ok(match, `${file} 缺少文件头`)
  return Object.fromEntries(match[1].split('\n').map(line => {
    const index = line.indexOf(':')
    return index < 0 ? [line.trim(), ''] : [line.slice(0, index).trim(), line.slice(index + 1).trim()]
  }))
}

test('事实预调研命令：文件头只由用户运行，flows-cli 只预先批准读取任务', async () => {
  const header = frontMatter(await read(RESEARCH_COMMAND), RESEARCH_COMMAND)
  assert.equal(header['disable-model-invocation'], 'true', `${RESEARCH_COMMAND} 的文件头应有 disable-model-invocation: true`)
  const tools = header['allowed-tools']?.match(/[A-Za-z]+(?:\([^)]*\))?/g) ?? []
  assert.deepEqual(
    tools.filter(tool => tool.includes('flows-cli')),
    RESEARCH_FLOWS_CLI_ENTRIES,
    `${RESEARCH_COMMAND} 的 allowed-tools 中 flows-cli 只能是 ${RESEARCH_FLOWS_CLI_ENTRIES.join('、')}`,
  )
})

test('git 边界说明：命令与 skill 不再要求提交变更目录产物', async () => {
  const hits = []
  for (const dir of AGENT_READ_DIRS) {
    for (const file of (await listFiles(dir)).filter(f => /\.(md|mjs|js)$/.test(f))) {
      const lines = (await read(file)).split('\n')
      lines.forEach((line, i) => {
        if (/提交 ?git/.test(line) && !line.includes(PROJECT_ASSET_MARK)) hits.push(`${file}:${i + 1}`)
      })
    }
  }
  assert.deepEqual(hits, [], `以下位置仍要求提交 git（改为随 openspec archive 归档并加 git 边界说明）：\n${hits.join('\n')}`)
})

/**
 * 实现后修改登记（tier-post-implementation-changes D1）。
 * post-implementation-changes.md 是唯一事实源；门禁脚本按同一组档位与区块标题读取登记表，
 * quality、closed-loop 与流程文档只引用事实源，不再写「门禁外提交先登记任务」的旧规则。
 */
const CHANGE_RULES = 'skills/openspec-apply-change/shared/post-implementation-changes.md'

/** 概述登记要点的 skill、命令副本与流程文档：必须写到登记指纹，同一文件再次修改要新增一行（design D1）。 */

/**
 * classify 的登记判定与 issues 分类（STD-11）。
 * 登记流程读事实源「何时登记」，apply、verify 查 classify 输出时读 slice-evidence.md「命令级校验」，两处各写一遍。
 * 保留两处，由本测试逐句比较登记条件与两类 issues 的整句：只改一处而另一处没跟上时测试失败。
 * 比较范围之外的句子（如事实源的「用登记指纹核对」、slice-evidence.md 的「档位取最高档位」）允许只写在一处。
 */
/** 两处必须逐字相同的文字；第 1 个捕获组是比较的内容，列表项的缩进与「- 」不计入。 */
/** 比较的文字中必须含有的 3 句关键口径，防止两处同时删掉同一句。 */

/** 取二级标题 heading 的小节正文，到下一个二级标题为止。 */
function sectionBody(markdown, heading) {
  const rest = markdown.split(`\n## ${heading}\n`)[1]
  assert.ok(rest, `缺少小节：## ${heading}`)
  return rest.split('\n## ')[0]
}

/**
 * 新增任务内修改的登记豁免（SPEC-12、SPEC-13，design D3）。
 * 豁免只给「只在」新增并已勾选的任务内修改的文件；勾选之后又有修改（如门禁外提交）时照常登记。
 * 事实源登记步骤与重跑前的 3 处判定写同一口径：漏写「只在」，门禁外提交就能借同一文件的新增任务不登记；
 * 漏写「对应不上或拿不准时照常登记」，核对不出归属的修改就会按豁免处理。
 */
/**
 * 取以 prefix 开头的列表项：首行加其后连续的缩进行，到第一个空行或不缩进的行为止。
 * 取值单位是列表项，不是物理行：列表项拆成缩进子项时，必需短语仍在取值区域内（STD-03）。
 */
/** 判断方法的事实源：登记步骤第 6 步。用具名常量取，数组顺序改变时检查对象不变（STD-13）。 */
/**
 * 判断方法只写在登记步骤第 6 步，其他 3 处引用它（SPEC-13、STD-12）。
 * 完整套件刷新证据时会覆盖 `Fingerprint`，勾选时的指纹之后读不到，所以不能以它为 `--from`；改为逐处核对修改内容。
 * 旧方法在 4 处都不得出现：引用方写回旧方法时，测试同样失败。
 * `git diff` 默认输出 3 行上下文，两处修改之间不超过 6 行未修改的行时合成一个 `@@` 区块，「处」没有单位；
 * 第 6 步必须用 `-U0` 并写明每个区块算一处（STD-14）。
 * 引用方不得复制命令：占位符 `修改前指纹的 sha` 只出现在第 6 步的命令中，复制后第 6 步再改写时副本会过期。
 * 不用 `git diff` 作禁止项，原因是 SKILL.md「前置」第 2 步有 `git diff --stat`。
 * 禁止项按整个文件检查：两个引用方的取值区域是所在的列表项，只查区域时，写到相邻行的文字查不出来（STD-01）。
 */

/**
 * 勾选项的阶段边界（tier-post-implementation-changes D6）。
 * task-slicing.md 是排除清单的唯一事实源；写入或修改 tasks 的入口按清单自查，verify 把 taskIssues 记为 CRITICAL。
 * 「发布前三问」增加第 4 问后改名为「发布前四问」，旧名不得残留。
 */
/** verify 的规则文件：除引用排除清单外，还要写 taskIssues 的处理。 */

/**
 * verify 直接核对评审条件（tier-post-implementation-changes D4、D7）。
 * verify 不再先刷新 overview：条件以 review-summary.md 为准，结果写进 verification.md「评审条件」，archive 读取该小节。
 * 条件只需修改规划产物时，可以映射到 `<文件>:<行号>` 闭环；任务与行号都没有时才视同 Blocker。
 */
/** 条件清单表格的列名必须为「对应任务或行号」的文件：技术评审 SKILL.md Step 2 与它的 workflow 副本。 */
/** 写有「有条件通过」条件映射规则的文件：design D7 列出的 5 个文件与同步文件，以及该规则在其他 skill、命令副本与流程文档中的副本。 */
/** verify 之前刷新 overview、按 overview 条件矩阵核对的旧写法。 */
/** 条件只能映射到任务的旧写法。 */

/** 在 dirs 下扩展名匹配 pattern 的文件中逐行查找旧写法，返回 `文件:行号`。 */

/**
 * 验收部署文档（tier-post-implementation-changes D8）。
 * deployment-document.md 是 deployment.md 的唯一事实源：四节表格都带「负责人」与「状态」，不用 checkbox，
 * 避免与 tasks.md 的进度混淆。排除清单 E6–E8 的去处、propose 的创建条件、verify 的核对项都只引用该文件。
 */
const DEPLOYMENT_RULES = 'skills/openspec-apply-change/shared/deployment-document.md'
const DEPLOYMENT_SECTIONS = {
  发布前检查: ['检查', '通过条件', '负责人', '状态'],
  部署与回滚: ['步骤', '负责人', '状态'],
  上线后验收: ['指标', '窗口', '达标条件', '未达标处理', '负责人', '状态'],
  交接项: ['动作', '负责人', '不做的后果', '状态'],
}

/** 取 verify 第 8 步报告模板（从「## Verification Report」到代码块结束）。 */

test('验收部署文档：骨架四节表格都有负责人与状态列，不用 checkbox', async () => {
  const rules = await read(DEPLOYMENT_RULES)
  assert.ok(!/- \[[ x]\]/.test(rules), `${DEPLOYMENT_RULES} 不得使用 checkbox`)
  const skeleton = fencedBlock(rules, '# 验收部署文档：<change-name>\n')
  for (const [section, columns] of Object.entries(DEPLOYMENT_SECTIONS)) {
    const body = skeleton.split(`## ${section}\n`)[1]
    assert.ok(body, `骨架缺少小节「${section}」`)
    const header = body.split('\n')[0].split('|').slice(1, -1).map(cell => cell.trim())
    assert.deepEqual(header, columns, `「${section}」的表头应为 ${columns.join(' | ')}`)
  }
  for (const status of ['`未开始`', '`已完成`', '`不适用`']) {
    assert.ok(rules.includes(status), `${DEPLOYMENT_RULES} 缺少状态取值 ${status}`)
  }
  assert.ok(rules.includes('待环境补测'), `${DEPLOYMENT_RULES} 应写明待环境补测的补测计划写入「发布前检查」`)
})

/**
 * 变更终点（add-change-head design D3、D6）：事实源是 post-implementation-changes.md「变更终点」一节。
 * 声明了变更终点时，登记指纹与 verify 的 `Fingerprint` 写 `fingerprint --rev <变更终点>` 的输出。
 * 只改一处时，另一处写出当前指纹，classify 会把终点之后其他变更的修改列为未登记。
 */

/**
 * agent 规则文件（STD-13）。
 * Codex CLI、opencode、Cursor 等读取 AGENTS.md；Claude Code 有 CLAUDE.md 时只读 CLAUDE.md，靠首行 `@AGENTS.md` 导入通用规则。
 * 此前的 AGENT.md 是 CLAUDE.md 的整段拷贝，文件名不被任何 agent 读取，两份改一处漏一处也不会报错。
 * 这里锁定 AGENTS.md 为通用规则的唯一事实源：CLAUDE.md 只追加 Claude Code 专属规则，不得出现与 AGENTS.md 同名的章节。
 */
/** 扫描规则文件引用的范围：agent 读取的命令与 skill，加上面向人的流程文档、说明文档与仓库根说明。 */
const RULE_FILE_REFERRER_DIRS = [...AGENT_READ_DIRS, 'workflow', 'docs']
const RULE_FILE_REFERRER_ROOT_FILES = ['README.md', 'CONTEXT.md', 'AGENTS.md', 'CLAUDE.md']

/** 取 markdown 代码块之外的二级标题。 */
function sectionHeadings(markdown) {
  let inFence = false
  const headings = []
  for (const line of markdown.split('\n')) {
    if (line.trimStart().startsWith('```')) inFence = !inFence
    else if (!inFence && line.startsWith('## ')) headings.push(line.trim())
  }
  return headings
}

test('agent 规则文件：AGENTS.md 为唯一事实源，CLAUDE.md 首行导入且不复制其章节', async () => {
  const [agents, claude] = await Promise.all([read('AGENTS.md'), read('CLAUDE.md')])
  await assert.rejects(read('AGENT.md'), { code: 'ENOENT' }, '仓库根不应再有 AGENT.md，通用规则写在 AGENTS.md')
  assert.equal(claude.split('\n').find(line => line.trim()), '@AGENTS.md', 'CLAUDE.md 的第一行必须是 @AGENTS.md 导入')
  const agentsHeadings = sectionHeadings(agents)
  const shared = sectionHeadings(claude).filter(heading => agentsHeadings.includes(heading))
  assert.deepEqual(shared, [], 'CLAUDE.md 与 AGENTS.md 有同名章节，通用规则只写在 AGENTS.md')
  const files = [...RULE_FILE_REFERRER_ROOT_FILES]
  for (const dir of RULE_FILE_REFERRER_DIRS) {
    files.push(...(await listFiles(dir)).filter(f => /\.(md|mjs|js)$/.test(f)))
  }
  const stale = []
  for (const file of files) {
    if ((await read(file)).includes('AGENT.md')) stale.push(file)
  }
  assert.deepEqual(stale, [], `以下文件仍引用不存在的 AGENT.md：${stale.join('、')}`)
})

/**
 * quality 询问未闭环问题的处理方式（ADR-0009，add-autopilot-loop Slice 09 的交互部分）。
 * 询问步骤写在 SKILL.md Step 6；双轴事实源、sonar-scan.md、命令镜像与流程文档只引用或概述，口径必须一致。
 */
const QUALITY_SKILL = 'skills/openspec-code-quality/SKILL.md'
const DUAL_AXIS_RULES = 'skills/openspec-code-quality/shared/dual-axis-review.md'
const SPEC_FIDELITY_ROLE = 'skills/openspec-code-quality/roles/spec-fidelity.md'
const SONAR_RULES = 'skills/openspec-code-quality/shared/sonar-scan.md'

test('质量评审：先过滤再按组计数，0 项不问，1 项单问，2、5、15 项各一表一次初问', async () => {
  const dual = sectionBody(await read(DUAL_AXIS_RULES), '裁决规则')
  const sonar = sectionBody(await read(SONAR_RULES), '处理')
  const card = sectionBody(await read(FINDING_CARD), '弹窗问题文字')
  assert.match(dual, /无需新一轮.*PASSED.*Blocker.*Major.*条件.*Minor/)
  assert.match(dual, /跳过.*已处理.*未勾选任务.*ID/)
  assert.match(dual, /拟改文字.*`closed`.*文件:行号.*不问/)
  assert.match(sonar, /修改行.*失败.*质量门.*未修改行.*不计/)
  assert.match(sonar, /跳过.*误报.*接受.*未勾选任务.*规则和位置/)
  for (const [rules, columns] of [
    [dual, 'ID | 级别 | 动作 | 一句话说明 | 推荐处理 | 预拟理由/落点'],
    [sonar, '规则 | 严重级别 | 位置 | 推荐处理 | 预拟说明'],
  ]) {
    assert.doesNotMatch(rules, /逐[条行项]询问|每次最多 4/)
    for (const text of [rules, card]) {
      assert.match(text, /0 项不问.*1 项.*单条.*AskUserQuestion.*≥ 2 项.*一张推荐处理表.*一次初问/)
      assert.ok(text.includes(columns), `推荐处理表缺少列：${columns}`)
    }
  }
  assert.match(card, /5 项或 15 项.*不拆分/)
  assert.match(card, /双轴 4 项.*Sonar 1 项.*先.*双轴.*再.*Sonar.*2 次/)
  assert.match(card, /表上方只写一次.*现在卡住什么.*表下.*每个.*整批后果行/)
  assert.match(card, /技术评审定稿前开放 Major 超过 4 条/)
})

test('质量评审：双轴与 Sonar 只执行明确回复，例外优先，未决行不失去原阻断', async () => {
  const card = sectionBody(await read(FINDING_CARD), '弹窗问题文字')
  const dual = sectionBody(await read(DUAL_AXIS_RULES), '裁决规则')
  const scan = await read(SONAR_RULES)
  const sonar = sectionBody(scan, '处理')
  for (const rules of [dual, sonar]) {
    assert.match(rules, /finding-card\.md.*质量评审分组询问/)
    assert.match(rules, /只执行.*明确.*未决.*原阻断.*补问/)
    assert.match(rules, /AskUserQuestion，交互会话.*整表确认，交互会话/)
    assert.match(rules, /git config user\.name.*为空.*停止/)
  }
  assert.match(card, /整表.*唯一有效推荐.*例外优先.*明确授权.*其余按推荐/)
  assert.match(card, /漏答.*未知.*冲突.*歧义.*不允许.*不写决定.*任务.*接受记录/)
  assert.match(card, /未知例外.*不得.*默认同意/)
  assert.match(card, /只补问未决行.*不得.*代签/)
  const examples = tableRows(card, '| 两组各有 3 项时的回复 | 本组执行项数 |')
  assert.deepEqual(examples, [
    ['只点「指定例外行」', '0'],
    ['只明确第一行的有效动作', '1'],
    ['第一行指定有效例外，明确其余按推荐', '3'],
  ])
  assert.match(dual, /按 ID.*对应轴.*处理记录.*Finding 台账.*日期.*理由.*依据/)
  assert.match(dual, /> 来源：AskUserQuestion，交互会话.*> 来源：整表确认，交互会话/)
  assert.match(card, /回复不跨组生效/)
  assert.match(sonar, /修改行 1 项加失败条件 1 项.*问 1 次/)
  assert.match(sonar, /规则和位置或失败条件.*同名.*行号/)
  assert.match(sonar, /误报.*接受.*决策人.*<用户名>（整表确认，交互会话）/)
  assert.match(sonar, /修复.*关联任务.*不写决策人/)
  assert.match(sonar, /不调用 SonarQube 的写入接口/)
  assert.match(sectionBody(scan, 'Verify 核对'), /不是「误报」「接受」.*CRITICAL.*每行一条/)
})

test('质量评审：按行限制批量选项，改设计的 Blocker 与改措辞的条件 Minor 不统一修复', async () => {
  const dual = await read(DUAL_AXIS_RULES)
  const actions = sectionBody(dual, '动作类别')
  const verdict = sectionBody(dual, '裁决规则')
  const card = sectionBody(await read(FINDING_CARD), '弹窗问题文字')
  const sonar = sectionBody(await read(SONAR_RULES), '处理')
  const batch = tableRows(card, '| 批量选项 | 适用范围与后果 |')
  assert.deepEqual(batch.map(([name]) => name), ['`全部按推荐处理`', '`只修 Blocker，其余按推荐`', '`指定例外行`'])
  assert.match(batch[1][1], /仅双轴.*至少一个 Blocker.*每个 Blocker.*允许直接修复/)
  assert.match(card, /改设计的 Blocker.*改措辞的条件 Minor.*不提供统一修复/)
  assert.match(sonar, /全部按推荐处理.*指定例外行.*修复.*误报.*接受/)
  assert.deepEqual(tableRows(sonar, '| 处理 | 做法 | 谁决定 |').map(([name]) => name), ['修复', '误报', '接受'])
  const rows = tableRows(actions, '| 类别 | 选项 | 选择修复后的动作 |')
  assert.equal(rows.find(([name]) => name === '`update-design`')[1], '`risk accepted`、`收窄范围`、`改变技术决策`、`误报`')
  assert.match(actions, /改变技术决策.*opsx:update.*重走受影响的维度/)
  assert.match(actions, /fix-wording.*opsx:update.*不新增代码任务/)
  assert.match(actions, /fix-code.*add-task.*没有 `review-summary.md`.*未勾选.*有 `review-summary.md`.*opsx:update/)
  assert.match(actions, /存在 Blocker.*每个 Blocker.*允许直接修复.*只修 Blocker，其余按推荐/)
  assert.match(verdict, /代码修复和补任务.*关联任务.*改措辞.*规划落点/)
  assert.doesNotMatch(sectionBody(dual, '修复与重跑'), /修复动作回 `tasks.md` 新增/)
  assert.match(verdict, /普通 Minor 不问/)
  assert.match(verdict, /来自 Major.*视同 Blocker.*来自 Minor.*只询问.*之前与之后都不阻断归档/)
  assert.match(verdict, /只需修改规划产物的 Minor.*没有先例的新写法.*注释与代码不一致.*询问该条/)
})

test('Standards：B1–B5 优先，Major 需要具体风险或明文硬约定，纯风格和局部偏好只算 Minor', async () => {
  const role = sectionBody(await read('skills/openspec-code-quality/roles/standards.md'), '必读的共用规则')
  assert.doesNotMatch(role, /一律降级 Major|不符合任一判据、或.*定为 Major/)
  assert.match(role, /B1–B5.*优先.*失败.*成功.*B5/)
  const major = role.split('\n').find(line => line.startsWith('- **Major**'))
  assert.match(major, /未命中.*仅.*具体.*场景/)
  for (const risk of [/边界输入.*依赖故障.*缺陷/, /异常处理退化.*定位/, /多处重复.*漏改/, /测试反模式.*掩盖真实失败/, /违反项目明文硬约定/]) {
    assert.match(major, risk)
  }
  assert.match(role, /仅影响代码风格或局部偏好.*无.*风险.*未违反.*硬约定.*只定为 Minor.*完成清单/)
  assert.match(role, /没有先例的新写法.*注释与代码不一致.*询问.*不阻断归档/)
})

// list-rule-locations-in-proposal D1、D2：propose 与 ff 写「涉及的位置」表，Spec Fidelity 按表核对。

// fix-v2-mvp-estimates-and-review-locations D4：两类表行问题的报告条件与定位只在角色第 7 项维护。
// 逐条返回未满足的规则，供内存副本的反例核对；只改标点不应改变结果。
function locationRuleGaps(role) {
  const item = role.split('### 7. 涉及的位置')[1]?.split('\n## ')[0] ?? ''
  const checks = {
    逐行: /逐行核对[^\n]*同一文件出现在多行时分别判断/,
    本次改未改: /标「本次改」的位置在[^\n]*diff 中没有修改[^\n]*finding/,
    不改缺理由: /标「不改」却没写理由[^\n]*finding/,
    空白等同: /只有冒号或只有空白也算没写理由/,
    提案行号: /两类 finding 的位置写 `proposal\.md:<该表行号>`[^\n]*不指向表内引用的文件/,
    不合并: /每行各报一条[^\n]*不合并/,
    有理由只免除缺理由: /有非空理由只免除缺理由这一项/,
    不改被修改仍报偏离: /标「不改」的位置在[^\n]*diff 中有修改时[^\n]*仍按第 4、5 项报告偏离[^\n]*位置指向实现行/,
    符合时不报: /标「本次改」且已修改[^\n]*标「不改」且有理由时[^\n]*不因此行报告/,
    无表不报: /没有该表时不核对[^\n]*不报告 finding/,
  }
  const general = role.split('\n').find(line => line.startsWith('- `位置` 必须是')) ?? ''
  const gaps = Object.entries(checks).filter(([, pattern]) => !pattern.test(item)).map(([name]) => name)
  if (!/「涉及的位置」表的两类问题按第 7 项定位/.test(general)) gaps.push('通用定位例外')
  if (!/偏离类 finding 指向实现代码行/.test(general) || !/缺失类[^\n]*指向 spec \/ design \/ tasks/.test(general)) gaps.push('普通定位')
  return gaps
}

test('Spec Fidelity：「不改」缺理由与「本次改」未改都按提案表行报告', async () => {
  const role = await read(SPEC_FIDELITY_ROLE)
  assert.deepEqual(locationRuleGaps(role), [])
  const punctuated = role.replace(/。/g, '；').replace(/，/g, '、')
  assert.deepEqual(locationRuleGaps(punctuated), [])
  const item = role.split('### 7. 涉及的位置')[1].split('\n## ')[0]
  for (const [name, mutate] of [
    ['不改缺理由', text => text.replace(/[^\n]*标「不改」却没写理由[^\n]*\n/, '')],
    ['空白等同', text => text.replace('只有冒号或只有空白也算没写理由', '')],
    ['提案行号', text => text.replace('`proposal.md:<该表行号>`', '`<引用文件>:<行号>`')],
    ['不合并', text => text.replace(/每行各报一条[^\n]*不合并/, '同一文件合并报告')],
    ['不改被修改仍报偏离', text => text.replace(/[^\n]*仍按第 4、5 项报告偏离[^\n]*/, '')],
  ]) {
    assert.ok(locationRuleGaps(role.replace(item, mutate(item))).includes(name), name)
  }
  const dual = (await read(DUAL_AXIS_RULES)).split('## 两个轴的职责边界')[1].split('\n## ')[0]
  assert.match(dual, /「涉及的位置」表的两类问题按 `roles\/spec-fidelity\.md` 第 7 项定位/)
  assert.doesNotMatch(dual, /proposal\.md:<该表行号>/)
})

test('quality 根因类别：角色写前缀和记录，不要求回填规划', async () => {
  const role = await read(SPEC_FIDELITY_ROLE)
  assert.match(role, /dual-axis-review\.md`「动作类别」/)
  assert.match(role, /建议修复[^\n]*\[分类 <动作>\]/)
  assert.match(role, /动作类别记录[^\n]*重跑[^\n]*保留/)
  assert.match(role, /修复代码 \/ 用户决定（`update-design`）/)
  assert.doesNotMatch(role, /必须回记|要么补进规划产物/)
})

// ---------------------------------------------------------------------------
// add-verify-verdict：verify 报告的结论字段（design D1、D2、D7、D8）
// verify 写字段、archive 核对正文、增量复核条件由 agent 按规则文本执行，这里检查字段名与规则在各处同时出现。
// ---------------------------------------------------------------------------

const GATE_SCRIPT = 'skills/openspec-technical-review/scripts/implementation-gate.mjs'
/** 结论字段名，取自 design D1。 */

test('quality 根因类别：C1 实现决定写入切片证据，不回写规划', async () => {
  const rules = await read('skills/openspec-apply-change/shared/slice-evidence.md')
  // 规则内的 Markdown 模板也含同名标题，须连同表头一起核对。
  const start = rules.indexOf('\n## 实现决定\n')
  assert.ok(start >= 0, '缺少实现决定小节')
  const decision = rules.slice(start).split('\n## 结果取值\n')[0]
  assert.match(decision, /^\| finding ID \| 规划位置 \| 规划没写的内容 \| 实现的选择 \| 不冲突的依据 \|$/m)
  assert.match(decision, /C1[^\n]*所属切片[^\n]*勾选/)
  assert.match(decision, /不回写规划产物/)
  assert.match(decision, /没有 C1 修复任务[^\n]*不写/)
})

test('quality 根因类别：完成清单按 ID 关联类别与状态，包含已移出的 C2', async () => {
  const text = await read('skills/openspec-change-recap/shared/recap-format.md')
  const rules = text.split('### Finding 状态的读法')[1]?.split('\n### ')[0]
  assert.ok(rules, '缺少 Finding 状态的读法')
  assert.match(rules, /动作类别记录[^\n]*update-design[^\n]*根因 C2[^\n]*按 ID[^\n]*Finding 台账/)
  assert.match(rules, /`closed`[^\n]*移出 Findings 表[^\n]*仍列入/)
  assert.match(rules, /没有类别记录[^\n]*前缀[^\n]*不推断/)
  assert.match(rules, /规划缺陷，技术评审没有发现/)
  assert.match(rules, /规划缺陷，变更没有运行技术评审/)
  assert.match(rules, /没有设计缺陷类别[^\n]*不写/)
})
/** 写有结论字段的规则文本：verify 与 archive 的 skill 和命令副本、门禁口径、Phase 6 输出说明与流程文档。 */

/** 门禁脚本中以单引号字面量定义的字符串常量。 */

/** 进度视图的规则文本与两个脚本（add-verify-verdict design D6）：verify 结论由门禁脚本读取，进度视图不解析报告。 */
const PROGRESS_SKILL = 'skills/openspec-change-progress/SKILL.md'
const VERDICT_READERS = [PROGRESS_SKILL, 'CONTEXT.md', 'skills/openspec-change-progress/scripts/progress.mjs', GATE_SCRIPT]
/** 结论字段引入前的旧口径。 */
const STALE_VERDICT_PHRASES = ['没有固定的结论行', '不判断 verify 是否通过']

test('verify 结论字段：进度视图的 skill、术语表与两个脚本不再写旧口径，skill 与术语表写明结论由门禁脚本读取', async () => {
  const stale = []
  for (const file of VERDICT_READERS) {
    const text = await read(file)
    for (const phrase of STALE_VERDICT_PHRASES) if (text.includes(phrase)) stale.push(`${file}：${phrase}`)
  }
  assert.deepEqual(stale, [], '以下文件仍写 verify 报告没有结论字段的旧口径')
  for (const file of [PROGRESS_SKILL, 'CONTEXT.md']) {
    assert.ok((await read(file)).includes('verify 结论由门禁脚本读取'), `${file} 应写明 verify 结论由门禁脚本读取`)
  }
})

test('详解按维度台账查找未出现在汇总里的条目及其当前决定', async () => {
  const guide = await read('skills/openspec-finding-explain/SKILL.md')
  const step = guide.split('### Step 2 —')[1].split('### Step 3 —')[0]
  assert.match(step, /汇总未命中[^\n]*按 ID 前缀/)
  assert.match(step, /台账[^\n]*当前决定[^\n]*未撤销/)
  assert.match(step, /完整原发现[^\n]*不从汇总重建/)
})

test('apply 只执行已有实施任务关联的条件，不为行号和处理记录补任务', async () => {
  const gate = await read('skills/openspec-technical-review/shared/apply-gate-check.md')
  const after = gate.split('## 放行后必须做的事')[1]
  assert.match(after, /只执行[^\n]*已有实施任务/)
  assert.match(after, /行号[^\n]*处理记录[^\n]*不补任务/)
  const format = await read('skills/openspec-technical-review/shared/finding-format.md')
  assert.match(format, /条件[^\n]*当前处理记录[^\n]*Blocker/)
})

// archive-worktree-copy-back：在工作树中归档后复制回主检出，规则只在 worktree-copy-back.md 定义，两个副本只引用。

test('主规格模式：配置规则与流程文档保留 tracked 缺省值并说明 local 归档', async () => {
  const rules = await read(`${REVIEW_RULES}/specs-mode.md`)
  assert.match(rules, /`planningHome\.root`[^\n]*`root\.path`[^\n]*`--store <id>`/)
  assert.match(rules, /`<规划仓根目录>\/openspec\/config\.yaml`[^\n]*顶层键 `specs_mode`[^\n]*缺失时取 `tracked`/)
  assert.match(rules, /只接受字符串 `local` 或 `tracked`[^\n]*其他值[^\n]*停止当前命令[^\n]*无效值/)
  const mode = sectionBody(await read(PROCESS_DOC), '主规格模式')
  assert.match(mode, /`openspec\/config\.yaml`[^\n]*顶层键 `specs_mode`/)
  assert.match(mode, /```yaml\nspecs_mode: local\n```/)
  assert.match(mode, /`tracked`（缺省）[^\n]*预览主规格差异[^\n]*选择同步[^\n]*目录移动成功后再同步/)
  assert.match(mode, /`local`[^\n]*代码[^\n]*`openspec\/specs\/` 不作为现行基线/)
  assert.match(mode, /保留增量规格[^\n]*跳过主规格差异比较与同步询问[^\n]*不写主规格/)
  assert.match(mode, /无效值[^\n]*停止/)
})

/**
 * 问题卡片（readable-review-finding-cards）。
 * 卡片的「现在卡住什么」与选项后果只从 finding-card.md 的固定表选择；各弹窗的选项清单仍以各自的规则文件为准。
 * 选项清单改变而选项后果表没有跟上时，下面的一致性用例失败，写出两处不同的选项。
 */
const FINDING_CARD = 'skills/openspec-technical-review/shared/finding-card.md'
const CARD_READER_KEYS = ['Gate-Level', 'Gate-Verdict', 'Technical Review Approved', '复核', 'Code Review Verdict', 'Carried Axis']
// 卡片不写根因类别字母（用词规则），所以只有 `文件:行号` 写在汇总的卡片中（质量评审第 1 轮 STD-01、SPEC-01）。

/** 取 markdown 中表头行之后的数据行，返回每行的单元格（去掉首尾空白）；找不到表头时断言失败。 */
function tableRows(markdown, header) {
  const lines = markdown.split('\n')
  const start = lines.findIndex(line => line.trim() === header)
  assert.ok(start >= 0, `缺少表头：${header}`)
  const rows = []
  for (const line of lines.slice(start + 2)) {
    if (!line.startsWith('|')) break
    rows.push(line.split('|').slice(1, -1).map(cell => cell.trim()))
  }
  return rows
}

/** 单元格中用反引号包住的选项名；没有反引号时取整个单元格。 */

/** 取 `### <heading>` 小节正文，到下一个 `### ` 或 `## ` 为止。 */

test('问题卡片：用词规则不写内部编号，卡片的行不以门禁读取的键开头', async () => {
  const rules = sectionBody(await read(FINDING_CARD), '用词规则')
  for (const sample of ['`D14`', '`[T1]`', '`[B4]`', '`[根因 C1]`']) assert.ok(rules.includes(sample), sample)
  assert.match(rules, /问题编号[^\n]*签字条件编号[^\n]*保留/)
  assert.match(rules, /CONTEXT\.md[^\n]*首次出现[^\n]*半句话/)
  assert.match(rules, /根因类别含义句/)
  for (const key of CARD_READER_KEYS) assert.ok(rules.includes(`\`${key}\``), `用词规则缺少键：${key}`)
})

test('问题卡片：apply 前置校验的两种停止与规划档位确认引用流程提示句', async () => {
  const gate = await read('skills/openspec-technical-review/shared/apply-gate-check.md')
  assert.match(gate, /finding-card\.md`「流程提示句」/)
  assert.match(gate, /签字已写但裁决为 `BLOCKED`[^\n]*finding-card\.md|finding-card\.md[^\n]*签字已写但裁决为 `BLOCKED`/)
  assert.match(gate, /签字后修改了规划[^\n]*问题文字/)
})

/**
 * 用户提问与手写提示（add-user-prompt-contract）。
 * 签署字段的手写操作卡、分档核对句、预拟草稿与 8 类非评审弹窗的选项后果只在 user-prompt-contract.md 定义；其他文件只写引用。
 */
const USER_PROMPT_CONTRACT = 'skills/openspec-technical-review/shared/user-prompt-contract.md'
const USER_PROMPT_SECTIONS = ['手写操作卡', '分档核对句表', '预拟草稿规则', '非评审弹窗选项后果表']
const SIGN_OFF_CARD_LINES = ['【需你亲自修改文件，聊天回复无效】', '文件与位置：', '预查参考值：', '保存文件后运行：']
const SIGN_OFF_FIELDS = ['Technical Review Approved', '## 变更终点', '确认人', 'Storyboard Approved']
const SIGN_OFF_TARGETS = ['review-summary.md', 'tasks.md', 'evidence/*.md', 'video/storyboard.md']
// 4 处签署字段所在的规则文件与命令镜像。

test('用户提问契约：user-prompt-contract.md 有 4 节，手写操作卡固定 4 行并覆盖 4 处签署字段', async () => {
  const contract = await read(USER_PROMPT_CONTRACT)
  for (const heading of USER_PROMPT_SECTIONS) sectionBody(contract, heading)
  const card = sectionBody(contract, '手写操作卡')
  const format = card.split('```text\n')[1]?.split('```')[0]
  assert.ok(format, '手写操作卡缺少 text 代码块写出的 4 行格式')
  assert.deepEqual(format.trim().split('\n').map(line => line.split('<')[0]), SIGN_OFF_CARD_LINES)
  for (const field of SIGN_OFF_FIELDS) assert.ok(card.includes(field), `手写操作卡缺少签署字段：${field}`)
  assert.match(card, /`git config user\.name`/)
  assert.ok(card.includes('本机未设置 git 用户名，请填你的名字'), '手写操作卡缺少用户名为空时的写法')
  assert.match(card, /40 位提交 SHA/)
  assert.match(card, /8 位哈希/)
  for (const command of ['/opsx:apply <变更名>', '/opsx:verify <变更名>', '/opsx:video <变更名>']) assert.ok(card.includes(command), `手写操作卡缺少下一步命令：${command}`)
})

test('用户提问契约：手写操作卡只在对话输出，不写入目标产物，全文不含独立成行的签字行', async () => {
  const contract = await read(USER_PROMPT_CONTRACT)
  const card = sectionBody(contract, '手写操作卡')
  assert.match(card, /只在对话回复中输出/)
  const boundary = card.split('\n').find(line => line.includes('只在对话回复中输出'))
  for (const target of SIGN_OFF_TARGETS) assert.ok(boundary.includes(`\`${target}\``), `不写入的产物缺少：${target}`)
  assert.match(card, /聊天回复不能代替/)
  const standalone = contract.split('\n').filter(line => /^[\s>*-]*`?Technical Review Approved:/.test(line))
  assert.deepEqual(standalone, [], 'user-prompt-contract.md 有独立成行的签字行')
  assert.match(card, /把最后一节 `Technical Review Approved: __________` 的下划线改为/)
})

const TIER_CHECK_SENTENCES = [
  ['规划档位', '`措辞`', '请核对本次只修改用词、错别字或排版，需求、场景、决策与任务的含义不变。'],
  ['规划档位', '`条件落点`', '请核对本次只写入评审已列的条件或你已选的处理，没有增加条件原文之外的新设计。'],
  ['规划档位', '`范围收窄`', '请核对本次只删除需求、场景或任务（或收窄运行假设），保留部分不再引用删除的内容。'],
  ['修改档位', '`等价`', '请核对本次代码修改不改变输入、输出、数据写入、外部调用与异常路径。'],
  ['运行假设方向', '`措辞`', '请核对修改前后的使用人数、签字人关系、威胁模型与规模上限含义不变。'],
  ['运行假设方向', '`收窄`', '请核对新假设允许的每种使用情况在旧假设下都允许。'],
]
const DRAFT_POINTS = [
  '技术评审定稿前询问开放 Major',
  '技术评审第 3 轮起收敛检查询问',
  '技术评审第 1、2 轮存在开放 Blocker 的停驻提示',
  '修改运行假设选择方向弹窗',
  '归档存在主规格差异时的同步确认弹窗',
]
// 非评审弹窗：选项后果表的小节、选项清单所在的规则文件，以及规则文件中紧接选项清单之前的文字。
// 分档确认、预拟草稿与 8 类弹窗所在的规则文件、命令镜像与流程文档。

/** 取 locator 之后到第一个「。」或换行为止的文字中用「」或 "" 包住的选项名，去掉「（推荐）」与「 (recommended)」。 */

test('用户提问契约：分档核对句表 6 行与规格一致，预拟草稿规则覆盖 5 处交互点', async () => {
  const contract = await read(USER_PROMPT_CONTRACT)
  const tiers = tableRows(sectionBody(contract, '分档核对句表'), '| 分类 | 档位或方向 | 分档核对句 |')
  assert.deepEqual(tiers, TIER_CHECK_SENTENCES)
  const tierBody = sectionBody(contract, '分档核对句表')
  for (const target of ['完整登记行与关联条件原文', '修改文件与修改摘要', '原值、新值与所依据的方向判据行']) assert.ok(tierBody.includes(target), `分档核对句表缺少核对内容：${target}`)
  const drafts = tableRows(sectionBody(contract, '预拟草稿规则'), '| 交互点 | 预拟草稿包含的字段 | 用户直接点选时写入哪里 |')
  assert.deepEqual(drafts.map(row => row[0]), DRAFT_POINTS)
  // converge-review-by-goal 遗留 W2：定稿前询问覆盖不命中或原有的 Blocker；第 3 轮草稿含移到后续变更。
  assert.match(drafts[0][1], /不命中或原有的开放 Blocker/)
  assert.match(drafts[1][1], /`移到后续变更` 的理由与捡起条件及去向/)
  const draftBody = sectionBody(contract, '预拟草稿规则')
  assert.match(draftBody, /直接点选[^\n]*按问题文字中的草稿写入/)
  assert.match(draftBody, /自填文字[^\n]*用用户的输入代替草稿/)
  assert.match(draftBody, /草稿不写入签署字段/)
})

test('统一 opsx CLI 入口：package.json 与 migrate-assets.mjs 指向同一路径', async () => {
  const pkg = JSON.parse(await read('package.json'))
  assert.equal(pkg.bin?.opsx, './skills/openspec-technical-review/scripts/opsx.mjs')
  const migrate = await read('scripts/migrate-assets.mjs')
  assert.match(migrate, /path\.join\(root,\s*'skills',\s*'openspec-technical-review',\s*'scripts',\s*'opsx\.mjs'\)/)
})

test('规则体积与 Git 原文按实际工作区计数', async () => {
  const skills = (await readdir(new URL('../skills/', import.meta.url))).filter(name => name.startsWith('openspec-'))
  const sections = await Promise.all(skills.map(async name => {
    const root = 'skills/' + name
    const files = await listFiles(root)
    return files.filter(file => file === root + '/SKILL.md' || /^shared\/[^/]+\.md$/.test(file.slice(root.length + 1)))
  }))
  const rules = await Promise.all(sections.flat().map(read))
  const lines = rules.reduce((total, rule) => total + rule.trimEnd().split('\n').length, 0)
  assert.ok(lines <= 4500, '当前规则文档有 ' + lines + ' 行')
  const guards = await Promise.all([...GIT_GUARD_FILES, 'scripts/test-doc-consistency.mjs'].map(read))
  assert.equal(guards.reduce((total, body) => total + body.split(GIT_GUARD).length - 1, 0), 21)
})

test('发布契约集中定义三条入口、原始输入与批准路径', async () => {
  const publication = await read(REVIEW_RULES + '/artifact-publication.md')
  for (const value of ['review-write.mjs snapshot', 'baselineSequence', '512 KiB', '100 条', 'expected', 'opsx approve', 'opsx diff-check', '终端', '方案变更先重审']) {
    assert.ok(publication.includes(value), value)
  }
  for (const [stage, skill] of [
    ['review', 'openspec-technical-review'],
    ['quality', 'openspec-code-quality'],
    ['verify', 'openspec-verify-change'],
  ]) {
    const commands = await Promise.all([read('claude/commands/opsx/' + stage + '.md'), read('skills/' + skill + '/SKILL.md')])
    for (const body of commands) assert.ok(body.includes('opsx ' + stage + '-publish'), stage)
    assert.ok(commands[1].includes('artifact-publication.md'))
  }
})

test('技术评审保留触发方式、目标关系和条件落点', async () => {
  const format = await read(REVIEW_RULES + '/finding-format.md')
  for (const value of ['[T1]', '[T2]', '[T3]', '[T4]', '[目标 N]', '[不命中]', '[原有]', '运行假设和威胁模型']) assert.ok(format.includes(value), value)
  const policy = await read(REVIEW_RULES + '/gate-policy.md')
  for (const value of ['待处理', '待完成的撤销', '原发现', '方案变更', '已写入']) assert.ok(policy.includes(value), value)
  const verify = await read(REVIEW_RULES + '/phase6-verification.md')
  assert.match(verify, /implementation-gate\.mjs|<GATE>/)
  assert.match(verify, /review-write\.mjs/)
  assert.match(verify, /`verify`|<WRITE> verify/)
})

test('阶段规则保留第一性原理、候选方案、Seam、MVP 锁与切片证据', async () => {
  const explore = await read('skills/openspec-explore/SKILL.md')
  const apply = await read('skills/openspec-apply-change/SKILL.md')
  const verify = await read('skills/openspec-verify-change/SKILL.md')
  for (const value of ['first-principles.md', 'cross-validation.md', 'mvp-lock.md', 'seam-decisions.md', 'research.md']) {
    assert.ok(explore.includes(value), value)
  }
  for (const value of ['apply-gate-check.md', 'tdd-discipline.md', 'slice-evidence.md', '基线任务数', 'regress', '刷新每份切片证据']) {
    assert.ok(apply.includes(value), value)
  }
  for (const value of ['phase6-verification.md', 'MVP 锁估算对比', 'Spec Fidelity', '人工核对清单', '变更终点', '复用']) {
    assert.ok(verify.includes(value), value)
  }
})

test('双轴分类共享新键和旧前缀，完成清单按 ID 读取闭环项', async () => {
  const dual = await read(DUAL_AXIS_RULES)
  for (const value of ['fix-code', 'add-task', 'update-design', 'fix-wording', '[根因 B]', '[根因 C1]', '[根因 C2]', '[根因 C3]']) {
    assert.ok(dual.includes(value), value)
  }
  const recap = await read('skills/openspec-change-recap/shared/recap-format.md')
  assert.match(recap, /动作类别记录[^\n]*update-design[^\n]*根因 C2[^\n]*按 ID[^\n]*Finding 台账/)
  assert.match(recap, /closed[^\n]*移出 Findings 表[^\n]*仍列入/)
  const quality = await read(QUALITY_SKILL)
  assert.match(quality, /互不读取对方报告/)
  assert.match(quality, /有技术评审时经.*同批写入修复任务与条件落点/)
})

test('批准提示区分受管与存量，并保留其他手写操作卡', async () => {
  const prompts = await read(USER_PROMPT_CONTRACT)
  const review = await read('skills/openspec-technical-review/SKILL.md')
  const readGate = await read(REVIEW_RULES + '/apply-gate-check.md')
  for (const source of [prompts, review, readGate]) assert.match(source, /opsx approve <变更名>/)
  assert.match(prompts, /旧变更的技术评审批准[^\n]*变更终点、待环境补测和分镜签署/)
  assert.match(readGate, /原快照/)
})

test('受管规划与代码登记依旧保留重审和兼容边界', async () => {
  const contract = await read(REVIEW_RULES + '/artifact-publication.md')
  assert.match(contract, /规划修改[^\n]*负责人重新批准[^\n]*方案变更先重审/)
  assert.match(contract, /纯注释或仅测试由 CLI 分类/)
  assert.match(contract, /equivalent[^\n]*真实终端[^\n]*behavioral[^\n]*任务、证据和重审/)
  assert.match(contract, /存量无状态文件[^\n]*旧登记表/)
  for (const file of ['workflow/OpenSpec-AI-研发流程.md', 'workflow/OpenSpec-工作流速览.md']) {
    const doc = await read(file)
    for (const cmd of ['review-publish', 'quality-publish', 'verify-publish', 'diff-check', 'approve']) {
      assert.ok(doc.includes('opsx ' + cmd), file + ' 缺少 ' + cmd)
    }
  }
})

test('工作流业务规则索引能定位仓库主规格，安装后不依赖仓库外的相对链接', async () => {
  const index = await read('workflow/business-rules/README.md')
  const { rules } = JSON.parse(await read('workflow/business-rules/baseline.json'))
  for (const rule of rules) {
    const path = `openspec/specs/${rule.spec}/spec.md`
    assert.ok(index.includes('`' + path + '`'), rule.id)
    assert.match(await read(path), /### Requirement:/)
  }
  assert.doesNotMatch(index, /\]\(\.\.\/\.\.\//)
})

test('受管批量登记只免纯代码修复重签，保留首签、技术条件及补任务', async () => {
  for (const file of [REVIEW_RULES + '/artifact-publication.md', REVIEW_RULES + '/gate-policy.md', 'skills/openspec-update-change/SKILL.md']) {
    const doc = await read(file)
    for (const token of ['--batch', 'auto-verified', '首次批准', '技术条件', '补任务', 'opsx approve']) assert.ok(doc.includes(token), `${file}: ${token}`)
  }
})

test('遗留问题清单：命令、技能、进度视图、归档出口与发布契约保持一致', async () => {
  const backlogSkill = await read('skills/openspec-backlog/SKILL.md')
  const backlogCmd = await read('claude/commands/opsx/backlog.md')
  assert.ok(backlogCmd.includes('openspec-backlog'))
  for (const token of ['preview-import', 'reserve-repair', 'commit-repair', 'release-pending', 'unlock', 'backlogChecks']) {
    assert.ok(backlogSkill.includes(token), `openspec-backlog/SKILL.md 缺少 ${token}`)
  }
  const pub = await read(REVIEW_RULES + '/artifact-publication.md')
  for (const token of ['[opsx-track:', 'decisionTracking', 'backlogChecks']) assert.ok(pub.includes(token), `artifact-publication.md 缺少 ${token}`)
  const progressSkill = await read('skills/openspec-change-progress/SKILL.md')
  assert.ok(progressSkill.includes('backlog') && progressSkill.includes('/opsx:backlog'))
  const archiveSkill = await read('skills/openspec-archive-change/SKILL.md')
  assert.ok(archiveSkill.includes('openspec-backlog/scripts/backlog.mjs'))
  const copyBack = await read('skills/openspec-archive-change/shared/worktree-copy-back.md')
  assert.ok(copyBack.includes('.copy-tmp-') && copyBack.includes('--source-mode copy-back'))
  const verifySkill = await read('skills/openspec-verify-change/SKILL.md')
  assert.ok(verifySkill.includes('backlogChecks'))
  const updateSkill = await read('skills/openspec-update-change/SKILL.md')
  assert.ok(updateSkill.includes('/opsx:backlog') && updateSkill.includes('fixing'))
  for (const docFile of ['README.md', 'workflow/README.md', 'workflow/OpenSpec-AI-研发流程.md', 'CONTEXT.md']) {
    const text = await read(docFile)
    assert.ok(text.includes('/opsx:backlog'), `${docFile} 缺少 /opsx:backlog`)
  }
})

/**
 * 工作流执行规则随 Skill 提供（bundle-workflow-rules-with-skills D2、isolate-portable-skill-rules D3）。
 * 业务项目只安装 Skill 与命令，没有本仓的 docs/adr/ 和 workflow/；执行规则不得引用源码仓文档或本仓决策编号。
 */
const SOURCE_REPO_REF = /ADR-\d{4}|docs\/adr\/\d{4}|workflow\/[^\s`'"]*\.md|决策\s*[①-⑳㉑-㉟㊱-㊿]/
const FINDING_FORMAT = `${REVIEW_RULES}/finding-format.md`
const LEGACY_THREAT_HEADER = ['旧字段值', '映射目标']
const LEGACY_THREAT_SOURCE = '按 ADR-0016'
const LEGACY_THREAT_TARGET = '按技能共享规则'

function parsePipeCells(line) {
  const trimmed = line.trim()
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|') || trimmed.length < 2) return null
  return trimmed.slice(1, -1).split('|')
}

function unwrapOptionalTicks(cell) {
  const trimmed = cell.trim()
  const match = /^`([^`]+)`$/.exec(trimmed)
  return match ? match[1] : trimmed
}

function nextFenceState(line, fence) {
  if (fence) {
    const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
    if (close && close[1][0] === fence.char && close[1].length >= fence.length) {
      return { fence: null, fencedLine: true }
    }
    return { fence, fencedLine: true }
  }
  const open = /^ {0,3}(`{3,})([^`]*)$/.exec(line) || /^ {0,3}(~{3,})(.*)$/.exec(line)
  if (open) return { fence: { char: open[1][0], length: open[1].length }, fencedLine: true }
  return { fence: null, fencedLine: false }
}

/**
 * 围栏感知小节解析器（运行假设检查与 findSourceRepoRefs 共用）：
 * 仅扫描 `## 运行假设与威胁模型` 顶层正文（遇下一 `##` 或 `###` 等任意标题即止），
 * 跳过反引号与波浪号代码围栏，校验全文件仅该小节存在恰好 1 条合法两列表格映射。
 */
function parseLegacyThreatModelMapping(text) {
  const lines = text.split('\n').map(line => line.replace(/\r$/, ''))
  let fence = null
  let inTargetTopLevel = false
  const validInTarget = []
  const invalidInTarget = []
  const outsideTarget = []

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const state = nextFenceState(line, fence)
    fence = state.fence
    if (state.fencedLine) continue

    if (/^## 运行假设与威胁模型[ \t]*$/.test(line)) {
      inTargetTopLevel = true
      continue
    }
    if (/^#{1,6}[ \t]+/.test(line)) {
      inTargetTopLevel = false
      continue
    }

    const headerCells = parsePipeCells(line)
    if (!headerCells || headerCells.length !== 2) continue
    if (headerCells[0].trim() !== LEGACY_THREAT_HEADER[0] || headerCells[1].trim() !== LEGACY_THREAT_HEADER[1]) continue

    if (i + 1 >= lines.length) continue
    const sepCells = parsePipeCells(lines[i + 1])
    if (!sepCells || sepCells.length !== 2 || !sepCells.every(cell => /^:?-+:?$/.test(cell.trim()))) continue

    i += 2
    let rowCount = 0
    for (; i < lines.length; i++) {
      const rowLine = lines[i]
      const rowFence = nextFenceState(rowLine, fence)
      if (rowFence.fencedLine) {
        fence = rowFence.fence
        break
      }
      if (!rowLine.trim().startsWith('|')) {
        i--
        break
      }
      rowCount++
      const rawCells = parsePipeCells(rowLine)
      const isValid = Boolean(
        rawCells &&
        rawCells.length === 2 &&
        unwrapOptionalTicks(rawCells[0]) === LEGACY_THREAT_SOURCE &&
        unwrapOptionalTicks(rawCells[1]) === LEGACY_THREAT_TARGET,
      )
      if (inTargetTopLevel) {
        if (isValid) validInTarget.push({ lineIndex: i, lineNumber: i + 1 })
        else invalidInTarget.push({ lineIndex: i, lineNumber: i + 1 })
      } else {
        outsideTarget.push({ lineIndex: i, lineNumber: i + 1 })
      }
    }
    if (rowCount === 0 && inTargetTopLevel) {
      invalidInTarget.push({ lineIndex: i - 1, lineNumber: i })
    }
  }

  const ok = validInTarget.length === 1 && invalidInTarget.length === 0 && outsideTarget.length === 0
  return {
    ok,
    validLineIndex: ok ? validInTarget[0].lineIndex : null,
    validLineNumber: ok ? validInTarget[0].lineNumber : null,
    validInTarget,
    invalidInTarget,
    outsideTarget,
  }
}

function stripAllowedFirstCell(line) {
  const parts = line.split('|')
  if (parts.length < 3) return line
  parts[1] = parts[1].replace(LEGACY_THREAT_SOURCE, '')
  return parts.join('|')
}

function findSourceRepoRefs(file, text) {
  const hits = []
  const legacyMapping = file === FINDING_FORMAT ? parseLegacyThreatModelMapping(text) : null
  text.split('\n').forEach((line, index) => {
    let rest = line
    if (legacyMapping?.ok && index === legacyMapping.validLineIndex) {
      rest = stripAllowedFirstCell(rest)
    }
    if (SOURCE_REPO_REF.test(rest)) hits.push(`${file}:${index + 1}`)
  })
  return hits
}

async function bundledRuleFiles() {
  const skillDirs = (await readdir(new URL('../skills/', import.meta.url), { withFileTypes: true }))
    .filter(entry => entry.isDirectory() && entry.name.startsWith('openspec-'))
    .map(entry => `skills/${entry.name}`)
    .sort()
  const skillFiles = (await Promise.all(skillDirs.map(listFiles)))
    .flat()
    .filter(file => file.endsWith('.md') || file.endsWith('.workflow.js'))
  const commandFiles = (await listFiles('claude/commands/opsx'))
    .filter(file => file.endsWith('.md'))
  return [...skillFiles, ...commandFiles].sort()
}

test('执行规则随 Skill 提供：固定两列表格映射独立于说明文案，非法位置与同行额外引用均失败', () => {
  const validDoc = (note = '任意改写后的说明文字，不读取项目同名文档。', row = '| `按 ADR-0016` | `按技能共享规则` |') => [
    '## 运行假设与威胁模型',
    '',
    note,
    '',
    '| 旧字段值 | 映射目标 |',
    '| --- | --- |',
    row,
  ].join('\n')

  // 改写说明文案或去反引号仍通过，且不触发 SOURCE_REPO_REF。
  for (const sample of [
    validDoc('说明文案完全重写：历史字段映射到本节默认威胁模型，无需改动旧设计。'),
    validDoc('说明二', '| 按 ADR-0016 | 按技能共享规则 |'),
  ]) {
    const parsed = parseLegacyThreatModelMapping(sample)
    assert.equal(parsed.ok, true)
    assert.equal(parsed.validLineNumber, 7)
    assert.deepEqual(findSourceRepoRefs(FINDING_FORMAT, sample), [])
  }

  // 反例：无映射、重复、错值/错编号、错小节、三级标题下、反引号与波浪号围栏伪映射均失败。
  const invalidCases = [
    ['无映射', '## 运行假设与威胁模型\n\n仅说明文字，无表格。\n'],
    ['重复行', `${validDoc()}\n| \`按 ADR-0016\` | \`按技能共享规则\` |\n`],
    ['重复表', `${validDoc()}\n\n| 旧字段值 | 映射目标 |\n| --- | --- |\n| \`按 ADR-0016\` | \`按技能共享规则\` |\n`],
    ['错编号', validDoc('说明', '| `按 ADR-0099` | `按技能共享规则` |')],
    ['错目标', validDoc('说明', '| `按 ADR-0016` | `按其他规则` |')],
    ['错小节', '## 字段\n\n| 旧字段值 | 映射目标 |\n| --- | --- |\n| `按 ADR-0016` | `按技能共享规则` |\n'],
    ['三级标题下', '## 运行假设与威胁模型\n\n### 历史兼容\n\n| 旧字段值 | 映射目标 |\n| --- | --- |\n| `按 ADR-0016` | `按技能共享规则` |\n'],
    ['反引号围栏伪映射', '## 运行假设与威胁模型\n\n```md\n| 旧字段值 | 映射目标 |\n| --- | --- |\n| `按 ADR-0016` | `按技能共享规则` |\n```\n'],
    ['波浪号围栏伪映射', '## 运行假设与威胁模型\n\n~~~md\n| 旧字段值 | 映射目标 |\n| --- | --- |\n| `按 ADR-0016` | `按技能共享规则` |\n~~~\n'],
    ['第 1 格附加引用', validDoc('说明', '| `按 ADR-0016` 另见 ADR-0099 | `按技能共享规则` |')],
    ['第 2 格附加引用', validDoc('说明', '| `按 ADR-0016` | `按技能共享规则` 另见 ADR-0099 |')],
    ['多余第 3 列引用', validDoc('说明', '| `按 ADR-0016` | `按技能共享规则` | 见 ADR-0099 |')],
  ]
  for (const [label, doc] of invalidCases) {
    assert.equal(parseLegacyThreatModelMapping(doc).ok, false, `解析器应拒绝：${label}`)
    if (doc.includes('ADR-')) {
      assert.ok(findSourceRepoRefs(FINDING_FORMAT, doc).length > 0, `引用扫描应拒绝：${label}`)
    }
  }

  // 合法映射行存在时，同文件其他行（正文、围栏内、带圈编号、括号路径）仍逐行命中。
  const mixed = [
    validDoc(),
    '新增规则：必须按 ADR-0016 执行。',
    '依据决策 ㉑',
    '依据决策㊿',
    '见 `workflow/研发流程（新版）.md`',
    '见 [说明](workflow/guide(v2).md)',
    '```md',
    '| `按 ADR-0016` | `按技能共享规则` |',
    '```',
  ].join('\n')
  assert.deepEqual(
    findSourceRepoRefs(FINDING_FORMAT, mixed),
    [8, 9, 10, 11, 12, 14].map(n => `${FINDING_FORMAT}:${n}`),
  )

  // 同行单格排除本身也不放行第 1 格其余文本、第 2 格与第 3 列的额外引用。
  for (const dirtyRow of [
    '| `按 ADR-0016` 另见 ADR-0016 | `按技能共享规则` |',
    '| `按 ADR-0016` | `按技能共享规则` 另见 ADR-0099 |',
    '| `按 ADR-0016` | `按技能共享规则` | 见 ADR-0099 |',
  ]) {
    assert.equal(SOURCE_REPO_REF.test(stripAllowedFirstCell(dirtyRow)), true, dirtyRow)
  }
})

test('执行规则随 Skill 提供：扫描 Skill 与命令，不依赖源码仓文档或本仓决策编号', async () => {
  // 反例样本：各类源码仓引用均须命中，包括放行行上的其他引用。
  const sampleFile = 'skills/openspec-sample/SKILL.md'
  assert.deepEqual(findSourceRepoRefs(sampleFile, '见 ADR-0099'), [`${sampleFile}:1`])
  assert.deepEqual(findSourceRepoRefs(sampleFile, '见 `docs/adr/0003-example.md`'), [`${sampleFile}:1`])
  assert.deepEqual(findSourceRepoRefs(sampleFile, '见 `workflow/示例.md`'), [`${sampleFile}:1`])
  assert.deepEqual(findSourceRepoRefs(sampleFile, '在主会话中进行（决策 ⑪）'), [`${sampleFile}:1`])
  assert.deepEqual(findSourceRepoRefs(sampleFile, '普通行见 `workflow/business-rules/README.md`'), [`${sampleFile}:1`])
  assert.deepEqual(findSourceRepoRefs(sampleFile, '其他文件写按 ADR-0016'), [`${sampleFile}:1`])
  assert.deepEqual(
    findSourceRepoRefs(sampleFile, '仅维护本仓 OpenSpec 工作流且存在 `workflow/business-rules/README.md` 时，按该文件核对业务规则基线。'),
    [`${sampleFile}:1`],
  )
  assert.deepEqual(
    findSourceRepoRefs(sampleFile, '仅维护本仓 OpenSpec 工作流且存在 `workflow/business-rules/README.md` 时，见 ADR-0099'),
    [`${sampleFile}:1`],
  )
  assert.deepEqual(
    findSourceRepoRefs(FINDING_FORMAT, '旧设计中的「按 ADR-0016」沿用本节默认判据，无需读取决策文档。'),
    [`${FINDING_FORMAT}:1`],
  )

  // 放行与占位写法：通用项目知识导航说明与业务项目 ADR 占位符不误报。
  assert.deepEqual(findSourceRepoRefs(sampleFile, '按 `../openspec-explore/shared/business-rule-discovery.md` 发现项目声明。'), [])
  assert.deepEqual(findSourceRepoRefs(sampleFile, '记录到 `docs/adr/NNNN-<slug>.md`（ADR-NNNN）'), [])

  // 全量扫描：skills/openspec-* 的 .md 与 .workflow.js，以及 claude/commands/opsx 的 .md。
  const hits = []
  for (const file of await bundledRuleFiles()) {
    hits.push(...findSourceRepoRefs(file, await read(file)))
  }
  assert.deepEqual(hits, [], `以下位置引用了源码仓文档或本仓决策编号：\n${hits.join('\n')}`)
})

const BUNDLED_RULE_PRINCIPLE = 'OpenSpec 工作流的执行规则必须随 Skill 一起提供，不依赖工作流源码仓库的内部文档。'

test('执行规则随 Skill 提供：原则只写在 AGENTS.md 基本原则，CLAUDE.md 不重复', async () => {
  const [agents, claude] = await Promise.all([read('AGENTS.md'), read('CLAUDE.md')])
  const principles = sectionBody(agents, '基本原则')
  assert.ok(principles.includes(BUNDLED_RULE_PRINCIPLE), 'AGENTS.md「基本原则」缺少随 Skill 提供执行规则的原则原文')
  assert.ok(!claude.includes(BUNDLED_RULE_PRINCIPLE), 'CLAUDE.md 不应重复该原则')
  assert.match(principles, /规则由职责所属 Skill 维护/)
  assert.match(principles, /项目规范由项目提供/)
  assert.match(principles, /选定安装定位/)
  assert.match(principles, /非契约.*不作为测试/)
  const navSection = sectionBody(agents, '项目知识导航')
  assert.match(navSection, /workflow\/business-rules\/README\.md/, 'AGENTS.md「项目知识导航」应声明本仓业务规则基线入口')
  assert.match(navSection, /直接修改前先比较原输入，核实决定后再写入/, 'AGENTS.md 基线声明行应保留直接修改前提示')
  assert.ok(!(await bundledRuleFiles()).includes('AGENTS.md'), '本仓 AGENTS.md 不属于通用 Skill 扫描对象')
})

test('独立安装回归：仅复制最少必读资源到临时项目可定位且缺件报错，同包共享规则与命令无 Glob 后备', async t => {
  const root = await mkdtemp(join(tmpdir(), 'portable-skill-install-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  // 按实际相对布局复制最少必读资源到两份同名安装（v1、v2），不复制整仓，不读本机安装。
  const minimalAssets = [
    'openspec-technical-review/SKILL.md',
    'openspec-technical-review/technical-review-gate.workflow.js',
    'openspec-technical-review/roles/architecture.md',
    'openspec-technical-review/roles/concurrency.md',
    'openspec-technical-review/roles/database.md',
    'openspec-technical-review/roles/performance.md',
    'openspec-technical-review/roles/security.md',
    'openspec-technical-review/roles/business.md',
    'openspec-technical-review/shared/finding-format.md',
    'openspec-technical-review/shared/closed-loop-verification.md',
    'openspec-technical-review/shared/gate-policy.md',
    'openspec-technical-review/shared/gate-levels.md',
    'openspec-technical-review/shared/apply-gate-check.md',
    'openspec-technical-review/shared/artifact-publication.md',
    'openspec-technical-review/shared/finding-card.md',
    'openspec-technical-review/shared/user-prompt-contract.md',
    'openspec-technical-review/shared/implementation-gate-check.md',
    'openspec-technical-review/scripts/implementation-gate.mjs',
    'openspec-technical-review/scripts/review-write.mjs',
    'openspec-technical-review/scripts/opsx.mjs',
    'openspec-explore/shared/operating-assumptions.md',
    'openspec-explore/shared/first-principles.md',
    'openspec-explore/shared/business-rule-discovery.md',
    'openspec-explore/scripts/project-knowledge.mjs',
    'openspec-change-overview/shared/phase3-gate.md',
  ]
  for (const version of ['v1', 'v2']) {
    for (const rel of minimalAssets) {
      const target = join(root, version, rel)
      await mkdir(dirname(target), { recursive: true })
      await copyFile(new URL(`../skills/${rel}`, import.meta.url), target)
    }
  }
  // 临时项目没有源码仓 README、docs/adr/ 或 workflow/。
  assert.equal(existsSync(join(root, 'README.md')), false)
  assert.equal(existsSync(join(root, 'workflow')), false)

  const v1Skill = join(root, 'v1/openspec-technical-review')
  const v2Skill = join(root, 'v2/openspec-technical-review')

  // 从复制后的真实工作流提取按需必读相对路径，并按选定安装目录真实执行缺件拦截校验。
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
  const runInstalledWorkflow = async (skillDir, trace = []) => {
    const workflowSource = await readFile(join(skillDir, 'technical-review-gate.workflow.js'), 'utf8')
    const workflow = new AsyncFunction('args', 'agent', 'parallel', 'phase', 'log', 'Object', workflowSource.replace('export const meta', 'const meta'))
    const preReview = {
      decision: 'required',
      tier: 'L2',
      business: true,
      roles: ['architecture'],
      solution: '完整方案',
      signals: [],
      previous: 'e'.repeat(64),
      excluded: {
        concurrency: '无并发变化',
        performance: '无性能变化',
        database: '无数据库变化',
        security: '无安全变化',
      },
    }
    let extractedRequiredAssets = null
    const originalHashes = {
      'proposal.md': 'a'.repeat(64),
      'design.md': 'b'.repeat(64),
      'tasks.md': 'c'.repeat(64),
      'specs/demo/spec.md': 'f'.repeat(64),
    }
    const agent = async (prompt, { label }) => {
      trace.push(label)
      if (label === 'capture-input') {
        const match = /先核对 [^\n]+ 下本次必读相对路径是否全部存在：(\[[^\]\n]+\])/.exec(prompt)
        assert.ok(match, '工作流 capture-input 提示词缺少必读相对路径清单')
        extractedRequiredAssets = JSON.parse(match[1])
        const missingAssets = extractedRequiredAssets.filter(rel => !existsSync(resolve(skillDir, rel)))
        if (missingAssets.length) return { missingAssets }
        return {
          proposal: '固定方案正文',
          design: '固定设计正文',
          planningTexts: { 'tasks.md': '固定任务', 'specs/demo/spec.md': '固定规格' },
          originalHashes,
          tasksHash: 'd'.repeat(64),
          registrationBase: 0,
          priorReview: false,
          assumptionsValid: true,
          managed: true,
          previous: preReview.previous,
          factsValid: true,
          coverageRequired: ['独立安装定位'],
          reusable: [],
          writeSnapshot: JSON.stringify({
            previous: preReview.previous,
            planning: originalHashes,
            taskContent: 'd'.repeat(64),
            reports: {},
          }),
        }
      }
      if (label === 'check-coverage') return { status: 'covered', roles: ['architecture'], locations: ['design.md:1-2'] }
      if (label === 'review:business') {
        return {
          role: 'business',
          verdict: '通过',
          blockers: [],
          findings: [],
          pendingTriggers: [],
          report: '',
          ledger: [],
          businessCoverage: [{ rule: '安装隔离', scenario: '独立安装定位', basis: '规格', conclusion: '相符' }],
        }
      }
      if (label.startsWith('review:')) {
        return { role: label.slice(7), verdict: '通过', blockers: [], findings: [], pendingTriggers: [], report: '', ledger: [] }
      }
      return 'ok'
    }
    await workflow(
      { change: 'demo', skillDir, preReview, roles: ['architecture'] },
      agent,
      fns => Promise.all(fns.map(fn => fn())),
      () => {},
      () => {},
      Object,
    )
    return { calledLabels: trace, extractedRequiredAssets }
  }

  // 从复制后的生产规则文件（SKILL.md / roles/*.md / shared/*.md）提取真实相对路径引用并核对存在性。
  const ruleFilesToCheck = [
    'SKILL.md',
    ...ROLE_KEYS.map(role => `roles/${role}.md`),
    'roles/business.md',
    'shared/finding-format.md',
    'shared/artifact-publication.md',
    'shared/finding-card.md',
    'shared/user-prompt-contract.md',
    'shared/implementation-gate-check.md',
  ]
  const extractRuleRefs = (skillDir, ruleRel, text) => {
    const refs = []
    for (const match of text.matchAll(/<SKILL_DIR>\/([A-Za-z0-9._/-]+\.(?:md|mjs))/g)) {
      refs.push({ rel: match[1], target: resolve(skillDir, match[1]) })
    }
    if (ruleRel === 'SKILL.md') {
      for (const match of text.matchAll(/`((?:\.\.\/openspec-[a-z-]+\/|shared\/|roles\/|scripts\/)[A-Za-z0-9._/-]+\.(?:md|mjs))`/g)) {
        refs.push({ rel: match[1], target: resolve(skillDir, match[1]) })
      }
    } else if (ruleRel.startsWith('roles/')) {
      for (const match of text.matchAll(/`(shared\/[A-Za-z0-9._/-]+\.(?:md|mjs))`/g)) {
        refs.push({ rel: match[1], target: resolve(skillDir, match[1]) })
      }
    } else if (ruleRel.startsWith('shared/')) {
      for (const match of text.matchAll(/`(\.\.\/\.\.\/openspec-explore\/shared\/operating-assumptions\.md)`/g)) {
        refs.push({ rel: match[1], target: resolve(dirname(join(skillDir, ruleRel)), match[1]) })
      }
    }
    return refs
  }
  const findMissingRuleRefs = async skillDir => {
    const missing = []
    for (const ruleRel of ruleFilesToCheck) {
      const rulePath = join(skillDir, ruleRel)
      if (!existsSync(rulePath)) {
        missing.push(ruleRel)
        continue
      }
      const text = await readFile(rulePath, 'utf8')
      const refs = extractRuleRefs(skillDir, ruleRel, text)
      assert.ok(refs.length > 0, `${ruleRel} 应声明至少一条相对路径引用`)
      for (const { rel, target } of refs) {
        if (!existsSync(target)) missing.push(`${ruleRel} -> ${rel}`)
      }
    }
    return missing
  }

  // 完整的 v1 安装通过真实工作流与全部规则文件相对路径检查。
  const v1Ok = await runInstalledWorkflow(v1Skill)
  assert.ok(v1Ok.extractedRequiredAssets.includes('shared/finding-format.md'))
  assert.ok(v1Ok.extractedRequiredAssets.includes('shared/closed-loop-verification.md'))
  assert.ok(v1Ok.extractedRequiredAssets.includes('../openspec-explore/shared/operating-assumptions.md'))
  assert.deepEqual(await findMissingRuleRefs(v1Skill), [])

  // 删除 v1 的两项依赖时，真实工作流直接抛错列出对应相对路径、不分发角色、不借用完整的 v2，且规则文件检查同样检出缺件。
  await rm(resolve(v1Skill, 'shared/finding-format.md'))
  await rm(resolve(v1Skill, '../openspec-explore/shared/operating-assumptions.md'))
  const missingTrace = []
  await assert.rejects(
    runInstalledWorkflow(v1Skill, missingTrace),
    err => {
      assert.match(err.message, /shared\/finding-format\.md/)
      assert.match(err.message, /\.\.\/openspec-explore\/shared\/operating-assumptions\.md/)
      assert.ok(!err.message.includes(v2Skill), 'v1 缺件报错不应引用 v2 路径')
      return true
    },
  )
  assert.deepEqual(missingTrace, ['capture-input'])
  const v1MissingRefs = await findMissingRuleRefs(v1Skill)
  assert.ok(v1MissingRefs.some(entry => entry.endsWith('-> shared/finding-format.md')))
  assert.ok(v1MissingRefs.some(entry => entry.includes('operating-assumptions.md')))
  // v2 完整副本仍全部通过，证明两份安装隔离。
  await runInstalledWorkflow(v2Skill)
  assert.deepEqual(await findMissingRuleRefs(v2Skill), [])

  // 反例：改坏副本中工作流或规则文件的相对路径时，独立安装回归立即检出。
  const brokenWorkflowPath = join(v1Skill, 'technical-review-gate.workflow.js')
  const origWorkflow = await readFile(brokenWorkflowPath, 'utf8')
  await writeFile(brokenWorkflowPath, origWorkflow.replace('shared/gate-policy.md', 'shared/nonexistent-policy.md'))
  await assert.rejects(runInstalledWorkflow(v1Skill), /shared\/nonexistent-policy\.md/)
  const brokenRolePath = join(v2Skill, 'roles/architecture.md')
  const origRole = await readFile(brokenRolePath, 'utf8')
  await writeFile(brokenRolePath, origRole.replace('shared/closed-loop-verification.md', 'shared/nonexistent-closed-loop.md'))
  assert.deepEqual(await findMissingRuleRefs(v2Skill), ['roles/architecture.md -> shared/nonexistent-closed-loop.md'])
  await writeFile(brokenRolePath, origRole)

  // 六个角色均无仓库 README 探测与 Glob 后备，全部绑定 <SKILL_DIR> 并要求缺件停止。
  for (const role of [...ROLE_KEYS, 'business']) {
    const text = await readFile(join(v2Skill, `roles/${role}.md`), 'utf8')
    assert.doesNotMatch(text, /仓库 README|Glob 搜|\*\*\/openspec-technical-review/, `roles/${role}.md 残留探测或 Glob 后备`)
    assert.match(text, /<SKILL_DIR>/)
    assert.match(text, /缺失[^\n]*停止|停止[^\n]*缺/)
  }

  // artifact-publication.md 不再硬编码源码仓路径。
  const publication = await readFile(join(v2Skill, 'shared/artifact-publication.md'), 'utf8')
  assert.doesNotMatch(publication, /node skills\/openspec-technical-review\/scripts\/opsx\.mjs/)
  assert.match(publication, /node <SKILL_DIR>\/scripts\/opsx\.mjs/)

  // review.md 与同包三份共享规则无跨版本 Glob 后备、无失效「路径约定」引用、缺件不自动回退。
  const reviewCmd = await read('claude/commands/opsx/review.md')
  assert.doesNotMatch(reviewCmd, /优先用项目内副本；缺失时从当前 agent 的技能目录解析/)
  assert.doesNotMatch(reviewCmd, /Glob|\*\*\/openspec-technical-review/)
  assert.match(reviewCmd, /不自动回退/)
  for (const sharedName of ['finding-card.md', 'user-prompt-contract.md', 'implementation-gate-check.md']) {
    const text = await readFile(join(v2Skill, `shared/${sharedName}`), 'utf8')
    assert.doesNotMatch(text, /Glob 搜|\*\*\/openspec-technical-review|SKILL\.md「路径约定」/, `${sharedName} 残留 Glob 后备或失效引用`)
    assert.match(text, /缺失[^\n]*停止|报告相对路径并停止/)
  }
})

test('数据库评审约定：仅按同版项目依据判定 SQL 目录，未指定时不推定违规并保留通用审查清单', async () => {
  const dbRole = await read('skills/openspec-technical-review/roles/database.md')
  assert.doesNotMatch(dbRole, /init 目录建表|test 目录 update\.sql|禁止改 upgrade 目录|见 CLAUDE\.md/)
  assert.match(dbRole, /同版.*项目.*约定.*出处/)
  assert.match(dbRole, /未指定[^\n]*不推定目录违规|未规定[^\n]*不推定目录违规/)
  assert.match(dbRole, /不自行扩大读取范围/)
  for (const item of ['表结构', '索引', 'SQL 访问模式', '数据增长', '分库分表', '加密与唯一键冲突', '分析型写入']) {
    assert.ok(dbRole.includes(`**${item}**`), `database.md 缺少通用审查项：${item}`)
  }
  const reviewSkill = await read('skills/openspec-technical-review/SKILL.md')
  assert.match(reviewSkill, /项目.*约定.*同版.*脱敏.*出处/)
  assert.match(reviewSkill, /不自行扩大读取范围/)
})

test('执行规则随 Skill 提供：术语表格式文档、测试分类与共享规则出处可独立读取', async () => {
  // 场景：ste-rules 术语表格式文档不依赖本仓决策文档，指向已安装的 STE 规则表。
  const contextFormat = await read('skills/openspec-grill/shared/context-format.md')
  assert.match(contextFormat, /`_Avoid_` 是禁用别名[^\n]*阻断[^\n]*\.\.\/\.\.\/openspec-ste\/shared\/ste-rules\.md/)
  assert.match(contextFormat, /可选类别 `_Category_`[^\n]*`技术名词`[^\n]*`技术动词`[^\n]*\.\.\/\.\.\/openspec-ste\/shared\/ste-rules\.md/)
  assert.doesNotMatch(contextFormat, /ADR-\d{4}|docs\/adr\/\d{4}|本仓已加/)
  assert.match(await read('skills/openspec-ste/shared/ste-rules.md'), /C-R1\.11/)

  // 场景：业务项目术语表没有测试分类，tdd-discipline.md 自带三类定义。
  const tdd = sectionBody(await read('skills/openspec-apply-change/shared/tdd-discipline.md'), '测试分类')
  assert.doesNotMatch(tdd, /CONTEXT\.md|ADR-\d{4}/)
  const categories = tableRows(tdd, '| 分类 | 运行依赖 | 示例 | 在哪里运行 | 门禁 |')
  assert.deepEqual(categories.map(row => row[0]), ['单元测试', '集成测试', 'e2e 测试'])
  for (const row of categories) assert.ok(row[1] && row[4], `测试分类缺少运行依赖或门禁定义：${row[0]}`)

  // 共享规则出处：gate-policy.md 与 grill.md 引用的共享文件都存在可读。
  const gatePolicy = await read(`${REVIEW_RULES}/gate-policy.md`)
  assert.match(gatePolicy, /`gate-levels\.md`[^\n]*`user-prompt-contract\.md`[^\n]*由项目自行约定/)
  const grillCmd = await read('claude/commands/opsx/grill.md')
  assert.match(grillCmd, /`openspec-technical-review` 的 `shared\/phases\.md` 与 `shared\/gate-levels\.md`/)
  for (const sharedFile of [
    `${REVIEW_RULES}/gate-levels.md`,
    `${REVIEW_RULES}/user-prompt-contract.md`,
    `${REVIEW_RULES}/phases.md`,
  ]) {
    assert.ok((await read(sharedFile)).trim().length > 0, `共享规则文件不可读：${sharedFile}`)
  }
})
