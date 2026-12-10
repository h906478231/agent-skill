---
name: "OPSX: Verify"
description: Verify implementation matches change artifacts before archiving (交叉验证 III - 实现与设计交叉核对)
allowed-tools: Bash(openspec:*)
category: Workflow
tags: [workflow, verify, experimental, cross-validation]
---

# /opsx:verify

读取 `skills/openspec-verify-change/SKILL.md` 并执行。优先用项目内副本；缺失时从当前 agent 的技能目录解析。沿用命令参数选择变更与规划库。

核对任务、规格、切片证据、双轴、严格校验与人工清单。受管变更用 `opsx verify-publish` 发布正式报告，旧变更经受保护入口发布。
