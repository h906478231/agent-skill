# autopilot-decisions Specification

## Purpose
规定交互会话中质量评审如何逐项询问未闭环问题，如何按用户回复更新问题台账，以及如何为接受风险、误报和 Sonar 处理结果写入留痕字段。

## Requirements

### Requirement: Quality SHALL ask how to handle each open finding and record the answer

Skill `openspec-code-quality` SHALL do this in sessions. Before `/opsx:quality` ends, it SHALL call `AskUserQuestion` for these items:

- each Blocker and Major with `状态` `open` in the `## Finding 台账` of either axis, also when the verdict is `PASSED`;
- each Minor that either axis lists as a condition in its conclusion;
- each row of `review/sonar.md` whose `处理` is not `误报` or `接受`.

It SHALL NOT ask about a Minor that neither axis lists as a condition. A Minor condition SHALL NOT block archive before or after the user answers. For a Minor condition, it SHALL follow Step 6 of `skills/openspec-code-quality/SKILL.md` for skips, question text and handling, including the options for its root cause category. The general finding rules below SHALL NOT override that path.

It SHALL skip an item when an unchecked task in `tasks.md` names its finding ID (for a Sonar row, its rule and location). When the fix of an item changes only one line of a planning artifact and that line already has the fix, it SHALL set the ledger row to `closed` with that `file:line` and SHALL NOT ask. It SHALL also ask when `classify` reports only comment changes and no new round runs. It SHALL keep the relative order of Blocker, Major, and Sonar, put at most 4 items in one call, and write the records of one batch before it asks the next batch. Each question SHALL be at most 300 characters and SHALL contain the finding ID, the `file:line`, the problem, a drafted reason and review threshold for `risk accepted`, and a drafted reason for `误报`. The options SHALL be `修复`, `risk accepted` and `误报` for a finding, and `修复`, `误报` and `接受` for a Sonar row. When the fix changes more than one line of the planning artifacts or a Requirement of the specs, `回会话处理` SHALL replace `修复`.

For each answer it SHALL write:

- `修复` with a code fix: an unchecked task in `tasks.md` that names the finding ID and the location; the ledger row stays `open`.
- `修复` with a one-line planning fix: that line changed to the text of the question, then the STE check and the change model check; the ledger row set to `closed` with that `file:line`.
- `risk accepted` or `误报` for a finding: the record of `gate-policy.md` section 4 in the report of the axis, with the user name as `接受人` or `驳回人` and the line `> 来源：AskUserQuestion，交互会话`; the ledger row set to `risk-accepted` or `false-positive`.
- `误报` or `接受` for a Sonar row: the choice in `处理`, the reason in `说明`, and `<user name>（AskUserQuestion，交互会话）` in `决策人`. The user does not mark the issue in SonarQube, and the agent SHALL NOT call a write API of SonarQube.
- free text: the handling that the text names; when the text names none, nothing, and the item is asked again in the next batch.
- `回会话处理`: nothing for the item, quality stops after it writes the other answers of the batch and tells the user to run `/opsx:update`.

The user name SHALL be `git config user.name` of the project. After it writes the records, quality SHALL update the open Blocker counts, the open Major counts and the verdict of `review/code-review-summary.md` and run `implementation-gate.mjs review`. The agent SHALL NOT write a sign-off field (`CONTEXT.md`) from an answer.

#### Scenario: Open Major after a passed verdict is asked
- **WHEN** the verdict is `PASSED`, the Standards ledger has `STD-03` with `Major` and `open`, and no unchecked task names `STD-03`
- **THEN** quality calls `AskUserQuestion` with a question that contains `STD-03` and its `file:line`
- **AND** the options of that question are `修复`, `risk accepted` and `误报`

#### Scenario: Item with an open task is not asked
- **WHEN** the ledger has `STD-03` with `Major` and `open`, and an unchecked task in `tasks.md` names `STD-03`
- **THEN** no question of quality contains `STD-03`

#### Scenario: Five items are asked in two batches
- **WHEN** the ledgers have two open Blockers and two open Majors, and `review/sonar.md` has one row without handling
- **THEN** the first `AskUserQuestion` call has four questions about the two Blockers and the two Majors
- **AND** the records of the first answers are written before the second call, which has one question about the Sonar row

#### Scenario: Comment-only change still asks
- **WHEN** `classify` reports `other` empty and the Spec Fidelity ledger has `SPEC-02` with `Major` and `open`
- **THEN** quality prints `无需新一轮` and writes no new baseline
- **AND** quality asks about `SPEC-02`

#### Scenario: Risk accepted in a session writes the trace fields
- **WHEN** in a session the answer for `STD-03` is `risk accepted`, and `git config user.name` is `tigger`
- **THEN** `review/standards.md` has a risk accepted record for `STD-03` with `接受人：tigger` and the line `> 来源：AskUserQuestion，交互会话`
- **AND** the ledger row of `STD-03` has `状态` `risk-accepted`

#### Scenario: Code fix answer adds a task
- **WHEN** the answer for `SPEC-02` is `修复` and the fix changes code
- **THEN** `tasks.md` has a new unchecked task that names `SPEC-02`
- **AND** the ledger row of `SPEC-02` stays `open`

#### Scenario: One-line planning fix is written by quality
- **WHEN** the question for `SPEC-11` shows `tasks.md:82` with the new text `删除`, and the answer is `修复`
- **THEN** `tasks.md:82` contains `删除`, and the STE check and the change model check run
- **AND** the ledger row of `SPEC-11` has `状态` `closed` with `tasks.md:82`

#### Scenario: Fix in several planning artifacts offers return to session
- **WHEN** the fix of `SPEC-04` changes `design.md` and a Requirement of the specs
- **THEN** the options for `SPEC-04` are `回会话处理`, `risk accepted` and `误报`

#### Scenario: Sonar false positive in a session
- **WHEN** in a session the answer for a Sonar row is `误报`, and `git config user.name` of the project is `tigger`
- **THEN** the row has `处理` `误报`, a reason in `说明`, and `决策人` `tigger（AskUserQuestion，交互会话）`
- **AND** quality calls no write API of SonarQube

#### Scenario: A Minor listed as a condition is asked in either mode
- **WHEN** in a session, either axis lists an open Minor finding ID as a condition and no Step 6 skip rule applies
- **THEN** quality asks about that ID with options for its root cause category
- **AND** that Minor condition does not block archive before or after an answer

#### Scenario: A Minor not listed as a condition is not asked
- **WHEN** a Minor is open in an axis ledger but neither axis lists it as a condition in its conclusion
- **THEN** quality does not ask about it
- **AND** that Minor does not block archive
