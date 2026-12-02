# security-review-baseline Specification

## Purpose
安全评审基线从项目 `openspec/config.yaml` 的 `context` 与项目根 `CONTEXT.md` 读取，读不到时只用通用审查清单。

## Requirements

### Requirement: 安全评审基线 SHALL 从项目说明读取

安全评审角色文件 SHALL 不写死某个项目的鉴权、租户与加密基线。安全评审 SHALL 先读项目 `openspec/config.yaml` 的 `context` 与项目根 `CONTEXT.md` 中写明的鉴权、租户隔离、数据权限与加密做法，按项目的做法审查。两处都没有写明时，安全评审 SHALL 只按通用审查清单审查，SHALL 不套用其他项目的基线。

#### Scenario: 项目写明了鉴权做法
- **WHEN** 项目 `config.yaml` 的 `context` 写明登录统一使用 Sa-Token
- **THEN** 安全评审按 Sa-Token 的鉴权做法审查方案

#### Scenario: 项目没有说明
- **WHEN** 项目没有 `config.yaml` 的 `context`，`CONTEXT.md` 也没有写鉴权与加密做法
- **THEN** 安全评审只按通用审查清单审查，不提及 Sa-Token 或 LokraEncUtil
