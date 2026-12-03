# archive-task-scan Specification

## Purpose
归档询问用户之前，列出 tasks.md 中写着「归档前」与「未运行」的行。

## Requirements

### Requirement: 归档 SHALL 在询问用户之前列出有问题的任务

归档前置校验 SHALL 在其他各项之前扫描 `tasks.md`：写着「归档前」的行（不含「归档前置」），写着「未运行」或「没有运行」的行。有结果时，archive SHALL 在本次归档的第一个询问的问题文字中逐行写出 `tasks.md:<行号>` 与原文，SHALL 提供选项 `停止归档`。本次归档没有询问时，archive SHALL 在移动之前单独询问一次，选项为 `继续归档` 与 `停止归档`。用户选 `停止归档` 时 SHALL 不移动。扫描结果 SHALL 不阻断归档。

#### Scenario: 归档前要做的事列在询问中
- **WHEN** 旧变更的 `tasks.md:57` 写「归档前要先改 delta」，archive 询问「验证已通过」
- **THEN** 问题文字先写出 `tasks.md:57` 与原文，选项中有 `停止归档`

#### Scenario: 已勾选但未运行的任务列在询问中
- **WHEN** `tasks.md:25` 是已勾选的任务行，行尾写「（未运行，见文末勾选说明）」，archive 询问规格同步的选择
- **THEN** 问题文字先写出 `tasks.md:25` 与原文

#### Scenario: 没有询问时单独询问一次
- **WHEN** 变更没有增量规格，也不是旧变更，`tasks.md:12` 写「归档前补跑测试」
- **THEN** archive 在移动之前询问一次，选项为 `继续归档` 与 `停止归档`
- **AND** 用户选 `停止归档` 时目录不移动
