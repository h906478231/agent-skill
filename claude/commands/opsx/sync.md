---
name: "OPSX: Sync"
description: Sync delta specs from a change to main specs
allowed-tools: Bash(openspec:*)
category: Workflow
tags: [workflow, specs, experimental]
---

# /opsx:sync

读取 `skills/openspec-sync-specs/SKILL.md` 并执行。优先用项目内副本；缺失时从当前 agent 的技能目录解析。沿用命令参数选择变更与规划库。

核对 `specs_mode`。tracked 模式按能力合并增量需求，验证并保留活跃变更。
