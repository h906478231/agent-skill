# skill-bundled-rules Specification

## Purpose
工作流执行规则随 Skill 提供，不依赖源码仓的 docs/adr/ 与 workflow/ 文档，并由文档一致性测试守护。

## Requirements

### Requirement: 工作流执行规则 SHALL 随 Skill 提供

`skills/openspec-*` 与 `claude/commands/opsx` 中供 agent 执行的规则 SHALL 只引用随 Skill 分发的文件，或业务项目自己的文件。它们 MUST NOT 要求读取本仓的 `docs/adr/`、`workflow/` 文档，也 MUST NOT 用本仓决策编号代替规则内容。`AGENTS.md` SHALL 写明这条原则，`CLAUDE.md` 不重复。

下列用法保留：业务项目自己的 `docs/adr/` 与 `CONTEXT.md`、旧设计中的「按 ADR-0016」兼容说明、只在维护本仓时生效的业务规则基线提醒。

#### Scenario: 业务项目没有源码仓文档
- **WHEN** 业务项目安装 Skill 与命令，项目中没有本仓的 `docs/adr/` 与 `workflow/`
- **THEN** 流程、分级、签署限制与 STE 规则都能从已安装的 Skill 中读到

#### Scenario: 业务项目术语表没有测试分类
- **WHEN** 业务项目的 `CONTEXT.md` 没有「测试分类」条目，或没有 `CONTEXT.md`
- **THEN** agent 按 `tdd-discipline.md` 的分类表区分单元测试、集成测试与 e2e 测试，门禁结果不变

#### Scenario: 业务项目使用自己的 ADR
- **WHEN** 业务项目有 `docs/adr/`，grill 访谈产生满足三条件的决策
- **THEN** `openspec-grill` 照常读取已有 ADR，经用户同意后写入新 ADR

### Requirement: 文档一致性测试 SHALL 报告对源码仓文档的引用

`npm run test:consistency` SHALL 扫描 `skills/openspec-*` 的 `.md` 与 `.workflow.js` 文件，以及 `claude/commands/opsx` 的 `.md` 文件。发现本仓决策编号、`docs/adr/` 的编号文件或 `workflow/` 文档路径时 SHALL 失败，并写出文件与行号。放行 SHALL 只针对保留用法的原文，同一行的其他引用仍要报告。

#### Scenario: 新增决策编号引用
- **WHEN** 某个 Skill 的规则写入「见 ADR-0099」或「见 `workflow/示例.md`」
- **THEN** 测试失败，输出该文件与行号

#### Scenario: 保留用法不误报
- **WHEN** 文件只含本仓基线提醒、「按 ADR-0016」兼容说明，或 `docs/adr/NNNN-<slug>.md` 占位写法
- **THEN** 测试通过

#### Scenario: 放行文字所在的行另有引用
- **WHEN** 基线提醒所在的行增加「见 ADR-0099」
- **THEN** 测试仍然失败
