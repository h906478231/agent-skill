---
name: openspec-technical-review
description: OpenSpec 技术评审门禁（Technical Review Gate，交叉验证 II）。在 OpenSpec Explore 阶段、技术方案已确定（design.md 完成）但尚未进入代码实现（openspec apply）之前，调度架构/并发/性能/数据库/安全五个专项评审 Agent 对同一方案做多维度交叉验证（维度数按分级），汇总为 review-summary.md，并停在人工确认门禁。核心原则：需求未明确不分析性能，方案未确定不开始编码。用于 L1–L3 与 MVP 命中升级信号的 OpenSpec 变更在编码前的质量门禁；L0 与 MVP 未命中信号可豁免，豁免在 overview.md 留分级行。
---

# OpenSpec 技术评审门禁

**核心机制：交叉验证 II**。独立评审同一份设计，负责人批准后进入实施；门禁不编写业务代码。
## 前置校验

按 status 读取变更根。条件跨文档落点见 `../openspec-change-overview/shared/phase3-gate.md`。核对第一性原理、推荐方案、运行假设、交叉验证与测试 Seam。运行假设见 `../openspec-explore/shared/operating-assumptions.md`。按 `shared/gate-levels.md` 记录分级，按 `shared/artifact-publication.md` 固定评审输入。重跑先核对旧台账、条件与未决决定。
### Step 1 — 调度维度

并行启动适用的架构、并发、性能、数据库、安全角色，传递相同固定输入、角色规则及本轮范围。MVP 按 `shared/mvp-review-standard.md`。明确正反路径、复现条件与目标关系；假设外观察不计入裁决。
### Step 2 — 核对并发布

按 `shared/finding-format.md` 核对角色结果。处理误报、条件、已闭环问题与跨维度冲突，避免冲突的设计同时进入实施。用 `opsx review-publish` 发布，固定快照漂移时重新评审。归档或重跑保留原决定、台账、条件来源和定稿轮。
### Step 3 — 停在人工确认门禁

按 `shared/gate-policy.md` 处理问题与条件，记录用户选择的来源。实质 Blocker 未闭环时保持 BLOCKED；第 1、2 轮暂停等待明确决定，第 3 轮按收敛规则。经 `/opsx:update` 落地已批准修订并复核条件。采用 `shared/finding-card.md` 与 `shared/user-prompt-contract.md` 的交互约定。

受管变更可签字时提示「请在终端运行：`opsx approve <变更名>`」。旧变更按手写操作卡提示。批准后用 `shared/apply-gate-check.md` 进入实施。
