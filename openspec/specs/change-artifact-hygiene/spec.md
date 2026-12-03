# change-artifact-hygiene Specification

## Purpose
变更目录产物卫生：门禁脚本按 OpenSpec 技能声明的产物白名单对白名单外文件告警（不阻断），apply 开始后范围增长时提示拆分变更。
## Requirements
### Requirement: The gate script SHALL warn about artifacts outside the allowlist

`implementation-gate.mjs hygiene <changeRoot>` SHALL compare the files in the change directory with an allowlist built from the outputs that the OpenSpec skills declare. Supplementary files SHALL be placed under `evidence/attachments/`. Each file outside the allowlist SHALL produce one warning. The command SHALL NOT block, and the exit code SHALL be `0` unless an argument error occurs.

#### Scenario: Round copy is reported
- **WHEN** the change directory contains `review/standards-round1.md`
- **THEN** `hygiene` reports one warning for that file with the reason "round copy"

#### Scenario: Free-form report is reported
- **WHEN** the change directory contains `p0-optimization-report.md`
- **THEN** `hygiene` reports one warning for that file

#### Scenario: Supplementary file under attachments passes
- **WHEN** the change directory contains `evidence/attachments/write-scan.txt`
- **THEN** `hygiene` reports no warning for that file

### Requirement: Scope growth after apply starts SHALL prompt a split

`tasks.md` 有首次 apply 写下的基线任务数 N 时，`/opsx:update` SHALL 用拟写入的任务清单判断，`/opsx:apply` 续跑 SHALL 用当前清单判断。两处 SHALL 以清单的 checkbox 总数减去 N，再减去符合下列全部条件的任务数：

- 首次 apply 后新增。
- 只实现本变更原范围内的质量评审修复。
- 能用本变更的实际用户回复与处理记录核对：用户明确选 `修复`，并且该记录能对应任务里的每项修复。缺证据或不对应的任务 SHALL 照常计入。任务名称和问题编号 SHALL 不单独作为证据。每项符合条件的任务 SHALL 只排除一次。

对 quality 直接增加的任务，`/opsx:quality` SHALL 在增加之前或同批复用或写下 `discussion-log.md` 中的修复选择记录。记录 SHALL 能核对问题编号（Sonar 用规则与位置）、用户的 `修复` 选择与出处、对应任务。需经 `update` 写入任务与条件落点登记时，`/opsx:update` SHALL 在写入前对照实际用户回复与拟写任务；`/opsx:apply` SHALL 核对登记关联的问题、任务落点和用户的修复选择。已有登记不能定位用户回复时，SHALL 核对 `discussion-log.md` 中的出处。

计算所得新增任务数大于 `N × 50%`，或新增能力，或新增顶层模块时，agent SHALL 请用户选择 `创建变更`（推荐）或 `继续当前变更`，并将选择增加到 `discussion-log.md`。任务数判据的排除 SHALL 不改变任务进度、MVP 锁、规划修改与技术评审重走规则。

#### Scenario: Migration module is added to a running change
- **WHEN** the first apply recorded 30 tasks and an update adds a migration module with 16 ordinary tasks
- **THEN** the agent asks the user whether to create a new change for the migration module

#### Scenario: Small fix tasks do not prompt
- **WHEN** the first apply recorded 30 tasks and an update adds 3 tasks that only fix existing modules, with no new capability or top-level module
- **THEN** the agent does not prompt for a split even if all 3 tasks count toward the threshold

#### Scenario: 用户选定的原范围修复不计入新增任务数
- **WHEN** 首次 apply 记了 1 项，用户在质量评审收尾明确选择 1 项原范围修复，且记录和新增任务相符
- **THEN** 新增任务计为 0，`update` 在写入前或 `apply` 在续跑时不因任务数提示拆分
- **AND** 任务仍作为一个正常任务参与进度统计；适用的 MVP 锁与规划检查照常执行

#### Scenario: 普通新增任务仍触发提示
- **WHEN** 首次 apply 记了 1 项，清单多了 1 项普通任务，没有能力或模块变动
- **THEN** 新增任务计为 1，大于 `1 × 50%`，提示拆分

#### Scenario: 没有修复选择的出处不排除
- **WHEN** 首次 apply 记了 1 项，清单多了 1 项，任务名写有「修复」与问题编号，但没有能核对的用户选择与对应记录
- **THEN** 新增任务计为 1，提示拆分

#### Scenario: 合并的任务包含未经选择的内容
- **WHEN** 首次 apply 记了 1 项，清单多了 1 项，任务同时包含用户已选的修复和未选的修改
- **THEN** 该任务照常计入，提示拆分

#### Scenario: 正好达到 50% 时不提示
- **WHEN** 首次 apply 记了 2 项，清单多了 1 项普通任务，没有能力或模块变动
- **THEN** 新增任务计为 1，等于 `2 × 50%`，不提示拆分

#### Scenario: 新增能力仍触发提示
- **WHEN** 排除可核对的原范围修复后新增任务未超过阈值，拟写规划新增一个能力
- **THEN** 仍提示拆分，触发条件写新增的能力

#### Scenario: 新增顶层模块仍触发提示
- **WHEN** 排除可核对的原范围修复后新增任务未超过阈值，拟写内容新增一个顶层模块
- **THEN** 仍提示拆分，触发条件写新增的顶层模块

#### Scenario: quality 直接增加的任务可在新会话核对
- **WHEN** 无技术评审的变更中，用户选 `STD-01` 和 `STD-02` 都修复，quality 合并为原范围内的任务 1.2
- **THEN** `discussion-log.md` 中的记录能核对两个问题的选择与出处，并能对应任务 1.2；新会话续跑时只排除 1 项

#### Scenario: update 同批准备任务与条件落点
- **WHEN** 有技术评审的变更中，用户确实选择修复 `SPEC-01`，update 拟把原范围内的修复任务与条件落点登记同批写入
- **THEN** update 根据用户回复与拟写任务核对是否免计；后续 apply 根据已写登记核对，不能用尚未写入的登记代替实际回复
