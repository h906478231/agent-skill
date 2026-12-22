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

It SHALL skip an item when an unchecked task in `tasks.md` names its finding ID (for a Sonar row, its rule and location). When the fix of an item changes only one line of a planning artifact and that line already has the fix, it SHALL set the ledger row to `closed` with that `file:line` and SHALL NOT ask. It SHALL also ask when `classify` reports only comment changes and no new round runs.

双轴合计与 Sonar 分开计数，按 Blocker、Major、条件 Minor、Sonar 的顺序处理，先写已明确的回复再问下一组。每组 0 项不问，1 项沿用单条卡片，≥2 项 SHALL 一张推荐处理表、一次初问，不再按每次 4 项拆分。单项正文不超过 300 字，后果行另计。编号、问题、可选动作、适用的接受理由及复查阈值、误报理由按卡片规则展示，文件行号在汇总卡片中定位。双轴动作和写入入口按 `quality-finding-root-cause`，Sonar 行只选修复、误报或接受。

两组均 SHALL 只执行用户明确授权的动作。整表同意仅覆盖所展示的唯一有效推荐；明确例外覆盖该行，其余项必须另有明确的统一授权。仅点指定例外行不表示同意任何推荐。未知编号、遗漏、冲突、歧义或动作不适用时，未确定的行不写决定、任务或接受记录，保留原阻断并允许补问；未知例外可能指向的行不得默认同意。明确且无冲突的行可先处理，补问只问未决项。Sonar 按规则和位置或失败条件唯一定位，同名时列出可区分的行号。

单问的来源是 `AskUserQuestion，交互会话`，整表回复的来源是 `整表确认，交互会话`。每个决定按实际交互逐项写明决定人、日期、来源和理由，修复另记关联任务；无用户名时停止留痕，不代签。

For each answer it SHALL write:

- `修复`：代码修复或补任务在无技术评审汇总时新增带问题编号和位置的未勾选任务；有汇总时经 `/opsx:update` 写入和登记。问题仍开放。改措辞即使只有一行也由 `/opsx:update` 写入，quality 复核落点后才关闭。
- `risk accepted` or `误报` for a finding: the record of `gate-policy.md` section 4 in the report of the axis, with the user name as `接受人` or `驳回人` and the line `> 来源：<本次来源>`; the ledger row set to `risk-accepted` or `false-positive`.
- `误报` or `接受` for a Sonar row: the choice in `处理`, the reason in `说明`, and `<user name>（<本次来源>）` in `决策人`. The user does not mark the issue in SonarQube, and the agent SHALL NOT call a write API of SonarQube.
- free text: the handling that the text names; when the text names none, nothing, and the item is asked again in the next batch.
- `回会话处理`: nothing for the item, quality stops after it writes the other answers of the batch and tells the user to run `/opsx:update`.

The user name SHALL be `git config user.name` of the project. After it writes the records, quality SHALL update the open Blocker counts, the open Major counts and the verdict of `review/code-review-summary.md` and run `implementation-gate.mjs review`. The agent SHALL NOT write a sign-off field (`CONTEXT.md`) from an answer.

#### Scenario: Open Major after a passed verdict is asked
- **WHEN** the verdict is `PASSED`, the Standards ledger has `STD-03` with `Major` and `open`, and no unchecked task names `STD-03`
- **THEN** quality calls `AskUserQuestion` with a question that contains `STD-03` and links to the summary card for its location
- **AND** the options of that question are `修复`, `risk accepted` and `误报`

#### Scenario: Item with an open task is not asked
- **WHEN** the ledger has `STD-03` with `Major` and `open`, and an unchecked task in `tasks.md` names `STD-03`
- **THEN** no question of quality contains `STD-03`

#### Scenario: Five items are asked in two batches
- **WHEN** the ledgers have two open Blockers and two open Majors, and `review/sonar.md` has one row without handling
- **THEN** the first call presents one table with the two Blockers and two Majors; the separate Sonar group has one item
- **AND** the records of the first answers are written before the second call, which has one question about the Sonar row

#### Scenario: Comment-only change still asks
- **WHEN** `classify` reports `other` empty and the Spec Fidelity ledger has `SPEC-02` with `Major` and `open`
- **THEN** quality prints `无需新一轮` and writes no new baseline
- **AND** quality asks about `SPEC-02`

#### Scenario: Risk accepted in a session writes the trace fields
- **WHEN** in a single-item session the answer for `STD-03` is `risk accepted`, and `git config user.name` is `tigger`
- **THEN** `review/standards.md` has a risk accepted record for `STD-03` with `接受人：tigger` and the line `> 来源：<本次来源>`
- **AND** the ledger row of `STD-03` has `状态` `risk-accepted`

#### Scenario: Code fix answer adds a task
- **WHEN** there is no technical review summary and the answer for `SPEC-02` is `修复` and the fix changes code
- **THEN** `tasks.md` has a new unchecked task that names `SPEC-02`
- **AND** the ledger row of `SPEC-02` stays `open`

#### Scenario: One-line planning fix is written by quality
- **WHEN** `SPEC-11` 只需改一行措辞，用户选择修复
- **THEN** quality 不直接改规划；由 `/opsx:update` 写入并执行 STE 和变更模型检查，quality 复核拟改文字后以文件行号关闭

#### Scenario: Fix in several planning artifacts offers return to session
- **WHEN** `SPEC-04` 需改设计与规格
- **THEN** 按改设计类别提供接受风险、收窄范围、改变技术决策、误报；需要改规划时回会话执行 `/opsx:update`，不提供直接修复

#### Scenario: Sonar false positive in a session
- **WHEN** in a single-item session the answer for a Sonar row is `误报`, and `git config user.name` of the project is `tigger`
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

#### Scenario: 五项同组不拆分且保留每项来源
- **WHEN** 两轴共 5 项待确认，用户明确同意整表推荐
- **THEN** 一次初问后按 5 个 ID 写入决定，来源均为 `整表确认，交互会话`，不按 4 项再拆分

#### Scenario: 不完整的例外回复不得代替用户决定
- **WHEN** 三项中用户只明确第一项，或只点指定例外行
- **THEN** 分别只处理 1 项或 0 项，未答项允许补问；冲突、未知或不允许的动作不能使未决项失去原阻断
- **AND** Sonar 按相同规则处理，整表确认误报或接受时写 `<用户名>（整表确认，交互会话）`，不回写服务端

