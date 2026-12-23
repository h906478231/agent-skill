---
name: "OPSX: Archive"
description: Archive a completed change in the experimental workflow
allowed-tools: Bash(openspec:*)
category: Workflow
tags: [workflow, archive, experimental]
---

# /opsx:archive

读取 `skills/openspec-archive-change/SKILL.md` 并执行。优先用项目内副本；缺失时从当前 agent 的技能目录解析。沿用命令参数选择变更与规划库。

运行归档前置校验并读取正式 `verification.md`。按 `specs_mode` 处理主规格，再执行归档、非阻断遗留问题登记、完成清单、云舟与工作树交接规则。

不执行 `git add` 或 `git commit`。项目 `.gitignore` 忽略 `openspec/` 时，不得用 `git add -f` 加入产物。是否提交由用户决定。
不修改 `.gitignore`。
