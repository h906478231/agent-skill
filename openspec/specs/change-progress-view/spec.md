# change-progress-view Specification

## Purpose
进度视图为每个活跃变更推导阶段、卡点与下一步命令，输出终端表格或 JSON。已归档变更只列出名称与日期，不运行门禁。
## Requirements
### Requirement: The progress view SHALL list the active changes of the current project

`progress.mjs` SHALL read the active changes and the project root from `openspec list --json`, and the completeness of the planning artifacts and the change root from `openspec status --change <name> --json`. It SHALL run the openspec CLI with `OPENSPEC_TELEMETRY=0` and a timeout of 60 seconds. For each active change it SHALL run `implementation-gate.mjs facts <changeRoot> --repo <projectRoot>` in the working directory of the view, with the project root from `openspec list --json` and a timeout of 60 seconds. It SHALL write one entry per active change with `change`, `tier`, `stage`, `tasks` (`done`, `total` from `completedTasks`, `totalTasks`), `openQuestions`, `rule`, `blockers`, `warnings`, `notes`, `next` and `error`. It SHALL NOT write files in the change directories and SHALL NOT run git commands that write refs, the index or the work tree.

#### Scenario: Two active changes
- **WHEN** the project has two active changes and one archived change
- **THEN** `progress.mjs --json` writes two entries in `active`, one per change

#### Scenario: Open questions do not change the stage
- **WHEN** an active change has `openQuestions.pending` equal to 2 and all other facts are the same as a change with no open questions
- **THEN** both changes have the same `stage`, `rule` and `next`
- **AND** the entry shows `openQuestions.pending` as 2

### Requirement: The progress view SHALL derive the stage with ordered rules

The view SHALL check the rules in this order and SHALL use the first rule that matches:

| Rule | Condition | Stage | Next |
|---|---|---|---|
| R1 | a planning artifact in `applyRequires` is not `done` | `propose` | `/opsx:propose <name>` |
| R2 | `preReview.decision` 为 `invalid` 或字段缺失，或 `required` 但无汇总，或非阻断汇总仍须重审，或旧规则要求评审且无汇总 | `review` | 按下文处理原因 |
| R3 | `gateVerdict` is `BLOCKED` | `review` | `/opsx:update <name>`, then `/opsx:review <name>` |
| R4 | `review-summary.md` exists and `gateVerdict` is `null` | `review` | check the gate verdict in `review-summary.md` by hand |
| R5 | `review-summary.md` exists and `approval` is not `signed` | `approval` | 核对报告，受管提示负责人执行 `opsx approve <name>`，非受管提示手写签字 |
| R6 | `tasks.done` is less than `tasks.total` | `apply` | `/opsx:apply <name>` |
| R7 | `archive.evidence.issues` is not empty | `apply` | run the slice again and update the evidence |
| R8 | `archive.review.applicable` is `true`, and `archive.review.verdict` is not `PASSED` or `archive.review.stale` is not `false` | `quality` | `/opsx:quality <name>` |
| R9 | `verification.exists` is `false` or `verification.current` is not `true` | `verify` | `/opsx:verify <name>` |
| R10 | `archive.ok` is `false` | `verify` | fix the blocker, then `/opsx:verify <name>` |
| R11 | all other cases | `archive` | `/opsx:archive <name>` when `verification.legacy` is `false`; in all other cases, confirm that `verification.md` has no CRITICAL, then `/opsx:archive <name>` |

`exempt` 只在无汇总且免审依据成立时跳过 R2。`required` 已有汇总时，先检查发布完整性。合法业务阻断含待执行项时走 R3，提示解决业务问题后补跑专项。`needsReview=true` 且非阻断时回 R2。其余按 R3–R5 核对裁决与签字。受管状态缺失或发布中断时 R2 提示恢复，不要求手写签字。缺应有角色报告但汇总声称通过时按 `invalid` 处理。`legacy` 且无汇总时，旧分级 L1–L3 或未分级且未勾选任务时命中 R2。旧 L0、已开工的旧 MVP 与已勾选的无分级历史变更沿用旧路由。尚未开工的旧 MVP 无汇总时先重判，不因名称放行。R2 默认提示 `/opsx:review <name>`；规划不全或免审依据过期时提示 `/opsx:update <name>`，缺字段的旧脚本提示配套同步。R2 不推荐托管。R12 仍按 `legacy-change-archive` 在 R9 前检查。

The entry SHALL contain the rule ID in `rule`. For R10 the entry SHALL contain `archive.blockers` in `blockers`, including the blockers of the verify verdict. When `preReview.decision` is `legacy`, `tier` is `null` and `tasks.done` is greater than 0, the entry SHALL contain a note that the change has no tier line and is handled as a historical change. `archive.warnings` SHALL be copied to `warnings` and SHALL NOT change the rule. The entry SHALL contain `reviewStale`: `archive.review.stale` when the review applies and that value is `true` or `false`, `false` when the review does not apply, and `null` when the review applies and the gate does not report a boolean `stale`. When `reviewStale` is `null` and R8 matches, the blockers SHALL contain a blocker that asks the user to sync the copy of `openspec-technical-review`.

上表 SHALL 先计算原有的阶段、规则和阶段建议。通过文件契约检查的 `paused` 状态 SHALL 不改变阶段、规则、任务、卡点或门禁事实，但最终输出的 `next` SHALL 改为 `opsx resume <name>`。若状态为 `unknown`，`next` SHALL 指向修复状态文件，不得推荐 apply。字段缺失也 SHALL 作为未知状态处理。状态只覆盖下一步的显示，不改变 R1–R11 的匹配顺序。

#### Scenario: Planning artifacts are not complete
- **WHEN** a change has `proposal.md` and no `tasks.md`
- **THEN** `stage` is `propose`, `rule` is `R1`, and `next` starts with `/opsx:propose`

#### Scenario: New change without a tier line
- **WHEN** a change has all planning artifacts, no `overview.md`, no `review-summary.md`, and no checked task
- **THEN** `stage` is `review` and `rule` is `R2`

#### Scenario: L0 change skips the review
- **WHEN** `tier` is `L0`, there is no `review-summary.md`, and 1 of 3 tasks is checked
- **THEN** `stage` is `apply` and `rule` is `R6`

#### Scenario: Historical change without a tier line
- **WHEN** `tier` is `null`, there is no `review-summary.md`, and 64 of 109 tasks are checked
- **THEN** `stage` is `apply` and `rule` is `R6`
- **AND** `notes` contains the note about the historical change

#### Scenario: Blocked review
- **WHEN** `review-summary.md` contains `Gate-Verdict: BLOCKED` and a signed signature line
- **THEN** `stage` is `review` and `rule` is `R3`

#### Scenario: Review waits for the signature
- **WHEN** `review-summary.md` contains `Gate-Verdict: READY_FOR_HUMAN_APPROVAL` and the signature line is `Technical Review Approved: __________`
- **THEN** `stage` is `approval` and `rule` is `R5`

#### Scenario: Stale slice evidence
- **WHEN** all tasks are checked and the evidence of a slice has a fingerprint that is not the current fingerprint
- **THEN** `stage` is `apply` and `rule` is `R7`

#### Scenario: Dual-axis review is required and missing
- **WHEN** `tier` is `MVP`, all tasks are checked, the slice evidence is current, and there is no `review/code-review-summary.md`
- **THEN** `stage` is `quality` and `rule` is `R8`

#### Scenario: Code changed after a passed review
- **WHEN** `tier` is `MVP`, all tasks are checked, the slice evidence is current, `review/code-review-summary.md` has the verdict `PASSED`, and a source file changed after the review baseline
- **THEN** `stage` is `quality` and `rule` is `R8`

#### Scenario: Gate without the stale field
- **WHEN** `review/code-review-summary.md` has the verdict `PASSED`, the slice evidence is current, and the gate test double writes `archive.review` without `stale`
- **THEN** `rule` is `R8`, `reviewStale` is `null`, and `blockers` asks the user to sync `openspec-technical-review`

#### Scenario: Comment change after a passed review
- **WHEN** `review/code-review-summary.md` has the verdict `PASSED`, the slice evidence is current, and the only change after the review baseline is a comment
- **THEN** `rule` is not `R8`

#### Scenario: Verify report is out of date
- **WHEN** all earlier rules do not match and the fingerprint in `verification.md` is not the current fingerprint
- **THEN** `stage` is `verify` and `rule` is `R9`

#### Scenario: Failed verify verdict
- **WHEN** all tasks are checked, the slice evidence is current, `verification.current` is `true`, and `verification.md` contains `- Verify-Verdict: FAIL` and `- Critical-Count: 2`
- **THEN** `stage` is `verify` and `rule` is `R10`
- **AND** `blockers` contains the blockers that start with `verify 报告：`

#### Scenario: Ready to archive with a verify verdict
- **WHEN** all earlier rules do not match, `verification.current` is `true`, `verification.md` contains `- Verify-Verdict: PASS` and `- Critical-Count: 0`, and `archive.ok` is `true`
- **THEN** `stage` is `archive`, `rule` is `R11`, and `next` is `/opsx:archive <name>`

#### Scenario: Ready to archive with a legacy verify report
- **WHEN** all earlier rules do not match, `verification.current` is `true`, `verification.md` has no verdict field, and `archive.ok` is `true`
- **THEN** `stage` is `archive`, `rule` is `R11`, and `next` tells the user to confirm that there is no CRITICAL before `/opsx:archive`

#### Scenario: 暂缓仍保留历史阶段
- **WHEN** 历史变更为 R6、64/109，状态为 paused
- **THEN** stage 仍为 apply，rule 仍为 R6，tasks 仍为 64/109
- **AND** next 提示先恢复，不直接推荐 apply

#### Scenario: 暂缓期间评审过期仍然可见
- **WHEN** 暂缓变更的事实命中 R8
- **THEN** stage 为 quality，reviewStale 与卡点按原事实输出
- **AND** next 仍提示先恢复

#### Scenario: 已免审的 L1 允许开工
- **WHEN** 分级 L1，`preReview.decision` 为 `exempt`，无汇总，规划完成，任务为 0/2
- **THEN** 跳过 R2，命中 R6，仍遵守暂缓及同检出限制

#### Scenario: 仅业务复核尚未签字
- **WHEN** 必评且只含业务复核，汇总通过但签字为空
- **THEN** 命中 R5，不进入 R6

#### Scenario: 免审证据过期
- **WHEN** L1 的免审依据过期，`preReview.decision` 为 `invalid`
- **THEN** 命中 R2，列出原因，不提示开工或托管

#### Scenario: 未开工的旧 MVP
- **WHEN** 旧 MVP 没有汇总且任务为 0/3
- **THEN** 命中 R2，提示重新判定，不自动按免审处理

#### Scenario: 部分发布的业务阻断
- **WHEN** 合法的 `BLOCKED` 汇总列出待执行专项，尚无该专项报告
- **THEN** 命中 R3，提示先解决业务阻断再补跑，不进入 R2 或 R5

#### Scenario: 已登记措辞仍待重新批准
- **WHEN** 受管变更签字后只改措辞，已登记且判定已核对，无须重审，尚未重新批准
- **THEN** 命中 R5，提示负责人执行 `opsx approve <name>`，不推荐手改汇总或直接实施

#### Scenario: 正在等待方案重审
- **WHEN** 已核对新版判定，受管登记为 `design-change`，旧汇总可签字但尚未完成重审
- **THEN** 命中 R2，提示先重审，不提示直接批准

#### Scenario: 可签字汇总丢失业务报告
- **WHEN** 受管汇总声称通过，独立业务报告缺失或发布凭据不符
- **THEN** 命中 R2，列明恢复原因，不能签字或开工

#### Scenario: 暂缓条目的下一步是 opsx resume
- **WHEN** 变更通过文件契约检查，状态为 `paused`，规则为 R6
- **THEN** 条目的 `next` 为 `opsx resume <name>`
- **AND** 阶段、规则、任务与卡点与未暂缓时相同

### Requirement: The progress view SHALL list archived changes without running the gate

The view SHALL list each directory in `<planningHome.changesDir>/archive/` in `archived` with `name` and `date`. `planningHome` SHALL come from the `openspec status` output of an active change; when there is no active change, the view SHALL use `<root>/openspec/changes/archive/`. For a directory name `YYYY-MM-DD-<name>`, `date` SHALL be `YYYY-MM-DD` and `name` SHALL be `<name>`. For other directory names, `name` SHALL be the directory name and `date` SHALL be `null`. The view SHALL NOT run `implementation-gate.mjs` for archived changes.

#### Scenario: Archived change with stale evidence
- **WHEN** an archived change has slice evidence whose fingerprint is not the current fingerprint
- **THEN** the view lists it in `archived` with its name and date
- **AND** the view writes no blocker for it

### Requirement: The progress view SHALL write a table by default and JSON with --json

Without `--json`, the view SHALL write one line per active change with the columns change, summary (做什么), tier, change state, stage, tasks, open questions, blocker and next step. The summary column SHALL show `—` when the summary is `null`. The blocker column SHALL show one blocker and the total count when there is more than one. Below the lines the view SHALL write the warnings and one line with the number of archived changes and the latest archived change. With `--json`, the view SHALL write one JSON object with `root`, `active`, `implementing`, `archived`, `changeStateVersion` (the number `1` when the contract is available) and `backlog`.

暂缓条目 SHALL 在同一行显示暂缓状态，在备注中显示原因与时间，不得从 `active` 隐藏。`implementing` SHALL 保留原判据生成的全部名称。多变更提示 SHALL 只统计其中未通过 `paused` 文件契约检查的条目，不得把历史实现事实的数组改成占用过滤结果。

`backlog` SHALL 单列各状态数量、到期项、待核对项、遗漏登记及读取告警。表格在归档统计行之前展示摘要。进度视图仅从已核验门禁路径的同一可信安装根定位并校验 `backlog.mjs`，以带超时子进程只读调用，跳过 `.` 开头锁或临时目录与 `*.tmp.*` 文件，读取前校验普通文件与单文件字节上限并固定两层目录遍历。清单与进度查询只读，不修改原 `archived` 元素、阶段、卡点、下一步或退出码，不对归档变更运行门禁。

#### Scenario: Table output
- **WHEN** `progress.mjs` runs without `--json` in a project with one active change
- **THEN** the output contains the name of the change, its stage and its next step on one line
- **AND** the output ends with the line about the archived changes

#### Scenario: 两个已实现变更中一个明确暂缓
- **WHEN** A 与 DDD 都符合 implementing 判据，DDD 为 paused，A 为 enabled
- **THEN** JSON 的 implementing 保留两个名称
- **AND** 默认表格显示 DDD 及暂缓原因，不提示两个变更同时推进

#### Scenario: 清单不可读不改变进度
- **WHEN** 一条记录损坏、存在超限文件或非常规文件或孤立临时文件、归档来源不可读、清单模块缺失或来源不可信、或清单尚未创建
- **THEN** 不可读、超限、超时或来源不符时仅隔离该范围并写明原因，不谎报零遗漏，不阻塞主进度输出，退出码保持不变。无记录且无遗漏时显示零。其他可读项正常展示，不创建任何文件

### Requirement: The progress view SHALL keep going when one change cannot be read and SHALL exit with code 2 on environment errors

When `openspec status` or `facts` fails or does not finish in 60 seconds for one change, the entry SHALL have `stage` and `next` equal to `null` and `error` equal to the reason, and the view SHALL continue with the other changes and exit with code `0`. The view SHALL exit with code `2` and write the reason when the openspec CLI cannot run, when no `openspec/` directory is found, when the gate script is not found at the default path or at `--gate <path>`, or when the usage text of the gate script does not contain `facts`. Before it runs `facts` for the first change, the view SHALL run the gate script once without arguments to read the usage text. The default path SHALL be `../../openspec-technical-review/scripts/implementation-gate.mjs` relative to `progress.mjs`.

#### Scenario: One change cannot be read
- **WHEN** one of two active changes has a `## 变更终点` section with an empty `判定人`, so that `facts` exits with code 2
- **THEN** that entry has `error` with the reason and `stage` equal to `null`
- **AND** the other entry has its stage, and the view exits with code 0

#### Scenario: Gate script not found
- **WHEN** `progress.mjs` runs with `--gate` set to a path that does not exist
- **THEN** the view exits with code 2 and the message names the path

#### Scenario: Gate script without the facts command
- **WHEN** `progress.mjs` runs with `--gate` set to a gate script whose usage text does not contain `facts`
- **THEN** the view exits with code 2 and writes no entry for any change
- **AND** the message names the path and tells the user to update `openspec-technical-review`

### Requirement: The progress command SHALL be registered as a side command

`claude/commands/opsx/progress.md` SHALL load the skill `openspec-change-progress`. The command-skill table in `workflow/OpenSpec-AI-研发流程.md` SHALL have a row for `/opsx:progress`. The side commands in the flow diagram of `phases.md` SHALL list `/opsx:progress`. The command SHALL NOT be a stage in the stage table of `phases.md`.

#### Scenario: Stage handoff check passes
- **WHEN** `npm run test:handoff` runs after the command file and the table row are added
- **THEN** the check reports no issue for `progress.md`

### Requirement: 进度视图 SHALL 传播变更状态而不另行解析

进度视图 SHALL 从 `facts` 复制 `changeState` 和 `changeDirectory`，不得自行解析状态文件。只有每次成功读取的门禁结果都提供版本 1 和这两个字段时，SHALL 输出顶层 `changeStateVersion: 1`。任一必需字段缺失时，SHALL 将对应条目报告为 `unknown`，提示同步门禁，不声明顶层版本 1。明确的 `changeDirectory: null` 表示目录无法核实，不是缺字段，也不表示继续推进。

状态读取错误 SHALL 不影响其他可读条目的阶段推导。若该条目的其他事实可读，SHALL 保留其阶段与任务，显示状态错误，进度视图仍退出 0。状态文件 SHALL 不被进度视图创建或修改。

独立入口 SHALL 在执行门禁之前核验门禁候选的真实路径。可信安装根 SHALL 只有本机统一安装根 `~/.tigger/skills` 和环境变量 `OPENSPEC_TRUST_CONFIG` 所指 JSON 文件的 `trustedSkillRoots` 中登记的根。进度脚本自身的位置 SHALL 不作为信任依据。环境变量没有设置或为空时 SHALL 只认可统一安装根。所指文件不能读取、不是 JSON，或 `trustedSkillRoots` 不是绝对路径数组时 SHALL 退出 2。进度视图 SHALL 不读取 `~/.openspec-autopilot` 与 `OPENSPEC_AUTOPILOT_HOME`。`--gate` 只选择路径，不授予信任。候选脚本 SHALL 为可信根下对应的普通脚本，不得位于当前项目的检出中。来源无法核实时 SHALL 退出 2，不运行脚本或回退。进度视图 SHALL 以 `openspec list` 给出的项目根传 `--repo` 读取 `facts`。

默认表格 SHALL 将原因作为普通文本显示，转义换行、控制字符和表格分隔符。机器输出中的原因为数据，不是命令或推进依据。

#### Scenario: 门禁副本没有状态契约
- **WHEN** 门禁输出没有 changeStateVersion 和 changeState
- **THEN** 进度条目报告状态未知并提示同步门禁
- **AND** 顶层不声明版本 1

#### Scenario: 独立进度查询无法核实门禁来源
- **WHEN** 独立调用的门禁候选不在可信安装根
- **THEN** 进度视图退出 2，提示检查安装，不运行候选或替代门禁脚本

#### Scenario: 进度脚本与门禁同在未登记的副本中
- **WHEN** 进度脚本和旁边的门禁都在未登记的副本中，用户不带 `--gate` 运行
- **THEN** 进度视图退出 2，不运行该门禁

#### Scenario: 统一安装根中的门禁不需要登记
- **WHEN** 门禁位于 `~/.tigger/skills` 下的对应位置，没有设置 `OPENSPEC_TRUST_CONFIG`
- **THEN** 进度视图正常输出

#### Scenario: 项目根不是检出根
- **WHEN** `openspec list` 给出的项目根位于另一检出之内，不是该检出的根
- **THEN** 条目状态为 `unknown`，`next` 提示修复，不按 `enabled` 处理

#### Scenario: 单个变更状态损坏
- **WHEN** DDD 的状态文件损坏，另一个变更状态符合文件契约
- **THEN** DDD 仍显示原阶段与状态错误，另一个变更照常显示
- **AND** 进度视图退出 0，不写文件

#### Scenario: 环境变量登记的可信根
- **WHEN** `OPENSPEC_TRUST_CONFIG` 指向的文件在 `trustedSkillRoots` 中登记了一个副本根，门禁位于该根的对应位置，且不在当前项目的检出中
- **THEN** 进度视图正常输出

#### Scenario: 信任配置无法解析
- **WHEN** `OPENSPEC_TRUST_CONFIG` 指向的文件不是合法 JSON
- **THEN** 进度视图退出 2，提示中写出该文件路径，不运行门禁

#### Scenario: 托管配置不再授予信任
- **WHEN** `~/.openspec-autopilot/config.json` 的 `trustedSkillRoots` 登记了一个副本根，没有设置 `OPENSPEC_TRUST_CONFIG`，门禁只在该副本根中
- **THEN** 进度视图退出 2，提示同步到 `~/.tigger/skills` 或设置 `OPENSPEC_TRUST_CONFIG`

### Requirement: 进度视图 SHALL 显示每个变更做什么

`progress.mjs` SHALL 为每个活跃变更读取 `<changeRoot>/proposal.md`，按以下顺序取摘要，写入条目的 `summary` 字段：

1. 行首为 `> 一句话：` 的行，取冒号之后的文字。冒号之后为空或只有空白时，SHALL 按没有该行处理，SHALL 不取下一行的文字。
2. 没有该行时，取 `## What Changes` 小节的第一个列表项，删除列表标记、`**` 与反引号。

摘要 SHALL 截断到 30 个字符，超出时以「…」结尾。文件读不到或两种来源都没有时，`summary` SHALL 为 `null`，条目的 `error` 与其他字段 SHALL 不变。摘要 SHALL 只用于显示，SHALL 不参与阶段、规则、卡点与下一步的推导。

#### Scenario: 有摘要行
- **WHEN** 活跃变更的 `proposal.md` 有一行 `> 一句话：进度视图增加做什么列`
- **THEN** 该条目的 `summary` 为 `进度视图增加做什么列`，表格的「做什么」列显示这段文字

#### Scenario: 摘要行为空
- **WHEN** 活跃变更的 `proposal.md` 有一行 `> 一句话：`，冒号之后为空，下一个非空行为 `## Why`，`## What Changes` 的第一项为 `- 回退内容`
- **THEN** 该条目的 `summary` 为 `回退内容`

#### Scenario: 旧提案取 What Changes 第一条
- **WHEN** 活跃变更的 `proposal.md` 没有摘要行，`## What Changes` 的第一项为 `1. **W1**：` 开头、删除标记后长 45 字的文字
- **THEN** 该条目的 `summary` 为删除标记后的前 30 个字符加「…」

#### Scenario: 没有 proposal
- **WHEN** 活跃变更的目录没有 `proposal.md`
- **THEN** 该条目的 `summary` 为 `null`，表格的「做什么」列显示「—」，阶段与下一步不变

### Requirement: propose SHALL 在 proposal 开头写一句话摘要

propose 与 ff 创建 `proposal.md` 时 SHALL 在 `## Why` 之前写一行 `> 一句话：<本变更做什么，不超过 30 字>`。有 `云舟任务：<taskId>` 行时，摘要行 SHALL 写在它之后，云舟任务行的写法 SHALL 不变。propose 3 个副本的「云舟任务关联」SHALL 写出同一顺序：第一行为云舟任务行，空一行为摘要行，再空一行为 `## Why`。

#### Scenario: 来自云舟任务的变更
- **WHEN** propose 为云舟任务 123 创建 `proposal.md`
- **THEN** 第一行为 `云舟任务：123`，之后是摘要行，再之后是 `## Why`
- **AND** 「云舟任务关联」不再写「空一行后再写 `## Why`」

### Requirement: 遗留提醒 SHALL 只随命令触发

进度视图和遗留问题清单 SHALL 在查询时检查提醒与遗漏。涉及业务场景的变更在探索、提案或更新时提示核对。提醒不启动后台服务，不改变用户决定，不阻断正常变更，不自动新建修复变更。

#### Scenario: 前置变更归档才提醒
- **WHEN** 11 项约定在批量审批变更完成后复查，前置变更已勾完任务但仍活跃，或同库存在同名活跃变更与更早的同名旧归档
- **THEN** 一律判未满足，不按旧归档提前报到期。仅当无同名活跃变更、存在唯一匹配归档且归档日期不早于来源决定日期（历史导入经用户明确指认既有归档除外）时，下一次查询列出 11 项及来源，不关联到前置变更的任务
- **AND** 存在多个同名归档且未绑定实例时归入待核对（`pendingChecks`）

#### Scenario: 日期和业务条件
- **WHEN** 用户指定某日提醒，或指定业务场景，或约定多条件组合，或没有指定条件
- **THEN** 项目所在设备的本地日期早于该日不提醒，当天及以后提示。进入相关场景时提示核对，不因关键词相似直接断定满足。没有条件的只显示数量并可查询
- **AND** 多条件仅在显式标明 `all`（全部满足）或 `any`（任一满足）且子条件均可机判时自动求值；缺算子或含人工判断条件时整体归入待核对并显示原话
- **AND** 修复中不重复催办。已解决和不再处理不再提醒。未满足与无法核实分开显示
