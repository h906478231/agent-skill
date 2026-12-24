---
name: "OPSX: Review"
description: Technical Review Gate - 按业务规则和技术影响选择编码前评审角色（交叉验证 II）
allowed-tools: Bash(openspec:*)
category: Workflow
tags: [workflow, review, gate, experimental, cross-validation]
---

# /opsx:review

优先使用明确选定的技术评审 Skill 目录（兼容项目明确选择的 `skills/openspec-technical-review/SKILL.md` 开发副本）并执行；未显式指定时，仅使用当前会话已加载且可核实的安装目录，无法核实时停止并提示。选定目录缺少本次必需文件时报告缺失相对路径并停止，不自动回退到全局或其他副本，不发布通过结论。沿用命令参数选择变更与规划库。

固定分发前规划快照和登记基线，按同版判定先复核重要业务规则，再独立评审已选专项。用 `opsx review-publish` 发布报告。受管变更提示「请在终端运行：`opsx approve <变更名>`」，旧变更按手写操作卡提示。

不执行 `git add` 或 `git commit`。项目 `.gitignore` 忽略 `openspec/` 时，不得用 `git add -f` 加入产物。是否提交由用户决定。
