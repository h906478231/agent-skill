---
name: "OPSX: Fast Forward"
description: Create a change and generate all artifacts needed for implementation in one go
allowed-tools: Bash(openspec:*)
category: Workflow
tags: [workflow, artifacts, experimental]
---

# /opsx:ff

读取 `skills/openspec-propose/SKILL.md` 并执行。优先用项目内副本；缺失时从当前 agent 的技能目录解析。沿用命令参数选择变更与规划库。

按 CLI 依赖顺序生成规划。读取现有调研，写第一性原理、方案对比、切片和分级，按 propose 的卡点校验与交接。
