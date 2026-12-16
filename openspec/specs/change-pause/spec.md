# change-pause Specification

## Purpose
通过 `opsx pause` 和 `opsx resume` 记录变更的推进意愿。暂缓不改变任务进度或门禁结论，恢复不启动阶段。

## Requirements

### Requirement: 变更 SHALL 用独立文件记录推进意愿

变更的推进意愿 SHALL 存储在 `changeRoot/change-state.json`。该文件 SHALL 使用 UTF-8 与 LF。顶层 SHALL 只有 `version`、`state`、`reason`、`updatedAt` 四个字段。`version` SHALL 为数字 `1`，`state` SHALL 为 `enabled` 或 `paused`，`reason` SHALL 为删除首尾空白后非空的字符串，`updatedAt` SHALL 为合法的 UTC ISO 8601 时间。文件缺失 SHALL 表示 `enabled`，不得因此创建文件。

读取器 SHALL 将文件不可读、非普通文件、无效 JSON、顶层成员名重复、未知字段、未知版本或字段不合法报告为 `unknown`，包含错误原因，不得推断为 `paused`。状态 SHALL 独立于工作阶段、任务勾选与技术评审。读取器 SHALL 不把该文件视为签署字段或门禁通过证据。

文件 SHALL 最多为 16 KiB 原始 UTF-8 字节，原因删除首尾空白后 SHALL 为 1 至 1,024 个 UTF-8 字节。写入前 SHALL 核对原因与序列化大小，超限退出 2，不截短或写入。读取 SHALL 绑定已核验的普通文件描述符，有界读取，最多额外读取 1 字节判定超限；超限 SHALL 报告 `unknown`，不输出原因或截断摘要。

原因 SHALL 按规划文件的可见范围处理。CLI 帮助和写入提示 SHALL 要求非敏感说明，不得将原因作为指令。

#### Scenario: 缺少文件表示继续推进
- **WHEN** 变更没有 `change-state.json`
- **THEN** 读取结果为 `enabled`，原因和时间为 `null`
- **AND** 不创建文件

#### Scenario: 合法暂缓文件
- **WHEN** 文件的版本为 1，状态为 `paused`，原因和 UTC 时间合法
- **THEN** 读取结果为 `paused`，保留原因和时间

#### Scenario: 原因超限不写状态文件
- **WHEN** 暂缓原因删除首尾空白后超过 1,024 个 UTF-8 字节
- **THEN** 命令退出 2，不截短或写入状态文件

#### Scenario: 损坏状态不表示暂缓
- **WHEN** 文件无法读取、格式不合法或版本不为 1
- **THEN** 读取结果为 `unknown`，包含路径与错误原因
- **AND** 不把该变更作为可排除的暂缓项

#### Scenario: 顶层成员重复的文件按未知处理
- **WHEN** 文件的顶层有两个 `state` 成员，任一个为 `paused`，其余字段合法
- **THEN** 读取结果为 `unknown`，包含路径与错误原因，仍输出原始字节的摘要
- **AND** 不把该变更作为可排除的暂缓项

### Requirement: 用户 SHALL 通过明确的管理动作暂缓变更

`opsx pause <name> --reason <原因> [--repo <dir>]` SHALL 暂缓一个未归档变更。没有 `--repo` 时，仓库为当前目录向上第一个含 `openspec/` 或 `.git` 的目录。变更 SHALL 为该仓库 `openspec/changes/` 的直接子目录，不是软链接，名称不是 `archive`。缺少原因、名称不合法、变更不存在或已归档时 SHALL 退出 2，不写文件。仓库不需要在任何本机配置中登记。命令 SHALL 不运行阶段命令，不启动 headless 会话。

命令 SHALL 运行同一安装根中的 `implementation-gate.mjs state <changeRoot> --repo <repoRoot>`，取得 `changeState` 与 `changeDirectory`。命令 SHALL 不运行 `facts`，不计算实现指纹。`changeStateVersion` 不为 1 时 SHALL 退出 2，提示同步 `openspec-technical-review`。状态为 `unknown` 时 SHALL 退出 2，提示修复状态文件，不覆盖原文件。

当前状态已为 `paused` 且原因相同时，命令 SHALL 退出 0，不写文件，不改时间。需要写入时，命令 SHALL 在变更目录的写入保护 `.review-write.lock` 内按顺序核对：

1. `changeDirectory` 的设备号与 inode 等于保护内变更目录的值。不相等或缺失时退出 1。
2. `change-state.json` 不是软链接或目录。是时退出 2。
3. 文件原始字节的 SHA-256 等于读取结果的 `digest`。`digest` 为 `null` 时文件必须仍不存在。不一致时退出 1，提示状态文件在读取后已修改，请重试。

写入保护被占用时 SHALL 退出 1，不等待。核对全部通过时 SHALL 用同目录临时文件加 rename 写入 `paused`、原因与当前 UTC 时间，退出 0。同状态不同原因 SHALL 更新原因与时间。

命令 SHALL 不检查托管批次、运行锁或其他变更。命令 SHALL 不修改任务、签署字段、证据、代码、`.opsx/state.json` 或 git 状态。成功提示 SHALL 说明暂缓不隔离工作区代码。

#### Scenario: 暂缓历史变更
- **WHEN** DDD 变更为 R6、64/109，用户以非空原因运行 `opsx pause`
- **THEN** 命令退出 0，写入 `paused` 与该原因
- **AND** 原有任务、评审、证据和代码的内容不变

#### Scenario: 未配置托管的仓库可以暂缓
- **WHEN** 本机没有 `~/.openspec-autopilot/config.json`，用户在一个有 `openspec/` 的仓库中暂缓活跃变更
- **THEN** 命令退出 0，写入 `paused`

#### Scenario: 快照之后状态文件被修改
- **WHEN** 暂缓命令已运行 `state`，在取得写入保护之前另一个进程改写了 `change-state.json`
- **THEN** 命令退出 1，提示状态文件在读取后已修改
- **AND** 状态文件保持另一个进程写入的内容，不被覆盖

#### Scenario: 快照之后缺失的文件被创建
- **WHEN** `state` 显示文件缺失，取得写入保护时文件已存在
- **THEN** 命令退出 1，不写文件

#### Scenario: 同名新目录不能接受旧快照
- **WHEN** 暂缓命令读取到缺文件，原活跃目录然后归档，原位置出现同名新目录，新目录也没有状态文件
- **THEN** 命令退出 1，不向新目录写入

#### Scenario: 状态文件是软链接
- **WHEN** 目标 `change-state.json` 是软链接或目录
- **THEN** 命令退出 2，不写文件，不跟随链接

#### Scenario: 状态未知时不覆盖
- **WHEN** `state` 报告该变更为 `unknown`
- **THEN** 命令退出 2，提示修复状态文件
- **AND** 状态文件的字节不变

#### Scenario: 门禁副本没有状态契约
- **WHEN** 同一安装根中的门禁输出没有 `changeStateVersion: 1`
- **THEN** 命令退出 2，提示同步 `openspec-technical-review`，不写文件

#### Scenario: 重复暂缓不产生文件变化
- **WHEN** 已暂缓变更收到相同原因的暂缓请求
- **THEN** 命令退出 0，状态文件和时间保持不变

#### Scenario: 同状态不同原因更新原因
- **WHEN** 已暂缓变更收到另一个非空原因的暂缓请求
- **THEN** 命令退出 0，状态仍为 `paused`，原因与时间更新为本次请求的值

#### Scenario: 变更目录锁被占用
- **WHEN** 变更目录中已有 `.review-write.lock`
- **THEN** 命令退出 1，不写状态文件，不删除该锁

### Requirement: 恢复 SHALL 重新显示当前事实而不自动托管

`opsx resume <name> [--repo <dir>]` SHALL 按暂缓动作的定位、读取与写入核对执行。状态为 `unknown` 时 SHALL 退出 2，提示修复文件，不得用恢复动作覆盖损坏内容。

当前状态为 `paused` 且核对通过时，命令 SHALL 写入 `enabled`、原因 `用户恢复推进` 与当前 UTC 时间。当前状态已经为 `enabled`，或文件缺失时，命令 SHALL 不创建或改写文件。命令 SHALL 然后运行一次同一安装根的 `progress.mjs --json`，输出该变更的阶段、规则、卡点与下一步。评审未通过或证据过期 SHALL 不阻止恢复。状态写入成功但进度读取失败，或进度中没有该变更时，命令 SHALL 退出 2，说明已恢复与失败原因，不得写回 `paused`。

恢复 SHALL 不启动阶段，不修改签署字段，不清除门禁卡点。

#### Scenario: 恢复后仍需处理证据过期
- **WHEN** 暂缓变更恢复，当前事实命中 R7
- **THEN** 状态变成 `enabled`，输出 R7 的当前卡点与下一步
- **AND** 不修改证据

#### Scenario: 恢复后评审仍被阻断
- **WHEN** 暂缓变更恢复，技术评审为 `BLOCKED`
- **THEN** 状态变成 `enabled`，输出 R3
- **AND** 不把恢复作为门禁通过

#### Scenario: 已继续推进的变更重复恢复
- **WHEN** 缺少状态文件或文件已为 `enabled`
- **THEN** 恢复不创建或改写状态文件，只显示当前进度

#### Scenario: 恢复后读取进度失败
- **WHEN** 状态写入 `enabled` 成功，但然后进度视图失败
- **THEN** 命令退出 2，说明状态已恢复与读取失败的原因
- **AND** 不重新写回 `paused`

### Requirement: 暂缓 SHALL 不改变代码与门禁责任

暂缓和恢复 SHALL 只改变推进意愿。实现指纹、切片证据、双轴评审、verify 结论、提交计划和实际运行占用 SHALL 沿用原有检查。状态文件 SHALL 不能排除同工作区其他变更的代码。操作提示 SHALL 明确说明暂缓不证明未提交代码已隔离。

#### Scenario: 暂缓后代码仍进入实现检查
- **WHEN** 变更 A 暂缓，但它的源文件仍在工作区有修改
- **THEN** 变更 B 的实现指纹仍按原规则纳入这些修改
- **AND** 不因 A 暂缓而跳过证据或提交范围检查
