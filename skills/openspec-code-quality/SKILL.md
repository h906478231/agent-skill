---
name: openspec-code-quality
description: OpenSpec 实现后双轴独立评审（Phase 5.5）。在 openspec apply 编码完成之后、verify 校验之前，以同一固定代码基线并行调度 Standards Review（重复/复用、可读性、死代码、复杂度、测试可维护性、项目约定）与 Spec Fidelity Review（需求、场景、任务、设计决策、Seam 的实现忠实度）两个互不读取对方报告的评审 agent，分别产出 review/standards.md 与 review/spec-fidelity.md，再汇总为 review/code-review-summary.md 并按任一轴未闭环 Blocker 阻断归档。项目配置了 Sonar 时，最后用 SonarScanner 扫描，只处理本次修改行上的问题（review/sonar.md），Standards 不评 Sonar 已覆盖的检查项。MVP 与 L2/L3 必需，L0/L1 推荐（未生成不阻断归档）。只报告不改代码，修复走 tasks 勾选。
---

# 实现后双轴评审

MVP 与 L2/L3 必需，L0/L1 推荐。先核对任务、切片证据、实现后修改与适用的变更终点。区分全量和增量，按 `shared/dual-axis-review.md` 判定哪些轴需要重跑、能否沿用；Sonar 适用性取 `shared/sonar-scan.md`。
**项目知识导航（本仓自加）**：按 `../openspec-explore/shared/business-rule-discovery.md` 调用 `<SKILL_DIR>/../openspec-explore/scripts/project-knowledge.mjs`（仅使用本次选定安装绝对路径，缺件即报缺失相对路径并停止，不回退其他副本）执行 `discover`/`freeze`/`verify`；涉及业务规则定稿后建议改变条件时只报告，主会话采纳前提示，不重开冻结方案。

## 执行步骤
### Step 1 — 固定实现基线

运行 `implementation-gate.mjs baseline <changeRoot>`，已提交实现用 `--base`，增量用 `--since`。固定范围和指纹，评审期间保持实现不变。缺 diff 时先完成 apply。
### Step 2 — 两个独立评审者

进入双轴前，受管变更若 `.opsx/state.json` 存在 `technicalReview.projectKnowledge`，须先以 `<SKILL_DIR>/../openspec-explore/scripts/project-knowledge.mjs verify` 复核（失配即阻断，不复用旧结论）；非受管变更换会话后重跑 `discover`/`freeze` 核对（禁止反解析 Markdown 表格）。Standards 与 Spec Fidelity 并行，互不读取对方报告。主会话经同版 `freeze` 与每批次动态防闭合围栏按最小职责裁剪分发脱敏事实（Standards 只取明文硬约定且不把风格偏好升为硬约定，Spec Fidelity 只取已确认业务规则与场景），连同 skill 路径、变更路径、同一基线、独立角色规则（`roles/standards.md`、`roles/spec-fidelity.md`）和适当的旧轴历史一并交付。环境不支持子 agent 时依次执行并标明「顺序执行（独立性降级）」。
### Step 3 — 发布并核对

按 `../openspec-technical-review/shared/artifact-publication.md` 用 `opsx quality-publish` 汇总双轴（命中项目知识时传入受控 `projectKnowledge` 写入独立 `## 项目知识输入` 节与 `qualityReview.projectKnowledge` 槽位，沿用 Spec Fidelity 时执行对称一致性校验），核对固定指纹。旧格式报告和增量沿用按 `shared/dual-axis-review.md`。运行 `implementation-gate.mjs review` 核对结果。Sonar 已配置时执行 `shared/sonar-scan.md`。
### Step 6 — 处理未闭环问题

依据 `shared/dual-axis-review.md`「动作类别」核对开放 Blocker、Major 和列为条件的 Minor，并询问用户。来自 Major 的未处理条件视同 Blocker；来自 Minor 的条件只询问，不阻断归档。无需新一轮时也执行已选方案的闭环检查，不生成新基线。

`fix-code` 或 `add-task` 需要代码任务。有技术评审时经 `/opsx:update` 同批写入修复任务与条件落点登记。无技术评审时增加未勾选任务。`add-task` 写实现决定。`fix-wording` 经 `/opsx:update` 修改措辞。`update-design` 按共用规则处理接受风险、收窄范围、改变技术决策和误报。仅按用户实际决定留痕，开放 Blocker 保持阻断。分档问题和理由见 `../openspec-technical-review/shared/finding-card.md` 与 `../openspec-technical-review/shared/user-prompt-contract.md`。

确认受管修复前，在表的落点列或单项配套说明中列出问题、位置、任务 ID 和完整未勾选任务块（含完成标准）。新切片还要列出标题、依赖、Seam 和证据路径。以用户最后明确回复为准；无法核实时补问。按原顺序用 `quality-publish` 提交各轴 `decisions`，不删除旧决定。来源写 `整表确认，交互会话：回复 3` 或 `AskUserQuestion，交互会话：回复 4`，冒号后填能唯一定位本次回复的出处。重发沿用原出处，改判、重开或换任务后重新选择须用新出处。

修复依据写 `理由；新增关联任务 T1.2、T2.1；任务 SHA-256：<摘要>`。按列出顺序取各任务块，含缩进正文。新切片头及分隔空行归入该切片首项。换行转 LF，各块只去除末尾换行，再用单个 LF 连接，按 UTF-8 计算 SHA-256。发布时 CLI 附上当前发现原文摘要。旧行缺摘要时先核对原回复再提交。由 `/opsx:update` 对照原文写入，按 `artifact-publication.md` 登记。Sonar 不进入具名修复登记。
## 产物的 git 归属

不执行 `git add` 或 `git commit`。项目 `.gitignore` 忽略 `openspec/` 时，不得用 `git add -f` 加入产物。是否提交由用户决定。
