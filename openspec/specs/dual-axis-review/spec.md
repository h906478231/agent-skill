# dual-axis-review Specification

## Purpose
实现后评审拆成 Standards 与 Spec Fidelity 两个独立评审轴：两轴基于同一基线各写原始报告，互不读取，另由汇总报告裁决。
## Requirements
### Requirement: The implementation review SHALL run as two independent axes

For an enabled non-L0 change, the workflow SHALL run a Standards Review and a Spec Fidelity Review against the same fixed implementation baseline. Each axis SHALL have a distinct responsibility and SHALL produce an independent report.

#### Scenario: Both review axes receive the same baseline
- **WHEN** the implementation review starts
- **THEN** the workflow records one base commit or equivalent baseline, one implementation fingerprint, and one review scope for both axes
- **AND** the implementation fingerprint is the fingerprint of the change head when `tasks.md` declares a valid change head (capability `change-head`), and the current implementation fingerprint otherwise

#### Scenario: Review axes do not anchor on each other
- **WHEN** the Standards Review or Spec Fidelity Review is executed
- **THEN** that reviewer reads the change artifacts and fixed implementation diff but does not read the other axis's original report before producing its own report

### Requirement: Standards Review SHALL only assess implementation quality

The Standards Review SHALL assess project conventions, reuse, readability, dead code, complexity, test maintainability, and other implementation-level quality concerns. It SHALL NOT replace the pre-implementation Technical Review of architecture, concurrency, performance, database, or security design.

B1–B5 SHALL take precedence. Below those thresholds, Standards Review SHALL enforce a strict boundary between `Major` and `Minor`:
- Issues that only reflect code style or local personal preference without functional defect risk, silent-failure risk, maintenance-omission risk, or violation of an explicit project convention SHALL be classified as `Minor` (not `Major`), so they do not interrupt the workflow and are collected into the recap leftovers.
- Only issues with concrete functional/boundary defect risk, error-handling degradation, multi-place duplication likely to drift on change, test anti-patterns that hide real failures, or violation of an explicit repository convention SHALL be classified as `Major`.

#### Scenario: Standards Review finds an implementation quality issue
- **WHEN** the diff contains duplicated logic or a project convention violation
- **THEN** the Standards Review records an actionable finding with a `STD-` identifier, precise location, severity, rationale, and recommended fix

#### Scenario: Standards Review does not redesign the approved solution
- **WHEN** the implementation follows the approved design but an alternative architecture could be imagined
- **THEN** the Standards Review does not create a finding solely to propose that alternative architecture

#### Scenario: 纯风格偏好归为 Minor 不升级为 Major
- **WHEN** Standards Review 发现命名微调或局部格式风格偏好，不存在功能缺陷、异常退化、重复易漏改或违反项目明文约定
- **THEN** Standards Review 将该问题定为 `Minor` 而非 `Major`，不触发 Step 6 阻断询问

#### Scenario: 明确维护风险或项目硬约定违反定为 Major
- **WHEN** 未达到 B1–B5，Standards Review 发现同一校验逻辑在多处复制易漏改、吞异常导致错误不可定位、或违反项目明文禁用规则
- **THEN** Standards Review 将该问题定为 `Major` 并给出具体维护或故障触发场景

### Requirement: Spec Fidelity Review SHALL only assess requirement and design fidelity

The Spec Fidelity Review SHALL check the implementation against the proposal, design, specs, tasks, declared Seam, and scenarios. It SHALL identify missing requirements, uncovered scenarios, incomplete tasks, out-of-scope behavior, and deviations from recorded design decisions. The signed planning artifacts SHALL be the fixed reference of the review. The Spec Fidelity Review SHALL NOT require a planning artifact edit to close a finding. Each finding SHALL carry the action category defined by `quality-finding-root-cause`.

提案有「涉及的位置」表时，Spec Fidelity SHALL 对照固定基线的 diff 逐行核对。以下两类问题 SHALL 各按对应表行报告 `SPEC-` finding：

- 标「本次改」的位置在 diff 中没有修改。
- 标「不改」却没有写理由。省略理由与理由全为空白等同。

两类 finding 的位置 SHALL 写 `proposal.md:<对应表行号>`。行号从文件第一行开始计数。位置 SHALL NOT 指向表内引用的文件。此例外不改变其他 finding 的定位、严重级别或动作类别判据。标「不改」且有非空理由时 SHALL NOT 因缺理由报告问题。该位置在固定基线 diff 中有修改时，SHALL 仍按偏离报告，位置指向实现行。没有该表时 SHALL NOT 因缺表报告问题。

#### Scenario: A required scenario is not implemented
- **WHEN** a spec scenario has no implementation or test evidence
- **THEN** the Spec Fidelity Review records an actionable finding with a `SPEC-` identifier and marks the review blocked when the omission is a Blocker

#### Scenario: Implementation deviates from a design decision
- **WHEN** the code uses a different persistence, concurrency, or interface decision than `design.md`
- **THEN** the Spec Fidelity Review records the deviation as `fix-code` (the action corresponding to historical category B)
- **AND** the suggested fix changes the code to follow `design.md`, and the user can record risk accepted instead
- **AND** the review does not require an edit of `design.md` before approval

#### Scenario: 标「本次改」的位置没有修改
- **WHEN** `proposal.md` 第 24 行把 `dual-axis-review.md:256` 标为「本次改」，固定基线 diff 没有修改该文件
- **THEN** Spec Fidelity 记录一条 `SPEC-` finding，位置为 `proposal.md:24`，不是 `dual-axis-review.md:256`

#### Scenario: 标「不改」却没有写理由
- **WHEN** `proposal.md` 第 25 行引用 `src/query.ts:90`，建议只有「不改」
- **THEN** Spec Fidelity 记录一条 `SPEC-` finding，位置为 `proposal.md:25`，不是 `src/query.ts:90`

#### Scenario: 标「不改」的理由全为空白
- **WHEN** `proposal.md` 第 26 行和第 27 行引用同一个文件，前者只有「不改：」，后者在冒号后只写空格和制表符
- **THEN** Spec Fidelity 分别记录两条 `SPEC-` finding，位置为 `proposal.md:26` 和 `proposal.md:27`

#### Scenario: 标「不改」且有理由
- **WHEN** 建议为「不改：命令只委托 skill，规则在 skill 中维护」
- **THEN** Spec Fidelity 不因此行报告问题

#### Scenario: 标「本次改」的位置已经修改
- **WHEN** 固定基线 diff 已包含该行承诺的修改
- **THEN** Spec Fidelity 不因此行报告问题

#### Scenario: 没有「涉及的位置」表
- **WHEN** proposal 没有「涉及的位置」小节
- **THEN** Spec Fidelity 不因缺表记录 finding

#### Scenario: 普通缺失类问题仍指向需求
- **WHEN** 规格场景没有实现或测试证据，问题与位置表无关
- **THEN** 位置指向规格、设计或任务中的需求行，不改指提案表行

### Requirement: A configured Sonar scan SHALL cover the changed lines after the two axes

When the project configures Sonar (`sonar-project.properties` or `sonar.projectKey`), `SONAR_HOST_URL` and `SONAR_TOKEN` are set, and the server status is `UP`, `/opsx:quality` SHALL run SonarScanner after the summary with branch or pull-request parameters. The scan SHALL NOT write its result into the analysis of the main branch. Only the issues on the lines changed since the `Base Commit` of the review baseline SHALL be handled; the agent SHALL record them and the failed quality-gate conditions in `review/sonar.md`, and SHALL ask the user how to handle them: when there is only 1 item, ask individually via `AskUserQuestion`; when there are 2 or more items, present one consolidated recommendation table (`规则 | 严重级别 | 位置 | 推荐处理 | 预拟说明`) and collect the user's decision in one interaction (supporting accept-all-recommended or overriding specific rows), recording `<用户名>（整表确认，交互会话）` as the trace source for accepted/false-positive rows. In this case the Standards Review SHALL NOT assess copy-paste duplication, cognitive complexity, unused private code and commented-out code, and empty catch blocks. Verify SHALL report a CRITICAL issue for each recorded issue or condition that the user has not marked as a false positive or accepted with a reason.

两组 SHALL 各自按 `autopilot-decisions` 跳过已有任务和已处理项并计数，一次指初问，未决项可补问。Sonar 不扩大扫描范围，不替用户作决定。

#### Scenario: Sonar finds an issue on a changed line
- **WHEN** the scan reports an issue on a line that the change modified
- **THEN** `review/sonar.md` lists the issue
- **AND** quality asks the user how to handle the issue
- **AND** the main agent adds a task to fix it before verify only when the user answers `修复`

#### Scenario: Issue on an unchanged line
- **WHEN** the scan reports an issue on a line that the change did not modify
- **THEN** `review/sonar.md` does not list the issue
- **AND** the change does not fix it

#### Scenario: Sonar is not configured
- **WHEN** the project has no Sonar configuration
- **THEN** `/opsx:quality` does not scan
- **AND** the Standards Review assesses all its checks

#### Scenario: Sonar 命中 2 条及以上问题时整表一次确认
- **WHEN** Sonar 扫描在本次修改行上报告 3 条未解决问题
- **THEN** `/opsx:quality` 输出包含全部 3 条的推荐处理表并只询问 1 次，支持整表按推荐确认或指定例外行
- **AND** 用户确认后按每条最终决定新增修复任务或写入 `review/sonar.md` 留痕字段（来源写 `整表确认，交互会话`）

#### Scenario: Sonar 仅命中 1 条问题时保留单条询问
- **WHEN** Sonar 扫描在本次修改行上仅报告 1 条未解决问题
- **THEN** `/opsx:quality` 按原有单条 `AskUserQuestion` 询问处理方式

### Requirement: Review outputs SHALL preserve independent reports and a separate summary

The workflow SHALL store the original reports separately and MAY create a summary for status and gate decisions. The summary SHALL reference, but SHALL NOT replace, reorder, or delete the original findings.

#### Scenario: Both reports are generated
- **WHEN** the two review axes complete
- **THEN** the change directory contains `review/standards.md`, `review/spec-fidelity.md`, and `review/code-review-summary.md`

#### Scenario: One axis has an open Blocker
- **WHEN** either original report contains an unclosed Blocker
- **THEN** the summary verdict is `BLOCKED` and Archive SHALL reject the change until the Blocker is closed or explicitly handled by the existing review governance rules

### Requirement: 违反项目约定的 Minor SHALL 可以列为条件

Standards Review 的 Minor 属于下列两类之一时，SHALL 可以列为「有条件通过」的条件：仓库中没有先例的新写法（`git grep` 找不到同类写法），注释与代码不一致。列为条件时，Standards SHALL 在结论段写出该 finding ID，结论 SHALL 为「有条件通过」。quality Step 6 SHALL 询问列为条件的 Minor。其他要改代码才能修复的 Minor SHALL 仍不列为条件，SHALL 不询问。

#### Scenario: 注释与代码不一致列为条件
- **WHEN** Standards 发现类注释没有随代码更新，定为 Minor 并列为条件
- **THEN** Standards 结论为「有条件通过」，结论段写出该 finding ID
- **AND** quality Step 6 询问该条，选项为 `修复`、`risk accepted`、`误报`

#### Scenario: 其他 Minor 不列为条件
- **WHEN** Standards 只有一条变量命名的 Minor
- **THEN** 结论为「通过」，Step 6 不询问该条

### Requirement: 列为条件的 Minor SHALL 只询问，SHALL 不阻断归档

两轴的评审员把 Minor 列为「有条件通过」的条件时，SHALL 在结论段写出该 finding ID。quality Step 6 SHALL 询问两轴结论中列为条件的 Minor，选项 SHALL 按该条的根因类别准备。来自 Minor 的条件 SHALL 不视同 Blocker：用户回答之前与之后，该条件 SHALL 都不阻断归档。来自 Major 的条件没有对应任务、规划行号或处理记录时 SHALL 仍视同 Blocker。

#### Scenario: Spec Fidelity 列为条件的 Minor 在收尾时询问
- **WHEN** Spec Fidelity 发现一条场景措辞与实现不一致的 Minor，根因为 C3，结论为「有条件通过」并写出该 finding ID
- **THEN** quality Step 6 询问该条，选项为 `修复`、`risk accepted`、`误报`
- **AND** 用户选 `修复` 时，quality 提示运行 `/opsx:update` 修改措辞，不新增代码任务，不重走技术评审

#### Scenario: 用户不回答时 Minor 条件不阻断归档
- **WHEN** Spec Fidelity 列为条件的 Minor 在 Step 6 没有得到回答，两轴都没有开放的 Blocker
- **THEN** 双轴裁决为 `PASSED`，该条件不阻断 `/opsx:archive`
- **AND** 该条保持 `open`，由完成清单的「没做与遗留」列出

#### Scenario: 没有列为条件的 Minor 不询问
- **WHEN** Spec Fidelity 有一条要改代码才能修复的 Minor，结论为「通过」
- **THEN** quality Step 6 不询问该条

### Requirement: quality Step 6 SHALL batch-confirm 2 or more open findings in one recommendation table

In `/opsx:quality` Step 6, when collecting user decisions on open Blockers, Majors, and condition-listed Minors across Standards and Spec Fidelity:
- When there is exactly 1 finding to ask, `/opsx:quality` SHALL ask via a single `AskUserQuestion` using the existing card format.
- When there are 2 or more findings to ask, `/opsx:quality` SHALL NOT fire separate per-finding popups; instead, it SHALL output one consolidated recommendation table (`ID | 级别 | 动作 | 一句话说明 | 推荐处理 | 预拟理由/落点`) and ask once with batch options (`全部按推荐处理`、`只修 Blocker，其余按推荐`、`指定例外行`).
- `只修 Blocker，其余按推荐` SHALL be offered only when at least one Blocker exists and every Blocker allows direct repair. Each option SHALL respect `quality-finding-root-cause`. `autopilot-decisions` governs filtering, partial answers and follow-ups.
- Every finding's resulting decision SHALL still be written per finding ID in its axis report (`处理记录` / `Finding 台账`), citing `来源：整表确认，交互会话` for batch-confirmed decisions.

#### Scenario: 双轴共有 2 条及以上开放问题时整表一次确认
- **WHEN** `/opsx:quality` 收尾存在 1 条 Blocker 与 4 条 Major 待用户决定
- **THEN** 主会话输出一张含全部 5 条的推荐处理表，只通过 1 次交互收集整表确认或例外行改写
- **AND** 逐 ID 将决定与 `来源：整表确认，交互会话` 写入对应轴的原始报告，不逐条弹 5 次 `AskUserQuestion`

#### Scenario: 双轴仅有 1 条开放问题时保持单条询问
- **WHEN** `/opsx:quality` 收尾仅有 1 条开放 Major 待用户决定
- **THEN** 主会话使用单条 `AskUserQuestion` 按该条动作类别询问处理方式

#### Scenario: 混合动作不扩大可选范围
- **WHEN** 需改设计的 Blocker 与仅改措辞的条件 Minor 同表
- **THEN** 不提供统一修复。改变技术决策经 update 后重审受影响维度，条件 Minor 仍询问但不阻断归档，修改措辞不新增代码任务

