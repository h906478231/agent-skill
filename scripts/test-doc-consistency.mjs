import { readFile, readdir } from 'node:fs/promises'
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

/** 从分级表中取 L1–L3 各自的纳入维度；「五维度全跑」视为全部维度。 */
function levelRoles(markdown) {
  const result = {}
  for (const level of ['L1', 'L2', 'L3']) {
    const row = markdown.split('\n').find(line => line.startsWith(`| **${level} `))
    assert.ok(row, `分级表缺少 ${level} 行`)
    const cell = row.split('|')[3]
    result[level] = cell.includes('五维度全跑') ? [...ROLE_KEYS] : ROLE_KEYS.filter(k => cell.includes(k))
  }
  return result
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
  assert.match(rules, /L2、L3[^\n]*命中升级信号的 MVP/)
  assert.match(rules, /L1[^\n]*未命中升级信号的 MVP/)
  assert.match(rules, /无数量对象/)
  assert.match(rules, /方案变更/)
  assert.match(await read('CONTEXT.md'), /运行假设）\*\*:\n[^\n]*用户、威胁模型、规模上限/)
})
test('运行假设：生成与更新入口引用事实源，不复制模板', async () => {
  for (const file of ['skills/openspec-explore/SKILL.md', 'skills/openspec-propose/SKILL.md', 'skills/openspec-update-change/SKILL.md', 'claude/commands/opsx/propose.md']) {
    const text = await read(file)
    assert.match(text, /operating-assumptions\.md/, file)
    assert.doesNotMatch(text, /(?:^|\n)## 运行假设\n/, file)
    assert.doesNotMatch(text, /(?:^|\n)- 用户：.*\n- 威胁模型：.*\n- 规模上限：/, file)
  }
})

test('运行假设：评审在分级后检查必选区块，单独入口沿用同一前置规则', async () => {
  const review = await read('skills/openspec-technical-review/SKILL.md')
  const precheck = review.split('5. 按「方案类型 × 升级信号」')[1]?.split('\n6.')[0]
  assert.ok(precheck, '没有找到评审前置校验第 5 步')
  assert.match(precheck, /运行假设[^\n]*L2、L3[^\n]*命中升级信号的 MVP/)
  assert.match(precheck, /operating-assumptions\.md[^\n]*停止[^\n]*\/opsx:update/)
  assert.match(await read('claude/commands/opsx/review.md'), /前置校验[^\n]*运行假设/)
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

test('运行假设修改：门禁策略、Step 3 与 update 只在放宽时全量重走，引用事实源不复制方向表', async () => {
  const policy = await read(`${REVIEW_RULES}/gate-policy.md`)
  const rerun = policy.split('## 2. 什么时候重走门禁')[1]?.split('\n## 3.')[0]
  assert.ok(rerun, '缺少第 2 节')
  assert.match(rerun, /^\|[^\n]*放宽运行假设[^\n]*\|[^\n]*\*\*全量重走\*\*/m)
  assert.match(rerun, /^\|[^\n]*措辞或收窄运行假设[^\n]*\|[^\n]*\*\*不重走\*\*/m)
  assert.match(rerun, /operating-assumptions\.md/)
  assert.doesNotMatch(rerun, /修改运行假设的任一行/)
  const finalize = policy.split('### 定稿前处理开放 finding\n')[1]?.split('\n### ')[0]
  assert.ok(finalize, '缺少定稿前处理开放 finding')
  const fixRow = finalize.split('\n').find(line => line.startsWith('| 修复 |'))
  assert.match(fixRow, /只收窄运行假设[^|]*条件落点/)
  assert.match(fixRow, /放宽运行假设时全量重走/)
  assert.match(finalize, /运行假设放宽[^\n]*全量重走[^\n]*优先于条件落点/)
  assert.doesNotMatch(finalize, /运行假设变化及依赖修改/)
  const step = (await read('skills/openspec-technical-review/SKILL.md')).split('### Step 3')[1].split('## 重走门禁')[0]
  assert.match(step, /运行假设放宽[^\n]*全量重审/)
  assert.match(step, /operating-assumptions\.md/)
  assert.doesNotMatch(step, /运行假设变化按方案变更登记/)
  for (const file of ['skills/openspec-update-change/SKILL.md', 'claude/commands/opsx/update.md']) {
    const register = (await read(file)).split('**规划登记（本仓自加）**')[1]?.split('\n')[0]
    assert.ok(register, `${file} 缺少规划登记`)
    assert.match(register, /operating-assumptions\.md[^\n]*放宽[^\n]*方案变更/, file)
    assert.match(register, /措辞[^\n]*收窄[^\n]*用户选择/, file)
    assert.doesNotMatch(register, /有变更时该批相关修改均登记为方案变更/, file)
  }
  for (const file of [`${REVIEW_RULES}/gate-policy.md`, 'skills/openspec-technical-review/SKILL.md', 'skills/openspec-update-change/SKILL.md', 'claude/commands/opsx/update.md']) {
    const text = await read(file)
    for (const table of DIRECTION_TABLES) assert.doesNotMatch(text, table, file)
  }
})

test('运行假设修改：第 5 节范围收窄判据包含用户选择的运行假设收窄', async () => {
  const policy = await read(`${REVIEW_RULES}/gate-policy.md`)
  const section = policy.split('## 5. 定稿与签字后修改')[1]?.split('\n## 6.')[0]
  assert.ok(section, '缺少第 5 节')
  assert.match(section, /^\| 范围收窄 \|[^\n]*用户选择的运行假设收窄[^\n]*operating-assumptions\.md/m)
})

test('运行假设修改：update 的规划登记引用事实源写措辞与收窄的说明，不只转述收窄', async () => {
  const section = (await read(OPERATING_ASSUMPTIONS)).split('## 修改运行假设\n')[1]?.split('\n## ')[0]
  assert.ok(section, '缺少「修改运行假设」一节')
  assert.match(section, /措辞由用户选择后[^\n]*「用户选择：」[^\n]*原值与新值[^\n]*含义不变的理由/)
  for (const file of ['skills/openspec-update-change/SKILL.md', 'claude/commands/opsx/update.md']) {
    const register = (await read(file)).split('**规划登记（本仓自加）**')[1]?.split('\n')[0]
    assert.ok(register, `${file} 缺少规划登记`)
    assert.match(register, /说明[^\n]*operating-assumptions\.md`「修改运行假设」/, file)
    assert.doesNotMatch(register, /收窄写原值、新值与触发阈值/, file)
  }
})

test('运行假设：技术评审与两轴质量角色引用 ADR-0016', async () => {
  const adr = /docs\/adr\/0016-review-threat-model-by-input-source\.md/
  const format = await read(`${REVIEW_RULES}/finding-format.md`)
  const section = format.split('## 运行假设与威胁模型\n')[1]?.split('\n## ')[0]
  assert.ok(section, '缺少运行假设与威胁模型一节')
  assert.match(section, adr)
  assert.match(section, /流程内 agent[^\n]*出错[^\n]*走捷径[^\n]*有意伪造/)
  assert.match(section, /外部输入[^\n]*对外发送[^\n]*攻击者/)
  for (const file of ['openspec-technical-review/roles/security.md', 'openspec-code-quality/roles/spec-fidelity.md', 'openspec-code-quality/roles/standards.md']) {
    assert.match(await read(`skills/${file}`), adr, file)
  }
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

test('触发方式：代码表只由硬规则 4 定义，两个附录只保留当轮', async () => {
  const formatFile = `${REVIEW_RULES}/finding-format.md`
  const format = await read(formatFile)
  const hardRule = format.split('### 4. ')[1]?.split('\n### ')[0]
  const codeRow = /^\| `\[T([1-4])\]` \|/gm
  assert.deepEqual([...hardRule.matchAll(codeRow)].map(match => match[1]), ['1', '2', '3', '4'])
  assert.match(hardRule, /Blocker 与 Major[^\n]*规模上限/)
  assert.match(hardRule, /Minor[^\n]*不要求/)
  for (const field of ['假设外观察', '建议']) assert.match(fencedBlock(format, '# <维度>评审'), new RegExp(`^## ${field}$`, 'm'))
  assert.match(format, /当轮[^\n]*不编号[^\n]*不跨轮累加/)
  assert.match(format, /维度结论[^\n]*不受[^\n]*附录影响/)
  for (const file of (await listFiles('skills/openspec-technical-review')).filter(file => file.endsWith('.md') && file !== formatFile)) {
    assert.equal([...(await read(file)).matchAll(codeRow)].length, 0, file)
  }
})

test('触发方式：角色先交待核对条目，汇总复核后再分流', async () => {
  const text = await read('skills/openspec-technical-review/SKILL.md')
  const [instruction, summary] = text.split('### Step 1')[1].split('### Step 2')
  assert.match(instruction, /缺码或错码[^\n]*待核对[^\n]*不先写入/)
  assert.match(summary, /先复核[^\n]*再按范围分流/)
  assert.match(summary, /足以阻断[^\n]*保持 `BLOCKED`/)
  assert.match(summary, /假设外观察[^\n]*建议[^\n]*不计入/)
  assert.doesNotMatch(text, /触发场景的问题降级为 Major/)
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

test('撤销：首次替换同时止住放行，核对同次决定后才清除', async () => {
  const policy = await read(`${REVIEW_RULES}/gate-policy.md`)
  const rules = policy.split('### 撤销处理决定\n')[1]?.split('\n## ')[0]
  assert.ok(rules, '缺少撤销格式')
  assert.match(rules, /首次[^\n]*BLOCKED[^\n]*待完成的撤销/)
  for (const expected of ['finding ID', '同次原决定', '完整原发现', '开放状态', '关联条件', '清除', '重新签字']) assert.ok(rules.includes(expected), expected)
  assert.match(await read('skills/openspec-finding-explain/SKILL.md'), /^## 重新打开的代价$/m)
  assert.match(await read('claude/commands/opsx/explain.md'), /重新打开的代价/)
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

test('处理记录：移到后续变更保留原发现和去向，也可撤销', async () => {
  const text = await read(`${REVIEW_RULES}/gate-policy.md`)
  assert.match(text, /移到后续变更[^\n]*deferred[^\n]*去向/)
  for (const term of ['决定人与日期', '捡起条件', '完整原发现']) assert.ok(text.includes(term))
  assert.match(text, /撤销风险接受、驳回或移到后续变更/)
  assert.match(await read('skills/openspec-finding-explain/SKILL.md'), /重新打开的代价[^]*deferred/)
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

test('阶段交接：两条入口共用保护，归档移动后才同步', async () => {
  const rules = await read(`${REVIEW_RULES}/phase6-verification.md`)
  assert.match(rules, /同一次保护[^\n]*报告版本[^\n]*同范围重算实现指纹/)
  assert.match(rules, /处理记录[^\n]*未撤销/)
  assert.match(rules, /移动成功并释放保护后执行[^\n]*resume-sync/)
  for (const name of ['apply', 'verify', 'archive', 'sync']) {
    const skill = { apply: 'apply-change', verify: 'verify-change', archive: 'archive-change', sync: 'sync-specs' }[name]
    for (const file of [`skills/openspec-${skill}/SKILL.md`, `claude/commands/opsx/${name}.md`]) {
      const text = await read(file)
      const subcommand = name === 'apply' ? 'admit' : name
      assert.ok(text.includes(`review-write.mjs ${subcommand}`), file)
      if (name === 'archive') assert.ok(text.indexOf('review-write.mjs archive') < text.indexOf('review-write.mjs resume-sync'), file)
    }
  }
})

const PLANNING_TIERS = '定稿与签字后修改'
const PLANNING_ROW = '| 序号 | 日期 | 轮次 | 文件:行号 | 关联 | 规划档位 | 说明 |'
const TIER_TABLE = '| 规划档位 | 判据 |'

/** 只读取事实源指定小节，不让其他章节中的同名词满足断言。 */
function planningTierPolicy(markdown) {
  const section = markdown.split(`## 5. ${PLANNING_TIERS}\n`)[1]?.split('\n## ')[0]
  assert.ok(section, `第 5 节缺少「${PLANNING_TIERS}」`)
  return section
}

test('规划档位：第 5 节定义四档、登记表与任务内容 SHA-256', async () => {
  const section = planningTierPolicy(await read(`${REVIEW_RULES}/gate-policy.md`))
  assert.ok(section.includes(PLANNING_ROW))
  const tiers = firstRun(section, TIER_TABLE, '|').split('\n').slice(1).map(row => row.split('|')[1].trim())
  assert.deepEqual(tiers, ['措辞', '条件落点', '范围收窄', '方案变更'])
  assert.match(section, /新增或删除的规划文件按已改变处理/)
  assert.match(section, /任务内容 SHA-256/)
  assert.match(section, /首个非空行[^\n]*基线任务数/)
  assert.match(section, /顶层任务项[^\n]*`- \[x\] `[^\n]*`- \[ \] `/)
  assert.match(section, /代码块中的示例[^\n]*原样保留/)
})

test('apply 把规划比较交给 plan-check，PASS 和用户确认后都使用原快照准入', async () => {
  const gate = await read(`${REVIEW_RULES}/apply-gate-check.md`)
  const snapshot = gate.indexOf('review-write.mjs snapshot')
  const planCheck = gate.indexOf('review-write.mjs plan-check')
  const admit = gate.indexOf('review-write.mjs admit')
  assert.ok(snapshot >= 0 && snapshot < planCheck && planCheck < admit)
  assert.match(gate, /`PASS`[^\n]*原快照[^\n]*`admit`/)
  assert.match(gate, /`NEED_CONFIRM`[^\n]*rowsToConfirm[^\n]*AskUserQuestion[^\n]*原快照[^\n]*`admit`/)
  assert.match(gate, /`BLOCKED`[^\n]*issues[^\n]*停止/)
  assert.match(gate, /禁止修改签字行/)
  assert.doesNotMatch(gate, /--confirm-token|比较集合取|^grep /m)
  const mirror = await read('claude/commands/opsx/apply.md')
  assert.match(mirror, /apply-gate-check\.md[^\n]*plan-check/)
  assert.doesNotMatch(mirror, /rowsToConfirm|NEED_CONFIRM|--confirm-token/)
})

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

test('规划登记：同轮登记、已核对版本按门禁规则写入', async () => {
  const policy = await read(`${REVIEW_RULES}/gate-policy.md`)
  assert.match(policy, /分发前[^\n]*固定[^\n]*登记基线序号/)
  assert.match(policy, /汇总[^\n]*转录[^\n]*不发布可签字裁决/)
  assert.match(policy, /全部差异[^\n]*逐处[^\n]*已核对版本/)
  assert.match(policy.split('## 6. 收敛检查')[1], /关闭 Blocker[^\n]*重算裁决[^\n]*已核对版本/)
  assert.match(policy.split('## 6. 收敛检查')[1], /首次[^\n]*READY_FOR_HUMAN_APPROVAL[^\n]*定稿轮/)
  const apply = await read('skills/openspec-apply-change/SKILL.md')
  assert.match(apply, /apply-gate-check\.md[^\n]*确认返回后[^\n]*首次写入前/)
})

test('规划登记：update 引用第 5 节，只为方案变更标记待评审', async () => {
  for (const file of ['skills/openspec-update-change/SKILL.md', 'claude/commands/opsx/update.md']) {
    const text = await read(file)
    assert.ok(text.includes('gate-policy.md` 第 5 节'), file)
    assert.ok(!text.includes(TIER_TABLE), file)
    assert.ok(/只在[^\n]*方案变更[^\n]*规划更新内容仍待技术评审和人工确认/.test(text), file)
  }
})

test('规划登记：verify 每次核对本次登记，不沿用旧报告', async () => {
  for (const file of ['skills/openspec-verify-change/SKILL.md', 'claude/commands/opsx/verify.md']) {
    const text = await read(file)
    const mode = text.split('**增量复核（')[1]?.split('**复用 Spec Fidelity')[0]
    assert.ok(mode, file)
    const rule = mode.split('\n').find(line => line.startsWith('   - **核对签字后规划修改登记**'))
    assert.ok(rule, `${file} 缺少独立于第 9 步的登记核对`)
    for (const term of ['增量', '全量', '只改规划', 'PASS', 'CRITICAL', '不沿用', 'phase6-verification.md']) {
      assert.ok(rule.includes(term), `${file} 缺少：${term}`)
    }
    assert.doesNotMatch(text.split(/^9\. /m)[1] ?? '', /核对签字后规划修改的档位/)
  }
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

test('定稿前处理：Step 3 先排除实质阻断，只引用处理表与推荐规则', async () => {
  const text = await read('skills/openspec-technical-review/SKILL.md')
  const step = text.split('### Step 3')[1].split('## 重走门禁')[0]
  assert.match(step, /实质 Blocker[^\n]*不询问开放 Major/)
  assert.match(step, /gate-policy\.md` 第 5 节/)
  assert.match(step, /先发布 `BLOCKED` 并释放保护/)
  assert.match(step, /运行假设放宽[^\n]*全量重审/)
  assert.doesNotMatch(step, /改变技术决策|推荐 risk accepted/)
})

test('建议新增机制的 Blocker 或 Major 必须写减法替代，既有检查例外', async () => {
  const format = await read(`${REVIEW_RULES}/finding-format.md`)
  const rules = format.split('### 减法替代')[1]?.split('\n##')[0] ?? ''
  assert.match(rules, /Blocker[^\n]*Major[^\n]*持久文件[^\n]*必须[^\n]*减法替代/)
  for (const direction of ['删除边缘能力', '收窄行为边界', '失败关闭']) assert.ok(rules.includes(direction), direction)
  assert.match(rules, /接受的代价/)
  assert.match(rules, /既有决策[^\n]*不要求/)
})

test('定稿前减法对比只询问新增机制，按顺序处理写入中断', async () => {
  const policy = await read(`${REVIEW_RULES}/gate-policy.md`)
  const rules = policy.split('### 定稿前闭环 Blocker 的减法对比')[1]?.split('\n##')[0] ?? ''
  assert.match(rules, /BLOCKED[^\n]*新增[^\n]*AskUserQuestion/)
  assert.match(rules, /新增机制[^\n]*减法替代[^\n]*用户选择后[^\n]*design\.md/)
  assert.match(rules, /不新增机制[^\n]*不额外询问/)
  assert.match(rules, /1\.[^\n]*rename[^\n]*只覆盖单个文件/)
  assert.match(rules, /2\.[^\n]*先写[^\n]*阻断标记[^\n]*最后写[^\n]*提交点[^\n]*半完成状态/)
  assert.match(rules, /3\.[^\n]*幂等重放[^\n]*由谁[^\n]*命令[^\n]*哈希或字段/)
  assert.match(rules, /测试 Seam 决策[^\n]*每两次写入之间各中断一次/)
  for (const file of ['skills/openspec-update-change/SKILL.md', 'claude/commands/opsx/update.md']) {
    const text = await read(file)
    assert.match(text, /gate-policy\.md`[^\n]*「定稿前闭环 Blocker 的减法对比」/, file)
    assert.doesNotMatch(text, /最后写[^\n]*提交点|每两次写入之间各中断一次/, file)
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

test('收敛检查：Step 3 给出三个不改方案的选项及重走范围', async () => {
  const text = await read('skills/openspec-technical-review/SKILL.md')
  const step = text.split('### Step 3')[1].split('## 重走门禁')[0]
  assert.ok(step.includes('gate-policy.md` 第 6 节'))
  for (const pattern of [/收窄范围[^\n]*不重走/, /移到后续变更[^\n]*不重走/, /risk accepted[^\n]*不重走/]) {
    assert.ok(pattern.test(step), `Step 3 缺少收敛选项：${pattern}`)
  }
  assert.doesNotMatch(step, /继续修复/)
})

test('目标关系：finding-format 定义三个前缀，gate-policy 不计入裁决并推荐移到后续变更', async () => {
  const format = await read(`${REVIEW_RULES}/finding-format.md`)
  for (const prefix of ['`[目标 N]`', '`[原有]`', '`[不命中]`']) assert.ok(format.includes(prefix), `finding-format.md 缺少前缀：${prefix}`)
  assert.match(format, /「不修的后果」[^\n]*目标关系前缀/)
  assert.match(format, /写不出 N 时不得写 `\[目标 N\]`/)
  assert.match(format, /旧报告没有前缀[^\n]*按 `\[目标 N\]` 处理/)
  assert.match(format.split('## 维度结论')[1], /未闭环 Blocker 的判据[^\n]*不含[^\n]*`\[不命中\]`[^\n]*`\[原有\]`/)
  const policy = await read(`${REVIEW_RULES}/gate-policy.md`)
  assert.match(policy.split('## 1. 门禁裁决')[1].split('\n## 2.')[0], /未闭环 Blocker[^\n]*不含[^\n]*`\[不命中\]`[^\n]*`\[原有\]`/)
  const finalize = policy.split('### 定稿前处理开放 finding')[1].split('\n### ')[0]
  assert.match(finalize, /询问每条开放 Major[^\n]*`\[不命中\]`[^\n]*`\[原有\]`[^\n]*Blocker/)
  assert.match(finalize, /^2\. [^\n]*`\[不命中\]`[^\n]*`\[原有\]`[^\n]*推荐移到后续变更/m)
  assert.match(finalize, /改选修复[^\n]*按 `\[目标 N\]` 的条目处理/)
  // quality R1 STD-03：第 5 节的推荐顺序也要写明第 3 轮起按第 6 节，不再推荐修复。
  assert.match(finalize, /第 3 轮起[^\n]*按第 6 节[^\n]*不提供「修复」/)
  // quality R1 SPEC-02：定稿前 `修复` 的后果写出原来就有的 Blocker 改选修复时重走。
  const finalizeCard = subsectionBody(sectionBody(await read(FINDING_CARD), '选项后果表'), '技术评审定稿前')
  assert.match(finalizeCard, /`修复`[^\n]*原来就有的 Blocker 改选修复时，回改方案并重走受影响的评审维度/)
  // quality R1 STD-04、SPEC-01：前缀只用于技术评审；Step 2 第 5、9 项按新判据。
  assert.match(format.split('\n## ')[0], /目标关系前缀[^\n]*只适用于技术评审|只适用于技术评审[^\n]*目标关系前缀/)
  const step2 = (await read('skills/openspec-technical-review/SKILL.md')).split('### Step 2')[1].split('### Step 3')[0]
  assert.match(step2.split('\n5. ')[1].split('\n6. ')[0], /不含[^\n]*`\[不命中\]`[^\n]*`\[原有\]`/)
  assert.match(step2.split('\n9. ')[1].split('\n10. ')[0], /`\[不命中\]`[^\n]*`\[原有\]`[^\n]*Blocker/)
  assert.match(await read(`${REVIEW_RULES}/mvp-review-standard.md`), /跨租户数据访问[^\n]*`\[原有\]`[^\n]*gate-policy\.md` 第 5 节/)
})

const MVP_LOCK = 'skills/openspec-explore/shared/mvp-lock.md'
const MVP_LOCK_REFERRERS = [
  'skills/openspec-explore/SKILL.md', 'claude/commands/opsx/explore.md',
  'skills/openspec-propose/SKILL.md', 'claude/commands/opsx/propose.md',
  'skills/openspec-update-change/SKILL.md', 'claude/commands/opsx/update.md',
]

test('MVP 锁：mvp-lock.md 定义模板、写入前对比与询问，各 skill 只引用', async () => {
  const lock = await read(MVP_LOCK)
  for (const line of ['## MVP 锁', '- 确认：', '- 文件上限：', '- 行数上限：', '- 统计起点：', '- 保留行为：', '- 调整记录：']) {
    assert.ok(lock.includes(line), `mvp-lock.md 缺少模板行：${line}`)
  }
  assert.match(lock, /git diff --numstat <统计起点>/)
  // quality R1 STD-01：累计改动要计入未跟踪的新文件，两条命令都排除 openspec/。
  for (const cmd of ["git diff --numstat <统计起点> -- . ':(exclude)openspec'", "git ls-files --others --exclude-standard -- . ':(exclude)openspec'"]) assert.ok(lock.includes(cmd), `mvp-lock.md 缺少统计命令：${cmd}`)
  assert.ok(lock.includes('| 锁的原文 | 拟写内容 | 超出量 |'), 'mvp-lock.md 缺少差异表头')
  for (const option of ['同意超出', '按锁收回']) assert.ok(lock.includes(`\`${option}\``), `mvp-lock.md 缺少选项：${option}`)
  assert.match(lock, /没有 MVP 锁时[^\n]*不对比/)
  // limit-mvp-lock-total-lines：行数上限只限总行数，原地修改计 2 行，旧格式按 A + B 读，写锁时留 1.5 倍余量，apply 首个任务之前先估算。
  assert.ok(lock.includes('- 行数上限：<N> 行（新增 + 删除，'), 'mvp-lock.md 的行数上限不是总行数')
  assert.match(lock, /原地修改一行计 2 行/)
  assert.match(lock, /`\+<A>\/−<B>`[^\n]*A \+ B/)
  assert.match(lock, /1\.5 倍[^\n]*向上取整/)
  assert.match(lock.split('\n').find(line => line.startsWith('| apply |')) ?? '', /首个任务写代码之前[^|]*估算全部未勾选任务/, 'mvp-lock.md 的 apply 行缺少首个任务之前的估算')
  for (const file of MVP_LOCK_REFERRERS) {
    const text = await read(file)
    assert.match(text, /mvp-lock\.md/, `${file} 没有引用 mvp-lock.md`)
    assert.ok(!text.includes('- 统计起点：<'), `${file} 复制了 MVP 锁模板`)
  }
  const standard = await read(`${REVIEW_RULES}/mvp-review-standard.md`)
  assert.match(standard, /MVP 锁[^\n]*调整记录[^\n]*Blocker/)
  assert.match(standard, /没有 MVP 锁时[^\n]*design\.md 中承诺的 MVP 范围/)
})

// mvp-lock-owner-picks-and-estimate D1、D2：原话与保留行为写出处，agent 提议的保留行为由用户勾选才写入锁。
test('MVP 锁：原话与保留行为写出处，agent 提议的保留行为由用户勾选', async () => {
  const lock = await read(MVP_LOCK)
  for (const line of ['原话「<用户原文>」（<出处>）', '1. <现有行为原文>（<出处>）']) assert.ok(lock.includes(line), `mvp-lock.md 模板缺少出处：${line}`)
  assert.match(lock, /agent 认为要保留的行为[^\n]*逐条列出[^\n]*用户勾选的才写入/)
  assert.match(lock, /「确认」的原话只写用户原文，转达者[^\n]*不写成原话/)
  for (const file of ['skills/openspec-propose/SKILL.md', 'claude/commands/opsx/propose.md']) assert.match((await read(file)).split('\n').find(line => line.includes('**MVP 锁（本仓自加')) ?? '', /agent 提议的保留行为[^\n]*定稿提问中逐条询问/, file)
})

// mvp-lock-owner-picks-and-estimate D3–D5：写码前估算写入 tasks.md，评审版本不受估算行影响，verify 写估算对比。
test('MVP 锁：写码前估算写入 tasks.md，verify 写估算对比', async () => {
  const format = '`写码前估算：文件 <X> 个，行数 <Y> 行（YYYY-MM-DD 首次 apply）`'
  for (const file of [MVP_LOCK, 'skills/openspec-apply-change/SKILL.md', 'claude/commands/opsx/apply.md']) assert.ok((await read(file)).includes(`基线任务数行的下一行写 ${format}`), `${file} 缺少估算行的写法`)
  assert.match(await read(`${REVIEW_RULES}/gate-policy.md`), /紧接的下一行符合 `写码前估算：文件 N 个，行数 M 行（YYYY-MM-DD 首次 apply）` 格式时，一并移除/)
  for (const file of ['skills/openspec-verify-change/SKILL.md', 'claude/commands/opsx/verify.md']) assert.match(await read(file), /\*\*MVP 锁估算对比（本仓自加，不视同 Blocker）\*\*[^\n]*`写码前估算：`[^\n]*\(实际 − 估算\) ÷ 估算[^\n]*不适用：`tasks\.md` 没有写码前估算行[^\n]*不记 CRITICAL，不改变 `Verify-Verdict`/, file)
})

test('规划膨胀：propose 写首版规模行，update 在 apply 之前超过 2 倍时提示拆分', async () => {
  for (const file of ['skills/openspec-propose/SKILL.md', 'claude/commands/opsx/propose.md', 'claude/commands/opsx/ff.md']) assert.match(await read(file), /一级标题的下一行写 `首版规模：design\.md <N> 行，任务 <M> 项（YYYY-MM-DD propose）`/, file)
  for (const file of ['skills/openspec-update-change/SKILL.md', 'claude/commands/opsx/update.md']) assert.match(await read(file), /没有基线任务数行、有 `首版规模[^\n]*`design\.md` 行数[^\n]*checkbox 数[^\n]*大于首版的 2 倍[^\n]*同一弹窗/, file)
  const update = await read('skills/openspec-update-change/SKILL.md')
  assert.match(update, /`继续当前变更`[^\n]*有 `review-summary\.md` 时写「到第 3 轮冻结前预计再审 <3 − 已完成轮数，至少 1> 轮」，没有时写「不涉及评审」/)
  assert.match(update, /两种行都没有时跳过本检查/)
})

test('apply 后拆分：只扣除有用户选择依据的原范围质量修复', async () => {
  const update = (await read('skills/openspec-update-change/SKILL.md')).split('**范围扩展拆分提示')[1].split('\n5.')[0]
  assert.match(update, /T − N − E > N × 50%/)
  assert.match(update, /首次 apply 后新增[\s\S]*原范围[\s\S]*用户明确选择[\s\S]*证据不足[\s\S]*照常计入/)
  assert.match(update, /续跑必须核对 `review-summary\.md`[^\n]*条件落点[^\n]*登记缺失或不对应[^\n]*照常计入[^\n]*discussion-log\.md[^\n]*只补回复出处[^\n]*拟写登记不能代替用户回复/)
  assert.match(update, /N=1[^\n]*原范围修复不提示[^\n]*普通任务或缺证据的修复仍提示[^\n]*N=2[^\n]*恰为 50% 不提示/)
  assert.match(update, /新增一个能力[^\n]*\n[^\n]*新增一个顶层模块/)
  const quality = await read(QUALITY_SKILL)
  assert.match(quality, /逐项核对[^\n]*不完整[^\n]*之前或同批[^\n]*只按用户实际回复补齐[^\n]*discussion-log\.md[^\n]*问题编号[^\n]*修复[^\n]*出处[^\n]*对应任务/)
  for (const file of ['claude/commands/opsx/update.md', 'skills/openspec-apply-change/SKILL.md', 'claude/commands/opsx/apply.md', PROCESS_DOC]) {
    const line = (await read(file)).split('\n').find(row => row.includes('基线任务数') && row.includes('范围扩展拆分提示')) ?? ''
    assert.match(line, /openspec-update-change[^\n]*范围扩展拆分提示/, file)
    assert.doesNotMatch(line, /50%|比较当前 checkbox 总数/, file)
  }
})

// add-progress-summary-column：propose 的 3 个副本在 proposal 产物规则中写一句话摘要行，进度视图的「做什么」列读这一行。
test('一句话摘要：propose 的 3 个副本写出摘要行的格式、位置与云舟任务行的先后', async () => {
  for (const file of ['skills/openspec-propose/SKILL.md', 'claude/commands/opsx/propose.md', 'claude/commands/opsx/ff.md']) {
    const line = (await read(file)).split('\n').find(text => text.includes('`> 一句话：<本变更做什么，不超过 30 字>`'))
    assert.ok(line, `${file} 缺少一句话摘要行规则`)
    assert.match(line, /`## Why` 之前[^\n]*`云舟任务：<taskId>`[^\n]*之后/, `${file} 没有写摘要行的位置`)
    // fix-progress-summary-leftovers SPEC-01：云舟任务关联写出完整顺序，不再写「空一行后再写 ## Why」。
    const yunzhou = (await read(file)).split('\n').find(text => text.includes('云舟任务关联'))
    assert.match(yunzhou, /空一行写一句话摘要行，再空一行写 `## Why`/, `${file} 的云舟任务关联没有写出摘要行的顺序`)
  }
})

test('范围约束：apply 两个副本写出 MVP 锁对比、不自行采纳评审内容与新写法查先例', async () => {
  for (const file of ['skills/openspec-apply-change/SKILL.md', 'claude/commands/opsx/apply.md']) {
    const text = await read(file)
    const block = text.split('**范围约束（本仓自加')[1]?.split('\n\n')[0] ?? ''
    assert.ok(block, `${file} 缺少「范围约束」段落`)
    assert.match(block, /mvp-lock\.md`「写入前对比」[^\n]*未跟踪的新文件/, `${file} 缺少 MVP 锁对比`)
    assert.match(block, /首个任务写代码之前[^\n]*估算全部未勾选任务[^\n]*不写任何任务的代码/, `${file} 缺少首个任务之前的估算`)
    assert.match(block, /不自行采纳不计入裁决的评审内容[^\n]*「建议」与「假设外观察」[^\n]*Minor[^\n]*`deferred`、`risk-accepted` 或 `false-positive`/, `${file} 缺少不计入裁决的三类内容`)
    assert.match(block, /「不采纳」[^\n]*「先用 `\/opsx:update` 写入规划」/, `${file} 缺少采纳询问的两个选项`)
    assert.match(block, /`git grep`[^\n]*有先例时[^\n]*`文件:行号`[^\n]*没有先例时暂停/, `${file} 缺少查先例规则`)
    assert.match(text, /Pause if[\s\S]*「范围约束」/, `${file} 的 Pause if 没有引用「范围约束」`)
  }
})

test('quality 修复：有技术评审时写明条件落点，经 update 同批写入修复任务与登记', async () => {
  const QUALITY_FIX_NOTE = '用户选择：quality <finding ID> 修复'
  const step6 = (await read(QUALITY_SKILL)).split('\n### Step 6')[1].split('\n## 裁决与闭环')[0]
  const fixRow = step6.split('\n').find(line => line.startsWith('| `修复`，A、B、C1'))
  assert.ok(fixRow, 'Step 6 缺少 A、B、C1 的修复写入行')
  assert.match(fixRow, /没有 `review-summary\.md` 时[^|]*`tasks\.md` 新增未勾选任务/)
  assert.match(fixRow, /有 `review-summary\.md` 时[^|]*不写 `tasks\.md`[^|]*`\/opsx:update/)
  assert.match(step6, /有 `review-summary\.md` 时[^\n]*`修复`[^\n]*条件落点[^\n]*不重走/)
  const categories = tableRows(sectionBody(await read(DUAL_AXIS_RULES), '根因类别'), '| 类别 | 选项 | 选择修复后的动作 |')
  assert.match(categories.find(row => row[0] === 'A、B、C1')[2], /有 `review-summary\.md` 时[^|]*`\/opsx:update`[^|]*条件落点/)
  const card = subsectionBody(sectionBody(await read(FINDING_CARD), '选项后果表'), '质量评审收尾：A、B、C1')
  assert.match(tableRows(card, '| 选项 | 选完后流程走哪一步 |')[0][1], /有技术评审时[^|]*条件落点[^|]*不重走[^|]*\/opsx:update/)
  for (const file of ['skills/openspec-update-change/SKILL.md', 'claude/commands/opsx/update.md']) {
    const text = await read(file)
    assert.ok(text.includes(QUALITY_FIX_NOTE), `${file} 没有写 quality 修复选择的登记说明`)
    assert.match(text, /规划登记[^\n]*quality[^\n]*修复[^\n]*条件落点/, `${file} 的规划登记没有列出 quality 的修复选择`)
  }
  assert.match(await read('claude/commands/opsx/quality.md'), /review-summary\.md[^\n]*修复[^\n]*\/opsx:update/)
})

test('签字读取规则：gate-policy 定义行首键名与最后一行，apply 走脚本', async () => {
  const policy = await read(`${REVIEW_RULES}/gate-policy.md`)
  for (const word of ['行首', '最后一行']) assert.ok(policy.includes(word), `缺少读取规则：${word}`)
  assert.match(await read(`${REVIEW_RULES}/apply-gate-check.md`), /plan-check[^\n]*裁决[^\n]*签字/)
})

test('签字写入规则：人工确认区在最后，正文不写行首引用，不生成独立签字示例', async () => {
  for (const [file, item] of [
    ['skills/openspec-technical-review/shared/gate-policy.md', '- 写入规则：'],
    ['skills/openspec-technical-review/SKILL.md', '**人工确认区**：'],
    ['skills/openspec-technical-review/technical-review-gate.workflow.js', ') 人工确认区：'],
  ]) {
    const line = (await read(file)).split('\n').find(value => value.includes(item))
    assert.ok(line, `${file} 缺少人工确认区写入规则`)
    for (const rule of [
      '人工确认区是最后一节',
      '正文引用这几行时不从行首写起',
      '不生成独立签字示例',
      '代码块和 HTML 注释也不例外',
      '签字说明使用普通文字',
      '只在人工确认区保留待用户填写的签字行',
    ]) {
      assert.ok(line.includes(rule), `${file} 缺少写入规则：${rule}`)
    }
  }
})

test('签字操作说明：流程文档与集成指南均说明签字行从行首写起', async () => {
  const processDoc = await read(PROCESS_DOC)
  const format = processDoc.split('**签字格式**：')[1]?.split('\n---')[0]
  assert.ok(format, `${PROCESS_DOC} 缺少签字格式`)
  for (const word of ['行首', '最后一行']) assert.ok(format.includes(word), `${PROCESS_DOC} 的签字格式缺少：${word}`)
  const guideFile = 'docs/devops-openspec-integration-guide.md'
  const troubleshooting = (await read(guideFile)).split('### 问题：人工签字后重新运行仍提示未通过')[1]?.split('\n### ')[0]
  assert.ok(troubleshooting?.includes('签字行没有从行首写起'), `${guideFile} 缺少签字行位置的排错原因`)
})

test('分级维度：gate-levels.md、workflow 脚本常量、流程文档三处一致', async () => {
  const [source, doc, workflow] = await Promise.all([
    read(GATE_LEVELS),
    read(PROCESS_DOC),
    read('skills/openspec-technical-review/technical-review-gate.workflow.js'),
  ])
  const expected = levelRoles(source)
  const literal = workflow.match(/const LEVEL_ROLES = (\{[\s\S]*?\n\})/)
  assert.ok(literal, 'workflow 脚本缺少 LEVEL_ROLES 常量')
  const constant = Function(`return ${literal[1]}`)()
  for (const level of Object.keys(expected)) {
    assert.deepEqual([...constant[level]].sort(), [...expected[level]].sort(), `workflow LEVEL_ROLES.${level} 与 gate-levels.md 不一致`)
  }
  assert.deepEqual(levelRoles(doc), expected, '流程文档「分级对照表」与 gate-levels.md 不一致')
})

test('分级按行为增量判定，完整方案叠加信号并约束跳过维度', async () => {
  const rules = await read(GATE_LEVELS)
  assert.match(rules, /本次新增或修改的行为/)
  assert.match(rules, /背景[^\n]*历史[^\n]*未修改[^\n]*不算命中/)
  assert.match(rules, /拿不准[^\n]*按命中处理/)
  assert.match(rules, /修复型变更[^\n]*本次[^\n]*不自动继承[^\n]*L3/)
  assert.match(rules, /命中[^\n]*基础等级至少为 L2[^\n]*并集/)
  assert.match(rules, /`addRoles`[^\n]*全部信号映射维度[^\n]*含已在基础等级内/)
  const guards = rules.split('### 跳过无审查对象的维度')[1]?.split('\n##')[0] ?? ''
  assert.match(guards, /非空[^\n]*客观理由/)
  assert.match(guards, /至少保留 1 个维度/)
  assert.match(guards, /禁止跳过[^\n]*信号映射维度/)
  assert.match(guards, /overview\.md[^\n]*review-summary\.md[^\n]*完整的信号映射维度清单/)
  assert.match(guards, /不改变[^\n]*双轴评审/)
})

test('分级入口引用行为增量判据，不另写分级表', async () => {
  for (const file of ['skills/openspec-technical-review/SKILL.md', 'claude/commands/opsx/review.md',
    'skills/openspec-propose/SKILL.md', 'claude/commands/opsx/propose.md']) {
    const text = await read(file)
    assert.match(text, /行为增量[^\n]*gate-levels\.md|gate-levels\.md[^\n]*行为增量/, file)
    assert.doesNotMatch(text, /^\| \*\*L[0-3] /m, file)
  }
})

test('技术评审重走：完整方案的两种示例都保留已确认的分级参数', async () => {
  const skill = await read('skills/openspec-technical-review/SKILL.md')
  const section = skill.split('\n## 重走门禁')[1]?.split('\n## ')[0] ?? ''
  assert.match(section, /本轮已确认[^\n]*`addRoles`[^\n]*`skipRoles`/)
  const examples = [...section.matchAll(/^\- \*\*(?:全量|增量)重走\*\*：Workflow `([^`]+)`/gm)]
  assert.equal(examples.length, 2)
  const [full, incremental] = examples.map(([, json]) => JSON.parse(json))
  assert.ok(full.addRoles?.length)
  assert.ok(Object.values(full.skipRoles ?? {}).some(reason => reason.trim()))
  assert.equal(full.roles, undefined)
  const { roles, ...scope } = incremental
  assert.ok(roles?.length)
  assert.deepEqual(scope, full)
  const command = await read('claude/commands/opsx/review.md')
  assert.match(command, /`--roles[^\n]+本轮已确认[^\n]+「重走门禁」/)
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

test('finding 字段数：各文档写的数量与 finding-format.md 一致', async () => {
  const format = await read('skills/openspec-technical-review/shared/finding-format.md')
  const declared = format.match(/\*\*(\d+) 个字段\*\*/)
  assert.ok(declared, 'finding-format.md 缺少「**N 个字段**」声明')
  const files = [
    ...(await readdir(new URL('../workflow/', import.meta.url))).filter(f => f.endsWith('.md')).map(f => `workflow/${f}`),
    ...(await readdir(new URL('../docs/', import.meta.url))).filter(f => f.endsWith('.md')).map(f => `docs/${f}`),
    'README.md',
    'skills/openspec-finding-explain/SKILL.md',
  ]
  for (const file of files) {
    const lines = (await read(file)).split('\n')
    lines.forEach((line, i) => {
      if (!/finding/i.test(line)) return
      for (const m of line.matchAll(/(\d+)\s*个字段/g)) {
        assert.equal(m[1], declared[1], `${file}:${i + 1} 写的是 ${m[1]} 个字段，事实源为 ${declared[1]} 个`)
      }
    })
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
const CHANGE_RULE_REFERRERS = [
  'skills/openspec-apply-change/SKILL.md',
  'claude/commands/opsx/apply.md',
  'skills/openspec-code-quality/SKILL.md',
  'skills/openspec-code-quality/shared/dual-axis-review.md',
  'skills/openspec-technical-review/shared/closed-loop-verification.md',
  'claude/commands/opsx/quality.md',
  PROCESS_DOC,
]

/** 概述登记要点的 skill、命令副本与流程文档：必须写到登记指纹，同一文件再次修改要新增一行（design D1）。 */
const LEDGER_FINGERPRINT_REFERRERS = ['skills/openspec-apply-change/SKILL.md', 'claude/commands/opsx/apply.md', PROCESS_DOC]

test('实现后修改登记：事实源的档位与登记表标题、列和门禁脚本一致', async () => {
  const rules = await read(CHANGE_RULES)
  const gate = await read('skills/openspec-technical-review/scripts/implementation-gate.mjs')
  const tiers = [...gate.match(/const CHANGE_TIERS = \[([^\]]*)\]/)[1].matchAll(/'([^']+)'/g)].map(m => m[1])
  const title = gate.match(/const CHANGE_LEDGER_TITLE = '([^']+)'/)[1]
  assert.deepEqual(tiers, ['非行为', '仅测试', '等价', '行为'])
  assert.ok(rules.includes(`## ${title}\n`), `事实源缺少登记表标题 ## ${title}`)
  assert.ok(rules.includes('| 编号 | 文件 | 提交 | 登记指纹 | 档位 | 判定依据 | 验证 | 判定人 | 日期 |'), '事实源缺少登记表表头')
  // 门禁脚本按登记指纹核对登记之后是否又有修改，旧规则「同一文件再次修改时不新增一行」不再成立。
  assert.ok(!rules.includes('不新增一行'), '事实源仍写「同一文件再次修改时不新增一行」')
  for (const tier of tiers) {
    const rows = rules.split('\n').filter(line => line.startsWith(`| \`${tier}\` |`))
    assert.equal(rows.length, 2, `事实源「四档判定」与「各档最少动作」应各有一行 ${tier}`)
  }
  const missing = []
  for (const file of LEDGER_FINGERPRINT_REFERRERS) {
    if (!(await read(file)).includes('登记指纹')) missing.push(file)
  }
  assert.deepEqual(missing, [], '以下文件概述登记要点但没有写登记指纹')
})

test('实现后修改登记：各阶段规则引用事实源，不再要求门禁外提交只能新增任务', async () => {
  const missing = []
  const stale = []
  for (const file of CHANGE_RULE_REFERRERS) {
    const text = await read(file)
    if (!text.includes('post-implementation-changes.md')) missing.push(file)
    text.split('\n').forEach((line, i) => {
      // 旧规则只有「新增任务」一种登记方式；新规则按档位登记，行为档位才新增任务，因此同一行必然写到档位。
      if (/门禁外提交/.test(line) && /(?:新增|登记)(?:一个)?任务/.test(line) && !line.includes('档位')) stale.push(`${file}:${i + 1}`)
    })
  }
  assert.deepEqual(missing, [], `以下文件未引用 ${CHANGE_RULES}`)
  assert.deepEqual(stale, [], `以下位置仍是「门禁外提交先登记任务」的旧规则：\n${stale.join('\n')}`)
})

/**
 * classify 的登记判定与 issues 分类（STD-11）。
 * 登记流程读事实源「何时登记」，apply、verify 查 classify 输出时读 slice-evidence.md「命令级校验」，两处各写一遍。
 * 保留两处，由本测试逐句比较登记条件与两类 issues 的整句：只改一处而另一处没跟上时测试失败。
 * 比较范围之外的句子（如事实源的「用登记指纹核对」、slice-evidence.md 的「档位取最高档位」）允许只写在一处。
 */
const LEDGER_RULE_SECTIONS = [
  [CHANGE_RULES, '何时登记'],
  ['skills/openspec-apply-change/shared/slice-evidence.md', '命令级校验'],
]
/** 两处必须逐字相同的文字；第 1 个捕获组是比较的内容，列表项的缩进与「- 」不计入。 */
const LEDGER_RULE_PARTS = [
  ['登记条件', /(`other` 中的文件算登记：[^\n]*?能证明登记。)/],
  ['行级问题', /^\s*- (行级问题：.*)$/m],
  ['文件级问题', /^\s*- (文件级问题：.*)$/m],
]
/** 比较的文字中必须含有的 3 句关键口径，防止两处同时删掉同一句。 */
const LEDGER_RULE_SENTENCES = [
  ['只有档位不是 `非行为` 的合法行能证明登记', /只有档位不是 `非行为` 的合法行能证明登记/],
  ['行级问题……只写登记编号与原因', /行级问题：[^\n]*只写登记编号与原因/],
  ['文件级问题：只写给列入 `unregistered` 的文件', /文件级问题：只写给列入 `unregistered` 的文件/],
]

/** 取二级标题 heading 的小节正文，到下一个二级标题为止。 */
function sectionBody(markdown, heading) {
  const rest = markdown.split(`\n## ${heading}\n`)[1]
  assert.ok(rest, `缺少小节：## ${heading}`)
  return rest.split('\n## ')[0]
}

test('实现后修改登记：「何时登记」与「命令级校验」的登记判定与 issues 分类逐句相同', async () => {
  const [source, copy] = await Promise.all(LEDGER_RULE_SECTIONS.map(async ([file, heading]) => {
    const body = sectionBody(await read(file), heading)
    return Object.fromEntries(LEDGER_RULE_PARTS.map(([label, pattern]) => {
      const match = body.match(pattern)
      assert.ok(match, `${file}「${heading}」缺少${label}`)
      return [label, match[1].split(/(?<=。)/)]
    }))
  }))
  for (const [label] of LEDGER_RULE_PARTS) {
    assert.deepEqual(copy[label], source[label], `「${label}」在两个小节中不是逐字相同`)
  }
  const text = Object.values(source).flat().join('')
  for (const [label, pattern] of LEDGER_RULE_SENTENCES) assert.match(text, pattern, `比较的文字中缺少：${label}`)
})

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
const listItem = prefix => text => {
  const lines = text.split('\n')
  const start = lines.findIndex(line => line.startsWith(prefix))
  if (start < 0) return undefined
  let end = start + 1
  while (end < lines.length && /^\s+\S/.test(lines[end])) end++
  return lines.slice(start, end).join('\n')
}
/** 判断方法的事实源：登记步骤第 6 步。用具名常量取，数组顺序改变时检查对象不变（STD-13）。 */
const TASK_EXEMPTION_SOURCE = [CHANGE_RULES, '登记步骤第 6 步', listItem('6. 再次运行 `classify`')]
const TASK_EXEMPTION_SITES = [
  TASK_EXEMPTION_SOURCE,
  ['skills/openspec-code-quality/SKILL.md', '前置', text => sectionBody(text, '前置')],
  ['claude/commands/opsx/quality.md', '重跑前的 classify', listItem('- 重跑前先运行')],
  ['skills/openspec-technical-review/shared/closed-loop-verification.md', '门禁外提交', listItem('- **门禁外提交**')],
]
const TASK_EXEMPTION_PHRASES = ['只在新增并已勾选的任务内修改', '勾选之后又有修改时照常登记', '对应不上或拿不准时照常登记']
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
const TASK_EXEMPTION_METHOD = {
  required: ['逐处核对', 'git diff -U0', '每个 `@@` 区块算一处'],
  forbidden: '勾选时切片证据',
  referrerForbidden: '修改前指纹的 sha',
}

test('实现后修改登记：新增任务内修改的登记豁免在事实源与重跑判定中都限定为「只在」任务内修改', async () => {
  const problems = []
  let step
  for (const site of TASK_EXEMPTION_SITES) {
    const [file, label, pick] = site
    const text = await read(file)
    const region = pick(text)
    assert.ok(region, `${file} 缺少「${label}」`)
    if (site === TASK_EXEMPTION_SOURCE) step = region
    else if (text.includes(TASK_EXEMPTION_METHOD.referrerForbidden)) {
      problems.push(`${file}：复制了第 6 步的命令（含「${TASK_EXEMPTION_METHOD.referrerForbidden}」）`)
    }
    for (const phrase of TASK_EXEMPTION_PHRASES) {
      if (!region.includes(phrase)) problems.push(`${file}「${label}」：${phrase}`)
    }
    if (text.includes(TASK_EXEMPTION_METHOD.forbidden)) problems.push(`${file}：仍写「${TASK_EXEMPTION_METHOD.forbidden}」`)
  }
  const [file, label] = TASK_EXEMPTION_SOURCE
  for (const phrase of TASK_EXEMPTION_METHOD.required) {
    if (!step.includes(phrase)) problems.push(`${file}「${label}」：${phrase}`)
  }
  assert.deepEqual(problems, [], '以下位置的登记豁免口径与登记步骤第 6 步不一致')
})

test('沿用轮：Carried Axis 写法在规则、skill、命令副本与流程文档中与门禁脚本一致', async () => {
  const gate = await read('skills/openspec-technical-review/scripts/implementation-gate.mjs')
  const key = gate.match(/const CARRIED_AXIS_KEY = '([^']+)'/)[1]
  const value = gate.match(/const CARRIABLE_AXIS = Object\.freeze\(\{ value: '([^']+)'/)[1]
  const line = `${key}: ${value}`
  const missing = []
  for (const file of ['skills/openspec-code-quality/shared/dual-axis-review.md', 'skills/openspec-code-quality/SKILL.md',
    'claude/commands/opsx/quality.md', PROCESS_DOC]) {
    if (!(await read(file)).includes(line)) missing.push(file)
  }
  assert.deepEqual(missing, [], `以下文件缺少沿用轮写法 ${line}`)
})

/**
 * 勾选项的阶段边界（tier-post-implementation-changes D6）。
 * task-slicing.md 是排除清单的唯一事实源；写入或修改 tasks 的入口按清单自查，verify 把 taskIssues 记为 CRITICAL。
 * 「发布前三问」增加第 4 问后改名为「发布前四问」，旧名不得残留。
 */
const TASK_RULES = 'skills/openspec-propose/shared/task-slicing.md'
/** verify 的规则文件：除引用排除清单外，还要写 taskIssues 的处理。 */
const TASK_ISSUE_REFERRERS = [
  'skills/openspec-verify-change/SKILL.md',
  'claude/commands/opsx/verify.md',
  'skills/openspec-technical-review/shared/implementation-gate-check.md',
]
const TASK_RULE_REFERRERS = [
  'skills/openspec-propose/SKILL.md',
  'claude/commands/opsx/propose.md',
  'claude/commands/opsx/ff.md',
  'skills/openspec-update-change/SKILL.md',
  'claude/commands/opsx/update.md',
  ...TASK_ISSUE_REFERRERS,
]

test('排除清单：task-slicing.md 列出 E1–E9 及去处，写入 tasks 的入口与 verify 引用排除清单', async () => {
  const rules = await read(TASK_RULES)
  const rows = rules.split('\n').filter(line => /^\| E\d \|/.test(line))
  assert.deepEqual(rows.map(line => line.slice(2, 4)), ['E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'E7', 'E8', 'E9'])
  for (const row of rows) {
    const cells = row.split('|').slice(1, -1).map(cell => cell.trim())
    assert.ok(cells.length === 3 && cells.every(Boolean), `排除清单行应有编号、内容与去处三列：${row}`)
  }
  assert.ok(rules.includes('## 发布前四问'), `${TASK_RULES} 缺少「发布前四问」`)
  const missing = []
  for (const file of TASK_RULE_REFERRERS) {
    if (!(await read(file)).includes('排除清单')) missing.push(file)
  }
  assert.deepEqual(missing, [], '以下文件未引用排除清单')
  const noTaskIssues = []
  for (const file of TASK_ISSUE_REFERRERS) {
    if (!(await read(file)).includes('taskIssues')) noTaskIssues.push(file)
  }
  assert.deepEqual(noTaskIssues, [], '以下 verify 规则未写 taskIssues 的处理')
  const stale = await findStale([...AGENT_READ_DIRS, 'workflow'], /\.md$/, [/三问/])
  assert.deepEqual(stale, [], `以下位置仍写「三问」：\n${stale.join('\n')}`)
})

/**
 * verify 直接核对评审条件（tier-post-implementation-changes D4、D7）。
 * verify 不再先刷新 overview：条件以 review-summary.md 为准，结果写进 verification.md「评审条件」，archive 读取该小节。
 * 条件只需修改规划产物时，可以映射到 `<文件>:<行号>` 闭环；任务与行号都没有时才视同 Blocker。
 */
const VERIFY_REPORT_FILES = ['skills/openspec-verify-change/SKILL.md', 'claude/commands/opsx/verify.md']
const ARCHIVE_FILES = ['skills/openspec-archive-change/SKILL.md', 'claude/commands/opsx/archive.md']
const CONDITION_COLUMNS = '| 条件 | 映射任务或行号 | 状态 |'
const LINE_REFERENCE = '<文件>:<行号>'
/** 条件清单表格的列名必须为「对应任务或行号」的文件：技术评审 SKILL.md Step 2 与它的 workflow 副本。 */
const CONDITION_COLUMN_FILES = [
  'skills/openspec-technical-review/SKILL.md',
  'skills/openspec-technical-review/technical-review-gate.workflow.js',
]
/** 写有「有条件通过」条件映射规则的文件：design D7 列出的 5 个文件与同步文件，以及该规则在其他 skill、命令副本与流程文档中的副本。 */
const CONDITION_MAPPING_FILES = [
  'skills/openspec-technical-review/shared/gate-policy.md',
  ...CONDITION_COLUMN_FILES,
  'skills/openspec-code-quality/shared/dual-axis-review.md',
  'skills/openspec-technical-review/shared/phase6-verification.md',
  TASK_RULES,
  'skills/openspec-code-quality/SKILL.md',
  'skills/openspec-technical-review/shared/finding-format.md',
  'skills/openspec-change-overview/shared/phase3-gate.md',
  'skills/openspec-change-overview/SKILL.md',
  'claude/commands/opsx/overview.md',
  'claude/commands/opsx/quality.md',
  PROCESS_DOC,
  'workflow/quickstart-guide.md',
]
/** verify 之前刷新 overview、按 overview 条件矩阵核对的旧写法。 */
const STALE_REFRESH = [
  /verify`?\s*(?:之前|前)刷新/,
  /^\|\s*`\/opsx:verify` 之前\s*\|/,
  /先(?:跑|运行)[^。；\n]*\/opsx:overview/,
  /先刷新条件矩阵/,
  /核对条件矩阵/,
  /(?:用|按)\s*`?overview\.md`?\s*(?:的)?条件矩阵/,
  /用其条件矩阵/,
  /`overview\.md` 条件矩阵中标/,
]
/** 条件只能映射到任务的旧写法。 */
const STALE_MAPPING = [
  /(?:映射不到|无法映射到|必须(?:能)?映射到|都映射到|已映射到)\s*(?:任何\s*)?`?tasks/,
  /对应 tasks\.md 任务/,
]

/** 在 dirs 下扩展名匹配 pattern 的文件中逐行查找旧写法，返回 `文件:行号`。 */
async function findStale(dirs, filePattern, patterns) {
  const stale = []
  for (const dir of dirs) {
    for (const file of (await listFiles(dir)).filter(f => filePattern.test(f))) {
      (await read(file)).split('\n').forEach((line, i) => {
        if (patterns.some(pattern => pattern.test(line))) stale.push(`${file}:${i + 1}`)
      })
    }
  }
  return stale
}

test('verify 条件核对：不再要求 verify 之前刷新 overview，archive 读取 verification.md「评审条件」', async () => {
  const stale = await findStale([...AGENT_READ_DIRS, 'workflow'], /\.md$/, STALE_REFRESH)
  assert.deepEqual(stale, [], `以下位置仍要求 verify 之前刷新 overview 或按条件矩阵核对：\n${stale.join('\n')}`)
  assert.ok((await read('skills/openspec-technical-review/shared/phases.md')).includes('条件核对（读取 review-summary.md）'),
    'phases.md 的 Phase 6 流程图应改为「条件核对（读取 review-summary.md）」')
  for (const file of ARCHIVE_FILES) {
    const text = await read(file)
    assert.ok(text.includes('「评审条件」'), `${file} 应读取 verification.md「评审条件」`)
    assert.ok(!text.includes('条件矩阵'), `${file} 不应再读取 overview 条件矩阵`)
  }
})

test('verify 报告：模板含 Fingerprint、Verify Mode 与「评审条件」，写明增量复核条件', async () => {
  for (const file of VERIFY_REPORT_FILES) {
    const text = await read(file)
    for (const expected of ['- Fingerprint: git-tree:', '- Verify Mode:', '### 评审条件', CONDITION_COLUMNS, 'classify', '--from', 'unregistered', '增量']) {
      assert.ok(text.includes(expected), `${file} 缺少「${expected}」`)
    }
  }
})

test('条件映射：只需修改规划产物的条件可以映射到 <文件>:<行号>，只认任务的旧写法不得残留', async () => {
  const missing = []
  for (const file of CONDITION_MAPPING_FILES) {
    if (!(await read(file)).includes(LINE_REFERENCE)) missing.push(file)
  }
  assert.deepEqual(missing, [], `以下文件的条件映射规则未写 ${LINE_REFERENCE}`)
  for (const file of CONDITION_COLUMN_FILES) {
    assert.ok((await read(file)).includes('对应任务或行号'), `${file} 的条件清单列名应为「对应任务或行号」`)
  }
  const stale = await findStale([...AGENT_READ_DIRS, 'workflow'], /\.md$|\.workflow\.js$/, STALE_MAPPING)
  assert.deepEqual(stale, [], `以下位置仍要求条件只能映射到 tasks：\n${stale.join('\n')}`)
})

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
const DEPLOYMENT_REFERRERS = [
  'skills/openspec-propose/SKILL.md',
  'claude/commands/opsx/propose.md',
  'claude/commands/opsx/ff.md',
  ...VERIFY_REPORT_FILES,
  'skills/openspec-apply-change/shared/slice-evidence.md',
]

/** 取 verify 第 8 步报告模板（从「## Verification Report」到代码块结束）。 */
function reportTemplate(markdown) {
  const rest = markdown.split('## Verification Report: <change-name>')[1]
  assert.ok(rest, '缺少 verify 报告模板')
  return rest.split('```')[0]
}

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

test('验收部署文档：排除清单 E6–E8、propose 创建条件、verify 核对项都引用 deployment-document.md', async () => {
  const rows = (await read(TASK_RULES)).split('\n').filter(line => /^\| E[678] \|/.test(line))
  assert.equal(rows.length, 3)
  for (const row of rows) assert.ok(row.includes('deployment-document.md'), `排除清单行的去处应引用 deployment-document.md：${row}`)
  const missing = []
  for (const file of DEPLOYMENT_REFERRERS) {
    if (!(await read(file)).includes('deployment-document.md')) missing.push(file)
  }
  assert.deepEqual(missing, [], '以下文件未引用 deployment-document.md')
})

test('验收部署文档：verify 报告模板只写一行指向 deployment.md，不列出上线后的事项', async () => {
  for (const file of VERIFY_REPORT_FILES) {
    const lines = reportTemplate(await read(file)).split('\n')
    assert.equal(lines.filter(line => line.includes('deployment.md')).length, 1, `${file} 报告模板应只有一行指向 deployment.md`)
    for (const section of Object.keys(DEPLOYMENT_SECTIONS)) {
      assert.ok(!lines.some(line => line.includes(section)), `${file} 报告模板不应列出「${section}」`)
    }
  }
})

/**
 * 变更终点（add-change-head design D3、D6）：事实源是 post-implementation-changes.md「变更终点」一节。
 * 声明了变更终点时，登记指纹与 verify 的 `Fingerprint` 写 `fingerprint --rev <变更终点>` 的输出。
 * 只改一处时，另一处写出当前指纹，classify 会把终点之后其他变更的修改列为未登记。
 */
const CHANGE_HEAD_REFERRERS = [
  'skills/openspec-verify-change/SKILL.md',
  'claude/commands/opsx/verify.md',
  'skills/openspec-apply-change/SKILL.md',
  'claude/commands/opsx/apply.md',
  PROCESS_DOC,
]
const CHANGE_HEAD_FINGERPRINT = '--rev <变更终点>'

test('变更终点：事实源的区块标题与门禁脚本一致，verify、apply 与流程文档写明终点指纹并引用事实源', async () => {
  const rules = await read(CHANGE_RULES)
  const gate = await read('skills/openspec-technical-review/scripts/implementation-gate.mjs')
  const heading = new RegExp(gate.match(/^const CHANGE_HEAD_HEADING = \/(.+)\/$/m)[1])
  assert.ok(rules.includes('\n## 变更终点\n'), '事实源缺少「## 变更终点」一节')
  assert.ok(rules.split('\n').some(line => heading.test(line)), '事实源的区块标题与门禁脚本 CHANGE_HEAD_HEADING 不一致')
  assert.ok(rules.includes(CHANGE_HEAD_FINGERPRINT), `事实源没有写 ${CHANGE_HEAD_FINGERPRINT}`)
  const problems = []
  for (const file of CHANGE_HEAD_REFERRERS) {
    const text = await read(file)
    if (!text.includes(CHANGE_HEAD_FINGERPRINT)) problems.push(`${file}：没有写 ${CHANGE_HEAD_FINGERPRINT}`)
    if (!text.includes('post-implementation-changes.md') || !text.includes('「变更终点」')) problems.push(`${file}：没有引用事实源「变更终点」`)
  }
  assert.deepEqual(problems, [], '以下位置的变更终点指纹取值与事实源不一致')
})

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
const QUALITY_COMMAND = 'claude/commands/opsx/quality.md'
const QUALITY_ASK_REFERRERS = [
  DUAL_AXIS_RULES,
  'skills/openspec-code-quality/shared/sonar-scan.md',
  'claude/commands/opsx/quality.md',
  PROCESS_DOC,
]

test('quality 询问处理方式：SKILL.md Step 6 写出询问对象、跳过、分批、选项、按回复写入与留痕字段', async () => {
  const body = sectionBody(await read(QUALITY_SKILL), '执行步骤').split('\n### Step 6')[1]
  assert.ok(body, `${QUALITY_SKILL} 缺少 Step 6`)
  for (const [label, pattern] of [
    ['询问对象含 PASSED 时的 Major', /裁决为 `PASSED` 时也询问/],
    ['Minor 不询问', /Minor 不询问/],
    ['列为条件的 Minor 询问', /Minor 不询问，两轴结论中列为条件的 Minor 除外/],
    ['已有未勾选修复任务时跳过', /未勾选的任务写有该 finding ID/],
    ['每批最多 4 题', /最多 4 题/],
    ['问题文本不超过 300 字', /不超过 300 字/],
    ['两轴选项', /`修复`、`risk accepted`、`误报`/],
    ['Sonar 选项', /`修复`、`误报`、`接受`/],
    ['按根因类别选择', /「根因类别」/],
    ['来源行', /> 来源：AskUserQuestion，交互会话/],
    ['用户名来源', /git config user\.name/],
    ['签署字段不按回复写入', /签署字段不按回复写入/],
  ]) assert.match(body, pattern, `Step 6 缺少：${label}`)
})

test('quality 条件来源：Standards 违反项目约定的两类 Minor 可以列为条件', async () => {
  for (const file of [DUAL_AXIS_RULES, QUALITY_COMMAND]) assert.match(await read(file), /Minor 不(?:询)?问，两轴结论中列为条件的 Minor 除外/, file)
  for (const file of [DUAL_AXIS_RULES, QUALITY_SKILL, 'skills/openspec-code-quality/roles/standards.md', QUALITY_COMMAND]) assert.match(await read(file), /例外：Standards 的 Minor 违反项目约定时可以列为条件，限两类：仓库中没有先例的新写法[^\n]*注释与代码不一致[^\n]*结论段写出该 finding ID[^\n]*有条件通过/, file)
})

test('quality 条件阻断：只有来自 Major 的条件视同 Blocker，列为条件的 Minor 只询问、不阻断归档', async () => {
  for (const file of [DUAL_AXIS_RULES, QUALITY_SKILL, QUALITY_COMMAND]) assert.match(await read(file), /来自 Major 的[^\n]*视同 Blocker[^\n]*来自 Minor 的条件只询问[^\n]*不阻断归档/, file)
  assert.match(await read('skills/openspec-code-quality/roles/spec-fidelity.md'), /把 Minor 列为条件时，在结论段写出该 finding ID/)
})

// list-rule-locations-in-proposal D1、D2：propose 与 ff 写「涉及的位置」表，Spec Fidelity 按表核对。
test('涉及的位置：propose 的 3 个副本要求写表，Spec Fidelity 按表核对', async () => {
  for (const file of ['skills/openspec-propose/SKILL.md', 'claude/commands/opsx/propose.md', 'claude/commands/opsx/ff.md']) assert.match(await read(file), /要改现有规则时，在 What Changes 之下写「涉及的位置」小节：[^\n]*`git grep`[^\n]*文档、命令副本、脚本、hook、测试与主规格[^\n]*`位置 \| 内容 \| 建议`[^\n]*「位置」写 `文件:行号`，「内容」写原文摘要[^\n]*「本次改：」或「不改：<理由>」[^\n]*定稿提问逐处列出建议[^\n]*「无：本变更不改现有规则」/, file)
  assert.match(await read(SPEC_FIDELITY_ROLE), /### 7\. 涉及的位置\n\n[^\n]*标「本次改」[^\n]*固定基线 diff[^\n]*标「不改」[^\n]*理由[^\n]*没有该表时不核对/)
  assert.match((await read(DUAL_AXIS_RULES)).split('\n').find(line => line.startsWith('| 审查范围 |')) ?? '', /「涉及的位置」表中标「本次改」却没有修改的位置/)
})

test('quality 根因类别：共用规则定义判据，并按 ID 跨轮保留类别', async () => {
  const rules = await read(DUAL_AXIS_RULES)
  const rootCause = sectionBody(rules, '根因类别')
  for (const row of ['| B | 实现偏离规划 |', '| C1 | 规划留白 |', '| C2 | 规划缺陷 |', '| C3 | 规划文字错误 |']) {
    assert.ok(rootCause.includes(row), `缺少类别判据：${row}`)
  }
  assert.match(rootCause, /建议修复[^\n]*\[根因 <类别>\]/)
  assert.match(rootCause, /判据不确定时取 C2/)
  assert.match(rootCause, /Standards[^\n]*A 代码质量[^\n]*不写根因前缀/)
  assert.match(rootCause, /根因类别记录[^\n]*按 ID/)
  assert.match(rootCause, /重跑[^\n]*保留[^\n]*移出 Findings 表/)
  assert.match(rootCause, /状态只从 Finding 台账读取/)
  assert.doesNotMatch(sectionBody(rules, '与既有阶段的职责去重'), /gate-policy\.md[^\n]*第 2 节/)
  assert.doesNotMatch(sectionBody(rules, '裁决规则'), /由 quality 按问题中的文字修改/)
})

test('quality 根因类别：角色写前缀和记录，不要求回填规划', async () => {
  const role = await read(SPEC_FIDELITY_ROLE)
  assert.match(role, /dual-axis-review\.md`「根因类别」/)
  assert.match(role, /建议修复[^\n]*\[根因 <类别>\]/)
  assert.match(role, /根因类别记录[^\n]*重跑[^\n]*保留/)
  assert.match(role, /修复代码 \/ 用户决定（C2）/)
  assert.doesNotMatch(role, /必须回记|要么补进规划产物/)
})

test('quality 根因类别：C2 选项由双轴规则定义，Step 6 不写规划', async () => {
  const rule = sectionBody(await read(DUAL_AXIS_RULES), '根因类别')
  const step = sectionBody(await read(QUALITY_SKILL), '执行步骤').split('\n### Step 6')[1]
  const command = await read(QUALITY_COMMAND)
  for (const text of [step, command, await read(SPEC_FIDELITY_ROLE)]) {
    assert.match(text, /dual-axis-review\.md`「根因类别」/)
    assert.doesNotMatch(text, /\|\s*(?:B|C[123])\s*\|\s*(实现偏离规划|规划留白|规划缺陷|规划文字错误)/)
  }
  for (const text of [rule, step]) {
    assert.match(text, /`risk accepted`、`收窄范围`、`改变技术决策`、`误报`/)
    assert.match(text, /部分 Scenario[^\n]*推荐 `risk accepted`/)
    assert.match(text, /全部 Scenario[^\n]*推荐 `收窄范围`/)
    assert.match(text, /没有 `review-summary\.md`[^\n]*互相矛盾[^\n]*代码不需要修改[^\n]*推荐 `改变技术决策`[^\n]*其他情况[^\n]*不作为推荐项/)
    assert.match(text, /无技术评审，只修改规划/)
  }
  assert.match(rule, /\| `收窄范围` \|[^\n]*\/opsx:update[^\n]*\| 不重走 \|/)
  assert.match(rule, /\| `改变技术决策` \|[^\n]*\/opsx:update[^\n]*\|[^\n]*第 3 节[^\n]*受影响的维度/)
  assert.doesNotMatch(rule, /定稿后处理开放 finding/)
  assert.match(step, /补判或纠正[^\n]*按 ID[^\n]*类别记录/)
  assert.match(step, /`\/opsx:update` 已[^\n]*拟改文字[^\n]*`closed`/)
  assert.doesNotMatch(step, /`回会话处理`|\| `修复`，只改一处规划产物/)
})

test('quality 根因类别：C2 收窄范围后无需新基线即可核对闭环', async () => {
  const rules = await read(DUAL_AXIS_RULES)
  const scopeClosure = sectionBody(rules, '根因类别').split('\n### C2 收窄范围后的闭环\n')[1]
  assert.ok(scopeClosure, '缺少 C2 收窄范围后的闭环规则')
  assert.match(scopeClosure, /`open`[^\n]*C2[^\n]*按 ID[^\n]*`proposal\.md`「不做」/)
  assert.match(scopeClosure, /规划中已移出[^\n]*保留部分不再引用[^\n]*`closed`/)
  assert.match(scopeClosure, /闭环依据[^\n]*`proposal\.md:<行号>`[^\n]*不再询问/)
  assert.match(scopeClosure, /保留[^\n]*根因类别记录[^\n]*移除[^\n]*Findings/)
  assert.match(scopeClosure, /规格覆盖矩阵[^\n]*保留[^\n]*仍在范围内/)
  assert.match(scopeClosure, /无法对应[^\n]*仍有引用[^\n]*保持 `open`[^\n]*不修改报告/)
  assert.match(scopeClosure, /不修改规划[^\n]*不生成新基线/)
  const decisionClosure = sectionBody(rules, '根因类别').split('\n### C2 改变技术决策后的闭环（没有技术评审时）\n')[1]
  assert.ok(decisionClosure, '缺少 C2 改变技术决策后的闭环规则')
  assert.match(decisionClosure, /没有 `review-summary\.md`[^\n]*改变技术决策[^\n]*代码没有变化/)
  assert.match(decisionClosure, /独立的 Spec Fidelity 子 agent[^\n]*只复核这一条/)
  assert.match(decisionClosure, /通过[^\n]*`closed`[^\n]*`文件:行号`[^\n]*处理记录/)
  assert.match(decisionClosure, /不通过[^\n]*保持 `open`[^\n]*报回原因/)
  assert.match(decisionClosure, /新的 Major 或 Blocker[^\n]*停下询问用户/)

  const skill = await read(QUALITY_SKILL)
  const step = sectionBody(skill, '执行步骤').split('\n### Step 6')[1]
  assert.match(step, /「无需新一轮」[^\n]*也执行[^\n]*不生成新基线/)
  assert.match(step, /询问前[^\n]*「C2 收窄范围后的闭环」[^\n]*即使没有用户回答[^\n]*刷新汇总[^\n]*review/)
  assert.match(step, /询问前[^\n]*「C2 改变技术决策后的闭环（没有技术评审时）」/)
  assert.match(await read(QUALITY_COMMAND), /无需新一轮[^\n]*已收窄范围的 C2 与没有技术评审时已改变技术决策的 C2/)
  assert.match(subsectionBody(sectionBody(await read(FINDING_CARD), '选项后果表'), '质量评审收尾：C2'), /\| `改变技术决策` \|[^\n]*没有技术评审时[^\n]*独立的 Spec Fidelity 只复核这一条并关闭/)
  for (const text of [sectionBody(skill, '前置'), sectionBody(rules, '修复与重跑')]) {
    assert.doesNotMatch(text, /无需新一轮[^\n]*报告保持不变/)
  }
})

test('quality 根因类别：C2 收窄核对未通过时不能按拟改文字关闭', async () => {
  const step = sectionBody(await read(QUALITY_SKILL), '执行步骤').split('\n### Step 6')[1]
  const skips = step.split('**跳过**')[1].split('**分批与问题文本**')[0]
  const textClosure = skips.split('\n').find(line => line.includes('拟改文字') && line.includes('`closed`'))
  assert.ok(textClosure, '拟改文字一致时关闭的规则必须保留')
  assert.match(textClosure, /^- 仅对已判定为非 C2 的 finding：[^\n]*`\/opsx:update` 已[^\n]*拟改文字[^\n]*`closed`/,
    '按拟改文字关闭前必须已判定为非 C2')
  assert.match(skips, /C2 收窄核对未通过[^\n]*保持 `open`[^\n]*不得按拟改文字关闭/)
})

test('quality 询问处理方式：托管中写出来源行与决策人的托管写法，并给出决策编号的查找规则', async () => {
  // add-autopilot-loop Slice 09：托管中的来源行写托管决策编号，用户名取阶段提示词（design D15「留痕字段」）。
  const body = sectionBody(await read(QUALITY_SKILL), '执行步骤').split('\n### Step 6')[1]
  assert.ok(body, `${QUALITY_SKILL} 缺少 Step 6`)
  for (const [label, pattern] of [
    ['托管来源行', /> 来源：AskUserQuestion，托管决策 D-<编号>/],
    ['托管用户名取阶段提示词', /^- 用户名：[^\n]*托管中取阶段提示词给出的用户名（托管运行时不读 `git config user\.name`）/m],
    ['决策编号查找规则', /decisions\/[^\n]*`answered`[^\n]*`request\.questions`/],
  ]) assert.match(body, pattern, `Step 6 缺少：${label}`)
  const sonar = await read('skills/openspec-code-quality/shared/sonar-scan.md')
  assert.match(sonar, /<用户名>（AskUserQuestion，托管决策 D-<编号>）/,
    'sonar-scan.md 的「决策人」缺少托管中的写法')
})

test('quality 询问处理方式：引用处口径一致，「无需新一轮」不再停止，Sonar 决策人不再只能由用户填写', async () => {
  const missing = []
  const stale = []
  for (const file of [QUALITY_SKILL, ...QUALITY_ASK_REFERRERS]) {
    const text = await read(file)
    if (file !== QUALITY_SKILL && !/AskUserQuestion/.test(text)) missing.push(file)
    text.split('\n').forEach((line, i) => {
      if (/无需新一轮[^\n]*并停止/.test(line)) stale.push(`${file}:${i + 1}`)
    })
  }
  assert.deepEqual(missing, [], '以下文件没有写出 quality 用 AskUserQuestion 询问处理方式')
  assert.deepEqual(stale, [], `以下位置「无需新一轮」后仍写「并停止」：\n${stale.join('\n')}`)
  const sonar = await read('skills/openspec-code-quality/shared/sonar-scan.md')
  assert.ok(!sonar.includes('不得代填'), 'sonar-scan.md 仍写「决策人」不得由 agent 写入')
  assert.ok(!/用户在 SonarQube 中标记误报/.test(sonar), 'sonar-scan.md 仍要求误报在 SonarQube 中标记')
})

// ---------------------------------------------------------------------------
// add-verify-verdict：verify 报告的结论字段（design D1、D2、D7、D8）
// verify 写字段、archive 核对正文、增量复核条件由 agent 按规则文本执行，这里检查字段名与规则在各处同时出现。
// ---------------------------------------------------------------------------

const GATE_SCRIPT = 'skills/openspec-technical-review/scripts/implementation-gate.mjs'
/** 结论字段名，取自 design D1。 */
const VERDICT_FIELDS = ['Verify-Verdict', 'Critical-Count']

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

test('quality 根因类别：verify 只对完整的 SPEC 接受记录记 WARNING', async () => {
  for (const file of VERIFY_REPORT_FILES) {
    const text = await read(file)
    const reuse = text.split('**复用 Spec Fidelity 结论（')[1]?.split('5. **Verify Completeness**')[0]
    assert.ok(reuse, `${file} 缺少复用规则`)
    assert.match(reuse, /`risk-accepted`[^\n]*接受人、理由、触发阈值与来源行[^\n]*WARNING/)
    assert.match(reuse, /写出[^\n]*SPEC[^\n]*接受记录的位置/)
    assert.match(reuse, /不要求[^\n]*`design\.md`/)
    assert.match(reuse, /缺少任一项[^\n]*仍按现行规则[^\n]*`design\.md`/)
    assert.match(text, /方案选择一致性[\s\S]{0,480}完整的 SPEC 接受记录[^\n]*不记为不通过/)
  }
})

test('quality 根因类别：完成清单按 ID 关联类别与状态，包含已移出的 C2', async () => {
  const text = await read('skills/openspec-change-recap/shared/recap-format.md')
  const rules = text.split('### Finding 状态的读法')[1]?.split('\n### ')[0]
  assert.ok(rules, '缺少 Finding 状态的读法')
  assert.match(rules, /根因类别记录[^\n]*按 ID[^\n]*Finding 台账/)
  assert.match(rules, /`closed`[^\n]*移出 Findings 表[^\n]*仍列入/)
  assert.match(rules, /没有类别记录[^\n]*前缀[^\n]*不推断/)
  assert.match(rules, /规划缺陷，技术评审没有发现/)
  assert.match(rules, /规划缺陷，变更没有运行技术评审/)
  assert.match(rules, /没有 C2 finding[^\n]*不写/)
})
/** 写有结论字段的规则文本：verify 与 archive 的 skill 和命令副本、门禁口径、Phase 6 输出说明与流程文档。 */
const VERDICT_FIELD_FILES = [
  ...VERIFY_REPORT_FILES,
  ...ARCHIVE_FILES,
  'skills/openspec-technical-review/shared/implementation-gate-check.md',
  'skills/openspec-technical-review/shared/phase6-verification.md',
  PROCESS_DOC,
]

/** 门禁脚本中以单引号字面量定义的字符串常量。 */
async function gateConstant(name) {
  const match = new RegExp(`^const ${name} = '([^']+)'`, 'm').exec(await read(GATE_SCRIPT))
  assert.ok(match, `门禁脚本缺少常量 ${name}`)
  return match[1]
}

test('verify 结论字段：字段名与门禁脚本一致，并在 verify、archive、门禁口径、Phase 6 与流程文档中都出现', async () => {
  assert.deepEqual([await gateConstant('VERIFY_VERDICT_KEY'), await gateConstant('CRITICAL_COUNT_KEY')], VERDICT_FIELDS)
  const missing = []
  for (const file of VERDICT_FIELD_FILES) {
    const text = await read(file)
    for (const field of VERDICT_FIELDS) if (!text.includes(field)) missing.push(`${file}：${field}`)
  }
  assert.deepEqual(missing, [], '以下文件缺少结论字段名')
})

test('verify 结论字段：报告模板在 Fingerprint 行之后写两个字段，报告字段写出取值规则，增量复核读取上一份报告的结论', async () => {
  for (const file of VERIFY_REPORT_FILES) {
    const lines = (await read(file)).split('\n').map(line => line.trim())
    const at = lines.indexOf('- Fingerprint: git-tree:<sha>')
    assert.ok(at >= 0, `${file} 缺少模板行「- Fingerprint: git-tree:<sha>」`)
    assert.deepEqual(lines.slice(at + 1, at + 3), ['- Verify-Verdict: PASS / FAIL', '- Critical-Count: <N>'], file)
    const text = lines.join('\n')
    for (const expected of [
      // design D2 的 3 个 FAIL 条件与填写时机。
      '`Critical-Count` 大于 0',
      '「评审条件」小节有未闭环的条件',
      '第 9 步人工核对清单有项记为不通过',
      'Final Assessment 与两个字段一致',
      // design D8：增量复核的第 1 个条件，以及旧报告的条件。
      '`Verify-Verdict` 为 `PASS`，`Critical-Count` 为 `0`',
      '没有这两个字段的旧报告',
    ]) assert.ok(text.includes(expected), `${file} 缺少「${expected}」`)
  }
})

test('verify 结论字段：archive 写出门禁的阻断项前缀、字段与正文不一致时拒绝归档、归档摘要写出两个字段', async () => {
  const prefix = await gateConstant('VERIFY_BLOCKER_PREFIX')
  for (const file of ARCHIVE_FILES) {
    const text = await read(file)
    for (const expected of [`\`${prefix}\` 开头的阻断项`, '正文却列出 CRITICAL', '旧格式，没有结论字段']) {
      assert.ok(text.includes(expected), `${file} 缺少「${expected}」`)
    }
  }
})

test('旧变更归档：archive 保留拒绝原句并写出旧变更确认分支与受保护移动的用户原话，进度视图写出 R12', async () => {
  // 期望文字取自 spec legacy-change-archive「归档技能写出旧变更分支」与 design D3、D4（exempt-legacy-change-verification）。
  for (const file of ARCHIVE_FILES) {
    const text = await read(file)
    for (const expected of ['没有该文件时拒绝归档', 'verification.predatesVerifyRule', '验证已通过', '`legacyVerification`']) {
      assert.ok(text.includes(expected), `${file} 缺少「${expected}」`)
    }
  }
  assert.ok((await read('skills/openspec-change-progress/SKILL.md')).includes('`R12`'), '进度视图 skill 应写出规则编号 R12')
})

test('归档任务扫描：前置校验第一项列出写着「归档前」与「未运行」的行，询问可以停止归档，不阻断归档', async () => {
  // 期望文字取自 spec archive-task-scan 与 design D1、D2（list-risky-tasks-before-archive）。
  for (const file of ARCHIVE_FILES) {
    const text = await read(file)
    for (const expected of ["grep -n '归档前' <changeRoot>/tasks.md | grep -v '归档前置'", "'未运行|没有运行' <changeRoot>/tasks.md", '在第 4 步询问之前执行', '`tasks.md:<行号>`', '`停止归档`', '`继续归档`', '不阻断归档']) {
      assert.ok(text.includes(expected), `${file} 缺少「${expected}」`)
    }
    assert.ok(text.indexOf('- **任务扫描**') > 0 && text.indexOf('- **任务扫描**') < text.indexOf('- **技术评审签字**'), `${file} 的任务扫描应排在前置校验第一项`)
  }
})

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


test('交互评审在分发前固定写入快照，汇总沿用同一快照', async () => {
  const guide = await read('skills/openspec-technical-review/SKILL.md')
  const [before, steps] = guide.split('### Step 1 —')
  assert.match(before, /分发前[^\n]*review-write\.mjs snapshot/)
  assert.match(steps.split('### Step 3 —')[0], /沿用分发前的快照[^\n]*`publish`/)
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
test('工作树归档：worktree-copy-back.md 写出检测、复制前核对、跟踪的主规格不复制、冲突、复制后核对与移交事项检查', async () => {
  const rule = await read('skills/openspec-archive-change/shared/worktree-copy-back.md')
  for (const [label, pattern] of [
    ['工作树检测', /`git rev-parse --git-dir`[^\n]*`git rev-parse --git-common-dir`/],
    ['归档目录被忽略', /`git check-ignore -q <归档目录>`/],
    ['跟踪的主规格不复制', /在工作树运行 `git ls-files -- <规划目录>\/specs`[^\n]*有输出[^\n]*不复制任何主规格/],
    ['写前版本', /`before`/],
    ['冲突时全部不写入', /冲突[^\n]*全部不写入/],
    ['复制后核对', /`diff -r`[^\n]*`cmp`/],
    ['移交事项', /`deferred`[^\n]*「去向」/],
    ['移交只提示', /不阻断[^\n]*不修改对方/],
  ]) assert.match(rule, pattern, `worktree-copy-back.md 缺少：${label}`)
  for (const file of ['skills/openspec-archive-change/SKILL.md', 'claude/commands/opsx/archive.md']) {
    const text = await read(file)
    assert.match(text, /9\. \*\*归档后：复制回主检出与移交事项检查（本仓自加/, `${file} 缺少第 9 步`)
    assert.match(text, /worktree-copy-back\.md/, `${file} 没有引用 worktree-copy-back.md`)
    assert.ok(!text.includes('git check-ignore'), `${file} 复制了复制规则`)
  }
  const phases = sectionBody(await read('skills/openspec-technical-review/shared/phases.md'), '同一检出只实现一个变更')
  assert.match(phases, /`git worktree add`[^\n]*worktree-copy-back\.md/, 'phases.md 没有写已用过的并行做法')
  assert.doesNotMatch(phases, /还没有在真实变更上试过|ln -s <主检出>/, 'phases.md 仍有未实测的建议')
})

test('两个归档入口都报告已同步、不需同步、未选择同步和待补同步', async () => {
  for (const file of ['skills/openspec-archive-change/SKILL.md', 'claude/commands/opsx/archive.md']) {
    assert.match(await read(file), /主规格状态：已同步、不需同步、未选择同步或待补同步/, file)
  }
})

test('主规格模式：两个归档入口先按配置分流，仅 tracked 比较差异和询问', async () => {
  for (const file of ARCHIVE_FILES) {
    const text = await read(file)
    const assessment = text.match(/4\. \*\*Assess delta spec sync state\*\*\n([\s\S]*?)\n(?:\*\*归档前置校验|5\. )/)?.[1]
    assert.ok(assessment, file)
    assert.match(assessment, /specs-mode\.md[^\n]*`planningHome\.root`/, file)
    assert.match(assessment, /`local`[^\n]*跳过主规格差异比较与同步询问[^\n]*`sync: \{ choice: "not-needed", reason: "specs_mode: local" \}`/, file)
    assert.match(assessment, /`tracked`[^\n]*\n\s*Use `artifactPaths\.specs\.existingOutputPaths`[\s\S]*Compare each delta spec[\s\S]*Sync now \(recommended\)/, file)
    assert.match(text, /仅在 `sync\.choice` 为 `"sync"` 时[^\n]*`review-write\.mjs resume-sync`/, file)
    assert.match(text, /不需同步（`specs_mode: local`）/, file)
    assert.match(text, /In `tracked` mode, if delta specs exist, always run the sync assessment/, file)
  }
})

test('主规格模式：探索、事实预调研、提案与快进在 local 下从代码核实现状', async () => {
  const planningFiles = [
    'skills/openspec-explore/SKILL.md', 'claude/commands/opsx/explore.md',
    'skills/openspec-propose/SKILL.md', 'claude/commands/opsx/propose.md', 'claude/commands/opsx/ff.md',
    'skills/openspec-fact-research/SKILL.md',
  ]
  for (const file of planningFiles) {
    const text = await read(file)
    assert.match(text, /specs-mode\.md[^\n]*读取 `specs_mode`/, file)
    assert.match(text, /`local`[^\n]*实现仓[^\n]*代码[^\n]*`openspec\/specs\/` 不作为现行基线/, file)
  }
  const research = await read('skills/openspec-fact-research/SKILL.md')
  assert.match(research, /\*\*prompt 按下面的顺序组装\*\*[\s\S]*`specs_mode`[^\n]*`local`[^\n]*代码[^\n]*`openspec\/specs\/` 不作为现行基线/)
  assert.match(await read('claude/commands/opsx/research.md'), /openspec-fact-research[\s\S]*`specs_mode`[^\n]*`local`[^\n]*代码/)
})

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

test('归档命令输出模板区分已归档和待补同步，并给出续办路径', async () => {
  const command = await read('claude/commands/opsx/archive.md')
  const templates = command.slice(command.indexOf('**Output On Success**'), command.indexOf('**Output On Error'))
  const pending = templates.split('```').find(block => /\*\*Specs:\*\* 待补同步/.test(block))
  assert.ok(pending, '成功输出中要有已移动但待补同步的模板')
  assert.match(pending, /\*\*Archived to:\*\*/)
  assert.match(pending, /\/opsx:archive <change-name>[^\n]*续办/)
  assert.match(pending, /不重复移动/)
  assert.doesNotMatch(pending, /Synced to main specs|Sync skipped/)
})

/**
 * 问题卡片（readable-review-finding-cards）。
 * 卡片的「现在卡住什么」与选项后果只从 finding-card.md 的固定表选择；各弹窗的选项清单仍以各自的规则文件为准。
 * 选项清单改变而选项后果表没有跟上时，下面的一致性用例失败，写出两处不同的选项。
 */
const FINDING_CARD = 'skills/openspec-technical-review/shared/finding-card.md'
const FINDING_CARD_SECTIONS = ['卡片格式', '用词规则', '基础句表', '附加句表', '根因类别含义句', '选项后果表', '流程提示句', '弹窗问题文字']
const CARD_BASE_SENTENCES = [
  '不能签字，不能 apply。可以修改方案后重走评审。认为问题不成立或愿意承担风险时，告诉 agent 这条的编号和理由，记为误报或接受风险。',
  '不能签字，不能 apply。方案已冻结，不再修改。可以收窄范围、移到后续变更或接受风险；认为问题不成立时，告诉 agent 这条的编号和理由，记为误报。',
  '这条与本变更的目标无关，或原来就有，不卡签字。定稿前会问你，推荐移到后续变更；第 1、2 轮你也可以改选修复。',
  '这条暂时不问你。Blocker 处理完后、定稿前，会单独问你怎么处理。',
  '你选一个处理方式后才能签字。选哪一项都可以，不一定要修。',
  'Blocker 处理完后、定稿前，同一维度的 Minor 合并问你一次。回答之后才提示签字。',
  '不能 archive。本次收尾时会单独问你怎么处理。',
  '这条不卡 archive。本次收尾时会单独问你。你不选择，这条就没有经过任何人决定进入归档。',
  '这条不卡 archive，也不问你。归档后写入完成清单的「没做与遗留」。',
  '这条不卡 archive。评审把它列为条件，本次收尾时会单独问你。你不选择，这条就没有经过任何人决定进入归档。',
]
const CARD_EXTRA_SENTENCES = [
  '这条沿用上一轮的结论，本轮没有重新评审。',
  '上一轮说已修好，本轮核对发现没有修好。',
  '评审自己也不确定这条是否成立。认为不成立时，告诉 agent 这条的编号和理由，记为误报。',
  '已有修复任务。做完后重跑质量评审时核对，这次不问你。',
  '你选了收窄范围，但规划中还没有移出这部分，因此仍然开放。',
  '这条的根源仍支撑保留下来的需求，不能靠收窄范围关闭。',
  '这条曾被记为<原处理>，已撤销，重新打开。',
]
const CARD_ROOT_CAUSE = [
  ['A', '代码写法的问题，只改代码就能修好。'],
  ['B', '实现没有照规划写明的做法做，只改代码就能修好。'],
  ['C1', '规划没写到这个细节，只改代码就能修好。'],
  ['C2', '规划本身有缺陷，只改代码修不好。'],
  ['C3', '规划的文字写错了，改文字就行，代码不用改。'],
]
const CARD_READER_KEYS = ['Gate-Level', 'Gate-Verdict', 'Technical Review Approved', '复核', 'Code Review Verdict', 'Carried Axis']
// 卡片不写根因类别字母（用词规则），所以只有 `文件:行号` 写在汇总的卡片中（质量评审第 1 轮 STD-01、SPEC-01）。
const CARD_LOCATION_RULE = '`文件:行号` 只写在汇总的卡片中，根因类别字母只写在原始报告中。'
const PROMPT_BLOCKED_AFTER_APPROVAL = '签字已写，但评审结论仍是 BLOCKED，不能 apply。'
const PROMPT_PLAN_CHANGED = '签字后规划改了 <N> 处。只改文字、写入签字条件、收窄范围不影响签字。改变方案要重走评审并重新签字。'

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
const optionNames = cell => {
  const quoted = [...cell.matchAll(/`([^`]+)`/g)].map(match => match[1])
  return quoted.length ? quoted : [cell]
}

/** 取 `### <heading>` 小节正文，到下一个 `### ` 或 `## ` 为止。 */
function subsectionBody(markdown, heading) {
  const rest = markdown.split(`\n### ${heading}\n`)[1]
  assert.ok(rest, `缺少小节：### ${heading}`)
  return rest.split(/\n#{2,3} /)[0]
}

test('问题卡片：finding-card.md 有 8 节，基础句、附加句与根因类别含义句与规格一致', async () => {
  const card = await read(FINDING_CARD)
  for (const heading of FINDING_CARD_SECTIONS) sectionBody(card, heading)
  const base = tableRows(sectionBody(card, '基础句表'), '| 评审 | 级别 | 裁决 | 基础句 |')
  assert.deepEqual(base.map(row => row[3]), CARD_BASE_SENTENCES)
  const extra = tableRows(sectionBody(card, '附加句表'), '| 情况 | 附加句 |')
  assert.deepEqual(extra.map(row => row[1]), CARD_EXTRA_SENTENCES)
  // 质量评审基础句说「本次收尾时会单独问你」，「已有修复任务」的附加句说「这次不问你」，两句不能接在一起（质量评审第 1 轮 STD-02）。
  assert.match(sectionBody(card, '附加句表'), /质量评审[^\n]*「已有修复任务」的附加句[^\n]*替换基础句第一句之后的句子/)
  const rootCause = tableRows(sectionBody(card, '根因类别含义句'), '| 类别 | 含义句 |')
  assert.deepEqual(rootCause.map(row => [row[0], row[1]]), CARD_ROOT_CAUSE)
  const format = sectionBody(card, '卡片格式')
  for (const line of ['现在卡住什么', '在哪一步', '会看到什么', '什么时候碰到', '你可以怎么选']) {
    assert.match(format, new RegExp(`^- ${line}：`, 'm'), `卡片格式缺少：${line}`)
  }
  assert.match(format, /业务影响地图/)
  assert.match(format, /两轴状态/)
  assert.match(format, /以原始报告为准/)
  assert.match(format, /Minor[^\n]*1 行/)
  assert.match(format, /假设外观察[^\n]*不写卡片/)
  for (const state of ['closed', 'risk-accepted', 'false-positive', 'deferred']) assert.ok(format.includes(`\`${state}\``), state)
})

test('问题卡片：用词规则不写内部编号，卡片的行不以门禁读取的键开头', async () => {
  const rules = sectionBody(await read(FINDING_CARD), '用词规则')
  for (const sample of ['`D14`', '`[T1]`', '`[B4]`', '`[根因 C1]`']) assert.ok(rules.includes(sample), sample)
  assert.match(rules, /问题编号[^\n]*签字条件编号[^\n]*保留/)
  assert.match(rules, /CONTEXT\.md[^\n]*首次出现[^\n]*半句话/)
  assert.match(rules, /根因类别含义句/)
  for (const key of CARD_READER_KEYS) assert.ok(rules.includes(`\`${key}\``), `用词规则缺少键：${key}`)
})

test('问题卡片：选项后果表与各弹窗所在规则文件的选项清单相同', async () => {
  const card = sectionBody(await read(FINDING_CARD), '选项后果表')
  const cardOptions = heading => tableRows(subsectionBody(card, heading), '| 选项 | 选完后流程走哪一步 |').flatMap(row => optionNames(row[0])).sort()
  const policy = await read(`${REVIEW_RULES}/gate-policy.md`)
  const finalize = tableRows(policy.split('### 定稿前处理开放 finding')[1], '| 处理 | 写入位置 | 重走门禁 | 条件状态 |').map(row => row[0])
  const convergence = tableRows(policy.split('## 6. 收敛检查')[1], '| 选项 | 处理 | 重走范围 |').map(row => row[0])
  const step3 = (await read('skills/openspec-technical-review/SKILL.md')).split('### Step 3 —')[1].split('\n## ')[0]
  const step3Options = step3.split('命中时向用户列出：')[1].trim().split('\n\n')[0].split('\n').map(line => line.replace(/^- /, '').split('：')[0])
  const categories = tableRows(sectionBody(await read(DUAL_AXIS_RULES), '根因类别'), '| 类别 | 选项 | 选择修复后的动作 |')
  const category = name => optionNames(categories.find(row => row[0] === name)[1])
  const sonar = tableRows((await read(QUALITY_SKILL)).split('\n### Step 6')[1], '| 询问对象 | 选项 |').find(row => row[0] === 'Sonar 行')
  for (const [heading, source, label] of [
    ['技术评审定稿前', finalize, 'gate-policy.md 第 5 节「定稿前处理开放 finding」'],
    ['技术评审收敛检查', convergence, 'gate-policy.md 第 6 节'],
    ['技术评审收敛检查', step3Options, '技术评审 SKILL.md Step 3'],
    ['质量评审收尾：A、B、C1', category('A、B、C1'), 'dual-axis-review.md「根因类别」A、B、C1'],
    ['质量评审收尾：C3', category('C3'), 'dual-axis-review.md「根因类别」C3'],
    ['质量评审收尾：C2', category('C2'), 'dual-axis-review.md「根因类别」C2'],
    ['质量评审收尾：Sonar 行', optionNames(sonar[1]), '质量评审 SKILL.md Step 6 的 Sonar 行'],
  ]) assert.deepEqual(cardOptions(heading), [...source].sort(), `选项后果表「${heading}」与 ${label} 的选项不同`)
  assert.match(card, /第 1、2 轮的 Blocker[^\n]*修改方案后重走评审，或告诉 agent 编号和理由，记为误报或接受风险/)
  assert.match(card, /以选项原名开头[^\n]*括号/)
  assert.match(card, /按标签开头的选项原名/)
  assert.match(card, /推荐[^\n]*gate-policy\.md/)
})

test('问题卡片：流程提示句与弹窗问题文字的写法', async () => {
  const card = await read(FINDING_CARD)
  const prompts = tableRows(sectionBody(card, '流程提示句'), '| 情况 | 流程提示句 |')
  assert.equal(prompts.length, 15)
  const sentences = prompts.map(row => row[1])
  for (const sentence of [PROMPT_BLOCKED_AFTER_APPROVAL, PROMPT_PLAN_CHANGED, '没有要你决定的问题，可以签字。']) assert.ok(sentences.includes(sentence), sentence)
  const popup = sectionBody(card, '弹窗问题文字')
  assert.match(popup, /第一行[^\n]*问题编号[^\n]*级别[^\n]*现在卡住什么/)
  assert.match(popup, /不超过 300 字/)
  assert.ok(popup.includes(CARD_LOCATION_RULE), `弹窗问题文字缺少：${CARD_LOCATION_RULE}`)
  assert.doesNotMatch(popup, /根因类别字母[^\n]*汇总的卡片中/, '弹窗问题文字仍写根因类别字母写在汇总的卡片中')
  assert.match(popup, /Minor[^\n]*只写一次/)
  assert.match(popup, /超过 4 条[^\n]*推荐处理表/)
  assert.match(popup, /不能签字[^\n]*已到第 3 轮[^\n]*方案不再修改/)
  assert.ok(sentences.includes('已到第 3 轮，方案不再修改。会问你选择收窄范围、移到后续变更或接受风险。'))
  for (const text of [card, await read('workflow/OpenSpec-工作流速览.md'), await read(PROCESS_DOC)]) {
    assert.doesNotMatch(text, /连续两轮没有变少|不少于上一轮|继续修复/)
  }
  assert.match(popup, /第 1、2 轮的 Blocker 不加弹窗/)
  // add-option-case-consequence：每个选项一行本例后果，写在问题文字中，不计入 300 字；选项后果表说明本例后果行不得与表矛盾。
  assert.ok(popup.includes('`选 <选项原名>：改 <文件>；<评审>；预计多 <N> 轮。`'), '弹窗问题文字缺少本例后果行的格式')
  assert.match(popup, /不超过 300 字（不含本例后果行）/)
  assert.match(sectionBody(card, '选项后果表'), /本例后果行[^\n]*不得与本表[^\n]*矛盾/, '选项后果表缺少本例后果行的说明')
})

test('问题卡片：技术评审 Step 2、Step 3 与 workflow 汇总提示词引用 finding-card.md，不复制基础句表', async () => {
  const guide = await read('skills/openspec-technical-review/SKILL.md')
  const step2 = guide.split('### Step 2 —')[1].split('### Step 3 —')[0]
  const item1 = step2.split('\n1. ')[1].split('\n2. ')[0]
  const item2 = step2.split('\n2. ')[1].split('\n3. ')[0]
  assert.match(item1, /finding-card\.md`「流程提示句」/)
  assert.match(item2, /finding-card\.md/)
  assert.match(item2, /问题卡片/)
  const step3 = guide.split('### Step 3 —')[1].split('\n## ')[0]
  assert.match(step3, /finding-card\.md`「弹窗问题文字」/)
  assert.match(step3, /第 1、2 轮的 Blocker 不加弹窗/)
  const workflow = await read('skills/openspec-technical-review/technical-review-gate.workflow.js')
  assert.match(workflow.match(/`1\) 摘要[^\n]*/)[0], /finding-card\.md[^\n]*流程提示句/)
  assert.match(workflow.match(/`2\) 业务影响地图[^\n]*/)[0], /finding-card\.md[^\n]*问题卡片/)
  for (const [file, text] of [['SKILL.md', guide], ['workflow', workflow]]) {
    for (const sentence of CARD_BASE_SENTENCES) assert.ok(!text.includes(sentence), `${file} 复制了基础句：${sentence}`)
  }
})

test('问题卡片：apply 前置校验的两种停止与规划档位确认引用流程提示句', async () => {
  const gate = await read('skills/openspec-technical-review/shared/apply-gate-check.md')
  assert.match(gate, /finding-card\.md`「流程提示句」/)
  assert.match(gate, /签字已写但裁决为 `BLOCKED`[^\n]*finding-card\.md|finding-card\.md[^\n]*签字已写但裁决为 `BLOCKED`/)
  assert.match(gate, /签字后修改了规划[^\n]*问题文字/)
})

test('问题卡片：质量汇总骨架在「两轴状态」之后有「问题卡片」一节，转述以原始报告为准', async () => {
  const rules = await read(DUAL_AXIS_RULES)
  // 骨架代码块中有 `## ` 标题，sectionBody 会在代码块内截断，因此截取到下一节「裁决规则」为止。
  const summary = rules.split('\n## 汇总报告 `review/code-review-summary.md`\n')[1].split('\n## 裁决规则\n')[0]
  const skeleton = summary.split('```markdown')[1].split('```')[0]
  const states = skeleton.indexOf('\n## 两轴状态\n')
  const cards = skeleton.indexOf('\n## 问题卡片\n')
  assert.ok(states >= 0 && cards > states, '骨架中「问题卡片」要在「两轴状态」之后')
  assert.match(summary, /问题卡片[^\n]*以原始报告为准/)
  assert.match(summary, /finding-card\.md/)
  assert.ok(!rules.includes('不复制、不改写 finding 正文'), '汇总规则仍写「不复制、不改写 finding 正文」')
})

test('问题卡片：质量评审 Step 3 写卡片，Step 4–6 用流程提示句，Step 6 的问题文字按 finding-card.md 写', async () => {
  const steps = sectionBody(await read(QUALITY_SKILL), '执行步骤')
  const step = n => steps.split(`\n### Step ${n} —`)[1].split('\n### Step ')[0]
  assert.match(step(3), /「问题卡片」一节/)
  assert.match(step(3), /finding-card\.md/)
  for (const n of [4, 5, 6]) assert.match(step(n), /「流程提示句」/, `Step ${n} 没有引用流程提示句`)
  const six = step(6)
  assert.match(six, /finding-card\.md`「弹窗问题文字」/)
  const limit = six.split('\n').find(line => line.includes('不超过 300 字'))
  assert.ok(limit, 'Step 6 缺少 300 字上限')
  assert.match(limit, /finding ID/)
  assert.match(limit, /不超过 300 字（不含本例后果行）/, 'Step 6 的 300 字上限没有排除本例后果行')
  assert.doesNotMatch(limit, /写出[^\n]*`文件:行号`/)
  assert.doesNotMatch(limit, /写出[^\n]*根因类别（Sonar 除外）/)
  assert.ok(six.includes(CARD_LOCATION_RULE), `Step 6 缺少：${CARD_LOCATION_RULE}`)
  assert.doesNotMatch(six, /根因类别字母[^\n]*汇总的卡片中/, 'Step 6 仍写根因类别字母写在汇总的卡片中')
  assert.match(six, /选项标签[^\n]*以[^\n]*原名开头/)
  assert.match(six, /按标签开头的[^\n]*原名/)
})

test('问题卡片：quality 命令镜像与流程文档引用 finding-card.md，不复制基础句表', async () => {
  for (const file of [QUALITY_COMMAND, PROCESS_DOC]) {
    const text = await read(file)
    assert.match(text, /finding-card\.md/, file)
    for (const sentence of CARD_BASE_SENTENCES) assert.ok(!text.includes(sentence), `${file} 复制了基础句：${sentence}`)
  }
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
const SIGN_OFF_REFERRERS = [
  'skills/openspec-technical-review/SKILL.md',
  'skills/openspec-technical-review/shared/apply-gate-check.md',
  'skills/openspec-apply-change/shared/post-implementation-changes.md',
  'skills/openspec-apply-change/shared/slice-evidence.md',
  'skills/openspec-explainer-video/SKILL.md',
  'claude/commands/opsx/review.md',
  'claude/commands/opsx/apply.md',
  'claude/commands/opsx/video.md',
]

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

test('用户提问契约：4 处签署字段的规则文件与命令镜像引用手写操作卡，不复制格式', async () => {
  for (const file of SIGN_OFF_REFERRERS) {
    const text = await read(file)
    assert.match(text, /user-prompt-contract\.md/, `${file} 没有引用 user-prompt-contract.md`)
    assert.match(text, /手写操作卡/, `${file} 没有写出手写操作卡`)
    for (const line of SIGN_OFF_CARD_LINES) assert.ok(!text.includes(line), `${file} 复制了手写操作卡：${line}`)
  }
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
const PROMPT_OPTION_SOURCES = [
  ['1. 规划档位确认', 'skills/openspec-technical-review/shared/apply-gate-check.md', '规划档位确认的选项为'],
  ['2. 运行假设方向', OPERATING_ASSUMPTIONS, '选择方向的选项为'],
  ['3. 实现后修改确认', CHANGE_RULES, '等价确认的选项为'],
  ['4. 定稿前修 Blocker 减法对比', `${REVIEW_RULES}/gate-policy.md`, '并列展示'],
  ['5. 范围扩展拆分', 'skills/openspec-update-change/SKILL.md', '选项固定为'],
  ['6. 发布前四问', 'skills/openspec-propose/shared/task-slicing.md', '发布前四问确认的选项为'],
  ['7. 归档：主规格差异同步', 'skills/openspec-archive-change/SKILL.md', 'If changes needed:'],
  ['7. 归档：云舟任务完成', 'skills/openspec-archive-change/shared/yunzhou-task-completion.md', '已登记的代码提交数；选项为'],
  ['7. 归档：云舟任务未登记提交', 'skills/openspec-archive-change/shared/yunzhou-task-completion.md', '再用 AskUserQuestion 询问，选项为'],
  ['8. 视频在线语音确认', 'skills/openspec-explainer-video/SKILL.md', '在线语音确认的选项为'],
]
// 分档确认、预拟草稿与 8 类弹窗所在的规则文件、命令镜像与流程文档。
const PROMPT_RULE_REFERRERS = [
  `${REVIEW_RULES}/apply-gate-check.md`,
  OPERATING_ASSUMPTIONS,
  'skills/openspec-update-change/SKILL.md',
  'skills/openspec-propose/SKILL.md',
  'skills/openspec-propose/shared/task-slicing.md',
  'claude/commands/opsx/update.md',
  'claude/commands/opsx/propose.md',
  'skills/openspec-apply-change/SKILL.md',
  CHANGE_RULES,
  'skills/openspec-archive-change/SKILL.md',
  'skills/openspec-archive-change/shared/yunzhou-task-completion.md',
  'skills/openspec-explainer-video/SKILL.md',
  'claude/commands/opsx/archive.md',
  PROCESS_DOC,
]
const PROMPT_OPTION_HEADER = '| 选项 | 选完后的下一步 |'

/** 取 locator 之后到第一个「。」或换行为止的文字中用「」或 "" 包住的选项名，去掉「（推荐）」与「 (recommended)」。 */
function optionsAfter(text, locator, file) {
  const at = text.indexOf(locator)
  assert.ok(at >= 0, `${file} 缺少：${locator}`)
  const clause = text.slice(at + locator.length).split(/。|\n/)[0]
  return [...clause.matchAll(/「([^」]+)」|"([^"]+)"/g)].map(match => (match[1] ?? match[2]).replace(/（推荐）$| \(recommended\)$/, ''))
}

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

test('用户提问契约：非评审弹窗选项后果表与 8 类弹窗所在规则文件的选项清单相同', async () => {
  const section = sectionBody(await read(USER_PROMPT_CONTRACT), '非评审弹窗选项后果表')
  const headings = [...section.matchAll(/^### (.+)$/gm)].map(match => match[1])
  assert.deepEqual(headings, PROMPT_OPTION_SOURCES.map(([heading]) => heading))
  for (const [heading, file, locator] of PROMPT_OPTION_SOURCES) {
    const rows = tableRows(subsectionBody(section, heading), PROMPT_OPTION_HEADER)
    for (const row of rows) assert.ok(row[1], `「${heading}」的 ${row[0]} 没有写选完后的下一步`)
    const contractOptions = rows.flatMap(row => optionNames(row[0])).sort()
    const ruleOptions = optionsAfter(await read(file), locator, file).sort()
    assert.deepEqual(contractOptions, ruleOptions, `非评审弹窗「${heading}」的选项与 ${file} 不同`)
  }
  assert.match(section, /`<选项原名>（<选完后的下一步>）`/)
  assert.match(section, /`<选项原名>（推荐：<选完后的下一步>）`/)
  assert.match(section, /按标签开头的选项原名/)
  assert.match(section, /本例后果行[^\n]*finding-card\.md`「弹窗问题文字」/, '非评审弹窗没有引用本例后果行的写法')
  const planTier = tableRows(subsectionBody(section, '1. 规划档位确认'), PROMPT_OPTION_HEADER).map(row => `${optionNames(row[0])[0]}（${row[1]}）`)
  assert.deepEqual(planTier, ['确认（继续 apply）', '不确认（停止，重走受影响维度的评审）'])
})

test('用户提问契约：分档确认、预拟草稿与 8 类弹窗的规则文件引用事实源，不复制表格', async () => {
  for (const file of PROMPT_RULE_REFERRERS) {
    const text = await read(file)
    assert.match(text, /user-prompt-contract\.md/, `${file} 没有引用 user-prompt-contract.md`)
    for (const [, , sentence] of TIER_CHECK_SENTENCES) assert.ok(!text.includes(sentence), `${file} 复制了分档核对句：${sentence}`)
    assert.ok(!text.includes(PROMPT_OPTION_HEADER), `${file} 复制了选项后果表`)
  }
  const policy = await read(`${REVIEW_RULES}/gate-policy.md`)
  assert.match(policy.split('\n## 5. ')[1].split('\n## 6. ')[0], /user-prompt-contract\.md`「预拟草稿规则」/, 'gate-policy.md 第 5 节没有引用预拟草稿规则')
  assert.match(policy.split('\n## 6. ')[1].split('\n## ')[0], /user-prompt-contract\.md`「预拟草稿规则」/, 'gate-policy.md 第 6 节没有引用预拟草稿规则')
  const step3 = (await read('skills/openspec-technical-review/SKILL.md')).split('### Step 3 —')[1].split('\n## ')[0]
  assert.match(step3, /第 1、2 轮[^\n]*user-prompt-contract\.md`「预拟草稿规则」/, '技术评审 Step 3 没有为第 1、2 轮停驻提示引用预拟草稿规则')
  const quality = (await read(QUALITY_SKILL)).split('\n## 前置\n')[1].split('\n## ')[0]
  assert.match(quality.split('\n4. ')[1].split('\n5. ')[0], /user-prompt-contract\.md/, '质量评审前置第 4 步没有引用 user-prompt-contract.md')
  const gate = await read(`${REVIEW_RULES}/apply-gate-check.md`)
  assert.match(gate.split('\n').find(line => line.includes('`NEED_CONFIRM`（退出码 1）')), /user-prompt-contract\.md`「分档核对句表」/, 'apply-gate-check.md 的 NEED_CONFIRM 没有引用分档核对句表')
})

test('统一 opsx CLI 入口：package.json、trusted-scripts.mjs 与 migrate-assets.mjs 指向同一路径', async () => {
  const pkg = JSON.parse(await read('package.json'))
  assert.equal(pkg.bin?.opsx, './skills/openspec-technical-review/scripts/opsx.mjs')
  const trusted = await read('skills/openspec-autopilot/scripts/lib/trusted-scripts.mjs')
  assert.match(trusted, /opsxBin:\s*'openspec-technical-review\/scripts\/opsx\.mjs'/)
  const migrate = await read('scripts/migrate-assets.mjs')
  assert.match(migrate, /path\.join\(root,\s*'skills',\s*'openspec-technical-review',\s*'scripts',\s*'opsx\.mjs'\)/)
})
