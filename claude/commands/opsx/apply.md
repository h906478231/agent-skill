---
name: "OPSX: Apply"
description: Implement tasks from an OpenSpec change (Experimental)
allowed-tools: Bash(openspec:*)
category: Workflow
tags: [workflow, artifacts, experimental]
---

# /opsx:apply

读取 `skills/openspec-apply-change/SKILL.md` 并执行。优先用项目内副本；缺失时从当前 agent 的技能目录解析。沿用命令参数选择变更与规划库。

读取 `apply` 指示与 contextFiles。先核对签字、规划版本和适用条件，再跑 STE 与变更模型检查。取得准入后按 Seam 实施，每项先写证据再勾选。全量回归后进入 quality 与 verify。
