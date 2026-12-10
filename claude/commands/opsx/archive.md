---
name: "OPSX: Archive"
description: Archive a completed change in the experimental workflow
allowed-tools: Bash(openspec:*)
category: Workflow
tags: [workflow, archive, experimental]
---

Archive a completed change in the experimental workflow.

**Store selection:** If the user names a store (a store is a standalone OpenSpec repo registered on this machine) or the work lives in one, run `openspec store list --json` to discover registered store ids, then pass `--store <id>` on the commands that read or write specs and changes (`new change`, `status`, `instructions`, `list`, `show`, `validate`, `archive`, `doctor`, `context`). Other commands do not take the flag. Hints printed by commands already carry the flag; keep it on follow-ups. Without a store, commands act on the nearest local `openspec/` root.

**Input**: Optionally specify a change name after `/opsx:archive` (e.g., `/opsx:archive add-auth`). If omitted, check if it can be inferred from conversation context. If vague or ambiguous you MUST prompt for available changes.

**Steps**

1. **If no change name provided, prompt for selection**

   Run `openspec list --json` to get available changes. Use the **AskUserQuestion tool** to let the user select.

   未指定变更时只列活跃变更。用户明确指定已归档变更及同步续办时，定位唯一的已归档目录及其 `archive-sync.md`，按 `openspec-technical-review/shared/phase6-verification.md` 直接续办；不进入普通归档或外部步骤。
   Include the schema used for each change if available.

   **IMPORTANT**: Do NOT guess or auto-select a change. Always let the user choose.

2. **Check artifact completion status**

   Run `openspec status --change "<name>" --json` to check artifact completion.

   Parse the JSON to understand:
   - `schemaName`: The workflow being used
   - `planningHome`, `changeRoot`, `artifactPaths`, and `actionContext`: path and scope context
   - `artifacts`: List of artifacts with their status (`done` or other)

   **If any artifacts are not `done`:**
   - Display warning listing incomplete artifacts
   - Prompt user for confirmation to continue
   - Proceed if user confirms

3. **Check task completion status**

   Read the tasks file (typically `tasks.md`) to check for incomplete tasks.

   Count tasks marked with `- [ ]` (incomplete) vs `- [x]` (complete).

   **If incomplete tasks found:**
   - Display warning showing count of incomplete tasks
   - Prompt user for confirmation to continue
   - Proceed if user confirms

   **If no tasks file exists:** Proceed without task-related warning.

4. **Assess delta spec sync state**

   **主规格模式（本仓自加）**：按 skill `openspec-technical-review` 的 `shared/specs-mode.md` 从 `planningHome.root` 读取 `specs_mode`。

   - `local`：跳过主规格差异比较与同步询问。照常完成归档前置校验，第 5 步向 `review-write.mjs archive` 传入 `sync: { choice: "not-needed", reason: "specs_mode: local" }`。
   - `tracked`：执行下方的规格同步评估。

   Use `artifactPaths.specs.existingOutputPaths` from status JSON to check for delta specs. If none exist, proceed without sync prompt.

   **If delta specs exist:**
   - Compare each delta spec with its corresponding main spec at `openspec/specs/<capability>/spec.md`
   - Determine what changes would be applied (adds, modifications, removals, renames)
   - Show a combined summary before prompting

   **Prompt options:**
   - If changes needed: "Sync now (recommended)", "Archive without syncing"
   - If already synced: "Archive now", "Sync anyway", "Cancel"

   只预览差异并取得本次选择，保留已确认的增量及主规格写前与目标版本，不写主规格。跳过且仍有差异时记用户理由。问题文字中的预拟跳过理由与选项标签按 skill `openspec-technical-review` 的 `shared/user-prompt-contract.md` 写。见 `openspec-technical-review/shared/phase6-verification.md`「归档后同步与独立同步」。

**归档前置校验（本仓自加，非上游原文）**

在 Step 5 移动目录之前必须检查下列项，任一不通过时**拒绝归档**（不是告警后继续）：

- **任务扫描**（在第 4 步询问之前执行，也在其他各项之前，只列出，不阻断归档）：在变更的 `tasks.md` 中运行 `grep -n '归档前' <changeRoot>/tasks.md | grep -v '归档前置'` 与 `grep -nE '未运行|没有运行' <changeRoot>/tasks.md`。有结果时，在本次归档的第一个询问（旧变更的「验证已通过」确认，或第 4 步规格同步的选择）的问题文字中，在其他内容之前逐行写出 `tasks.md:<行号>` 与原文（超过 10 行时只写前 10 行并写出总行数），并加选项 `停止归档`；本次归档没有询问时，移动之前单独询问一次，选项为 `继续归档` 与 `停止归档`。用户选 `停止归档` 时不移动；选其他选项时照常归档，归档摘要写出列出的行数与行号。没有结果时不写这一项，询问不变。
- **技术评审签字**：若 `review-summary.md` 存在，必须有 `Technical Review Approved:` 签字行；缺签字或裁决为 BLOCKED 时拒绝。
- **未闭环 Blocker**：`review-summary.md` 的「已确认风险详细清单」中未闭环 Blocker 必须为 0（闭合判定见 skill `openspec-technical-review` 的 `shared/closed-loop-verification.md`）。
- **代码质量评审（历史变更）**：若存在 `review/code-quality.md`，结论不得为「打回」，未闭环 Blocker 必须为 0。
- **双轴评审与切片证据**：运行 skill `openspec-technical-review` 的 `scripts/implementation-gate.mjs archive <changeRoot>`，退出码非 0 即拒绝归档，并列出 `blockers`（任一轴未闭环 Blocker、MVP 与 L2/L3 缺少或不一致的评审报告、缺失 / 不完整 / 失败 / 过期的切片证据，以及 `verify 报告：` 开头的阻断项：verify 结论为 `FAIL`、`Critical-Count` 大于 0 或字段无法识别）；`notes` 中的不适用理由、待环境补测切片（负责人、补测计划）与 verify 旧报告的说明写入归档摘要，待环境补测不阻断。完整口径见该 skill 的 `shared/implementation-gate-check.md`「Archive」一节，历史变更不追溯。
- **Phase 6 验证**：读取最近一次 `/opsx:verify` 报告 `<changeRoot>/verification.md`，不读对话；没有该文件时拒绝归档，提示先运行 `/opsx:verify`。旧变更例外：没有该文件，并且门禁 `facts` 的 `verification.predatesVerifyRule` 为 `true`（`.openspec.yaml` 的 `created` 早于 2026-10-23）时，不拒绝归档，用一次询问取得用户「验证已通过」的明确确认：问题文字写出变更名、`created` 与分界日期，选项为 `验证已通过`（继续归档）与 `先运行 /opsx:verify`（停止归档）；用户原话写入 `discussion-log.md`，其他前置校验照常执行。报告的 CRITICAL 项必须已清零：报告写有 `Verify-Verdict` 与 `Critical-Count` 时，门禁已按两个字段阻断，这里是第 2 道检查，字段写 `PASS` 与 `0`、正文却列出 CRITICAL 时拒绝归档，提示重跑 `/opsx:verify`；没有结论字段的旧报告照旧读取正文确认。「评审条件」小节不得有未闭环的条件（条件对应已勾选的任务、写明条件的 `<文件>:<行号>` 或未撤销的有效处理记录），有未闭环条件时拒绝归档并写出条件编号。`overview.md` 的 `⚠️ 未落地` 行不作为归档依据。
- **验证结论留痕**：把 `verification.md` 的 `Fingerprint`、`Verify-Verdict`、`Critical-Count` 与 Final Assessment 写入归档摘要；没有结论字段的旧报告写「旧格式，没有结论字段」。旧变更写「旧变更，没有 verification.md，用户确认验证已通过：<原话>」。

阶段顺序与门禁口径的唯一事实源见 skill `openspec-technical-review` 的 `shared/phases.md`。

5. **在同一次保护内最后复核并移动**

   按 `openspec-technical-review/shared/phase6-verification.md` 的共用规则调用 `review-write.mjs archive`。复用通过前置校验的快照，重新核对报告版本及 verify 同范围的实现指纹、条件和有效处理记录。失败不移动、不开始同步，成功才在保护内写所需记录并移动，不另行 `mv`。旧变更按前置校验取得用户确认后，请求带 `legacyVerification`（用户原话），脚本只在没有 `verification.md` 并且是旧变更时免去 verify 报告核对。 本仓默认归档目标在 `openspec/changes/archive/`；独立规划仓沿用 `planningHome.changesDir`。

6. **Display summary**

   移动成功并释放保护后，仅在 `sync.choice` 为 `"sync"` 时调用 `review-write.mjs resume-sync`。已归档的同步续办按 `openspec-technical-review/shared/phase6-verification.md` 直接续办，只同步，不重复移动、不做归档后外部步骤。

   Show archive completion summary including:
   - Change name
   - Schema that was used
   - Archive location
   - 主规格状态：已同步、不需同步、未选择同步或待补同步
   - `local` 模式下写「不需同步（`specs_mode: local`）」。归档与复制回主检出均不写主规格
   - Implementation gate result: passed, or the "不适用" reasons from `archive` notes（本仓自加）
   - Note about any warnings (incomplete artifacts/tasks)

7. **归档后：完成清单（本仓自加，非上游原文）**

   只在第 5 步移动目录成功之后执行；归档前置校验拒绝归档时不生成完成清单。按 skill `openspec-change-recap` 的「生成：一个子 agent」为刚归档的变更生成 `<archive>/YYYY-MM-DD-<name>/recap.md`（读取 skill `openspec-change-recap` 的 `SKILL.md`，skill 目录随 agent 而不同；找不到时用 Glob 搜 `**/openspec-change-recap/SKILL.md`；格式与内容来源见该 skill 的 `shared/recap-format.md`）：

   - 由一个子 agent 生成，主会话只接收结论。子 agent 只创建或覆盖该变更归档目录中的 `recap.md`，归档目录中的其他文件只读，除 `recap.mjs list` 外不运行命令，不运行 git 命令，不向用户提问。修正一次、主会话直接生成时范围相同。
   - 主会话运行 `node <RECAP> check <recap.md 的路径>`（`<RECAP>` = skill `openspec-change-recap` 的 `scripts/recap.mjs`；找不到时用 Glob 搜 `**/openspec-change-recap/scripts/recap.mjs`），在第 6 步的总结之后显示 `recap.md` 的路径与输出 JSON 中 `header.summary` 的摘要，不读取 `recap.md` 全文。退出码为 `1` 时把 `blocking` 交给同一个子 agent 修正一次。
   - 子 agent 失败，或修正一次后 `check` 退出码仍为 `1` 时，**不回退归档**，变更留在归档目录：显示告警与 `/opsx:recap <name>`，提示用户重新生成。
   - git 边界：本步不执行 `git add` 或 `git commit`。项目 `.gitignore` 忽略 `openspec/` 时，不得用 `git add -f` 加入产物。是否提交由用户决定。`check` 的 `warnings` 中的 git 告警只原样显示建议规则，不修改 `.gitignore`。
   - 本步不阻断归档，也不改变第 6 步的门禁结论。

8. **归档后：云舟任务（本仓自加，非上游原文）**

   归档成功、并且变更关联了云舟任务时（变更名为 `yunzhou-<taskId>`，或 `proposal.md` 有一行 `云舟任务：<taskId>`），读取 skill `openspec-archive-change` 的 `shared/yunzhou-task-completion.md`（skill 目录随 agent 而不同；找不到时用 Glob 搜 `**/openspec-archive-change/shared/yunzhou-task-completion.md`），按其步骤执行：用户确认后才把任务标记为完成，并回读确认。没有关联时跳过本步，不询问。

9. **归档后：复制回主检出与移交事项检查（本仓自加，非上游原文）**

   归档成功后，读取 skill `openspec-archive-change` 的 `shared/worktree-copy-back.md`（skill 目录随 agent 而不同；找不到时用 Glob 搜 `**/openspec-archive-change/shared/worktree-copy-back.md`），按其规则执行：在工作树中归档且归档目录不被 git 跟踪时，把归档目录复制回主检出。仅在已同步时按规则复制未被 git 跟踪的主规格。复制前后核对，有冲突时停止写入并询问用户。检查交给其他变更的事项是否写入对方提案，没有时在摘要中提示。

**Output On Success**

```
## Archive Complete

**Change:** <change-name>
**Schema:** <schema-name>
**Archived to:** the archive path derived from `planningHome.changesDir`/YYYY-MM-DD-<name>/
**Specs:** ✓ Synced to main specs

All artifacts complete. All tasks complete.
```

**Output On Success (No Delta Specs)**

```
## Archive Complete

**Change:** <change-name>
**Schema:** <schema-name>
**Archived to:** the archive path derived from `planningHome.changesDir`/YYYY-MM-DD-<name>/
**Specs:** No delta specs（`local` 模式时写「不需同步（specs_mode: local）」）

All artifacts complete. All tasks complete.
```

**Output On Success With Warnings**

```
## Archive Complete (with warnings)

**Change:** <change-name>
**Schema:** <schema-name>
**Archived to:** the archive path derived from `planningHome.changesDir`/YYYY-MM-DD-<name>/
**Specs:** Sync skipped (user chose to skip)

**Warnings:**
- Archived with 2 incomplete artifacts
- Archived with 3 incomplete tasks
- Delta spec sync was skipped (user chose to skip)

Review the archive if this was not intentional.
```

**Output On Success (Main Spec Sync Pending)**

```
## Archive Complete (main spec sync pending)

**Change:** <change-name>
**Schema:** <schema-name>
**Archived to:** the archive path derived from `planningHome.changesDir`/YYYY-MM-DD-<name>/
**Specs:** 待补同步（<原因>）

目录已归档，主规格同步未完成。用 /opsx:archive <change-name> 并指定同步续办；只续办同步，不重复移动。
```

**Output On Error (Archive Exists)**

```
## Archive Failed

**Change:** <change-name>
**Target:** the archive path derived from `planningHome.changesDir`/YYYY-MM-DD-<name>/

Target archive directory already exists.

**Options:**
1. Rename the existing archive
2. Delete the existing archive if it's a duplicate
3. Wait until a different date to archive
```

**Guardrails**
- Always prompt for change selection if not provided
- Use artifact graph (openspec status --json) for completion checking
- Don't block archive on warnings (incomplete artifacts/tasks, skipped delta sync) - just inform and confirm
- **门禁类问题必须阻断，不得只告警**（本仓自加）—— 见上方「归档前置校验」
- Preserve .openspec.yaml when moving to archive (it moves with the directory)
- Show clear summary of what happened
- If sync is requested, use the Skill tool to invoke `openspec-sync-specs` (agent-driven)
- In `tracked` mode, if delta specs exist, always run the sync assessment and show the combined summary before prompting
- **统一 CLI 入口（本仓自加）**：`specs_mode: local` 或无增量规格时可用 `opsx finish <name>` 一键核对门禁并归档；`specs_mode: tracked` 且含增量规格时 `opsx finish` 会安全退出，改由本命令完成主规格合并与归档。
