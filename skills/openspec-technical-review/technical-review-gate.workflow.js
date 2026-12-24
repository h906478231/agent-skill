export const meta = {
  name: 'technical-review-gate',
  description: 'OpenSpec 技术评审门禁：并行调度架构/并发/性能/数据库/安全五个专项评审 Agent，汇总为 review-summary，停在人工确认门禁（编码前，不写业务代码）',
  phases: [
    { title: 'Review', detail: '先按需独立复核业务，再分发同版规格给所选专项' },
    { title: 'Summarize', detail: '汇总各维度风险与建议，产出门禁裁决与人工确认区' },
  ],
}

// preReview 为固定判定，excluded 按未选专项键说明理由。roles 仅用于增量重走。
// changedLocations 可选：{ locations: ['design.md:85-92'], originalHashes: { <相对路径>: <原始 SHA-256> } }。
// change 必填：缺省时报错，不回落到任何默认变更（否则会把评审产物静默写进同名变更目录）。
if (!args || !args.change) {
  throw new Error("缺少必填参数 change：请传入 OpenSpec 变更名，并附上已核对的 preReview")
}
const change = args.change
const base = `openspec/changes/${change}`

// 脚本环境没有文件系统 API，无法自行核实安装来源 —— 因此 skillDir 为必填非空字符串
//（兼容调用方明确传入的项目内源码开发副本路径）；缺失、非字符串或空白时在首次 agent() 调用前直接抛错。
if (typeof args.skillDir !== 'string' || !args.skillDir.trim()) {
  throw new Error('缺少必填参数 skillDir：请由主调用方传入已核实的 openspec-technical-review 安装目录（兼容项目明确选择的源码开发副本）')
}
const rawSkillDir = args.skillDir.trim()
const skillDir = rawSkillDir.replace(/\/+$/, '') || rawSkillDir
const SD = skillDir
const locateHint = `本 skill 的安装目录（下称 SKILL_DIR）为：${SD}。所有同包规则、脚本与跨 skill 必读文件一律以此目录为基准定位；任一必读文件缺失时立即停止并报告缺失的相对路径，严禁搜索或借用其他安装版本，不得发布通过结论。`

// 每个专项评审角色：读取同版提案、设计、规格，返回结构化结果。
// 角色提示词固化在 <SKILL_DIR>/roles/<key>.md，子 agent 需先读取该文件作为自身评审准则。
// 随 skill 安装即可跨项目复用，不依赖被评审项目的目录结构。
const ROLES = [
  { key: 'architecture', title: '架构评审', focus: '模块划分/服务边界/数据流/扩展能力/失败处理/一致性边界' },
  { key: 'concurrency', title: '并发评审', focus: '多消费者安全/MQ重复消费/幂等/锁竞争/数据一致性/状态机交错' },
  { key: 'performance', title: '性能评审', focus: 'SQL性能/N+1/大数据量/JVM压力/网络调用/缓存/容量估算(10万≤10分钟)' },
  { key: 'database', title: '数据库评审', focus: '表结构/索引/访问模式/数据增长与清理/分库分表/加密唯一键/Doris' },
  { key: 'security', title: '安全评审', focus: '权限越权(IDOR)/数据泄露脱敏/参数校验/接口限流/CSV注入/加密合规' },
]

const decision = args.preReview
const uniqueKeys = (list, allowed) => Array.isArray(list) && list.length === new Set(list).size && list.every(k => allowed.includes(k))
const technical = ROLES.map(r => r.key)
if (['tier', 'level', 'addRoles', 'skipRoles'].some(k => args[k] !== undefined) || decision?.decision !== 'required' ||
    !['L1', 'L2', 'L3'].includes(decision.tier) || !['MVP', '完整方案'].includes(decision.solution) ||
    !/^[a-f0-9]{64}$/.test(decision.previous) || typeof decision.business !== 'boolean' ||
    !uniqueKeys(decision.roles, technical) || !uniqueKeys(decision.signals, decision.roles) ||
    decision.tier === 'L1' && (decision.business || decision.signals.length) || !decision.business && !decision.roles.length) {
  throw new Error('缺少有效评审判定，不能用旧参数选择范围，请重新判定')
}
const level = decision.tier
const skipped = ROLES.filter(r => !decision.roles.includes(r.key)).map(({ key }) => ({ key, reason: decision.excluded?.[key] }))
if (skipped.some(r => typeof r.reason !== 'string' || !r.reason.trim()) || Object.keys(decision.excluded ?? {}).length !== skipped.length) {
  throw new Error('判定缺少未选专项的客观理由，或与角色冲突')
}
const signalRoles = ROLES.filter(r => decision.signals.includes(r.key))
const scope = ROLES.filter(r => decision.roles.includes(r.key))
if (decision.business) scope.unshift({ key: 'business', title: '独立业务复核', focus: '从用户原文独立核对重要规则和反例、业务增删与场景覆盖' })
const requested = args.roles ?? []
if (!uniqueKeys(requested, scope.map(r => r.key))) throw new Error('重跑角色须为应审范围内的唯一键')
const requestedRerun = requested.length ? scope.filter(r => requested.includes(r.key)) : scope

const FINDING_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'severity', 'businessImpact', 'location', 'module', 'plainLanguage', 'trigger', 'impact', 'fix'],
  properties: {
    id: { type: 'string' },
    severity: { type: 'string', enum: ['Blocker', 'Major', 'Minor'] },
    // 影响业务功能：该问题影响哪些业务功能，供产品/项目经理判断影响范围
    businessImpact: { type: 'string' },
    location: { type: 'string' },
    // 涉及代码模块：需改动的代码模块/表，供工作量评估
    module: { type: 'string' },
    // 一句话白话：面向没参与设计的人，不得出现未解释的专有名词
    plainLanguage: { type: 'string' },
    // 触发场景：什么输入/时序/数据量/故障 → 出现什么可观测现象；缺码或错码先核对，不凭格式降级
    trigger: { type: 'string' },
    // 不修的后果：影响面（哪些用户/数据/接口）+ 严重度，禁止「可能有风险」这类空话
    impact: { type: 'string' },
    // 建议修复：可直接执行的修改方向，落到文件/表/接口粒度
    fix: { type: 'string' },
    // 闭环状态：缺省视为 open（保守计入裁决）。重走门禁时按 shared/closed-loop-verification.md 的判定填 closed/risk-accepted/false-positive
    status: { type: 'string', enum: ['open', 'closed', 'risk-accepted', 'false-positive', 'deferred'] },
  },
}

const REVIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['role', 'verdict', 'blockers', 'findings', 'pendingTriggers', 'report', 'ledger'],
  properties: {
    role: { type: 'string' },
    businessCoverage: { type: 'array', items: { type: 'object', required: ['rule', 'scenario', 'basis', 'conclusion'],
      properties: { rule: { type: 'string' }, scenario: { type: 'string' }, basis: { type: 'string' }, conclusion: { type: 'string' },
        expectedResult: { type: 'string' }, designResult: { type: 'string' } } } },
    verdict: { type: 'string', enum: ['通过', '有条件通过', '打回'] },
    blockers: { type: 'array', items: { type: 'string' } },
    report: { type: 'string' },
    ledger: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'status'], properties: { id: { type: 'string' }, status: FINDING_SCHEMA.properties.status } } },
    closures: { type: 'array', items: {
      type: 'object', additionalProperties: false, required: ['id', 'basis'],
      properties: { id: { type: 'string' }, basis: { type: 'string' } },
    } },
    findings: { type: 'array', items: FINDING_SCHEMA },
    // 沿用完整 finding 字段，避免汇总补正代码后还要重建丢失的上下文。
    pendingTriggers: { type: 'array', items: FINDING_SCHEMA },
  },
}

phase('Review')

const keys = rs => rs.map(r => r.key).join(', ')
// 角色与汇总共用同一份评审输入；文件读取交给子 agent，workflow 本身不访问文件系统。
const assumptionsRequired = level === 'L2' || level === 'L3'
const closedLoopNeeded = Boolean(requested.length || args.changedLocations !== undefined || args.frozen)
const requiredAssets = [
  'shared/finding-format.md',
  'shared/gate-policy.md',
  'shared/artifact-publication.md',
  'scripts/implementation-gate.mjs',
  'scripts/review-write.mjs',
  'scripts/opsx.mjs',
  ...scope.map(r => `roles/${r.key}.md`),
  ...(assumptionsRequired ? ['../openspec-explore/shared/operating-assumptions.md'] : []),
  ...(closedLoopNeeded ? ['shared/closed-loop-verification.md'] : []),
]
const baseline = await agent(
  [
    locateHint,
    `第一步（前置缺件核对）：先核对 ${SD} 下本次必读相对路径是否全部存在：${JSON.stringify(requiredAssets)}；若检测到重跑（已有任一纳入维度报告或汇总）或 design.md 含「## 评审意见闭环记录」，一并核对 ${SD}/shared/closed-loop-verification.md（未选专项与当前等级不需要的文件不列入）。发现任何缺件时立即短路，跳过依赖缺失脚本或规则的步骤，严禁借用其他安装版本，仅返回 { "missingAssets": [<缺失相对路径>] }。`,
    assumptionsRequired ? `用固定 design 正文按 ${SD}/../openspec-explore/shared/operating-assumptions.md 核对运行假设；缺失或不符时返回 assumptionsValid: false，不分发给评审角色。` : '本等级不要求检查运行假设；assumptionsValid 返回 true。',
    `按 ${SD}/shared/gate-policy.md 第 5 节，在分发前固定 ${base} 的规划内容与文件集合。`,
    `行文输入须与脚本快照中的原始摘要、任务内容摘要一致。通过 node ${SD}/scripts/review-write.mjs publication-context ${base} 读取 baselineSequence 作为 registrationBase。存在 .opsx/state.json 或受管标记即为受管，状态缺失时停止。`,
    `调用 node ${SD}/scripts/implementation-gate.mjs pre-review ${base}，核对判定与 ${JSON.stringify(decision)} 中的等级、方案、角色、信号和未选理由一致。返回实际 previous；检查事实摘录、版本与全部直接调用方，缺失或矛盾、重要规则未选业务、判定不符时 factsValid=false。独立列出所有重要规则对应的能力/场景名 coverageRequired；返回 priorPending 和已核对可沿用角色 reusable。冻结时核实业务阻断处理记录后才返回 businessResolved=true。`,
    `只读，返回 proposal、design 的全文、planningTexts（tasks.md 及所有 specs 文件的原文）、originalHashes（相对路径到哈希）、tasksHash、registrationBase、priorReview（是否已有任一纳入维度的报告或汇总）。分发前运行 node ${SD}/scripts/review-write.mjs snapshot ${base}，将完整 JSON 输出作为字符串放入 writeSnapshot，并核对与固定规划一致。无法读取或验证时不要编造值。`,
  ].join('\n'),
  { label: 'capture-input', phase: 'Review', schema: {
    type: 'object', additionalProperties: false,
    properties: {
      missingAssets: { type: 'array', items: { type: 'string', minLength: 1 } },
      proposal: { type: 'string', minLength: 1 },
      design: { type: 'string', minLength: 1 },
      planningTexts: { type: 'object', additionalProperties: { type: 'string' } },
      priorReview: { type: 'boolean' },
      assumptionsValid: { type: 'boolean' },
      managed: { type: 'boolean' }, previous: { type: 'string' }, factsValid: { type: 'boolean' }, businessResolved: { type: 'boolean' },
      coverageRequired: { type: 'array', items: { type: 'string' } },
      priorPending: { type: 'array', items: { type: 'string' } }, reusable: { type: 'array', items: { type: 'string' } },
      writeSnapshot: { type: 'string', minLength: 1 },
      originalHashes: { type: 'object', additionalProperties: { type: 'string', pattern: '^[0-9a-f]{64}$' } },
      tasksHash: { type: 'string', pattern: '^[0-9a-f]{64}$' },
      registrationBase: { type: 'integer', minimum: 0 },
    },
  } }
)
const missingAssets = Array.isArray(baseline?.missingAssets)
  ? baseline.missingAssets.map(item => (typeof item === 'string' ? item.trim() : '')).filter(Boolean)
  : []
if (missingAssets.length) {
  throw new Error(`选定安装目录（${SD}）缺少本次评审必需文件，停止分发，不借用其他安装版本：${missingAssets.join(', ')}`)
}
const isHash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
if (!baseline?.proposal?.trim() || !baseline?.design?.trim() || !isHash(baseline.tasksHash) ||
    typeof baseline.writeSnapshot !== 'string' || !baseline.writeSnapshot.trim() ||
    !baseline.planningTexts || typeof baseline.planningTexts !== 'object' ||
    typeof baseline.priorReview !== 'boolean' ||
    !Number.isSafeInteger(baseline.registrationBase) || baseline.registrationBase < 0 ||
    !['proposal.md', 'design.md', 'tasks.md'].every(path => isHash(baseline.originalHashes?.[path])) ||
    !Object.values(baseline.originalHashes).every(isHash)) {
  throw new Error('无法固定评审输入和登记基线，停止评审，不发布可签字裁决')
}
if (assumptionsRequired && baseline.assumptionsValid !== true) throw new Error('运行假设缺失或不符合要求，停止分发；先用 /opsx:update 补写')
const { proposal, design, planningTexts, priorReview, writeSnapshot, managed, assumptionsValid: _assumptionsValid, missingAssets: _missingAssets, ...inputVersion } = baseline
const { originalHashes } = inputVersion
const rangeRule = `${SD}/shared/closed-loop-verification.md「重走时的评审范围」`

// 调用方的位置只能证明属于某版输入。是否覆盖实质差异仍由主会话按旧版本逐处核对。
function matchesInput(candidate) {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return false
  const paths = Object.keys(originalHashes)
  return Object.keys(candidate).length === paths.length && paths.every(file => candidate[file] === originalHashes[file])
}

const fixed = JSON.parse(writeSnapshot)
if (baseline.factsValid !== true) throw new Error('事实或判定依据不成立，停止分发')
if (baseline.previous !== decision.previous || fixed.previous !== decision.previous || !matchesInput(fixed.planning) || fixed.taskContent !== baseline.tasksHash) {
  throw new Error('判定或规划快照不一致，停止分发')
}
const specs = Object.fromEntries(Object.entries(planningTexts).filter(([file]) => file.startsWith('specs/')))
if (!Object.keys(specs).length || Object.keys(specs).some(k => !originalHashes[k] || !specs[k]?.trim()) ||
    Object.keys(originalHashes).some(k => k.startsWith('specs/') && !specs[k])) throw new Error('固定规格不完整')
if (decision.business !== Boolean(baseline.coverageRequired?.length)) throw new Error('业务判定与重要场景不符')
const coordinates = value => {
  if (typeof value !== 'string') return false
  const match = /^([^:\n]+):[1-9]\d*(?:-[1-9]\d*)?$/.exec(value)
  return Boolean(match && Object.prototype.hasOwnProperty.call(originalHashes, match[1]))
}
const supplied = args.changedLocations
const candidateLocations = matchesInput(supplied?.originalHashes) && Array.isArray(supplied.locations) && supplied.locations.every(coordinates)
  ? supplied.locations : null

let rerun = requestedRerun
let locations = []
let scopeNote = '首轮或无需限定范围：审 proposal 与 design 全文。'
if (priorReview || requested.length || supplied !== undefined) {
  const check = await agent([
    locateHint,
    `只读。按 ${rangeRule} 核对重走范围。不要重新读取磁盘上的本轮规划正文。`,
    `逐维度比对其最后一次完成评审的输入，核对旧正文哈希、变化前后的完整文件集合与每处实质差异；含任务进度排除。`,
    `运行假设的旧值与当前值不同时，不论登记为措辞、范围收窄还是条件落点，都按 ${SD}/../openspec-explore/shared/operating-assumptions.md 的方向判据逐行比较旧值与新值。出现放宽、新增数量对象、含义变化、混合或无法判断，或比较结果与登记档位不一致时，返回 assumptions-changed；措辞登记的说明不以「用户选择：」开头时，返回 assumptions-changed；范围收窄或条件落点登记的说明不以「用户选择：」开头或未写触发阈值时，返回 assumptions-changed。全部符合时按登记的位置核对，不因运行假设返回 assumptions-changed。`,
    `核对当前 specs/tasks 的行为依据；规格单独改变也要核对影响，业务含义变化先重判业务，新增或待执行角色不能沿用，缺失返回 planning-incomplete。`,
    `覆盖全部相关差异才返回 covered。存在漏登记、旧正文不可核对或无法确认范围，返回 unknown；只有能确定影响的维度才写 roles，影响不明或区块变化则全量。`,
    `受管定稿后从 state.planningUpdates 读取登记，措辞与收窄的用户选择说明取对应行的 basis，文件级记录不能缩为单行。非受管定稿后只从汇总摘取位置，严禁把结论传给评审角色。定稿前可在 locations 写 design.md 的决策节编号（如 D5）或固定输入的文件:行号。`,
    `全部纳入维度：${keys(scope)}；申请重走：${keys(requestedRerun)}。`,
    `固定规划：${JSON.stringify({ 'proposal.md': proposal, 'design.md': design, ...planningTexts })}`,
    `固定版本：${JSON.stringify(inputVersion)}`,
    candidateLocations ? `调用方位置（版本匹配，仍须查覆盖）：${JSON.stringify(candidateLocations)}` : '没有可使用的调用方位置；从同一固定输入重新核对，不可核对时审全文。',
  ].join('\n'), { label: 'check-coverage', phase: 'Review', schema: {
    type: 'object', additionalProperties: false, required: ['status', 'roles', 'locations'], properties: {
      status: { type: 'string', enum: ['covered', 'unknown', 'assumptions-changed', 'planning-incomplete'] },
      roles: { type: 'array', items: { type: 'string' } },
      locations: { type: 'array', items: { type: 'string' } },
    },
  } })
  if (args.frozen && check?.status !== 'covered') throw new Error('冻结后只能补齐同版待执行专项')
  if (check?.status === 'planning-incomplete') throw new Error('规划缺少行为依据，停止评审；先用 /opsx:update 补齐规划')
  const validRoles = Array.isArray(check?.roles) && check.roles.length > 0 && check.roles.every(key => scope.some(r => r.key === key))
  const noLocations = !Array.isArray(check?.locations) || !check.locations.length || !check.locations.every(value => coordinates(value) || /^D\d+$/.test(value))
  if (check?.status !== 'assumptions-changed' && validRoles) {
    rerun = scope.filter(r => requestedRerun.includes(r) || check.roles.includes(r.key))
  } else rerun = scope
  if (check?.status === 'covered' && validRoles && !noLocations) {
    locations = check.locations
    scopeNote = '登记覆盖核对通过。按以下纯文本位置限定本轮新发现的范围：' + JSON.stringify(locations)
  } else {
    scopeNote = check?.status === 'assumptions-changed'
      ? '运行假设已变化，全部纳入维度按新假设审 proposal 与 design 全文，不沿用结论。'
      : '登记覆盖或旧输入无法核对；受影响维度审 proposal 与 design 全文，不沿用对应旧报告。'
  }
}
const pending = baseline.priorPending ?? []
if (!uniqueKeys(pending, decision.roles)) throw new Error('待执行角色与判定不符')
const reusable = baseline.reusable ?? []
if (args.frozen) {
  if (!priorReview || !pending.length || !baseline.businessResolved || !decision.business ||
      scope.some(r => !pending.includes(r.key) && !reusable.includes(r.key))) throw new Error('冻结后缺少业务处理或沿用依据')
  rerun = scope.filter(r => pending.includes(r.key))
} else {
  rerun = scope.filter(r => rerun.includes(r) || pending.includes(r.key) || !reusable.includes(r.key))
}
const reuse = scope.filter(r => !rerun.includes(r))
const incremental = reuse.length > 0
const review = async r => {
  const priorReport = fixed.reports?.[`review/${r.key}.md`]
  const range = pending.includes(r.key) || !isHash(priorReport)
    ? '本角色首次纳入或之前未执行，核对同版提案、设计与增量规格全文。' : scopeNote
  const result = await agent(
    [
      `你是「${r.title} Agent」，在 OpenSpec 技术评审门禁（编码前）审查一个已确定但尚未实现的技术方案。`,
      `严格铁律：本阶段不写任何业务代码，只识别问题并给建议。`,
      '按同版场景核对技术约束。每轮建议须比较最小修复仍失败的证据、更小替代与代价，未经用户确认不得扩大范围或把建议直接转为条件。',
      ``,
      locateHint,
      ``,
      `第一步：读取以下文件作为本次评审的准则（任一必读文件缺失时立即停止并报告缺失相对路径，严禁借用其他安装版本，不得发布通过结论）；只读本维度上一轮 ${base}/review/${r.key}.md（存在时），不读其他维度或汇总：`,
      `  · ${SD}/roles/${r.key}.md —— 你的角色定位、审查清单、本维度闭环判据；`,
      `  · ${SD}/shared/finding-format.md —— finding 10 个字段、五条硬规则、维度结论取值；`,
      `  · ${SD}/shared/closed-loop-verification.md —— 上轮闭环验证规则（仅重跑或 design.md 含「## 评审意见闭环记录」时必读）。`,
      `第二步：只使用下面传入的 proposal.md、design.md 和增量规格正文；不重新读取磁盘上的方案。先读取「运行假设」区块（如有），用其威胁模型与规模上限判断触发场景。`,
      JSON.stringify({ 'proposal.md': proposal, 'design.md': design, ...specs }),
      `第三步（上轮闭环验证）：按 ${rangeRule} 先处理上轮闭环。仅当 design.md 末尾存在「## 评审意见闭环记录」区块时执行，完全按 ${SD}/shared/closed-loop-verification.md 的规则处理其中「维度」属于你（${r.title}）的每一行，并结合角色文件里的「本维度闭环判据」判定。你是全新上下文，没有上轮记忆 —— 不做这一步就会重复报同一问题或漏掉验证。`,
      `第四步：按 ${rangeRule}。${range} 不读取该范围以外的登记结论，不读取 review-summary.md 或其他维度的报告。`,
      `围绕 ${r.focus} 逐项审查。每条 finding 含 id/severity(Blocker|Major|Minor)/location/plainLanguage/trigger/impact/fix，字段含义与硬规则以 ${SD}/shared/finding-format.md 为准。触发方式代码按硬规则 4；Blocker 与 Major 的 impact 以目标关系前缀 [目标 N]、[原有] 或 [不命中] 开头，判据见 ${SD}/shared/finding-format.md 硬规则 5，写不出 N 时不得写 [目标 N]。缺码或错码的 Blocker、Major 连同 ID、触发场景、位置和后果先放入 pendingTriggers，不先写入「建议」或「假设外观察」，也不凭格式降级。新问题用新 ID，避免与闭环记录中的历史 ID 冲突。`,
      managed
        ? `第五步：返回结构化 Findings、ledger、pendingTriggers 和 closures。核对修复已落地的历史 finding 在 closures 提供原 ID 和可定位的 basis。未核实的条目保持开放。report 返回空文本，Markdown 由发布命令生成。`
        : `第五步：为存量变更返回拟发布的 Markdown（report）、Finding 台账（ledger）和 Findings，不直接写入 ${base}/review/${r.key}.md。`,
      `最后：返回 role/verdict/blockers/findings/pendingTriggers/report/ledger。未闭环 Blocker 列入 blockers；没有待核对条目时返回空数组。`,
    ].join('\n'),
    { label: `review:${r.key}`, phase: 'Review', schema: REVIEW_SCHEMA }
  )
  if (result?.role !== r.key || !['通过', '有条件通过', '打回'].includes(result.verdict) || !Array.isArray(result.findings)) throw new Error(`角色不可用或无有效结果：${r.key}`)
  return result
}
const business = rerun.find(r => r.key === 'business')
const reviews = []
let pendingRoles = []
if (business) {
  const first = await review(business)
  if (!baseline.coverageRequired.every(name => first.businessCoverage?.some(row => row.scenario === name &&
      [row.rule, row.basis, row.conclusion].every(v => typeof v === 'string' && v.trim())))) throw new Error('业务覆盖缺少场景、依据或结论，交回独立角色补齐')
  reviews.push(first)
  if (first.verdict === '打回' || first.blockers?.length || first.pendingTriggers?.length ||
      first.findings.some(f => f.severity === 'Blocker' && !/^\[(原有|不命中)\]/.test(f.impact))) {
    pendingRoles = rerun.filter(r => r.key !== 'business').map(r => r.key)
    rerun = [business]
  }
}
reviews.push(...await parallel(rerun.filter(r => r.key !== 'business').map(r => () => review(r))))
phase('Summarize')
const reuseNote = [
  `分级 ${level}；全部应审：${keys(scope)}；信号映射：${keys(signalRoles)}；未选依据：${JSON.stringify(skipped)}。`,
  `previous 为 ${decision.previous}；pendingRoles 为 ${JSON.stringify(pendingRoles)}。待执行不链接旧报告，未补齐时保持 BLOCKED。冻结后只补齐同轮待执行项，不重开评审。`,
  `转录业务角色 businessCoverage，逐条核对依据和计算结果。缺项停止发布。每轮核对最小修复、失败证据、替代和代价，未经确认的扩展建议只交主会话询问用户，不得转为条件或任务；保留原问题，冻结后不因建议重开评审。`,
  incremental ? `标注「沿用上轮」：${keys(reuse)}。核对沿用依据，缺失时不要推测、不要编造上轮结论。` : '不沿用旧结果。',
].join('\n')

const summary = await agent(
  (managed ? [
    locateHint,
    reuseNote,
    `按 ${SD}/shared/artifact-publication.md 与 ${SD}/shared/gate-policy.md 核对角色结果、历史台账、条件落点、撤销和运行假设。`,
    `新条件保留来源 finding ID、原文和待处理状态。实质阻断或条件未闭环时按 Step 3 交主会话；运行假设放宽须全量重审。`,
    `调用 node ${SD}/scripts/opsx.mjs review-publish ${change}，从 stdin 传 expected、baselineSequence、round、roles、rerun、findings、closures 和 conditions，tier 为 ${level}。roles 为纳入维度 [${keys(scope)}]，rerun 为重跑维度 [${keys(rerun)}]。expected 原样取分发前固定快照，baselineSequence 为 ${inputVersion.registrationBase}。改写了规划或快照丢失时停止发布。`,
    `按 ${SD}/shared/artifact-publication.md 转录已复核的 closures 和人工处理决定。未经用户决定不得标记 risk-accepted、false-positive 或 deferred。`,
    `结构化结果：${JSON.stringify(reviews)}。字段转换：businessImpact → feature，module → modules，plainLanguage → summary，fix → recommendation，role 来自评审维度。`,
    `固定写入版本：${writeSnapshot ?? '无，停止发布'}`,
    `只在 CLI 返回可批准时提示负责人运行 opsx approve ${change}。`,
  ] : [
    `你是技术评审门禁的汇总人。`,
    locateHint,
    reuseNote,
    `本轮重跑维度的结构化结论如下（JSON）：`,
    JSON.stringify(reviews, null, 2),
    ``,
    `裁决与留痕规则以 ${SD}/shared/gate-policy.md 为准，先读取它。`,
    `用候选 report 和沿用报告准备汇总。逐维度按原 ID 核对历史台账、开放台账与 Findings、旧开放 Blocker 的处理依据、原发现与处理记录；不符保留旧报告并保持 BLOCKED。不得直接写汇总或角色报告。汇总项与顺序必须与 ${SD}/SKILL.md 的 Step 2 一致（共 18 项）：`,
    `1) 摘要（给非设计者看）：三句话说清「发现了什么 / 能不能开工 / 卡在哪」，不使用专有名词。有不针对具体问题的阻断或提示时，第一句写 ${SD}/shared/finding-card.md「流程提示句」中对应的句子。`,
    `2) 业务影响地图：按业务功能分组列出 Blocker/Major/Minor 数量与主要风险。表格之后按 ${SD}/shared/finding-card.md 的格式、用词规则与固定句子为每条开放问题写问题卡片。`,
    `3) 代码改动范围：按代码模块聚合改动类型与预估影响，用于工作量评估。`,
    `4) 先复核 pendingTriggers（按 ${SD}/shared/finding-format.md 硬规则 4），场景成立则补正代码并按后果定级，再按范围分流；确认不成立才归入假设外观察，在疑似误报检测保留原 ID 与依据。归入假设外观察只适用于本轮新发现的待核对条目；台账已有的开放 Blocker 与 Major 不因触发场景落到收窄后的假设外而改变状态。后果足以阻断且未核实则请原维度补证，保持 BLOCKED。不保存待核对条目中间文件。误报检测另按 ${SD}/shared/gate-policy.md 第 4 节处理。`,
    `5) 门禁裁决：对全部纳入维度（重跑+沿用）求值，判定规则见 ${SD}/shared/gate-policy.md。未闭环 Blocker = findings 表中 severity=Blocker 且 status=open（含缺省）的项，不含 impact 前缀为 [不命中] 或 [原有] 的项。先核对目标关系前缀，缺失或不符合判据时补正，在汇总写出补正的 ID 与依据。`,
    `6) 各维度结论一览表（维度 | 结论 | Blocker数 | Major数 | Minor数 | 本轮重跑/沿用上轮/未纳入/不适用）。「假设外观察」与「建议」不计入计数、维度结论或门禁裁决，不复制到汇总。`,
    `7) 疑似误报检测：列出可能的误报、过度建议、跨维度矛盾，分「自动降级建议」与「需人工判断」两类。`,
    `8) 已确认风险详细清单：按维度+严重级别汇总，使用完整 10 字段表格（含「影响业务功能」「涉及代码模块」「闭环状态」）。`,
    `9) 待处理条件：按 ${SD}/shared/gate-policy.md 第 1、5 节说明修复是否新增机制，将待选择条目交主会话；尚未决定或未写入所选修复时保持 BLOCKED。`,
    `10) 跨维度冲突清单：不同维度建议互相矛盾时列出，冲突项必须在 design.md 闭环、不得同时进入 tasks.md。`,
    `11) 条件清单按 ${SD}/shared/gate-policy.md 第 1 节；对应任务或行号也接受只改规划的 <文件>:<行号>。新条件写为待处理，保存来源 finding ID、维度及原文；无落点的已处理条件仍视同 Blocker。`,
    `12) 上轮闭环验证结果（仅当各维度 review 中存在「上轮闭环验证」小节时）：汇总哪些历史 finding 已闭环、哪些声称已闭环但实际未闭环，并给出各自的 status 取值。任何「声称已闭环但实际未闭环」的项一律按未闭环 Blocker 计入裁决。`,
    `13) 术语表：只列本次评审实际出现的专有名词 → 白话解释。这是让签字人真正读懂 Blocker 的前提。`,
    `14) 分级结论：按固定判定 ${level} 列方案、信号、专项和未选理由，不覆盖分级行。`,
    `15) 评审输入版本：按 ${SD}/shared/gate-policy.md 第 5 节转录分发时固定的原始 SHA-256、任务内容 SHA-256 与登记基线序号，不用当前值替换。输入无法确认或当前文件集合或原始哈希不一致时，裁决为 BLOCKED，不发布可签字裁决。`,
    `分发时固定的输入版本：${JSON.stringify(inputVersion)}`,
    `16) 定稿与签字后修改：覆盖汇总前先读取既有 review-summary.md（如存在）。按 ${SD}/shared/gate-policy.md 第 5 节写「定稿轮：R<n>」与登记表，保留旧登记行。尚未达到定稿条件时不新写定稿轮。收窄范围或接受风险清除最后一条实质 Blocker 后，也先处理条件再定稿。运行假设放宽（含混合或方向无法判断）须保持 BLOCKED 并全量重审；措辞与用户选择的收窄不重走，方向判据见 ${SD}/../openspec-explore/shared/operating-assumptions.md。`,
    `17) 收敛检查：按 ${SD}/shared/gate-policy.md 第 6 节，自第 3 轮起写表，列为轮次 | 纳入维度数 | 新增 Blocker | 新增 Major | 开放 Blocker。第 1、2 轮不写此节，只在既有小节保留统计依据。从第 3 轮的评审结果起冻结方案，裁决为 BLOCKED 时只列收窄范围、移到后续变更、risk accepted。`,
    `18) 人工确认区：人工确认区是最后一节，正文引用这几行时不从行首写起。不生成独立签字示例，代码块和 HTML 注释也不例外。签字说明使用普通文字，只在人工确认区保留待用户填写的签字行。按 ${SD}/shared/gate-policy.md「机器可读裁决行」的格式先写 "Gate-Level: ${level}" 与 "Gate-Verdict: <READY_FOR_HUMAN_APPROVAL 或 BLOCKED，取第 5 项裁决>" 两行，再留一行 "Technical Review Approved: __________"（待人工填写），并注明批准前禁止 /opsx:apply；L3 追加一行 "复核: __________"（建议第二人复核，非必填）。`,
    `使用 ${SD}/scripts/opsx.mjs review-publish ${change} 发布，按 ${SD}/shared/artifact-publication.md 传同版 expected、baselineSequence、previous、roles、rerun、pendingRoles 和结构化结果。`,
    `固定写入版本：${writeSnapshot ?? '无，停止发布'}`,
    `若本轮裁决为 BLOCKED，按 ${SD}/shared/gate-policy.md 第 6 节判断是否提供收敛选项；第 1、2 轮回改方案时，明确提示回改 design.md 后须登记 Blocker 的闭环记录。只给出决策所需的信息，不替用户选择。`,
  ]).join('\n'),
  { label: 'summarize', phase: 'Summarize' }
)

log(`技术评审汇总已返回（${incremental ? '增量重走' : '全量'}），先确认共用写入入口成功落盘。按 ${SD}/SKILL.md 的 Step 3 处理开放 finding。可签字时${managed ? `请在终端运行：opsx approve ${change}` : '请负责人在旧报告写入 Technical Review Approved'}。`)

return { change, level, pendingRoles, mode: incremental ? 'incremental' : 'full',
  rerun: rerun.map(r => r.key), reuse: reuse.map(r => r.key), notApplicable: skipped.map(r => r.key), skipped, reviews, summary }
