# gate-risk-tiering Specification

## Purpose
门禁风险分级：编码前技术评审范围由方案类型（MVP/完整）与升级信号共同决定，升级信号映射到固定评审维度，编码后双轴评审独立于编码前分级。
## Requirements
### Requirement: The pre-coding review scope SHALL depend on both solution type and upgrade signals

The technical review SHALL classify a change by two inputs: the solution type selected in `design.md` (MVP or full) and the upgrade signals listed in `gate-levels.md`. The classification SHALL decide the pre-coding review scope as follows:

| Solution type | Upgrade signals | Pre-coding review scope |
|---|---|---|
| MVP | none | Skip the technical review. Do not create `review-summary.md`. |
| MVP | one or more | Run only the dimensions mapped from the matched signals, with the MVP review standard. |
| Full | none | Run the base dimensions of the change level (`L0` exempt, `L1` database + security, `L2` architecture + database + security + performance, `L3` all five). |
| Full | one or more | Raise the base level to at least `L2`, then run the union of the base dimensions and the dimensions mapped from the matched signals, instead of forcing all five dimensions of `L3`. `L3` applies only when the change itself matches the `L3` structural scope. The tier line records the base level, so the post-coding dual-axis review stays required. |

When the classification is uncertain, the reviewer SHALL use the higher scope.

#### Scenario: MVP change without upgrade signals skips the technical review
- **WHEN** `design.md` selects an MVP solution and the change matches no upgrade signal
- **THEN** the technical review is skipped and no `review-summary.md` is created
- **AND** the first lines of `overview.md` record the solution type, the matched signals (none), the decision maker and the date

#### Scenario: MVP change with tenant isolation and MQ retry runs two dimensions
- **WHEN** `design.md` selects an MVP solution and the change matches the signals "tenant isolation" and "MQ retry"
- **THEN** the technical review runs only the security and concurrency dimensions with the MVP review standard
- **AND** `review-summary.md` lists the other three dimensions as not applicable with the matched-signal table as the reason

#### Scenario: Full change with retry signal starts from L2 and adds concurrency
- **WHEN** `design.md` selects a full solution whose structure matches only `L1`, and the change adds retry logic without matching database schema or large-batch signals
- **THEN** the base level becomes `L2` and the derived scope is the four `L2` dimensions plus `concurrency`
- **AND** the tier line of `overview.md` records `L2`, so the post-coding dual-axis review is required before archive

### Requirement: Upgrade signals SHALL map to fixed review dimensions

`gate-levels.md` SHALL define one mapping table from upgrade signals to review dimensions. The MVP-with-signals scope SHALL be the union of the dimensions mapped from all matched signals.

#### Scenario: Signal mapping produces the dimension set
- **WHEN** the matched signals are "new table" and "batch of 10,000 rows or more"
- **THEN** the review dimensions are database and performance

### Requirement: The post-coding dual-axis review SHALL stay independent of the pre-coding tier

Skipping or reducing the pre-coding technical review SHALL NOT change the applicability of the dual-axis review. Only level L0 stays exempt from the dual-axis review.

#### Scenario: Skipped technical review still runs the dual-axis review
- **WHEN** an MVP change without upgrade signals finishes apply
- **THEN** `/opsx:quality` runs both review axes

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

For a full-solution change that enters technical review, the reviewer or user MAY mark a dimension in the derived scope as not applicable when the change has no review target for that dimension (such as no database table, index or SQL change for `database`). Skipping a dimension SHALL obey all four guards:

1. Each skipped dimension SHALL have a non-empty objective reason naming the absent review target.
2. At least one dimension SHALL remain in the review scope after applying skips.
3. A dimension directly mapped from a matched upgrade signal SHALL NOT be skipped.
4. Each skipped dimension and its reason SHALL appear in the tier line of `overview.md` and in the summary table of `review-summary.md` as「不适用（理由：...）」. The tier line and the summary SHALL also list all signal-mapped dimensions.

Skipping a pre-coding dimension SHALL NOT change the applicability of the post-coding dual-axis review.

`technical-review-gate.workflow.js` SHALL support optional parameters `addRoles` (all dimension keys mapped from the matched upgrade signals, including keys already in `LEVEL_ROLES[level]`) and `skipRoles` (object mapping known dimension keys to non-empty reason strings) on the full-solution path (`!mvp`). The workflow SHALL compute effective scope as `(LEVEL_ROLES[level] ∪ addRoles) \ keys(skipRoles)`, SHALL reject empty reasons, overlap between `addRoles` and `skipRoles`, empty effective scope, or `addRoles`/`skipRoles` passed with `tier: 'mvp'`, and SHALL include `skipped` in its return value.

#### Scenario: Full change without database skips database with objective reason
- **WHEN** a full `L2` change with `addRoles: ['concurrency']` modifies only JSON files and passes `skipRoles: { database: '无数据库表、索引与 SQL 修改', performance: '无批量与大数据量处理' }`
- **THEN** the workflow runs `architecture`, `security` and `concurrency`, returns `skipped` with `database`, `performance` and their reasons, and instructs the summary to mark them as not applicable with those reasons

#### Scenario: Skipping a signal-mapped dimension is rejected
- **WHEN** the workflow is called with `level: 'L2'`, `addRoles: ['concurrency']` and `skipRoles: { concurrency: '跳过并发' }`
- **THEN** the workflow throws an error rejecting the overlap between `addRoles` and `skipRoles`

#### Scenario: Skipping a signal-mapped dimension already in the base level is rejected
- **WHEN** a full change matches the "permission check" signal, and the workflow is called with `level: 'L2'`, `addRoles: ['security']` and `skipRoles: { security: '无鉴权代码修改' }`, or matches the "new table" signal with `addRoles: ['database']` and `skipRoles: { database: '无表' }`
- **THEN** the workflow throws an error rejecting the overlap between `addRoles` and `skipRoles`

#### Scenario: Skipping all dimensions or giving an empty reason is rejected
- **WHEN** the workflow is called with `level: 'L1'` and `skipRoles: { database: '无表', security: '无权限' }`, or with `skipRoles: { database: '   ' }`
- **THEN** the workflow throws an error without launching review sub-agents

#### Scenario: MVP tier rejects addRoles and skipRoles
- **WHEN** the workflow is called with `tier: 'mvp'`, `roles: ['security']` and `skipRoles: { database: '无表' }`
- **THEN** the workflow throws an error stating that MVP tier takes only mapped `roles`
