# local-specs-mode Specification

## Purpose
定义 OpenSpec 主规格模式以及归档和规划如何读取该配置。本地模式以代码为规划基线，并保留增量规格供归档。跟踪模式沿用主规格同步流程。本文也定义可选 Grill 门禁的分发目录。

## Requirements
### Requirement: openspec/config.yaml SHALL support local and tracked specs_mode

`openspec/config.yaml` SHALL accept an optional `specs_mode` field with values `local` or `tracked`. When `specs_mode` is omitted, the workflow SHALL default to `tracked`. When `specs_mode` is another value, config reading SHALL fail with a clear message naming the invalid value.

#### Scenario: Default mode when omitted
- **WHEN** `openspec/config.yaml` has no `specs_mode` field
- **THEN** the workflow treats `specs_mode` as `tracked` and preserves main spec sync behavior on archive

#### Scenario: Local mode skips main spec sync on archive
- **WHEN** `openspec/config.yaml` sets `specs_mode: local` and `/opsx:archive` runs on a change with delta specs
- **THEN** archive records sync choice `not-needed` with reason `specs_mode: local`, does not prompt for main spec sync, and does not write `openspec/specs/`

#### Scenario: Local mode uses live code as baseline during planning
- **WHEN** `openspec/config.yaml` sets `specs_mode: local` during explore, research or propose
- **THEN** the skill rules instruct the agent to verify current behavior from repository code rather than treating `openspec/specs/` as the authoritative baseline

### Requirement: Optional grill-policy skill SHALL reside outside default skills root

`openspec-grill-policy` SHALL reside under `optional/openspec-grill-policy/` instead of `skills/openspec-grill-policy/`, so `npx skills` and `migrate-skills.sh` do not install it into default agent skill directories unless explicitly linked by a team that enables the Grill gate.

#### Scenario: Default skills directory scan excludes grill-policy
- **WHEN** a user lists or syncs skills from `skills/`
- **THEN** `openspec-grill` is included and `openspec-grill-policy` is not under `skills/`
