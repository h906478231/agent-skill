# 实现阶段门禁校验：Verify 与 Archive（唯一事实源）

> `/opsx:verify` 与 `/opsx:archive` 对**双轴评审**与**切片新鲜证据**的核对方式，以及 `/opsx:archive` 对 **verify 结论字段**的核对方式。`skills/openspec-verify-change/SKILL.md`、`claude/commands/opsx/verify.md`、`skills/openspec-archive-change/SKILL.md`、`claude/commands/opsx/archive.md` 四处都引用本文件，不各写一份。
> 路径：`<SKILL_DIR>/shared/implementation-gate-check.md`；校验脚本 `<GATE>` = `<SKILL_DIR>/scripts/implementation-gate.mjs`（`<SKILL_DIR>` 为本次已确认的 `openspec-technical-review` 安装目录，其他 skill 跨 skill 按同一安装根 `<SKILL_DIR>/../openspec-technical-review/scripts/implementation-gate.mjs` 解析；缺失时报告相对路径并停止，不搜索或借用其他安装版本），运行需 Node.js ≥ 16。
> 规则本身不在此重复：双轴评审见 `../../openspec-code-quality/shared/dual-axis-review.md`，切片证据见 `../../openspec-apply-change/shared/slice-evidence.md`。
## 适用范围与不追溯

- 脚本按产物自动判定是否适用：
  - **切片证据**：`tasks.md` 切片声明了 `Evidence:` 引用，即视为按新规则创建的变更，切片证据必需。
  - **双轴评审产物**：`pre-review` 与 `facts.preReview` 共用判定。默认方案为 MVP（含旧 MVP）或分级为 L2、L3 时必需，与任务清单是否按切片声明 `Evidence:` 无关；其余 L0/L1 默认推荐。质量有效必需性按 `effectiveQualityRequired = defaultQualityRequired || (technical.requiredByRule && technicalWillBeSkipped)` 统一求值：用户按 `review-skip` 跳过原必做的技术评审（含带技术专项的非 MVP L1）后，质量评审变为必需；仅当用户一并或另行跳过尚未执行的质量评审（无任何已有质量事实）时免去双轴报告（`applicable: false`，原因写明人工跳过），撤回技术跳过后带专项非 MVP L1 的质量义务回落为推荐。没有可读的分级行（缺行或写「未判定」）时，声明了 `Evidence:` 的变更按 L2/L3 处理，没有声明的按历史变更不追溯。分级行的写法见 `gate-levels.md`「分级决策责任」，旧写法 `方案类型：MVP；…` 同样识别为 MVP。
  - 只有 `review/` 下出现任一双轴产物时，也会校验评审完整性。
- 分级行晚于双轴评审引入，写了这一行的变更都按新规则创建，按分级行判定不会追溯历史变更。
- **不追溯历史变更**：历史变更与无切片的平铺任务清单的切片证据返回 `applicable: false` 与 `reason`（以「不适用：」开头）；双轴评审不适用时同样返回理由。两者都不阻断，但 Verify 报告与归档摘要**必须原样写出该理由**，不得写成「证据通过」。
- L0/L1 不强制双轴评审；一旦创建了评审或证据产物，照样按完整性规则校验。
- 历史变更的 `review/code-quality.md` 仍按 archive 原有规则检查（结论不得为「打回」，未闭环 Blocker 为 0）。
## Verify（Phase 6）：证据与评审闭环

在三维校验的 Completeness 之后运行：

```bash
node <GATE> evidence <changeRoot>
node <GATE> review <changeRoot>
```

| 脚本输出 | Verify 处理 |
|---------|------------|
| `evidence.applicable = false` | 报告写「切片证据：<reason>」，不计 CRITICAL |
| 切片 `status` 为 `missing` / `incomplete` / `failed` / `no-reference`（出现在 `issues`） | **CRITICAL**，逐条列出切片编号与原因。`Result: PASS_WITH_BASELINE` 按通过处理；缺 `Baseline List` / `Introduced Failures` 记为 `incomplete`，本次引入的失败不为 0 记为 `failed` |
| 切片 `status = stale` | **CRITICAL**。按 `changedSinceEvidence` 判断：变化可能影响本切片 → 重跑该切片验证并更新证据；确认**全部**变化与本切片行为无关 → 按 `slice-evidence.md`「豁免记录格式」登记后重跑 `evidence`；无法判断 → 按过期重跑 |
| 切片 `status = pending-environment`（出现在 `warnings`） | WARNING，写出切片编号、`pendingEnvironment` 的负责人与补测计划。不计 CRITICAL（规则见 `slice-evidence.md`「待环境补测」） |
| `evidence.warnings`（切片未全部勾选时的问题） | WARNING（未完成任务本身已是 CRITICAL） |
| `evidence.taskIssues`（未勾选任务要求运行阶段命令或执行 `git commit` / `git push`） | **CRITICAL**，逐条写出任务编号、`kind` 与命中文本。修正方式是改写任务，把内容移到 `../../openspec-propose/shared/task-slicing.md`「排除清单」的去处；不是等阶段动作完成，也不是执行 git 命令。`evidence.applicable = false` 时同样处理 |
| `review.applicable = false` | 报告写「双轴评审：<reason>」 |
| `review.verdict = BLOCKED` | **CRITICAL**，列出各轴 `openBlockers`，回 `/opsx:quality` 闭环 |
| `review.verdict = INCOMPLETE` 或 `review.issues` 非空 | **CRITICAL**，补齐或修正评审报告后重跑 |
| `review.warnings`（评审基线指纹 ≠ 当前实现，且不只有注释差异；`tasks.md` 声明了 `## 变更终点` 时比较的是终点指纹，终点之后其他变更的提交不触发本提醒） | WARNING：评审后实现有变化。运行 `classify --from <评审基线 Fingerprint>`，未登记的文件按 `../../openspec-apply-change/shared/post-implementation-changes.md` 按档位登记，再按档位决定是否回 `/opsx:quality` 重跑。同一判断写入 `review.stale`（`archive`、`facts` 都输出）：为 `true` 时进度视图的 R8 成立，裁决为 `PASSED` 也回到 quality |

脚本之外，Verify 还需人工核对两点（脚本无法判断语义）：

1. **Seam 覆盖**：每份证据的 `Seam` 与 `tasks.md` 该切片 `Seam:` 行一致；「覆盖的验收行为」能对应到分配给该切片的 spec Scenario。缺失关键 Scenario 记 CRITICAL，其余不一致记 WARNING。
2. **勾选与证据对应**：已勾选任务在证据的验证命令或覆盖行为中有对应项，抽查不到的记 WARNING。

修复时**禁止**为了通过而改写证据结果、删除 `Evidence:` 引用或删除原始 finding；证据只能通过真实重跑来刷新。
## Archive：归档前置阻断

在移动变更目录之前运行：

```bash
node <GATE> archive <changeRoot>
```

| 退出码 | 处理 |
|--------|------|
| `0` | 本项通过；把 `notes`（不适用理由、待环境补测切片的负责人与补测计划、verify 旧报告的说明，以及声明了变更终点时的终点、判定人与终点之后变化的文件数）与 `warnings`（含变更终点之后未提交的文件）写进归档摘要，继续 archive 其余前置校验。`pending-environment` 的切片不阻断归档 |
| `1` | **拒绝归档**，向用户列出 `blockers`（含切片编号、finding ID 或 verify 结论字段），回到对应阶段处理：评审 Blocker → `/opsx:quality`；缺失 / 过期证据 → 重跑切片验证（`/opsx:apply` 的证据规则）后 `/opsx:verify`；`verify 报告：` 开头的阻断项 → 修复报告列出的 CRITICAL 与未闭环项后重跑 `/opsx:verify` |
| `2` | 参数或环境错误（非 git 仓库、缺 Node.js 等）：**不得视为通过**，修复环境后重跑；证据新鲜度无法核实即按过期处理 |

本脚本覆盖双轴评审、切片证据与 verify 结论字段（字段写法与取值规则见 `../../openspec-verify-change/SKILL.md`「报告字段」）：

- **新报告**：`verification.md` 写有 `Verify-Verdict` 或 `Critical-Count` 时，按两个字段阻断。结论为 `FAIL`、`Critical-Count` 大于 0、任一字段缺失或无法识别时，各记一条 `verify 报告：` 开头的阻断项。使用人工跳过决定时还须核对 `Review-Decisions-SHA256` 与当前生效跳过决定一致（失配或撤回跳过后旧报告仍带该摘要均记阻断）。新报告的 CRITICAL 由这两个字段覆盖。archive 仍读取报告：字段写 `PASS` 与 `0`、正文却列出 CRITICAL 时拒绝归档，提示重跑 `/opsx:verify`。
- **旧报告**：两个字段都没有时不阻断，`notes` 写出「verify 报告没有结论字段（旧格式）」的说明。CRITICAL 仍按 archive 原有规则读取 `verification.md` 确认，必须清零。
- 脚本不解析报告的 CRITICAL 清单，也不比较报告指纹与当前指纹。没有 `verification.md` 时脚本不加阻断项，archive 拒绝归档。
## 边界

- 校验只读：不改代码、不改评审报告与证据，不代替用户做豁免判断。
- 不自动执行 git push、创建 PR、部署、发布或云舟等外部任务回写；这些动作需用户另行授权。
