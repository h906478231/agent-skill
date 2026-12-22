# quality-finding-root-cause Specification

## Purpose
按动作类别记录和处理质量评审 finding，并规定切片证据、verify 与完成清单如何保留处理依据。
## Requirements
### Requirement: Spec Fidelity finding SHALL 写出根因类别

Spec Fidelity Review 的每条 finding SHALL 标注直观动作类别（JSON 字段 `actionCategory` 及渲染前缀 `[分类 <动作>]`），取值 SHALL 为下表之一：

| 动作键 | 中文标签 | 判据 |
|---|---|---|
| `fix-code` | 修代码 | 规划写明了做法而实现未照做（原 A/B） |
| `add-task` | 补任务 | 规划留白，修复只需补代码任务且不与既有规划冲突（原 C1） |
| `update-design` | 改设计 | 修复需要改变技术方案或放宽运行假设（原 C2） |
| `fix-wording` | 改措辞 | 实现正确，只需修改规划文字错误（原 C3） |

不能确定是 `update-design` 还是其他类别时，SHALL 取 `update-design`。`render-markdown.mjs` 与 `quality-publish` SHALL 统一映射旧前缀，双轴校验 SHALL 兼容读取新旧前缀。兼容映射为 `[根因 B]` → `fix-code`、`[根因 C1]` → `add-task`、`[根因 C2]` → `update-design`、`[根因 C3]` → `fix-wording`。双轴规则、Spec Fidelity 角色、完成清单规则与问题卡片 SHALL 采用同一映射。完成清单 SHALL 按 finding ID 从类别记录关联 Finding 台账，将 `update-design` 与旧 C2 等价纳入「没做与遗留」，包括已从开放 Findings 移出的条目。

类别判据 SHALL 只在 `dual-axis-review.md` 定义。Standards Review 的 finding SHALL 按代码质量处理且不写动作前缀。Spec Fidelity SHALL 不为「另一种做法也可行」写 finding。变更没有 `review-summary.md` 时仍使用同一规划档位判据。

`review/spec-fidelity.md` SHALL 在「动作类别记录」中按 ID 保留每个已分类的 SPEC finding。重跑覆盖报告时 SHALL 保留记录，包括已移出 Findings 表的条目。用户纠正类别时 SHALL 更新同一 ID 的记录，并同步更新仍在 Findings 表中的前缀。该节 SHALL 不记录状态，也不新增 Findings 表或 Finding 台账的列。

#### Scenario: 实现偏离已写明的规划做法
- **WHEN** `design.md` 写明分发前固定输入，而代码在汇总时重新读盘
- **THEN** 该 finding 标注为 `fix-code`（渲染前缀 `[分类 修代码]`）

#### Scenario: 历史报告旧根因代号兼容读取
- **WHEN** 存量报告使用 `[根因 B]`、`[根因 C1]`、`[根因 C2]` 或 `[根因 C3]`
- **THEN** 渲染器按映射输出新动作前缀，双轴校验对新旧表达给出相同结果

#### Scenario: 完成清单包含已关闭的规划缺陷
- **WHEN** 类别记录中的 `update-design` 或历史 C2 对应条目已关闭并移出开放 Findings
- **THEN** 完成清单按 finding ID 关联台账状态，将该条目列入「没做与遗留」

#### Scenario: 规划没写到的细节由实现决定
- **WHEN** design 只写「同轮收窄后保留原始哈希」，没有写登记行与哈希的先后，实现漏处理同轮登记
- **AND** 实现可以在 D4 的意图内选一种先后，不与已写规则冲突
- **THEN** 该 finding 的「建议修复」以 `[分类 补任务]` 开头，建议修复只改代码

#### Scenario: 修复需要改变技术决策
- **WHEN** spec 场景要求的结果按 design 的决策无法实现，修复需要新增一个机制
- **THEN** 该 finding 的「建议修复」以 `[分类 改设计]` 开头

#### Scenario: 规划文字错误
- **WHEN** spec 写「第 3 步」，规则只有 2 步，实现符合规则
- **THEN** 该 finding 的「建议修复」以 `[分类 改措辞]` 开头，写出拟改的文字

#### Scenario: 判据不确定时取 update-design
- **WHEN** agent 不能确定修复需要的规划修改是措辞档还是方案变更档
- **THEN** 该 finding 的动作类别为 `update-design`

### Requirement: Step 6 SHALL 按根因类别提供处理选项

`/opsx:quality` Step 6 SHALL 按根因类别询问开放的 Blocker 与 Major：

| 类别 | 选项 | 选「修复」后的写入 |
|---|---|---|
| A、B、C1 | `修复`、`risk accepted`、`误报` | 变更没有 `review-summary.md` 时，`tasks.md` 新增未勾选任务；有 `review-summary.md` 时，quality 不写入，写完同一批的其他回复后停止，提示 `/opsx:update` 写入修复任务与条件落点登记 |
| C3 | `修复`、`risk accepted`、`误报` | 不写规划产物。写完同一批的其他回复后停止，提示 `/opsx:update` |
| C2 | `risk accepted`、`收窄范围`、`改变技术决策`、`误报` | 见下文 |

C2 的选项 SHALL 为下表。下表 SHALL 只在 `dual-axis-review.md` 的「根因类别」一节定义。C2 的选项 SHALL 不引用 `gate-policy.md` 第 5 节「定稿后处理开放 finding」表。

| 选项 | 写入 | 重走技术评审 |
|---|---|---|
| `risk accepted` | 按 `gate-policy.md` 第 4 节，在 `review/spec-fidelity.md` 写接受记录 | 不重走 |
| `收窄范围` | quality 不写入。`/opsx:update` 把对应的需求、场景或任务移出本变更，写入 proposal「不做」，规划档位为范围收窄 | 不重走 |
| `改变技术决策` | quality 不写入。`/opsx:update` 修改 design 中的决策，规划档位为方案变更 | 按 `gate-policy.md` 第 3 节重走受影响的维度 |
| `误报` | 按 `gate-policy.md` 第 4 节，在 `review/spec-fidelity.md` 写驳回记录 | 不重走 |

C2 的推荐项 SHALL 按下面的规则确定：

- 缺陷只让该 Requirement 的部分 Scenario 不成立时，推荐 `risk accepted`。
- 缺陷让该 Requirement 的全部 Scenario 都不成立时，推荐 `收窄范围`。
- 变更没有 `review-summary.md`，缺陷是规划内两处或多处写法互相矛盾，代码不需要修改时，推荐 `改变技术决策`。
- 其他情况下，`改变技术决策` SHALL 不作为推荐项。

`改变技术决策` 的选项说明 SHALL 写出要重走的维度。变更有 `review-summary.md` 时，维度 SHALL 按 `gate-policy.md` 第 3 节确定。变更没有 `review-summary.md` 时，说明 SHALL 写「无技术评审，只修改规划」，update SHALL 不写登记行。选 `收窄范围` 或 `改变技术决策` 时，Step 6 SHALL 不写入该条，写完同一批的其他回复后停止，提示 `/opsx:update`。

变更有 `review-summary.md` 时，A、B、C1 的 `修复` 选项 SHALL 写明规划档位为条件落点、不重走技术评审，以及要先运行 `/opsx:update`。

旧报告的 SPEC finding 没有根因前缀时，Step 6 SHALL 先按判据补判类别，再写出问题。

#### Scenario: B 类 finding 选择修复
- **WHEN** 用户对一条 `[根因 B]` 的 Major 选择 `修复`，变更没有 `review-summary.md`
- **THEN** `tasks.md` 新增一项未勾选任务，写出 finding ID 与位置
- **AND** 规划产物没有修改

#### Scenario: 有技术评审时 A 类 finding 选择修复
- **WHEN** 变更有 `review-summary.md`，用户对一条 Standards 的 Major 选择 `修复`
- **THEN** 选项标签写明条件落点、不重走技术评审与先运行 `/opsx:update`
- **AND** quality 不修改 `tasks.md`，台账保持 `open`，写完同一批的其他回复后停止，提示运行 `/opsx:update`

#### Scenario: C2 类 finding 的默认选项
- **WHEN** 一条 `[根因 C2]` 的 Major 只让 Requirement 的 4 个 Scenario 中的 1 个不成立
- **THEN** Step 6 的问题有 `risk accepted`、`收窄范围`、`改变技术决策`、`误报` 四个选项
- **AND** 推荐项是 `risk accepted`，`改变技术决策` 的说明写出要重走的维度

#### Scenario: C2 类 finding 选择改变技术决策
- **WHEN** 用户对一条 `[根因 C2]` 的 Major 选择 `改变技术决策`，变更有 `review-summary.md`
- **THEN** Step 6 不修改规划产物，提示运行 `/opsx:update`
- **AND** update 登记方案变更后，apply 按 `gate-policy.md` 第 3 节要求重走受影响的维度

#### Scenario: C2 类 finding 选择收窄范围
- **WHEN** 用户对一条 `[根因 C2]` 的 Major 选择 `收窄范围`，变更有 `review-summary.md`
- **THEN** Step 6 不修改规划产物，提示运行 `/opsx:update`
- **AND** update 把对应的需求移出本变更，写入 proposal「不做」，登记为范围收窄，不重走技术评审

#### Scenario: 技术评审的处理表改变后 C2 选项不变
- **WHEN** `gate-policy.md` 第 5 节的「定稿后处理开放 finding」表删去「改变技术决策」一行
- **THEN** `dual-axis-review.md` 的 C2 选项仍为 `risk accepted`、`收窄范围`、`改变技术决策`、`误报` 四项

#### Scenario: 旧报告没有根因前缀
- **WHEN** 上一轮 `review/spec-fidelity.md` 有一条没有根因前缀的开放 Major
- **THEN** Step 6 先判定该条的类别，再按该类别写出选项

#### Scenario: 规划自相矛盾时推荐改变技术决策
- **WHEN** 变更没有 `review-summary.md`，一条 `[根因 C2]` 的 Major 指出 MVP 锁的保留行为与 design 的决策互相矛盾，代码不需要修改
- **THEN** Step 6 的推荐项是 `改变技术决策`

### Requirement: 质量评审 SHALL 不写规划产物

`/opsx:quality` SHALL 不修改 `proposal.md`、`design.md`、`specs/` 与 `tasks.md` 中已有的规划内容。规划修改 SHALL 由 `/opsx:update` 写入，并按 `gate-policy.md` 第 5 节登记规划档位。变更没有 `review-summary.md` 时，Step 6 SHALL 仍可直接在 `tasks.md` 新增修复任务。变更有 `review-summary.md` 时，A、B、C1 的修复任务 SHALL 由 `/opsx:update` 写入，同一批写入条件落点登记，非受管登记的「说明」列 SHALL 写「用户选择：quality <finding ID> 修复」。受管登记 SHALL 依 `opsx-artifact-rendering` 逐 ID 关联已提交的用户选择和任务，批量时共用一条登记。

finding 的「建议修复」写有 `<文件>:<行号>` 与拟改文字，并且该位置已改为拟改文字时，Step 6 SHALL 把台账改为 `closed`，闭环依据写 `<文件>:<行号>`，不询问。

#### Scenario: C3 类 finding 选择修复
- **WHEN** 用户对一条 `[根因 C3]` 的 Major 选择 `修复`
- **THEN** quality 不修改该规划产物，台账保持 `open`
- **AND** 输出提示运行 `/opsx:update`

#### Scenario: update 写入拟改文字后关闭
- **WHEN** `/opsx:update` 已把 `specs/x/spec.md:12` 改为 finding 写出的拟改文字，再次运行 `/opsx:quality`
- **THEN** Step 6 把该 finding 改为 `closed`，闭环依据写 `specs/x/spec.md:12`，不询问

#### Scenario: update 写入修复任务与登记
- **WHEN** 非受管变更有 `review-summary.md`，用户在 quality 对 STD-01 选了 `修复`，然后运行 `/opsx:update`
- **THEN** update 在同一批写入 `tasks.md` 的修复任务与一行条件落点登记，说明写「用户选择：quality STD-01 修复」
- **AND** apply 前置校验列出这一行登记请用户确认，不判为方案变更，不要求重走技术评审

#### Scenario: 受管修复不重复询问已确认的处理决定
- **WHEN** 已有有效批准和评审汇总，用户在 quality 对 STD-01 选了修复，update 仅新增与已提交决定完全对应的修复任务
- **THEN** 严格纯代码核验通过时不再次确认或重签，补任务仍须终端批准，改设计不得直接登记为修复

### Requirement: C1 的实现决定 SHALL 写在切片证据

修复 C1 finding 的任务完成时，apply SHALL 在该任务所属切片的证据中写「实现决定」小节。小节 SHALL 为表格，列为 `finding ID | 规划位置 | 规划没写的内容 | 实现的选择 | 不冲突的依据`。apply SHALL 不为 C1 回写规划产物。

「实现决定」SHALL 是可选小节。没有 C1 修复任务的切片 SHALL 不写该小节。

#### Scenario: 修复 C1 后写出实现决定
- **WHEN** apply 完成修复 SPEC-02（`[根因 C1]`）的任务 4.4
- **THEN** 任务 4.4 所属切片的证据有「实现决定」小节，有一行 SPEC-02
- **AND** `design.md` 与 `specs/` 没有因 SPEC-02 修改

### Requirement: verify SHALL 承认 SPEC finding 的 risk accepted 记录

Spec Fidelity 报告中状态为 `risk-accepted` 的 SPEC finding，有 `gate-policy.md` 第 4 节格式的接受记录（接受人、理由、触发阈值与来源行）时，verify SHALL 把该记录作为偏离的留痕。verify SHALL 不要求把该偏离另写入 `design.md`，SHALL 记 WARNING，不记 CRITICAL。

接受记录缺少接受人或来源行时，verify SHALL 按现行规则处理该偏离。

#### Scenario: C2 偏离已 risk accepted
- **WHEN** 设计偏离清单有一行对应 SPEC-02，SPEC-02 的状态为 `risk-accepted` 并有完整的接受记录，`design.md` 没有该项
- **THEN** verify 记一条 WARNING，写出 SPEC-02 与接受记录的位置
- **AND** 该项不使 `Verify-Verdict` 成为 `FAIL`

#### Scenario: 接受记录不完整
- **WHEN** SPEC-02 的状态为 `risk-accepted`，接受记录没有来源行
- **THEN** verify 按现行规则核对该偏离是否写入 `design.md`

### Requirement: recap SHALL 列出 C2 finding

生成完成清单时，recap SHALL 从 `review/spec-fidelity.md` 的「动作类别记录」筛出 `update-design`，并兼容读取历史「根因类别记录」的 C2。recap SHALL 按 ID 读取 Finding 台账的状态，并把这些条目合并为 `## 没做与遗留` 的一条事项，不按状态筛选。事项 SHALL 写出数量、ID、每条的状态，并写明「规划缺陷，技术评审没有发现」。变更没有 `review-summary.md` 时，事项 SHALL 写「规划缺陷，变更没有运行技术评审」。

旧报告没有某个 ID 的类别记录时，recap SHALL 只使用 Findings 表中仍可读取的根因前缀。两处都没有类别时，recap SHALL 不推断该条属于 C2。没有 `update-design` 或历史 C2 finding 时，SHALL 不写该事项。

#### Scenario: 归档变更有两条 C2 finding
- **WHEN** 归档变更有 `review-summary.md`，`review/spec-fidelity.md` 的类别记录将 SPEC-02 与 SPEC-05 标为 C2
- **AND** Finding 台账的状态分别为 `risk-accepted` 和 `closed`
- **THEN** `recap.md` 的 `## 没做与遗留` 有一条事项，写出 2 条、两个 ID 与各自的状态，以及「规划缺陷，技术评审没有发现」

#### Scenario: 已关闭的 C2 移出 Findings 表后仍列入完成清单
- **WHEN** 双轴质量评审把一条 C2 标为 `closed`，重跑覆盖 `review/spec-fidelity.md` 时将该条移出 Findings 表
- **THEN** 「根因类别记录」仍保留该条的 ID 与 `[根因 C2]`
- **AND** 归档后，完成清单仍列出该 ID 及其 `closed` 状态

### Requirement: 没有技术评审时改变技术决策 SHALL 由独立复核关闭

变更没有 `review-summary.md`，用户对一条开放的 C2 finding 选择 `改变技术决策`，`/opsx:update` 已修改规划，代码没有变化时，quality SHALL 派一个独立的 Spec Fidelity 子 agent，只复核这一条的规划落点。该路径 SHALL 可以在「无需新一轮」时执行，SHALL 不生成新基线，SHALL 不复核其他 finding。

- 核对通过时，该条 SHALL 移出 Findings 表，台账 SHALL 改为 `closed`，闭环依据 SHALL 写规划的 `文件:行号`，报告 SHALL 写处理记录。
- 核对不通过时，该条 SHALL 保持 `open`，原因 SHALL 报回用户。
- 复核发现新的 Major 或 Blocker 时，quality SHALL 不写入，停下询问用户。

#### Scenario: 代码不变时由独立复核关闭
- **WHEN** 用户对 SPEC-01（C2）选择 `改变技术决策`，update 修改了 `proposal.md:46` 与 `spec.md:14`，重跑 quality 输出「无需新一轮」
- **THEN** 独立的 Spec Fidelity 子 agent 核对通过，SPEC-01 的台账为 `closed`，闭环依据写这两处 `文件:行号`
- **AND** 本轮没有生成新基线

#### Scenario: 复核不通过
- **WHEN** 复核发现规划中仍有与 SPEC-01 矛盾的旧说法
- **THEN** SPEC-01 保持 `open`，报回旧说法的位置

