---
name: "OPSX: Propose"
description: Propose a new change - create it and generate all artifacts in one step
allowed-tools: Bash(openspec:*)
category: Workflow
tags: [workflow, artifacts, experimental]
---

# /opsx:propose

读取 `skills/openspec-propose/SKILL.md` 并执行。优先用项目内副本；缺失时从当前 agent 的技能目录解析。沿用命令参数选择变更与规划库。

生成 proposal、design、delta specs 和 tasks，按指南核对依赖、范围锁、分级、切片与四问。
