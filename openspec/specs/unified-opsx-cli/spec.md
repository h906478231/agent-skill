# unified-opsx-cli Specification

## Purpose
定义跨 agent 统一的 `opsx` CLI 入口、`.opsx/state.json` 受管状态结构、终端 `TTY` 防代签批准、切片自动跑测取证与生命周期收口规则。
## Requirements
### Requirement: opsx CLI SHALL reside under skills and expose unified subcommands

`skills/openspec-technical-review/scripts/opsx.mjs` SHALL provide a zero-dependency Node.js CLI wrapping `openspec` and internal gate scripts with subcommands `init`, `status`, `check-plan`, `approve`, `slice-done`, `finish`, `cleanup`, `ci-check`, `pause` and `resume`. `pause` and `resume` SHALL follow spec `change-pause`. It SHALL validate `<change>` and `<sliceId>` against `/^[A-Za-z0-9][A-Za-z0-9._-]*$/` with real-directory confinement under `openspec/changes/`, validate `--task` against `/^[A-Za-z0-9._-]+$/`, invoke `openspec` and internal scripts via `execFileSync` argument arrays without `shell: true`, enforce non-symlink regular file and 64 KiB maximum size on `.opsx/state.json`, write `opsx_managed: true` into `.openspec.yaml` on `init`, and register `/^\.opsx\/state\.json$/` in `implementation-gate.mjs` `ARTIFACT_ALLOWLIST`. It SHALL exit with code 0 on success, code 1 on gate blocks, and code 2 on argument or environment errors.

新判定的 `check-plan` SHALL 保留必选区块、STE 和变更模型检查。没有 `--pre-review` 时只读核对已有判定，不得从设计中的 MVP 字样、信号缺失或旧等级推断免审。缺判定、冲突或过期时返回 1，说明原因，不推荐直接实施。历史记录按兼容规则读取。

主会话核实影响后，`opsx check-plan <change> --pre-review` SHALL 从标准输入读取 JSON：`line` 是唯一完整候选行，`previous` 是只读判定返回的原记录摘要，首次无记录时显式传 `null`。

命令核对规则版本、L 等级、方案、评审决定、业务角色、专项、信号、判定人、日期、依据及 `planningVersion`。校验通过时输出等级、方案、判定与下一步，必评未评时指向评审。命令不替代准入。

写前 SHALL 固定规划、原记录、汇总与受管状态，在单层 `.review-write.lock` 内复查并预检状态大小。先只替换 `overview.md` 分级行，再以原子替换状态作为受管提交点。`state.tier` 为 L0–L3，`state.preReview` 保存规则版本、`planningHash` 与不含行尾换行的分级行 SHA-256。非受管变更不创建状态。重新分级时，不得修改已评审输入、登记、批准或批准历史。

#### Scenario: Initialize change with enhanced scaffold
- **WHEN** an agent runs `opsx init demo-change --task 97425`
- **THEN** `opsx` creates `openspec/changes/demo-change/` with `.openspec.yaml` containing `opsx_managed: true`, `proposal.md` containing `云舟任务：97425`, the summary line placeholder and the first-principles section, plus `.opsx/state.json`

#### Scenario: Invalid identifiers or symlinked state.json are rejected
- **WHEN** a caller supplies `<change>` or `<sliceId>` containing path traversal characters, a multi-line `--task`, or a symlinked or oversized (> 64 KiB) `.opsx/state.json`
- **THEN** `opsx` exits with code 2 without modifying files outside the active change directory

#### Scenario: Check plan runs all planning checks in one call
- **WHEN** 主会话为已核实的局部筛选修复提交 `opsx check-plan demo-change --pre-review`，候选为 L1、MVP、明确免审，受管状态与规划版本匹配
- **THEN** 执行必选区块、STE 和变更模型检查，通过后写分级行，状态记录 L1 与判定摘要，返回 0
- **AND** 实现后仍须双轴评审

#### Scenario: 只有方案名称没有判定
- **WHEN** 新版受管变更设计含 MVP 且没有升级信号，但没有提交判定，直接运行 `check-plan`
- **THEN** 返回 1，不修改文件，不推荐实施

#### Scenario: 首次提交后只读复用
- **WHEN** 受管变更已提交 L2 判定，只需业务复核，任务只改勾选，无评审汇总
- **THEN** 无候选的检查返回 0 并提示评审，不改写分级行或状态

#### Scenario: 版本变化或提交中断
- **WHEN** 取得锁时原判定摘要或规划已变，或上次写行后状态提交中断
- **THEN** 旧输入不能继续提交，未配对的行不能放行。恢复原行或核实当前输入并显式重提后再检查

#### Scenario: 非受管变更提交明确判定
- **WHEN** 无受管标记和状态，提交与当前规划相符的新版必评行
- **THEN** 只写分级行，保留总览其余正文，不创建 `.opsx/state.json`

#### Scenario: Pause and resume are opsx subcommands
- **WHEN** a caller runs `opsx pause demo-change --reason "等待接口方确认"` and then `opsx resume demo-change`
- **THEN** the first command writes `paused` with that reason into `openspec/changes/demo-change/change-state.json`, and the second writes `enabled`
- **AND** neither command runs a script under `openspec-autopilot`

### Requirement: opsx approve SHALL prevent non-interactive agent forgery

`opsx approve <change>` SHALL support only interactive terminal TTY approval in MVP (remote Feishu approval is deferred out of scope). Before acquiring `.review-write.lock`, it SHALL run `review-write.mjs plan-check <changeRoot> --pre-sign` (checking `Gate-Verdict === "READY_FOR_HUMAN_APPROVAL"`, all conditions resolved, no pending withdrawals, and planning matching the reviewed input or a fully registered and verified non-design revision while skipping the post-sign `signed` check), verify that `process.stdin.isTTY` and `process.stdout.isTTY` are both true, capture the planning snapshot (`planningHashes` and `taskContentHash`), and prompt the user on `/dev/tty` for a random 4-digit confirmation code without holding `.review-write.lock`. Upon code match, it SHALL acquire `.review-write.lock`, re-run `plan-check --pre-sign` and CAS-verify the planning snapshot against the displayed snapshot, and atomically update `Technical Review Approved:` in `review-summary.md` first and `.opsx/state.json` (`approval` with approver, timestamp, `method: "tty"`, `planningHashes`, and `taskContentHash`) last as the commit point.

受管新判定 SHALL 在终端确认前与锁内复查时均核对判定摘要、发布记录、应审报告和重审状态。每项应审结论都须可核对，且裁决须允许签字。免审不生成批准。签字后改规划正文须先用 `diff-check` 登记。须重审的版本先重审。批准新版本时将旧批准写入不可改写的 `approvalHistory`，不得由重新分级刷新旧批准。

核对登记时 SHALL 区分原始评审输入与当前规划。非方案修改须能从原输入逐项追溯到当前版本，且应审范围和结论不变。此时保留原发布摘要，按已核对的登记判断是否可重新批准。当 `review-summary.md` 存在且 `overview.md` 分级行与原评审输入版本（或经连续非方案登记覆盖的锚点版本）一致，且从评审基线序号到当前规划版本之间的全部 `state.planningUpdates` 记录连续闭合、无 `requiresReReview`、档位均属于 `condition-landing`、`wording` 或 `scope-narrowing` 时，`preReview` SHALL 认定当前编码前判定仍成立，SHALL NOT 因分级行仍保留原评审 `planningHash` 而返回「规划版本已过期，请重新核对依据」，亦不要求改写 `overview.md` 或重新提交 `opsx check-plan --pre-review`。

当受管变更的当前规划与最新终端 `state.approval` 之间的全部差异仅限 `tasks.md`，且 `state.planningUpdates` 从最新已批准版本到当前 `planningHash` 之间全部由连续闭合的 `status: "auto-verified"` 纯 `fix-code` 具名修复记录覆盖、不存在任何 `pending-approval` 或 `requiresReReview` 记录时，`review-write.mjs verify-approval` 与 `plan-check` SHALL 放行实施与归档准入，不要求负责人重跑终端 `opsx approve`。一旦存在任意 `pending-approval` 登记、未登记修改、登记序号断链或 `design-change`，`verify-approval` 与 `plan-check` SHALL 继续阻断实施；合法待批准时签字前核对返回 `NEED_CONFIRM`，只允许交给负责人批准。仅删除至零角色时，若登记及原报告证明剩余行为和结论未变，SHALL 保留原应审范围及汇总作为签字依据，不派空角色、不按免审放行；受管变更须重新批准。

所有例外 SHALL 满足 `opsx-artifact-rendering` 的完整登记与核验要求和 `approval-line-reading` 的共同批准检查；不能以登记代替首签、覆盖未处理条件或跳过重审。

#### Scenario: Non-TTY shell invocation by agent is rejected
- **WHEN** an agent invokes `opsx approve demo-change` from a non-TTY subprocess
- **THEN** `opsx` exits with code 1 without modifying `.opsx/state.json` or `review-summary.md`, and prints instructions for the human to run `opsx approve demo-change` in an interactive terminal

#### Scenario: Interactive terminal approval binds planning hashes
- **WHEN** a human runs `opsx approve demo-change` in an interactive TTY and enters the displayed 4-digit code while planning matches the reviewed input
- **THEN** `opsx` verifies the snapshot under `.review-write.lock`, writes `review-summary.md` then `.opsx/state.json` with current `planningHashes` and `taskContentHash`, and exits with code 0

#### Scenario: Unreviewed planning edit or pending withdrawal blocks approval
- **WHEN** unregistered planning changes differ from the reviewed version in `review-summary.md` (or a pending withdrawal exists, or planning changes while waiting for TTY input) and `opsx approve demo-change` runs
- **THEN** `opsx` exits with code 1 without modifying `review-summary.md` or `.opsx/state.json`

#### Scenario: Interrupted two-file approval write fails closed and recovers on retry
- **WHEN** `opsx approve demo-change` terminates after updating `review-summary.md` and before committing `.opsx/state.json`
- **THEN** admission and hooks fail closed with code 1 because `state.approval` is still empty, and re-running `opsx approve demo-change` idempotently completes both files

#### Scenario: Direct Markdown signature edit without matching state record is blocked
- **WHEN** `.opsx/state.json` exists with no valid approval record for the current planning hashes, and an agent edits `review-summary.md` directly to fill `Technical Review Approved:`
- **THEN** admission and `ci-check` reject the change with code 1

#### Scenario: 终端确认期间只改变评审范围
- **WHEN** 规划正文不变，但显示确认信息后判定或发布版本发生变化
- **THEN** 锁内拒绝本次批准，不修改签字或批准记录

#### Scenario: 登记与重新批准分开
- **WHEN** 已批准版本只改措辞且登记核对通过，判定重新核对后仍与原评审范围一致
- **THEN** 不重跑评审，旧批准无效，负责人在真实终端批准后，保留原批准历史，绑定新规划版本

#### Scenario: 收窄后没有新的审查对象
- **WHEN** 原业务报告与可签字汇总齐全，登记证明只删除计费变化，剩余筛选修复仍受原结论覆盖，剩余条件已核对
- **THEN** 保留原汇总和签字要求，不重新派人。受管变更在负责人重新批准前不得开工
- **AND** 无法证明仅删除、报告缺失、存在未处理阻断或条件时继续停止

#### Scenario: 纯 fix-code 批量登记后无需重跑分级或终端批准即可放行 apply
- **WHEN** 已批准的受管变更通过 `opsx diff-check demo-change --tier condition-landing --batch` 写入 `status: "auto-verified"` 的纯 `fix-code` 批量记录，`overview.md` 分级行仍保留原评审 `planningHash`
- **THEN** `preReview` 保持判定成立，`plan-check` 返回 `PASS`，`verify-approval` 与 `admit` 放行实施，无需重跑 `opsx check-plan --pre-review` 或终端 `opsx approve`

#### Scenario: 含 add-task 的批量登记无需重跑分级且一次终端批准完成
- **WHEN** 已批准的受管变更通过 `opsx diff-check demo-change --tier condition-landing --batch` 写入含 `add-task` 的 `status: "pending-approval"` 批量记录，`overview.md` 分级行仍保留原评审 `planningHash`
- **THEN** `preReview` 保持判定成立且 `plan-check --pre-sign` 不报「规划版本已过期」，返回 `NEED_CONFIRM` 列出该批量登记
- **AND** 负责人在真实终端运行 1 次 `opsx approve demo-change` 输入 4 位确认码后，记录转为 `approved`，旧批准归档至 `approvalHistory`，`verify-approval` 放行

#### Scenario: 登记后再次未登记修改规划仍阻断批准与实施
- **WHEN** 非方案登记（含 `auto-verified` 或 `pending-approval`）后 `tasks.md` 或 `design.md` 再次发生未登记修改，使当前 `planningHash` 不等于最新登记记录的 `version`
- **THEN** `preReview`、`plan-check --pre-sign` 与 `verify-approval` 均拒绝放行并提示先登记或重新核对依据

#### Scenario: 存在方案变更登记时仍要求重判与重审
- **WHEN** 评审基线之后的 `state.planningUpdates` 包含 `design-change`（`requiresReReview: true`）
- **THEN** `preReview` 不沿用旧分级锚点，`plan-check --pre-sign` 与 `opsx approve` 返回退出码 1 并提示按当前规划重走受影响维度

#### Scenario: 非方案登记与批准前后锚点 previous 保持稳定
- **WHEN** 变更仅增加非方案登记（`auto-verified` 或经 1 次 `opsx approve` 批准），未改写 `overview.md` 分级行
- **THEN** `decision.previous` 与 `review-summary.md` 中的评审锚点 `scope.previous` 保持一致，`approval.previous` 与当前判定匹配

### Requirement: opsx slice-done SHALL execute tests and write fresh evidence atomically

`opsx slice-done <change> <sliceId> --cmd "<testCmd>"` SHALL compute `preFingerprint` before executing `<testCmd>` without holding `.review-write.lock`, execute `<testCmd>` and require exit code 0, recompute `postFingerprint` and exit with code 1 if `preFingerprint !== postFingerprint`, and upon match acquire `.review-write.lock` to atomically write `evidence/slice-<sliceId>.md` (recording the verbatim test command, exit code and fingerprint), `.opsx/state.json`, and uncompleted `- [ ]` items in that slice of `tasks.md` in strict order.

#### Scenario: Failing test command blocks slice completion
- **WHEN** `opsx slice-done demo-change 01 --cmd "node --test failing.mjs"` runs and the test exits with non-zero code
- **THEN** `opsx` exits with code 1, does not check off `tasks.md`, and does not mark the slice passed

#### Scenario: Passing test command records fingerprint and checks tasks
- **WHEN** `opsx slice-done demo-change 01 --cmd "node --test passing.mjs"` runs and exits with code 0 while the working tree fingerprint stays unchanged
- **THEN** `opsx` acquires `.review-write.lock`, writes `evidence/slice-01.md` with verbatim command, exit code `0` and fingerprint, updates `.opsx/state.json`, checks off Slice 01 tasks in `tasks.md`, and exits with code 0

#### Scenario: Mid-run workspace modification rejects slice completion
- **WHEN** implementation files change between `preFingerprint` and `postFingerprint` while `<testCmd>` is executing
- **THEN** `opsx` exits with code 1 without writing evidence or checking off `tasks.md`

### Requirement: opsx finish, cleanup and ci-check SHALL close the change lifecycle

`opsx finish <change>` SHALL verify implementation gates and `verification.md`, read `specs_mode` from `<planningHome>/openspec/config.yaml` (defaulting to `tracked`): when `specs_mode` is `local` (or `tracked` with no delta specs under `specs/`), it SHALL invoke `review-write.mjs archive` with `sync: { choice: "not-needed" }` to move the change under `<planningHome>/openspec/changes/archive/YYYY-MM-DD-<change>/` and print `/opsx:recap <change>` guidance; when `specs_mode` is `tracked` and delta specs exist, it SHALL fail closed with exit code 1 without modifying files and instruct the caller to use `/opsx:archive <change>`. `opsx cleanup` SHALL list active changes untouched for at least `--days` days (default 14) and support `--pause <reason>` for batch pausing. With `--pause`, it SHALL apply the write of `opsx pause` to each listed change in the same process, continue after a failed change, write the name and reason of each failure, and exit with code 1 when any change fails. `opsx ci-check [--base <rev>]` SHALL default to `origin/HEAD` as the comparison base, validate any active or newly archived `.opsx/state.json` touched in `<base>...HEAD`, and exit with code 2 with a clear error message when the comparison base ref is missing.

#### Scenario: Finish archives completed change in local specs mode
- **WHEN** `specs_mode: local` is set, all gates pass, and `opsx finish demo-change` runs
- **THEN** the change is moved under `openspec/changes/archive/` via `review-write.mjs archive` with `not-needed`, prints `/opsx:recap demo-change` guidance, and exits with code 0

#### Scenario: Finish fails closed in tracked specs mode when delta specs require sync
- **WHEN** `specs_mode: tracked` is active (or omitted) and the change contains `specs/**/*.md` delta specs, and `opsx finish demo-change` runs
- **THEN** `opsx` exits with code 1 without moving the change directory or modifying main specs, and instructs the caller to run `/opsx:archive demo-change`

#### Scenario: Cleanup lists stale changes without modifying by default
- **WHEN** `opsx cleanup --days 14` runs without `--pause`
- **THEN** it prints stale active changes with their progress stage and modifies no files

#### Scenario: ci-check reports missing base ref with exit code 2
- **WHEN** `opsx ci-check` runs in a repository where the default `origin/HEAD` or supplied `--base <rev>` ref does not exist
- **THEN** `opsx` prints a clear message naming the missing ref and exits with code 2

#### Scenario: Cleanup pauses every stale change in process
- **WHEN** `opsx cleanup --days 14 --pause "季度规划后再处理"` runs with two stale active changes, and one of them has a `change-state.json` that is a symlink
- **THEN** the other change has `paused` with that reason, and the symlinked file is not changed
- **AND** `opsx` writes the name of the failed change and exits with code 1

### Requirement: 生命周期入口 SHALL 复用编码前判定与批准事实

`status` SHALL 按进度规则建议下一步。`slice-done` 写证据前、`finish` 和归档移动前、`ci-check` 检查涉及的活动与新归档记录时 SHALL 核对准入依据。不以缺汇总、缺状态或已有切片证据代替免审或批准。保留现有规格模式、历史记录兼容及 CI 比较范围。

#### Scenario: 缺评审时不能用后续阶段跳过
- **WHEN** 新版受管变更须独立复核业务，但没有汇总，任务已有勾选
- **THEN** 状态提示评审，切片完成和归档拒绝写入；CI 检查该活动或新归档记录时返回 1

#### Scenario: 免审不跳过实现验证
- **WHEN** 免审依据齐全且无汇总，但缺少必需的切片证据
- **THEN** `finish` 拒绝归档并指出缺失证据，不要求补签字

### Requirement: 归档成功后 SHALL 独立登记遗留问题和修复结果

`/opsx:archive` 与 `opsx finish` 的成功移动路径 SHALL 在释放归档保护后，由 `review-write.mjs` 通过动态带超时子进程（禁止顶层静态导入）按有效决定登记遗留问题并核对承接结果，并向 `opsx finish` 透传 `backlog` 摘要与可读告警。只处理本次成功归档对应的内容。失败或中断时保留原归档事实，来源清单固定为 `evidence/attachments/backlog-manifest.json`，仅在目标检查、同步校验与同步记录全部通过后紧邻移动前写入，移动失败时清理本次新建附件与空目录；仅含 `attachments/` 的 `evidence/` 目录不激活切片证据门禁。不得增加移动前置条件、改变签署或同步选择，也不得重复触发其他归档动作。工作树与忽略判定以归档目标所在规划库根（`planningRoot`）为基准，调用 `git` 禁用 shell 并以 `--` 分隔路径、`git check-ignore` 退出码 `>=2` 失败关闭跳过静默写并告警。仅当 `planningRoot` 自身为工作树且归档目标被其忽略时，移动出口跳过本地写入：`/opsx:archive` 先复制到主检出同父目录临时目录核对无差异后再原子替换落位，随后于主检出登记一份，`opsx finish` 保留归档成功结果、退出码与 `backlog` 恢复提示。

#### Scenario: 工作树忽略归档目录时的登记路径
- **WHEN** 维护者在并行开发工作树中归档变更，且规划库根自身为工作树且归档目录被 `.gitignore` 忽略，或实现仓为工作树但使用独立规划库
- **THEN** 规划库自身为工作树且归档被忽略时，`/opsx:archive` 移动后不写入临时工作树，先复制到主检出同父目录临时目录并核对无差异后原子落位，再调用同一登记入口在主检出写入一份；存在复制冲突或目标已存在时不写入也不覆盖主检出
- **AND** `opsx finish` 不静默写入临时工作树，保持归档成功与原退出码，并在输出中透传 `backlog` 摘要与主检出恢复提示；归档未被忽略或使用非工作树独立规划库时直接登记到目标规划库根；`git check-ignore` 返回异常退出码时失败关闭跳过静默写并告警

#### Scenario: 归档成功登记失败
- **WHEN** 以 `local` 模式执行 `opsx finish`，或在 `tracked` 模式通过 `/opsx:archive` 完成移动，清单目录无写权限
- **THEN** 保留归档成功的结果和原退出码。单独显示登记失败、受影响范围及恢复入口。已确认的同步与完成清单照原规则继续
- **AND** 恢复权限后能按原归档证据重新登记，既有用户决定不重复询问

#### Scenario: 来源清单写入失败
- **WHEN** 移动前无法保存可选的来源清单，但原门禁和同步准备均通过
- **THEN** 仍按原流程移动并尝试登记。无法区分历史和新登记失败的项提示核对来源，不静默丢弃或自动导入
- **AND** 原来无需写主规格同步记录的路径仍不写该记录

#### Scenario: 移动失败与同步续办
- **WHEN** 门禁拒绝、目录移动失败、用户取消，或仅对旧归档续办同步
- **THEN** 不产生本次自动登记或修复结果。`tracked` 存在增量规格时，`opsx finish` 仍拒绝移动并指向 `/opsx:archive`

#### Scenario: 新决定与旧材料并存
- **WHEN** 新流程归档一项明确延期和一项普通风险接受，同时存在未确认导入的旧归档
- **THEN** 只登记明确延期项。旧归档既不写入也不报自动登记失败。批量审批前后均按逐项决定核实
