# legacy-change-archive Specification

## Purpose
verification.md 规则之前创建的变更，缺 verify 报告时取得用户确认后归档，进度视图标出这类变更。

## Requirements

### Requirement: 门禁 SHALL 判定变更是否早于 verify 报告规则

门禁 `facts` 的 `verification` SHALL 输出 `predatesVerifyRule`。`.openspec.yaml` 的 `created` 早于 2026-10-23 时 SHALL 为 `true`，等于或晚于时 SHALL 为 `false`，读不到日期时 SHALL 为 `null`。门禁 SHALL 不读目录时间。

#### Scenario: 早于分界日期创建的变更是旧变更
- **WHEN** `.openspec.yaml` 写 `created: 2026-10-20`，变更目录没有 `verification.md`
- **THEN** `facts` 的 `verification.predatesVerifyRule` 为 `true`

#### Scenario: 分界当天创建的变更不是旧变更
- **WHEN** `.openspec.yaml` 写 `created: 2026-10-23`
- **THEN** `facts` 的 `verification.predatesVerifyRule` 为 `false`

### Requirement: 进度视图 SHALL 标出可以确认后归档的旧变更

旧变更没有 verify 报告时，进度视图 SHALL 命中规则 R12，阶段 SHALL 为 archive，卡点 SHALL 为「旧变更：取得验证确认后可归档」，下一步 SHALL 为 `/opsx:archive <name>`。R12 SHALL 排在 R9 之前。

#### Scenario: 进度视图标出旧变更
- **WHEN** 变更的 `created` 为 2026-10-20，任务全部勾选，没有 `verification.md`
- **THEN** 进度视图的规则为 R12，卡点为「旧变更：取得验证确认后可归档」，下一步为 `/opsx:archive <name>`

### Requirement: 旧变更 SHALL 取得用户确认后归档

旧变更没有 `verification.md` 时，archive SHALL 不拒绝归档，SHALL 询问用户「验证已通过」，SHALL 把用户原话写入 `discussion-log.md` 与归档摘要。受保护移动的请求带用户原话时，SHALL 只在没有 `verification.md` 并且 `predatesVerifyRule` 为 `true` 时跳过 verify 报告的指纹与结论核对，其他核对 SHALL 不变。

#### Scenario: 旧变更带用户原话归档
- **WHEN** 旧变更没有 `verification.md`，用户回答「验证已通过」，受保护移动的请求带用户原话
- **THEN** 目录移到归档目录，同步记录照常写入

#### Scenario: 新变更带用户原话仍拒绝移动
- **WHEN** 变更的 `created` 为 2026-11-01，没有 `verification.md`，请求带用户原话
- **THEN** 受保护移动拒绝移动，写出原因，目录不变

#### Scenario: 归档技能写出旧变更分支
- **WHEN** 读者查看归档技能的「Phase 6 验证」
- **THEN** 该条保留「没有该文件时拒绝归档」，并写出旧变更取得用户确认后归档的分支
