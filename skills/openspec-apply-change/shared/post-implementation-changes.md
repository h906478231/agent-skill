# 实现后修改登记规则（唯一事实源）

受管变更运行 `opsx diff-check <变更名>`，由 CLI 按 `../../openspec-technical-review/shared/artifact-publication.md` 登记。下述 Markdown 登记适用于旧变更。

> 实现后修改的定义、登记表格式、四档判定、各档最少动作与示例。
> 本文件**住在它的内容领域**（登记表写在 `tasks.md`，规则随 apply skill 走）。`skills/openspec-apply-change/SKILL.md` 用 skill 内相对路径 `shared/post-implementation-changes.md` 引用本文件；其他 skill 跨 skill 引用 `<SKILL_DIR>/../openspec-apply-change/shared/post-implementation-changes.md`；Glob 兜底搜 `**/openspec-apply-change/shared/post-implementation-changes.md`。
> 确定性校验脚本（下文 `<GATE>`）= `<SKILL_DIR>/../openspec-technical-review/scripts/implementation-gate.mjs`（相对本 skill 目录解析；解析不到时 Glob 搜 `**/openspec-technical-review/scripts/implementation-gate.mjs`），运行需 Node.js ≥ 16。
## 何时登记

任务勾选后、下次 quality 或 verify 前登记变化。未勾选任务按 apply 执行。以最近被认可的 verify、质量评审或切片证据指纹为来源。使用 `implementation-gate.mjs classify --from <指纹>`，有变更终点时按终点比较。
## 四档判定

- `非行为`：脚本确认只有注释。脚本不支持的文件不能按此档登记。
- `仅测试`：脚本识别测试目录段或文件名；新添用例可以直接登记。修改或删除现有断言时写明原因，verify 核对是否削弱断言。
- `等价`：输入、输出、数据写入、外部调用和异常路径均保持原行为。受管变更经终端确认，旧变更用「确认等价」或「按行为处理」。运行受影响模块完整测试，重跑 Standards；按规则沿用忠实度评审。
- `行为`：新增任务，重跑证据和两轴。不能证明较低档位时用此档。

同一文件按有效登记中的最高档位处理。被标为 `other` 的文件只有在合法行列出它、且从该行指纹到目标没有后续非注释修改时算已登记。测试以外文件无法用仅测试登记。
## 旧登记表

旧变更在 `tasks.md` 的 `## 实现后修改登记` 追加行（不加勾选项）。字段包括编号、文件、提交、登记指纹、档位、判定依据、实际验证、判定人和日期；同一文件再次修改新增行。保留旧表和旧指纹供兼容读取。

## 变更终点

变更的实现提交之后没有立即归档时，工作区还含之后其他变更的修改。变更终点写出本变更实现的最后一个提交，评审范围与 `classify` 以它为界。切片证据的新鲜度判定不变，仍与当前实现比较（`slice-evidence.md`「新鲜度判定」）。

**何时写**：本变更的实现已经提交，之后又有其他变更的提交。在下一次运行 `/opsx:quality`、`/opsx:verify` 或 `/opsx:archive` 之前写。实现还没有提交时不写。

**格式**：写在 `tasks.md` 全部切片之后、`## 实现后修改登记` 之前，标题固定为 `## 变更终点`：

```markdown
## 变更终点

- 提交：<全量 SHA>
- 判定人：<用户>
- 日期：YYYY-MM-DD
- 依据：<为什么之后的提交不属于本变更>
```

- `提交` 写全量 SHA，必须是 HEAD 或 HEAD 的祖先。功能分支用 `--no-ff` 合并时，写合并提交。
- **只能由用户写**（规则同签字行）。agent 不写入、不修改本区块，可以用 `git log` 找出候选提交请用户确认。提示用户写终点时，按 `../../openspec-technical-review/shared/user-prompt-contract.md`「手写操作卡」在对话中输出手写操作卡。依据：终点之后的修改不进入评审，把终点写早就能把本变更的修改排除在评审之外。
- 改终点时直接修改字段，在 `依据` 中写明原因。终点只有一个值。
- 区块无效时（提交不是全量 SHA、不存在、不是 HEAD 的祖先，或判定人为空），`baseline`、`classify`、`review`、`archive` 的退出码为 2。

**作用**：

| 命令或字段 | 声明变更终点后 |
|---|---|
| `baseline` | `Review Scope` 为 `Base Commit..变更终点`，`Fingerprint` 为终点指纹，新增 `Change Head` 行 |
| `classify` | 不传 `--to` 时与终点指纹比较。`changeHead.afterHead` 列出终点之后变化的文件，`changeHead.uncommitted` 列出未提交的文件，这两个列表不要求登记 |
| `review` | 评审基线的陈旧提醒与终点指纹比较 |
| `archive` | `notes` 写出变更终点、判定人与终点之后变化的文件数。有未提交的文件时输出 warning，不阻断归档 |
| 登记表的 `登记指纹`、`verification.md` 的 `Fingerprint` | `node <GATE> fingerprint <changeRoot> --rev <变更终点>` 的输出 |
| 切片证据的 `Fingerprint` | 不变：仍写 `node <GATE> fingerprint <changeRoot>` 的输出 |

登记指纹与 verify 的 `Fingerprint` 写成当前指纹时，`classify` 会列出终点之后变化的文件。结果是多报，verify 回退为全量复核，不会漏报。

**终点之后修改本变更的代码**：

1. 从变更终点创建分支，提交修复。
2. 把修复分支合并回主干。
3. 由用户把变更终点改为修复提交。
4. 按上文「登记步骤」登记修复的文件。
- 依据：修复提交的父提交是旧终点，旧终点到新终点之间只有修复本身。在主干上直接提交修复时，旧终点与修复之间其他变更修改的文件也会列出，要逐个登记。
- 未提交的修复不会列为未登记，只在 `archive` 的 warning 中列出。先按上面的步骤提交修复，再归档。

**评审时工作区含其他变更的未提交文件**：评审基线的指纹含这些文件时，评审指纹到终点指纹之间会列出它们。按上文「登记步骤」登记，`判定依据` 写「评审时工作区中其他变更未提交的文件，不在本变更的提交中」。档位按「四档判定」，`等价` 由用户确认。
## 产物的 git 边界

登记表写在变更目录的 `tasks.md` 中，随变更归档。登记时不执行 `git add` 或 `git commit`。项目 `.gitignore` 忽略 `openspec/` 时，不得用 `git add -f` 加入产物。是否提交由用户决定。
