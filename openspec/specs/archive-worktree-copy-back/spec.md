# archive-worktree-copy-back Specification

## Purpose
在 git 工作树中归档后把归档目录与未被 git 跟踪的主规格复制回主检出，归档时检查交给其他变更的事项是否写入对方提案，以及并行实现时在工作树中从 propose 到 archive 的做法。

## Requirements

### Requirement: 在工作树中归档后 SHALL 复制回主检出

archive 在完成清单与云舟任务两个步骤之后 SHALL 判断是否在工作树中归档：`git rev-parse --git-dir` 与 `git rev-parse --git-common-dir` 解析为不同的绝对路径，并且归档目录被 git 忽略。两条都满足时，archive SHALL 把归档目录与 `archive-sync.md` 列出、未被 git 跟踪的主规格复制到主检出（`--git-common-dir` 的上一级目录）。在工作树运行 `git ls-files -- <规划目录>/specs` 有输出时，本项目用 git 跟踪主规格，archive SHALL 不复制任何主规格，在摘要中写明合并分支时由 git 带到主检出。

复制前 archive SHALL 逐项核对：

- 主检出的归档目录不存在时可以写入；存在并且内容相同时跳过；存在并且内容不同时为冲突。
- 主规格的 SHA-256 等于 `archive-sync.md` 记录的写前版本时可以写入；等于目标版本时跳过；其他情况为冲突。主规格的同步状态不是 `synced` 时 SHALL 不复制主规格。

有冲突时，archive SHALL 不写入任何对象，列出冲突并询问用户，用户回复之前 SHALL 不覆盖。复制后 archive SHALL 逐字节核对每个对象，在摘要中写出核对结果。archive SHALL 不写入主检出中本变更以外的文件。

两条判断有一条不满足时，archive SHALL 不复制；移交事项检查照常执行。

#### Scenario: 在工作树中归档
- **WHEN** 在工作树中归档 `demo`，主检出没有 `changes/archive/2026-12-01-demo`，工作树运行 `git ls-files -- openspec/specs` 没有输出，主规格 `demo-cap/spec.md` 等于写前版本
- **THEN** archive 把归档目录与该主规格复制到主检出，逐字节核对一致，摘要写出复制的文件数与核对结果

#### Scenario: 项目用 git 跟踪主规格
- **WHEN** 在工作树中归档 `demo`，新增主规格 `demo-cap/spec.md` 还没有提交，工作树运行 `git ls-files -- openspec/specs` 有输出
- **THEN** archive 只复制归档目录，不复制该主规格
- **AND** 摘要写明本项目用 git 跟踪主规格，合并分支时由 git 带到主检出

#### Scenario: 主规格已被修改
- **WHEN** 在工作树中归档 `demo`，工作树运行 `git ls-files -- openspec/specs` 没有输出，主检出的 `demo-cap/spec.md` 既不等于写前版本，也不等于目标版本
- **THEN** archive 不复制归档目录与主规格，列出冲突的路径与三个 SHA-256，询问用户

#### Scenario: 在主检出中归档
- **WHEN** 在主检出中归档 `demo`，`--git-dir` 与 `--git-common-dir` 相同
- **THEN** archive 不执行复制，归档摘要不写复制结果；移交事项检查照常执行

#### Scenario: 项目不跟踪主规格
- **WHEN** 在 lokra 的工作树中归档 `demo`，`openspec/` 整体被忽略，工作树运行 `git ls-files -- openspec/specs` 没有输出
- **THEN** archive 按核对表复制主规格

### Requirement: 归档时 SHALL 检查移交事项写入对方提案

archive SHALL 检查本变更交给其他变更的事项：技术评审 `deferred` 处理记录的「去向」写了变更名，或 `proposal.md`「不做」写明交给某个变更。对每条事项，archive SHALL 在工作树与主检出的对方 `proposal.md` 中查找问题编号或事项原文。找不到对方变更或对方提案中没有该事项时，archive SHALL 在归档摘要中提示，SHALL 不阻断归档，SHALL 不修改对方提案。

#### Scenario: 移交事项没有写入对方提案
- **WHEN** 归档的变更有一条 `deferred` 记录 STD-02，去向为 `harden-scrm-datascope`，该变更的 `proposal.md` 没有 STD-02 与事项原文
- **THEN** 归档摘要写出一行提示：STD-02、去向 `harden-scrm-datascope`、对方提案中没有该事项
- **AND** 归档照常完成

### Requirement: 并行实现的做法 SHALL 写已经用过的做法

`phases.md`「同一检出只实现一个变更」SHALL 写：要并行实现时，用 `git worktree add` 建单独的检出，从 propose 到 archive 都在工作树中运行；`openspec/` 被 git 忽略时，由 archive 复制回主检出。该节 SHALL 不再建议链接变更目录，SHALL 不再写「还没有在真实变更上试过」。

#### Scenario: 并行实现的做法
- **WHEN** 读者查看 `phases.md`「同一检出只实现一个变更」
- **THEN** 该节写出在工作树中从 propose 到 archive 并由 archive 复制回主检出，并引用 `worktree-copy-back.md`
