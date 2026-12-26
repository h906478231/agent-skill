# OpenSpec 产物发布

在实现仓运行 `opsx`，或调用 `node <SKILL_DIR>/scripts/opsx.mjs`（`<SKILL_DIR>` 为本次已确认的技术评审 Skill 安装目录，缺件时报告相对路径并停止，不借用其他版本）。三条发布命令从 stdin 接收 UTF-8 JSON，最多 512 KiB；`opsx review-decision` 与 `opsx archive-exception` 从 stdin 接收 UTF-8 JSON 时上限 64 KiB，且严禁提供跳过阶段、例外原因或免确认命令行快捷开关与环境变量后门。每次发布最多 100 条 finding。CLI 计算摘要、数量、裁决和指纹。报告保留 Markdown，受管变更的状态只保存索引与结构化元数据。
## 技术评审

分发前固定 `review-write.mjs snapshot <changeRoot>` 的完整输出和 `review-write.mjs publication-context <changeRoot>` 的 `baselineSequence`。两者随原始规划文本一起分发。原样传给 `opsx review-publish <change>`，快照过期时按新输入重新评审。

发布 JSON 提供 `expected`、`baselineSequence`、`round`（如 `R1`）、`roles`、`findings` 和可选 `rerun`、`tier`、`conditions`、`closures`、`projectKnowledge`。`roles` 为全部纳入维度，`rerun` 为重跑维度，省略时重跑全部纳入维度。新版传固定 `previous`、L 等级 `tier` 与全部应审 `roles`（五专项中选中的键，需业务时加 `business`）。实跑 `rerun`、有本轮业务阻断依据的 `pendingRoles`、有原报告与逐项 `reuseBasis` 的沿用项互斥且覆盖应审集合。待执行不链接旧报告，补齐前维持阻断；中断须核对原凭据、版本、摘要再重放原请求。

可选 `projectKnowledge: { batchFingerprint, entries: [{ path, sha256, roles }] }` 仅接受受控元数据（1–100 条、必含根 `AGENTS.md`、规范单行相对路径唯一且 ≤ 256 字节、64 位小写哈希、`roles` 限当前命令有效枚举、`batchFingerprint` 等于按 `path` 码点升序逐行 `${path}\0${sha256}\n` 的 SHA-256，不含正文与自由文本场景，复用 64 KiB 状态预检），渲染为独立 `## 项目知识输入` 节（保持 `## 评审输入版本` 原样）并写入受管状态对应槽位，纳入发布摘要（`quality-publish` 无有效该字段时沿用原 `[baseline, all]` 算式）。受管下存在沿用角色（`reused.length > 0`）、同轮处理业务阻断（`resolving === true`，`pendingRoles` 按排序副本比对）或 `quality-publish` 传 `carriedAxis: "spec-fidelity"` 时执行对称一致性校验：原槽位存在时指纹须一致、省略显式沿用原批次；原槽位为空时新传入（「无→有」）退出 1 阻断并要求全量重跑（仅允许同为省略保持「无→无」）；无沿用且非同轮处理阻断或全量双轴允许首次写入、替换或清空；同凭据未提交重放保护避免中断后因 `resolving` 翻转误拦。

实跑业务须传非空 `businessCoverage`，每行提供 `rule, scenario, basis, conclusion`，计算项同时提供 `expectedResult, designResult`。主会话核对重要规则无遗漏。业务问题用 `BIZ-`。每条 finding 提供 `id, role, severity, feature, location, modules, summary, trigger, impact, recommendation`。技术评审的 `trigger` 以 `[T1]`–`[T4]` 开头，`impact` 以 `[目标 N]`、`[不命中]` 或 `[原有]` 开头。条件提供 `id, role, finding, wording, location, status`。首次上报须为待处理，其他状态退出 1 且保留原产物。落点变化或此前待处理时，提交重新核对的 `landingText`，写入端逐字核对当前落点。

闭环项提供 `id, role, status, basis, actor, date, source, reason`。接受风险或移到后续变更另写 `pickup`，移到后续变更另写 `destination`。需明确进入遗留问题清单的 `deferred` / `risk-accepted` 项可另传结构化 `tracking: { track, reminder }`，自由文本禁止包含 `[opsx-track:` 哨兵前缀。原发现及首次轮次由 CLI 从固定报告取得。

受管变更定稿后提示「请在终端运行：`opsx approve <变更名>`」。旧变更的签字与条件处理见 `user-prompt-contract.md` 与 `gate-policy.md`。
## 双轴评审

给两个独立评审者同一份 `implementation-gate.mjs baseline <changeRoot>` 结果。完成后将固定基线原文作为 `baseline`，同两轴 `findings` 及可选受控 `projectKnowledge`（`roles` 限 `standards`、`spec-fidelity`，规则见上节）一起传给 `opsx quality-publish <change>`。轴为 `standards`、`spec-fidelity`，Blocker 的 `trigger` 以 `[B1]`–`[B5]` 开头。增量基线使用 `--since`，等价增量按沿用规则传 `carriedAxis: "spec-fidelity"`。

Spec Fidelity 用 `actionCategory` 指定 `fix-code`、`add-task`、`update-design`、`fix-wording`。CLI 兼容旧前缀并规范成新前缀。需要保留的已处理项同时提供 `status`、`closure`、`firstRound` 与 `closedRound`。闭环依据写可定位的文件行号、测试或处理记录；按 ID 保留历史类别。
每轴可传 `evidence` 下该轴的二维数组。规格轴另有四列 `coverage`（需求或场景、实现、测试证据、状态）和三列 `deviations`（偏离和 ID、设计状况、动作）。两轴的 `closures` 为 ID、结果、证据，`decisions` 为 ID、处理方式、决定人与日期、来源、理由及依据，`suggestions` 每行一个建议；另可传可选 `decisionTracking` 对象为非「修复」的明确后续决定附加结构化跟踪与提醒条件（保留五列表与修复行摘要后缀）。
## 验证

运行切片证据、双轴、STE、变更模型和回归检查，按 `phase6-verification.md` 核对人工项。`mvpActual: {files, lines}` 只在锁与写码前估算行均存在时提交，两项为非负安全整数，取数规则见 `../../openspec-explore/shared/mvp-lock.md`。CLI 从同版 `proposal.md`、`tasks.md` 读取锁、上限与估算：没有锁时不写「MVP 锁估算对比」，缺估算行时写不适用，上限无法识别时写「无法确定」。该小节不改变结论。起始 `snapshot` 和 `facts.verification.expectedFingerprint` 分别作为 `expected` 和 `expectedFingerprint`。将 `scorecard: [{dimension, result}]`、`mode`、`specFidelityReuse`、`issues: [{severity, message}]`、`checks: [{name, passed, evidence}]` 与可选的 `backlogChecks: [{itemKey, taskId, passed, evidencePath, sliceFingerprint?}]`（最多 100 项，独立于 `checks` 上限，须绑定完整复合定位键 `<归档目录名>/<评审维度>-<问题编号>`、已勾选任务号与相对切片证据路径，拒绝仅写短编号）传给 `opsx verify-publish <change>`。验证写入端追加条件依据摘要；当存在生效的人工跳过决定时，写入端在锁内核对后独占追加 `Review-Decisions-SHA256`（拒绝候选正文预带，受管变更同步记入 `.opsx/state.json`）。归档读取正式 `verification.md`。
## 基线后修改

受管变更运行 `opsx diff-check <change>`。规划修改用 `--tier wording|condition-landing|scope-narrowing|design-change`。除下述纯修复外，均由负责人重新批准，方案变更先重审。技术条件用 `--condition <条件ID>`，不走批量入口。

具名修复用 `--tier condition-landing --condition <finding ID> --basis review/<轴>.md:<行号>`。多项改用 `opsx diff-check <change> --tier condition-landing --batch`，从标准输入读取 UTF-8 JSON 数组（1 至 100 项，最多 524,288 字节）。不与 `--condition`、`--basis` 混用。每项只含 `condition` 和 `basis`，例如：

```json
[{"condition":"STD-08","basis":"review/standards.md:32"},{"condition":"SPEC-06","basis":"review/spec-fidelity.md:51"}]
```

按质量评审 Step 6 核对实际回复、位置和完整任务块。只引用各轴已提交报告中同 ID 最后一次明确的修复决定。核对台账、类别、任务和发现摘要。移除本批未勾选任务及其新切片后，须还原上一已核验任务版本。空行无法还原时加 `--tasks-before <file>` 提供对应的原任务文件。重复 ID、失效依据、夹带修改或锁内漂移均整批拒绝，不能转为待批准。状态超过 65,536 字节不写入。汇总与状态提交之间中断时停止准入，只用原输入重放；成功后重放不重复登记。

首次批准仍由负责人在终端运行 `opsx approve <change>`。已有终端批准且仅增加已核验的 Standards 实现修复或规格轴 `fix-code` 任务时，单条和批量均记为 `auto-verified`。每批共用一条登记，后批承接前批任务摘要，不修改原批准和历史。含 `add-task`（补任务）或技术条件时仍记 `pending-approval`，整批一次终端批准。改设计、改措辞走原规划入口。非方案登记从原评审版本连续覆盖到当前规划且评审范围不变时，不必重写 `overview.md` 或重跑分级；未登记、断链和方案变更不适用。

纯注释或仅测试由 CLI 分类。等价代码用 `--tier equivalent` 在真实终端输入确认码，行为修改用 `--tier behavioral` 登记任务、证据和重审要求。锁内漂移时重新核对。

存量无状态文件的变更继续用原报告、旧登记表和现有受保护的写入入口。
