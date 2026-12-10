---
name: "OPSX: Review"
description: Technical Review Gate - 编码前的架构/并发/性能/数据库/安全多角色技术评审门禁（交叉验证 II）
allowed-tools: Bash(openspec:*)
category: Workflow
tags: [workflow, review, gate, experimental, cross-validation]
---

# /opsx:review

读取 `skills/openspec-technical-review/SKILL.md` 并执行。优先用项目内副本；缺失时从当前 agent 的技能目录解析。沿用命令参数选择变更与规划库。

固定分发前规划快照和登记基线，按分级独立评审。用 `opsx review-publish` 发布报告。受管变更提示「请在终端运行：`opsx approve <变更名>`」，旧变更按手写操作卡提示。

不执行 `git add` 或 `git commit`。项目 `.gitignore` 忽略 `openspec/` 时，不得用 `git add -f` 加入产物。是否提交由用户决定。
