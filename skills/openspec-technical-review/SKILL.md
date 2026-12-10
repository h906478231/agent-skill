---
name: openspec-technical-review
description: OpenSpec 技术评审门禁（Technical Review Gate，交叉验证 II）。在 OpenSpec Explore 阶段、技术方案已确定（design.md 完成）但尚未进入代码实现（openspec apply）之前，调度架构/并发/性能/数据库/安全五个专项评审 Agent 对同一方案做多维度交叉验证（维度数按分级），汇总为 review-summary.md，并停在人工确认门禁。核心原则：需求未明确不分析性能，方案未确定不开始编码。用于 L1–L3 与 MVP 命中升级信号的 OpenSpec 变更在编码前的质量门禁；L0 与 MVP 未命中信号可豁免，豁免在 overview.md 留分级行。
---

# OpenSpec 技术评审门禁（Technical Review Gate）

## 定位

这是插在 OpenSpec `explore/propose` 与 `apply` 之间的**质量门禁**。方案已在 `design.md` 中确定，但**还没有进入代码实现**。本门禁调度五个专项评审 Agent，对方案做架构/并发/性能/数据库/安全多角色评审，汇总风险与修改建议，交人工确认后才允许进入 `openspec apply`。

**核心机制：交叉验证 II - 多角色多维度交叉验证同一方案（角色数按分级）**。架构/并发/性能/数据库/安全五个专业视角独立审查，互相发现盲区。

```
OpenSpec Explore ──> 需求澄清 ──> 方案探索 ──> 技术方案确认(design.md)
                                                      │
                                                      ▼
                                        ┌── Technical Review Gate ──┐
                                        │  架构 / 并发 / 性能        │  ← 本 skill
                                        │  数据库 / 安全             │
                                        └───────────┬───────────────┘
                                                    ▼
                                            review-summary.md
                                                    ▼
                                          【人工确认评审结果】← 硬门禁，停在这里
                                                    ▼
                                            OpenSpec Apply ──> 代码实现 ──> 测试+审查
```

## 资产结构

```
openspec-technical-review/
├── SKILL.md                          # 本文件：门禁编排流程
├── shared/                           # 共用规则的唯一事实源，roles / 命令 / workflow 一律引用不复制
│   ├── finding-format.md             #   finding 10 个字段 + 五条硬规则 + verdict + 输出骨架
│   ├── gate-levels.md                #   L0–L3 门禁适用范围分级与升级信号
│   ├── gate-policy.md                #   裁决判定 / 重走范围 / 牵连关系 / 驳回与 risk accepted
│   ├── mvp-review-standard.md        #   MVP 方案下只检查阻断性问题的评审标准
│   ├── phases.md                     #   全流程 Phase 定义与各阶段需加载的规则
│   ├── phase6-verification.md        #   Phase 6 门禁侧的条件核对与增强交叉核对清单
│   ├── closed-loop-verification.md   #   重走门禁时如何验证上轮 Blocker 真的闭环
│   ├── apply-gate-check.md           #   apply 前的人工签字校验（apply skill 与 command 共用）
│   └── implementation-gate-check.md  #   verify / archive 对双轴评审与切片证据的核对口径
├── roles/                            # 五个角色：只保留角色定位 + 审查清单 + 本维度差异
│   ├── architecture.md  concurrency.md  performance.md  database.md  security.md
├── hooks/check-review-approval.sh    # PreToolUse 门禁 hook（拦截未签字的 openspec apply）
├── scripts/implementation-gate.mjs   # 实现阶段确定性校验：实现指纹 / 评审基线 / 双轴评审 / 切片证据 / 归档阻断 / 变更状态读取
├── scripts/opsx.mjs                  # 跨 agent 统一 CLI 入口（init / status / check-plan / approve / slice-done / finish / cleanup / ci-check）
├── agents/openai.yaml                # skill 接口描述
└── technical-review-gate.workflow.js # Pi Workflow：并行 fan-out 五角色 + 结构化汇总
```

## 路径约定：`<SKILL_DIR>`

本 skill 内部与外部的所有引用都写成**相对 skill 目录**的形式（如 `shared/finding-format.md`、`roles/database.md`）。**不要写死绝对路径** —— skills 根目录随 agent 而不同：

| Agent | skills 根目录 |
|-------|-------------|
| Claude Code | `~/.claude/skills/` |
| Codex CLI | `~/.codex/skills/` |
| opencode | `~/.config/opencode/skills/`（也会读 `~/.claude/skills/`） |
| Cursor | `~/.cursor/skills/` |
| Gemini CLI | `~/.gemini/skills/` |
| 项目级安装 | `<项目>/.claude/skills/` 等 |
| 直接在本仓使用 | `<仓库>/skills/` |

`<SKILL_DIR>` = 本 skill 实际所在目录，即「本 SKILL.md 所在的目录」。**主 agent 在启动子 agent 前必须先解析出它的绝对路径**，因为子 agent 拿到的是纯文本 prompt，没有「当前 skill 目录」这个上下文。

解析顺序（取第一个命中的）：

```bash
for root in "${CLAUDE_PROJECT_DIR:-.}/.claude/skills" ~/.claude/skills ~/.codex/skills \
            ~/.config/opencode/skills ~/.cursor/skills ~/.gemini/skills ./skills; do
  [ -f "$root/openspec-technical-review/SKILL.md" ] && echo "$root/openspec-technical-review" && break
done
```

都没命中时，用 Glob 搜 `**/openspec-technical-review/SKILL.md` 取其所在目录。**项目级优先于全局** —— 项目内如果放了定制版，应当用项目内那份。

## 铁律（Guardrails）

- **本阶段不写业务代码**。所有评审 Agent 只识别问题、给建议，产出评审文档。
- **前置条件**：变更必须已有 `proposal.md`（需求已澄清，含第一性原理分析）和 `design.md`（方案已确定且含推荐方案；L2/L3 还须含候选方案交叉验证矩阵与测试 Seam 决策）。缺任一则拒绝启动门禁，提示先补齐（见「前置校验」第 3、5 步）。
- **人工门禁不可跳过**：产出 `review-summary.md` 后必须停下，等待人工写入批准标记，禁止自动继续 `apply`。

### 门禁的真实强制力（别高估）

门禁由三道防线组成，强度递减 —— 它拦得住「忘了」，拦不住「铁了心要绕」。**三道全绕过的方式始终存在**：直接让 Agent 用 Edit/Write 改代码，不经过任何 apply 入口。所以门禁定位是**流程纪律工具，不是安全边界**。

**hook 未在 `~/.claude/settings.json` 注册时第一道防线为零。** 详见本 skill 的 `hooks/` 目录与注册说明。

## 前置校验

1. 解析变更名（参数传入，或从对话上下文推断，或 `openspec list --json` 让用户选）。
2. 读取变更状态与产物路径：
   ```bash
   openspec status --change "<name>" --json
   ```
3. 确认 `proposal.md` 与 `design.md` 均存在且非空，并含 Phase 1/2 的必选区块；任一缺失即中止，提示先用 `/opsx:update` 补齐（需求或方案还没想清时回 `/opsx:explore`），体现「方案未确定，不开始编码」。生成侧（propose / ff / explore）只是提示词约束，本步是这些「必须」在编码前的唯一执行点，不因生成侧已有提示而跳过：
   ```bash
   grep -q '第一性原理分析' <changeRoot>/proposal.md   # Phase 1，见 ../openspec-explore/shared/first-principles.md
   grep -q '推荐方案' <changeRoot>/design.md           # Phase 2 的推荐方案
   ```
   L2/L3 追加的两项要等第 5 步判定等级后再查。
4. **识别用户选择的方案类型与升级信号**：
   - 读取 `design.md` 的"推荐方案"或"Decisions"部分
   - 判断是否为 **MVP 方案**（标志：推荐方案标为 MVP，或明确说明"优先复用现有能力"/"最小化实现"/"快速验证"）；没有写明时按完整方案处理
   - 对照 [门禁分级标准](shared/gate-levels.md)的行为增量判据与映射表，列出本次命中的升级信号和对应维度
5. 按「方案类型 × 升级信号」判定评审范围（规则见 `shared/gate-levels.md`「方案类型维度」），向用户确认：
   - **MVP 且未命中信号**：不做技术评审，不创建 `review-summary.md`，也不创建 `review/` 目录。在 `overview.md` 开头写 `> 分级：方案类型 MVP；升级信号：无 ｜ 判定人：… ｜ 日期：… ｜ 依据：…`（写法见 `shared/gate-levels.md`「分级决策责任」；已有分级行时改为本次判定），提示可直接 `/opsx:apply`，然后**结束本 skill**。实现后双轴评审（`/opsx:quality`）照常执行。
   - **MVP 且命中信号**：只跑映射表得出的维度（各信号维度的并集），使用 MVP 评审标准（Step 1 第 3 项）；workflow 传 `{ change, tier: 'mvp', roles: [<映射出的维度>] }`。`review-summary.md` 把其余维度列为「不适用」，理由引用命中的信号行。
   - **完整方案**：按 `shared/gate-levels.md` 确定基础等级、信号映射维度和可具名跳过的维度。L0 豁免时直接提示 apply。L1–L3 的 workflow 传 `{ change, level, addRoles, skipRoles }`；`addRoles` 填全部信号映射维度，`skipRoles` 填维度到客观理由的映射。只在增量重走时用 `roles` 指定最终纳入范围内的重跑维度。
     **L2/L3 追加区块检查**（`../openspec-explore/shared/cross-validation.md` 与 `../openspec-explore/shared/seam-decisions.md` 的分级要求；L1 允许单一方案，不查这两项）：
     ```bash
     grep -q '候选方案交叉验证矩阵' <changeRoot>/design.md
     grep -q '测试 Seam 决策' <changeRoot>/design.md
     ```
     缺任一即中止，提示同第 3 步。
   - 判定不确定时取较大的范围。
   - **运行假设检查**：L2、L3 与命中升级信号的 MVP 在分发前按 `../openspec-explore/shared/operating-assumptions.md` 核对 `design.md`；不符合时停止，提示用 `/opsx:update` 补写。L1 不做此检查。
6. 在 `changeRoot` 下创建 `review/` 目录。分发前运行 `node <SKILL_DIR>/scripts/review-write.mjs snapshot <changeRoot>`，固定规划、汇总与角色报告版本。按 `shared/gate-policy.md` 第 5 节固定评审输入和登记基线序号，核对其哈希与快照一致并保留两者；每个子 agent 使用分发的文本，不重新从磁盘读取方案作为评审输入。

## 执行步骤

### Step 1 — 并行调度专项评审 Agent

**交叉验证前提：角色只使用分发的 proposal、design，不读取 `review-summary.md` 或其他维度的报告。**

重走前，主会话按 `shared/closed-loop-verification.md`「重走时的评审范围」用已固定的输入核对两类登记覆盖与各维度上轮的实际版本。覆盖通过才摘录位置并作为纯文本注入角色提示词，不注入汇总内容。核对失败的维度审全文、不沿用；影响不明则全部纳入维度重走；缺少行为依据先 `/opsx:update`。

对每个纳入范围的角色，用 **Agent 工具**启动一个子 agent（可并行，一条消息多个 tool use）。

| 角色 | 角色提示词 | 输出 |
|------|-----------|------|
| 架构评审 | `roles/architecture.md` | `review/architecture.md` |
| 并发评审 | `roles/concurrency.md` | `review/concurrency.md` |
| 性能评审 | `roles/performance.md` | `review/performance.md` |
| 数据库评审 | `roles/database.md` | `review/database.md` |
| 安全评审 | `roles/security.md` | `review/security.md` |

每个子 agent 的 prompt 需包含：

1. **`<SKILL_DIR>` 的绝对路径**（按上面「路径约定」解析），并说明「下文所有 `<SKILL_DIR>/...` 路径都替换为该值」。子 agent 是纯文本上下文，不给它这个值，它就找不到 `shared/` 下的规则文件；
2. 对应 `<SKILL_DIR>/roles/<role>.md` 全文 —— 其中已声明必读的共用规则文件，子 agent 自行读取；
3. **如果识别为 MVP 方案**：在 prompt 开头明确说明 `本次评审使用 MVP 标准。必须先阅读 <SKILL_DIR>/shared/mvp-review-standard.md 理解 MVP 评审原则，只报告阻断性问题，不报告 MVP 已接受的权衡。`
4. 变更的 `proposal.md` / `design.md` 全文；先读「运行假设」，并按 `shared/finding-format.md` 硬规则 4 写触发方式代码。缺码或错码的 Blocker、Major 连同原 ID、触发场景、位置与后果作为待核对条目交给汇总，不先写入「建议」或「假设外观察」。
5. **若 `design.md` 末尾存在「## 评审意见闭环记录」区块**（说明这是重走门禁）：该区块已在第 4 项的 `design.md` 全文中，**不再单独放入 prompt**；在 prompt 中要求子 agent 先按 `<SKILL_DIR>/shared/closed-loop-verification.md` 处理区块中「维度」属于本角色的每一行，并结合角色文件的「本维度闭环判据」做上轮闭环验证，再做本轮审查（与 `technical-review-gate.workflow.js` 第三步一致）。子 agent 是全新上下文，没有上轮记忆 —— 不要求这一步，它要么重复报同一问题，要么完全漏掉验证；
6. 只读本维度上一轮 `review/<role>.md`。返回拟发布报告、Finding 台账和 Findings；不覆写旧报告。保留原发现和处理记录。

finding 字段、五条硬规则（影响业务功能 / 涉及代码模块 / 一句话白话 / 触发场景可复现 / 不修的后果）与维度结论取值，统一见 `shared/finding-format.md`，此处不重复。

> 若当前环境支持 Pi Workflow，可改用 `technical-review-gate.workflow.js` 并行评审（可选 `changedLocations` 传纯文本位置及完整文件集合的原始 SHA-256，由 workflow 先固定输入再核对覆盖）（`args = { change, level, addRoles, skipRoles, roles, skillDir }`：完整方案必传 `level`，MVP 传 `tier: 'mvp'` 与 `roles`；`change` 缺省时脚本直接报错；`skillDir` 省略时脚本会让子 agent 自行探测，显式传入更省一次探测）。**二者产物必须一致**：workflow 的 finding 结构化 schema 与汇总项以本文件 Step 2 与 `shared/finding-format.md` 为准，改动任一侧必须同步另一侧。
>
> 注：`shared/`、`roles/`、workflow、门禁 hook 全部位于 `<SKILL_DIR>` 内，随 skill 一起安装，不依赖任何单个项目的目录结构。

### Step 2 — 汇总为 review-summary.md

读取本轮候选和沿用维度的旧报告及角色交回的待核对条目，按 `shared/finding-format.md` 硬规则 4 先复核触发场景与级别、补正代码，再按范围分流。未核实但后果足以阻断的条目，要求原维度补证，保持 `BLOCKED`。待核对条目不另存文件。

发布前按 `shared/closed-loop-verification.md` 逐维度核对历史 ID、开放台账和 Findings、旧开放 Blocker 的同 ID 处理依据、完整原发现与处理记录。失败列出维度及 ID，保留该维度旧报告和 `BLOCKED`；不比较当轮附录条数。按 `shared/gate-policy.md` 第 4 节沿用分发前的快照作为 `expected` 调用 `publish`，不重新取快照替换原版本，也不直接写入。

汇总 `review-summary.md` 的候选如下：

1. **摘要（给非设计者看）**：三句话说清「发现了什么 / 能不能开工 / 卡在哪」，不用专有名词。有不针对具体问题的阻断或提示时，第一句写 `shared/finding-card.md`「流程提示句」中对应的句子。
2. **业务影响地图**（新增）：按业务功能分组展示风险，让产品/项目经理快速判断影响范围：
   ```markdown
   | 业务功能 | Blocker 数 | Major 数 | Minor 数 | 主要风险 |
   |---------|-----------|---------|---------|---------|
   | 素材上传 | 2 | 1 | 0 | 并发冲突导致配额失控、暂存资源被误删 |
   | 消息收藏 | 1 | 0 | 1 | 跨租户越权访问、URL 过期 |
   ```
   表格之后为每条开放问题写问题卡片。位置、格式、用词规则与固定句子见 `shared/finding-card.md`，此处不复制。
3. **代码改动范围**（新增）：按模块聚合需要改动的代码位置，用于工作量评估：
   ```markdown
   | 代码模块 | 改动类型 | 相关 Finding | 预估影响 |
   |---------|---------|-------------|---------|
   | MaterialService | 方法逻辑 + 事务边界 | CONC-02, CONC-03 | 中等（核心上传流程） |
   | quota_usage 表 | 表结构 + 索引 | CONC-03 | 小（加字段和索引） |
   | staging_batch 表 | 表结构 + 状态机 | CONC-06 | 大（新增状态机逻辑） |
   ```
4. **执行误报检测**：按 `shared/gate-policy.md` 第 4 节「不认可评审结论：驳回与 risk accepted」的规则检测可能的误报或过度建议（触发场景按 `shared/finding-format.md` 硬规则 4 核对，不因格式降级）。生成"疑似误报检测"区块，列出需要人工复核的 finding。
5. **门禁裁决**：判定规则见 `shared/gate-policy.md`。**未闭环 Blocker 的判据是 findings 表中 `严重级别 = Blocker` 且 `闭环状态 = open`（含缺省）的项，不含目标关系前缀为 `[不命中]` 或 `[原有]` 的项**（先按 `shared/finding-format.md` 硬规则 5 核对前缀）；`closed` / `risk-accepted` / `false-positive` 一律不计入。**注意**：在计算裁决时，应考虑误报检测建议降级后的级别（如果用户选择应用自动降级）。
6. **各维度结论一览表**：维度 | 结论 | Blocker 数 | Major 数 | Minor 数 | 本轮重跑/沿用上轮/未纳入/不适用。完整方案的具名跳过项按 `shared/gate-levels.md` 写「不适用（理由：...）」，不读取其报告。「假设外观察」和「建议」不计入计数、维度结论或裁决，不写入汇总。
7. **疑似误报检测**：列出可能的误报、过度建议、跨维度矛盾等，供人工复核。包含"自动降级建议"和"需人工判断"两类。
8. **已确认风险详细清单**：按维度 + 严重级别汇总，使用完整的 10 字段表格（含"影响业务功能"、"涉及代码模块"和"闭环状态"）。
9. **待处理条件**：按 `shared/gate-policy.md` 第 1、5 节把开放 Major 和条件对应（目标关系前缀为 `[不命中]` 或 `[原有]` 的开放 Blocker 也在定稿前询问），保留条件原文，写明修复是否新增机制。实质阻断清零后交主会话询问，不先写入规划。
10. **跨维度冲突清单（交叉验证核心产出）**：不同维度的建议互相矛盾时列出（如性能建议与安全建议冲突）。**冲突项必须在 `design.md` 中闭环，不能让矛盾的建议同时进入 `tasks.md`。**
11. **「有条件通过」的条件清单**：格式与判据见 `shared/gate-policy.md` 第 1 节；「对应任务或行号」也接受只改规划的 `<文件>:<行号>`。新条件写 `待处理` 并记录来源 finding ID 与原文；未处理完保持 `BLOCKED`，不写定稿轮或提示签字。
12. **上轮闭环验证结果**（仅重走门禁时）：哪些历史 finding 已闭环、哪些声称已闭环但实际未闭环，逐一给出对应的 `闭环状态` 取值。后者一律按未闭环 Blocker 计入裁决。
13. **术语表**：只列本次评审实际出现的专有名词 → 白话解释。这是让签字人真正读懂 Blocker 的前提。
14. **分级结论**：变更等级（L1/L2/L3，判定规则见 `shared/gate-levels.md`）+ 判定人 + 依据。L0 不进入本门禁，故此处的等级至少为 L1；MVP 且命中信号时写方案类型 MVP 与命中的信号。完整方案同时写完整的信号映射维度清单、跳过维度和理由，见 `shared/gate-levels.md`「跳过无审查对象的维度」。**同时确保变更目录 `overview.md` 开头有这一行**（没有该文件时创建只含文件头与分级行的最小 `overview.md`；已有分级行时改为本次判定，如 `/opsx:propose` 写的 L0 被本门禁判为 L2）—— 实现阶段的归档门禁从 `overview.md` 读等级，判定双轴评审是否必需（写法见 `shared/gate-levels.md`「分级决策责任」，文件头格式见 `../../openspec-change-overview/SKILL.md`）。
15. **评审输入版本**：按 `shared/gate-policy.md` 第 5 节复核当前文件集合与原始 SHA-256，只转录分发前固定的逐文件原始 SHA-256、任务内容 SHA-256 与登记基线序号。输入不一致或无法确认子 agent 所用版本时，裁决为 `BLOCKED`，不发布可签字裁决。
16. **定稿与签字后修改**：按 `shared/gate-policy.md` 第 5 节写 `定稿轮：R<n>` 和登记表，保留旧登记行。尚未达到定稿条件时不新写定稿轮。
17. **收敛检查**：按 `shared/gate-policy.md` 第 6 节在第 3 轮起写入轮次统计；前两轮只在既有小节保留统计依据。
18. **人工确认区**：人工确认区是最后一节，正文引用这几行时不从行首写起。不生成独立签字示例，代码块和 HTML 注释也不例外。签字说明使用普通文字，只在人工确认区保留待用户填写的签字行。先按 `shared/gate-policy.md`「机器可读裁决行」写 `Gate-Level: <L1|L2|L3|MVP>` 与 `Gate-Verdict: <第 5 项裁决>` 两行，再留一行 `Technical Review Approved: __________`（待人工填写），注明批准前禁止 apply；L3 追加一行 `复核: __________`（建议第二人复核，非必填）。

裁决为 `BLOCKED` 时的告知内容与闭环记录格式，见 `shared/gate-policy.md`。

### Step 3 — 停在人工确认门禁

输出汇总后，不进入 apply。实质 Blocker 或其他打回原因尚存时，不询问开放 Major；清零后按 `shared/gate-policy.md` 第 5 节处理开放 Major 与 Minor，不在此复制处理选项、推荐项或提问规则。

弹窗的问题文字按 `shared/finding-card.md`「弹窗问题文字」写，选项标签与后果按其「选项后果表」写。技术评审第 1、2 轮的 Blocker 不加弹窗：汇总的卡片写出可以选择的处理方式，停驻提示按 `shared/user-prompt-contract.md`「预拟草稿规则」写出回复模板、预拟理由与复查触发阈值。弹窗问题文字中的理由与阈值也按该节预先拟好。

需要用户选择或写入所选修复时，经共用写入入口先发布 `BLOCKED` 并释放保护。用户决定按第 4 节留痕；选择修复的条件用一次 `/opsx:update` 落地，首次定稿前也登记并核对。运行假设放宽按方案变更登记并全量重审，措辞与收窄由用户选择、不重走，方向判据见 `../openspec-explore/shared/operating-assumptions.md`；处理、核对和重审未完不提示签字。

复核全部纳入维度、当前运行假设、条件落点和待完成撤销后，经共用入口发布 `READY_FOR_HUMAN_APPROVAL` 并写定稿轮，才提示用户审阅报告并在人工确认区写 `Technical Review Approved`。提示签字时按 `shared/user-prompt-contract.md`「手写操作卡」在对话中输出手写操作卡。不得代签或直接进入 apply。

若门禁为 `BLOCKED`，先判断是否已到 `shared/gate-policy.md` 第 6 节的第 3 轮（从第 3 轮的评审结果起冻结方案）。命中时向用户列出：

- 收窄范围：不重走；只对符合第 6 节关闭前提的 Blocker 提供。
- 移到后续变更：不重走；按第 4 节留痕。
- risk accepted：不重走；按第 4 节留痕。

选择收窄范围、移到后续变更或 risk accepted 后，按事实源留痕并重新计算裁决，不启动评审子 agent。收窄范围必须先按第 5、6 节逐处核对全部差异并记录已核对版本，不替换原始输入。同轮先处理剩余条件，再核对待完成撤销，全部通过后才写定稿轮和更新裁决。第 1、2 轮不提供收窄范围选项；回改方案时：

1. 回 `design.md` 闭环 Blocker；
2. **在 `design.md` 末尾登记「评审意见闭环记录」区块**（列定义与闭合判定见 `shared/closed-loop-verification.md`，格式见 `shared/gate-policy.md`）—— 这是重走门禁时唯一能让新子 agent 知道「上轮提过什么、这轮改了什么」的载体，漏登记会导致上轮 Blocker 被静默跳过或被重复发现；
3. 重跑门禁：全量 `/opsx:review <change>`，或对受影响维度增量重走。

## 重走门禁（迭代回路）

重走前的登记核对、旧正文不可用时的退路与范围外准入见 `shared/closed-loop-verification.md`「重走时的评审范围」。判定规则、牵连关系表、驳回与 risk accepted 留痕格式见 `shared/gate-policy.md`。定稿后先按第 5 节区分规划档位；方案变更才按第 3 节确定重走范围。执行层面：

完整方案的两种重走都传入本轮已确认的 `level`、`addRoles` 和 `skipRoles`。只有本轮没有信号映射维度或没有跳过项时，才省略对应参数。MVP 仍按 Step 1 传 `tier: 'mvp'` 和全部映射维度，不传这两个参数。

- **全量重走**：Workflow `{ "change": "<name>", "level": "L2", "addRoles": ["concurrency"], "skipRoles": { "database": "无数据库表、索引与 SQL 修改" } }`；交互式则重启全部纳入维度的子 agent。
- **增量重走**：Workflow `{ "change": "<name>", "level": "L2", "addRoles": ["concurrency"], "skipRoles": { "database": "无数据库表、索引与 SQL 修改" }, "roles": ["security"] }`。只比全量调用多传 `roles`，且 `roles` 必须是最终纳入范围的子集。交互式只对指定维度重启子 agent，其余**纳入维度**读取上轮 `review/<role>.md` 参与汇总。跳过项标明不适用及理由；其余未纳入维度标「未纳入」。
- **裁决始终对全部纳入维度求值**：沿用维度若仍有未闭环 Blocker，门禁仍 `BLOCKED`；沿用维度上轮没有 `review/<role>.md` 时不得推测，标「缺上轮产物」并裁决 `BLOCKED`（`shared/gate-policy.md` 第 1 节）。

## 与整体流程的关系

- 上游：`/opsx:explore`（需求澄清 + 方案探索）产出 proposal.md（含第一性原理分析）/ design.md（含候选方案交叉验证矩阵）；`/opsx:overview` 可生成变更总览便于评审前对齐。
- **交叉验证链条**：
  - Phase 1 第一性原理 → 确保解决正确的问题
  - Phase 2 候选方案交叉验证 → 确保方案选择有依据
  - **Phase 3 多维度交叉验证（当前阶段，维度数按分级）** → 确保方案无盲区、发现跨维度冲突
- 本门禁：`/opsx:review`（本 skill）产出 `review/*.md` + `review-summary.md`，停在人工确认。
- 下游：人工批准后 `/opsx:apply` 编码（切片证据先于勾选）→ `/opsx:quality` 实现后双轴独立评审 → `/opsx:verify`（交叉验证 III：实现与设计交叉核对）三维校验 → `openspec archive`。完整流程见 [研发流程 Phases 定义](shared/phases.md)。
- 角色分工：OpenSpec = 流程与设计文档中心；本门禁 = AI 评审编排；Coding Agent = 代码执行者。
- 变更状态：变更根目录的 `change-state.json` 记录推进意愿（`enabled` 继续推进，`paused` 暂缓），读取规则只在 `scripts/implementation-gate.mjs` 中。`facts` 输出 `changeStateVersion: 1`、`changeState`（`state`、`reason`、`updatedAt`、`error`、`digest`）与 `changeDirectory`（`path`、`dev`、`ino`，目录无法核实时为 `null`）；只读子命令 `state <changeRoot> --repo <项目根>` 只输出这三项，不计算实现指纹，不写 Git 对象。缺文件按 `enabled` 读取；文件损坏、顶层成员名重复、超过 16 KiB、是软链接或目录、项目归属或目录实例无法核实时为 `unknown`。暂缓不改变实现指纹、签字、切片证据与归档阻断。该文件在产物允许清单中，只由 skill `openspec-autopilot` 的 `pause`、`resume` 写入。

## 交叉验证机制说明

**纳入范围的角色独立评审**：每个子 agent 只读 `proposal.md` + `design.md`，不看其他维度的 `review/<role>.md`，避免锚定偏差。

**典型交叉验证场景**：
- 幂等设计：并发维度认为"有唯一索引就够了" → 数据库维度发现"索引缺少 tenant_id 前导，跨租户会冲突"
- 缓存一致性：性能维度建议"缓存永不过期" → 架构维度发现"无过期机制导致脏数据无法更新"
- SQL 注入：安全维度发现"拼接 SQL" → 数据库维度进一步指出"预编译之外还需输入长度校验"

**汇总阶段责任**：
- 检测跨维度冲突（如：性能建议与安全建议矛盾）
- 标记冲突项必须在 design.md 中闭环，不能让矛盾的建议同时进入 tasks.md
