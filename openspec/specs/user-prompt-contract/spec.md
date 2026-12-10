# user-prompt-contract Specification

## Purpose
签署字段停驻时在对话中输出手写操作卡；分档确认弹窗显示分档核对句；需要补充理由或阈值的提问包含预拟草稿；非评审弹窗的选项标签写出选完后的下一步。格式与写法以 `skills/openspec-technical-review/shared/user-prompt-contract.md` 为唯一事实源。

## Requirements

### Requirement: 签署字段停驻时 SHALL 输出手写操作卡

当未启用 `.opsx/state.json` 的旧变更停在 4 处签署字段，或任意变更（含受管变更）停在 `tasks.md` 的**变更终点**、`video/storyboard.md` 的 `Storyboard Approved` 及 `evidence/slice-<id>.md` **待环境补测**确认人时，agent SHALL 输出 4 行**手写操作卡**。当已启用 `.opsx/state.json` 的受管变更停在技术评审人工批准时，agent SHALL 输出单行终端操作提示（`请在终端运行：opsx approve <变更名>`），不再要求用户手工打开 `review-summary.md` 填写签字行。

- 手写操作卡格式与候选值取法 SHALL 以 `skills/openspec-technical-review/shared/user-prompt-contract.md` 为唯一事实源。
- 手写操作卡 SHALL 只在对话回复中输出，不写入任何变更产物文件。
- 手写操作卡 SHALL 依次包含 4 项内容：
  1. 首行固定写：`【需你亲自修改文件，聊天回复无效】`。
  2. 文件与位置：相对项目根的文件路径，以及对应的小节标题或键名。
  3. 预查候选值：从 `git config user.name` 读取的用户名（为空时写「本机未设置 git 用户名，请填你的名字」），以及按字段预查的候选值。变更终点、待环境补测与分镜签署 3 处另写当天日期，技术评审签字行只写用户名。变更终点列出 `git log` 查出的候选 40 位提交 SHA 与提交说明。分镜签署列出 `check-storyboard` 输出的 8 位哈希。
  4. 下一步命令：`保存文件后运行：<下一条命令>`。
- 技术评审签字行的手写操作卡 SHALL 不输出以 `Technical Review Approved:` 独立成行的示例，把替换说明写在同一句行内文字中。

#### Scenario: 受管变更停在技术评审人工批准
- **WHEN** 变更存在 `.opsx/state.json` 且技术评审裁决为 `READY_FOR_HUMAN_APPROVAL`
- **THEN** 对话输出单行终端命令提示 `opsx approve <变更名>`，不输出修改 `review-summary.md` 的**手写操作卡**

#### Scenario: 受管变更停在变更终点仍输出手写操作卡
- **WHEN** 变更存在 `.opsx/state.json` 且在质量评审、验证或归档阶段停在**变更终点**声明
- **THEN** 对话继续按 4 行格式输出修改 `tasks.md` 的**手写操作卡**，不提示运行不存在的 `opsx set-head`

#### Scenario: 旧变更或分镜签署仍输出手写操作卡
- **WHEN** 变更不存在 `.opsx/state.json` 停在技术评审签字，或任意变更停在 `video/storyboard.md` 未签署状态
- **THEN** 对话仍按 4 行格式输出**手写操作卡**

#### Scenario: 旧变更的技术评审停在人工签字
- **WHEN** 旧变更的技术评审裁决为 `READY_FOR_HUMAN_APPROVAL` 并停在人工确认门禁
- **THEN** 对话输出手写操作卡，首行为 `【需你亲自修改文件，聊天回复无效】`
- **AND** 写出 `review-summary.md` 路径、预读的用户名与保存后运行 `/opsx:apply <变更名>`，且不含独立成行的 `Technical Review Approved:` 示例

#### Scenario: 提示填写变更终点
- **WHEN** 本变更代码已提交且后续混入其他提交，agent 提示用户声明变更终点
- **THEN** 对话输出手写操作卡，列出 `tasks.md` 路径、`git log` 查出的候选 40 位提交 SHA、预读的用户名与当天日期

#### Scenario: 待环境补测缺少确认人
- **WHEN** 声明了 `Environment:` 的切片在本地无法运行集成测试，agent 写入待环境补测行并留空确认人
- **THEN** 对话输出手写操作卡，写出 `evidence/slice-<id>.md` 路径、`## 待环境补测` 的 `确认人` 列与预读的用户名

#### Scenario: 分镜未签署停止渲染
- **WHEN** `check-storyboard` 退出码为 0 且 `signature` 不为 `signed`
- **THEN** 对话输出手写操作卡，写出 `video/storyboard.md` 路径、拼好用户名与当天日期及 8 位哈希的行内替换值，以及保存后重跑 `/opsx:video <变更名>`

### Requirement: 分档确认弹窗 SHALL 显示分档核对句

当弹窗要求用户确认规划档位、实现后修改档位或运行假设修改方向时，问题文字 SHALL 从 `user-prompt-contract.md` 的「分档核对句表」选择对应句子，不得只写档位名称：

| 分类体系 | 档位或方向 | 分档核对句 |
|---|---|---|
| 规划档位 | `措辞` | 请核对本次只修改用词、错别字或排版，需求、场景、决策与任务的含义不变。 |
| 规划档位 | `条件落点` | 请核对本次只写入评审已列的条件或你已选的处理，没有增加条件原文之外的新设计。 |
| 规划档位 | `范围收窄` | 请核对本次只删除需求、场景或任务（或收窄运行假设），保留部分不再引用删除的内容。 |
| 修改档位 | `等价` | 请核对本次代码修改不改变输入、输出、数据写入、外部调用与异常路径。 |
| 运行假设方向 | `措辞` | 请核对修改前后的使用人数、签字人关系、威胁模型与规模上限含义不变。 |
| 运行假设方向 | `收窄` | 请核对新假设允许的每种使用情况在旧假设下都允许。 |

- `plan-check` 返回 `NEED_CONFIRM` 时，问题文字 SHALL 同时列出待确认的完整登记行与对应条件原文。
- 实现后修改提议登记为 `等价` 时，问题文字 SHALL 同时列出修改文件与修改摘要。
- 修改运行假设选择方向时，问题文字 SHALL 同时列出原值、新值与所依据的方向判据行。

#### Scenario: apply 前确认条件落点登记行
- **WHEN** `review-write.mjs plan-check` 返回 `NEED_CONFIRM`，待确认行的规划档位为 `条件落点`
- **THEN** 弹窗问题文字包含完整登记行、关联条件原文与 `条件落点` 的分档核对句

#### Scenario: 实现后修改提议登记为等价
- **WHEN** agent 判定一处实现后代码修改为 `等价` 并向用户确认
- **THEN** 弹窗问题文字包含修改文件、修改摘要与 `等价` 的分档核对句

#### Scenario: 修改运行假设选择方向
- **WHEN** `/opsx:update` 修改 `design.md` 的运行假设并请用户选择方向
- **THEN** 弹窗问题文字包含原值、新值、方向判据行，以及运行假设 `措辞` 与 `收窄` 的分档核对句

### Requirement: 需要补充理由或阈值的提问 SHALL 包含预拟草稿

在需要用户提供理由、复查触发阈值、捡起条件或去向的交互点，agent SHALL 按当前方案、问题原文或规格差异预先拟好候选内容，写入弹窗问题文字或停驻提示：

| 交互点 | 预拟草稿包含的字段 |
|---|---|
| 技术评审定稿前询问开放 Major | `risk accepted` 的接受理由与复查触发阈值、`误报` 的驳回理由、`移到后续变更` 的理由与捡起条件及去向（未指定时写「未建」） |
| 技术评审第 3 轮起收敛检查询问 | `risk accepted` 的接受理由与复查触发阈值 |
| 技术评审第 1、2 轮存在开放 Blocker 的停驻提示 | 回复模板与四项要素：问题编号、`risk accepted` 或 `误报`、预拟理由、选接受风险时的预拟复查触发阈值 |
| 修改运行假设选择方向弹窗 | 选 `收窄` 时的预拟复查触发阈值、选 `措辞` 时的预拟含义不变理由 |
| 归档存在主规格差异时的同步确认弹窗 | 选跳过同步时的预拟跳过理由 |

- 用户直接点选弹窗选项时，SHALL 按问题文字中的预拟草稿写入对应记录。
- 用户在弹窗自填文字或在对话中给出修改值时，SHALL 用用户输入覆盖预拟草稿。

#### Scenario: 技术评审定稿前用户直接点选 risk accepted
- **WHEN** 技术评审定稿前为一条开放 Major 弹窗，问题文字包含预拟接受理由与复查触发阈值，用户直接点选 `risk accepted`
- **THEN** agent 将该预拟接受理由与复查触发阈值写入维度报告的接受记录

#### Scenario: 修改运行假设用户点选收窄并修改阈值
- **WHEN** 修改运行假设弹窗包含预拟触发阈值，用户选择 `收窄` 并自填新的触发阈值
- **THEN** 登记行的「说明」写入用户自填的触发阈值而非预拟值

#### Scenario: 技术评审第 1 轮存在开放 Blocker
- **WHEN** 技术评审第 1 轮裁决为 `BLOCKED` 且存在开放 Blocker（不弹窗）
- **THEN** 停驻输出给出不认可该 Blocker 时的文字回复模板，包含编号、处理方式、预拟理由与预拟复查触发阈值

#### Scenario: 归档时主规格有差异且用户点选跳过同步
- **WHEN** 增量规格与主规格存在差异，同步弹窗包含预拟跳过理由，用户点选 `Archive without syncing`
- **THEN** 归档记录写入该预拟跳过理由，不再二次追问空理由

### Requirement: 非评审弹窗的选项标签 SHALL 写出选完后的下一步

除 `readable-review-finding-cards` 已覆盖的三处评审问题弹窗外，其余 8 类流程弹窗的选项标签 SHALL 从 `user-prompt-contract.md` 的「非评审弹窗选项后果表」选择。

- 选项标签 SHALL 以原规则文件的选项原名开头，在括号中写出选完后的下一步。
- 写入与分支判定 SHALL 按标签开头的选项原名执行。
- 表中每类弹窗的选项原名集合 SHALL 与对应规则文件的选项清单一致：
  1. `apply-gate-check.md` 规划档位确认：`确认`、`不确认`
  2. `operating-assumptions.md` 运行假设方向：`收窄`、`措辞`、`按放宽处理`
  3. `post-implementation-changes.md` 实现后修改确认：`确认等价`、`按行为处理`
  4. `gate-policy.md` 定稿前修 Blocker 减法对比：`减法替代`、`新增机制`
  5. `openspec-update-change/SKILL.md` 范围扩展拆分：`创建变更`、`继续当前变更`
  6. `task-slicing.md` 发布前四问：`按此拆分定稿`、`调整切片`（问题文字逐条列出四问自查结论）
  7. `openspec-archive-change/SKILL.md` 主规格差异同步（`Sync now`、`Archive without syncing`）与 `yunzhou-task-completion.md` 云舟任务完成（首次询问 `标记为完成`、`暂不处理`，未登记提交二次询问 `仍然完成`、`先登记 commit`）
  8. `openspec-explainer-video/SKILL.md` 在线语音确认：`允许本次渲染`、`拒绝`

#### Scenario: plan-check 返回 NEED_CONFIRM 弹窗
- **WHEN** `/opsx:apply` 运行 `plan-check` 得到 `NEED_CONFIRM` 并调用 `AskUserQuestion`
- **THEN** 选项标签为 `确认（继续 apply）` 与 `不确认（停止，重走受影响维度的评审）`

#### Scenario: 范围扩展拆分提示弹窗
- **WHEN** apply 已开始后 `/opsx:update` 新增任务超过基线任务数的 50% 并弹窗
- **THEN** 选项标签以 `创建变更` 与 `继续当前变更` 开头，并在括号中写出各自的下一步动作

#### Scenario: 规则文件修改选项原名时一致性测试失败
- **WHEN** `yunzhou-task-completion.md` 将 `暂不处理` 改为其他名称，而 `user-prompt-contract.md` 仍保留 `暂不处理`
- **THEN** `scripts/test-doc-consistency.mjs` 运行失败并指出不一致的弹窗名称
### Requirement: 弹窗 SHALL 为每个选项写本例后果行

三处评审问题弹窗与 8 类非评审流程弹窗的问题文字 SHALL 为每个选项写一行本例后果，格式为 `选 <选项原名>：改 <文件>；<评审>；预计多 <N> 轮。`：

- `<文件>` SHALL 写本例要修改的文件名，最多 3 个，多于 3 个时写前 3 个与总数。不改文件时写「不改文件」。
- `<评审>` SHALL 写「不重走评审」，或「重走 <维度> 评审，签字失效」。不涉及评审的弹窗写「不涉及评审」。选项后果表的下一步带条件时，SHALL 写本例命中的条件。
- `<N>` SHALL 写本例要多跑的技术评审或质量评审轮次，不多跑时写 0。

本例后果行 SHALL 写在问题文字中，不只写在选项说明中：托管只复制问题文字与选项标签。本例后果行 SHALL 不与选项后果表中该选项的下一步矛盾。写法 SHALL 只在 `finding-card.md`「弹窗问题文字」定义，`user-prompt-contract.md` 引用该节。

#### Scenario: 修复会放宽运行假设
- **WHEN** 技术评审定稿前为一条 Major 弹窗，修复要放宽运行假设，并修改 `design.md` 与 `tasks.md`
- **THEN** 问题文字有一行 `选 修复：改 design.md、tasks.md；重走全部纳入维度评审，签字失效；预计多 1 轮。`

#### Scenario: 风险接受不改文件
- **WHEN** 质量评审收尾为一条 A 类 Major 弹窗
- **THEN** 问题文字有一行以 `选 risk accepted：不改文件；不重走评审；预计多 0 轮` 开头

#### Scenario: 非评审弹窗
- **WHEN** propose 按发布前四问弹窗
- **THEN** 问题文字有一行以 `选 调整切片：改 tasks.md；不涉及评审` 开头
