---
name: "OPSX: Recap"
description: 为已归档变更生成完成清单 recap.md（新增/修改/删除/修复/没做与遗留）；不带参数时按主题打印跨变更总表
allowed-tools: Bash(openspec:*)
category: Workflow
tags: [workflow, recap, archive]
---

# /opsx:recap

读取 `skills/openspec-change-recap/SKILL.md` 并执行。优先用项目内副本；缺失时从当前 agent 的技能目录解析。沿用命令参数选择变更与规划库。

从已归档证据生成或重建完成清单。按 ID 关联双轴类别与状态，包含已移出开放 Findings 的 `update-design` 与旧 C2。

不执行 `git add` 或 `git commit`。项目 `.gitignore` 忽略 `openspec/` 时，不得用 `git add -f` 加入产物。是否提交由用户决定。
不修改 `.gitignore`。
