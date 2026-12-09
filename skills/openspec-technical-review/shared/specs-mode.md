# 主规格模式（`specs_mode`）

1. 以 `openspec status --change "<name>" --json` 返回的 `planningHome.root` 定位规划仓。没有 status 结果时，用 `openspec context --json` 的 `root.path`。已选择独立规划仓时，CLI 命令沿用同一个 `--store <id>`。在尚未初始化 OpenSpec 的项目中探索时，按缺失配置处理。
2. 将 `<规划仓根目录>/openspec/config.yaml` 作为 YAML 读取，只取顶层键 `specs_mode`。文件或该键缺失时取 `tracked`。
3. `specs_mode` 只接受字符串 `local` 或 `tracked`。其他值（包括 `null`）停止当前命令，报出配置文件路径、键名和无效值。YAML 无法读取或解析时报告具体错误并停止。

`tracked` 沿用现有主规格基线与归档同步流程。

`local` 下，explore、research、propose 和 ff 从当前实现仓的代码核实系统现状。`openspec/specs/` 不作为现行基线。变更仍编写和归档增量规格。首次归档采用 `not-needed` 分支，原因是 `specs_mode: local`。
