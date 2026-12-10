# tigger-asset-migration Specification

## Purpose
首次迁移：把 `~/.cc-switch`、`~/.agents`、`~/.claude` 中已安装的资产迁入 `~/.tigger`。迁移前生成来源与冲突清单，执行时校验路径与内容。迁移只切换两处入口，核验与回滚不依赖 cc-switch，卸载由验收部署文档约束。

## Requirements

### Requirement: 迁移前生成来源与冲突清单

迁移工具 MUST 枚举本仓当前受管资产，以及 `~/.cc-switch`、`~/.agents`、`~/.claude` 中的已安装资产。迁移工具 MUST 不扫描 `~/.codex` 与 `~/.config/opencode`。清单 MUST 包含原路径、解析后的实际路径、内容摘要、版本证据、候选目标和未解决冲突。首次迁移 MUST 以本仓当前文件为基础，包含受管范围内的未提交修改与新增项，不从 HEAD 导出。系统 MUST 合并同名 skill、迁入外部独有 skill，并遵守版本保护，不得用旧版覆盖新版。

#### Scenario: 以当前仓库内容为迁移基础
- **WHEN** 用户从含未提交修改与新增受管资产的仓库运行一次性迁移预览
- **THEN** 基础候选包含本仓当前实际文件，而非仅包含当前提交或已安装副本
- **AND** 清单报告其他目录的同名合并项、独有项、版本保留结果与未解决冲突
- **AND** 执行迁移时复制已通过校验的选定内容，保留仓库开发源

#### Scenario: 同名内容无法判定
- **WHEN** 同名候选或已有目标的内容不同，且版本与来源证据不足以判定应使用的内容
- **THEN** 清单标记冲突，执行模式在写入前退出
- **AND** 用户指定本次候选中的保留来源后才允许切换
- **AND** 未选版本进入备份，不能凭修改时间判定新旧
- **AND** 来源选择不能让已确认较旧的版本覆盖新版

#### Scenario: 相同内容与旧 OpenSpec 副本
- **WHEN** 发现相同内容的多份文件，或 `~/.agents/skills` 有旧 OpenSpec 副本
- **THEN** 相同内容合并为一个目标
- **AND** 可确认为本仓旧内容的副本按版本保护规则使用当前仓库文件，不能判定的差异按冲突规则处理
- **AND** 替换整个目录前备份原目录，不直接删除差异内容
- **AND** 同名 skill 的活动入口解析到 `~/.tigger` 中同一个目标

#### Scenario: 其他目录独有 skill
- **WHEN** `~/.cc-switch`、`~/.agents` 或 `~/.claude` 有本仓不存在的普通 skill
- **THEN** 系统将其实际内容迁入 `~/.tigger/skills`
- **AND** 校验目标后，`~/.claude` 中的旧实体转入备份，原活动入口改为目标的软链接
- **AND** `~/.cc-switch` 中的实体与链接保持原状
- **AND** 经共享目录读取的入口由 `~/.agents/skills` 整目录链接承载
- **AND** 该项不被记为本仓发布的资产

#### Scenario: 不扫描其他工具目录
- **WHEN** `~/.codex/skills` 或 `~/.config/opencode/skills` 有本仓不存在的普通 skill
- **THEN** 首次迁移不把它列为候选
- **AND** 系统不复制、不移动、不改写该项

### Requirement: 迁移执行受到路径与内容校验保护

系统 MUST 在改写前完成全部清单校验。系统 MUST 拒绝目标越界、悬空来源和无法识别的外部链接。系统 MUST 在预览、复制、切换之间校验源内容，发现变化时退出。每次执行 MUST 使用互斥锁，阻止两个迁移实例同时修改入口。

#### Scenario: 来源在执行前发生变化
- **WHEN** 实际内容与已确认的迁移清单摘要不同
- **THEN** 系统退出并要求重新预览
- **AND** 系统不继续使用旧计划切换入口

#### Scenario: 两个迁移同时启动
- **WHEN** 已有迁移持有锁
- **THEN** 第二个实例以非零状态退出
- **AND** 第二个实例不创建新备份或改写入口

#### Scenario: 路径越界或来源悬空
- **WHEN** 来源链接无法解析，或目标路径超出受管目录
- **THEN** 系统报告路径与原因并退出
- **AND** 不复制该项，不向外部路径写入

### Requirement: 限定范围地切换入口和配置

系统 MUST 先复制并验证目标，再切换入口。系统 MUST 保留仓库开发源。系统 MUST 只切换 `~/.claude`、`~/.agents` 与 `~/.tigger/bin/opsx` 下的入口，将其中的旧安装实体转入备份，并将原活动入口改为链接；`scripts/migrate-assets.mjs` 的 `managedEntry`、`--check` 与 `--rollback` MUST 显式覆盖 `~/.tigger/bin/opsx`（检测悬空或目标偏离并在回滚时恢复）。同步与首次迁移 MUST 不读取或改写 `~/.codex/config.toml`。系统 MUST 不删除 `~/.codex` 下的 skill 链接，MUST 不在 `~/.cc-switch` 中创建链接。`trusted-scripts.mjs` MUST 同时登记 `opsxBin` 指向可信 `skills/` 安装根下的 `openspec-technical-review/scripts/opsx.mjs`。

#### Scenario: 切换技能、命令与 opsx CLI 入口
- **WHEN** 已复制内容与计划一致且冲突全部解决
- **THEN** 系统将 `~/.agents/skills` 改为整个目录的链接
- **AND** 系统切换清单中 `~/.claude` 下的技能、命令、workflow 和 agent 入口
- **AND** 系统创建或更新 `~/.tigger/bin/opsx` 指向 `~/.tigger/skills/openspec-technical-review/scripts/opsx.mjs`，且 `--check` 核验该链接、`--rollback` 可恢复其原状态
- **AND** 旧安装实体在备份中可恢复，原活动入口统一使用链接，仓库开发源保留
- **AND** 迁移不卸载 cc-switch

#### Scenario: 不改写 Codex 配置与旧根
- **WHEN** Codex 配置禁用了迁移清单内的旧副本，且 `~/.codex/skills` 有指向旧副本的链接
- **THEN** 系统不修改 `~/.codex/config.toml`
- **AND** `~/.codex/skills` 中的链接与文件保持原状
- **AND** `~/.cc-switch` 中的条目保持原状

### Requirement: 核验与回滚不依赖 cc-switch 运行

系统 MUST 提供只读核验，检查清单完整性、链接实际目标、内容和旧路径残留。核验 MUST 只检查 `~/.claude` 与 `~/.agents` 下的入口。系统 MUST 保存迁移前的实体、入口与配置备份，并记录改写顺序。执行失败 MUST 尝试逆序恢复已改入口。回滚 MUST 校验迁移后变化，不得覆盖后续修改。回滚 MUST 接受本变更之前的运行记录登记的路径。

#### Scenario: 完成后核验
- **WHEN** 用户运行迁移核验
- **THEN** 系统检查 `~/.claude` 与 `~/.agents` 下每个受管入口的实际目标与内容
- **AND** 这两处指向 cc-switch 的链接数量为 0 才返回成功
- **AND** 来源记录中两处以外的入口不参与核验
- **AND** 输出区分文件核验和尚需实际工具执行的加载验收

#### Scenario: 切换途中失败
- **WHEN** 某个入口切换失败
- **THEN** 系统根据操作记录逆序恢复之前已改入口和配置
- **AND** 若本次切换替换了旧实体，则从备份恢复该实体
- **AND** 系统报告未恢复项与备份路径
- **AND** 未完成的运行不被标为成功

#### Scenario: 回滚前出现用户修改
- **WHEN** 当前文件与本次切换完成时的记录不同
- **THEN** 回滚报告冲突并保留用户修改
- **AND** 不用整个旧 Codex 配置覆盖新配置

#### Scenario: 回滚升级前的运行记录
- **WHEN** 运行记录登记了 `~/.config/opencode`、`~/.codex` 或 `~/.cc-switch` 下的路径，或登记了 `~/.codex/config.toml`
- **THEN** `--rollback` 按记录恢复这些路径
- **AND** 遇到后续修改时，回滚报告冲突并保留用户修改

### Requirement: 卸载由验收部署文档约束

变更 MUST 提供 `deployment.md`，记录供应商本地备份、迁移顺序、回滚、三个工具的加载验收及卸载条件。工具 MUST 不读取或导出供应商凭证。卸载操作 MUST 由用户在验收完成后执行。

#### Scenario: 满足卸载前条件
- **WHEN** 用户准备删除 cc-switch
- **THEN** 文档要求先退出 cc-switch 及资产更新进程
- **AND** 文档要求先备份供应商配置和旧资产
- **AND** 文件核验与三个工具的加载验收全部通过后才进入卸载步骤
- **AND** 仅保留旧路径的回滚方案不被视为删除旧目录后仍可用
