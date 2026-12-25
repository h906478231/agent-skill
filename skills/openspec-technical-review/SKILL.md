---
name: openspec-technical-review
description: OpenSpec 技术评审门禁（Technical Review Gate，交叉验证 II）。在 OpenSpec Explore 阶段、技术方案已确定（design.md 完成）但尚未进入代码实现（openspec apply）之前，按重要业务规则与技术影响调度独立业务角色及适用专项，汇总为 review-summary.md，并停在人工确认门禁。核心原则：需求未明确不分析性能，方案未确定不开始编码。必评变更编码前执行；有依据的 L0/L1 可免审，豁免在 overview.md 留分级行。
---

# OpenSpec 技术评审门禁

**核心机制：交叉验证 II**。独立评审同一份设计，负责人批准后进入实施；门禁不编写业务代码。
**项目知识导航（本仓自加）**：手工评审按 `../openspec-explore/shared/business-rule-discovery.md` 调用 `<SKILL_DIR>/../openspec-explore/scripts/project-knowledge.mjs`（仅使用本次选定安装绝对路径，缺件即报缺失相对路径并停止，不回退其他副本）执行 `discover`/`freeze`/`verify`；涉及业务规则定稿后建议改变条件时只报告，主会话采纳前提示，不重开冻结方案。

## 前置校验

按 status 读取变更根。条件跨文档落点见 `../openspec-change-overview/shared/phase3-gate.md`。核对第一性原理、推荐方案、运行假设、交叉验证与测试 Seam。运行假设见 `../openspec-explore/shared/operating-assumptions.md`。按 `shared/gate-levels.md` 核对已提交分级行、信号下限及每项未选理由。事实摘录缺失、过期或冲突先定向补查，不用旧依据放行。按 `shared/artifact-publication.md` 固定 proposal.md、design.md、specs/、tasks.md、overview.md 与受管时的 .opsx/state.json；按需发布 `review/business.md`。重跑先核对旧台账、条件与未决决定。
### Step 1 — 调度维度

手工入口优先使用明确选定的技术评审 Skill 目录（兼容项目明确选择的源码开发副本）；未显式指定时，仅使用当前会话已加载且可核实的 `<SKILL_DIR>`，无法核实时停止并提示；选定目录缺少本次必需文件时报告缺失相对路径并停止，不自动回退到全局或其他副本，不发布通过结论。工作流入口（`technical-review-gate.workflow.js`）必须显式传入非空 `skillDir`（接受项目明确选择的源码开发副本），全链路脚本、同包规则、角色与跨 Skill 必读文件均绑定到该 `<SKILL_DIR>`，分发前核对按需必读清单并短路拦截缺件。

手工调度和工作流均以 `pre-review` 的 `required` 判定为准。工作流传 `preReview` 加 `excluded`（放在判定对象内，未选专项键到理由），`roles` 仅限制增量重走。固定提案、设计、规格、任务及判定摘要。若 `business` 为真，先派未参与设计的 `roles/business.md` 独立复核，核对全部重要场景及计算结果；缺项交回补齐，角色不可用则停止。规则未定、事实冲突、需先改行为或业务阻断时，不派专项，列 `pendingRoles`，保持阻断。否则并行分发所选专项，只有业务角色时直接汇总。手工评审主会话先按 `../openspec-explore/shared/business-rule-discovery.md` 执行 `discover` 选定并一次性 `freeze`（含混用或纯内联模式下的根 `AGENTS.md` 内联硬约定及小节出处与根 SHA-256），从项目明确约定提取同版、脱敏、有出处的事实摘录，按角色最小职责裁剪去偏并用脚本产出的每批次动态防闭合围栏随固定输入分发；派发后续专项前与汇总前均以当轮 `freeze` 清单跑 `verify` 复核磁盘哈希，失配即停且不复用旧结论（涉及业务规则或共享前置依据变化时先停专项、废止旧业务结论，以统一新版本先重核业务）；每个角色只读同版提案、设计、增量规格与分发的事实摘录，不自行扩大读取范围，也不传其他角色结论；项目未规定目录布局时，不将示例当作强制要求。明确正反路径、复现条件与目标关系；假设外观察不计入裁决。
### Step 2 — 核对并发布

按 `shared/finding-format.md` 核对角色结果。每轮按 `../openspec-explore/shared/first-principles.md` 核对最小修复的失败证据、替代与代价；扩大范围须先获确认，冻结后不得因建议重启评审。处理误报、条件、已闭环问题与跨维度冲突，避免冲突的设计同时进入实施。用 `opsx review-publish` 发布（命中项目知识时传入受控 `projectKnowledge` 写入独立 `## 项目知识输入` 节与受管状态），固定快照漂移时重新评审。归档或重跑保留原决定、台账、条件来源和定稿轮。
### Step 3 — 停在人工确认门禁

按 `shared/gate-policy.md` 处理问题与条件，记录用户选择的来源。实质 Blocker 未闭环时保持 BLOCKED；第 1、2 轮暂停等待明确决定，第 3 轮按收敛规则。经 `/opsx:update` 落地已批准修订并复核条件。采用 `shared/finding-card.md` 与 `shared/user-prompt-contract.md` 的交互约定。

受管变更可签字时提示「请在终端运行：`opsx approve <变更名>`」。旧变更按手写操作卡提示。批准后用 `shared/apply-gate-check.md` 进入实施。
