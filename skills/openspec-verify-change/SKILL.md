---
name: openspec-verify-change
description: Verify implementation matches change artifacts before archiving (交叉验证 III - 实现与设计交叉核对). Use when the user wants to validate that implementation is complete, correct, and coherent before archiving.
allowed-tools: Bash(openspec:*)
license: MIT
compatibility: Requires openspec CLI.
metadata:
  author: openspec
  version: "1.0"
  generatedBy: "1.6.0"
tags: [cross-validation]
---

# 验证 OpenSpec 变更

**核心机制：交叉验证 III**。解析变更和规划库，运行 `openspec instructions apply --change "<name>" --json` 获取实际规划文件和任务；定位实现仓。读取 `review-summary.md`，按 `../openspec-technical-review/shared/phase6-verification.md` 固定快照、开始核对、发布并复核。验收前按 `../openspec-explore/shared/business-rule-discovery.md` 调用 `<SKILL_DIR>/../openspec-explore/scripts/project-knowledge.mjs`（仅使用本次选定安装绝对路径，缺件即报缺失相对路径并停止，不回退其他副本）：受管变更须对 `.opsx/state.json` 中 `technicalReview.projectKnowledge` 与 `qualityReview.projectKnowledge` 全部已存在槽位逐一调用 `verify` 复核（任一失配即阻断，两槽位均无如 L0/L1 免审或无导航时按需重跑 `discover`/`freeze`）；无 `.opsx/state.json` 的非受管变更换会话后重跑 `discover`/`freeze` 核对（禁止反解析 Markdown 表格）。存在变更终点时按 `../openspec-apply-change/shared/post-implementation-changes.md` 决定实现范围。
1. **切片证据与双轴评审闭环（本仓自加）**。运行 `implementation-gate.mjs evidence`、`review`、`facts` 和 `hygiene`。证据过期重跑，核对报告适用级别、裁决和当前指纹。双轴 BLOCKED 或结构不完整，记 CRITICAL；允许清单外产物记 SUGGESTION。
2. **复用 Spec Fidelity 结论（本仓自加）**。只复用固定基线及规格覆盖矩阵匹配的范围。其余部分逐条核对需求、Scenario、任务、设计、Seam 与代码。完整的 SPEC `risk-accepted` 记录有接受人、理由、触发阈值与来源行时只记 WARNING，列记录位置；缺项时按规划核对。
3. **STE 检查（本仓自加）**和**变更模型检查（本仓自加）**。按 `../openspec-ste/shared/gate-check.md` 的 Verify 列处理。阻断或环境错误记 CRITICAL，告警保留。`design.md` 同时缺少 `change-model` 代码块和「可视化判定」小节时，检查直接返回 `0`。任一项存在时执行适用的检查。
4. **Sonar 扫描核对（本仓自加）**。按 `../openspec-code-quality/shared/sonar-scan.md` 核对配置和本次修改行的报告。部署要求按 `../openspec-apply-change/shared/deployment-document.md` 判断；需要但缺失时记 WARNING。
5. 判断完备性、正确性与一致性。未勾选任务、缺少实现及证据问题记 CRITICAL；覆盖不足或设计偏离记 WARNING；逐条写位置与修复意见。
6. **交叉验证 III：人工核对清单**按 Phase 6 核对第一性原理、方案选择一致性、评审条件闭环、设计可测试性与运维成本。方案选择一致性已有完整的 SPEC 接受记录时不记为不通过。按 Phase 6「按原始场景验收」核对业务复核及专项条件。免审也查回归，逐个场景比对输入、预期与实测证据；外置文档测试或回归命令仅认任务清单逐字字面授权（禁文档路径间接批量授权，文档哈希或命令变化即失效）或当轮用户显式确认，拦截网络拉取执行、越界写入、凭据读取或外传、`sudo` 及未在字面授权内的命令拼接与子壳替换（`;`、`&&`、`||`、`$(...)`、反引号），区分未执行与失败，仅阅读命令不算执行，导航不增加审批。逐条核对任务排除清单。**MVP 锁估算对比（本仓自加）**：没有锁时不写该小节。有锁且有写码前估算行时，按 `../openspec-explore/shared/mvp-lock.md` 取 `mvpActual` 提交；小节由发布命令生成，缺估算行时写不适用，不改变结论。旧变更按这三种情况手写该小节。
7. 写明全量或增量、双轴复用范围、回归、证据、评审、STE、变更模型与人工核对结果。只报告实际执行的检查。受管变更按 `../openspec-technical-review/shared/artifact-publication.md` 向 `opsx verify-publish` 提交 JSON；当变更承接遗留问题修复时，同时通过可选 `backlogChecks` 提交逐项完整复合定位键（`<归档目录名>/<评审维度>-<问题编号>`）、已勾选任务号、布尔结果与相对切片证据路径（拒绝仅写短编号）。旧变更经 `review-write.mjs verify` 发布到 `<changeRoot>/verification.md`，`Verify-Verdict` 与 `Critical-Count` 是门禁读取的结论字段。archive 与下一次 verify 的增量复核只读这个文件。核对最终指纹与报告。
8. CRITICAL、未闭环条件或人工核对未通过时发布 FAIL，修复后复验。全部通过后进入归档前置核对。
