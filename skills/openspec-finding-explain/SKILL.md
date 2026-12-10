---
name: openspec-finding-explain
description: 为技术评审的 finding 生成详细的业务场景解析文档。输入 finding ID 或整个 review-summary.md，输出包含业务场景、代码示例、算法细节、实施步骤的详细说明文档（finding-details.md）。用于实施阶段需要深入理解技术方案时，或向团队成员解释复杂的技术问题时。支持单个 finding 展开或批量展开。
---

# Finding 详细解析生成器（openspec-finding-explain）
## 定位

读取原始技术评审和设计，按指定读者解释一条 finding 或一组未闭环问题。

## 前置条件

1. 变更必须已完成技术评审，存在 `review-summary.md` 或 `review/<role>.md`
2. 指定的 finding ID 必须在评审文档中存在
## 执行步骤
### Step 1 — 解析输入参数

支持三种模式：

| 参数 | 说明 | 示例 |
|------|------|------|
| `--finding <ID>` | 展开单个 finding | `--finding CONC-02` |
| `--all-blockers` | 展开所有 Blocker 级别的 finding | - |
| `--all` | 展开所有 finding（包括 Major、Minor） | - |
| `--audience <type>` | 目标读者类型（默认 tech） | `--audience non-tech` |

**audience 类型**：
- `tech`（默认）：面向开发工程师，包含代码示例、算法细节
- `non-tech`：面向产品/项目经理，减少技术术语，强调业务影响
- `new-dev`：面向新人开发，增加背景知识、概念解释
### Step 2 — 读取 finding 信息

1. 读取 `review-summary.md` 的"已确认风险详细清单"区块
2. 查找指定 finding ID 的完整字段。汇总未命中时，按 ID 前缀定位原维度报告（例如 `CONC` → `review/concurrency.md`）；未知前缀或该维度内找不到 ID 时，报告未找到，不从其他维度推断。字段包括：
   - ID、严重级别、影响业务功能、位置
   - 涉及代码模块、一句话白话、触发场景
   - 不修的后果、建议修复、闭环状态（`open` / `closed` / `risk-accepted` / `false-positive` / `deferred`；只对 `open` 的项做实施解析，已闭环/已接受的项只说明结论与依据）
3. 读取对应维度的详细评审文档（如 `review/concurrency.md`）；条目已从 Findings 移出时，由原维度台账的处理依据确定当前决定；核对同 ID、同决定标识及未撤销状态。读取该记录中的完整原发现，不从汇总重建。若旧报告不足以核对当前决定或原发现，说明缺失，不编造。
4. 读取 `design.md` 中 finding 位置指向的章节
### Step 3 — 生成详细解析文档

写入 `finding-details.md`。每条 finding 说明业务功能、位置、触发条件、现象与影响。使用时序或状态图按需解释交错。再说明根因、建议修复的机制及选型理由，给出可对照的代码或算法示例。

实施指南包含改动位置、实施顺序、通过标准、正常与拒绝路径、并发或失败恢复测试、回滚步骤和监控指标。引用原始评审与设计。接受或驳回的项目沿用原记录，写清复查条件与重新打开的代价。
### Step 4 — 生成汇总文档（批量模式）

按 ID 为每条 finding 生成小节。文档开头按业务功能、代码模块和优先级提供导航。
### Step 5 — 报告产物

按读者选择术语和细节。输出文档路径及依据缺失的条目。已接受风险及已处理项只说明当前决定与复查条件。
