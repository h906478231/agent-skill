# mvp-scope-lock Specification

## Purpose
用户在 explore 中确认最小方案时写入 `proposal.md` 的 MVP 锁，propose、update、apply 写入前的对比与询问，MVP 评审的基线，以及 apply 不自行采纳不计入裁决的评审内容、新写法先查先例。

## Requirements

### Requirement: 主人确认最小方案时 SHALL 写 MVP 锁

explore 中主人确认最小方案时，agent SHALL 在 `proposal.md` 写「MVP 锁」一节。该节 SHALL 包含：

- 确认人、日期与主人回复的原话。
- 文件数上限或行数上限，至少一项，并写明是否统计测试文件。
- 统计起点：写锁时的 `git rev-parse HEAD` 输出。
- 要保留的现有行为，逐条编号。主人没有提出保留行为时写「无」。

行数上限 SHALL 是一个总行数：新增行数加删除行数。原地修改一行 SHALL 计 2 行。agent 估算上限时 SHALL 写估算总行数的 1.5 倍，向上取整；主人给出具体上限时 SHALL 按主人的数值写。旧格式 `+<A>/−<B>` 的锁 SHALL 按 A + B 读作总行数上限。

格式 SHALL 只在 `skills/openspec-explore/shared/mvp-lock.md` 定义，其他 skill 引用该文件。

变更还没有 `proposal.md` 时，explore SHALL 在对话中给出锁的原文；propose 创建 `proposal.md` 时 SHALL 原样写入。agent SHALL 不自行修改锁的上限与保留行为。

#### Scenario: 确认最小方案后写锁
- **WHEN** explore 中主人回复「按最小方案进行修改」，最小方案为 3 个文件、估算修改 40 行，保留三项现有行为
- **THEN** `proposal.md` 有「MVP 锁」一节，写出确认人、日期、原话、文件上限 3、行数上限 60 行（新增 + 删除）、统计起点与三条保留行为

#### Scenario: 原地修改计入总行数
- **WHEN** 行数上限为 30 行，累计修改为新增 10 行、删除 12 行，其中 8 行是原地修改
- **THEN** 累计总行数为 22 行，没有超出上限，不询问主人

#### Scenario: 旧格式的锁
- **WHEN** 一个已有的锁写 `行数上限：+15/−6`，累计修改为新增 12 行、删除 7 行
- **THEN** 总行数上限按 21 行计算，累计 19 行没有超出，不询问主人

#### Scenario: 还没有 proposal 时由 propose 写入
- **WHEN** explore 中主人确认最小方案，变更目录还没有 `proposal.md`
- **THEN** explore 在对话中给出锁的原文
- **AND** propose 创建 `proposal.md` 时原样写入「MVP 锁」一节

### Requirement: propose 与 update 写入规划前 SHALL 对比 MVP 锁

`proposal.md` 有「MVP 锁」一节时，propose 与 update 在写入 `proposal.md`、`design.md`、`specs/`、`tasks.md` 之前 SHALL 逐项对比：

- 拟写规划涉及的文件数与预计行数是否超出上限。
- 拟写的需求、场景、决策或任务是否改变任一条保留行为。

存在超出项时，agent SHALL 只写入未超出的部分，再单独询问主人。问题 SHALL 逐条列出差异：锁的原文、拟写内容与超出量。主人同意后，agent SHALL 在锁的末尾增加调整记录（日期、主人、同意的差异），再写入该部分。主人不同意时 SHALL 不写入该部分。

#### Scenario: 草稿改变保留行为
- **WHEN** MVP 锁的保留行为第 2 项为「取权限失败时仍返回空页」，update 拟新增需求「取权限失败时不返回空页」
- **THEN** update 不写入这条需求，询问主人，问题写出「违反保留行为第 2 项」、锁的原文与拟写内容

#### Scenario: 主人同意超出
- **WHEN** 文件上限为 3，propose 拟写的 Impact 列出 4 个非测试文件，主人同意超出
- **THEN** 锁的末尾增加调整记录，写出日期、主人与「文件上限 3 → 4」
- **AND** propose 写入该部分

#### Scenario: 没有 MVP 锁
- **WHEN** `proposal.md` 没有「MVP 锁」一节
- **THEN** propose 与 update 不做对比，按现行规则写入

### Requirement: apply 写代码前 SHALL 对比 MVP 锁

`proposal.md` 有「MVP 锁」一节时，apply 在首个任务写代码之前 SHALL 估算全部未勾选任务的文件数与总行数，加上累计修改后对比上限。估算超出时，apply SHALL 不写任何任务的代码，暂停并询问主人。

apply 在每个任务写代码之前 SHALL 对比：

- 累计修改加上本任务拟改的文件与行数，是否超出上限。累计修改是已跟踪文件的修改（`git diff --numstat <统计起点> -- . ':(exclude)openspec'`）加上未跟踪的新文件（`git ls-files --others --exclude-standard -- . ':(exclude)openspec'` 列出的文件与行数）。统计范围按锁中写明的是否含测试文件，两者都不统计 `openspec/` 目录。
- 本任务拟写的代码是否改变任一条保留行为。

存在超出项时，apply SHALL 不写该任务的代码，暂停并询问主人，列出差异。主人同意后在锁中增加调整记录再继续。

#### Scenario: 累计行数将超出上限
- **WHEN** 行数上限为 80 行，累计修改为 70 行，本任务预计再改 15 行
- **THEN** apply 暂停，不写该任务的代码，询问主人并写出累计值、预计值与上限

#### Scenario: 首个任务之前估算已超出
- **WHEN** 行数上限为 60 行，还没有累计修改，全部 3 个未勾选任务估算共改 75 行
- **THEN** apply 在首个任务写代码之前询问主人，写出估算值与上限
- **AND** 主人回复之前，apply 不写任何任务的代码

#### Scenario: 未跟踪的新文件计入累计修改
- **WHEN** 文件上限为 3，已跟踪文件改了 2 个，本变更还创建了 1 个未跟踪文件，本任务拟再改 1 个文件
- **THEN** 累计文件数为 3，加上本任务为 4，apply 暂停询问主人

### Requirement: MVP 评审 SHALL 以 MVP 锁为基线

`mvp-review-standard.md` 的「违反 MVP 约束」SHALL 对照 MVP 锁判断：超出锁的上限，或改变锁的保留行为且没有对应的调整记录，判为 Blocker。没有 MVP 锁时 SHALL 仍对照 `design.md` 承诺的 MVP 范围。

#### Scenario: design 写入了违反保留行为的需求
- **WHEN** MVP 锁的保留行为第 2 项为「取权限失败时仍返回空页」，`design.md` 写入「取权限失败时异常直接透传」，锁中没有对应的调整记录
- **THEN** MVP 评审把它判为违反 MVP 约束的 Blocker

#### Scenario: 没有 MVP 锁时对照 design
- **WHEN** `proposal.md` 没有「MVP 锁」一节，设计声明「优先复用现有能力」却创建 3 张表
- **THEN** MVP 评审按 `design.md` 承诺的 MVP 范围判断

### Requirement: apply SHALL 不自行采纳不计入裁决的评审建议

apply SHALL 只实现 `tasks.md` 与 `design.md` 写明的内容。以下内容不计入裁决，apply SHALL 不自行采纳：

- 技术评审维度报告的「建议」与「假设外观察」附录。
- Minor finding。
- 闭环状态为 `deferred`、`risk-accepted` 或 `false-positive` 的 finding 的「建议修复」。

apply 认为需要采纳其中一条时，SHALL 暂停，询问主人：不采纳，或先用 `/opsx:update` 写入规划再实现。

#### Scenario: 评审建议与 design 写法不同
- **WHEN** `design.md` 写「finally 中清理」，第 11 轮安全维度的「建议」附录写「恢复进入前的状态」
- **THEN** apply 按 `design.md` 实现「finally 中清理」
- **AND** apply 认为应改为恢复状态时暂停询问主人，不先改代码

### Requirement: apply 新增 helper 或新写法前 SHALL 查先例

apply 在新增 `tasks.md` 与 `design.md` 没有写明的函数、类或模块，或使用仓库中没有用过的代码结构之前，SHALL 先用 `git grep` 查同类写法：

- 有先例时，SHALL 按先例的写法实现，并在任务完成输出中写出先例的 `文件:行号`。
- 没有先例时，SHALL 暂停，询问主人：使用新写法、改用主人指定的现有写法，或回到 `/opsx:update`。

#### Scenario: 没有先例的新写法
- **WHEN** apply 拟新增「保存进入前的状态并在结束时恢复」的 Supplier 包装，`git grep` 在主分支中找到 0 处同类写法
- **THEN** apply 暂停，不写该代码，询问主人并写出查询的关键词与结果

#### Scenario: 有先例的写法
- **WHEN** apply 拟新增一个工具函数，`git grep` 找到 2 处同类函数
- **THEN** apply 按先例写法实现，并在任务完成输出中写出先例的 `文件:行号`
