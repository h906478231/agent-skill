# OpenSpec 产物发布

在实现仓运行 `opsx`，或调用 `node skills/openspec-technical-review/scripts/opsx.mjs`。三条发布命令从 stdin 接收 UTF-8 JSON，最多 512 KiB。每次发布最多 100 条 finding。CLI 计算摘要、数量、裁决和指纹。报告保留 Markdown，受管变更的状态只保存索引与结构化元数据。
## 技术评审

分发前固定 `review-write.mjs snapshot <changeRoot>` 的完整输出和 `review-write.mjs publication-context <changeRoot>` 的 `baselineSequence`。两者随原始规划文本一起分发。原样传给 `opsx review-publish <change>`，快照过期时按新输入重新评审。

发布 JSON 提供 `expected`、`baselineSequence`、`round`（如 `R1`）、`roles`、`findings` 和可选 `rerun`、`tier`、`conditions`、`closures`。`roles` 为全部纳入维度，`rerun` 为重跑维度，省略时重跑全部纳入维度。新版传固定 `previous`、L 等级 `tier` 与全部应审 `roles`（五专项中选中的键，需业务时加 `business`）。实跑 `rerun`、有本轮业务阻断依据的 `pendingRoles`、有原报告与逐项 `reuseBasis` 的沿用项互斥且覆盖应审集合。待执行不链接旧报告，补齐前维持阻断；中断须核对原凭据、版本、摘要再重放原请求。

实跑业务须传非空 `businessCoverage`，每行提供 `rule, scenario, basis, conclusion`，计算项同时提供 `expectedResult, designResult`。主会话核对重要规则无遗漏。业务问题用 `BIZ-`。每条 finding 提供 `id, role, severity, feature, location, modules, summary, trigger, impact, recommendation`。技术评审的 `trigger` 以 `[T1]`–`[T4]` 开头，`impact` 以 `[目标 N]`、`[不命中]` 或 `[原有]` 开头。条件提供 `id, role, finding, wording, location, status`。首次上报须为待处理，其他状态退出 1 且保留原产物。落点变化或此前待处理时，提交重新核对的 `landingText`，写入端逐字核对当前落点。

闭环项提供 `id, role, status, basis, actor, date, source, reason`。接受风险或移到后续变更另写 `pickup`，移到后续变更另写 `destination`。原发现及首次轮次由 CLI 从固定报告取得。

受管变更定稿后提示「请在终端运行：`opsx approve <变更名>`」。旧变更的签字与条件处理见 `user-prompt-contract.md` 与 `gate-policy.md`。
## 双轴评审

给两个独立评审者同一份 `implementation-gate.mjs baseline <changeRoot>` 结果。完成后将固定基线原文作为 `baseline`，同两轴 `findings` 一起传给 `opsx quality-publish <change>`。轴为 `standards`、`spec-fidelity`，Blocker 的 `trigger` 以 `[B1]`–`[B5]` 开头。增量基线使用 `--since`，等价增量按沿用规则传 `carriedAxis: "spec-fidelity"`。

Spec Fidelity 用 `actionCategory` 指定 `fix-code`、`add-task`、`update-design`、`fix-wording`。CLI 兼容旧前缀并规范成新前缀。需要保留的已处理项同时提供 `status`、`closure`、`firstRound` 与 `closedRound`。闭环依据写可定位的文件行号、测试或处理记录；按 ID 保留历史类别。
每轴可传 `evidence` 下该轴的二维数组。规格轴另有四列 `coverage`（需求或场景、实现、测试证据、状态）和三列 `deviations`（偏离和 ID、设计状况、动作）。两轴的 `closures` 为 ID、结果、证据，`decisions` 为 ID、处理方式、决定人与日期、来源、理由及依据，`suggestions` 每行一个建议。
## 验证

运行切片证据、双轴、STE、变更模型和回归检查，按 `phase6-verification.md` 核对人工项。`mvpActual: {files, lines}` 只在锁与写码前估算行均存在时提交，两项为非负安全整数，取数规则见 `../../openspec-explore/shared/mvp-lock.md`。CLI 从同版 `proposal.md`、`tasks.md` 读取锁、上限与估算：没有锁时不写「MVP 锁估算对比」，缺估算行时写不适用，上限无法识别时写「无法确定」。该小节不改变结论。起始 `snapshot` 和 `facts.verification.expectedFingerprint` 分别作为 `expected` 和 `expectedFingerprint`。将 `scorecard: [{dimension, result}]`、`mode`、`specFidelityReuse`、`issues: [{severity, message}]` 和 `checks: [{name, passed, evidence}]` 传给 `opsx verify-publish <change>`。验证写入端追加条件依据摘要。归档读取正式 `verification.md`。
## 基线后修改

受管变更运行 `opsx diff-check <change>`。规划修改用 `--tier wording|condition-landing|scope-narrowing|design-change`。条件落点用 `--condition <条件ID>`。具名修复用 `--condition <finding ID> --basis review/<轴>.md:<行号>` 指向处理记录中的修复行，写明决定人、日期、来源，依据写「新增关联任务 T1.2、T2.1」。移除全部关联任务及其新切片后核对原任务摘要。空行布局无法自动还原时可用 `--tasks-before <file>` 提供原已核对的任务文件。其他规划修改单独登记。负责人重新批准，方案变更先重审。纯注释或仅测试由 CLI 分类。等价代码用 `--tier equivalent` 在真实终端输入确认码，行为修改用 `--tier behavioral` 登记任务、证据和重审要求。锁内漂移时重新核对。

存量无状态文件的变更继续用原报告、旧登记表和现有受保护的写入入口。
