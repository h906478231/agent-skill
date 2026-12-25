# skill-bundled-rules Specification

## Purpose
工作流执行规则随 Skill 提供，不依赖源码仓的 docs/adr/ 与 workflow/ 文档，并由文档一致性测试守护。

## Requirements

### Requirement: 工作流执行规则 SHALL 随 Skill 提供

`skills/openspec-*` 与 `claude/commands/opsx` 中供 agent 执行的规则 SHALL 只引用随 Skill 分发的文件，或业务项目自己的文件。它们 MUST NOT 要求读取本仓的 `docs/adr/`、`workflow/` 文档，也 MUST NOT 用本仓决策编号代替规则内容。`AGENTS.md` SHALL 写明这条原则，`CLAUDE.md` 不重复。

下列用法保留：业务项目自己的 `docs/adr/` 与 `CONTEXT.md` 及旧设计中的「按 ADR-0016」兼容说明。通用 Skill SHALL 从项目声明定位业务规则，不能写死源码仓的基线目录。本仓的维护提醒由项目入口提供。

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
- **WHEN** 文件只含通用的项目知识入口说明、「按 ADR-0016」兼容说明，或 `docs/adr/NNNN-<slug>.md` 占位写法
- **THEN** 测试通过

#### Scenario: 放行文字所在的行另有引用
- **WHEN** 旧设计兼容说明所在的行增加「见 ADR-0099」
- **THEN** 测试仍然失败

#### Scenario: 维护提醒不能作为固定路径的例外
- **WHEN** 通用 Skill 在本仓维护条件下引用 `workflow/business-rules/README.md`
- **THEN** 扫描报告文件及行号。本仓 `AGENTS.md` 中指向该文档的项目声明不属于扫描对象

### Requirement: 技术评审 SHALL 使用本次安装的规则

手工和工作流分发 SHALL 从本次已确认的技术评审 Skill 目录定位角色及必读规则。不得依赖源码仓 README、搜索首个同名目录或借用其他版本。缺少必要资源时 SHALL 指出缺项，停止受影响的评审，不发布通过结论。

#### Scenario: 两个安装版本只有一个获选
- **WHEN** 项目没有源码仓 README，存在两个同名安装，调用方指定其中一个
- **THEN** 从准备输入、分发到汇总均使用指定版本，其他版本的标记不出现

#### Scenario: 无明确目录或缺件
- **WHEN** 手工入口未传目录且无法从当前加载位置确定来源、工作流调用方未传非空 `skillDir`，或选定版本缺少本次必需文件而另一版本有该文件
- **THEN** 报告无法定位的 Skill 或缺失文件的相对路径，不从另一版本读取，不继续依赖该资源的评审；未选专项或当前等级不需要的文件缺失不误阻断

### Requirement: 数据库角色 SHALL 按项目提供的约定评审

数据库角色 SHALL 仅按同版输入中的项目依据判定目录违规。不得把示例或其他项目的文件布局作为要求。

#### Scenario: 项目有自定义迁移目录
- **WHEN** 固定输入明确要求使用 `db/migration`，方案遵守该约定
- **THEN** 不因缺少 `init` 或 `test/update.sql` 报错。违反明确约定时仍按其出处指出差异

#### Scenario: 项目未指定目录
- **WHEN** 固定输入没有 SQL 目录约定
- **THEN** 不推定目录违规，仍检查表结构、索引和访问模式

### Requirement: 历史输入兼容 SHALL 不依赖说明文案

旧设计的威胁模型值 `按 ADR-0016` SHALL 仍指技能默认模型。仅在指定共享规则的兼容映射中允许该输入，不读取项目同名 ADR。检查 SHALL 保留其他引用的文件与行号。

#### Scenario: 同名文档与说明改写
- **WHEN** 项目存在含义不同的同名 ADR，或仅改写映射外的解释
- **THEN** 旧输入仍映射到默认判据，不引用该项目文档，不要求改写旧设计

#### Scenario: 重复引用或映射丢失
- **WHEN** 删除映射、重复映射、把映射放到错误小节或三级标题下或代码围栏内、把其他编号映射到默认模型，或在同一行任一单元格另加受限引用
- **THEN** 检查失败，指出缺失的约定、无效映射或多出的引用位置
