import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dump } from '../skills/openspec-change-overview/vendor/js-yaml.mjs'

// 通过四个卡点与 /opsx:overview 实际调用的 change-model.mjs 入口验证行为；
// 每个用例在临时目录里构造项目（CONTEXT.md + 变更目录），不改动本仓库。
const SKILL_DIR = fileURLToPath(new URL('../skills/openspec-change-overview', import.meta.url))
const SCRIPT = join(SKILL_DIR, 'scripts/change-model.mjs')

/** 示例术语表：取消的禁用别名为退单、撤单。 */
const GLOSSARY = [
  '# 订单', '', '## Language', '',
  '**Cancellation（取消）**:', '整单取消。', '_Avoid_: 退单、撤单', '',
].join('\n')

/** 示例 spec：两个能力，各含若干 Scenario。 */
const SPECS = {
  'order-cancel': ['已支付订单取消后进入退款中', '超时未支付订单自动取消'],
  'order-refund': ['渠道退款失败'],
}

/** 一个合法的变更模型：每个用例在此基础上修改。 */
function baseModel() {
  return {
    version: 1,
    machines: [{
      id: 'order-status',
      name: '订单状态',
      states: [
        { id: 'PENDING', name: '待支付', initial: true },
        { id: 'PAID', name: '已支付' },
        { id: 'REFUNDING', name: '退款中', diff: 'added' },
        { id: 'CANCELLED', name: '已取消', final: true },
      ],
      transitions: [
        { id: 'T1', from: 'PENDING', to: 'PAID', trigger: '支付成功' },
        { id: 'T3', from: 'PENDING', to: 'CANCELLED', trigger: '超时关闭', guard: '创建后 30 分钟',
          diff: 'changed', before: { guard: '创建后 15 分钟' }, scenarios: ['order-cancel/超时未支付订单自动取消'] },
        { id: 'T5', from: 'PAID', to: 'REFUNDING', trigger: '用户取消', diff: 'added',
          scenarios: ['order-cancel/已支付订单取消后进入退款中'] },
      ],
    }],
    flows: [{
      id: 'cancel-order',
      name: '用户取消订单',
      steps: [
        { id: 'S1', name: '接收取消请求', actor: '用户' },
        { id: 'S2', name: '判断是否已支付', kind: 'decision', diff: 'added', scenarios: ['order-cancel/已支付订单取消后进入退款中'] },
        { id: 'S5', name: '发起渠道退款', async: true, causes: ['T5'], diff: 'added',
          scenarios: ['order-cancel/已支付订单取消后进入退款中'] },
      ],
      edges: [
        { from: 'S1', to: 'S2', diff: 'added' },
        { from: 'S2', to: 'S5', label: '已支付', diff: 'added' },
      ],
    }],
  }
}

/** 由模型生成「可视化判定」小节：默认按模型中的 ID 声明命中。 */
function decisionSection(model) {
  const line = (label, key) => (model && model[key] && model[key].length
    ? `- ${label}：命中 → ${key}: ${model[key].map(item => item.id).join(', ')}`
    : `- ${label}：未命中`)
  return ['## 可视化判定', '', line('状态变动', 'machines'), line('流程变动', 'flows'), ''].join('\n')
}

/** 拼出 design.md：Context 段 + 可视化判定小节 + change-model 代码块。 */
function designText(model, { section = decisionSection(model), extra = '' } = {}) {
  const block = model === null ? '' : ['```change-model', typeof model === 'string' ? model : dump(model, { lineWidth: -1 }), '```', ''].join('\n')
  return ['## Context', '', '订单取消。', '', section, block, extra].join('\n')
}

/**
 * 创建临时项目与 demo 变更目录。
 * @param {object} options glossary：CONTEXT.md 内容，null 表示不写；specs：能力 → Scenario 名称列表；
 *   skillDir：被测脚本所在 skill 目录（默认本仓库，复制到临时目录可模拟缺少 openspec-ste）。
 */
function fixture(t, { glossary = GLOSSARY, specs = SPECS, skillDir = SKILL_DIR } = {}) {
  const repo = mkdtempSync(join(tmpdir(), 'change-model-'))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const write = (rel, text) => {
    const file = join(repo, rel)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
  if (glossary !== null) write('CONTEXT.md', glossary)
  const changeRoot = join(repo, 'openspec/changes/demo')
  mkdirSync(changeRoot, { recursive: true })
  const change = (rel, text) => write(`openspec/changes/demo/${rel}`, text)
  for (const [capability, names] of Object.entries(specs)) {
    change(`specs/${capability}/spec.md`, ['## ADDED Requirements', '', '### Requirement: 示例', '',
      ...names.flatMap(name => [`#### Scenario: ${name}`, '- **WHEN** 条件', '- **THEN** 结果', '']),
    ].join('\n'))
  }
  const script = join(skillDir, 'scripts/change-model.mjs')
  const run = args => {
    const result = spawnSync(process.execPath, [script, ...args], { cwd: repo, encoding: 'utf8' })
    return { code: result.status, out: result.stdout, err: result.stderr, json: () => JSON.parse(result.stdout) }
  }
  const design = (model, options) => change('design.md', designText(model, options))
  const check = () => run(['check', changeRoot])
  return { repo, changeRoot, write, change, design, run, check }
}

/** 检查项摘要：`规则:元素`，便于整体断言。 */
const findings = report => report.blocking.map(item => `${item.rule}:${item.text}`)

// ---------------------------------------------------------------------------
// Slice 01：变更模型可以被检查（Seam：check）
// ---------------------------------------------------------------------------

test('check：合法模型退出码 0，输出与 STE 检查相同字段的 JSON；没有 diff 的迁移视为未变', t => {
  const f = fixture(t)
  f.design(baseModel())
  const result = f.check()
  assert.equal(result.code, 0, result.out + result.err)
  const report = result.json()
  assert.deepEqual(Object.keys(report).sort(), ['blocking', 'exemptions', 'verdict', 'warnings'])
  assert.equal(report.verdict, 'PASS')
  assert.deepEqual(report.blocking, [])
})

test('check：顶层出现 sequences 时报 CM-1 schema 阻断', t => {
  const f = fixture(t)
  f.design({ ...baseModel(), sequences: [] })
  const result = f.check()
  assert.equal(result.code, 1, result.out + result.err)
  const report = result.json()
  assert.equal(report.verdict, 'BLOCKED')
  assert.deepEqual(findings(report), ['CM-1:sequences'])
  assert.equal(report.blocking[0].file, 'design.md')
})

test('check：变更目录不存在时退出码 2', t => {
  const f = fixture(t)
  const result = f.run(['check', join(f.repo, 'openspec/changes/missing')])
  assert.equal(result.code, 2)
  assert.match(result.err, /变更目录不存在/)
})

test('check：步骤 S5 的 causes: [T5] 指向存在的迁移时不报告；指向不存在的迁移时报 CM-1', t => {
  const f = fixture(t)
  f.design(baseModel())
  assert.deepEqual(f.check().json().blocking, [])
  const model = baseModel()
  model.flows[0].steps[2].causes = ['T9']
  f.design(model)
  const report = f.check().json()
  assert.deepEqual(findings(report), ['CM-1:S5'])
  assert.match(report.blocking[0].detail, /T9/)
})

test('check：迁移 ID 在全部状态机内重复、design.md 有两个 change-model 代码块时报 CM-1', t => {
  const f = fixture(t)
  const model = baseModel()
  model.machines.push({ id: 'refund-status', name: '退款状态', states: [{ id: 'A', name: '处理中' }],
    transitions: [{ id: 'T1', from: 'A', to: 'A', trigger: '重试' }] })
  f.design(model)
  assert.deepEqual(findings(f.check().json()), ['CM-1:T1'])
  f.design(baseModel(), { extra: ['```change-model', 'version: 1', '```', ''].join('\n') })
  assert.deepEqual(findings(f.check().json()), ['CM-1:change-model'])
})

test('check：新增迁移 T5 没有 scenarios 时退出码 1，按 CM-3 报告 T5 及其行号', t => {
  const f = fixture(t)
  const model = baseModel()
  delete model.machines[0].transitions[2].scenarios
  f.design(model)
  const result = f.check()
  assert.equal(result.code, 1)
  const report = result.json()
  assert.deepEqual(findings(report), ['CM-3:T5'])
  const lines = readFileSync(join(f.changeRoot, 'design.md'), 'utf8').split('\n')
  assert.match(lines[report.blocking[0].line - 1], /id: T5/)
})

test('check：T6 引用 order-refund/渠道退款成功 而 spec 中没有该 Scenario 时报告缺失的引用', t => {
  const f = fixture(t)
  const model = baseModel()
  model.machines[0].transitions.push({ id: 'T6', from: 'REFUNDING', to: 'CANCELLED', trigger: '渠道退款成功',
    diff: 'added', scenarios: ['order-refund/渠道退款成功'] })
  f.design(model)
  const result = f.check()
  assert.equal(result.code, 1)
  const [item] = result.json().blocking
  assert.equal(`${item.rule}:${item.text}`, 'CM-3:T6')
  assert.match(item.detail, /order-refund\/渠道退款成功/)
})

test('check：order-cancel/已支付订单取消后进入退款中 匹配 spec 中 #### Scenario: 后的文本，引用有效', t => {
  const f = fixture(t, { specs: { 'order-cancel': ['已支付订单取消后进入退款中', '超时未支付订单自动取消'] } })
  f.design(baseModel())
  assert.equal(f.check().code, 0)
  // 能力目录不存在或缺少能力前缀时同样无效。
  const model = baseModel()
  model.machines[0].transitions[2].scenarios = ['已支付订单取消后进入退款中']
  f.design(model)
  assert.deepEqual(findings(f.check().json()), ['CM-3:T5'])
})

test('check：修改的迁移 T3 没有 before 时退出码 1，按 CM-4 报告 T3', t => {
  const f = fixture(t)
  const model = baseModel()
  delete model.machines[0].transitions[1].before
  f.design(model)
  const result = f.check()
  assert.equal(result.code, 1)
  assert.deepEqual(findings(result.json()), ['CM-4:T3'])
})

test('check：状态 CLOSED 已删除而未变迁移 T2 的 to 仍为 CLOSED 时，按 CM-6 报告 T2', t => {
  const f = fixture(t)
  const model = baseModel()
  model.machines[0].states.push({ id: 'CLOSED', name: '已关闭', final: true, diff: 'removed' })
  model.machines[0].transitions.push({ id: 'T2', from: 'PENDING', to: 'CLOSED', trigger: '支付超时' })
  f.design(model)
  const result = f.check()
  assert.equal(result.code, 1)
  assert.deepEqual(findings(result.json()), ['CM-6:T2'])
  // 迁移本身也标为删除时不再报告。
  model.machines[0].transitions[3].diff = 'removed'
  f.design(model)
  assert.equal(f.check().code, 0)
})

test('check：未删除的连线指向已删除的步骤时报 CM-6', t => {
  const f = fixture(t)
  const model = baseModel()
  model.flows[0].steps[0].diff = 'removed'
  f.design(model)
  assert.deepEqual(findings(f.check().json()), ['CM-6:S1->S2'])
})

test('check：design.md 无变更模型也无「可视化判定」小节时退出码 0', t => {
  const f = fixture(t)
  f.design(null, { section: '' })
  const result = f.check()
  assert.equal(result.code, 0, result.out + result.err)
  assert.deepEqual(result.json(), { verdict: 'PASS', blocking: [], warnings: [], exemptions: 0 })
})

for (const [location, text] of [
  ['其他多行标题末行', '可选功能的\n可视化判定\n------------'],
  ['HTML 注释', '<!--\n可视化判定\n------------\n-->'],
  ['多行标题里的链接定义式文字', '背景段落\n[参考资料]: ./notes.md\n可视化判定\n------------'],
  ['下划线中断链接标题后的普通标题', '[参考资料]: ./notes.md "背景说明\n===\n续行"\n可视化判定\n------------'],
  ['分隔线中断链接标题后的普通标题', '[参考资料]: ./notes.md "背景说明\n* * *\n续行"\n可视化判定\n------------'],
  ['引文中断链接标题后的正文', '[参考资料]: ./notes.md "背景说明\n> 引文\n续行"\n可视化判定\n------------'],
  ['列表中断链接标题后的正文', '[参考资料]: ./notes.md "背景说明\n1. 列表\n续行"\n可视化判定\n------------'],
]) {
  test('check：' + location + '中的判定字样不形成小节', t => {
    const f = fixture(t)
    f.change('design.md', ['# 背景', '', text, '', '独立正文。', ''].join('\n'))
    const result = f.check()
    assert.equal(result.code, 0, result.out + result.err)
    assert.deepEqual(result.json(), { verdict: 'PASS', blocking: [], warnings: [], exemptions: 0 })
  })
}

for (const [kind, firstLine] of [
  ['绝对链接定义', '[背景]: /context'],
  ['相对链接定义', '[参考资料]: ./notes.md'],
  ['带标题的链接定义', '[参考资料]: <./notes.md> "背景说明"'],
  ['目标和标题分行的链接定义', '[参考资料]:\n  ./notes.md\n  "背景说明"'],
  ['标题跨行的链接定义', '[参考资料]: ./notes.md "阅读背景\n再查看内容"'],
  ['中文标题跨行的链接定义', '[参考资料]: ./notes.md "背景说明\n续行"'],
  ['标签与标题均跨行的链接定义', '[参考\n资料]:\n  <./meeting notes.md>\n  (背景说明\n  续行)'],
  ['标题中井号缩进四格的链接定义', '[参考资料]: ./notes.md "背景说明\n    ## 续行\n结束"'],
  ['标题中有非首项序号的链接定义', '[参考资料]: ./notes.md "背景说明\n2. 续行\n结束"'],
  ['裸目标转义标点的链接定义', '[参考资料]: ./notes\\(archive\\).md'],
  ['空井号式标题', '##'],
]) {
  const design = [
    '# 背景', '', firstLine, '可视化判定', '------------', '',
    '- 状态变动：命中 → machines: order-status', '- 流程变动：未命中', '',
  ].join('\n')

  test('check：紧邻' + kind + '的下划线标题缺模型时报 CM-5', t => {
    const f = fixture(t)
    f.change('design.md', design)
    const result = f.check()
    assert.equal(result.code, 1, result.out + result.err)
    assert.deepEqual(findings(result.json()), ['CM-5:order-status'])
  })

  test('check：紧邻' + kind + '的下划线标题与模型匹配时通过', t => {
    const f = fixture(t)
    const yaml = dump({ ...baseModel(), flows: [] }, { lineWidth: -1 })
    f.change('design.md', [design, '', '```change-model', yaml, '```', ''].join('\n'))
    const result = f.check()
    assert.equal(result.code, 0, result.out + result.err)
    assert.deepEqual(findings(result.json()), [])
  })
}

for (const [target, body] of [
  ['./work\\ notes.md', '- 状态变动：命中 → machines: order-status\n- 流程变动：未命中'],
  ['./会议\\ 记录.md', '独立正文。'],
]) {
  test('check：裸目标含反斜杠空格时保留完整多行标题 ' + target, t => {
    const f = fixture(t)
    const design = ['# 背景', '', '[参考资料]: ' + target, '可视化判定', '------------', '', body, ''].join('\n')
    f.change('design.md', design)
    const result = f.check()
    assert.equal(result.code, 0, result.out + result.err)
    assert.deepEqual(result.json(), { verdict: 'PASS', blocking: [], warnings: [], exemptions: 0 })
  })
}

for (const [kind, openField, afterHeading, afterDecision] of [
  ['链接标签', '[参考', '', '\n资料]: ./notes.md'],
  ['链接标题与引文', '[参考资料]: ./notes.md "阅读背景', '', '\n> 下一段引文到此结束"'],
  ['链接标题与备注', '[参考资料]: ./notes.md "背景说明', '\n备注"\n', ''],
]) {
  const design = [
    '# 背景', '', openField, '## 可视化判定' + afterHeading,
    '- 状态变动：命中 → machines: order-status', '- 流程变动：未命中' + afterDecision, '',
  ].join('\n')

  test('check：未闭合的' + kind + '后仍报告真实判定标题缺模型', t => {
    const f = fixture(t)
    f.change('design.md', design)
    const result = f.check()
    assert.equal(result.code, 1, result.out + result.err)
    assert.deepEqual(findings(result.json()), ['CM-5:order-status'])
  })

  test('check：未闭合的' + kind + '后真实判定标题与匹配模型通过', t => {
    const f = fixture(t)
    const yaml = dump({ ...baseModel(), flows: [] }, { lineWidth: -1 })
    f.change('design.md', [design, '', '~~~change-model', yaml, '~~~', ''].join('\n'))
    const result = f.check()
    assert.equal(result.code, 0, result.out + result.err)
    assert.deepEqual(findings(result.json()), [])
  })
}

const stateDecisionRows = [
  '- 状态变动：命中 → machines: order-status',
  '- 流程变动：未命中',
]
const stateModelBlock = [
  '', '~~~change-model', dump({ ...baseModel(), flows: [] }, { lineWidth: -1 }), '~~~', '',
]

const noSection = [[0, []], [1, ['CM-5:可视化判定']]]
const realSection = [[1, ['CM-5:order-status']], [0, []]]
for (const [marker, [withoutModel, withModel]] of [
  ['1.', noSection],
  ['01.', noSection],
  ['001)', noSection],
  ['000000001.', noSection],
  ['2.', realSection],
  ['0000000001.', realSection],
]) {
  const design = [
    '# 背景', '', '[参考资料]: ./notes.md "背景说明', marker + ' 列表', '续行"',
    '可视化判定', '------------', '', ...stateDecisionRows, '',
  ]

  for (const [label, model, expected] of [
    ['缺模型', [], withoutModel],
    ['附模型', stateModelBlock, withModel],
  ]) {
    test('check：列表起始序号 ' + marker + ' 的段落边界（' + label + '）', t => {
      const f = fixture(t)
      f.change('design.md', [...design, ...model].join('\n'))
      const result = f.check()
      assert.deepEqual([result.code, findings(result.json())], expected, result.out + result.err)
    })
  }
}

for (const [label, exampleRows, outside, expected] of [
  ['仅示例', [], [], [0, []]],
  ['仅示例加外部模型', stateDecisionRows, stateModelBlock, [1, ['CM-5:可视化判定']]],
  ['示例后真实小节缺模型', [], ['## 可视化判定', '', ...stateDecisionRows, ''], [1, ['CM-5:order-status']]],
  ['示例后真实小节与模型匹配', [], ['## 可视化判定', '', ...stateDecisionRows, ...stateModelBlock], [0, []]],
]) {
  test('check：HTML 预格式化块的边界（' + label + '）', t => {
    const f = fixture(t)
    f.change('design.md', [
      '# 背景', '', '<pre>', '', '[参考资料]: ./notes.md "背景说明', '## 可视化判定', '备注"',
      '', ...exampleRows, '', '</pre>', '', '普通正文。', '', ...outside, '',
    ].join('\n'))
    const result = f.check()
    assert.deepEqual([result.code, findings(result.json())], expected, result.out + result.err)
  })
}

for (const [label, example, decision, expected] of [
  ['带属性及混合大小写', ['  <PRE class="example">', '', '~~~change-model', 'version: [', '~~~', '</pRe>'], true,
    [1, ['CM-5:order-status']]],
  ['贯穿到文末', ['<pre>', '', '~~~change-model', 'version: [', '~~~', '## 可视化判定'], false, [0, []]],
  ['在同一行结束', ['<pre>普通示例。</pre>'], true, [1, ['CM-5:order-status']]],
  ['围栏内的开始标签', ['~~~text', '<pre>', '~~~'], true, [1, ['CM-5:order-status']]],
  ['段落中的行内标签', ['普通正文中的 <pre> 字样。'], true, [1, ['CM-5:order-status']]],
  ['同类的 textarea 元素', ['<textarea>', '', '## 可视化判定', '</textarea>'], false, [0, []]],
]) {
  test('check：HTML 原始文本块的边界（' + label + '）', t => {
    const f = fixture(t)
    const section = decision ? ['## 可视化判定', '', ...stateDecisionRows] : []
    f.change('design.md', ['# 背景', '', ...example, ...section, ''].join('\n'))
    const result = f.check()
    assert.deepEqual([result.code, findings(result.json())], expected, result.out + result.err)
  })
}

const listWithPre = ['- 示例', '  <pre>', '  普通正文。']
const outsideDecision = ['## 可视化判定', '', ...stateDecisionRows, '']

for (const [label, blank, expected] of [
  ['全角空格', '\u3000', noSection[0]],
  ['不换行空格', '\u00a0', noSection[0]],
  ['ASCII 空格', '  ', realSection[0]],
  ['ASCII 制表符', '\t', realSection[0]],
  ['无字符', '', realSection[0]],
]) {
  test('check：STD-10 HTML 块空行（' + label + '）', t => {
    const f = fixture(t)
    f.change('design.md', ['<div>', blank, ...outsideDecision.slice(0, -1), '</div>', ''].join('\n'))
    const result = f.check()
    const report = result.json()
    assert.deepEqual([result.code, findings(report)], expected, result.out + result.err)
    if (result.code === 1) assert.equal(report.blocking[0].line, 5)
  })
}

const quoteFenceExample = ['- > - ~~~text', '  >   内容。', '续行。', '  <pre>', '  普通正文。']
const quoteTitleExample = ['- > 引文', '  第一续行。', '  > =', ...quoteFenceExample.slice(2)]
const quoteIndentedParagraph = ['- > 引文', '  第一续行。', '  >     第二续行。', ...quoteFenceExample.slice(2)]
for (const [label, example, end, scenarios] of [
  ['SPEC-11 引文内列表围栏', quoteFenceExample, '</pre>', noSection],
  ['SPEC-12 同一引文的下划线式标题', quoteTitleExample, '</pre>', noSection],
  ['SPEC-12 同一引文的四列续行', quoteIndentedParagraph, '', realSection],
  ['SPEC-12 有序列表结束引文', ['- > 引文', '2. 新列表。', '  <pre>', '  普通正文。'], '</pre>', noSection],
]) {
  for (const [model, expected, expectedLine] of [
    [[], scenarios[0], end ? undefined : 12],
    [stateModelBlock, scenarios[1], end ? null : undefined],
  ]) {
    test('check：' + label + '（' + (model.length ? '匹配模型' : '无模型') + '）', t => {
      const f = fixture(t)
      f.change('design.md', ['# 背景', '', ...model, ...example, '', ...outsideDecision.slice(0, -1), end, ''].join('\n'))
      const result = f.check()
      const report = result.json()
      assert.deepEqual([result.code, findings(report)], expected, result.out + result.err)
      if (expectedLine !== undefined) assert.equal(report.blocking[0].line, expectedLine)
    })
  }
}

const listQuoteWithPre = ['- > 引文', '续行。', '  <pre>', '  普通正文。']
for (const [label, prefix, example, outside, expected, expectedLine] of [
  ['真实小节缺模型', [], listQuoteWithPre, outsideDecision, realSection[0], 10],
  ['真实小节与模型匹配', stateModelBlock, listQuoteWithPre, outsideDecision, realSection[1]],
  ['引文段落先有四列缩进续行', [], ['- > 引文', '  >     缩进续行。', ...listQuoteWithPre.slice(1)], outsideDecision,
    realSection[0], 11],
  ['同名标题在列表内示例中', [], [...listQuoteWithPre, '', ...outsideDecision.map(line => line && '  ' + line)], [],
    noSection[0]],
  ['同名标题在根层示例中', [], ['- > 引文', '续行。', '<pre>'], outsideDecision, noSection[0]],
  ['引文内围栏内容不能续接为段落', [], ['- > ~~~text', '  > 示例内容', '续行。', '  <pre>'], outsideDecision,
    noSection[0]],
]) {
  test('check：列表引文续行后的 HTML 块边界（' + label + '）', t => {
    const f = fixture(t)
    f.change('design.md', ['# 背景', '', ...prefix, ...example, '', ...outside].join('\n'))
    const result = f.check()
    const report = result.json()
    assert.deepEqual([result.code, findings(report)], expected, result.out + result.err)
    if (expectedLine !== undefined) assert.equal(report.blocking[0].line, expectedLine)
  })
}

for (const [label, closed, prefix, outside, expected] of [
  ['未闭合后只缺模型', false, [], outsideDecision, realSection[0]],
  ['正常闭合后只缺模型', true, [], outsideDecision, realSection[0]],
  ['未闭合后只缺小节', false, [], stateModelBlock, noSection[1]],
  ['正常闭合后只缺小节', true, [], stateModelBlock, noSection[1]],
  ['未闭合后小节与后置模型匹配', false, [], [...outsideDecision, ...stateModelBlock], realSection[1]],
  ['未闭合后小节与前置模型匹配', false, stateModelBlock, outsideDecision, realSection[1]],
]) {
  test('check：退出 HTML 示例所属列表项（' + label + '）', t => {
    const f = fixture(t)
    const end = closed ? ['  </pre>'] : []
    f.change('design.md', ['# 背景', '', ...prefix, ...listWithPre, ...end, '', ...outside].join('\n'))
    const result = f.check()
    assert.deepEqual([result.code, findings(result.json())], expected, result.out + result.err)
  })
}

for (const [label, example, expected] of [
  ['有序列表内容缩进七列', ['123)   示例', '       <pre>', '       ~~~change-model', '       version: [', '       ~~~'],
    realSection[0]],
  ['开始标签与列表标记同行', ['- <pre>', '  ~~~change-model', '  version: [', '  ~~~'], realSection[0]],
  ['列表前缀含制表符', ['-\t示例', '\t<pre>', '\t~~~change-model', '\tversion: [', '\t~~~'], realSection[0]],
  ['列表内有未缩进的段落续行', ['- 示例', '续行。', '  <pre>'], realSection[0]],
  ['下一项包含匹配模型', [
    '- 外层', '  - 示例', '    <pre>', '  - 另一项',
    ...stateModelBlock.join('\n').split('\n').map(line => '    ' + line),
  ], realSection[1]],
  ['分隔线后是根层示例', ['- - -', '  <pre>'], noSection[0]],
  ['非首项序号续行后是根层示例', ['段落', '2. 续行。', '  <pre>'], noSection[0]],
]) {
  test('check：按实际缩进退出 HTML 示例所属列表项（' + label + '）', t => {
    const f = fixture(t)
    f.change('design.md', ['# 背景', '', ...example, ...outsideDecision].join('\n'))
    const result = f.check()
    assert.deepEqual([result.code, findings(result.json())], expected, result.out + result.err)
  })
}

const htmlAfterList = ['- 输入参数', '<div>示例</div>', '', '  <pre>']
const preDecision = [...outsideDecision.slice(0, -1), '  </pre>']
for (const [label, before, inside, outside, expected, expectedLine] of [
  ['闭合 pre 内的标题', htmlAfterList, preDecision, [], noSection[0]],
  ['闭合 pre 内的模型围栏', htmlAfterList, ['~~~change-model', 'version: [', '~~~', '  </pre>'], [], noSection[0]],
  ['闭合 pre 后有真实小节', htmlAfterList, preDecision, ['', ...outsideDecision], realSection[0], 15],
  ['根层 div 正文里的列表标记', ['- 输入参数', '<div>', '- 示例数据', '</div>', '', '  <pre>'],
    preDecision, [], noSection[0]],
  ['根层处理指令中断列表', ['- 输入参数', '<?示例?>', '', '  <pre>'], preDecision, [], noSection[0]],
  ['行内自定义标签续行后的列表内 pre', ['- 输入参数', '<widget>', '  <pre>'], ['  普通正文。'],
    outsideDecision, realSection[0]],
]) {
  test('check：列表后的 HTML 块范围（' + label + '）', t => {
    const f = fixture(t)
    f.change('design.md', ['# 背景', '', ...before, ...inside, ...outside, ''].join('\n'))
    const result = f.check()
    const report = result.json()
    assert.deepEqual([result.code, findings(report)], expected, result.out + result.err)
    if (expectedLine !== undefined) assert.equal(report.blocking[0].line, expectedLine)
  })
}

const listWithFence = ['- 示例', '  ~~~text', '  列表内的样例']
const rootFence = ['~~~', '  <pre>', '  普通正文。', '', ...outsideDecision.slice(0, -1), '  </pre>', '~~~']
for (const [label, example, outside, expected, expectedLine] of [
  ['原样只含根层围栏示例', [...listWithFence, ...rootFence], [], noSection[0]],
  ['根层围栏后真实小节缺模型', [...listWithFence, ...rootFence], ['', ...outsideDecision], realSection[0], 19],
  ['根层围栏后真实小节与模型匹配', [...listWithFence, ...rootFence], ['', ...outsideDecision, ...stateModelBlock],
    realSection[1]],
  ['列表内显式闭合后真实小节缺模型', [...listWithFence, '  ~~~'], ['', ...outsideDecision], realSection[0]],
  ['列表标记与围栏同行后只有根层模型', ['- ~~~text', '  <pre>', ...stateModelBlock], [], noSection[1]],
  ['列表标记后五列间距形成缩进代码', ['-     ~~~change-model', '      version: [', '      ~~~'], [], noSection[0]],
]) {
  test('check：退出列表后重新处理围栏（' + label + '）', t => {
    const f = fixture(t)
    f.change('design.md', ['# 背景', '', ...example, ...outside, ''].join('\n'))
    const result = f.check()
    const report = result.json()
    assert.deepEqual([result.code, findings(report)], expected, result.out + result.err)
    if (expectedLine !== undefined) assert.equal(report.blocking[0].line, expectedLine)
  })
}

const spec10ModelLines = [
  'version: 1', 'machines:', '  - id: order-status', '    name: 订单状态', '    states:',
  '      - id: PENDING', '        name: 待支付', '        initial: true', '    transitions: []',
]
for (const [label, opener, prefix] of [
  ['列表制表符', '-\t~~~change-model', '\t'],
  ['列表空格', '-   ~~~change-model', '    '],
  ['根层围栏', '~~~change-model', ''],
  ['列表制表符越过起始列', '- ~~~change-model', '\t'],
]) {
  test('check：模型围栏按容器缩进提取 YAML（' + label + '）', t => {
    const f = fixture(t)
    f.change('design.md', [
      '# 背景', '', opener, ...spec10ModelLines.map(line => prefix + line),
      prefix + '~~~', '', ...outsideDecision,
    ].join('\n'))
    const result = f.check()
    assert.deepEqual([result.code, findings(result.json())], [0, []], result.out + result.err)
  })
}

test('check：模型围栏去除列表前缀后仍拒绝 YAML 内部的制表符缩进', t => {
  const f = fixture(t)
  const invalid = spec10ModelLines.map(line => line === '  - id: order-status' ? '\t- id: order-status' : line)
  f.change('design.md', [
    '# 背景', '', '-\t~~~change-model', ...invalid.map(line => '\t' + line), '\t~~~', '', ...outsideDecision,
  ].join('\n'))
  const result = f.check()
  assert.deepEqual([result.code, findings(result.json())], [1, ['CM-1:change-model']], result.out + result.err)
  assert.equal(result.json().blocking[0].line, 6)
})

test('check：跳过注释内的模型和判定，继续检查随后的真实小节', t => {
  const f = fixture(t)
  f.change('design.md', [
    '<!--',
    '```change-model',
    'version: [',
    '```',
    '## 可视化判定',
    '-->',
    '## **可视化判定**',
    '',
    '- 状态变动：命中 → machines: order-status',
    '- 流程变动：未命中',
    '',
  ].join('\n'))
  const result = f.check()
  assert.equal(result.code, 1, result.out + result.err)
  assert.deepEqual(findings(result.json()), ['CM-5:order-status'])
})

test('check：有变更模型但没有「可视化判定」小节时退出码 1，报告 CM-5', t => {
  const f = fixture(t)
  f.design(baseModel(), { section: '' })
  const result = f.check()
  assert.equal(result.code, 1, result.out + result.err)
  assert.deepEqual(findings(result.json()), ['CM-5:可视化判定'])
})

test('check：有小节且声明命中，但没有变更模型时退出码 1，报告 CM-5', t => {
  const f = fixture(t)
  f.design(null, { section: ['## 可视化判定', '', '- 状态变动：命中 → machines: order-status', '- 流程变动：未命中（不修改流程）', ''].join('\n') })
  const result = f.check()
  assert.equal(result.code, 1)
  assert.deepEqual(findings(result.json()), ['CM-5:order-status'])
})

for (const [style, heading] of [
  ['加粗式', '## **可视化判定**'],
  ['下划线式', '可视化判定\n------------'],
]) {
  test('check：' + style + '标题声明命中但缺少变更模型时报告 CM-5', t => {
    const f = fixture(t)
    f.design(null, { section: [heading, '', '- 状态变动：命中 → machines: order-status', '- 流程变动：未命中', ''].join('\n') })
    const result = f.check()
    assert.equal(result.code, 1, result.out + result.err)
    assert.deepEqual(findings(result.json()), ['CM-5:order-status'])
  })
}

test('check：只有判定小节时仍检查格式和必填行', t => {
  const f = fixture(t)
  f.design(null, { section: '## 可视化判定\n\n- 状态变动：待定\n' })
  const result = f.check()
  assert.equal(result.code, 1, result.out + result.err)
  assert.deepEqual(findings(result.json()), ['CM-5:状态变动', 'CM-5:流程变动'])
})

test('check：变更模型 YAML 无法解析时阻断，缺少小节时同时报告 CM-5', t => {
  const f = fixture(t)
  const invalidModel = 'version: ['
  f.design(invalidModel, { section: decisionSection(baseModel()) })
  const withDecision = f.check()
  assert.equal(withDecision.code, 1, withDecision.out + withDecision.err)
  assert.deepEqual(findings(withDecision.json()), ['CM-1:change-model'])
  assert.match(withDecision.json().blocking[0].detail, /YAML 解析失败/)

  f.design(invalidModel, { section: '' })
  const withoutDecision = f.check()
  assert.equal(withoutDecision.code, 1, withoutDecision.out + withoutDecision.err)
  assert.deepEqual(findings(withoutDecision.json()), ['CM-1:change-model', 'CM-5:可视化判定'])
})

test('check：模型中的流程没有在小节中声明、缺少某一行或格式错误时报 CM-5', t => {
  const f = fixture(t)
  const model = baseModel()
  f.design(model, { section: ['### 可视化判定', '', '- 状态变动：命中 → machines: `order-status`', '- 流程变动：未命中', ''].join('\n') })
  assert.deepEqual(findings(f.check().json()), ['CM-5:cancel-order'])
  f.design(model, { section: ['## 可视化判定', '', '- 状态变动：命中 → machines: order-status', ''].join('\n') })
  assert.deepEqual(findings(f.check().json()), ['CM-5:流程变动', 'CM-5:cancel-order'])
  f.design(model, { section: ['## 可视化判定', '', '- 状态变动：命中 → flows: order-status', '- 流程变动：命中 → flows: cancel-order', ''].join('\n') })
  assert.deepEqual(findings(f.check().json()), ['CM-5:状态变动', 'CM-5:order-status'])
})

test('check：两条都未命中且没有模型时通过；代码块中的同名标题不算小节', t => {
  const f = fixture(t)
  f.design(null, { section: ['## 可视化判定', '', '- 状态变动：未命中', '- 流程变动：未命中', ''].join('\n') })
  assert.equal(f.check().code, 0)
  const example = ['```markdown', decisionSection(baseModel()), '```', ''].join('\n')
  f.design(null, { section: '', extra: example })
  assert.equal(f.check().code, 0)
  f.design(baseModel(), { section: '', extra: example })
  assert.deepEqual(f.check().json().blocking.map(item => item.rule), ['CM-5'])
})

test('check：没有 design.md 的变更退出码 0，不要求可视化判定', t => {
  const f = fixture(t)
  f.change('proposal.md', '## Why\n\n订单取消。\n')
  const result = f.check()
  assert.equal(result.code, 0, result.out + result.err)
  assert.deepEqual(result.json().blocking, [])
})

test('check：迁移 trigger 为「用户退单」且「退单」是禁用别名时，报告 CM-2 及替代词「取消」与所在行', t => {
  const f = fixture(t)
  const model = baseModel()
  model.machines[0].transitions[2].trigger = '用户退单'
  // before 中的旧值不检查：旧叫法正是被改掉的内容。
  model.machines[0].transitions[1].before = { guard: '创建后 15 分钟', trigger: '撤单' }
  f.design(model)
  const result = f.check()
  assert.equal(result.code, 1)
  const report = result.json()
  assert.equal(report.blocking.length, 1)
  const [item] = report.blocking
  assert.deepEqual({ rule: item.rule, text: item.text, replacement: item.replacement, steRule: item.steRule },
    { rule: 'CM-2', text: '退单', replacement: '取消', steRule: 'C-R1.11' })
  assert.equal(item.path, 'machines[0].transitions[2].trigger')
  const lines = readFileSync(join(f.changeRoot, 'design.md'), 'utf8').split('\n')
  assert.match(lines[item.line - 1], /用户退单/)
})

test('check：找不到 openspec-ste 时跳过 CM-2 并告警，其他规则照常执行', t => {
  // 只复制本 skill 到临时 skills 目录，模拟未安装 openspec-ste。
  const skills = mkdtempSync(join(tmpdir(), 'change-model-skills-'))
  t.after(() => rmSync(skills, { recursive: true, force: true }))
  const skillDir = join(skills, 'openspec-change-overview')
  cpSync(SKILL_DIR, skillDir, { recursive: true })
  const f = fixture(t, { skillDir })
  const model = baseModel()
  model.machines[0].transitions[2].trigger = '用户退单'
  delete model.machines[0].transitions[1].before
  f.design(model)
  const result = f.check()
  assert.equal(result.code, 1)
  const report = result.json()
  assert.deepEqual(findings(report), ['CM-4:T3'])
  assert.equal(report.warnings.length, 1)
  assert.equal(report.warnings[0].rule, 'CM-2')
  assert.match(report.warnings[0].detail, /CM-2.*跳过|跳过.*CM-2/)
})

// ---------------------------------------------------------------------------
// Slice 02：并集布局生成离线 overview.html（Seam：layout / render）
// ---------------------------------------------------------------------------

/** 在基础模型上加入删除的状态与改了终点的迁移，覆盖并集布局的全部情形。 */
function unionModel() {
  const model = baseModel()
  model.machines[0].states.push({ id: 'CLOSED', name: '已关闭', final: true, diff: 'removed' })
  model.machines[0].transitions[1].before = { to: 'CLOSED', guard: '创建后 15 分钟' }
  return model
}

test('layout：T3 修改时，T3 的条目含 diff: changed、路径点与 before 旧值', t => {
  const f = fixture(t)
  f.design(baseModel())
  const result = f.run(['layout', f.changeRoot])
  assert.equal(result.code, 0, result.err)
  const layout = result.json()
  const machine = layout.machines.find(item => item.id === 'order-status')
  const t3 = machine.edges.find(edge => edge.id === 'T3')
  assert.equal(t3.diff, 'changed')
  assert.deepEqual(t3.before, { guard: '创建后 15 分钟' })
  assert.ok(t3.points.length >= 2)
  for (const point of t3.points) assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y))
  const t1 = machine.edges.find(edge => edge.id === 'T1')
  assert.equal(t1.diff, 'unchanged')
  assert.deepEqual(layout.flows[0].nodes.find(node => node.id === 'S5').causes, ['T5'])
  assert.deepEqual(t3.scenarios, ['order-cancel/超时未支付订单自动取消'])
})

test('layout：并集布局包含删除与新增的元素，每个元素只有一组坐标；改了终点的迁移另有旧路线', t => {
  const f = fixture(t)
  f.design(unionModel())
  const machine = f.run(['layout', f.changeRoot]).json().machines[0]
  assert.deepEqual(machine.nodes.map(node => node.id), ['CANCELLED', 'CLOSED', 'PAID', 'PENDING', 'REFUNDING'])
  const closed = machine.nodes.find(node => node.id === 'CLOSED')
  assert.equal(closed.diff, 'removed')
  assert.ok(closed.width > 0 && closed.height > 0 && Number.isFinite(closed.x))
  const ghost = machine.edges.find(edge => edge.id === 'T3@before')
  assert.deepEqual({ of: ghost.of, route: ghost.route, from: ghost.from, to: ghost.to }, { of: 'T3', route: 'before', from: 'PENDING', to: 'CLOSED' })
  assert.equal(machine.edges.filter(edge => edge.id === 'T3').length, 1)
})

test('layout：节点与连线标签输出按布局规则折好的当前与变更前文字行，超长英文词逐字拆开', t => {
  const f = fixture(t)
  const model = baseModel()
  // 34 个半角字符 × 8px = 272px，超过连线标签单行上限 140px，每行最多 17 个字符。
  model.machines[0].transitions[0].trigger = 'refundCompensationCallbackReceived'
  model.machines[0].states[1] = { id: 'PAID', name: '已支付', diff: 'changed', before: { name: '已付款' } }
  // 41 个半角字符 × 8px = 328px，超过节点文字单行上限 168px，每行最多 21 个字符。
  model.flows[0].steps[0].name = 'receiveCancellationRequestFromCustomerApp'
  f.design(model)
  const result = f.run(['layout', f.changeRoot])
  assert.equal(result.code, 0, result.out + result.err)
  const layout = result.json()
  const machine = layout.machines[0]
  const t1 = machine.edges.find(edge => edge.id === 'T1')
  assert.deepEqual(t1.lines, ['refundCompensatio', 'nCallbackReceived'])
  assert.deepEqual(t1.beforeLines, ['refundCompensatio', 'nCallbackReceived'])
  // 标签框按两行留高（行高 18px），视频按 lines 绘制即可放进框内。
  assert.equal(t1.labelBox.height, 36)
  const paid = machine.nodes.find(node => node.id === 'PAID')
  assert.deepEqual({ lines: paid.lines, beforeLines: paid.beforeLines }, { lines: ['已支付'], beforeLines: ['已付款'] })
  const flow = layout.flows[0]
  assert.deepEqual(flow.nodes.find(node => node.id === 'S1').lines, ['receiveCancellationRe', 'questFromCustomerApp'])
  // 没有标签的连线输出空行列表。
  assert.deepEqual(flow.edges.find(edge => edge.id === 'S1->S2').lines, [])
  assert.deepEqual(flow.edges.find(edge => edge.id === 'S2->S5').lines, ['已支付'])
})

test('layout：两次运行输出字节一致', t => {
  const f = fixture(t)
  f.design(unionModel())
  const first = f.run(['layout', f.changeRoot])
  const second = f.run(['layout', f.changeRoot])
  assert.equal(first.code, 0, first.err)
  assert.equal(first.out, second.out)
})

test('layout：模型存在阻断项时输出检查报告并退出码 1', t => {
  const f = fixture(t)
  const model = baseModel()
  delete model.machines[0].transitions[1].before
  f.design(model)
  const result = f.run(['layout', f.changeRoot])
  assert.equal(result.code, 1)
  assert.equal(result.json().verdict, 'BLOCKED')
})

/** 读出 overview.html 中内联的布局 JSON。 */
function inlineLayout(html) {
  const match = /<script type="application\/json" id="cm-data">([\s\S]*?)<\/script>/.exec(html)
  assert.ok(match, '缺少内联布局 JSON')
  return JSON.parse(match[1])
}

test('render：写入单个 overview.html，内联 SVG 与布局 JSON，不引用任何外部 URL、字体、脚本或样式表', t => {
  const f = fixture(t)
  f.design(unionModel())
  const result = f.run(['render', f.changeRoot])
  assert.equal(result.code, 0, result.out + result.err)
  const html = readFileSync(join(f.changeRoot, 'overview.html'), 'utf8')
  assert.doesNotMatch(html, /https?:\/\//)
  assert.doesNotMatch(html, /<link\b|<script[^>]+src=|@import|url\((?!#)/)
  assert.match(html, /<svg class="graph"/)
  assert.deepEqual(inlineLayout(html), f.run(['layout', f.changeRoot]).json())
})

test('render：两次输出字节一致；每个元素在 SVG 中只出现一次，未变元素的坐标取自同一次布局', t => {
  const f = fixture(t)
  f.design(unionModel())
  f.run(['render', f.changeRoot])
  const first = readFileSync(join(f.changeRoot, 'overview.html'), 'utf8')
  f.run(['render', f.changeRoot])
  assert.equal(readFileSync(join(f.changeRoot, 'overview.html'), 'utf8'), first)
  const layout = inlineLayout(first)
  for (const node of layout.machines[0].nodes) {
    const groups = first.match(new RegExp(`<g class="cm-el cm-node[^"]*" data-key="machine/order-status/${node.id}"[^>]*>`, 'g'))
    assert.equal(groups.length, 1, node.id)
    assert.match(groups[0], new RegExp(`transform="translate\\(${node.x},${node.y}\\)"`))
  }
  assert.match(first, /data-key="machine\/order-status\/T3@before"/)
})

test('render：模型存在阻断项时退出码 1，不创建也不覆盖 overview.html', t => {
  const f = fixture(t)
  const model = baseModel()
  delete model.machines[0].transitions[2].scenarios
  f.design(model)
  const result = f.run(['render', f.changeRoot])
  assert.equal(result.code, 1)
  assert.equal(result.json().verdict, 'BLOCKED')
  assert.equal(existsSync(join(f.changeRoot, 'overview.html')), false)
  f.change('overview.html', '旧文件')
  assert.equal(f.run(['render', f.changeRoot]).code, 1)
  assert.equal(readFileSync(join(f.changeRoot, 'overview.html'), 'utf8'), '旧文件')
})

test('render：没有变更模型时不创建 overview.html，退出码 0', t => {
  const f = fixture(t)
  f.design(null)
  const result = f.run(['render', f.changeRoot])
  assert.equal(result.code, 0, result.out + result.err)
  assert.equal(existsSync(join(f.changeRoot, 'overview.html')), false)
})

// ---------------------------------------------------------------------------
// Slice 03：overview.md 嵌入派生 Mermaid（Seam：mermaid）
// ---------------------------------------------------------------------------

/** 取 mermaid 输出中某张图的代码块内容（按行，去掉缩进）。 */
function mermaidBlock(out, heading) {
  const start = out.indexOf(heading)
  assert.ok(start >= 0, `缺少 ${heading}`)
  const body = out.slice(out.indexOf('```mermaid', start) + '```mermaid'.length)
  return body.slice(0, body.indexOf('```')).split('\n').map(line => line.trim()).filter(Boolean)
}

test('mermaid：状态机输出 stateDiagram-v2，变动状态用 classDef 着色，迁移标签带 ➕ / ✏️ / ❌ 前缀', t => {
  const f = fixture(t)
  f.design(unionModel())
  const result = f.run(['mermaid', f.changeRoot])
  assert.equal(result.code, 0, result.out + result.err)
  const lines = mermaidBlock(result.out, '#### 状态机：订单状态（order-status）')
  assert.equal(lines[0], 'stateDiagram-v2')
  for (const diff of ['added', 'changed', 'removed']) assert.ok(lines.some(line => line.startsWith(`classDef ${diff} `)), diff)
  assert.ok(lines.includes('state "待支付" as PENDING'))
  assert.ok(lines.includes('[*] --> PENDING'))
  assert.ok(lines.includes('CANCELLED --> [*]'))
  assert.ok(lines.includes('PENDING --> PAID : 支付成功'))
  assert.ok(lines.includes('PAID --> REFUNDING : ➕ 用户取消'))
  assert.ok(lines.includes('PENDING --> CANCELLED : ✏️ 超时关闭 [创建后 30 分钟]'))
  // 改了终点的迁移：旧路线按删除画出。
  assert.ok(lines.includes('PENDING --> CLOSED : ❌ 超时关闭 [创建后 15 分钟]'))
  assert.ok(lines.includes('class REFUNDING added'))
  assert.ok(lines.includes('class CLOSED removed'))
})

test('mermaid：流程输出 flowchart TD，节点用 classDef 着色，连线按顺序用 linkStyle 着色', t => {
  const f = fixture(t)
  const model = baseModel()
  model.flows[0].steps.push({ id: 'S3', name: '关闭未支付订单' })
  model.flows[0].edges.unshift({ from: 'S1', to: 'S3', diff: 'removed' })
  f.design(model)
  const lines = mermaidBlock(f.run(['mermaid', f.changeRoot]).out, '#### 流程：用户取消订单（cancel-order）')
  assert.equal(lines[0], 'flowchart TD')
  assert.ok(lines.includes('S1["接收取消请求"]'))
  assert.ok(lines.includes('S2{"判断是否已支付"}'))
  assert.deepEqual(lines.filter(line => line.includes('-->') || line.includes('-.->')),
    ['S1 -.-> S3', 'S1 --> S2', 'S2 -->|已支付| S5'])
  assert.ok(lines.some(line => /^linkStyle 0 stroke:#de8c8c.*stroke-dasharray/.test(line)))
  assert.ok(lines.some(line => /^linkStyle 1 stroke:#6bb486/.test(line)))
  assert.ok(lines.some(line => /^linkStyle 2 stroke:#6bb486/.test(line)))
  assert.ok(lines.includes('class S2,S5 added'))
})

test('mermaid：两次输出一致；模型存在阻断项时输出检查报告并退出码 1；没有变更模型时输出为空', t => {
  const f = fixture(t)
  f.design(unionModel())
  assert.equal(f.run(['mermaid', f.changeRoot]).out, f.run(['mermaid', f.changeRoot]).out)
  const model = baseModel()
  delete model.machines[0].transitions[1].before
  f.design(model)
  const blocked = f.run(['mermaid', f.changeRoot])
  assert.equal(blocked.code, 1)
  assert.equal(blocked.json().verdict, 'BLOCKED')
  f.design(null)
  const empty = f.run(['mermaid', f.changeRoot])
  assert.equal(empty.code, 0)
  assert.equal(empty.out, '')
})

// ---------------------------------------------------------------------------
// Slice 05：双轴评审条件闭环（Seam：check）
// ---------------------------------------------------------------------------

test('check：命中行末尾的括号备注不当作 ID，与未命中行一致', t => {
  const f = fixture(t)
  f.design(baseModel(), { section: ['## 可视化判定', '',
    '- 状态变动：命中 → machines: order-status（只涉及订单状态）',
    '- 流程变动：命中 → flows: cancel-order (以取消流程为代表)', ''].join('\n') })
  const result = f.check()
  assert.equal(result.code, 0, result.out)
  // 备注之外的 ID 仍然要与模型一致。
  f.design(baseModel(), { section: ['## 可视化判定', '',
    '- 状态变动：命中 → machines: order-status, refund-status（含退款单）',
    '- 流程变动：命中 → flows: cancel-order', ''].join('\n') })
  assert.deepEqual(findings(f.check().json()), ['CM-5:refund-status'])
})
