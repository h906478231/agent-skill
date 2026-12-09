---
name: "OPSX: Update"
description: Update a change - revise existing planning artifacts and keep them coherent (Experimental)
allowed-tools: Bash(openspec:*)
category: Workflow
tags: [workflow, artifacts, experimental]
---

Revise a change's existing planning artifacts and keep them coherent. Never edit code.

**Store selection:** If the user names a store (a store is a standalone OpenSpec repo registered on this machine) or the work lives in one, run `openspec store list --json` to discover registered store ids, then pass `--store <id>` on the commands that read or write specs and changes (`new change`, `status`, `instructions`, `list`, `show`, `validate`, `archive`, `doctor`, `context`). Other commands do not take the flag. Hints printed by commands already carry the flag; keep it on follow-ups. Without a store, commands act on the nearest local `openspec/` root.

**Input**: Optionally specify a change name after `/opsx:update` (e.g., `/opsx:update add-auth`). If omitted, check if it can be inferred from conversation context. If vague or ambiguous you MUST prompt for available changes.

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
   - Read the artifact(s) the request touches and the change's other existing artifacts.
   - Apply the requested edit. Then check every other existing artifact against it - in ANY direction: an edit to a later artifact may require revising an earlier one, not only the other way around. Build order is a useful reading order, not a constraint on which artifacts may be revised.
   - Note everything that is now inconsistent, missing, or contradictory.
   - When the revised artifact is `proposal.md` or `design.md`, keep the repository-mandated blocks intact and compliant: proposal 的「第一性原理分析」区块、design 的「候选方案交叉验证矩阵」（分级判据见 `cross-validation.md`：L2/L3 至少 2 个候选，L0/L1 允许单一方案 + 不选其他方案的理由）与（L2/L3）「测试 Seam 决策」区块。规则在 skill `openspec-explore` 的 `shared/`（找不到时用 Glob 搜 `**/openspec-explore/shared/<file>.md`）：`first-principles.md`、`cross-validation.md`、`seam-decisions.md`。若某次修改会让这些区块缺失或不满足判据，等于把变更退回 Phase 1/2，必须向用户说明后再改，不得静默放行。
   - 修改 `tasks.md` 时（本仓自加），新增与修改的任务按 skill `openspec-propose` 的 `shared/task-slicing.md`「勾选项只写归档前能完成的工作」的四条标准与「排除清单」逐项自查：命中清单的内容不写成勾选项，写到对应去处；一项任务含两类内容时拆开写。
   - Revise only files that already exist (`existingOutputPaths`). Do NOT create artifacts that don't exist yet, and do NOT invent new files under a glob artifact - note them and point the user to `/opsx:propose` to create them.
   - If the change is already coherent, say so and make no edits.

   **MVP 锁对比（本仓自加，非上游原文）** —— `proposal.md` 有「MVP 锁」一节时，写入任何修改之前按 skill `openspec-explore` 的 `shared/mvp-lock.md`「写入前对比」逐项对比；超出的部分不写入，单独询问用户并列出差异。与「范围扩展拆分提示」分别判断。

   **范围扩展拆分提示（本仓自加）** —— `tasks.md` 开头有 `基线任务数：N（…首次 apply）` 行时，写入修改前按 skill `openspec-update-change`「范围扩展拆分提示」核对计数、触发条件、提示与记录；没有基线任务数行、有 `首版规模` 行时（apply 之前），修改后的 `design.md` 行数或 checkbox 数大于首版的 2 倍也用同一弹窗提示，选项标签按 skill `openspec-technical-review` 的 `shared/user-prompt-contract.md` 写，本例后果行写出两种选择的代价。只提示，不阻断。

5. **Confirm and apply, one artifact at a time**
   - Show each proposed revision and why. Write only after the user confirms.
   - If the user rejects a revision, do not write it - leave that artifact unchanged.
   - When a substantial rewrite is needed, get that artifact's rules and template first:
     ```bash
     openspec instructions <artifact-id> --change "<name>" --json
     ```

   **定稿前修复 Blocker**：修改设计前按 `openspec-technical-review/shared/gate-policy.md` 第 5 节「定稿前闭环 Blocker 的减法对比」处理。

   **受保护的规划登记**：与汇总登记同批写入的规划先准备候选；用户确认后通过 `openspec-technical-review/scripts/review-write.mjs` 的 `publish` 一次完成，不直接修改文件。按技术评审 `gate-policy.md` 第 4 节复核版本、先阻断，再替换规划与汇总。

   **规划登记（本仓自加）** —— 对首次定稿前已选修复的条件落点、运行假设的变更以及定稿后的规划修改，按 `openspec-technical-review/shared/gate-policy.md` 第 5 节新增一行登记，写明规划档位；与规划通过共用入口同批写入。写入前保留修改前内容；写入后按第 5 节逐处对照全部差异与登记，核对通过才记录已核对版本。只在本次登记了方案变更时，在 `tasks.md` 写「规划更新内容仍待技术评审和人工确认」，并提示重走受影响维度；不修改签字行。运行假设按 `openspec-explore/shared/operating-assumptions.md` 判定修改方向：放宽（含同批既有收窄又有放宽或方向无法判断）时，该批相关修改均登记为方案变更，优先于条件落点；保持 `BLOCKED`，全量重审前不得定稿。措辞与收窄只能由用户选择：请用户选择时显示原值、新值与所依据的方向判据行；措辞登记为措辞，收窄登记为范围收窄（修复 Major 且不超出条件原文时为条件落点），不重走；登记行「说明」的写法见 `openspec-explore/shared/operating-assumptions.md`「修改运行假设」。首次定稿前按原条件逐处核对并记已核对版本，不填写定稿轮，不替换原始评审输入与登记基线。 quality 收尾中用户对 A、B、C1 选择 `修复`、且变更有 `review-summary.md` 时，同批写入修复任务并登记为条件落点，「说明」写「用户选择：quality <finding ID> 修复」；写入内容超出该 finding 的「建议修复」时按第 5 节判据判档。

   修改 `design.md` 时，按 skill `openspec-change-overview` 的 `shared/change-model.md` 更新判定与模型。状态变动或流程变动命中时，同时写「可视化判定」小节与 `change-model` 代码块。两项均未命中时省略代码块，可省略小节。

   **STE 检查（本仓自加，非上游原文）** —— 修改产物后运行 `node <STE> check <changeRoot>`（`<STE>` = skill `openspec-ste` 的 `scripts/ste-lint.mjs`，skill 目录随 agent 而不同；找不到时用 Glob 搜 `**/openspec-ste/scripts/ste-lint.mjs`），按该 skill 的 `shared/gate-check.md` 的「Update」列处理结果；找不到脚本时在输出中写明「STE 检查已跳过：未找到 openspec-ste（<原因>）」，不得静默跳过。

   **变更模型检查（本仓自加，非上游原文）** —— STE 检查之后（没有写入修改时不运行）运行 `node <CM> check <changeRoot>`（`<CM>` = skill `openspec-change-overview` 的 `scripts/change-model.mjs`，skill 目录随 agent 而不同；找不到时用 Glob 搜 `**/openspec-change-overview/scripts/change-model.mjs`）。`design.md` 同时缺少 `change-model` 代码块和「可视化判定」小节时，检查直接返回 `0`。任一项存在时执行适用的检查。退出码按 skill `openspec-ste` 的 `shared/gate-check.md` 的「Update」列处理，与 STE 检查相同；阻断项的修正与其他修改一样经用户确认后写入，重跑到退出码 `0`；修正方式见 skill `openspec-change-overview` 的 `shared/change-model.md`「6 项检查」。找不到脚本时在输出中写明「变更模型检查已跳过：未找到 openspec-change-overview（<原因>）」，不得静默跳过。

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
