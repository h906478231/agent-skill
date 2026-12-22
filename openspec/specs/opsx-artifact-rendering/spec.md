# opsx-artifact-rendering Specification

## Purpose
定义 `opsx` 如何从结构化 JSON 生成技术评审、质量评审和验证报告。规定发布时的输入校验、报告写入与状态更新。规定基线后规划和代码修改的登记条件。
## Requirements
### Requirement: opsx SHALL render review, quality and verification Markdown from structured JSON

`opsx` SHALL provide `review-publish`, `quality-publish` and `verify-publish` subcommands that validate structured JSON input (rejecting payloads > 512 KiB or > 100 findings, unclosed fenced code blocks, and line-leading gate machine keys), escape table pipes and newlines in cell text, render canonical Markdown tables, finding cards and tail-exclusive machine headers, and persist artifacts under a single-layer `.review-write.lock` with `.opsx/state.json` atomically replaced last as the commit point. `review-publish` and `verify-publish` SHALL delegate locked writes (with optional `statePatch`) to `review-write.mjs publish` and `review-write.mjs verify`, and `Review-Conditions-SHA256` SHALL be generated solely by `review-write.mjs verify`.

All three publish commands SHALL default to stdin and reject input beyond 524,288 bytes with exit code 1 before parsing. If `--input <file>` is supported, it SHALL reuse the `readState` `lstatSync` checks for a non-symlink regular file before reading, apply the same byte limit while reading, and reject invalid file inputs with exit code 2 without writing artifacts or state.

`review-publish` SHALL require the `expected` snapshot and registration baseline sequence fixed before review dispatch. `review-write.mjs publish` SHALL compare the planning file set, raw file SHA-256 values, task content SHA-256, and baseline sequence under lock before the first write. The summary SHALL transcribe the fixed input hashes and baseline sequence verbatim. A missing or stale snapshot SHALL cause exit code 1 with no publication.

The CLI SHALL ignore caller-provided verdicts, issue counts, and fingerprints. `review-publish` SHALL derive role verdicts, open counts, and `Gate-Verdict` from findings, ledger, conditions, and verified role completion. `quality-publish` SHALL derive open counts and `Code Review Verdict` from both review axes and obtain the current fingerprint from `implementation-gate.mjs fingerprint`. `verify-publish` SHALL count CRITICAL issues and obtain the applicable implementation fingerprint from `implementation-gate.mjs facts`. It SHALL permit `Verify-Verdict: PASS` only for zero CRITICAL issues and successful fingerprint, evidence freshness, and condition checks, with `review-write.mjs verify` rechecking the fingerprint and conditions under lock.

`.opsx/state.json` SHALL store only finding indexes (`id`, `role`, `severity`, `goalRelation`, `actionCategory`, `status`), verdicts, counts, fingerprints, condition hashes, and bounded structured metadata for change identity, pre-review digests, pending role keys, slices, approvals, and updates. Full finding text and rendered report bodies SHALL reside only in Markdown reports. The complete serialized UTF-8 state SHALL fit within 65,536 bytes with 100 findings and 50 total post-baseline update records, including current approval metadata and immutable approval history for distinct approved planning versions in the size test. A state payload over 65,536 bytes SHALL fail with exit code 2 before replacing any artifact or state.

新版 `review-publish` SHALL 以 `preReview.roles` 的技术专项加上 `business=true` 时的业务角色作为完整 `roles`。`tier` 只接受已核对的 L 等级。分发时固定 `expected`、`baselineSequence` 和判定摘要 `previous`。写入端在同一锁内再核对。不得通过旧入参更换应审范围。

- `rerun` 为实跑角色，`pendingRoles` 为因业务阻断未能启动的专项，其余角色须有经核对可沿用的报告。三组互斥且覆盖全部应审角色。拒绝重复、未知、遗漏、范围外结果和缺少沿用依据的输入。
- 重跑 `business` 时 SHALL 提交非空 `businessCoverage`。每行含 `rule`、`scenario`、`basis`、`conclusion`。计算场景另含 `expectedResult`、`designResult`。主会话核对全部重要规则与同版场景，CLI 校验结构并按原规则转义。覆盖正文只写 `review/business.md`，问题编号用 `BIZ-`，汇总只写覆盖结论与引用。无业务角色时不提交业务覆盖或问题。
- 仅当业务角色已复核且发现阻断时，才允许列待执行专项。汇总 SHALL 记录判定摘要、完整角色与执行情况。待执行项不写报告、不链接旧结果。渲染、受保护写入、撤销重算都保持 `BLOCKED`，不得丢弃旧开放问题与条件。恢复时重新核对应审范围，补跑仍需的待执行项。发布完成前不得批准。
- 新字段受同一大小、快照和写入顺序约束。状态提交前中断时 SHALL 阻止准入。只有发布凭据、输入版本、判定及报告摘要均匹配才能复用已提交结果。重试不得重复登记或代签。双轴、质量问题动作类别及验证条件摘要，仍按原入口处理。

发布端 SHALL 用本轮业务报告中的阻断依据核对 `pendingRoles`。缺依据、仅由调用方声称阻断、缺少本轮业务结果或待执行项已有本轮结果时，拒绝输入。已提交部分结果后，即使原问题已关闭，也要等应审项补齐后再计算可签字裁决。

#### Scenario: Publish technical review from role JSON
- **WHEN** `opsx review-publish demo-change` receives valid role findings JSON with its matching dispatch-time `expected` snapshot and 0 open `[目标 N]` Blockers and 1 `[原有]` Blocker
- **THEN** `opsx` renders `review/<role>.md` and `review-summary.md` via `render-markdown.mjs` and delegates locked writing to `review-write.mjs publish` (writing BLOCKED summary first, then reports, final summary, and `.opsx/state.json` last), transcribes the fixed input version and registration baseline sequence, and exits with code 0

#### Scenario: Invalid finding schema is rejected before writing
- **WHEN** `opsx review-publish demo-change` receives JSON missing a trigger scenario or goal relation on a Blocker
- **THEN** `opsx` exits with code 1 and writes no files

#### Scenario: Malicious or malformed Markdown tokens are escaped or rejected
- **WHEN** `opsx review-publish demo-change` receives free text containing `|` or newlines in table cells, or a line starting with `Gate-Verdict:` / `Technical Review Approved:` or an unclosed code fence
- **THEN** `opsx` escapes table cell pipes and newlines to preserve 10 columns, and exits with code 1 without writing when free text contains forbidden line-leading gate keys or unclosed fenced code blocks

#### Scenario: Publish verification report with exact machine headers
- **WHEN** `opsx verify-publish demo-change` receives verification JSON with 0 critical issues and fresh evidence
- **THEN** `opsx` renders candidate `verification.md` without `Review-Conditions-SHA256` and delegates locked persistence to `review-write.mjs verify`, which appends the exact `Review-Conditions-SHA256` header and updates `.opsx/state.json` last

#### Scenario: Publish input beyond the byte limit or from an invalid file is rejected
- **WHEN** an otherwise valid input is 524,288 bytes or 524,289 bytes, or a supplied `--input` path is a symlink or non-regular file
- **THEN** every publish command accepts the byte boundary for valid input and rejects larger input before parsing with exit code 1 for stdin or exit code 2 for file input, rejects a symlink or non-regular file with exit code 2 where file input is supported, and leaves existing artifacts and state unchanged on rejection

#### Scenario: Stale technical review input is rejected before writing
- **WHEN** `review-publish` receives no `expected` snapshot, or the planning file set or contents have changed since the snapshot was fixed
- **THEN** it exits with code 1 before any write and leaves the prior reports and state intact

#### Scenario: Reported verdicts counts and fingerprints are recomputed
- **WHEN** the input reports passage and zero issues despite an open goal Blocker, an open dual-axis Blocker, a CRITICAL issue, or stale evidence, as applicable to the command, and supplies a stale fingerprint
- **THEN** the CLI uses its recomputed counts and applicable fingerprint and does not publish a passing verdict for the failing input

#### Scenario: Managed state stays within the byte limit at configured scale
- **WHEN** the state represents 100 findings, 50 total planning or code update records, and current and historical approval metadata
- **THEN** the serialized state contains only the compact data and fits within 65,536 bytes, while finding text is available in Markdown. A 65,536-byte state is accepted and a 65,537-byte state exits with code 2 before any write

#### Scenario: 业务是唯一角色且没有发现
- **WHEN** `roles` 和 `rerun` 均只有 `business`，问题数组为空，积分规则的覆盖依据及计算结果齐全
- **THEN** 生成业务报告与汇总，满足原裁决条件才允许请求批准，不生成技术专项报告

#### Scenario: 业务覆盖缺项或角色与判定不符
- **WHEN** 实跑业务未给覆盖依据，或发布集合遗漏应审角色，或仅技术专项的输入混入业务结果
- **THEN** 返回 1，已有文件与状态不变

#### Scenario: 部分结果不能用旧报告补齐
- **WHEN** 业务复核发现阻断，安全为待执行，磁盘有上轮安全报告
- **THEN** 只更新实跑报告并发布阻断汇总。旧报告不算已执行，撤销重算后仍不能签字
- **AND** 恢复后仍需安全评审时，必须实跑，即使其他角色都已通过

#### Scenario: 冻结后只补齐本轮待执行专项
- **WHEN** 第三轮方案冻结，业务阻断已有有效处理记录，原输入和判定未变，业务结果仍可沿用，只有并发待执行
- **THEN** 仅启动并发专项。保持冻结和原轮次，不重跑业务。并发报告返回并核对前，发布和重算均保持阻断
- **AND** 缺处理依据、输入不符、仍有待执行项或出现新阻断时不得发布可签字裁决

#### Scenario: 分发后的判定变化
- **WHEN** 规划快照不变，但分发后的判定摘要不再匹配
- **THEN** 锁内复查返回 1，不覆盖旧报告和状态

#### Scenario: 业务报告写入后状态未提交
- **WHEN** 业务报告和最终汇总已写入，但状态仍对应前一轮
- **THEN** 不允许批准，按同版输入恢复发布；成功后重复提交同一输入不重复写入问题与条件

#### Scenario: 业务覆盖不挤占状态正文
- **WHEN** 输入包含业务覆盖和原规模上限的 100 条问题、状态已有 50 条修改记录及批准历史
- **THEN** 状态仅增加紧凑元数据，不含覆盖正文，仍须满足 65,536 字节上限；超限则在替换前返回 2

### Requirement: opsx diff-check SHALL unify post-baseline planning and code change accounting

`opsx diff-check <change>` SHALL compare current planning files and working-tree implementation fingerprint against the approved/reviewed baseline in `.opsx/state.json` under explicit confirmation boundaries: for post-implementation code diffs, only script-verified `non-behavioral` and `test-only` diffs MAY auto-record without TTY (rejecting `--tier` overrides that contradict `implementation-gate.mjs classify`), `equivalent` diffs SHALL require `/dev/tty` 4-digit human confirmation, and `behavioral` diffs MAY record non-interactively to require re-review; for post-sign-off planning edits, `opsx diff-check` SHALL record `state.planningUpdates` without extending or rewriting the original approval, and SHALL require the human owner to re-run `opsx approve <change>` to approve the new planning version except for the strictly verified pure `fix-code` quality-fix landing defined below.

For `--tier condition-landing`, `opsx diff-check` SHALL continue to accept the single-item `--condition <id>` (with optional `--basis <report:line>`) form, and SHALL also support `--batch` to read a UTF-8 JSON array (at most 524,288 bytes, 1 to 100 items, each containing `condition` and `basis`) from stdin for named quality-review fixes. `--batch` SHALL be mutually exclusive with `--condition` and `--basis`. Every item in a batch SHALL reference a distinct finding ID and a valid `修复` row in a committed `review/standards.md` or `review/spec-fidelity.md` report (matching ID, decider, date, origin, and non-empty linked task IDs). `review-write.mjs planning-landing` SHALL union all linked task IDs across the batch and verify in one `matchesNamedTaskAddition` check that removing those tasks restores `tasks.md` exactly to the current verified baseline `taskContent` with no unrelated planning changes. Any invalid item, duplicate finding ID, uncommitted report, or unrelated task edit SHALL reject the entire batch with exit code 1 without writing files or state. Under `.review-write.lock`, `opsx diff-check` SHALL verify that the planning snapshot, `.opsx/state.json`, and every referenced quality report hash remain unchanged since validation, then record the batch as one compact `state.planningUpdates` entry (storing merged `condition` and `basis` summary text, `taskContentHash`, and compact `items` metadata within the 65,536-byte state limit) and mirror the read-only table into `review-summary.md`.

When a named quality-fix landing (single or `--batch`) satisfies all of the following conditions simultaneously, `opsx diff-check` SHALL record its `status` as `auto-verified` (with `autoVerifiedReason: "quality-fix-code-only"`) instead of `pending-approval`:
1. `files` is strictly `["tasks.md"]` (`proposal.md`, `design.md`, and `specs/` have zero changes relative to the approved baseline).
2. `state.approval` already holds a valid interactive TTY approval (`method === "tty"`) covering the unchanged `proposal.md`, `design.md`, and `specs/`.
3. Every referenced item is a pure code fix from a committed quality report: all `STD-*` findings from `review/standards.md`, and all `SPEC-*` findings from `review/spec-fidelity.md` whose recorded action category in the report is strictly `fix-code` (excluding `add-task`, `update-design`, `fix-wording`, or uncategorized findings).
4. `matchesNamedTaskAddition` confirms no unrelated task edits exist relative to the baseline `taskContent` (taken from the latest `approved` or `auto-verified` planning baseline).

登记合法性 SHALL 优先于免签分类，单条和批量使用同一判据。受管报告须有 `state.qualityReview.reports` 对应路径的提交摘要并与原始字节相符，核对发布标记、当前索引、轴、台账、开放发现与来源，不得只依赖 `reportCommitted` 的旧文本兼容结果。沿用轴须有已核实的原发布依据。历史行只追加；按报告内同 ID 的决定顺序取最后有效决定，不按日期排序、不跳过撤回或不明确的末行去找旧修复。所引行必须就是当前明确的修复决定，任务集合完全一致。后续误报、接受风险、撤回、改派、已关闭、类别矛盾、证据缺失或无法确认时整批退出 1、零写入。更换任务后仅新决定可用于新任务。

质量确认时 SHALL 展示问题、位置、任务 ID 和完整任务块，在已提交的决定依据中保存对应任务块的 SHA-256（UTF-8、LF、去除末尾换行，其余空白不变）。旧记录缺内容依据时先核对原回复再提交，不能把旧授权扩展到新内容。新增任务 SHALL 是未勾选且唯一的真实任务，逐项核对 ID、位置、任务内容与已确认的修复范围，拒绝夹带、重复、已完成或把既有任务重当新增。改设计和改措辞走原规划入口，不得转成代码任务。只有合法的补任务或未满足免签前提的合法登记才写 `pending-approval`。缺分类先补判并提交，不凭编号猜测。技术条件仍走原入口。

同一锁内 SHALL 核实汇总、原规划、状态和所有引用报告未变，预检完整状态体积，超过 65,536 字节退出 2 且不替换任何文件。先替换汇总，最后提交状态；中断后摘要失配时准入停止。仅同一有效输入、同一前版和完全相同的候选镜像允许重放补齐，不能给其他差异补写摘要。已成功的相同批次重放不重新剥离任务或新增记录。

`diff-check` SHALL capture the planning file set and hashes before computing the planning diff, or the code fingerprint before classification and any TTY confirmation. It SHALL compare the same snapshot or fingerprint under the existing lock before recording either type of update. Drift SHALL cause exit code 1 without changing update records or baselines.

#### Scenario: Test-only edit after quality baseline is auto-recorded
- **WHEN** only files under test paths changed since the quality baseline and `opsx diff-check demo-change` runs
- **THEN** `opsx` verifies the diff via `implementation-gate.mjs classify`, records a `test-only` entry in `.opsx/state.json` without opening a new review round, and exits with code 0

#### Scenario: Behavior-changing edit requires slice update or re-review
- **WHEN** production source files changed with behavioral differences and `opsx diff-check demo-change --tier behavioral` runs
- **THEN** `opsx` marks the change in `.opsx/state.json` as requiring a new task, fresh slice evidence, and incremental quality review

#### Scenario: Diff drift after evaluation is rejected under lock
- **WHEN** planning files change after the diff is evaluated, or implementation files change after code classification or `equivalent` confirmation, before `diff-check` obtains its lock
- **THEN** the lock-time comparison rejects the stale snapshot or fingerprint with exit code 1 and leaves the planning and code update records and baselines intact

#### Scenario: 历史修复不代表当前授权
- **WHEN** 同一问题的旧修复后追加误报、接受风险、撤回或不同任务的修复，单条或混合批次仍指向旧行
- **THEN** 退出 1，登记和汇总均不变；保留历史，改派后仍有效的新行可登记，原样重放不新增记录

#### Scenario: 不能证明提交或任务对应关系时拒绝
- **WHEN** 无标记且无摘要、摘要错误、台账与记录不一致，或新增任务已勾选、复用旧编号、内容超出用户确认的修复
- **THEN** 整批退出 1，零写入，不得转为待批准

#### Scenario: 汇总已写但状态未提交
- **WHEN** 替换汇总与提交状态之间中断
- **THEN** 实施和归档停止，仅原输入可重放补齐一次；并发重复请求不重复登记，过期请求不覆盖胜出版本

#### Scenario: 批量纯 fix-code 具名修复一次登记并自动核验免重签
- **WHEN** 已批准的受管变更仅在 `tasks.md` 一次性新增对应 `STD-08`（Standards）与 `SPEC-06`（Spec Fidelity 动作类别为 `fix-code`）的修复任务，`proposal.md`、`design.md`、`specs/` 零修改，调用方通过 stdin 传入两项 JSON 数组运行 `opsx diff-check demo-change --tier condition-landing --batch`
- **THEN** `opsx` 校验两份报告均已提交、动作类别满足纯代码修复且剥离全部关联任务后精确还原基线 `tasks.md`
- **AND** 在锁内写入 1 条 `status: "auto-verified"` 的 `state.planningUpdates` 记录（含 `taskContentHash`）并镜像到 `review-summary.md`，不改动 `state.approval`，退出码为 0

#### Scenario: 批量具名修复包含 add-task 时保持待终端批准
- **WHEN** 批量输入中 `SPEC-06` 为 `fix-code`，但 `SPEC-07` 在 `review/spec-fidelity.md` 中的动作类别为 `add-task`
- **THEN** `opsx diff-check` 仍一次性合并登记为 1 条 `state.planningUpdates` 记录，但 `status` 必须为 `pending-approval`，要求负责人在终端运行 1 次 `opsx approve`

#### Scenario: 连续多轮纯 fix-code 质量修复承接最新已核验基线
- **WHEN** 第 1 轮批量纯 `fix-code` 登记写为 `auto-verified` 后未重跑 `opsx approve`，第 2 轮又在 `tasks.md` 新增一批纯 `fix-code` 修复任务并运行 `opsx diff-check --tier condition-landing --batch`
- **THEN** `opsx` 以第 1 轮已核验的 `taskContentHash` 为基线验证第 2 轮新增任务，登记为新的 `auto-verified` 记录，退出码为 0

#### Scenario: 批次含无效项或夹带未关联任务时整批拒绝
- **WHEN** 批量输入中出现重复 finding ID、指向非 `修复` 处理记录、引用未提交报告，或 `tasks.md` 额外夹带了未在任何处理记录中列出的任务修改
- **THEN** `opsx diff-check` 以退出码 1 拒绝整批登记，不修改 `review-summary.md` 与 `.opsx/state.json`

#### Scenario: 锁内任一引用报告变化时拒绝批量登记
- **WHEN** 批量校验通过后、取得 `.review-write.lock` 前，批次引用的 `review/standards.md` 或 `review/spec-fidelity.md` 内容发生变化
- **THEN** 锁内复核以退出码 1 拒绝本次写入，保留原有登记与状态不变

#### Scenario: 同一批次重放保持幂等
- **WHEN** 规划文件、报告、有效决定与状态未变，使用完全相同的批次输入再次运行 `opsx diff-check demo-change --tier condition-landing --batch`
- **THEN** `opsx` 返回已有记录且不新增重复序号，退出码为 0

#### Scenario: 单条具名修复调用保持兼容
- **WHEN** 调用方继续使用 `--tier condition-landing --condition SPEC-01 --basis review/spec-fidelity.md:120`
- **THEN** 登记合法时 `opsx` 按单条模式完成校验与登记（满足纯 `fix-code` 条件时同样记 `auto-verified`，否则记 `pending-approval`），与 `--batch` 同时传入时拒绝执行且不写文件

### Requirement: verify-publish SHALL 按规划快照生成 MVP 锁估算对比

`opsx verify-publish` SHALL 按核对开始时的 `expected.planning` 识别锁与估算。读取的 `proposal.md` 和 `tasks.md` 原始摘要 SHALL 分别匹配该快照。调用方不能指定是否有锁、估算、上限、差距或小节正文。

- 没有「MVP 锁」二级节时，`verification.md` SHALL 不写「MVP 锁估算对比」。代码围栏内的标题和正文提及不算锁。
- 有锁但缺估算行时，报告 SHALL 写一个「MVP 锁估算对比」小节。正文写「不适用：`tasks.md` 没有写码前估算行」。估算行须符合格式，且紧接基线任务数行。基线位置和格式按 `technical-review-convergence` 识别。
- 有锁且有估算行时，调用方 SHALL 提供 `mvpActual: {files, lines}`。两项均为非负安全整数，按锁的统计范围取数。报告 SHALL 在一个独立小节中列出估算、实际、差距和锁上限。

文件与行数的差距均为实际减估算。行数差距另列整数百分比。估算行数为零时百分比写「不适用」。

锁上限 SHALL 只从锁节内顶格的「- 文件上限：」与「- 行数上限：」各一行读取，值只接受 `<N> 个`或`<N> 行`、`+A/−B`（U+2212 与 ASCII 减号同样读取）或以「不限」开头的写法。锁重复、字段重复、写法不符或两项均为「不限」时，小节的锁上限 SHALL 写「无法确定（锁重复或格式不符）」，差距照常计算，命令 SHALL NOT 因此拒绝发布，也 SHALL NOT 把无法识别的一项当作「不限」。

仅第三种情况接受 `mvpActual`。条件不符、必填值缺失、数值无效或版本过期时，命令 SHALL 以退出码 1 拒绝发布。原报告与受管状态 SHALL 保持不变。

小节 SHALL 不作为 `checks` 或 `issues` 的输入。差距和缺估算行 SHALL 不改变 `Verify-Verdict` 或 `Critical-Count`。发布 SHALL 保留机器字段的顺序、条件摘要的写入方和原有重放规则。状态文件 SHALL 不保存对比正文。

#### Scenario: 无锁时省略小节
- **WHEN** 提案仅在正文或代码围栏中提到 MVP 锁，验证输入没有 `mvpActual`
- **THEN** 原有调用成功，正式报告没有「MVP 锁估算对比」标题

#### Scenario: 有锁但缺估算行
- **WHEN** 提案有锁，任务文件缺估算行，或估算行格式错误、位于围栏或任务正文、与基线行不相邻
- **THEN** 报告只写一个对比小节，内容为「不适用：`tasks.md` 没有写码前估算行」
- **AND** 其他检查通过时仍为 `PASS`，CRITICAL 为 0

#### Scenario: 有锁且实际超过估算
- **WHEN** 锁上限为 8 个文件、120 行，估算为 7 个文件、82 行，`mvpActual` 为 `{"files":7,"lines":103}`
- **THEN** 小节列出估算、实际、锁上限和差距「文件 0 个，行数 +21 行（+26%）」
- **AND** 其余条件均通过时结论为 `PASS`，CRITICAL 为 0
- **AND** 同一输入重放后小节与机器字段各只出现一次

#### Scenario: 实际较少也不覆盖原有失败
- **WHEN** 估算为 7 个文件、52 行，实际为 6 个文件、39 行，已有一项 CRITICAL
- **THEN** 对比小节写文件差距 -1 个、行数差距 -13 行（-25%）
- **AND** 结论仍为 `FAIL`，CRITICAL 仍为 1

#### Scenario: 零估算与旧格式上限
- **WHEN** 估算为 1 个文件、0 行，实际为 1 个文件、3 行，文件上限为「不限」，行数上限为 `+15/−6`
- **THEN** 小节写行数差距 +3 行，百分比为「不适用」，文件上限为「不限」，行数上限为 21 行

#### Scenario: 实际值与规划不匹配
- **WHEN** 无锁或缺估算行，却传入 `mvpActual`，或锁与估算行均存在，却漏传该字段
- **THEN** 命令以退出码 1 拒绝发布，不修改报告或状态

#### Scenario: 实际值不是非负安全整数
- **WHEN** 有锁且有估算，但实际值缺文件数或行数，或任一值是负数、小数、字符串或超出安全整数范围
- **THEN** 命令以退出码 1 拒绝发布，不修改报告或状态

#### Scenario: 无法确定唯一的锁上限
- **WHEN** 规划含重复的锁，或有估算行但锁内的两项上限均为「不限」，或一项有限、另一项无法解析
- **THEN** 命令照常发布，小节的锁上限写「无法确定（锁重复或格式不符）」，不猜测上限，不拼接锁原文
- **AND** 差距照常计算，结论与 CRITICAL 数不变

#### Scenario: 估算变化但任务内容摘要相同
- **WHEN** 固定快照后，只修改紧接基线行的估算数字，任务内容摘要不变，原始摘要变化
- **THEN** 发布拒绝旧快照，退出码为 1，不修改报告或状态
- **AND** 锁上限或实现指纹在核对后发生变化时也拒绝旧输入

