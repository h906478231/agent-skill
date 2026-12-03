# plan-growth-check Specification

## Purpose
提案记录设计文档的行数与任务数，作为首版规模。首次 apply 之前，更新规划时比较这两个数值。任一数值超过首版两倍时，提示拆分并说明继续当前变更的再审代价。

## Requirements

### Requirement: propose SHALL 记录首版规模

propose 与 ff 创建 `tasks.md` 时 SHALL 在一级标题的下一行写 `首版规模：design.md <N> 行，任务 <M> 项（YYYY-MM-DD propose）`。N SHALL 为 `design.md` 的行数，M SHALL 为 checkbox 数。该行 SHALL 不再修改。

#### Scenario: propose 写首版规模
- **WHEN** propose 创建的 `design.md` 有 120 行，`tasks.md` 有 8 个 checkbox
- **THEN** `tasks.md` 一级标题的下一行为 `首版规模：design.md 120 行，任务 8 项（2026-12-01 propose）`

### Requirement: apply 之前规划超过首版 2 倍时 SHALL 提示拆分

update 写入修改之前，`tasks.md` 有首版规模行、没有基线任务数行时，SHALL 比较修改后的 `design.md` 行数与 checkbox 数。任一项大于首版的 2 倍时，update SHALL 用范围扩展拆分弹窗提示，选项 SHALL 为 `创建变更`、`继续当前变更`。问题文字 SHALL 写出首版与修改后的规模，`继续当前变更` 的本例后果行 SHALL 写出预计再审的轮数：有 `review-summary.md` 时为到第 3 轮冻结前的剩余轮数，至少 1 轮；没有时写「不涉及评审」。没有首版规模行时 SHALL 跳过本检查。提示 SHALL 不阻断写入。

#### Scenario: 评审阶段任务超过 2 倍
- **WHEN** 首版规模为任务 13 项，技术评审已完成 1 轮，update 拟写入后任务为 27 项
- **THEN** update 用拆分弹窗提示，`继续当前变更` 的本例后果行写「到第 3 轮冻结前预计再审 2 轮」

#### Scenario: 没有首版规模行
- **WHEN** 已有变更的 `tasks.md` 没有首版规模行，也没有基线任务数行
- **THEN** update 不执行本检查
