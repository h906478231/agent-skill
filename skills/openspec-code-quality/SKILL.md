---
name: openspec-code-quality
description: OpenSpec 实现后双轴独立评审（Phase 5.5）。在 openspec apply 编码完成之后、verify 校验之前，以同一固定代码基线并行调度 Standards Review（重复/复用、可读性、死代码、复杂度、测试可维护性、项目约定）与 Spec Fidelity Review（需求、场景、任务、设计决策、Seam 的实现忠实度）两个互不读取对方报告的评审 agent，分别产出 review/standards.md 与 review/spec-fidelity.md，再汇总为 review/code-review-summary.md 并按任一轴未闭环 Blocker 阻断归档。项目配置了 Sonar 时，最后用 SonarScanner 扫描，只处理本次修改行上的问题（review/sonar.md），Standards 不评 Sonar 已覆盖的检查项。MVP 与 L2/L3 必需，L0/L1 推荐（未生成不阻断归档）。只报告不改代码，修复走 tasks 勾选。
---

# 实现后双轴评审

MVP 与 L2/L3 必需，L0/L1 推荐。先核对任务、切片证据、实现后修改与适用的变更终点。区分全量和增量，按 `shared/dual-axis-review.md` 判定哪些轴需要重跑、能否沿用；Sonar 适用性取 `shared/sonar-scan.md`。
仅维护本仓 OpenSpec 工作流且存在 `workflow/business-rules/README.md` 时，按该文件核对业务规则基线。定稿后建议改变条件时只报告，主会话采纳前提示，不重开冻结方案。

## 执行步骤
### Step 1 — 固定实现基线

运行 `implementation-gate.mjs baseline <changeRoot>`，已提交实现用 `--base`，增量用 `--since`。固定范围和指纹，评审期间保持实现不变。缺 diff 时先完成 apply。
### Step 2 — 两个独立评审者

Standards 与 Spec Fidelity 并行，互不读取对方报告。分发 skill 路径、变更路径、同一基线、独立角色规则（`roles/standards.md`、`roles/spec-fidelity.md`）和适当的旧轴历史。环境不支持子 agent 时依次执行并标明「顺序执行（独立性降级）」。
### Step 3 — 发布并核对

按 `../openspec-technical-review/shared/artifact-publication.md` 用 `opsx quality-publish` 汇总双轴，核对固定指纹。旧格式报告和增量沿用按 `shared/dual-axis-review.md`。运行 `implementation-gate.mjs review` 核对结果。Sonar 已配置时执行 `shared/sonar-scan.md`。
### Step 6 — 处理未闭环问题

依据 `shared/dual-axis-review.md`「动作类别」核对开放 Blocker、Major 和列为条件的 Minor，并询问用户。来自 Major 的未处理条件视同 Blocker；来自 Minor 的条件只询问，不阻断归档。无需新一轮时也执行已选方案的闭环检查，不生成新基线。

`fix-code` 或 `add-task` 需要代码任务。有技术评审时经 `/opsx:update` 同批写入修复任务与条件落点登记。无技术评审时增加未勾选任务。`add-task` 写实现决定。`fix-wording` 经 `/opsx:update` 修改措辞。`update-design` 按共用规则处理接受风险、收窄范围、改变技术决策和误报。仅按用户实际决定留痕，开放 Blocker 保持阻断。分档问题和理由见 `../openspec-technical-review/shared/finding-card.md` 与 `../openspec-technical-review/shared/user-prompt-contract.md`。
## 产物的 git 归属

不执行 `git add` 或 `git commit`。项目 `.gitignore` 忽略 `openspec/` 时，不得用 `git add -f` 加入产物。是否提交由用户决定。
