---
name: "OPSX: Quality"
description: 实现后双轴独立评审（Phase 5.5）- 同一固定基线并行跑 Standards Review 与 Spec Fidelity Review，汇总裁决
allowed-tools: Bash(openspec:*), Bash(git diff:*), Bash(git log:*), Bash(git status:*), Bash(node:*)
category: Workflow
tags: [workflow, review, quality]
---

# /opsx:quality

读取 `skills/openspec-code-quality/SKILL.md` 并执行。优先用项目内副本；缺失时从当前 agent 的技能目录解析。沿用命令参数选择变更与规划库。

固定同一实现基线，让 Standards 与 Spec Fidelity 独立复核，按 `opsx quality-publish` 发布。核对双轴裁决、基线与未闭环问题。

不执行 `git add` 或 `git commit`。项目 `.gitignore` 忽略 `openspec/` 时，不得用 `git add -f` 加入产物。是否提交由用户决定。
