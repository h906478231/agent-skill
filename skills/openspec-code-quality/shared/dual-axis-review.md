# 实现后双轴评审规则（唯一事实源）

> `/opsx:quality`（skill `openspec-code-quality`）在 Phase 5.5 执行的**双轴独立评审**：轴的职责边界、固定基线、报告骨架、汇总与裁决规则。
> 本 skill 的 `SKILL.md` 与 `roles/*.md` 用 skill 内相对路径 `shared/dual-axis-review.md` 引用本文件；其他 skill 跨 skill 引用 `../openspec-code-quality/shared/dual-axis-review.md`；Glob 兜底搜 `**/openspec-code-quality/shared/dual-axis-review.md`。
> 确定性校验脚本（下文 `<GATE>`）= `../openspec-technical-review/scripts/implementation-gate.mjs`（相对本 skill 目录解析；解析不到时 Glob 搜 `**/openspec-technical-review/scripts/implementation-gate.mjs`），运行需 Node.js ≥ 16。

## 为什么拆成两个轴

实现后评审要回答两个不同的问题：「代码写得合不合格」和「实现是否忠实于需求与设计」。混在一份报告里，Blocker 来源、判断依据与责任边界都说不清；两个视角互相锚定，还会让后看的一方只复述先看的一方。所以拆成两个**并行、互不读取对方报告**的轴，各自保留原始报告，再由一份汇总只做索引与裁决。

## 两个轴的职责边界

| | Standards Review | Spec Fidelity Review |
|---|---|---|
| 回答的问题 | 代码本身写得合不合格 | 实现是否忠实于 proposal / design / specs / tasks |
| 输入 | 固定基线 diff + 项目约定（`CLAUDE.md`、既有代码风格） | 固定基线 diff + `proposal.md` / `design.md` / `specs/**` / `tasks.md`（含 `Seam:` 行）/ `evidence/` |
| 审查范围 | 重复与应复用未复用、可读性、死代码、复杂度热点、测试可维护性、项目约定 | 缺失的 requirement、未覆盖的 scenario、勾选了但没实现的任务、范围外行为、偏离 `design.md` 已记录的决策、未按声明 Seam 测试、proposal「涉及的位置」表中标「本次改」却没有修改的位置、标「不改」却没有理由的位置 |
| 不审什么 | 不重审 Technical Review 已审的架构 / 并发 / 性能 / 数据库 / 安全方案；不判断需求是否实现正确；不为「另一种架构也行」开 finding | 不评代码风格与可读性；不重新评判方案优劣（那是 Technical Review 的职责） |
| finding 前缀 | `STD-` | `SPEC-` |
| 角色提示词 | `roles/standards.md` | `roles/spec-fidelity.md` |
| 原始报告 | `review/standards.md` | `review/spec-fidelity.md` |

两轴报告同一实现位置属于正常现象（例如一段重复代码同时偏离了设计），**各自保留 finding**，只在汇总的「同位置关联」里关联，不合并、不删除任何一方。

## 与既有阶段的职责去重

| 阶段 | 审什么 | 与双轴的关系 |
|------|--------|-------------|
| Phase 3 Technical Review（`/opsx:review`） | 编码前 `design.md` 方案的架构 / 并发 / 性能 / 数据库 / 安全 | 双轴**不重审**方案。以已定的规划为评审标准，报告实现偏离或规划缺陷；处理路径见下文「根因类别」。质量评审不修改已有规划内容 |
| Phase 5.5 双轴评审（本规则） | 实现代码的工程质量 + 实现对规格的忠实度，逐行、带 `文件:行号` 定位 | — |
| Sonar 扫描（`/opsx:quality` Step 5，项目配置时） | 本次修改行上的重复代码、认知复杂度、未使用代码、空 catch，以及质量门 | Standards 不评这些项（`shared/sonar-scan.md`「Standards 跳过的检查项」）；问题的修复走 `tasks.md` |
| Phase 6 Verify（`/opsx:verify`） | 最终验收：勾选完整性、切片证据新鲜度、双轴裁决是否闭环、三维快速校验、人工核对清单 | Verify **不逐行复审**忠实度，只核对双轴汇总裁决与证据；需求、场景与设计偏离读取 `review/spec-fidelity.md` 的规格覆盖矩阵与设计偏离清单（复用条件见 `../openspec-verify-change/SKILL.md`「复用 Spec Fidelity 结论」）；Verify 发现的新偏离回到对应轴处置 |

## 根因类别

Spec Fidelity 的每条 finding 在「建议修复」列开头写 `[根因 <类别>]`；不新增列。「触发场景」列的 Blocker 判据前缀 `[B1]`–`[B5]` 不变。Standards 的 finding 按 A 代码质量处理，不写根因前缀。Spec Fidelity 不为「另一种做法也可行」写 finding。

| 类别 | 根因 | 判据 |
|---|---|---|
| B | 实现偏离规划 | 规划写明了做法，实现没有照做 |
| C1 | 规划留白 | 规划没写到该细节；只改代码就能修复，且不与已有规划冲突 |
| C2 | 规划缺陷 | 修复所需的规划修改属于方案变更档 |
| C3 | 规划文字错误 | 修复只需措辞档的规划修改，实现不需要改 |

C2 与 C3 按 `../openspec-technical-review/shared/gate-policy.md` 第 5 节的规划档位判据区分；没有 `review-summary.md` 时也用同一判据。无法在 C1 与 C2 之间或 C2 与 C3 之间确定时，判据不确定时取 C2，不把尚未评审的规划修改带进实现。

在 `review/spec-fidelity.md` 的 `## 根因类别记录` 中按 ID 为每个已分类的 SPEC finding 写一个列表项，例如 `- SPEC-02：[根因 C2]`。重跑覆盖报告时保留已有记录，即使对应条目已移出 Findings 表。用户纠正类别时更新同一 ID 的记录；若 Findings 表仍有该条目，同步更新前缀。状态只从 Finding 台账读取，不在列表中重复。旧报告的开放 finding 没有根因前缀时，Step 6 先按判据补判，再写出问题。

开放的 Blocker 与 Major 均按类别询问（步骤见 `../SKILL.md`「Step 6」）：

| 类别 | 选项 | 选择修复后的动作 |
|---|---|---|
| A、B、C1 | `修复`、`risk accepted`、`误报` | 没有 `review-summary.md` 时，在 `tasks.md` 新增未勾选的代码修复任务；有 `review-summary.md` 时，quality 不写 `tasks.md`，由 `/opsx:update` 同批写入修复任务与条件落点登记。C1 写明类别，完成时在所属切片证据写实现决定 |
| C3 | `修复`、`risk accepted`、`误报` | 不写该条的处理结果，提示 `/opsx:update` 修改措辞 |
| C2 | `risk accepted`、`收窄范围`、`改变技术决策`、`误报` | 不提供 `修复`；按下表处理 |

| C2 选项 | 写入 | 重走技术评审 |
|---|---|---|
| `risk accepted` | 按 `gate-policy.md` 第 4 节在 `review/spec-fidelity.md` 写接受记录 | 不重走 |
| `收窄范围` | quality 不写入；`/opsx:update` 移出对应需求、场景或任务，写入 proposal「不做」，登记为范围收窄 | 不重走 |
| `改变技术决策` | quality 不写入；`/opsx:update` 修改 design 决策，登记为方案变更 | 按 `gate-policy.md` 第 3 节重走受影响的维度 |
| `误报` | 按 `gate-policy.md` 第 4 节在 `review/spec-fidelity.md` 写驳回记录 | 不重走 |

- C2 只使该 Requirement 的部分 Scenario 不成立时，推荐 `risk accepted`；使全部 Scenario 不成立时，推荐 `收窄范围`。
- 变更没有 `review-summary.md`，缺陷是规划内两处或多处写法互相矛盾，代码不需要修改时，推荐 `改变技术决策`；其他情况下 `改变技术决策` 不作为推荐项。选项说明按 `gate-policy.md` 第 3 节列出要重走的维度。没有 `review-summary.md` 时，说明写「无技术评审，只修改规划」；update 不写登记行。
- 需要 `/opsx:update` 的选项不由 quality 修改规划或关闭 finding。写完同一批的其他回复后停止，提示用户运行 `/opsx:update`。选择「收窄范围」时，在提示中写明 finding ID 与要移出的需求、场景或任务，供 update 写入 `proposal.md`「不做」。

### C2 收窄范围后的闭环

1. 对状态为 `open` 的 C2 finding，按 ID 查 `proposal.md`「不做」中的收窄记录，核对记录中的需求、场景或任务与该 finding 一致。不把用户选了「收窄范围」当成已移出的证据。
2. 核对对应内容在当前规划中已移出，且保留部分不再引用该内容，才把 Finding 台账中的该条标为 `closed`。闭环轮次写本轮轮次；没有开启新一轮时沿用当前轮次。闭环依据写 `proposal.md:<行号>`，指向带该 ID 的收窄记录；不再询问该条。
3. 保留按 ID 写的根因类别记录；移除 Findings 表中该 ID 的行。从规格覆盖矩阵移除已出范围的行，或更新受影响的行以保留仍在范围内的部分。未受影响的行不改。设计偏离清单只移除已出范围的对应内容。
4. 收窄记录缺失或无法对应、内容未移出、保留部分仍有引用，或该 finding 仍有影响范围内的内容时，保持 `open`，不修改报告中该条的状态或覆盖行，按 Step 6 的通用规则决定是否询问。

这项核对只读当前规划，可在「无需新一轮」的路径执行。quality 不修改规划，也不生成新基线。

### C2 改变技术决策后的闭环（没有技术评审时）

1. 条件：变更没有 `review-summary.md`，台账中该 C2 finding 为 `open`，用户在 Step 6 选择了「改变技术决策」，`/opsx:update` 已修改规划，`classify` 显示代码没有变化。
2. 主 agent 派一个独立的 Spec Fidelity 子 agent，只复核这一条：只读 `review/spec-fidelity.md` 与规划，核对 update 的修改与该 finding 指出的问题一一对应、问题已消除、规划中没有残留旧说法。
3. 通过：移除 Findings 表中该行，台账改为 `closed`，闭环依据写规划的 `文件:行号`，在 `## 处理记录` 写处理方式、决定人与日期、来源、落点与复核结果。
4. 不通过：保持 `open`，报回原因，按 Step 6 再询问。
5. 复核发现新的 Major 或 Blocker 时，不写入，停下询问用户。

这项核对可在「无需新一轮」的路径执行，不生成新基线，不复核其他 finding。

## 固定基线

评审开始时由编排者（主 agent）**只运行一次**：

```bash
node <GATE> baseline <changeRoot> [--base <变更起点 commit>]
```

`--base` 省略时取 `HEAD`（变更尚未提交的常见情况）；变更已提交时用 `git log` 定位变更起点 commit 传入。命令输出如下区块，**两轴原始报告与汇总报告原样粘贴同一块，不得各自重算**：

```markdown
## 评审基线

- Change: <change-name>
- Base Commit: <起点 commit 全量 SHA>
- Fingerprint: git-tree:<当前实现指纹>
- Review Scope: <起点短 SHA>..工作区（含已暂存 / 未暂存 / 未跟踪文件，排除 openspec）
- Rules Version: 2
- Baseline Recorded At: <ISO 时间>
```

- `Change` / `Base Commit` / `Fingerprint` / `Review Scope` 四项是基线身份，三份报告必须完全一致；`Baseline Recorded At` 仅供追溯。
- 第 2 轮起用 `--since` 生成增量基线，区块追加 `Delta Since` 与 `Delta Files`（见下文「修复与重跑」）。`Delta Since` 与 `Rules Version` 都是可缺省的身份字段：缺省不报错，但三份报告必须一致。
- `Rules Version: 2` 是规则开关：带该行的报告必须遵守下文「Blocker 判据」与「Finding 台账」，脚本据此校验。三份报告的取值必须一致。没有该行的旧报告按旧规则检查，不追溯。
- `Fingerprint` 是排除规划目录后整个工作区内容的 git tree 哈希（算法见 `<GATE>` 文件头），与切片证据使用同一口径。声明了变更终点时例外，见下一条。
- `tasks.md` 声明了 `## 变更终点` 时（规则见 `../../openspec-apply-change/shared/post-implementation-changes.md`「变更终点」）：
  - `--base` 必须是变更终点的祖先，否则退出码 2。`--base` 等于变更终点时评审范围为空，同样退出码 2。变更已提交，`--base` 不能省略。
  - `Fingerprint` 为终点提交的指纹（`fingerprint --rev <变更终点>`），`Review Scope` 为 `<起点短 SHA>..<终点短 SHA>（排除 openspec）`。
  - 区块在 `Review Scope` 之后加一行 `- Change Head: <全量 SHA>`。它是可缺省的身份字段，三份报告必须一致。
  - 两轴的固定基线 diff 为 `git diff <Base Commit> <Change Head>`，不含终点之后其他变更的修改。`--since` 的 `Delta Files` 比到终点指纹。
- 基线生成后到两份原始报告写完之前，**不得修改实现代码**。评审中想顺手修 —— 先写完本轮报告，修复后重新生成基线再重跑。

## 独立性

- **两个轴用两个独立子 agent 并行执行**（一条消息两个 tool use）。每个子 agent 的 prompt 只包含：本 skill 目录绝对路径、基线区块、本轴角色文件全文、变更 artifacts 路径、固定基线 diff 的获取方式。
- **禁止读取另一轴的原始报告与 `review/code-review-summary.md`** —— 首轮与重跑都一样。重跑时只允许读取**本轴**上一轮报告，用于上轮闭环验证。
- 环境不支持子 agent 时，允许同一编排器按「Standards → Spec Fidelity」顺序执行两个轴，但必须在汇总「两轴状态」的「执行方式」列写明 `顺序执行（独立性降级）`，让签收人知道两轴并非完全隔离。

## 原始报告骨架

finding 字段、五条硬规则与维度结论**完全沿用** `../openspec-technical-review/shared/finding-format.md`，此处只规定本评审的差异：

- `位置` 必须写成 `文件路径:行号`（可带行号区间 `:12-20`）。Spec Fidelity 报告「缺失实现」时，指向 spec / design / tasks 中对应需求所在行。例外：位置表 finding 指向 `proposal.md` 中的对应表行。**无法定位到行的 finding 不得提交**。
- 「触发场景」对 Standards 放宽为维护场景（如「下次改这段折扣规则要同步改 3 处，漏一处就两套算法并存」），但仍须具体到「改什么会漏什么」。
- **Blocker 必须引用下文「Blocker 判据」**：「触发场景」以判据编号开头（如 `[B4] 正常输入下…`），「建议修复」写出证明修复的测试或 Seam。
- 结论行必须单独成行，只写一个取值。

```markdown
# Standards Review（<change-name>）        ← Spec Fidelity 轴标题为 # Spec Fidelity Review（<change-name>）

## 评审基线
<baseline 命令输出，原样粘贴>

## 上轮闭环验证                            ← 仅重跑时，规则见 ../openspec-technical-review/shared/closed-loop-verification.md

## Findings                                ← 只保留未闭环项与本轮新发现的项

| ID | 严重级别 | 影响业务功能 | 位置 | 涉及代码模块 | 一句话白话 | 触发场景 | 不修的后果 | 建议修复 | 闭环状态 |
|----|---------|------------|------|------------|-----------|---------|-----------|---------|---------|
| STD-01 | Major | 创建订单 | src/order/OrderService.java:42 | OrderService.create | … | … | … | … | open |
| STD-02 | Blocker | 创建订单 | src/order/OrderService.java:57 | OrderService.create | … | [B4] 正常输入下… | … | 补 OrderApiTest.createsOrder | open |

## Finding 台账                             ← 跨轮次累计，只增加不删除

| ID | 严重级别 | 首次轮次 | 状态 | 闭环轮次 | 闭环依据 |
|----|---------|---------|------|---------|---------|
| STD-01 | Major | R1 | open | | |
| STD-02 | Blocker | R1 | open | | |

## 本轴特有内容                            ← Standards：重复率专项；Spec Fidelity：规格覆盖矩阵

## 建议                                    ← 仅第 2 轮起：增量轮新发现的 Minor，写成列表，不编 finding ID（见「修复与重跑」）

## 结论

Standards Review 结论：有条件通过          ← Spec Fidelity 轴写 Spec Fidelity Review 结论：…
```

没有 finding 时保留 Findings 与台账的表头，Findings 写一行「无」，结论照写。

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

汇总做索引与裁决，另在「问题卡片」一节转述开放问题，转述以原始报告为准；卡片的格式、用词规则与固定句子见 `../openspec-technical-review/shared/finding-card.md`。汇总不修改、重排或删除原始报告中的任何内容 —— 原始报告才是 finding 的事实源。

```markdown
# 实现后双轴评审汇总（<change-name>）

## 评审基线
<同一基线区块>

## 两轴状态

| 评审轴 | 原始报告 | 结论 | 未闭环 Blocker | Major | Minor | 执行方式 |
|--------|---------|------|---------------|-------|-------|---------|
| Standards Review | review/standards.md | 通过 | 0 | 1 | 0 | 独立子 agent |
| Spec Fidelity Review | review/spec-fidelity.md | 打回 | 1 | 0 | 0 | 独立子 agent |

## 问题卡片

<第一行：适用的流程提示句；之后每条开放问题一张卡片，格式见 finding-card.md；没有开放问题时写「无」>

#### SPEC-01（Blocker，Spec Fidelity Review，src/order/OrderService.java:57）……
- 现在卡住什么：……

## 未闭环 Blocker 索引

| ID | 评审轴 | 原始报告 |
|----|--------|---------|
| SPEC-01 | Spec Fidelity Review | review/spec-fidelity.md |

## 同位置关联（可选）

| 实现位置 | 关联 finding | 说明 |
|---------|-------------|------|

## 裁决

Code Review Verdict: BLOCKED
```

「问题卡片」一节为两轴台账中状态为 `open` 的每条 finding 写一张卡片，闭环的不写。卡片的行不以 `Code Review Verdict`、`Carried Axis` 开头。

沿用轮（等价增量轮只跑 Standards，见「修复与重跑」）在「## 两轴状态」表格之前写一行 `- Carried Axis: spec-fidelity`，Spec Fidelity 行的「执行方式」写 `沿用（基线 <spec-fidelity.md 的 Fingerprint>）`。其他轮次不写这一行。

## 裁决规则

| 条件 | 裁决 |
|------|------|
| 任一轴存在未闭环 Blocker（`严重级别 = Blocker` 且 `闭环状态 = open`，含缺省） | `BLOCKED` |
| 两份原始报告齐全、基线一致、finding 均可定位，且两轴都没有未闭环 Blocker | `PASSED` |

- 原始报告缺失、基线不一致、finding 无法定位或前缀与轴不符，说明**评审本身不完整**，不得给出 `PASSED`，补齐后重跑。
- **未闭环的 Blocker 与 Major 由用户决定处理方式**：quality 收尾时用 `AskUserQuestion` 按「根因类别」逐条询问，裁决为 `PASSED` 时也询问；Minor 不询问，两轴结论中列为条件的 Minor 除外（步骤见 `../SKILL.md`「Step 6」）。quality 不改已有规划内容；规划修改只走 `/opsx:update`。
- 「有条件通过」的每个条件必须对应 `tasks.md` 的一个勾选项，或者（只需修改规划产物时）对应该产物的 `<文件>:<行号>`，或者已记为 risk accepted、误报；来自 Major 的条件都没有时视同 Blocker（沿用 `../openspec-technical-review/shared/gate-policy.md`），来自 Minor 的条件只询问，用户回答之前与之后都不阻断归档。
- **条件的来源**：条件只能来自 Major，或来自只需修改规划产物的 Minor（经 `/opsx:update` 修改，不改变实现指纹）。要改代码才能修复的 Minor 不列为条件，只有这类 Minor 时结论写「通过」。例外：Standards 的 Minor 违反项目约定时可以列为条件，限两类：仓库中没有先例的新写法（`git grep` 找不到同类写法）、注释与代码不一致；列为条件时，Standards 在结论段写出该 finding ID，结论为「有条件通过」，Step 6 询问该条。这类 Minor 保持 `open`，不阻断归档，由完成清单的「没做与遗留」列出；用户决定修复时，按「修复与重跑」新增任务再做。
- 误报与 risk accepted 按 `gate-policy.md` 第 4 节在**对应轴的原始报告**里具名留痕，并把该 finding 的闭环状态改为 `false-positive` / `risk-accepted`（保留该行）。驳回人、接受人由 agent 按用户对该 finding ID 的回复写入，记录末尾加一行 `> 来源：AskUserQuestion，交互会话`；用户名取项目的 `git config user.name`。
- **任一轴未闭环 Blocker 未清零时不得 `/opsx:archive`**。

## 命令级校验

汇总写完后必须运行一次：

```bash
node <GATE> review <changeRoot>
```

输出 JSON：`verdict`（由原始报告重新计算，不采信汇总自述；`PASSED` / `BLOCKED` / `INCOMPLETE`，后者表示没有 Blocker 但报告结构不完整）、各轴 `openBlockers`、`carried`（沿用轮的核对范围，其他轮次为 `null`）、`issues`（结构问题）与 `warnings`。退出码 `0` = `PASSED` 且无结构问题；`1` = `BLOCKED` 或存在结构问题；`2` = 参数或环境错误。它校验：

1. 三份文件齐全，且汇总引用了两份原始报告路径；
2. 三份文件的基线身份四项完全一致；
3. finding ID 前缀与所在轴一致，`位置` 含 `文件:行号`；
4. 各轴结论行与未闭环 Blocker 一致（有未闭环 Blocker 却写「通过」即报错）；
5. 汇总 `Code Review Verdict` 与重新计算的裁决一致；
6. 基线 `Fingerprint` 与当前实现不一致时给出 warning（评审之后代码又变了，需判断是否重跑）；
7. 三份报告的 `Rules Version` 与 `Delta Since` 一致（缺省也算一个取值）；
8. `Rules Version: 2` 的原始报告：Blocker 触发场景带 `[B1]`–`[B5]` 前缀，`## Finding 台账` 存在且满足上文三条一致性规则。台账行不计入 finding 与裁决。
9. 汇总写 `Carried Axis` 时：取值只能是 `spec-fidelity`；第 2、7 项只比较 Standards 报告与汇总；沿用基线指纹到汇总基线指纹之间的每个变化文件只有注释差异，或登记为 `等价`，否则报结构问题并写出文件名。登记按 `classify` 的口径核对：只有档位不是 `非行为` 的合法行能证明登记。登记表有行级问题（档位或登记指纹不合法）时沿用不成立，即使该行没有列出变化文件，报结构问题并写出登记编号：不合法的行可能就是某个变化文件的登记。沿用报告的未闭环 Blocker 照常计入裁决。

`issues` 非空时修正报告再重跑，不得带着结构问题进入 `/opsx:verify`。

## 修复与重跑

- 修复动作回 `tasks.md` 新增勾选项再做。不在未勾选任务内进行的修改（门禁外提交、评审后的补日志或重构）按档位登记到 `tasks.md` 的 `## 实现后修改登记`，`行为` 档位同时新增任务（规则见 `../openspec-apply-change/shared/post-implementation-changes.md`；门禁外提交的闭环要求见 `closed-loop-verification.md`「实现后双轴评审的差异」）。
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

- 分级沿用 `../openspec-technical-review/shared/gate-levels.md`：**L2/L3 必须**；**L0/L1 推荐**，未生成不阻断归档。等级取变更目录 `overview.md` 的分级行；读不到等级时按保守口径要求（等同 L2/L3）。
- **MVP 且未命中升级信号仍要跑两轴**（L0/L1 的放宽不覆盖它）：这类变更已跳过编码前技术评审，双轴评审是它唯一的代码侧评审（理由见 `gate-levels.md`「方案类型维度」）。
- **启用判据**（校验脚本据此判定）：`review/` 下存在任一双轴产物，或 `overview.md` 分级行为 MVP、L2、L3（与任务清单是否按切片组织无关），或没有可读的分级行而 `tasks.md` 任一切片声明了 `Evidence:` 引用（按新规则创建的变更）即视为启用（口径见 `../openspec-technical-review/shared/implementation-gate-check.md`「适用范围与不追溯」）；启用后三份文件缺一不可 —— L0/L1 一旦创建了任一双轴产物，也必须按本规则完整产出，不接受半套报告。
- **不追溯历史变更**：本规则之前产出的 `review/code-quality.md` 继续按原规则被 `/opsx:archive` 识别，不要求补跑双轴。

## 产物的 git 归属

三份报告随 `openspec archive` 整体进 `changes/archive/<name>/`，不进 `specs/`。本评审不执行 `git add` 或 `git commit`。项目 `.gitignore` 忽略 `openspec/` 时，不得用 `git add -f` 加入产物。是否提交由用户决定。本评审**只报告不改代码**，也不执行 push、PR、部署或任何外部任务回写。
