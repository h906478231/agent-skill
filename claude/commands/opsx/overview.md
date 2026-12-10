---
name: "OPSX: Overview"
description: 生成变更总览 overview.md - 文档地图/端到端流程/字段变更台账/规则条件可追溯矩阵
allowed-tools: Bash(openspec:*)
category: Workflow
tags: [workflow, overview, traceability]
---

# /opsx:overview

读取 `skills/openspec-change-overview/SKILL.md` 并执行。优先用项目内副本；缺失时从当前 agent 的技能目录解析。沿用命令参数选择变更与规划库。

按当前规划派生总览，保存分级行；有变更模型时先运行检查，再由脚本生成图。

不执行 `git add` 或 `git commit`。项目 `.gitignore` 忽略 `openspec/` 时，不得用 `git add -f` 加入产物。是否提交由用户决定。
