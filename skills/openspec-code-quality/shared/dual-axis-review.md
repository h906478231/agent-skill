# 实现后双轴评审规则（唯一事实源）

> `/opsx:quality`（skill `openspec-code-quality`）在 Phase 5.5 执行的**双轴独立评审**：轴的职责边界、固定基线、报告骨架、汇总与裁决规则。
> 本 skill 的 `SKILL.md` 与 `roles/*.md` 用 skill 内相对路径 `shared/dual-axis-review.md` 引用本文件；其他 skill 跨 skill 引用 `<SKILL_DIR>/../openspec-code-quality/shared/dual-axis-review.md`；Glob 兜底搜 `**/openspec-code-quality/shared/dual-axis-review.md`。
> 确定性校验脚本（下文 `<GATE>`）= `<SKILL_DIR>/../openspec-technical-review/scripts/implementation-gate.mjs`（相对本 skill 目录解析；解析不到时 Glob 搜 `**/openspec-technical-review/scripts/implementation-gate.mjs`），运行需 Node.js ≥ 16。
## 两个轴的职责边界

Standards 审工程质量、风险、可读性、复用与项目约定；项目启用 Sonar 时按 `sonar-scan.md` 分工。Spec Fidelity 对照需求、设计、Scenario、任务和 Seam 核对实现与可追溯证据。提案「涉及的位置」表的两类问题按 `roles/spec-fidelity.md` 第 7 项定位。Verify 核对裁决与证据，并复用符合基线的规格覆盖结论。

## 动作类别

Spec Fidelity 的每条 finding 在「建议修复」列开头写 `[分类 <动作>]`；不新增列。「触发场景」列的 Blocker 判据前缀 `[B1]`–`[B5]` 不变。Standards 的 finding 按代码质量处理，不写动作前缀。Spec Fidelity 不为「另一种做法也可行」写 finding。

| 类别 | 根因 | 判据 |
|---|---|---|
| `fix-code`（修代码） | 实现偏离规划 | 规划写明了做法，实现没有照做 |
| `add-task`（补任务） | 规划留白 | 规划没写到该细节；只改代码就能修复，且不与已有规划冲突 |
| `update-design`（改设计） | 规划缺陷 | 修复所需的规划修改属于方案变更档 |
| `fix-wording`（改措辞） | 规划文字错误 | 修复只需措辞档的规划修改，实现不需要改 |

历史前缀 `[根因 B]`、`[根因 C1]`、`[根因 C2]`、`[根因 C3]` 依次等价于 `fix-code`、`add-task`、`update-design`、`fix-wording`。发布器输出新前缀。

`update-design` 与 `fix-wording` 按 `../../openspec-technical-review/shared/gate-policy.md` 第 5 节的规划档位判据区分；没有 `review-summary.md` 时也用同一判据。判据不确定时取 `update-design`，不把尚未评审的规划修改带进实现。

在 `review/spec-fidelity.md` 的 `## 动作类别记录` 中按 ID 为每个已分类的 SPEC finding 写一个列表项，例如 `- SPEC-02：[分类 改设计]`。重跑覆盖报告时保留已有记录，即使对应条目已移出 Findings 表。用户纠正类别时更新同一 ID 的记录；若 Findings 表仍有该条目，同步更新前缀。状态只从 Finding 台账读取，不在列表中重复。旧报告的开放 finding 没有动作前缀时，Step 6 先按判据补判，再写出问题。

开放的 Blocker、Major 和列为条件的 Minor 均按下表选取动作。单问、整表推荐与例外行适用同一限制。只有存在 Blocker 且每个 Blocker 都允许直接修复时，才提供「只修 Blocker，其余按推荐」。有 `review-summary.md` 的代码任务先走 `/opsx:update` 登记条件落点，不重走技术评审。

| 类别 | 选项 | 选择修复后的动作 |
|---|---|---|
| Standards、`fix-code`、`add-task` | `修复`、`risk accepted`、`误报` | 没有 `review-summary.md` 时，在 `tasks.md` 新增写明 ID 和位置的未勾选代码修复任务；有 `review-summary.md` 时，quality 不写 `tasks.md`，由 `/opsx:update` 同批写入修复任务与条件落点登记。`add-task` 写明类别，完成时在所属切片证据写实现决定 |
| `fix-wording` | `修复`、`risk accepted`、`误报` | 即使只改一行也只由 `/opsx:update` 修改措辞，不新增代码任务，quality 复核落点后才关闭 |
| `update-design` | `risk accepted`、`收窄范围`、`改变技术决策`、`误报` | 不提供 `修复`；按下表处理 |

| `update-design` 选项 | 写入 | 重走技术评审 |
|---|---|---|
| `risk accepted` | 按 `gate-policy.md` 第 4 节在 `review/spec-fidelity.md` 写接受记录 | 不重走 |
| `收窄范围` | quality 不写入；`/opsx:update` 移出对应需求、场景或任务，写入 proposal「不做」，登记为范围收窄 | 不重走 |
| `改变技术决策` | quality 不写入；`/opsx:update` 修改 design 决策，登记为方案变更 | 按 `gate-policy.md` 第 3 节重走受影响的维度 |
| `误报` | 按 `gate-policy.md` 第 4 节在 `review/spec-fidelity.md` 写驳回记录 | 不重走 |

- `update-design` 只使该 Requirement 的部分 Scenario 不成立时，推荐 `risk accepted`；使全部 Scenario 不成立时，推荐 `收窄范围`。
- 变更没有 `review-summary.md`，缺陷是规划内两处或多处写法互相矛盾，代码不需要修改时，推荐 `改变技术决策`；其他情况下 `改变技术决策` 不作为推荐项。选项说明按 `gate-policy.md` 第 3 节列出要重走的维度。没有 `review-summary.md` 时，说明写「无技术评审，只修改规划」；update 不写登记行。
- 需要 `/opsx:update` 的选项不由 quality 修改规划或关闭 finding。写完同一批的其他回复后停止，提示用户运行 `/opsx:update`。选择「收窄范围」时，在提示中写明 finding ID 与要移出的需求、场景或任务，供 update 写入 `proposal.md`「不做」。
### `update-design` 收窄范围后的闭环

1. 对状态为 `open` 的 `update-design` finding，按 ID 查 `proposal.md`「不做」中的收窄记录，核对记录中的需求、场景或任务与该 finding 一致。不把用户选了「收窄范围」当成已移出的证据。
2. 核对对应内容在当前规划中已移出，且保留部分不再引用该内容，才把 Finding 台账中的该条标为 `closed`。闭环轮次写本轮轮次；没有开启新一轮时沿用当前轮次。闭环依据写 `proposal.md:<行号>`，指向带该 ID 的收窄记录；不再询问该条。
3. 保留按 ID 写的动作类别记录；移除 Findings 表中该 ID 的行。从规格覆盖矩阵移除已出范围的行，或更新受影响的行以保留仍在范围内的部分。未受影响的行不改。设计偏离清单只移除已出范围的对应内容。
4. 收窄记录缺失或无法对应、内容未移出、保留部分仍有引用，或该 finding 仍有影响范围内的内容时，保持 `open`，不修改报告中该条的状态或覆盖行，按 Step 6 的通用规则决定是否询问。

这项核对只读当前规划，可在「无需新一轮」的路径执行。quality 不修改规划，也不生成新基线。
### `update-design` 改变技术决策后的闭环（没有技术评审时）

1. 条件：变更没有 `review-summary.md`，台账中该 `update-design` finding 为 `open`，用户在 Step 6 选择了「改变技术决策」，`/opsx:update` 已修改规划，`classify` 显示代码没有变化。
2. 主 agent 派一个独立的 Spec Fidelity 子 agent，只复核这一条：只读 `review/spec-fidelity.md` 与规划，核对 update 的修改与该 finding 指出的问题一一对应、问题已消除、规划中没有残留旧说法。
3. 通过：移除 Findings 表中该行，台账改为 `closed`，闭环依据写规划的 `文件:行号`，在 `## 处理记录` 写处理方式、决定人与日期、来源、落点与复核结果。
4. 不通过：保持 `open`，报回原因，按 Step 6 再询问。
5. 复核发现新的 Major 或 Blocker 时，不写入，停下询问用户。

这项核对可在「无需新一轮」的路径执行，不生成新基线，不复核其他 finding。
## 固定基线

`implementation-gate.mjs baseline` 生成评审基线。两个子 agent 与汇总采用同一 Fingerprint、Base Commit、Review Scope 和 Rules Version。已声明变更终点时限定至终点。增量轮使用 `--since`。

## 独立性

- **两个轴用两个独立子 agent 并行执行**（一条消息两个 tool use）。每个子 agent 的 prompt 只包含：本 skill 目录绝对路径、基线区块、本轴角色文件全文、变更 artifacts 路径、固定基线 diff 的获取方式。
- **禁止读取另一轴的原始报告与 `review/code-review-summary.md`** —— 首轮与重跑都一样。重跑时只允许读取**本轴**上一轮报告，用于上轮闭环验证。
- 环境不支持子 agent 时，允许同一编排器按「Standards → Spec Fidelity」顺序执行两个轴，但必须在汇总「两轴状态」的「执行方式」列写明 `顺序执行（独立性降级）`，让签收人知道两轴并非完全隔离。
## 原始报告骨架

按 `../../openspec-technical-review/shared/artifact-publication.md` 提供两轴结构化发现。报告保留固定基线、Findings、Finding 台账、类别记录、轴特有证据与结论。重跑保留上轮闭环证据与台账。
## Blocker 判据（B1–B5）

实现后双轴评审的 Blocker **只有**下表五种。不符合任一判据的问题，最高定为 Major：

| 编号 | 判据 |
|------|------|
| B1 | 写错数据，或把数据写到错误的归属方、租户或路径 |
| B2 | 允许跨租户访问或越权访问 |
| B3 | 已勾选的任务没有实现 |
| B4 | 输入正常、依赖健康时，已有功能失败 |
| B5 | 吞掉异常，把失败的操作记录为成功 |

- **Major 边界**：只在依赖故障（下游超时、查询服务不可用等）或边界输入下才出现的问题，定为 Major，不定为 Blocker。示例：复用路径只在企业编码查询服务不可用时失败 → Major。
- Blocker 行的「触发场景」以 `[B1]`–`[B5]` 开头；不新增表格列，因为 finding 格式与 Technical Review 共用。
- Blocker 行的「建议修复」必须写出证明修复的测试名或 Seam。
- 脚本对 `Rules Version: 2` 的报告校验判据前缀，缺少前缀的 Blocker 报为结构问题。
## 原地覆盖与 Finding 台账

- **原地覆盖**：每轮重跑直接覆盖 `review/standards.md`、`review/spec-fidelity.md`、`review/code-review-summary.md` 与 `verification.md`。**禁止**生成 `standards-round1.md`、`verification-round2.md` 这类副本。轮次历史只记在台账中。
- **台账**：每轴报告的 `## Finding 台账` 记录本轴出现过的全部 finding，跨轮次只增加，不删除行。

| 列 | 要求 |
|----|------|
| `ID` | 与 Findings 表一致 |
| `严重级别` | 首次判定的级别；后续改级在闭环依据中说明 |
| `首次轮次` | 首次出现的轮次，如 `R1` |
| `状态` | `open` / `closed` / `risk-accepted` / `false-positive` |
| `闭环轮次` | 状态变为非 `open` 的轮次；`open` 时留空 |
| `闭环依据` | 非 `open` 时必填：`文件:行号` 或测试名；`risk-accepted` / `false-positive` 写留痕位置 |

脚本校验三条一致性规则：

1. 非 `open` 的台账行必须有闭环依据；
2. `open` 的台账行必须出现在 Findings 表中；
3. Findings 表中的每个 ID 必须出现在台账中。
## 汇总报告 `review/code-review-summary.md`

`opsx quality-publish` 写两轴引用、问题卡片、共用基线和 `Code Review Verdict`。沿用上一轮时按「修复与重跑」核对 `Carried Axis`。
## 裁决规则

| 条件 | 裁决 |
|------|------|
| 任一轴存在未闭环 Blocker（`严重级别 = Blocker` 且 `闭环状态 = open`，含缺省） | `BLOCKED` |
| 两份原始报告齐全、基线一致、finding 均可定位，且两轴都没有未闭环 Blocker | `PASSED` |

- 原始报告缺失、基线不一致、finding 无法定位或前缀与轴不符，说明**评审本身不完整**，不得给出 `PASSED`，补齐后重跑。
- Step 6 即使「无需新一轮」或裁决为 `PASSED`，也要合并两轴的开放问题，依次核对 Blocker、Major、结论中列为条件的 Minor。普通 Minor 不问。
- 跳过已处理项和 `tasks.md` 中已有未勾选任务点名该 ID 的项。仅需修改一行规划且指定位置已与拟改文字一致时，台账改为 `closed`，依据写 `文件:行号`，不问。quality 不改已有规划内容；规划修改只走 `/opsx:update`。
- 过滤后双轴合计，Sonar 另计：0 项不问，1 项用单条卡片调用 `AskUserQuestion`，≥ 2 项用一张推荐处理表、一次初问。表头为 `ID | 级别 | 动作 | 一句话说明 | 推荐处理 | 预拟理由/落点`。Blocker 置顶，写明影响；每行按「动作类别」列出可选动作。
- 「有条件通过」的每个条件必须对应 `tasks.md` 的一个勾选项，或者（只需修改规划产物时）对应该产物的 `<文件>:<行号>`，或者已记为 risk accepted、误报；来自 Major 的条件都没有时视同 Blocker（沿用 `../../openspec-technical-review/shared/gate-policy.md`），来自 Minor 的条件只询问，用户回答之前与之后都不阻断归档。
- **条件的来源**：条件只能来自 Major，或来自只需修改规划产物的 Minor（经 `/opsx:update` 修改，不改变实现指纹）。要改代码才能修复的 Minor 不列为条件，只有这类 Minor 时结论写「通过」。例外：Standards 的 Minor 违反项目约定时可以列为条件，限两类：仓库中没有先例的新写法（`git grep` 找不到同类写法）、注释与代码不一致；列为条件时，Standards 在结论段写出该 finding ID，结论为「有条件通过」，Step 6 询问该条。这类 Minor 保持 `open`，不阻断归档，由完成清单的「没做与遗留」列出；用户决定修复时，按「修复与重跑」新增任务再做。
- 按 `../../openspec-technical-review/shared/finding-card.md`「质量评审分组询问」只执行用户明确选择的合法动作。未决行保留原状态和原阻断，可补问。先写双轴已明确的回复，再问 Sonar。
- 按 ID 在对应轴的原始报告写「处理记录」、更新「Finding 台账」，逐项写决定人、日期、来源、理由及依据。用户名取项目的 `git config user.name`，为空时停止留痕。「来源」按实际回复填写：单问用 `AskUserQuestion，交互会话`，整表用 `整表确认，交互会话`。旧式记录末行分别写 `> 来源：AskUserQuestion，交互会话` 或 `> 来源：整表确认，交互会话`。误报与 `risk accepted` 按 `gate-policy.md` 第 4 节写驳回人或接受人，保留台账行，状态分别改为 `false-positive` 或 `risk-accepted`。当用户对 `risk-accepted` 项明确约定后续处理时，通过 `opsx quality-publish` 的 `evidence.<轴>.decisionTracking` 提交结构化跟踪意图与提醒条件（仅作用于非「修复」行，保留原五列表结构与「修复」行末尾发现摘要后缀，自由文本禁止嵌入 `[opsx-track:` 哨兵前缀）；普通风险接受不提交该字段，不自动进入遗留问题清单。代码修复和补任务写关联任务，改措辞写拟改的规划落点，复核前保持 `open`。
- 写完更新 `review/code-review-summary.md` 中开放 Blocker、Major 数和裁决，运行 `implementation-gate.mjs review`。
- **任一轴未闭环 Blocker 未清零时不得 `/opsx:archive`**。
## 命令级校验

运行 `implementation-gate.mjs review <changeRoot>`，读取两轴裁决、基线、阻断及告警。必需的报告缺失、结构不完整或有未闭环 Blocker 时阻断。陈旧指纹按实现后修改登记和增量规则处理。

## 修复与重跑

- 只有需要改代码的修复才按「动作类别」在 `tasks.md` 新增未勾选任务再做。不在未勾选任务内进行的修改（门禁外提交、评审后的补日志或重构）按档位登记到 `tasks.md` 的 `## 实现后修改登记`，`行为` 档位同时新增任务（规则见 `../../openspec-apply-change/shared/post-implementation-changes.md`；门禁外提交的闭环要求见 `closed-loop-verification.md`「实现后双轴评审的差异」）。
- **实现未变或只有注释差异时不开新一轮**：`node <GATE> classify <changeRoot> --from <上一轮 Fingerprint>` 的 `other` 为空时，输出「无需新一轮」，不生成新基线；在 `../SKILL.md`「Step 6」核对闭环，再询问剩余开放问题。
- **只改测试时不开新一轮**：同一命令的 `unregistered` 为空、`registered` 全部为 `仅测试` 时，同样输出「无需新一轮」，不生成新基线，按 Step 6 核对和询问。测试不改变生产代码的行为，不为测试改动重评 Spec Fidelity；断言的修改与删除由 `/opsx:verify` 对照登记行核对。
- **等价增量轮只跑 Standards**：同一命令的 `unregistered` 为空、`registered` 全部为 `等价` 或 `仅测试`、且至少有一个 `等价` 时，本轮只重跑 Standards，Spec Fidelity 沿用：
  - `review/spec-fidelity.md` 不修改，保留上一轮的基线区块；
  - Standards 报告与汇总使用新的增量基线，汇总写 `- Carried Axis: spec-fidelity`（格式见「汇总报告」）；
  - `registered` 中有 `行为` 档位时两轴都重跑。只有 Spec Fidelity 可以沿用：等价修改正是 Standards 要审查的内容。`仅测试` 文件留在增量中，Standards 照常审查。
- **第 1 轮审查完整 diff。第 2 轮起只审查增量**：用上一轮基线的 `Fingerprint` 生成新基线，两轴仍落在同一新基线上：

  ```bash
  node <GATE> baseline <changeRoot> [--base <变更起点 commit>] --since <上一轮 Fingerprint>
  ```

  输出在基线区块中追加 `Delta Since: git-tree:<上一轮指纹>` 与 `Delta Files` 列表。`Delta Since` 计入基线身份，三份报告必须一致。
- 增量轮的审查范围 = `Delta Files` 中的文件 + 本轴台账中 `open` 项的闭环验证。不再审查 delta 之外的文件，也不在 verify 前额外安排一次全量评审：各轮 delta 加上台账已覆盖完整 diff。
- **第 2 轮起只报告 Blocker 与 Major**：增量轮在 `Delta Files` 中新发现的 Minor 不编 finding ID，不进 Findings 表与台账，写进报告的 `## 建议` 小节，不要求落地。
  - 每条写成一个列表项：`R<轮次> 文件:行号 问题 → 建议`。小节跨轮次累计：保留上一轮的条目，只追加本轮的条目。
  - 原因：增量轮审查的正是上一轮的修复代码。修 Minor 要改代码，改代码又要开新一轮，新一轮又在修复代码里找到 Minor，轮次不收敛。
  - 上一轮台账中 `open` 的 Minor 照常做闭环验证。回退为全量基线（见下文）时仍按第 2 轮起处理：按轮次判断，不按基线类型判断。
  - `## 建议` 写成带 finding ID 的表格时，`review` 校验把这些行当作 finding，要求登记到台账。
- Spec Fidelity 的规格覆盖矩阵沿用上一轮，只更新 delta 涉及的行；未涉及的行保持不变。
- 上一轮的 tree 对象已被 git gc 回收时，命令输出 warning 并回退为全量基线（不带 `Delta Since`），本轮按第 1 轮审查完整 diff。
- 两轴并行，墙钟接近较慢的一轴。重跑时对上轮 Blocker 逐条核实，要指到具体行确认已落地，只看提交说明不算闭环（规则同 `closed-loop-verification.md`）。
## 适用范围与兼容

- 依 `../../openspec-technical-review/shared/gate-levels.md` 核对方案与等级。MVP 即使是 L1 免审仍须双轴评审，L2/L3 同样必需。其余 L0/L1 推荐。读取原始场景、保留行为和业务复核条件，在规格轴的覆盖矩阵逐条核对，不增加第三轴。受管用 `state.planningUpdates` 核对规划登记，非受管读汇总登记表。
- **启用判据**（校验脚本据此判定）：`review/` 下存在任一双轴产物，或 方案为 MVP 或分级为 L2、L3（与任务清单是否按切片组织无关），或没有可读的分级行而 `tasks.md` 任一切片声明了 `Evidence:` 引用（按新规则创建的变更）即视为启用（口径见 `../../openspec-technical-review/shared/implementation-gate-check.md`「适用范围与不追溯」）；启用后三份文件缺一不可 —— L0/L1 一旦创建了任一双轴产物，也必须按本规则完整产出，不接受半套报告。
- **不追溯历史变更**：本规则之前产出的 `review/code-quality.md` 继续按原规则被 `/opsx:archive` 识别，不要求补跑双轴。
## 产物的 git 归属

三份报告随 `openspec archive` 整体进 `changes/archive/<name>/`，不进 `specs/`。本评审不执行 `git add` 或 `git commit`。项目 `.gitignore` 忽略 `openspec/` 时，不得用 `git add -f` 加入产物。是否提交由用户决定。本评审**只报告不改代码**，也不执行 push、PR、部署或任何外部任务回写。
