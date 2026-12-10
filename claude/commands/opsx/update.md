---
name: "OPSX: Update"
description: Update a change - revise existing planning artifacts and keep them coherent (Experimental)
allowed-tools: Bash(openspec:*)
category: Workflow
tags: [workflow, artifacts, experimental]
---

# /opsx:update

读取 `skills/openspec-update-change/SKILL.md` 并执行。优先用项目内副本；缺失时从当前 agent 的技能目录解析。沿用命令参数选择变更与规划库。

核对规划档位、实现范围和任务扩展。受管变更修改规划后走 `opsx diff-check`，方案变更先重审，负责人重新批准。旧变更保留原登记和写入规则。
