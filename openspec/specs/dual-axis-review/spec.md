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

#### Scenario: Standards Review finds an implementation quality issue
- **WHEN** the diff contains duplicated logic or a project convention violation
- **THEN** the Standards Review records an actionable finding with a `STD-` identifier, precise location, severity, rationale, and recommended fix

#### Scenario: Standards Review does not redesign the approved solution
- **WHEN** the implementation follows the approved design but an alternative architecture could be imagined
- **THEN** the Standards Review does not create a finding solely to propose that alternative architecture

### Requirement: Spec Fidelity Review SHALL only assess requirement and design fidelity

The Spec Fidelity Review SHALL check the implementation against the proposal, design, specs, tasks, declared Seam, and scenarios. It SHALL identify missing requirements, uncovered scenarios, incomplete tasks, out-of-scope behavior, deviations from recorded design decisions, and locations that the proposal's 「涉及的位置」 table marks 「本次改」 but the diff does not change. When the table exists, the Spec Fidelity Review SHALL also report a location marked 「不改」 without a reason. For both table findings, the location field SHALL point to the corresponding table row in `proposal.md`. The location rules for other findings SHALL remain unchanged. When the proposal has no such table, the review SHALL NOT report its absence. The signed planning artifacts SHALL be the fixed reference of the review. The Spec Fidelity Review SHALL NOT require a planning artifact edit to close a finding. Each finding SHALL carry a root-cause category as defined by the capability `quality-finding-root-cause`.

#### Scenario: A required scenario is not implemented
- **WHEN** a spec scenario has no implementation or test evidence
- **THEN** the Spec Fidelity Review records an actionable finding with a `SPEC-` identifier and marks the review blocked when the omission is a Blocker

#### Scenario: Implementation deviates from a design decision
- **WHEN** the code uses a different persistence, concurrency, or interface decision than `design.md`
- **THEN** the Spec Fidelity Review records the deviation with the root-cause category B
- **AND** the suggested fix changes the code to follow `design.md`, and the user can record risk accepted instead
- **AND** the review does not require an edit of `design.md` before approval

#### Scenario: 标「本次改」的位置没有修改
- **WHEN** proposal 的「涉及的位置」表把 `dual-axis-review.md:256` 标为「本次改」，固定基线 diff 没有修改该文件
- **THEN** Spec Fidelity 记录一条 `SPEC-` finding，位置指向 `proposal.md` 中的这一表行

#### Scenario: 标「不改」的位置没有理由
- **WHEN** proposal 的「涉及的位置」表中某行标「不改」且没有理由
- **THEN** Spec Fidelity 记录一条 `SPEC-` finding，位置指向 `proposal.md` 中的这一表行
- **AND** 沿用现行的严重级别和根因类别判据

#### Scenario: 标「不改」的位置有理由
- **WHEN** proposal 的「涉及的位置」表中某行标「不改」且写了理由
- **THEN** Spec Fidelity 不因该行标「不改」记录 finding

#### Scenario: 没有「涉及的位置」表
- **WHEN** proposal 没有「涉及的位置」小节
- **THEN** Spec Fidelity 不因缺表记录 finding

### Requirement: A configured Sonar scan SHALL cover the changed lines after the two axes

When the project configures Sonar (`sonar-project.properties` or `sonar.projectKey`), `SONAR_HOST_URL` and `SONAR_TOKEN` are set, and the server status is `UP`, `/opsx:quality` SHALL run SonarScanner after the summary with branch or pull-request parameters. The scan SHALL NOT write its result into the analysis of the main branch. Only the issues on the lines changed since the `Base Commit` of the review baseline SHALL be handled; the agent SHALL record them and the failed quality-gate conditions in `review/sonar.md`, and SHALL ask the user how to handle each of them (spec `autopilot-decisions`). In this case the Standards Review SHALL NOT assess copy-paste duplication, cognitive complexity, unused private code and commented-out code, and empty catch blocks. Verify SHALL report a CRITICAL issue for each recorded issue or condition that the user has not marked as a false positive or accepted with a reason.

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
