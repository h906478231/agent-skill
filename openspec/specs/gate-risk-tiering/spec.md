# gate-risk-tiering Specification

## Purpose
门禁风险分级：编码前评审范围由业务后果与技术影响决定，重要规则先独立复核，升级信号映射到固定评审维度，编码后双轴评审独立于编码前分级。
## Requirements
### Requirement: Upgrade signals SHALL map to fixed review dimensions

`gate-levels.md` SHALL 保留一份信号映射。修改异步、MQ、并发消费、重试、幂等或状态机映射到 `concurrency`。租户隔离、权限、敏感数据、对外开放接口或用户上传映射到 `security`。创建表、唯一索引或修改字段类型映射到 `database`。批量至少 1 万条或大数据量映射到 `performance`。新增跨模块依赖或模块映射到 `architecture`。命中信号的并集是技术专项的下限，不是上限。角色选择还 SHALL 纳入有具体审查对象的技术影响。

#### Scenario: Signal mapping produces the dimension set
- **WHEN** 创建表且本次按批处理 10000 条记录
- **THEN** 至少纳入数据库和性能，MVP 与完整方案结果相同

#### Scenario: 存在信号表以外的审查对象
- **WHEN** 修改缓存读取顺序改变一致性保证，未新增模块
- **THEN** 按数据来源和失败路径纳入架构，不得只查信号关键词

### Requirement: The post-coding dual-axis review SHALL stay independent of the pre-coding tier

编码前免审或减少角色 SHALL NOT 降低实现后双轴评审要求。方案为 MVP 或等级为 L2、L3 时双轴必需。非 MVP 的 L0、L1 推荐，已生成的报告仍须检查。旧 MVP 行、缺分级行时的证据回退及旧变更不追溯规则保留。

#### Scenario: Skipped technical review still runs the dual-axis review
- **WHEN** L1 局部修复有可核对的免审依据，方案为 MVP，实施完成
- **THEN** 双轴仍必需，缺少报告不能归档

#### Scenario: 非 MVP 的普通 L1
- **WHEN** 同一免审修复选择完整方案，等级 L1，未生成双轴报告
- **THEN** 不因报告缺失单独阻断归档，仍须验证回归场景

### Requirement: Upgrade signals SHALL match only behaviors added or modified by the change

An upgrade signal in `gate-levels.md` SHALL count as matched only when the behavior added or modified by the current change triggers that signal. A keyword that appears only in the problem background, historical context or description of untouched existing systems SHALL NOT trigger an upgrade signal. When whether a modified behavior triggers a signal is uncertain, the reviewer SHALL treat the signal as matched.

A repair change that fixes defects or remaining items of an archived change SHALL start from the dimensions touched by the current modification, rather than automatically inheriting `L3` from the archived change.

#### Scenario: Background mention of retry does not trigger concurrency
- **WHEN** a change modifies only log formatting and `proposal.md` mentions in its background that the existing worker uses retry
- **THEN** the retry upgrade signal does not match
- **AND** the change is not promoted to run `concurrency`

#### Scenario: Repair change starts from dimensions touched by the fix
- **WHEN** an archived `L3` change has a follow-up fix that changes only a local file-parsing rule without touching database tables or concurrency
- **THEN** the follow-up change evaluates signals only against the file-parsing fix and does not automatically inherit `L3`

### Requirement: Pre-coding technical review SHALL allow skipping dimensions without a review target

评审 SHALL 逐项检查五个技术专项。`gate-levels.md` 不再按 L 等级或 MVP 固定角色集合。每个纳入项说明信号或受影响规则及审查对象。每个排除项给出非空客观理由，允许共用一条具体依据。命中信号的专项与必需业务角色 SHALL NOT 排除。未能判断的专项先查明事实，仍有技术风险时纳入。无需技术专项时允许只选业务角色。免审不调用评审工作流。

`technical-review-gate.workflow.js` SHALL 校验分级、角色全集、信号映射、未选原因和业务复核判定。拒绝未知角色、重复、遗漏、矛盾、空理由、必评集合为空或缺少必选角色。旧 `tier: 'mvp'`、`addRoles`、`skipRoles` 不能单独决定范围。旧调用缺新判定时 SHALL 在分发前停止，提示重新分级。工作流的 `roles` 只用于已核对范围的增量重走。发布命令的 `roles` 则是全部应审角色。分级行与汇总须一致。

#### Scenario: Full change without database skips database with objective reason
- **WHEN** 完整方案只改 JSON 写入的重试，不涉及表、索引或 SQL，未改变重要业务规则
- **THEN** 纳入并发，记录数据库不适用的依据，其他专项按影响判定

#### Scenario: Skipping a signal-mapped dimension is rejected
- **WHEN** 变更修改重试，调用方排除并发
- **THEN** 在分发前拒绝请求

#### Scenario: Skipping a signal-mapped dimension already in the base level is rejected
- **WHEN** L2 变更修改权限判定，调用方以等级为由排除安全
- **THEN** 拒绝此次选择，安全与业务复核均必需

#### Scenario: Skipping all dimensions or giving an empty reason is rejected
- **WHEN** 必评变更未选择任何角色，或未选项的理由为空
- **THEN** 不调度角色，不发布通过裁决

#### Scenario: MVP tier rejects addRoles and skipRoles
- **WHEN** 调用仍传旧 MVP 参数和 `addRoles` 或 `skipRoles`，没有按业务影响分级
- **THEN** 拒绝调用，提示重新分级，不按旧路径免审

### Requirement: 按业务后果与技术影响选择编码前评审

`propose`、`ff`、`update` 和 `review` SHALL 使用同一判据。先按 `business-rule-review` 核对规则及覆盖。L0 无业务或关键技术行为变化。L1 是可界定的局部变化，未命中重要规则或升级信号。新增业务流程、重要规则、升级信号或跨模块影响至少 L2。多模块分布式一致性、核心表创建、全栈重大改造或错误会造成不可逆的重大损失时为 L3。多个条件取最高等级。L3 逐项检查全部维度的适用性，保留第二人复核建议。风险不明不得降级。

L0/L1 仅在影响边界可证明、关键风险为零、没有独立审查对象且有验证依据时 SHALL 记录免审。L1 有专项对象则评对应维度。L2/L3 SHALL 评审并签字，不允许空集合。确无技术对象而存在跨流程业务约束时由业务角色复核。不能说明任何审查对象时先补充分级依据。MVP 锁和方案边界不能豁免规则检查。

#### Scenario: 同一局部缺陷两种方案同判
- **WHEN** 只恢复已有筛选要求，已查直接调用方，给出分页和权限不变的回归场景，无技术审查对象
- **THEN** MVP 与完整方案均为 L1 免审，记录依据，不创建评审汇总

#### Scenario: 同一重要规则两种方案同判
- **WHEN** 改变积分取整规则，影响用户权益，五个技术专项无对象
- **THEN** 两种方案均至少为 L2，仅业务复核，不能跳过签字

#### Scenario: 技术专项不依赖业务角色
- **WHEN** 只修改内部重试间隔，未改变重要业务规则，唯一审查对象是重试时序
- **THEN** 仅评并发，不因等级额外调用数据库、安全或业务角色

#### Scenario: 局部缺陷仍有专项对象
- **WHEN** L1 修复调整查询路径，虽无表结构或批量变化，但执行计划需要数据库专项判断
- **THEN** 纳入数据库，不能以任务名为缺陷直接免审

### Requirement: 开工必须有可核对的免审或评审依据

新规划 SHALL 在 `overview.md` 分级行区分方案、L 等级、免审或必评、业务复核、专项、依据和规划版本。变更总览刷新时保留。无汇总时，开工检查、hook 可定位的请求和进度视图 SHALL 只认可与当前规划相符的免审或已识别的旧变更例外。新规划缺判定、判定过期、必评无汇总或缺应有报告时 SHALL 停止。已存在汇总时 SHALL NOT 用免审覆盖签字、裁决、规划与条件检查。旧记录不批量改写。

新规划在 `proposal.md` 标明 `评审依据版本：1`。受管变更 SHALL 由 `check-plan` 提交分级行和状态。非受管变更只写分级行。两种路径均按相同规则检查，不能用方案名称、旧 `tier` 或缺少信号自动签发免审。已发布的应审集合与新判定不符时，SHALL 停止准入，核对重审范围。受管变更缺状态、状态与行冲突或批准版本失效时不得按旧签字放行。

#### Scenario: 推荐方案不是候选中的 MVP
- **WHEN** 仅候选 A 是 MVP，实际推荐方案 B 涉及权益，未命中技术信号
- **THEN** 按 B 的影响选择至少 L2 和独立业务复核，`check-plan` 不因出现 MVP 推荐开工

#### Scenario: 规划未改但角色集合变了
- **WHEN** 评审分发后分级行删除了应审安全专项，受管状态与规划未变
- **THEN** 发布、开工和归档都拒绝该判定，不能只比较规划哈希

#### Scenario: 缺报告不是免审
- **WHEN** 已决定只做业务复核，尚未生成汇总
- **THEN** 进度视图提示评审，开工检查与可定位的 hook 均不得放行

#### Scenario: 新增场景使免审过期
- **WHEN** 免审后新增一份权限场景规格
- **THEN** 原免审不再放行，重新判定为业务复核和安全评审

#### Scenario: 已有汇总不可被免审覆盖
- **WHEN** 现有汇总未签字，分级行却写免审
- **THEN** 阻止开工，不删除汇总或代填签字
