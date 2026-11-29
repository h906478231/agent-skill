# review-subtraction-check Specification

## Purpose
技术评审为新增机制比较删除、收窄或遇错停止的替代方案。按顺序选择写入中断的处理方式，并在每两次写入之间验证中断行为。

## Requirements

### Requirement: Review findings proposing new mechanisms SHALL include a subtraction alternative

When the「建议修复」field of a `Blocker` or `Major` finding in `review/<role>.md` requires adding a new state, persistent file, CLI subcommand, retry or recovery mechanism, or cross-module protocol, the reviewer SHALL also write a「减法替代」line in「建议修复」. The subtraction alternative SHALL pick one of three directions and state its trade-off:

1. Remove the edge capability or configuration option that creates the risk.
2. Narrow the behavior boundary (such as rejecting mixed input or keeping a single execution path).
3. Fail closed on error and return control to the user or interactive session.

This rule SHALL be defined only in `skills/openspec-technical-review/shared/finding-format.md`.

#### Scenario: Finding proposing a new recovery state file includes a subtraction alternative
- **WHEN** a concurrency reviewer writes a `Blocker` whose suggested fix adds a new persistent recovery state file
- **THEN**「建议修复」includes a「减法替代」line proposing to fail closed and return to the interactive session along with the accepted trade-off

#### Scenario: Finding that only adjusts an existing check does not require a subtraction alternative
- **WHEN** a security reviewer writes a `Major` whose suggested fix only adds a missing parameter boundary check in an existing function
- **THEN**「建议修复」does not require a「减法替代」line

### Requirement: Closing a Blocker before finalization SHALL compare new mechanisms against subtraction alternatives

Before modifying `design.md` to close a `Blocker` while `Gate-Verdict` is `BLOCKED`, when the planned fix adds a persistent file, new state, recovery state machine or cross-module mechanism, the main session SHALL use `AskUserQuestion` to compare「新增机制（写出新增对象与重审成本）」against「减法替代（删除 / 收窄 / fail-closed 与接受的代价）」. The main session SHALL write to `design.md` only after the user chooses one option.

This rule SHALL be defined in `skills/openspec-technical-review/shared/gate-policy.md` and referenced by `skills/openspec-update-change/SKILL.md`.

#### Scenario: Closing a Blocker that adds a new state file prompts subtraction comparison first
- **WHEN** a change is `BLOCKED` on a Blocker and the proposed design fix introduces a new persistent tracking file
- **THEN** before editing `design.md`, the main session presents the new-mechanism option and the subtraction alternative side by side via `AskUserQuestion`
- **AND** edits `design.md` only according to the user's choice

#### Scenario: Closing a Blocker without new mechanisms edits directly
- **WHEN** a change is `BLOCKED` on a Blocker and the fix only tightens validation inside an existing decision without adding a state, persistent file or cross-module mechanism
- **THEN** the main session applies the edit without an extra subtraction-comparison prompt

### Requirement: Interruption-window fixes SHALL prefer atomic writes or idempotent replay with fault-injection tests

When a finding concerns process interruption between two file writes or two state updates, the subtraction check in `gate-policy.md` SHALL take the first applicable approach in this order, rather than layering multi-stage recovery state machines (such as reserved IDs, recovery budgets or cursors) in design prose:

1. When the writes can be merged into one file, write one file and replace it with a temporary file in the same directory and rename. The rule SHALL state that rename keeps only a single file all-old or all-new and does not cover several files.
2. When several files must be written, use a fail-closed write order: first write a marker that makes readers stop (such as writing the summary as `BLOCKED`), then write the other files, and write the commit-point file last. The plan SHALL name the commit-point file and how readers detect a partial state.
3. When idempotent replay is selected, the plan SHALL name who triggers the replay with which command, and which hash or field of which file shows that the previous run did not finish.

The fault-injection test SHALL be recorded in the「测试 Seam 决策」section of `design.md` and SHALL interrupt once between every two writes, asserting that readers stop after the interruption or that the replay produces the same final files as one successful run.

#### Scenario: Interruption between two writes selects atomic write and fault-injection test
- **WHEN** a concurrency finding reports a crash window between writing state and updating an index file
- **THEN** the subtraction alternative merges the writes into one file with atomic replace, or proposes idempotent replay naming its trigger and detection field, with a fault-injection test in「测试 Seam 决策」, without adding a multi-stage recovery state machine

#### Scenario: Interruption between writes to two files names a commit point
- **WHEN** a finding reports a crash after the summary is written and before a dimension report is written, and the two files cannot be merged
- **THEN** the fix writes a blocking marker first and the commit-point file last, names the commit-point file and how readers detect the partial state
- **AND** the fault-injection test interrupts once between every two writes instead of only inside one rename
