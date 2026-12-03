# rule-location-table Specification

## Purpose
propose 与 ff 要改现有规则时，在 proposal 中写「涉及的位置」表，列出该规则在仓库中的全部位置，定稿时由用户确认每处改不改。

## Requirements

### Requirement: propose 与 ff SHALL 在 proposal 中写「涉及的位置」表

变更要改现有规则时，propose 与 ff SHALL 在 `proposal.md` 写「涉及的位置」小节。agent SHALL 对每条要改的规则用 `git grep` 搜关键词与同义说法，表前 SHALL 写出所用的命令。

表 SHALL 列为 `位置 | 内容 | 建议`：

- 「位置」写 `文件:行号`，覆盖文档、命令副本、脚本、hook、测试与主规格。
- 「内容」写该处原文的摘要。
- 「建议」以「本次改：」或「不改：<理由>」开头。

定稿提问 SHALL 逐处列出建议，由用户确认每处改不改。变更不改现有规则时，该小节 SHALL 写「无：本变更不改现有规则」。

#### Scenario: 规则有多份副本
- **WHEN** 变更要改「Minor 不询问」，`git grep` 在 `SKILL.md`、`dual-axis-review.md` 与 `commands/opsx/quality.md` 各找到 1 处
- **THEN** 「涉及的位置」表列出这 3 处，每处写建议
- **AND** 定稿提问逐处列出建议，由用户确认

#### Scenario: 不改的位置写理由
- **WHEN** `git grep` 找到一份人读文档也写了该规则，agent 建议不改
- **THEN** 该行的建议写「不改：」与理由

#### Scenario: 变更不改现有规则
- **WHEN** 变更只新增一个独立的脚本，不改现有规则
- **THEN** 「涉及的位置」小节写「无：本变更不改现有规则」
