---
name: openspec-change-progress
description: OpenSpec 进度视图：只读当前项目的 openspec/，为每个活跃变更输出一行做什么、分级、变更状态、阶段、任务勾选数、待决定条数、卡点与下一步命令，已归档变更只列名称与日期；两个以上变更已开始实现时提示同一检出只实现一个变更。阶段按 progress.mjs 的 RULES 常量顺序推导，分级、签字、证据、双轴评审与 verify 报告的指纹和结论字段读取门禁脚本 implementation-gate.mjs facts 的输出。用于会话开始、切换会话后接续变更前，回答「每个变更走到哪、卡在哪、下一步跑哪个命令」。输出终端表格，--json 供 agent 读取。不写变更目录，不解析 verify 报告（verify 结论由门禁脚本读取），不改变任何门禁。
---

# OpenSpec 进度视图（Progress View）
## 解决什么问题

切换会话后，用户与 agent 都要重新查明每个活跃变更走到哪个阶段、卡在哪里、下一步运行哪个命令。这些信号分散在变更目录的 10 类文件中，`openspec view` 只统计勾选数。本 skill 用一条命令输出这三项，`--json` 供 agent 读取后接续工作，不依赖手写的变更状态记录。
## 铁律

- **只读**。不写变更目录，不运行写入 git 引用、索引与工作区的命令。门禁脚本计算实现指纹时向 git 对象库写入不可达对象，与门禁脚本的其他子命令相同，由 `git gc` 回收。
- **推导规则只有一份**：`scripts/progress.mjs` 的 `RULES` 常量，按顺序判断，命中第一条就停。本文件不复制规则表，要了解某条规则时读该常量与它的中文注释。
- **判定规则不在本 skill 中**。分级行、`Gate-Verdict` 行、签字行、切片证据、双轴评审与 verify 报告的指纹和结论字段，以及变更状态文件 `change-state.json` 的读取规则只在门禁脚本 `implementation-gate.mjs` 中实现，本 skill 只读 `facts` 子命令的 JSON。唯一例外是「做什么」列：直接读 `proposal.md` 的一句话摘要，只用于显示，不参与推导。
- **verify 结论由门禁脚本读取，本 skill 不解析报告**。报告的 `Verify-Verdict` 为 `FAIL` 或 `Critical-Count` 大于 0 时，门禁 `archive` 有 `verify 报告：` 开头的阻断项，规则为 R10；报告有结论字段并且到了 R11 时，下一步为 `/opsx:archive <name>`。没有结论字段的旧报告，下一步仍写「先确认 `verification.md` 没有 CRITICAL」，由用户或 agent 打开报告确认。
- **不放行任何门禁**。apply 前的签字校验仍按 `../openspec-technical-review/shared/apply-gate-check.md` 执行，归档前的阻断仍由 `/opsx:archive` 判断。
## 脚本

`<PROGRESS>` = `<SKILL_DIR>/scripts/progress.mjs`（`<SKILL_DIR>` 为本 SKILL.md 所在目录）；读不到时用 Glob 搜 `**/openspec-change-progress/scripts/progress.mjs`。运行需 Node.js ≥ 16 与 openspec CLI，不需要 `npm install`。

```bash
node <PROGRESS> [--json] [--gate <path>]   # 在项目目录中运行
```

- 门禁脚本的缺省候选是 `../openspec-technical-review/scripts/implementation-gate.mjs`（相对本 skill 目录解析，`progress.mjs` 按同一位置查找）。缺省路径不存在（退出码 2，信息写出该路径）时，用 Glob 搜 `**/openspec-technical-review/scripts/implementation-gate.mjs`，再用 `--gate` 传入。
- **门禁来源**：缺省候选与 `--gate` 都只选择候选，不授予信任；本脚本自身的位置也不是信任依据。运行门禁之前，候选的真实路径须为某个可信安装根中约定位置的普通文件（与缺省候选相对其安装根的位置相同），且不在本项目检出（含 git 检出根）中。可信安装根只有两种：统一安装根 `~/.tigger/skills`，以及环境变量 `OPENSPEC_TRUST_CONFIG` 所指 JSON 文件中 `trustedSkillRoots` 登记的根。没有设置该环境变量时只认可统一安装根。直接在仓库副本中运行、门禁也在该仓库中时同样退出码 2。核验失败时不运行门禁，按提示把 skill 同步到统一安装根，或在信任配置中登记安装根；同步与登记前先问用户。
- 门禁脚本的用法文本中没有 `facts` 时退出码 2，提示同步 `openspec-technical-review`。已安装的 skill 是各自独立的副本，只同步本 skill、不同步门禁脚本时会出现这种情况。同步副本前先问用户。
- 读取 `facts` 时以 `openspec list` 给出的项目根传 `--repo`。该项目根不是所在 git 检出的根时，条目状态为 `unknown`。

| 退出码 | 含义 |
|---|---|
| `0` | 已输出视图。单个变更读取失败也是 `0`，原因写在该条目的 `error`；单个变更状态无法核验也是 `0`，原因写在该条目的 `changeState.error` |
| `2` | 参数错误、openspec CLI 无法运行、找不到项目的 `openspec/`、找不到门禁脚本、门禁来源无法核验、信任配置无法读取或解析（含 `trustedSkillRoots` 不是绝对路径数组），或门禁脚本不支持 `facts`。原样告诉用户原因 |

每个活跃变更约 1 秒（`openspec status` 与门禁 `facts` 各一次），按需运行一次，不轮询。
## 何时运行

- 会话开始时，用户问「现在有哪些变更、做到哪了」。
- 接续一个变更前：先运行本视图确认阶段与卡点，再运行它给出的下一步命令。
- 不在 propose、apply、quality、verify、archive 的流程中自动运行，不属于任何卡点。
## 如何阅读输出

默认输出 Markdown 表格，列为变更、做什么、分级、变更状态、阶段、任务、待决定、卡点、下一步。卡点只写第一条，多于一条时附「（共 N 条）」。表格下方列出各变更的告警，再在「变更状态：」下列出暂缓变更的原因与时间、状态无法核验的变更与原因（原因按普通文本显示，转义换行、控制字符与表格分隔符）；两个以上未暂缓的变更已开始实现时输出一行「提示：」；在归档统计行之前输出只读遗留问题摘要（状态数量、到期来源、遗漏登记、待核对或读取告警）；最后一行仍写已归档变更数与最近一个。原样显示给用户，不改写。

`--json` 输出 `{ root, active, implementing, archived, changeStateVersion, backlog }`。`backlog` 由同一可信安装根下的 `openspec-backlog/scripts/backlog.mjs` 以只读带超时子进程生成，含 `status`（`ok` / `module-missing` / `error`）、`counts`、`due`、`pendingChecks`、`missing`、`businessConditions`、`warnings`，不改原五个字段与退出码，不为已归档变更运行门禁；模块缺失、来源不可信或单文件损坏只记录在 `backlog.warnings` 中，绝不谎报零遗漏。`implementing` 是已开始实现的变更名（阶段为 quality、verify、archive，或阶段为 apply 并且已有勾选任务），暂缓的历史变更仍在其中。除暂缓的变更外仍有两个以上时告诉用户：同一检出同一时间只实现一个变更，规则见 `../openspec-technical-review/shared/phases.md`「同一检出只实现一个变更」。这只是提示，不改变阶段与下一步，不阻断任何命令。`changeStateVersion` 只在每次成功读取的门禁都提供状态契约时为 `1`，否则为 `null`。`active` 中每个条目的字段：

| 字段 | 读法 |
|---|---|
| `change`、`tier` | 变更名与分级（`L0`–`L3`、`MVP`、`null`）。新版按 `facts.preReview` 区分 L 等级与方案，旧 MVP 保留原值。R2 在缺判定、过期、待重审、跳过决定损坏及无有效技术跳过而必评缺汇总时停止；免审或人工跳过均不代签，已有汇总仍按 R3–R5 核对（R5 区分受管批准与手写签字） |
| `summary` | 做什么：`proposal.md` 中 `> 一句话：` 之后的文字；没有这一行时取 `## What Changes` 的第一个列表项。超过 30 字时截断并以「…」结尾；读不到时为 `null`，表格显示「—」。只用于显示，不参与推导 |
| `stage`、`rule` | 推导出的阶段与命中的规则编号（`R1`–`R12`；`R12` 排在 `R9` 之前：旧变更没有 verify 报告时阶段为 archive）。要知道为什么是这个阶段，读 `RULES` 中该编号的注释 |
| `tasks` | `{ done, total }`，与 `openspec list` 的勾选数相同 |
| `blockers` | 命中规则的卡点，全部列出 |
| `warnings` | 门禁 `archive` 检查的告警，原样复制，不参与推导。例如「评审后实现有变化，要运行 `classify`」 |
| `reviewStale` | 双轴评审适用时为门禁 `archive.review.stale`（评审后实现有变化，R8 据此在裁决为 `PASSED` 时也回到 quality）；不适用时为 `false`；门禁副本没有给出该字段时为 `null`，R8 成立，卡点提示同步 `openspec-technical-review` 副本 |
| `notes` | 说明。例如没有分级行、已有勾选的变更按历史变更处理，以及门禁的「不适用」理由 |
| `openQuestions` | `{ pending, total }`：`design.md`「## Open Questions」中的条目数与没写「结论」的条目数。**只展示，不参与推导，不作为卡点**；由用户或 agent 看过条目后判断是否阻断 |
| `next` | 下一步命令或人工动作。暂缓时为 `opsx resume <变更名>`；状态无法核验时提示修复状态或同步 `openspec-technical-review` 副本，不推荐 apply |
| `changeState` | `{ state, reason, updatedAt, error, digest }`，从门禁 `facts` 原样复制。`state` 为 `enabled`、`paused` 或 `unknown`。暂缓只覆盖 `next`，阶段、规则、任务与卡点不变；门禁副本没有状态契约时为 `unknown`，`error` 提示同步副本 |
| `changeDirectory` | `{ path, dev, ino }`：门禁核实的变更目录与目录实例（十进制字符串）；目录无法核实时为 `null` |
| `error` | 读取失败的原因；此时 `stage`、`rule`、`next`、`changeState`、`changeDirectory` 为 `null`，其他变更照常推导 |

- `archived` 只有 `name` 与 `date`（目录名不是 `YYYY-MM-DD-<名称>` 时 `date` 为 `null`）。已归档变更不运行门禁：归档后的提交会让切片证据过期，在已归档变更上运行门禁只会得到假阻断项。
- `next` 是建议，不是指令。签字、变更终点、risk accepted 等只能由用户决定的动作，下一步只写「人工……」，agent 不代做。
- 已归档变更交付了什么，看完成清单（skill `openspec-change-recap`，`/opsx:recap`），本视图不汇总；归档后明确后续处理的遗留问题处理与恢复见 `/opsx:backlog`。
## 不负责

- HTML 页面、常驻服务、自动刷新、团队共享、推送云舟。
- 解析 verify 报告的正文或 CRITICAL 清单、修改任何门禁的阻断规则。
- 其他项目的变更：只看 `openspec list --json` 给出的当前项目根。
