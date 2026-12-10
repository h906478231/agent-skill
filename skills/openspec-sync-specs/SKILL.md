---
name: openspec-sync-specs
description: Sync delta specs from a change to main specs. Use when the user wants to update main specs with changes from a delta spec, without archiving the change.
allowed-tools: Bash(openspec:*)
license: MIT
compatibility: Requires openspec CLI.
metadata:
  author: openspec
  version: "1.0"
  generatedBy: "1.6.0"
---

Sync delta specs from a change to main specs.

This is an **agent-driven** operation - you will read delta specs and directly edit main specs to apply the changes. This allows intelligent merging (e.g., adding a scenario without copying the entire requirement).

**Store selection:** If the user names a store (a store is a standalone OpenSpec repo registered on this machine) or the work lives in one, run `openspec store list --json` to discover registered store ids, then pass `--store <id>` on the commands that read or write specs and changes (`new change`, `status`, `instructions`, `list`, `show`, `validate`, `archive`, `doctor`, `context`). Other commands do not take the flag. Hints printed by commands already carry the flag; keep it on follow-ups. Without a store, commands act on the nearest local `openspec/` root.

**Input**: Optionally specify a change name. If omitted, check if it can be inferred from conversation context. If vague or ambiguous you MUST prompt for available changes.

**Steps**

1. 用 `openspec status --change "<name>" --json` 获取规划根与主规格模式。读 `../openspec-technical-review/shared/specs-mode.md`。`local` 使用实现仓作为现行基线，无需把增量规格写入主规格。
2. `tracked` 模式逐个读取 `specs/<capability>/spec.md` 的增量及主规格。无 delta 时说明即可。
3. 按 ADDED、MODIFIED、REMOVED、RENAMED 合并，保护范围外行为、场景和现有文本。目标不存在或无法唯一对应时先解决冲突。核对同名要求不会重复。
4. 按 `../openspec-technical-review/shared/phase6-verification.md` 走受保护同步入口，核对主规格和增量版本，再严格校验。报告同步能力、需求和保留的活跃变更。

**Guardrails**
- Read both delta and main specs before making changes
- Preserve existing content not mentioned in delta
- If something is unclear, ask for clarification
- Show what you're changing as you go
- The operation should be idempotent - running twice should give same result
