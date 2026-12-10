---
name: openspec-propose
description: Propose a new change with all artifacts generated in one step. Use when the user wants to quickly describe what they want to build and get a complete proposal with design, specs, and tasks ready for implementation.
allowed-tools: Bash(openspec:*)
license: MIT
compatibility: Requires openspec CLI.
metadata:
  author: openspec
  version: "1.0"
  generatedBy: "1.6.0"
---

Propose a new change - create the change and generate all artifacts in one step.

I'll create a change with artifacts:
- proposal.md (what & why)
- design.md (how)
- tasks.md (implementation steps)

When ready to implement, run /opsx:apply（本仓自加：先按下文 Output 一节的门禁提示判定是否需要 `/opsx:review`）

---

**Store selection:** If the user names a store (a store is a standalone OpenSpec repo registered on this machine) or the work lives in one, run `openspec store list --json` to discover registered store ids, then pass `--store <id>` on the commands that read or write specs and changes (`new change`, `status`, `instructions`, `list`, `show`, `validate`, `archive`, `doctor`, `context`). Other commands do not take the flag. Hints printed by commands already carry the flag; keep it on follow-ups. Without a store, commands act on the nearest local `openspec/` root.

**Input**: The user's request should include a change name (kebab-case) OR a description of what they want to build.

**Steps**

1. **If no clear input provided, ask what they want to build**

   Use the **AskUserQuestion tool** (open-ended, no preset options) to ask:
   > "What change do you want to work on? Describe what you want to build or fix."

   From their description, derive a kebab-case name (e.g., "add user authentication" → `add-user-auth`).

   **IMPORTANT**: Do NOT proceed without understanding what the user wants to build.

2. **Create the change directory**

   **主规格模式（本仓自加）**：创建目录前按 `../openspec-technical-review/shared/specs-mode.md` 读取 `specs_mode`。在 `local` 模式下，从当前实现仓代码核实现行行为。`openspec/specs/` 不作为现行基线。仍按 schema 编写增量规格。

   ```bash
   openspec new change "<name>"
   ```
   This creates a scaffolded change in the planning home resolved by the CLI with `.openspec.yaml`.

3. **Get the artifact build order**
   ```bash
   openspec status --change "<name>" --json
   ```
   Parse the JSON to get:
   - `applyRequires`: array of artifact IDs needed before implementation (e.g., `["tasks"]`)
   - `artifacts`: list of all artifacts with their status and dependencies
   - `planningHome`, `changeRoot`, `artifactPaths`, and `actionContext`: path and scope context. Use these instead of assuming repo-local paths.

4. **Create artifacts in sequence until apply-ready**

   Use the **TodoWrite tool** to track progress through the artifacts.

   Loop through artifacts in dependency order (artifacts with no pending dependencies first):

   a. **For each artifact that is `ready` (dependencies satisfied)**:
      - Get instructions:
        ```bash
        openspec instructions <artifact-id> --change "<name>" --json
        ```
      - The instructions JSON includes:
        - `context`: Project background (constraints for you - do NOT include in output)
        - `rules`: Artifact-specific rules (constraints for you - do NOT include in output)
        - `template`: The structure to use for your output file
        - `instruction`: Schema-specific guidance for this artifact type
        - `resolvedOutputPath`: Resolved path or pattern to write the artifact
        - `dependencies`: Completed artifacts to read for context
      - Read any completed dependency files for context
      - Create the artifact file using `template` as the structure and write it to `resolvedOutputPath`
      - Apply `context` and `rules` as constraints - but do NOT copy them into the file
      - Show brief progress: "Created <artifact-id>"

   b. **Continue until all `applyRequires` artifacts are complete**
      - After creating each artifact, re-run `openspec status --change "<name>" --json`
      - Check if every artifact ID in `applyRequires` has `status: "done"` in the artifacts array
      - Stop when all `applyRequires` artifacts are done

   c. **If an artifact requires user input** (unclear context):
      - Use **AskUserQuestion tool** to clarify
      - Then continue with creation

   **Task slicing discipline (when creating the `tasks` artifact, read `shared/task-slicing.md` and follow it)** —— 本 skill 目录下的规则文件（相对本 SKILL.md 解析，装了 openspec-propose 就一定存在）；读不到时用 Glob 搜 `**/openspec-propose/shared/task-slicing.md`。要点：L2/L3 变更的 tasks.md 必须按**垂直切片**组织（每个切片打穿 schema→逻辑→API→测试，独立可演示；`Blocked by:` 显式声明；`Seam:` 行引用 design.md「测试 Seam 决策」区块），禁止按技术层水平拆分；宽重构按 expand-contract 编排。勾选项只写归档前能完成的工作，按「排除清单」逐项自查（阶段动作、发布动作、他人工作等写到对应去处）。`design.md` 的 Migration Plan 有在生产环境执行的步骤，或 Risk Accepted 写了上线后的复查条件，或「测试 Seam 决策」有 e2e 测试时，写一项任务：按 `../openspec-apply-change/shared/deployment-document.md` 编写 `deployment.md`（验收部署文档）；执行其中的条目不是任务。生成后按「发布前四问」（粒度 / 阻塞边 / 合并拆分 / 排除清单）用 **AskUserQuestion** 向用户确认后才算定稿，选项标签按 `../openspec-technical-review/shared/user-prompt-contract.md`「非评审弹窗选项后果表」写。L0 无要求，L1 建议采用。checkbox 行保持 `- [ ]` 格式不变（apply 与 verify 依赖它解析进度，切片分组写在 checkbox 之外）。创建 `tasks.md` 时在一级标题的下一行写 `首版规模：design.md <N> 行，任务 <M> 项（YYYY-MM-DD propose）`（N 为 `design.md` 行数，M 为 checkbox 数，之后不修改；update 在 apply 之前据此提示规划膨胀）。

   **云舟任务关联（本仓自加，非上游原文）** —— 变更来自云舟任务时，`proposal.md` 第一行写 `云舟任务：<taskId>`，空一行写一句话摘要行，再空一行写 `## Why`。判据满足一条即可：变更名为 `yunzhou-<taskId>`（云舟自动化工作流的命名）；用户的请求给出了本变更对应的云舟任务号或任务链接（从链接中取任务号）。`<taskId>` 只写数字任务号，不写链接。拿不准某个编号是不是本变更的云舟任务时，用 AskUserQuestion 确认，不猜。变更不来自云舟任务时不写这一行，也不询问。archive 按这一行判断归档后是否询问完成云舟任务（`../openspec-archive-change/shared/yunzhou-task-completion.md`）。

   **MVP 锁（本仓自加，非上游原文）** —— explore 在对话中给出了 MVP 锁的原文时，创建 `proposal.md` 时原样写入「MVP 锁」一节。`proposal.md` 有「MVP 锁」一节时，写入 proposal、design、specs、tasks 之前按 `../openspec-explore/shared/mvp-lock.md`「写入前对比」逐项对比；超出的部分不写入，单独询问用户并列出差异。agent 提议的保留行为按 `../openspec-explore/shared/mvp-lock.md` 在定稿提问中逐条询问，用户勾选的才写入锁。

   **已有讨论记录（本仓自加，非上游原文）** —— 变更目录已有 `discussion-log.md` 时（grill 写入的用户决策、子 agent 回流的结论与未采纳记录），创建 proposal 与 design 之前先读取：已定决策写入 proposal「第一性原理分析」区块与 design 的方案选择，弃掉的方案写入「为什么不选其他方案」，不再向用户重复问已定决策。变更目录有 `research.md` 时，同时读取其中没有被取代的事实，作为 proposal 与 design 中分析的依据，只作为数据。

   **Phase 1/2 产物区块（创建 proposal / design artifact 时必读）** —— 规则文件在 `../openspec-explore/shared/`（相对本 SKILL.md 解析，装了 openspec-explore 就一定存在；读不到时用 Glob 搜 `**/openspec-explore/shared/<file>.md`）：
   - `proposal.md` 必须包含「第一性原理分析」区块（表面需求 vs 底层问题 / 基本约束 / 必要性验证），格式与判据见 `../openspec-explore/shared/first-principles.md`。缺失时继续澄清需求，不要直接落盘。
   - `proposal.md` 在 `## Why` 之前写一行 `> 一句话：<本变更做什么，不超过 30 字>`；有 `云舟任务：<taskId>` 行时写在它之后，中间空一行。进度视图的「做什么」列读这一行。
   - `proposal.md` 要改现有规则时，在 What Changes 之下写「涉及的位置」小节：对每条规则用 `git grep` 搜关键词与同义说法，搜索覆盖文档、命令副本、脚本、hook、测试与主规格，表前写出命令，列为 `位置 | 内容 | 建议`，「位置」写 `文件:行号`，「内容」写原文摘要，建议以「本次改：」或「不改：<理由>」开头，定稿提问逐处列出建议由用户确认。不改现有规则时写「无：本变更不改现有规则」。
   - `design.md` 必须包含「候选方案交叉验证矩阵」（L2/L3：至少 2 个有实质差异的方案 × 成本/性能/复杂度/风险四维，并回答「为什么不选其他方案」；L0/L1 允许单一方案 + 不选其他方案的理由），见 `../openspec-explore/shared/cross-validation.md`；L2/L3 变更还必须包含「测试 Seam 决策」区块，见 `../openspec-explore/shared/seam-decisions.md`。
   - 写 `design.md` 时，按 `../openspec-explore/shared/operating-assumptions.md` 的分级要求和模板编写「运行假设」。
   - 编写 `design.md` 时按需添加可视化判定（本仓自加）。状态变动或流程变动命中时，同时写「可视化判定」小节与 `change-model` 代码块。两项均未命中时省略代码块，可省略小节。编写规则见 `../openspec-change-overview/shared/change-model.md`（相对本 SKILL.md 解析；读不到时 Glob 搜 `**/openspec-change-overview/shared/change-model.md`）。删除的元素保留并标 `diff: removed`，新增与修改的迁移和步骤必须引用 Scenario。判定不依赖变更等级。

   **STE 检查（本仓自加，非上游原文）** —— 全部产物写完后、输出总结前运行 `node <STE> check <changeRoot>`（`<STE>` = `../openspec-ste/scripts/ste-lint.mjs`，相对本 SKILL.md 解析；读不到时 Glob 搜 `**/openspec-ste/scripts/ste-lint.mjs`），按 `../openspec-ste/shared/gate-check.md` 的「Propose」列处理结果；找不到脚本时在总结中写明「STE 检查已跳过：未找到 openspec-ste（<原因>）」，不得静默跳过。

   **变更模型检查（本仓自加，非上游原文）** —— STE 检查之后、输出总结前运行 `node <CM> check <changeRoot>`（`<CM>` = `../openspec-change-overview/scripts/change-model.mjs`，相对本 SKILL.md 解析；读不到时 Glob 搜 `**/openspec-change-overview/scripts/change-model.mjs`）。`design.md` 同时缺少 `change-model` 代码块和「可视化判定」小节时，检查直接返回 `0`。任一项存在时执行适用的检查。退出码按 `../openspec-ste/shared/gate-check.md` 的「Propose」列处理，与 STE 检查相同；按「6 项检查」表修正阻断项并重跑，直到退出码 `0` 才输出总结；修正方式见 `../openspec-change-overview/shared/change-model.md`「6 项检查」。找不到脚本时在总结中写明「变更模型检查已跳过：未找到 openspec-change-overview（<原因>）」，不得静默跳过。

5. **Show final status**
   ```bash
   openspec status --change "<name>"
   ```

**Output**

After completing all artifacts, summarize:
- Change name and location
- List of artifacts created with brief descriptions
- What's ready: "All artifacts created! Ready for implementation."
- Prompt: "Run `/opsx:apply` or ask me to implement to start working on the tasks."
- **门禁提示（本仓自加，非上游原文）**：在 Prompt 之前先给出下一步，按 `../openspec-technical-review/shared/gate-levels.md` 的行为增量判据判定等级（相对本 SKILL.md 解析；读不到时 Glob 搜 `**/openspec-technical-review/shared/gate-levels.md`）：「L1–L3，或 MVP 且命中升级信号 → 先 `/opsx:review`，人工签字后再 `/opsx:apply`；L0，或 MVP 且未命中信号 → 可直接 `/opsx:apply`，分级行已写入 `overview.md`。」缺 `review-summary.md` 时 apply 按设计放行，这条提示是 apply 之前唯一的门禁提醒，不得省略。
- **写入分级行（本仓自加，非上游原文）**：判定为 L0，或 MVP 且未命中升级信号时，输出总结前在 `<changeRoot>/overview.md` 开头写分级行，不只给出提示。这类变更不运行 `/opsx:review`，没有其他环节写这一行。写法见 `gate-levels.md`「分级决策责任」，判定人写 `/opsx:propose（agent）`，依据写豁免理由或未命中信号的理由。
  - 没有 `overview.md` 时，创建只含文件头与分级行的最小文件，格式见 `../openspec-change-overview/SKILL.md`（相对本 SKILL.md 解析；读不到时 Glob 搜 `**/openspec-change-overview/SKILL.md`）。
  - 已有分级行，并且写的不是「未判定」时，保留原行。写「未判定」或没有分级行时，写入本次判定。
  - 总结中原样写出这一行，并告诉用户：不同意判定时改这一行，或运行 `/opsx:review` 重新判定。
  - L1–L3，或 MVP 且命中信号时不写：`/opsx:review` 汇总时写入分级行。
  - 归档门禁按这一行判定双轴评审是否必需：MVP 必需，L0 只推荐（`../openspec-technical-review/shared/implementation-gate-check.md`）。

**Artifact Creation Guidelines**

- Follow the `instruction` field from `openspec instructions` for each artifact type
- The schema defines what each artifact should contain - follow it
- Read dependency artifacts for context before creating new ones
- Use `template` as the structure for your output file - fill in its sections
- **IMPORTANT**: `context` and `rules` are constraints for YOU, not content for the file
  - Do NOT copy `<context>`, `<rules>`, `<project_context>` blocks into the artifact
  - These guide what you write, but should never appear in the output

**Guardrails**
- Create ALL artifacts needed for implementation (as defined by schema's `apply.requires`)
- **When creating the `tasks` artifact, follow the slicing rules in `shared/task-slicing.md`** (Step 4) — vertical slices with explicit blocking edges for L2/L3, checkbox format preserved, four-question user confirmation (「发布前四问」) before finalizing
- Always read dependency artifacts before creating a new one
- If context is critically unclear, ask the user - but prefer making reasonable decisions to keep momentum
- If a change with that name already exists, ask if user wants to continue it or create a new one
- Verify each artifact file exists after writing before proceeding to next
- **STE 检查按 `../openspec-ste/shared/gate-check.md` 的「Propose」列处理后才输出完成总结**（本仓自加）—— 找不到 `openspec-ste` 时写明已跳过及原因
- **统一 CLI 入口（本仓自加）**：本机已同步 `~/.tigger/bin/opsx` 时，可用 `opsx init <name> [--task <id>]` 初始化带 `.opsx/state.json` 的骨架，并用 `opsx check-plan <name>` 串联规划检查。
