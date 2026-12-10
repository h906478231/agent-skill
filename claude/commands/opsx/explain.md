---
name: "OPSX: Explain"
description: 为技术评审的 finding 生成详细的业务场景解析文档 - 包含完整业务场景、代码示例、算法细节、实施步骤
allowed-tools: Bash(openspec:*), Read, Write
disable-model-invocation: true
category: Workflow
tags: [workflow, review, finding, documentation]
---

# /opsx:explain

读取 `skills/openspec-finding-explain/SKILL.md` 并执行。优先用项目内副本；缺失时从当前 agent 的技能目录解析。沿用命令参数选择变更与规划库。

读取原始评审与现行决定，解释指定问题的场景、后果、依据和修复方式。

不执行 `git add` 或 `git commit`。项目 `.gitignore` 忽略 `openspec/` 时，不得用 `git add -f` 加入产物。是否提交由用户决定。
