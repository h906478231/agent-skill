---
name: openspec-update-change
description: Update an OpenSpec change by revising its existing planning artifacts and keeping them coherent with one another. Use when the user wants to revise a change's plan, fold new decisions into it, or reconcile its artifacts after an edit. Never edits code.
allowed-tools: Bash(openspec:*)
license: MIT
compatibility: Requires openspec CLI.
metadata:
  author: openspec
  version: "1.0"
  generatedBy: "1.6.0"
---

Revise a change's existing planning artifacts and keep them coherent. Never edit code.

**Store selection:** If the user names a store (a store is a standalone OpenSpec repo registered on this machine) or the work lives in one, run `openspec store list --json` to discover registered store ids, then pass `--store <id>` on the commands that read or write specs and changes (`new change`, `status`, `instructions`, `list`, `show`, `validate`, `archive`, `doctor`, `context`). Other commands do not take the flag. Hints printed by commands already carry the flag; keep it on follow-ups. Without a store, commands act on the nearest local `openspec/` root.

**Input**: Optionally specify a change name. If omitted, check if it can be inferred from conversation context. If vague or ambiguous you MUST prompt for available changes.

**项目知识导航（本仓自加）**：按 `../openspec-explore/shared/business-rule-discovery.md` 调用 `<SKILL_DIR>/../openspec-explore/scripts/project-knowledge.mjs`（仅使用本次选定安装绝对路径，缺件即报缺失相对路径并停止，不回退其他副本）先 `discover` 再按需 `freeze` 读取项目声明的相关知识与业务规则；涉及业务规则变化时在更新采纳前提示、写入前复核，无导航小节时不新增门槛。

**Steps**

1. **If no change name provided, prompt for selection**

   Run `openspec list --json` to get available changes sorted by most recently modified. Then use the **AskUserQuestion tool** to let the user select which change to update.

   Present the top 3-4 most recently modified changes as options, showing:
   - Change name
   - Schema (from `schema` field if present, otherwise "spec-driven")
   - Status (e.g., "0/5 tasks", "complete", "no tasks")
   - How recently it was modified (from `lastModified` field)

   Mark the most recently modified change as "(Recommended)" since it's likely what the user wants to update.

   **IMPORTANT**: Do NOT guess or auto-select a change. Always let the user choose.

2. **Get the change's artifacts**
   ```bash
   openspec status --change "<name>" --json
   ```
   Parse the JSON to understand current state. The response includes:
   - `schemaName`: The workflow schema being used (e.g., "spec-driven")
   - `artifacts`: Array of artifacts with their status ("done", "ready", "blocked")
   - `isComplete`: Boolean indicating if all artifacts are complete
   - `planningHome`, `changeRoot`, `artifactPaths`, and `actionContext`: path and scope context. Use these instead of assuming repo-local paths.

   The artifact ids and paths come from the active schema - do NOT assume them, and do NOT branch on hardcoded artifact names. Custom schemas must work unchanged.

   The files to edit are `artifactPaths.<id>.existingOutputPaths` - the concrete files that exist on disk, already glob-expanded for glob artifacts (e.g. `specs/**/*.md`). Do NOT write to `resolvedOutputPath`: for a glob artifact it is still the glob pattern, not a real file.

3. **Understand the request**
   - If the user asked for a specific revision ("the design now uses X"), that is the starting edit.
   - If they only said "update" / "make this coherent", treat it as a coherence review: read the existing artifacts and check them against each other for contradictions, gaps, and duplication.

4. **Read and reconcile**
   - 写入前通读现有规划，按 `../openspec-explore/shared/first-principles.md` 双向核对规则、场景、机制必要性与验收任务，免审也须补齐阻断缺口。
   - Apply the requested edit. Then check every other existing artifact against it - in ANY direction: an edit to a later artifact may require revising an earlier one, not only the other way around. Build order is a useful reading order, not a constraint on which artifacts may be revised.
   - Note everything that is now inconsistent, missing, or contradictory.
   - When the revised artifact is `proposal.md` or `design.md`, keep the repository-mandated blocks intact and compliant: proposal 的「第一性原理分析」区块、design 的「候选方案交叉验证矩阵」（分级判据见 `cross-validation.md`：L2/L3 至少 2 个候选，L0/L1 允许单一方案 + 不选其他方案的理由）与（L2/L3）「测试 Seam 决策」区块。规则见 `../openspec-explore/shared/first-principles.md`、`cross-validation.md`、`seam-decisions.md`。若某次修改会让这些区块缺失或不满足判据，等于把变更退回 Phase 1/2，必须向用户说明后再改，不得静默放行。
   - 修改 `design.md` 时，按 `../openspec-explore/shared/operating-assumptions.md` 核对「运行假设」。
   - 修改 `tasks.md` 时（本仓自加，非上游原文），新增与修改的任务按 `../openspec-propose/shared/task-slicing.md`「勾选项只写归档前能完成的工作」的四条标准与「排除清单」逐项自查：命中清单的内容不写成勾选项，写到对应去处；一项任务含两类内容时拆开写。
   - Revise only files that already exist (`existingOutputPaths`). Do NOT create artifacts that don't exist yet, and do NOT invent new files under a glob artifact - note them and point the user to `/opsx:propose` to create them.
   - If the change is already coherent, say so and make no edits.

   **MVP 锁对比（本仓自加，非上游原文）** —— `proposal.md` 有「MVP 锁」一节时，写入任何修改之前按 `../openspec-explore/shared/mvp-lock.md`「写入前对比」逐项对比；超出的部分不写入，单独询问用户并列出差异。与「范围扩展拆分提示」分别判断。

   **范围扩展拆分提示（本仓自加，非上游原文）** —— `tasks.md` 开头有 `基线任务数：N（YYYY-MM-DD 首次 apply）` 时，update 写入修改前取拟写清单的 checkbox 总数 T，apply 续跑取当前清单的总数 T。满足以下任一条件时，用 AskUserQuestion 提示拆分：
   - `T − N − E > N × 50%`。E 只计能证实在首次 apply 后新增、只修本变更原范围内的问题、且用户明确选择每项修复的质量评审任务。每个 checkbox 最多扣一次，已勾选与未勾选同判。证据不足、内容不符或混有未经选择的修改时照常计入；不能只凭任务名称或问题编号排除。
   - 新增一个能力（`specs/` 下新的 capability）；
   - 新增一个顶层模块（如迁移模块、新服务）。

   对 quality 直接增加的修复任务，对照 `discussion-log.md` 中可定位到用户选修复的出处、问题编号（Sonar 用规则与位置）和对应任务。有技术评审且质量修复经 update 写入时，apply 续跑必须核对 `review-summary.md` 的条件落点登记：关联问题、任务落点和「用户选择：quality <finding ID> 修复」。登记缺失或不对应时照常计入；登记不能定位回复时，`discussion-log.md` 只补回复出处，不能代替登记。update 写入前直接核对用户回复和拟写任务，拟写登记不能代替用户回复。

   例：N=1 时新增 1 项有记录的原范围修复不提示，新增 1 项普通任务或缺证据的修复仍提示；N=2 时新增 1 项普通任务恰为 50% 不提示。这里只调整任务数判据；新增能力、顶层模块仍独立判断，不改变任务进度、MVP 锁、规划档位或重走技术评审规则。

   选项固定为「创建变更（推荐）」和「继续当前变更」。选项标签按 `../openspec-technical-review/shared/user-prompt-contract.md`「非评审弹窗选项后果表」写。选「创建变更」时，不写入扩展部分，建议 `/opsx:propose <新变更名>`，只在当前变更中保留与原范围相关的修改。两种选择都追加到变更目录的 `discussion-log.md`（格式见 `../openspec-discussion-sync/SKILL.md`）：日期、触发条件（数字或新增的能力 / 模块）、用户选择。阈值只用于提示，不阻断。

   apply 之前，`tasks.md` 没有基线任务数行、有 `首版规模：design.md <N> 行，任务 <M> 项（YYYY-MM-DD propose）` 行时：写入任何修改之前，比较修改后的 `design.md` 行数与 checkbox 数，任一项大于首版的 2 倍时用同一弹窗提示，只提示不阻断。问题文字写出首版与修改后的规模；本例后果行写出代价：`创建变更` 写移出部分从 propose 开始、本变更预计多 0 轮；`继续当前变更` 写修改后的任务数，有 `review-summary.md` 时写「到第 3 轮冻结前预计再审 <3 − 已完成轮数，至少 1> 轮」，没有时写「不涉及评审」。两种行都没有时跳过本检查。

5. **Confirm and apply, one artifact at a time**
   - Show each proposed revision and why. Write only after the user confirms.
   - If the user rejects a revision, do not write it - leave that artifact unchanged.
   - When a substantial rewrite is needed, get that artifact's rules and template first:
     ```bash
     openspec instructions <artifact-id> --change "<name>" --json
     ```

   **定稿前修复 Blocker**：修改设计前按 `../openspec-technical-review/shared/gate-policy.md` 第 5 节「定稿前闭环 Blocker 的减法对比」处理。

   **已有免审依据失效**：更新前先确认允许记录差异。用 `review-write.mjs publish` 传入原 `expected` 快照、`previous` 和仅含 `proposal.md` 的 `planning`。先写已知差异、脱敏出处、版本及待查范围，确认 `pre-review` 为 `invalid` 再暂停。失败或交错时重读，不覆盖新版本、不重复追加；未写入不能声称已阻止其他入口。恢复先补查，不能只换哈希。

   **旧变更受保护的规划登记**：与汇总登记同批写入的规划先准备候选；用户确认后通过 `../openspec-technical-review/scripts/review-write.mjs` 的 `publish` 一次完成，不直接修改文件。按技术评审 `gate-policy.md` 第 4 节复核版本、先阻断，再替换规划与汇总。

   **受管变更**：按 `../openspec-technical-review/shared/artifact-publication.md` 用 `opsx diff-check` 登记定稿后的规划修改。首次批准、技术条件、补任务与其他非纯修复仍由负责人运行 `opsx approve`，方案变更先重审。对照用户实际回复及已提交双轴报告的末次修复决定，一次写入已确认的完整任务块，再用 `--tier condition-landing --batch` 登记，单项也可用原命令。只对已批准方案下连续核实的纯代码修复（`auto-verified`）免重签。非方案登记连续且评审范围不变时无需重跑分级，待批项仍须终端批准。

   **旧变更规划登记**：对首次定稿前已选修复的条件落点、运行假设的变更以及定稿后的规划修改，按 `../openspec-technical-review/shared/gate-policy.md` 第 5 节新增一行登记，写明规划档位；与规划通过共用入口同批写入。写入前保留修改前内容；写入后按第 5 节逐处对照全部差异与登记，核对通过才记录已核对版本。只在本次登记了方案变更时，在 `tasks.md` 写「规划更新内容仍待技术评审和人工确认」，并提示重走受影响维度；不修改签字行。运行假设按 `../openspec-explore/shared/operating-assumptions.md` 判定修改方向：放宽（含同批既有收窄又有放宽或方向无法判断）时，该批相关修改均登记为方案变更，优先于条件落点；保持 `BLOCKED`，全量重审前不得定稿。措辞与收窄只能由用户选择：请用户选择时显示原值、新值与所依据的方向判据行，问题文字与选项按 `../openspec-technical-review/shared/user-prompt-contract.md` 写；措辞登记为措辞，收窄登记为范围收窄（修复 Major 且不超出条件原文时为条件落点），不重走；登记行「说明」的写法见 `../openspec-explore/shared/operating-assumptions.md`「修改运行假设」。首次定稿前按原条件逐处核对并记已核对版本，不填写定稿轮，不替换原始评审输入与登记基线。 quality 收尾中用户对修代码、补任务选择 `修复`、且变更有 `review-summary.md` 时，同批写入修复任务并登记为条件落点，「说明」写「用户选择：quality <finding ID> 修复」；写入内容超出该 finding 的「建议修复」时按第 5 节判据判档。

   修改 `design.md` 时，按 `../openspec-change-overview/shared/change-model.md` 更新判定与模型。状态变动或流程变动命中时，同时写「可视化判定」小节与 `change-model` 代码块。两项均未命中时省略代码块，可省略小节。

   **STE 检查（本仓自加，非上游原文）** —— 修改产物后运行 `node <STE> check <changeRoot>`（`<STE>` = `../openspec-ste/scripts/ste-lint.mjs`，相对本 SKILL.md 解析；读不到时 Glob 搜 `**/openspec-ste/scripts/ste-lint.mjs`），按 `../openspec-ste/shared/gate-check.md` 的「Update」列处理结果；找不到脚本时在输出中写明「STE 检查已跳过：未找到 openspec-ste（<原因>）」，不得静默跳过。

   **变更模型检查（本仓自加，非上游原文）** —— STE 检查之后（没有写入修改时不运行）运行 `node <CM> check <changeRoot>`（`<CM>` = `../openspec-change-overview/scripts/change-model.mjs`，相对本 SKILL.md 解析；读不到时 Glob 搜 `**/openspec-change-overview/scripts/change-model.mjs`）。`design.md` 同时缺少 `change-model` 代码块和「可视化判定」小节时，检查直接返回 `0`。任一项存在时执行适用的检查。退出码按 `../openspec-ste/shared/gate-check.md` 的「Update」列处理，与 STE 检查相同；阻断项的修正与其他修改一样经用户确认后写入，重跑到退出码 `0`；修正方式见 `../openspec-change-overview/shared/change-model.md`「6 项检查」。找不到脚本时在输出中写明「变更模型检查已跳过：未找到 openspec-change-overview（<原因>）」，不得静默跳过。

   **重新判定**：实质变化按 `../openspec-technical-review/shared/gate-levels.md` 核对事实后用 `opsx check-plan <change> --pre-review` 重提 `overview.md` 分级行，受管时最后提交 `.opsx/state.json`。已有汇总不得改走免审；仅收窄至零新增角色时沿用原必评记录核对剩余条件，仍需批准。任何规划正文修改（含 `diff-check` 非方案登记，仅排除 `tasks.md` 勾选进度变化）或默认判定变化都会使旧的评审跳过决定（`review-decisions.json`）立即失效，更新后只重核本变更的阶段决定和下一步，不沿用失效跳过或自动代为重新登记。

   **遗留问题承接范围变动与业务场景提醒（本仓自加）**：若当前规划库存在 `openspec/backlog/`，更新前只读提示与本次场景相关的业务条件（原文置入不可信数据包裹块请用户核对）。当本次更新移除了修复承接变更 `tasks.md` 中某遗留问题的全部关联任务时，先按本 skill 既有规则登记规划修改，**不得**在本步骤自动改写 `openspec/backlog/` 记录状态（保持 `fixing` 防止另一会话重复承接）；待规划更新完成后提示用户通过 `/opsx:backlog` 核验任务移除与规划登记，再明确记为已延期、不再处理或回到待处理。

6. **Point to the next step (guidance only - NEVER act on it)**
   - Artifacts still missing -> suggest `/opsx:propose` to create them.
   - Change already implemented (tasks checked off / already applied) -> the code may no longer match the revised plan; suggest `/opsx:apply` to carry the delta into code.
   - Everything done and implemented -> suggest `/opsx:archive`.

**Output**

After each invocation, show:
- Which artifacts were revised (and which proposed revisions were rejected)
- Anything deferred to `/opsx:propose` (not-yet-created artifacts or files)
- Where the change stands and the recommended next command

**Guardrails**
- Planning artifacts only - NEVER edit implementation code. If the revised plan implies code changes, stop and point to `/opsx:apply`.
- Use the artifact ids and paths reported by `openspec status`; never branch on hardcoded artifact names.
- Edit only the concrete files in `existingOutputPaths`; never write to a glob `resolvedOutputPath`.
- Do not advance the build frontier: no new artifacts, no new files under glob artifacts - that is `/opsx:propose`'s job.
- Confirm every edit with the user before writing.
- If the request changes the change's *intent* rather than refining it, recommend starting fresh with a new change via `/opsx:propose` (the "Update vs. Start Fresh" heuristic).
