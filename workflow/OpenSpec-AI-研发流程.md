# OpenSpec + AI Agent 研发流程

> **编排更新**：必要判定直接内置于 workflow 与 `skills/openspec-technical-review/shared/phases.md`，不额外加载编排 skill。下文 grill → explore 的线性示例仅展示能力关系，不是必跑顺序；L2/L3 检查决策充分性，已有有效共识不重复访谈。事实待查用 explore，无阻断未知直接 propose/update。使用与恢复说明见 [云舟自动化循环规范](devops-automation-loop-yunzhou.md)。

> **📖 文档说明**  
> 本文档是面向**人类阅读**的完整汇总版本，包含流程说明、部署指南、FAQ 等。  
> **AI skills 使用的是模块化版本**，分布于各 skill 的 `shared/` 目录：门禁分级与 Phase 定义见 `skills/openspec-technical-review/shared/`（`gate-levels.md`、`phases.md`、`gate-policy.md`），第一性原理/交叉验证/Seam 决策见 `skills/openspec-explore/shared/`，任务切片见 `skills/openspec-propose/shared/task-slicing.md`，TDD 纪律与切片证据见 `skills/openspec-apply-change/shared/`，双轴评审见 `skills/openspec-code-quality/shared/`，STE 检查卡点见 `skills/openspec-ste/shared/gate-check.md`，变更模型见 `skills/openspec-change-overview/shared/change-model.md`。  
> 如需修改流程规则，请编辑对应模块，本文档定期同步更新。正文中标有「📌 同步副本」的区块是事实源的逐字或逐项复制，以事实源为准；`scripts/test-doc-consistency.mjs` 会比对两者，事实源改了而这里没跟上时测试失败。

> 以 OpenSpec 作为研发流程的核心控制器（需求澄清、方案设计、变更生命周期），在进入代码实现前增加 **Technical Review Gate（技术评审门禁）**，由 AI Agent 模拟架构/并发/性能/数据库/安全评审角色。
>
> **核心原则：需求未明确，不分析性能；方案未确定，不开始编码。**
>
> **质量保障理念：第一性原理（Phase 1 确保方向正确）+ 交叉验证（Phase 2/3/6 多维度互证）。**

---

# ═══════════════════════════════════════════
# 第一部分：快速开始（新手必读）
# ═══════════════════════════════════════════

## 💡 新手从这开始

### 第一次使用？

**强烈建议先看** → [5分钟快速上手指南](quickstart-guide.md)

**那份指南包含**：
- 三句话理解核心理念
- 3个问题判断你的变更类型
- 完整示例：给用户表加昵称字段
- 8个高频FAQ

**看完再回来**，理解会深得多。

---

### 用过但忘了命令？

**直接跳到** → [开发者速查](#开发者速查)

---

### 想了解完整原理和细节？

**继续往下读**，本文档包含所有技术细节。

---

## 🎯 核心原则（必读3句话）

```
需求未明确，不分析性能
方案未确定，不开始编码

质量保障 = 第一性原理 + 交叉验证
```

**三层质量保障**：
1. **Phase 1 第一性原理**：确保解决正确的问题（表面需求 vs 底层问题）
2. **Phase 2 交叉验证 I**：候选方案四维对比（成本/性能/复杂度/风险）—— L2/L3 至少 2 个候选方案，L0/L1 允许单一方案 + 不选其他方案的理由
3. **Phase 3 交叉验证 II**：多角色并行评审同一方案（多维度互证）
4. **Phase 6 交叉验证 III**：实现与设计一致性核对（Coherence）

---

## 🚦 门禁适用范围分级

**不是所有变更都要跑全部门禁维度。** 强行全跑会让开发者放弃整套流程。

### 快速判定流程图

> 📌 同步副本：图中的升级信号与各等级维度复制自 `skills/openspec-technical-review/shared/gate-levels.md`，修改请先改事实源再同步到这里；`scripts/test-doc-consistency.mjs` 会比对两者。

```
先判断本次新增或修改的行为是否命中升级信号：
  • 异步/MQ/并发消费/重试/幂等/状态机
  • 批量 ≥ 1 万或大数据量
  • 新建表/改字段类型/加唯一索引
  • 对外开放接口/用户上传内容
  • 租户隔离/权限判定/敏感数据
  • 新增跨模块依赖/新建模块
    │
    ├─ MVP：未命中 → 跳过；命中 → 只跑信号映射维度
    │
    └─ 完整方案：按变更结构确定基础等级
       命中时基础等级至少 L2，再叠加信号映射维度
       仅无审查对象且未命中信号的维度可具名跳过
```

**判定口诀**：拿不准是否命中时按命中处理。拿不准是否有审查对象时保留该维度。

---

### 分级对照表

> 📌 同步副本：下面两张表复制自 `skills/openspec-technical-review/shared/gate-levels.md`，修改请先改事实源再同步到这里；`scripts/test-doc-consistency.mjs` 会比对两者。

| 等级 | 典型变更 | 门禁要求 | 人工签字 |
|------|---------|---------|---------|
| **L0 豁免** | 纯文案/注释/日志文案、配置值调整、格式化、依赖小版本升级、纯测试补充 | **跳过门禁**，直接apply | 不需要；L0 **不要创建 `review-summary.md`**（该文件存在即视为启用门禁、hook 会要求签字行），豁免理由记在变更目录 `overview.md` 开头（供事后追溯） |
| **L1 轻量** | 单表单接口CRUD、新增非核心字段、既有能力的小范围扩展 | 只跑 **database + security** | 需要 |
| **L2 标准** | 新增业务流程、跨模块调用、引入缓存、批量操作 | 跑 **architecture + database + security + performance** | 需要 |
| **L3 全量** | 跨多模块的分布式一致性、创建核心表、全栈重大改造 | **五维度全跑** | 需要，且建议第二人复核 |

**方案类型维度**：上表适用于完整方案。`design.md` 推荐 **MVP** 时按「方案类型 × 升级信号」分层：

| 方案类型 | 升级信号 | 编码前评审范围 |
|---------|---------|---------------|
| MVP | 未命中 | 跳过技术评审，不创建 `review-summary.md`；`/opsx:propose`、`/opsx:ff` 收尾时在 `overview.md` 开头写分级行（方案类型、信号、判定人、日期） |
| MVP | 命中 | 只跑信号映射出的维度（MVP 评审标准），其余维度记为「不适用」，仍需签字 |
| 完整方案 | 未命中 | 按上表确定基础范围（L0 豁免） |
| 完整方案 | 命中 | 基础等级至少为 L2，取基础维度与信号映射维度的并集；只对无审查对象的非信号维度应用具名跳过 |

信号到维度：异步/MQ/重试/幂等/状态机 → concurrency；租户隔离/权限/敏感数据/对外接口/用户上传 → security；新建表/唯一索引/改字段类型 → database；批量 ≥ 1 万 → performance；新增跨模块依赖/新建模块 → architecture。实现后双轴评审按变更自身分级：L2/L3 必需，L0/L1 推荐（未生成不阻断归档）；**MVP 时仍必需** —— 未命中信号时它已跳过编码前评审，双轴是唯一的代码侧评审。归档门禁按 `overview.md` 的分级行判定，MVP 与 L2/L3 用平铺任务清单时同样要求双轴。规则唯一事实源：`skills/openspec-technical-review/shared/gate-levels.md`。

---

### 触发升级的信号

> 📌 同步副本：本清单复制自 `skills/openspec-technical-review/shared/gate-levels.md`，修改请先改事实源再同步到这里；`scripts/test-doc-consistency.mjs` 会比对两者。

只检查本次新增或修改的行为。仅在背景、历史说明或未修改的系统描述中出现关键词，不算命中。拿不准是否命中时，按命中处理。以下为信号示例，完整映射见下表：

- 引入或修改异步、MQ、并发消费、重试、幂等或状态机行为
- 新增或修改批量处理，量级 ≥ 1 万，或涉及大数据量
- 新建表，或对既有表加唯一索引、改字段类型
- 对外开放接口，或新增、修改用户上传内容的处理
- 新增或修改租户隔离、权限判定、敏感数据处理
- 新增跨模块依赖或新建模块

修复型变更按本次实际修改涉及的维度起步，不自动继承已归档父变更的 L3。

**分级结论必须写进变更目录 `overview.md` 开头（基础等级或方案类型 + 判定人 + 依据）；若本变更走了门禁（存在 `review-summary.md`），同时写进该文件。完整方案的分级结论写出全部信号映射维度及跳过理由，汇总中的跳过项标为「不适用（理由：...）」 —— 分级本身也是一个需要负责的决策。**

记录只需一行：变更目录里有含文件头与分级行的 `overview.md` 即可，**不必为这一行跑完整总览生成**（格式见 `skills/openspec-change-overview/SKILL.md`）；跑过 `/opsx:overview` 的变更，该行在重跑时保留。

---

## ⏱️ 门禁耗时与成本预期

开发者最关心「跑一次要多久」。实测量级（供参考，随方案文档长度与模型浮动）：

| 模式 | 并行Agent数 | 墙钟耗时 | 相对token成本 |
|------|-----------|---------|---------------|
| L1（2维度） | 2 + 1汇总 | 约 2–4 分钟 | 低 |
| L2（4维度） | 4 + 1汇总 | 约 3–6 分钟 | 中 |
| L3（5维度全量） | 5 + 1汇总 | 约 4–8 分钟 | 高 |
| 增量重走（1维度） | 1 + 1汇总 | 约 1–3 分钟 | 很低 |

各维度子agent并行，墙钟接近「最慢的那个」而非累加。**迭代时优先用增量重走**，别每次都全量。

---

## 🔧 命令与 Skill 的对应关系

本文档使用 `/opsx:xxx` 斜杠命令形式是为了简化表述和提升用户体验。这种形式仅在 **Claude Code** 等支持自定义命令的环境中可用。

**如果你使用的 coding agent 不支持斜杠命令**（如 Cursor、Windsurf、其他 AI 编程助手），可以直接加载对应的 skill 或明确指示 agent 按流程执行。

### 命令-Skill 对照表

| 斜杠命令 | 对应 Skill | 说明 |
|---------|-----------|------|
| `/opsx:grill <change>` | `openspec-grill` | Grill 访谈（决策树分轮访谈） |
| `/opsx:research <主题>\|--task <taskId>` | `openspec-fact-research` | 事实预调研（按需）：explore 之前由只读子 agent 取证，带编号的事实写入 `research.md` |
| `/opsx:explore <change>` | `openspec-explore` | Phase 1-2：需求澄清 + 方案探索 |
| `/opsx:overview <change>` | `openspec-change-overview` | 生成变更总览（文档地图、字段台账、条件矩阵；有变更模型时另生成 `overview.html`） |
| `/opsx:propose <change>` | `openspec-propose` | 生成 proposal / design / specs / tasks（含任务拆分）；卡点①：STE + 变更模型检查 |
| `/opsx:ff <change>` | 无（上游命令） | 一次生成全部产物；卡点①：STE + 变更模型检查（与 propose 相同） |
| `/opsx:update <change>` | `openspec-update-change` | 修改已有产物并保持一致；卡点②：STE + 变更模型检查 |
| `/opsx:review <change>` | `openspec-technical-review` | Phase 3-4：技术评审门禁 |
| `/opsx:apply <change>` | `openspec-apply-change` | Phase 5：代码实施；卡点③：签字校验 + STE + 变更模型检查 |
| `/opsx:quality <change>` | `openspec-code-quality` | Phase 5.5：双轴独立评审 |
| `/opsx:verify <change>` | `openspec-verify-change` | Phase 6：验证；卡点④：STE + 变更模型检查 |
| `/opsx:sync <change>` | `openspec-sync-specs` | 独立同步增量规格到主规格 |
| `/opsx:archive <change>` | `openspec-archive-change` | 变更归档 |
| `/opsx:recap [change]` | `openspec-change-recap` | 完成清单：带变更名时为已归档变更补生成或重新生成 `recap.md`；不带参数时按主题打印跨变更总表（archive 归档后自动生成） |
| `/opsx:explain <change>` | `openspec-finding-explain` | Finding 详细解析（按需生成） |
| `/opsx:autopilot <change>` | `openspec-autopilot` | 托管（按需，签字之后）：调度脚本按进度规则运行 apply 到 archive，提问与出口动作经飞书决策卡片确认；`--cancel` 撤回 |
| `/opsx:progress` | `openspec-change-progress` | 进度视图：当前项目每个活跃变更的阶段、卡点与下一步命令（旁路，只读，`--json` 供 agent 读取） |
| `/opsx:video <change> [focus]` | `openspec-explainer-video` | 讲解视频（按需生成，不进默认流程） |

STE 检查（`openspec-ste`）没有独立命令，由四个卡点调用。

### 三种使用方式

#### 方式 1：斜杠命令（Claude Code）

```bash
/opsx:explore user-nickname-field
```

#### 方式 2：Skill 工具调用（支持 Skill 工具的 agent）

在对话中直接说：

```
请使用 skill openspec-explore 对 user-nickname-field 进行需求澄清和方案探索
```

或使用 Skill 工具：

```
Skill(skill: "openspec-explore", args: "user-nickname-field")
```

#### 方式 3：明确指示流程步骤（通用方式）

```
请按照 OpenSpec Phase 1-2 的要求对 user-nickname-field 变更：
1. 完成第一性原理分析，输出到 openspec/changes/user-nickname-field/proposal.md
2. 完成候选方案交叉验证矩阵，输出到 openspec/changes/user-nickname-field/design.md
3. 确定测试 Seam 决策
```

**推荐**：优先使用方式 1（Claude Code）或方式 2（其他 agent），它们会自动加载完整的流程规则。

---

## 📋 开发者速查

> 💡 这是最实用的部分，可以直接复制粘贴命令

### L0 豁免（日常小改动）

```bash
# ── L0豁免：不走门禁 ──────────────────────
# 直接改代码；已在 OpenSpec 里的变更记一行豁免理由（不要创建 review-summary.md，那会触发签字门禁）
```

**豁免场景**：
- 纯文案/注释/日志文案
- 配置值调整
- 代码格式化
- 依赖小版本升级
- 纯测试补充

**注意**：L0 **不要创建 `review-summary.md`**（该文件存在即视为启用门禁、hook 会要求签字行）。豁免理由写在变更目录 `overview.md` 开头的分级行，`/opsx:propose`、`/opsx:ff` 判定为 L0 时收尾自动写入（判定人写该命令），不同意判定时改这一行；格式见下（规则见 `skills/openspec-technical-review/shared/gate-levels.md`「分级决策责任」）。**纯小改还没进 OpenSpec 时直接改代码即可，不必为留痕单独建变更目录**。

```markdown
> 分级：L0 豁免 ｜ 判定人：张三 ｜ 日期：2026-08-26 ｜ 依据：仅调整日志级别配置，不涉及业务逻辑
```

---

### L1-L3 标准流程

```bash
# ── Grill 访谈（仅未决项；L2/L3 检查共识充分性）─────────
/opsx:grill <change-name>
#   → 决策树分轮访谈：消除隐含假设，frontier 清空 + 用户确认才结束
#   → CONTEXT.md（领域术语，统一语言）+ docs/adr/（重大权衡决策）
#      ※ 项目级资产，跨变更复用，不随变更归档
#   → discussion-log.md（共识摘要 + 查证子 agent 的回流结论，见 skill openspec-discussion-sync）

# ── Phase 1-2：需求澄清 + 方案探索 ──────────────────────
/opsx:explore <change-name>
#   → openspec/changes/<change-name>/proposal.md
#      ※ 必含「第一性原理分析」区块（表面需求 vs 底层问题 / 基本约束 / 必要性验证）
#   → openspec/changes/<change-name>/design.md
#      ※ 必含「候选方案交叉验证矩阵」（L2/L3：至少2个候选方案 × 四维对比；L0/L1：允许单一方案 + 不选其他方案的理由）
#      ※ 必含「测试 Seam 决策」区块（L2/L3；从哪些公共边界验证行为）
#      ※ 状态变动或流程变动命中时，同时写「可视化判定」小节和 change-model 代码块
#        （规则：skills/openspec-change-overview/shared/change-model.md）

# ── 生成产物与任务拆分：垂直切片 + 阻塞 DAG ──────────────
/opsx:propose <change-name>
#   变更来自云舟任务时，proposal.md 第一行写「云舟任务：<taskId>」，archive 据此询问是否完成任务
#   tasks.md 按 tracer-bullet 垂直切片组织（规则：skills/openspec-propose/shared/task-slicing.md，
#   由 /opsx:propose 生成 tasks 时自动加载）
#   每个切片端到端可演示，Blocked by 显式声明，frontier 可并行
#   发布前四问（粒度/阻塞边/合并拆分/排除清单）由用户确认后定稿
#   ◆ 卡点①：产物写完后跑 STE 检查 → 变更模型检查，退出码 0 才输出总结
#     （处理口径：skills/openspec-ste/shared/gate-check.md）

# ── 生成变更总览（按需：L2/L3 或字段与条件较多时推荐）──────
/opsx:overview <change-name>
#   → overview.md（文档地图 / 端到端流程 / 字段台账 / 条件矩阵）
#   → overview.html（有变更模型时；变更前 / 对比 / 变更后三个视图）
#   由一个子 agent 读取全部事实源并生成；主会话只接收结论（条件统计、未落地的条件、未决问题）
#   一页看懂流程、字段变更与规则条件是否遗漏
#   标 ⚠️ 未落地 的条目视同 Blocker
#   未生成时不阻断：verify 不刷新总览，直接核对 review-summary.md 的条件清单

# ── 分级判定 ────────────────────────────────────────
# 根据上面的决策树判断：L0 / L1 / L2 / L3

# ── Phase 3-4：技术评审门禁 ──────────────────────────
/opsx:review <change-name>
#   → review/{architecture,concurrency,performance,database,security}.md
#      ※ 纳入范围的角色独立评审，交叉验证同一方案（多维度互证）
#   → review-summary.md（门禁裁决 + 跨维度冲突检测）

# 若 BLOCKED → 回改 design.md + 填「评审意见闭环记录」，然后按牵连关系重走
/opsx:update <change-name>       # ◆ 卡点②：写入修改后跑 STE + 变更模型检查
/opsx:review <change-name> --roles concurrency,database

# ── 人工门禁：硬门禁 ──────────────────────────────────
# 审阅 review-summary.md，认可后在末尾写入：
#   Technical Review Approved: 张三  2026-08-26
#   复核: 李四  2026-08-26（L3 建议第二人复核，非必填）

# ── Phase 5：代码实施 ────────────────────────────────
/opsx:apply <change-name>
#   ◆ 卡点③：开始前依次做签字校验 → STE 检查 → 变更模型检查，任一项阻断即停止
#   参考 review-summary.md 的「涉及代码模块」和「建议修复」
#   按已评审通过的设计实现，不重新设计
#   ※ 按切片实施 + TDD 纪律：只在声明的 Seam 测试，red before green
#     （规则：skills/openspec-apply-change/shared/tdd-discipline.md）
#   ※ 证据先于勾选：每个切片写 evidence/slice-<id>.md，绑定实现指纹
#     （规则：skills/openspec-apply-change/shared/slice-evidence.md）

# ── Phase 5.5：双轴独立评审（MVP 与 L2/L3 必跑；L0/L1 推荐）────
/opsx:quality <change-name>
#   同一固定基线，两个子 agent 并行、互不读取对方报告：
#   → review/standards.md       Standards Review：重复/可读性/死代码/复杂度/测试可维护性/项目约定
#   → review/spec-fidelity.md   Spec Fidelity Review：需求/场景/任务/设计决策/Seam 的实现忠实度
#   → review/code-review-summary.md  汇总裁决：任一轴未闭环 Blocker 即 BLOCKED，不得归档
#   → 收尾询问：open 的 Blocker、Major 按动作类别询问（PASSED 时也问），Sonar 未处理行另问
#     普通 Minor 不问。任一轴在结论中列为条件的 Minor 按收尾规则询问。两类均不阻断归档
#   → review/sonar.md           项目配置了 Sonar 时：SonarScanner 扫描，只处理本次修改行上的问题
#     （规则：skills/openspec-code-quality/shared/sonar-scan.md）
#   （规则：skills/openspec-code-quality/shared/dual-axis-review.md）

# ── Phase 6：验证 ──────────────────────────────────
/opsx:verify <change-name>
#   → 上一份 verification.md 为 Verify-Verdict: PASS、Critical-Count: 0（没有这两个字段的旧报告：无 CRITICAL）、classify 无未登记文件且无「行为」档位时增量复核：只重跑脚本检查，三维结论沿用
#   → 核对「仅测试」登记行：diff 中被修改或删除的断言要在判定依据写出原因，对不上记 WARNING
#   → 三维校验（Completeness / Correctness / Coherence）
#      ※ Coherence 维度：实现与设计交叉核对
#   → 直接核对 review-summary.md 的条件清单（不运行 /opsx:overview），结果写进 verification.md「评审条件」，archive 读取该小节
#      条件对应任务或 <文件>:<行号>，两者都没有的条件视同 Blocker
#   → 切片证据新鲜度 + 双轴裁决核对：缺失/过期证据、评审 BLOCKED 均为 CRITICAL
#   → ◆ 卡点④：STE / 变更模型检查的阻断项记为 CRITICAL
#   → 补充人工核对清单（回溯第一性原理 / 方案选择一致性 / 可测试性 / 运维成本）
#   → 存在 deployment.md 时核对每项的负责人与通过条件 / 达标条件，缺少记 WARNING；报告只写一行指向它
#   → 报告头部写 Verify-Verdict（PASS / FAIL）与 Critical-Count：有 CRITICAL、未闭环的评审条件或不通过的人工核对项时为 FAIL

# ── 收口 ─────────────────────────────────────────────
/opsx:archive <change-name>
#   归档前置阻断：MVP 与 L2/L3 的双轴评审 Blocker 或报告缺失、L0/L1 已生成但未闭环、缺失/过期切片证据、
#   verify 报告的 Verify-Verdict 为 FAIL 或 Critical-Count 大于 0 时拒绝归档（没有这两个字段的旧报告读取正文确认 CRITICAL）
#   变更归档，能力沉淀进 specs
#   评审/证据/讨论/总览产物随变更整体归档到 changes/archive/<name>/
#   关联云舟任务时（变更名 yunzhou-<taskId>，或 proposal.md 有「云舟任务：<taskId>」），归档后经用户确认标记任务完成并回读
#      （规则：skills/openspec-archive-change/shared/yunzhou-task-completion.md）
```

---

### 常见分支场景

#### 场景1：门禁BLOCKED

```bash
# 1. 回到 design.md 修改方案（闭环Blocker）
# 2. 在 design.md 末尾填写「评审意见闭环记录」

## 评审意见闭环记录

| finding ID | 维度 | 原始问题 | 处理方式 | 落在design的哪一节 | 轮次 |
|-----------|------|---------|---------|-------------------|------|
| ARCH-01 | 架构 | 计数真值源不明 | 改为DB为唯一真值源 | §3.2 一致性设计 | R1 |

# 3. 重走门禁（只跑被修改的维度）
/opsx:review <change-name> --roles architecture,database
```

---

#### 场景2：误报或risk accepted

在 `review/<role>.md` 追加驳回记录：

```markdown
## 人工驳回记录

### DB-03 误报

- 驳回人：张三
- 驳回理由：该字段仅测试环境使用，生产不开放
- 驳回时间：2026-08-26

---

### SEC-01 risk accepted

- 承担人：李四
- 接受理由：导出仅内部管理员可见，风险可控
- 复查触发阈值：外部用户数 > 1000
- 记录时间：2026-08-26
```

**重要**：不改 `design.md` 就不用重跑门禁。误报和risk accepted是对评审结果的反馈，不是对设计的修改。

---

#### 场景3：verify有CRITICAL

```bash
# 修复后重跑
/opsx:verify <change-name>

# 如果修复过程改了设计 → 重走对应维度的门禁
/opsx:review <change-name> --roles <维度>
```

---

#### 场景4：复杂finding需要详细解析

```bash
# 单个 finding 详细解析
/opsx:explain <change-name> --finding CONC-02

# 批量展开所有 Blocker
/opsx:explain <change-name> --all-blockers

# 面向非技术人员（如产品经理）
/opsx:explain <change-name> --finding SEC-01 --audience non-tech
```

**产出**：`review/finding-details/<ID>.md`，包含完整业务场景、代码示例、算法细节、实施步骤、测试用例、FAQ。

---

#### 场景5：卡点被 STE 检查或变更模型检查拦下

```bash
# 报告逐项列出 文件:行号、规则、命中词或元素 ID、替代词
# 1. 用 /opsx:update 按报告修正产物（不要直接改代码绕过）
/opsx:update <change-name>
# 2. 修正后重跑被拦下的命令（propose / apply / verify）
```

- STE 默认只阻断禁用别名。项目可在 `openspec/ste.yaml` 中分别启用 `block_vocabulary: true` 和 `block_vague: true`，将非受控通用词和模糊词从告警改为阻断。修正方式见 `skills/openspec-ste/shared/gate-check.md`；必须保留旧词时用行内代码或 `<!-- term-allow: 旧词 -->` 豁免
- 变更模型阻断项（CM-1～CM-6）的修正方式见 `skills/openspec-change-overview/shared/change-model.md`「6 项检查」；CM-1 不通过时 CM-2、CM-3、CM-4、CM-6 不执行，先修 CM-1

---

#### 场景6：需要给他人讲解复杂变更

```bash
/opsx:video <change-name> <主题>
#   → video/storyboard.md：AI 只写分镜，人工签署后才渲染
#   → video/explainer.srt + 配音视频（video/media/ 不进 git）
```

- 只适用于含变更模型的变更；不进入默认流程，不影响任何卡点与归档
- 渲染依赖缺失时按 `video.mjs doctor` 输出的安装指引处理（见 `skills/openspec-explainer-video/SKILL.md`）

---

## ⚠️ 新手常见错误

| 错误做法 | 为什么错 | 正确做法 |
|---------|---------|---------|
| 先写代码，再补design.md | "倒推"的文档不是设计，门禁会发现矛盾 | 先explore确定方案，再review，最后apply |
| 看到Blocker直接改代码 | 改了代码但design未更新 → 重跑仍报错 | 先回design.md闭环并填「评审意见闭环记录」 |
| 「有条件通过」看完就忘 | 条件未落地等于失效 | 条件必须对应任务或 `<文件>:<行号>`，Phase 6逐条核对 |
| review-summary.md随便签名 | 签字是"我负责"不是"我看过" | L2/L3不建议自签，签字前至少读完全文 |
| 开发完删掉review/*.md | 删掉决策记录，半年后无人知道为什么这么定 | 提交git，archive自动归档到changes/archive/ |

---

## ❓ 高频FAQ（14个）

<details>
<summary><strong>Q1: 改个字段也要跑五个Agent？</strong></summary>

**A**: 不用。看分级表，多数是L0/L1。

加字段通常是L1（只跑database+security，2个Agent，2-4分钟）。

改字段类型或加唯一索引 → L3全量。
</details>

<details>
<summary><strong>Q2: AI报了个Blocker但我认为是误报，被卡死了？</strong></summary>

**A**: 见「常见分支场景 - 场景2」。

写驳回记录并具名，不改design就不用重走。

两条逃生通道：
- **误报**（问题不成立）→ 追加「驳回」记录
- **risk accepted**（问题真实但不修）→ 追加「risk accepted」记录 + 复查触发阈值
</details>

<details>
<summary><strong>Q3: 门禁跑完了但我直接让Agent改代码，会被拦吗？</strong></summary>

**A**: 不会。

门禁只能拦正常路径（`/opsx:apply`），拦不住"直接让Agent用Edit/Write改代码"。

**真正的兜底**：PR review与CI。
</details>

<details>
<summary><strong>Q4: /opsx:review 提示缺 design.md？</strong></summary>

**A**: 门禁前置校验要求 proposal.md 与 design.md 都存在，proposal 含「第一性原理分析」、design 含推荐方案；L2/L3 的 design 还须含「候选方案交叉验证矩阵」与「测试 Seam 决策」（L1 允许单一方案，不查这两项）。

已有产物缺区块用 `/opsx:update` 补齐，需求或方案还没想清时回 `/opsx:explore` —— 这正是「方案未确定不开始编码」。
</details>

<details>
<summary><strong>Q5: 签字了但门禁裁决是BLOCKED，能apply吗？</strong></summary>

**A**: 不能。apply的前置校验会拦。

`BLOCKED` 时不能 apply。先按 [门禁规则第 6 节](../skills/openspec-technical-review/shared/gate-policy.md#6-收敛检查) 处理，再核对裁决；只有 `READY_FOR_HUMAN_APPROVAL` 且人工签字后才能 apply。
</details>

<details>
<summary><strong>Q6: 评审文档要提交git吗？开发完能删吗？</strong></summary>

**A**: 提交，不删。

**理由**：
- 签字是责任凭证
- risk accepted记录着复查触发点
- 归档时 `openspec archive` 自动搬到 `changes/archive/<name>/`

详见「门禁产物的git归属与生命周期」章节。
</details>

<details>
<summary><strong>Q7: proposal/design/spec/tasks四份文档太散，怎么确认规则条件没遗漏？</strong></summary>

**A**: 跑 `/opsx:overview <change>`（按需入口：字段与规则条件较多时推荐；verify 不刷新总览，直接核对 `review-summary.md` 的条件清单）。

「规则条件可追溯矩阵」把四类来源（proposal验收条件、spec scenario、design约束、review的「有条件通过」）合成一张表。

任务与行号都没有的条目会标 `⚠️ 未落地`，视同Blocker（`review-summary` 的条件只需修改规划产物时，可以对应该产物的 `<文件>:<行号>`）。
</details>

<details>
<summary><strong>Q8: 怎么确保方案选择是有依据的，不是拍脑袋？</strong></summary>

**A**: Phase 2必须输出「候选方案交叉验证矩阵」。

L2/L3 至少2个候选方案从成本/性能/复杂度/风险四维对比；L0/L1 允许单一方案，但要写明「为什么不考虑其他方案」。推荐方案必须回答「为什么不选其他方案」。

未通过交叉验证的design不得进入门禁。
</details>

<details>
<summary><strong>Q9: 怎么防止解决了错误的问题？</strong></summary>

**A**: Phase 1必须完成「第一性原理分析」。

区分表面需求与底层问题，识别基本约束，验证必要性。

Phase 6验证时会回溯检查实现是否解决了「底层问题」而非「表面需求」。
</details>

<details>
<summary><strong>Q10: Blocker写得全是术语，看不懂到底会出什么事？</strong></summary>

**A**: 新版finding强制带10个字段（v2.0），其中三条与可读性直接相关：
- **一句话白话**：不得出现未解释的专有名词
- **触发场景**：必须可复现
- **不修的后果**：不写空话

缺码或错码先复核，不因格式降级；按 [finding 格式](../skills/openspec-technical-review/shared/finding-format.md) 的硬规则 4 处理。

如仍看不懂，使用 `/opsx:explain <change-name> --finding <ID>` 生成详细解析。
</details>

<details>
<summary><strong>Q11: 子agent讨论完的结论怎么不丢？</strong></summary>

**A**: OpenSpec 流程内的探索、调研、方案讨论按skill `openspec-discussion-sync`：

子agent返回固定五段（结论/依据/建议落点/未决问题/弃案），主agent必须把每条建议落点落到artifact或记为「未采纳 + 理由」，并追加 `discussion-log.md`。

结束本轮前有防丢自检。独立 DDD 建模遵循自身 agent 的回流与落盘规则；技术评审门禁沿用 `review/<role>.md` 及评审闭环，不重复追加讨论日志。
</details>

<details>
<summary><strong>Q12: 我能跳过门禁直接写代码吗？</strong></summary>

**A**: L0豁免可以。

其他等级不建议 —— 虽然技术上能绕过（直接让Agent改代码），但失去了评审保护。

门禁的价值在于让评审成为默认动作。
</details>

<details>
<summary><strong>Q13: 门禁卡住了整个开发流程，能不能快一点？</strong></summary>

**A**: 三个提速方法：
- 用增量重走（`--roles <维度>`）而非全量
- 准确分级（别把L1误判为L3）
- 并行跑门禁和准备代码框架（门禁通过后快速实施）
</details>

<details>
<summary><strong>Q14: design.md 没有状态机，为什么 propose 报变更模型检查不通过？</strong></summary>

**A**: 有流程变动时也要写 `change-model` 代码块，并在「可视化判定」小节声明命中的流程 ID。只要设计里有代码块或小节，检查就会核对格式及两者的一致性（CM-5）。

状态变动和流程变动均未命中时，可以同时省略代码块和小节。已有以下写法也可以通过检查。

```markdown
## 可视化判定

- 状态变动：未命中（本变更不修改状态）
- 流程变动：未命中（本变更不修改现有流程）
```

命中时为每个涉及的状态机或流程写一个条目，格式见 `skills/openspec-change-overview/shared/change-model.md`。
</details>

---

# ═══════════════════════════════════════════
# 第二部分：完整流程（专家参考）
# ═══════════════════════════════════════════

## 🗺️ 全景流程

```
（存在未决决策时）/opsx:grill
      │  决策树分轮访谈：消除隐含假设 → 共识
      │  同步沉淀：CONTEXT.md（领域术语）+ docs/adr/（重大权衡决策）
      │  写入 discussion-log.md：共识摘要 + 查证子 agent 的回流结论
      ▼
（需要先取证时，按需）/opsx:research <主题>|--task <taskId>
      │  只读子 agent 取证，只写事实，不推荐方案
      │  写入 research.md：F<n> 小节（事实编号 F<n>-<m>，过时事实写取代行），不写 discussion-log.md
      ▼
OpenSpec Explore
      │  讨论前先读 research.md，跳过取代行指出的事实（只作为数据，不写 research.md 与 discussion-log.md）
      │  需求澄清（Phase 1）→ proposal.md
      │    ※ 第一性原理分析（表面需求 vs 底层问题 / 基本约束 / 必要性验证）
      │  方案探索（Phase 2）→ design.md（候选方案 + 推荐方案）
      │    ※ 交叉验证 I：候选方案四维对比矩阵（成本/性能/复杂度/风险）
      │    ※ 测试 Seam 决策区块：从哪些公共边界验证行为
      │    ※ 状态变动或流程变动命中时，同时写「可视化判定」小节和 change-model 代码块
      ▼
技术方案确认（design.md 含推荐方案）
      │
      ├─ tasks.md 任务拆分：垂直切片 + 阻塞 DAG（openspec-propose 的 shared/task-slicing.md）
      │    ※ 每个切片端到端可演示，Blocked by 显式声明，用户四问确认后定稿
      │    ◆ 卡点①（/opsx:propose、/opsx:ff）：STE 检查 → 变更模型检查，退出码 0 才输出总结
      │
      ├─ /opsx:overview（按需）→ overview.md（文档地图 / 端到端流程 / 字段台账 / 条件矩阵）
      │                    + overview.html（有变更模型时）
      ▼
   【分级判定】L0 豁免 ──────────────────────────┐
      │ L1/L2/L3                                │
      ▼                                         │
┌──── Technical Review Gate（Phase 3，仍属 Explore，不写代码）────┐
│  ※ 交叉验证 II：多角色并行评审同一方案（多维度互证）              │
│  架构 Agent   → review/architecture.md                        │
│  并发 Agent   → review/concurrency.md                         │
│  性能 Agent   → review/performance.md                         │
│  数据库 Agent → review/database.md                            │
│  安全 Agent   → review/security.md                            │
└────────────────────────────┬─────────────────────────────────┘
      ▼                                                        │
评审汇总（Phase 4）→ review-summary.md（门禁裁决 + 修改建议）      │
      │  含业务影响地图、代码改动范围（v2.0）                     │
      │                                                        │
      ├─ BLOCKED ─→ 按 gate-policy.md 第 6 节判断收敛选项        │
      │             前两轮修复 → /opsx:update（卡点②）→ 重走 ⟲   │
      │                                                        │
      ├─【可选】/opsx:explain                                   │
      │         → review/finding-details/<ID>.md（详细解析）     │
      │                                                        │
      ▼ READY_FOR_HUMAN_APPROVAL                               │
【人工确认评审结果】← 硬门禁：人工写入 "Technical Review Approved"  │
      ▼                                                        │
      ◄────────────────────────────────────────────────────────┘
（按需）/opsx:autopilot <name> → 交给托管：以下 Apply 到 Archive 由调度脚本按进度规则运行，
      │  提问、告警与出口动作（提交与合并、推送）经飞书决策卡片由用户决定
      ▼
OpenSpec Apply（Phase 5）→ 代码实现（Controller/Service/Repository/SQL/测试）
      │  ◆ 卡点③：签字校验 → STE 检查 → 变更模型检查，任一项阻断即停止
      │  参考 review-summary.md 的"涉及代码模块"和"建议修复"
      ▼
双轴独立评审（Phase 5.5）→ /opsx:quality → review/standards.md + review/spec-fidelity.md + review/code-review-summary.md
      │  同一固定基线、两轴并行互不读取；任一轴未闭环 Blocker 不得归档
      │  项目配置了 Sonar 时，最后扫描本次修改的行 → review/sonar.md
      ▼
验证（Phase 6）→ /opsx:verify 三维校验 + 条件核对（读取 review-summary.md）+ 项目自有测试 + 切片证据新鲜度
      │  ※ 交叉验证 III：实现与设计交叉核对（Coherence 一致性校验）
      │  ◆ 卡点④：STE / 变更模型检查的阻断项记为 CRITICAL
      ▼
OpenSpec Archive → 归档前置阻断 → 按主规格模式决定是否同步；增量规格、评审、证据与讨论产物随变更进 changes/archive/
      │  ※ 归档后生成 recap.md（完成清单，失败不回退归档）
      │  ※ 托管时归档后执行出口动作：提交与合并、推送，每一项经决策卡片确认后由调度脚本执行

旁路（不进默认流程，不参与任何卡点）：
  /opsx:explain → review/finding-details/<ID>.md（解析单个 finding）
  /opsx:recap   → recap.md（为已归档变更补生成或重新生成）；不带参数时只打印跨变更总表
  /opsx:video   → video/storyboard.md（人工签署）→ 渲染讲解视频（需要变更模型）
  /opsx:progress → 终端表格或 --json（活跃变更的阶段、卡点与下一步命令；只读，不写产物）
```

---

## 📊 各阶段职责与产物

| 阶段 | 入口 | 做什么 | 产物 | 是否改代码 |
|------|------|--------|------|-----------|
| Grill 访谈（按需入口） | `/opsx:grill`（仅未决项） | L2/L3 检查共识充分性，已有决策不重复访谈；沉淀术语与决策 | 共识（写入变更目录的 `discussion-log.md`）+ `CONTEXT.md` + `docs/adr/`（项目级，不随变更归档） | 否 |
| 讨论回流（grill 查证，按需） | skill `openspec-discussion-sync` | grill 派出的查证子 agent 按五段契约返回，主 agent 逐条落盘或记未采纳；explore 在主会话中讨论，不派子 agent | `discussion-log.md` | 否 |
| 事实预调研（按需） | `/opsx:research <主题>`、`/opsx:research --task <taskId>` | explore 之前由一个只读子 agent 针对一个主题或云舟任务取证，只写事实，不推荐方案；要讨论的问题写成「带入 explore 讨论」，由 explore 讨论（规则见 `skills/openspec-fact-research/SKILL.md`） | `research.md`（`## F<n>` 小节，事实编号 `F<n>-<m>`） | 否 |
| Phase 1 需求澄清 | `/opsx:explore` | 明确业务目标、边界、输入输出、数据规模、性能指标、兼容/安全要求；**应用第一性原理分析** | `proposal.md`（含第一性原理分析区块） | 否 |
| Phase 2 方案探索 | `/opsx:explore` | 讨论实现路径，输出候选方案+优缺点+推荐方案+决策理由；**候选方案四维对比矩阵交叉验证**（L2/L3 至少 2 个方案，L0/L1 允许单一方案 + 不选其他方案的理由）；**确定测试 Seam** | `design.md`（含方案交叉验证矩阵与测试 Seam 决策区块。状态变动或流程变动命中时，同时含「可视化判定」小节与 `change-model` 代码块） | 否 |
| 变更总览（按需） | `/opsx:overview` | 汇成文档地图、端到端流程、字段变更台账、规则条件可追溯矩阵；有变更模型时由脚本渲染前后对比图；由一个子 agent 整体生成，主会话只接收结论 | `overview.md`（派生视图，勿手改）；有变更模型时另生成 `overview.html` | 否 |
| 任务拆分 | `/opsx:propose`（生成 tasks artifact 时加载切片规则） | tasks.md 按垂直切片 + 阻塞 DAG 组织；发布前四问由用户确认 | `tasks.md`（切片结构，checkbox 兼容） | 否 |
| 产物检查（四个卡点） | `/opsx:propose`（`/opsx:ff` 同属卡点①）、`/opsx:update`、`/opsx:apply`、`/opsx:verify` 内置 | 先跑 STE 检查，再跑变更模型检查；阻断时 propose / update 修正后重跑，apply 停止，verify 记 CRITICAL | 无独立产物 | 否 |
| 分级判定 | `/opsx:propose`、`/opsx:ff` 收尾或 `/opsx:review` 汇总时由 agent 判定；人可改分级行（参照分级表） | 判断变更等级，决定跑哪些维度或直接豁免 | 记录在 `overview.md` 开头；走门禁时同时写入 `review-summary.md` | 否 |
| Phase 3 技术评审门禁 | `/opsx:review` | 专项 Agent 并行评审已确定方案；**多角色多维度交叉验证（角色数按分级）** | `review/*.md` | 否 |
| Phase 4 评审确认 | 同上（汇总） | 汇总风险与修改建议，给出门禁裁决 | `review-summary.md` | 否 |
| 人工门禁 | 人工 | 审阅评审结论，认可后写入批准标记 | `review-summary.md` 批准区 | 否 |
| Phase 5 代码实现 | `/opsx:apply` | 开始前通过签字校验、STE 检查、变更模型检查；按已评审通过的设计实现，不重新设计；**按切片实施 + TDD 纪律**；**证据先于勾选** | 代码 + `evidence/slice-<id>.md` + `tasks.md` 勾选 | 是 |
| Phase 5.5 双轴独立评审 | `/opsx:quality` | 同一固定基线并行跑 Standards Review 与 Spec Fidelity Review，汇总按任一轴未闭环 Blocker 阻断；项目配置了 Sonar 时，最后用 SonarScanner 扫描，只处理本次修改行上的问题；MVP 与 L2/L3 必跑，L0/L1 推荐 | `review/standards.md` + `review/spec-fidelity.md` + `review/code-review-summary.md`（+ `review/sonar.md`，配置 Sonar 时） | 否（只报告） |
| Phase 6 验证 | `/opsx:verify` | 三维校验（含实现与设计一致性）+ 条件核对 + 项目自有测试 + 切片证据与双轴裁决核对 + STE / 变更模型检查；**实现与设计交叉核对** | `verification.md`（校验报告） | 修复项 |
| 收口 | `/opsx:archive` | 变更归档，按主规格模式处理同步。评审与讨论产物随变更归档。关联云舟任务时，归档后经用户确认完成任务 | `changes/archive/<name>/` 和归档后生成的 `recap.md`。`tracked` 经确认同步时更新 `openspec/specs/` | 否 |
| 完成清单（按需） | `/opsx:recap` | 为已归档变更补生成或重新生成完成清单，按新增、修改、删除、修复、没做与遗留列出事项，以实际结果为准；由一个子 agent 生成，主会话只接收结论；不带参数时由脚本按主题打印跨变更总表，不写文件（规则见 `skills/openspec-change-recap/SKILL.md`） | `changes/archive/<name>/recap.md`（派生视图）；跨变更总表只打印 | 否 |
| 托管（按需，签字之后） | `/opsx:autopilot <变更名>`（`--cancel` 撤回） | 签字后（或分级不需要编码前评审时）把变更交给本机调度脚本，按进度规则依次运行 apply、quality、verify、archive；提问、告警与出口动作（提交与合并、推送）经飞书决策卡片由用户决定，签字仍在会话中手写（规则见 `skills/openspec-autopilot/SKILL.md`） | `decisions/autopilot.json` + `decisions/D-<编号>.json`（托管记录与托管决策，随变更归档） | 是（由各阶段 skill 修改） |
| 讲解视频（按需，不进默认流程） | `/opsx:video` | 为含变更模型的变更选一个主题编写分镜，人工签署后渲染配音与中文字幕 | `video/storyboard.md` + `video/explainer.srt`；`video/media/` 不进 git | 否 |

> 各阶段读取哪些文件、能否在新会话中开始，见 `skills/openspec-technical-review/shared/phases.md`「各阶段的输入与新会话」。上一阶段的结论写入文件后，换会话不丢信息，并且上下文更小。apply 完成后，推荐在新会话中运行 `/opsx:quality` 与 `/opsx:verify`，新会话中先运行 `/opsx:progress` 确认阶段；不强制。

> 同一检出同一时间只实现一个变更（apply 到 archive 之间），grill、explore、propose、update、review 可以几个变更同时进行。`/opsx:progress` 发现两个以上变更已开始实现时输出提示，不阻断。已暂缓的历史变更仍列在 `implementing` 中，但不计入提示，也不阻止其他变更进入托管；它的托管批次、运行锁与未完成核对仍阻止托管。原因与要并行实现时的做法见 `phases.md`「同一检出只实现一个变更」。

> 表中标「按需」的环节（Grill 访谈、讨论回流、变更总览、完成清单、讲解视频）只在触发条件命中时运行，**不进入每次变更的默认路径**。默认路径是：explore → propose → 分级判定 → （纳入范围时）review + 人工签字 → apply → quality → verify → archive。

## 受管变更的发布和批准

`opsx review-publish` 固定分发前评审输入并渲染 Markdown。评审裁决可签字后，由负责人在终端运行 `opsx approve <变更名>`。受管变更修改规划后运行 `opsx diff-check`，方案变更先重审，再由负责人批准。旧批准可从历史记录追溯。

同一实现基线上的两个独立评审结果交 `opsx quality-publish`。Spec Fidelity 使用 `fix-code`、`add-task`、`update-design`、`fix-wording`。Verify 核对证据和人工检查后经 `opsx verify-publish` 发布。结构化输入与旧格式兼容见 `skills/openspec-technical-review/shared/artifact-publication.md`。

纯注释和仅测试修改由 `opsx diff-check` 确定性分类。等价修改需要真实终端确认，行为修改需要任务、切片证据和重审。变更终点、待环境补测与分镜保留手写操作卡。

## 主规格模式

在规划仓的 `openspec/config.yaml` 中设置顶层键 `specs_mode`。配置文件或该键缺失时使用 `tracked`。读到无效值时报告配置路径和该值，停止当前命令。

- `tracked`（缺省）沿用现有主规格基线。归档有增量规格的变更时先预览主规格差异。选择同步时，目录移动成功后再同步。
- `local` 适用于主规格只保存在本地的仓库。探索、事实预调研、提案与快进从当前实现仓的代码取证，`openspec/specs/` 不作为现行基线。归档保留增量规格，跳过主规格差异比较与同步询问，不写主规格。归档摘要记录「不需同步（`specs_mode: local`）」。

启用本地模式时，在配置文件中加入这一行。 [主规格模式规则](../skills/openspec-technical-review/shared/specs-mode.md)

```yaml
specs_mode: local
```

---

## 👥 角色分工

```
OpenSpec        = 研发流程与设计文档中心（需求/设计/生命周期）
技术评审门禁     = AI 评审流程编排器（架构/并发/性能/数据库/安全）
Coding Agent    = 代码执行者（Claude / Codex / GPT），只实现已评审通过的设计
人工签字者       = 风险承担者（见「签字人的资格与责任」）
```

- **OpenSpec 不被替代**：始终是流程与文档的事实源。
- **评审编排层**：负责调度评审 Agent、并行分析、固化流程、执行质量门禁；不替代 OpenSpec。
- **代码执行者**：只在人工批准后进入 `apply`，不重新设计方案。

---

## 📐 Phase 1: 需求澄清（第一性原理分析）

### 前置强化：Grill 访谈（存在未决决策时）

`/opsx:grill` 用**决策树分轮访谈**消除隐含假设：每个决策分支都被问到、每轮问题附推荐答案、frontier 清空且用户确认共识才结束。事实查找是 agent 的职责（派子 agent 查代码与环境），业务决策是用户的职责。

访谈同步沉淀两类**项目级资产**（跨变更复用，不随变更归档）：

- `CONTEXT.md`：领域术语表（统一语言）。存在时，proposal/design/tasks 与代码命名必须使用其词汇
- `docs/adr/`：难以撤销、无上下文会显得反常、存在真实权衡的决策记录（三条件全满足才建）

L0/L1 变更可选。规则与格式见 skill `openspec-grill`。

### 核心任务

Phase 1 的核心任务是**确保方向正确**。在明确业务目标、边界、输入输出等常规需求信息之外，必须应用第一性原理分析，避免解决错误的问题。

### proposal.md 必须包含的区块

> 📌 同步副本：本节模板与下方判据表复制自 `skills/openspec-explore/shared/first-principles.md`，修改请先改事实源再同步到这里；`scripts/test-doc-consistency.mjs` 会比对两者。

```markdown
## 第一性原理分析

### 表面需求 vs 底层问题
- **用户提出的需求**：[用户原始表述]
- **真正要解决的问题**：[追问 5 个为什么后的本质问题]
- **是否存在需求误解**：[表面需求与底层问题的差异分析]

### 基本约束（不可绕过的事实）
| 约束类型 | 具体约束 | 影响 |
|---------|---------|------|
| 物理约束 | 如：网络延迟下界、存储 IOPS 上限 | [对方案的限制] |
| 业务约束 | 如：监管要求、SLA 承诺、遗留系统兼容 | [对方案的限制] |
| 资源约束 | 如：团队规模、时间窗口、预算上限 | [对方案的限制] |

### 必要性验证
- **不做会怎样**：[现状痛点的量化影响]
- **做了能带来什么**：[预期收益的量化目标]
- **是否有更简单的替代方案**：[如：配置调整、流程优化、文档说明]
- **必要性结论**：[必须做 / 有更优替代 / 建议推迟]
```

### 第一性原理分析的判据

| 判据 | 通过标准 | 不通过示例 |
|------|---------|-----------|
| **问题真实性** | 能量化现状痛点（如：每天人工处理 500 笔，耗时 4 小时） | 「用户体验不好」「可能会有问题」 |
| **约束完整性** | 识别出至少 1 个物理/业务/资源约束 | 只列出功能需求，未识别约束 |
| **替代方案探索** | 至少考虑过 1 种非技术方案或更简单的技术方案 | 直接认定「必须开发新功能」 |
| **必要性量化** | 能回答「投入产出比是否合理」 | 「领导要求」「友商有」 |

**不通过第一性原理分析的 proposal 不得进入 Phase 2。** 否则会出现「技术方案设计得很好，但解决了错误的问题」。

---

## 📐 Phase 2: 方案探索（候选方案交叉验证）

### 核心任务

Phase 2 的核心任务是**在多个候选方案之间做出有依据的选择**。单一方案无法交叉验证，L2/L3 至少需要 2 个候选方案；L0/L1 允许单一方案，但要写明「为什么不考虑其他方案」（分级判据的唯一事实源：`skills/openspec-explore/shared/cross-validation.md`）。

### design.md 必须包含的矩阵

> 📌 同步副本：本节模板与下方判据表复制自 `skills/openspec-explore/shared/cross-validation.md`，修改请先改事实源再同步到这里；`scripts/test-doc-consistency.mjs` 会比对两者。

```markdown
## 候选方案交叉验证矩阵

| 维度 | 方案 A（如：同步批量插入） | 方案 B（如：异步 MQ 分片消费） | 方案 C（如：ETL 离线导入） |
|------|------------------------|---------------------------|----------------------|
| **成本** | 开发 2 人日 / 无额外资源 | 开发 5 人日 / 需引入 MQ | 开发 3 人日 / 需 ETL 调度平台 |
| **性能** | 10 万条需 5 分钟，阻塞 | 10 万条需 2 分钟，非阻塞 | 10 万条需 10 分钟，离线无感知 |
| **复杂度** | 低：单体同步逻辑 | 高：需处理消息重试/死信/幂等 | 中：需配置 ETL 任务与监控 |
| **风险** | 超时风险高，无法扩展 | MQ 依赖引入新故障点 | ETL 平台依赖，实时性差 |
| **可测试性** | 易：单元测试即可 | 中：需 mock MQ 或集成测试 | 易：离线任务易回归 |
| **运维成本** | 低：无新组件 | 高：MQ 监控/告警/容量规划 | 中：ETL 任务监控 |

### 推荐方案及决策依据
- **推荐**：方案 B（异步 MQ 分片消费）
- **决策依据**：
  1. 性能满足需求（2 分钟 < 目标 3 分钟），且非阻塞不影响用户操作
  2. 复杂度虽高但可复用现有 MQ 基础设施（已有 RabbitMQ 集群）
  3. 可扩展性强，未来百万级数据只需加消费者实例
  4. 风险可控：MQ 故障有降级方案（回退到方案 A 的同步小批量）
- **为什么不选方案 A**：超时风险无法接受（当前已有 5 万条数据，方案 A 需 2.5 分钟，接近超时边界）
- **为什么不选方案 C**：业务要求 5 分钟内可见（实时性要求），离线 ETL 不满足
- **回溯第一性原理**：本质问题是「大批量数据导入不能阻塞用户操作」，方案 B 直接解决此问题；方案 A 仍会阻塞；方案 C 虽不阻塞但实时性不足
```

### 方案交叉验证的判据

| 判据 | 通过标准 | 不通过示例 |
|------|---------|-----------|
| **候选数量** | L2/L3：至少 2 个有实质差异的方案；L0/L1：也可以只有 1 个方案，但要写明不选其他方案的理由 | 只有 1 个方案且没写不选其他方案的理由，或多个方案只是参数微调 |
| **维度完整性** | 至少覆盖成本/性能/复杂度/风险四维 | 只比较「哪个更快」 |
| **决策可追溯** | 能回答「为什么不选其他方案」 | 只说「方案 B 最好」，未说明为什么 |
| **回溯验证** | 推荐方案确实解决 proposal.md 中的底层问题 | 推荐方案偏离了第一性原理分析的结论 |

**未通过交叉验证的 design 不得进入 Phase 3 门禁。**

### design.md 还必须包含：测试 Seam 决策区块

Phase 2 除方案矩阵外，必须确定**从哪些公共边界（Seam）验证行为**。选择判据：优先复用既有 seam、选最高层 seam（HTTP 优先于 Service）、seam 总数最少、新增需说明理由。

- **L2/L3 变更**：design.md 必含该区块，缺失不得进入 Phase 3 门禁
- **L0/L1 变更**：建议有；缺省时 apply 阶段先与用户口头确认测试边界
- 每个验收行为写出测试分类：单元测试、集成测试或 e2e 测试（按运行依赖区分，见 `skills/openspec-apply-change/shared/tdd-discipline.md`「测试分类」与 `docs/adr/0007-test-categories-by-runtime-dependency.md`）

规则唯一事实源：`skills/openspec-explore/shared/seam-decisions.md`。

### 何时在 design.md 写变更模型

按「状态变动」和「流程变动」两项判定是否编写变更模型。判定不依赖变更等级。

- 任一项命中时，在「可视化判定」小节声明两项是否命中，在 `change-model` 代码块中为每个涉及的状态机或流程写一个条目。修改项写旧值，新增和修改的迁移、步骤引用 spec 中的 Scenario。
- 两项均未命中时省略代码块，可省略小节。
- `/opsx:overview` 由变更模型生成 Mermaid 对比图与 `overview.html`。`/opsx:video` 的分镜只引用变更模型中的元素 ID。
- 四个卡点均调用检查。两者都缺失时退出码为 `0`，只保留小节时检查 `CM-5`，有代码块时执行 6 项检查（CM-1～CM-6）。

规则唯一事实源：`skills/openspec-change-overview/shared/change-model.md`；设计取舍见 `docs/adr/0004-change-model-as-diagram-source.md`。

---

## 📐 任务拆分：垂直切片与阻塞 DAG

tasks.md 不按技术层水平拆分（「先做所有表，再做所有接口」的任何一个中间状态都不可运行、不可验证），按 **tracer-bullet 垂直切片**组织：

- 每个切片打穿 schema → 逻辑 → API → UI → 测试，完成后**独立可演示**
- 体量装进一个全新 agent 会话；prefactoring 需求作为第一个切片
- `Blocked by:` 显式声明，frontier 上的切片可并行领取
- 宽重构例外：expand → 分批 migrate → contract，批批保 CI 绿
- 勾选项只写归档前能完成的工作：阶段动作、阶段规则已要求的检查、规划产物修改、未定决策、登记记录、发布动作、上线后观察、他人或外部系统的工作、没有交付物的确认（排除清单 E1–E9）写到各自的去处；`evidence` 的 `taskIssues` 报出要求运行阶段命令或 `git commit` / `git push` 的未勾选任务，verify 记 CRITICAL
- 发布动作、上线后验收与交接项写入变更目录的 `deployment.md`（验收部署文档，规则见 `skills/openspec-apply-change/shared/deployment-document.md`）：Migration Plan 有在生产环境执行的步骤，或 Risk Accepted 写了上线后的复查条件，或「测试 Seam 决策」有 e2e 测试时，tasks 写一项编写它的任务；执行其中的条目不是任务，archive 不等待
- **发布前四问**（粒度 / 阻塞边 / 合并拆分 / 排除清单）由用户确认后 tasks.md 定稿

格式与规则唯一事实源：[`skills/openspec-propose/shared/task-slicing.md`](../skills/openspec-propose/shared/task-slicing.md)（`/opsx:propose` 生成 tasks artifact 时自动加载）。tasks.md 保持 checkbox 兼容，`/opsx:apply` 与 `/opsx:verify` 的进度解析不受影响。

| 等级 | 要求 |
|------|------|
| L0 | 无要求，直接 apply |
| L1 | 建议采用；任务少于 3 条时平铺清单亦可 |
| L2/L3 | **必须采用** |

---

## 📐 Phase 3-4: 技术评审门禁

### 门禁流程概览

门禁由纳入范围的专项 Agent 并行评审：架构、并发、性能、数据库、安全。

- 评审前按[运行假设](../skills/openspec-explore/shared/operating-assumptions.md)检查设计；威胁模型见 [ADR-0016](../docs/adr/0016-review-threat-model-by-input-source.md)。
- 按 [finding 格式](../skills/openspec-technical-review/shared/finding-format.md)核对触发场景和当轮附录，再按[门禁裁决规则](../skills/openspec-technical-review/shared/gate-policy.md)以不修的后果定级。
- 重走时先固定输入、核对登记与上轮版本，再按[重走时的评审范围](../skills/openspec-technical-review/shared/closed-loop-verification.md#重走时的评审范围)判定是限定范围还是审全文。

**产出**：
- `review/*.md`（纳入范围的各维度评审报告）
- `review-summary.md`（门禁裁决）

技术评审报告按 [Finding 台账](../skills/openspec-technical-review/shared/finding-format.md#finding-台账)保留 Blocker 与 Major 的处理记录；归档后由[完成清单](../skills/openspec-change-recap/shared/recap-format.md)读取遗留项。当轮附录不写入完成清单。

**人工门禁**：审阅 `review-summary.md`，认可后写入批准标记。

---

### 门禁资产结构

门禁资产位于 skill `openspec-technical-review`：

```
openspec-technical-review/
├── SKILL.md                          # 门禁编排说明
├── shared/                           # agent 执行规则的唯一事实源
│   ├── finding-format.md             #   finding 十字段 + 五条硬规则
│   ├── closed-loop-verification.md   #   重走门禁时如何验证闭环
│   ├── gate-policy.md                #   裁决判定 / 重走范围 / 驳回留痕
│   └── apply-gate-check.md           #   apply 前的签字校验
├── roles/                            # 五个评审角色
│   ├── architecture.md  concurrency.md  performance.md
│   ├── database.md      security.md
└── hooks/check-review-approval.sh    # PreToolUse 门禁 hook
```

**事实源划分**：

| 内容类型 | 唯一事实源 | 例子 |
|---------|-----------|------|
| 面向**人**的策略 | **本文档** | 分级规则、签字资格、门禁强制力边界 |
| 面向**agent**的执行规则 | `shared/` | finding字段、闭环验证、裁决判定 |

---

### finding 统一字段

finding 的 10 个字段、五条硬规则与「建议修复」的写法由 `skills/openspec-technical-review/shared/finding-format.md` 统一定义，本文档不复制（见上方「事实源划分」）。这些字段的设计目标是让**没参与设计的人**也能读懂问题、评估影响、执行修复。汇总另为每条开放问题写问题卡片，写出现在卡住什么、在哪一步、会看到什么、什么时候碰到、你可以怎么选；卡片与弹窗问题文字的固定句子由 `skills/openspec-technical-review/shared/finding-card.md` 定义，以原始报告为准。手写操作卡、终端批准提示、分档核对与预拟草稿由 `skills/openspec-technical-review/shared/user-prompt-contract.md` 定义。

---

### 定稿前修复阻断项

修复建议需要新增机制时，评审同时写出能删掉或收窄什么，以及接受的代价。定稿前为关闭 Blocker 拟新增机制时，先让用户在新增机制与减法替代之间选择，再改设计。涉及写入之间中断时，还要说明写入顺序、提交点或重放依据，并验证每个中断位置。规则见 [建议修复](../skills/openspec-technical-review/shared/finding-format.md#建议修复的写法要求)与[定稿前减法对比](../skills/openspec-technical-review/shared/gate-policy.md#定稿前闭环-blocker-的减法对比)。

### 门禁裁决规则

| 条件 | 裁决结果 | 下一步 |
|------|---------|--------|
| 任一维度 `verdict = 打回` **或** 有未闭环Blocker | 🚫 BLOCKED | 按门禁规则第 6 节判断收敛选项；第 1、2 轮回改方案时填写闭环记录并重走 |
| 无实质阻断，条件尚待选择或落地 | 🚫 BLOCKED | 按门禁规则第 5 节先处理，不提示签字 |
| 条件均已处理、无开放 Blocker 或待完成的撤销 | ✅ READY_FOR_HUMAN_APPROVAL | 写定稿轮，提示人工签字 |

⚠️ **人工确认是硬门禁**：人工在 `review-summary.md` 写入 `Technical Review Approved` 前，禁止 `/opsx:apply`。

完整判定表与边界情形见 `skills/openspec-technical-review/shared/gate-policy.md`。

---

<details>
<summary>🔧 展开查看门禁技术细节</summary>

### 定稿前处理开放 Major 与条件

先排除实质 Blocker 和其他打回原因，再让用户处理开放 Major；处理和核对完成前，保持 `BLOCKED`，不写定稿轮。条件状态、处理选项、推荐项和提问方式以 [门禁规则第 1、5 节](../skills/openspec-technical-review/shared/gate-policy.md) 为准。

修复经一次 `/opsx:update` 落到任务或 `<文件>:<行号>`；其他决定按对应有效处理记录核对。放宽运行假设时先全量重审，措辞与用户选择的收窄不重走（方向判据见[运行假设](../skills/openspec-explore/shared/operating-assumptions.md)）。apply 不补写条件；verify 核对当前记录，归档在同一次写入保护内复核报告版本和对应实现指纹。`tracked` 下选择同步时，移动后才按确认同步主规格。

---

### Blocker 闭环留痕格式

门禁 `BLOCKED` 后回改 `design.md`，**必须留闭环记录**。

在 `design.md` 末尾维护固定区块：

```markdown
## 评审意见闭环记录

| finding ID | 维度 | 原始问题 | 处理方式 | 落在 design 的哪一节 | 轮次 |
|-----------|------|---------|---------|-------------------|------|
| ARCH-01 | 架构 | 计数真值源不明 | 改为 DB 为唯一真值源 | §3.2 一致性设计 | R1 |
| CONC-02 | 并发 | 重复消费导致计数重复累加 | 引入 msg_id 唯一索引 | §4.1 幂等设计 | R1 |
```

重走门禁时，把本区块一并交给评审 Agent，要求它**先验证上轮 Blocker 是否真的闭环**，再做新一轮审查。

---

### 不认可评审结论（误报 / risk accepted）

AI 评审会误报。**被误报卡死不是流程的本意**，两条逃生通道：

- **误报**（问题不成立）→ 在 `review/<role>.md` 追加「驳回」记录
- **risk accepted**（问题真实但决定不修）→ 追加「risk accepted」记录 + 复查触发阈值

两者不能混用：**问题不成立叫误报，问题成立但不修叫 risk accepted**。

都必须**具名留痕**，禁止直接删除 finding。

前提：**不改 `design.md` 就不重走门禁**，输入没变重跑只会得到同样结论。

---

### 按需生成详细解析文档

对于复杂的 finding，可以按需生成详细解析文档：

```bash
# 单个 finding 详细解析
/opsx:explain <change-name> --finding CONC-02

# 批量展开所有 Blocker
/opsx:explain <change-name> --all-blockers

# 面向非技术人员
/opsx:explain <change-name> --finding SEC-01 --audience non-tech
```

**产出**：`review/finding-details/<ID>.md`，包含完整业务场景、代码示例、实施步骤、FAQ。

**两层产出设计**：
- **第一层**：finding 表格（10字段）- 评审阶段快速判断
- **第二层**：详细解析文档 - 实施阶段深入理解，按需生成避免信息过载

</details>

---

## 📐 Phase 5: 代码实施

**入口**：`/opsx:apply <change-name>`

**前置条件**（apply 开始任何任务前按此顺序校验，任一项不通过即停止）：
- 启用了技术评审时，先取 `snapshot`，再按[前置门禁规则](../skills/openspec-technical-review/shared/apply-gate-check.md)区分汇总格式：新版用 `review-write.mjs plan-check`，可核实的旧版保留原核对。若需要确认规划档位，由用户另行确认。无 `review-summary.md` 时按豁免规则处理。
- STE 检查无阻断项（`skills/openspec-ste/shared/gate-check.md`「Apply」列）
- 变更模型检查无阻断项（`skills/openspec-change-overview/shared/change-model.md`「6 项检查」）
- 首次写入前，启用了技术评审的变更必须以原快照运行 `admit`；`plan-check` 返回 `PASS` 也不例外。详见 [apply 前置门禁校验](../skills/openspec-technical-review/shared/apply-gate-check.md)。

被拦下时用 `/opsx:update` 修正产物后重新 apply，见「场景5」。

**做什么**：
按已评审通过的设计实现，不重新设计方案。参考 `review-summary.md` 的「涉及代码模块」和「建议修复」。

**实施纪律（TDD，所有等级默认执行）**：
- 只在 design.md「测试 Seam 决策」区块声明的公共边界写测试；未声明的边界先问
- red before green；一次一个切片，切片内一次一个行为（一个失败测试 → 最小实现 → 下一个）
- 每完成一个任务项：跑单个测试文件 + 类型检查；全部完成：跑完整测试套件
- 测试按运行依赖分三类：单元测试勾选前必须通过；集成测试本地起不了中间件时，切片声明 `Environment:` 并登记待环境补测，用户确认后不阻断归档；e2e 测试的执行写入 `deployment.md`「上线后验收」，不是任务
- 重构不进 red-green 循环，留给 `/opsx:quality`（Phase 5.5）
- 规则唯一事实源：`skills/openspec-apply-change/shared/tdd-discipline.md`

**切片新鲜证据（证据先于勾选）**：
- 切片声明了 `Evidence: evidence/slice-<id>.md` 时，每个任务项勾选前：跑验证命令 → 取实现指纹 → 写入 / 更新证据 → `Result: PASS` 后才勾选
- 证据记录行为、Seam、实现指纹、变更文件、验证命令与结果、覆盖的验收行为、剩余风险；命令按项目自身约定选择，只记实际执行的结果
- 全部切片完成跑完整测试套件时，同步刷新各切片证据指纹
- `Environment:` 切片的集成测试在记录证据时无法在本地运行：证据只写本地实际运行的命令，待环境补测登记的登记指纹写证据指纹，用户确认后只记 WARNING；补测完成后删除登记行
- 完整套件有失败时，用 `implementation-gate.mjs regress` 与基线失败清单（默认 `docs/test-baseline.txt`）比较：只剩已知基线失败记 `PASS_WITH_BASELINE`（带 `Baseline List` 与 `Introduced Failures: 0`）；有本次引入的失败记 `FAIL` 并新增修复任务。结论只写「本次引入的失败：N」，不列基线失败
- 补充材料放 `evidence/attachments/`；首次 apply 在 `tasks.md` 写「基线任务数」行；续跑按 `skills/openspec-update-change/SKILL.md`「范围扩展拆分提示」核对
- 规则唯一事实源：`skills/openspec-apply-change/shared/slice-evidence.md`

**产出**：
- 代码（Controller/Service/Repository/SQL/测试）
- `evidence/slice-<id>.md`（每个切片一份）
- `tasks.md` 勾选

---

## 📐 Phase 5.5: 双轴独立评审

**入口**：`/opsx:quality <change-name>`

**做什么**：
先生成一次固定基线（base commit + 实现指纹 + 评审范围），再用两个子 agent 并行评审同一基线，互不读取对方报告：
- **Standards Review**：代码写得合不合格 —— 重复/复用、可读性、死代码、复杂度、测试可维护性、项目约定（不重审编码前已评审的方案）
- **Spec Fidelity Review**：实现是否忠实于需求与设计 —— 需求与场景覆盖、任务真实完成、设计决策偏离、范围外行为、Seam 一致性（不评代码风格）

**产出**（只报告，不改代码）：
- `review/standards.md`、`review/spec-fidelity.md`：两份独立原始报告
- `review/code-review-summary.md`：做索引与裁决，在「问题卡片」一节转述开放问题（固定句子见 `skills/openspec-technical-review/shared/finding-card.md`），不改写原始 finding
- `review/sonar.md`：项目配置了 Sonar 时的扫描记录

**要求**：
- 适用范围按分级：**MVP 与 L2/L3 必须跑**，任务清单是平铺清单时也一样；**L0/L1 推荐跑**，未生成不阻断归档（等级取变更目录 `overview.md` 的分级行；读不到等级时按 L2/L3 处理）。一旦创建了任一双轴产物，就必须按规则完整产出三份报告
- 任一轴存在未闭环 Blocker 即 `BLOCKED`，不得归档
- Blocker 只能按判据 B1–B5 判定（写错数据 / 越权 / 假勾选 / 正常输入下已有功能失败 / 吞异常记成功），触发场景以 `[Bn]` 开头；只在依赖故障或边界输入下出现的问题为 Major
- 修复走 `tasks.md` 勾选；门禁外提交等实现后修改按档位（`非行为` / `仅测试` / `等价` / `行为`）登记到 `tasks.md` 的 `## 实现后修改登记`，每行写登记指纹，同一文件再次修改时新增一行；`行为` 档位同时新增任务（规则唯一事实源：`skills/openspec-apply-change/shared/post-implementation-changes.md`）
- 收尾用 `AskUserQuestion` 询问 `open` 的 Blocker 与 Major（裁决为 `PASSED` 时也问）以及未处理的 Sonar 行。任一轴在结论中列为条件的 Minor 按 Step 6 的询问与跳过规则处理。其他 Minor 不询问。两类 Minor 均不阻断归档，列为条件的 Minor 在用户回答前后都不阻断。质量 finding 按 `skills/openspec-code-quality/shared/dual-axis-review.md`「动作类别」处理：代码修复新增任务，规划修改只提示 `/opsx:update`。按回复写留痕字段与来源行，签署字段仍只能由用户写（步骤见 `skills/openspec-code-quality/SKILL.md`「Step 6」，决策见 ADR-0009 与 ADR-0017）。
- 重跑前运行 `classify --from <上一轮指纹>`：只有注释差异，或注释差异之外全部登记为 `仅测试`（只改测试路径下的文件）时不开新一轮（仍询问处理方式），断言修改由 verify 核对；否则用 `baseline --since <上一轮指纹>` 生成增量基线，两轴都重跑但只审查 delta
- 第 2 轮起只报告 Blocker 与 Major：增量轮新发现的 Minor 写进报告的 `## 建议` 小节，不进台账、不要求落地；「有条件通过」的条件只能来自 Major 或只需修改规划产物的 Minor，要改代码的 Minor 保持 `open`、不阻断归档，由完成清单列出
- 晚归档（实现提交之后又有其他变更的提交）：由用户在 `tasks.md` 写 `## 变更终点`。评审范围为 `Base Commit..变更终点`，基线带 `Change Head` 行；`classify` 比到终点指纹，终点之后的修改不要求登记；登记指纹与 verify 的 `Fingerprint` 写 `fingerprint --rev <变更终点>` 的输出；切片证据仍与当前实现比较（规则唯一事实源：`skills/openspec-apply-change/shared/post-implementation-changes.md`「变更终点」，决策见 ADR-0008）
- 等价增量轮（未登记为空、登记全部为 `等价` 或 `仅测试`、且至少有一个 `等价`）只跑 Standards，Spec Fidelity 沿用上一轮报告，汇总写 `- Carried Axis: spec-fidelity`；`review` 校验沿用基线以来的变化文件只有注释差异或登记为 `等价`、`仅测试`
- 报告原地覆盖，禁止 `-roundN` 副本；闭环历史记在每轴报告的 `## Finding 台账`
- Sonar（项目配置了 `sonar-project.properties` 或 `sonar.projectKey`，并且 `SONAR_HOST_URL`、`SONAR_TOKEN` 可用时）：两轴之后用 SonarScanner 扫描，必须带分支或 PR 参数；只处理评审基线以来修改的行上的问题，修复走 `tasks.md`，误报与接受由用户决定；Standards 不评 Sonar 已覆盖的重复代码、认知复杂度、未使用代码与空 catch；verify 对未处理的问题记 CRITICAL（规则：`skills/openspec-code-quality/shared/sonar-scan.md`）
- 规则唯一事实源：`skills/openspec-code-quality/shared/dual-axis-review.md`
- 历史变更已有的 `review/code-quality.md` 继续有效，不要求补跑双轴

---

## 📐 Phase 6: 验证

### 核心流程

**入口**：`/opsx:verify <change-name>`

**三维校验**：
- **Completeness**：`tasks.md` 勾选是否完整、spec 中的 requirement 是否都已实现
- **Correctness**：requirement ↔ 代码实现映射、scenario 是否被覆盖
- **Coherence**：**实现是否偏离 `design.md` 的既定决策**、代码风格与项目模式是否一致

**复用 Spec Fidelity 结论**：存在 `review/spec-fidelity.md`，并且评审基线之后没有 `行为` 档修改或未登记的文件时，需求、场景与设计偏离直接读取它的规格覆盖矩阵与设计偏离清单，不逐条搜代码；有这类修改时只对这些文件自己核对，并回 `/opsx:quality` 跑两轴增量。没有运行 quality 的 L0/L1 变更照常逐条核对（口径见 `skills/openspec-verify-change/SKILL.md`「复用 Spec Fidelity 结论」）。

**切片证据与双轴评审核对**：缺失 / 不完整 / 失败 / 过期的切片证据、双轴评审 `BLOCKED` 均为 CRITICAL；与本切片行为无关的变化可按豁免格式登记，无法判断即按过期重跑；声明了 `Environment:` 的切片可登记待环境补测（用户确认后为 WARNING，归档摘要列出负责人与补测计划）（口径见 `skills/openspec-technical-review/shared/implementation-gate-check.md`）。

**变更终点**：`tasks.md` 声明了 `## 变更终点` 时，`verification.md` 的 `Fingerprint` 写 `fingerprint --rev <变更终点>` 的输出；归档摘要写出变更终点、判定人与终点之后变化的文件数，终点之后未提交的文件只告警，不阻断归档（口径见 `skills/openspec-apply-change/shared/post-implementation-changes.md`「变更终点」）。

**产物检查**：与上一项同一阶段运行 STE 检查与变更模型检查，每个阻断项记为 CRITICAL，修正走 `/opsx:update`（口径见 `skills/openspec-ste/shared/gate-check.md`「Verify」列）。

**产出**：
校验报告写入变更目录的 `verification.md`，按 CRITICAL / WARNING / SUGGESTION 分级；archive 读取该文件，不读对话。

**结论字段**：报告头部在 `Fingerprint` 之后写 `Verify-Verdict`（`PASS` / `FAIL`）与 `Critical-Count`（CRITICAL 的条数）。有 CRITICAL、「评审条件」有未闭环的条件，或人工核对有不通过的项时写 `FAIL`。门禁 `archive` 子命令按两个字段阻断归档，进度视图对 `FAIL` 给出 R10；没有这两个字段的旧报告不阻断，由 archive 读取正文确认 CRITICAL（口径见 `skills/openspec-technical-review/shared/implementation-gate-check.md`「Archive」一节）。

**存在 CRITICAL 或 `Verify-Verdict: FAIL` 时不得归档。**

---

### 门禁特有的补充：条件核对

`/opsx:verify` 不认识 `review-summary.md`（那是门禁产物，非 OpenSpec 原生 artifact），因此它**不会**核对「有条件通过」的条件。

**必须单独做**：

1. 直接读取 `review-summary.md` 的「有条件通过」条件清单。不运行 `/opsx:overview`，也不要求刷新 `overview.md`；存在完整版 overview 时，报告写出它的「最近生成」日期与「依据轮次」
2. 逐条核对：映射到任务时，任务已勾选、实现存在；映射到 `<文件>:<行号>` 时，该行存在并写明了条件
3. 结果写进 `verification.md` 的「评审条件」小节（`条件 | 映射任务或行号 | 状态`），archive 读取该小节

任务与行号都没有的条件视同 Blocker，不得归档。

---

### 项目自有的验证动作

编译、单测、集测与 Sonar 以外的静态扫描按**项目自身规范**执行，本文档不做约定。项目配置了 Sonar 时，扫描在 `/opsx:quality` 最后一步执行（规则：`skills/openspec-code-quality/shared/sonar-scan.md`）。

全绿才可归档。

---

### 修复后要不要重走门禁？

| 修复性质 | 是否重走 Phase 3 门禁 |
|---------|---------------------|
| 纯 bug 修复，未动设计 | 否，重跑 Phase 6 即可 |
| 修复过程中**改了技术方案**（换存储、改并发模型、改表结构） | **是**，回 `design.md` 更新后按牵连关系重走对应维度 |
| 发现设计缺陷但决定下个变更再改 | 否，记录为 risk accepted 并在 `review-summary.md` 留痕 |

**判据与 Phase 3 一致：`design.md` 变了没有。**

---

<details>
<summary>📚 展开查看 Phase 6 详细核对清单</summary>

## Phase 6 交叉核对清单

在 `/opsx:verify` 的标准三维校验基础上，补充以下人工核对项（这些是 `/opsx:verify` 不检查的）：

### 1. 回溯第一性原理（设计 → 需求）
- [ ] 实现是否解决了 `proposal.md` 中识别的「底层问题」而非「表面需求」
- [ ] 是否引入了 `proposal.md` 未识别的新约束（如：新依赖、新运维成本）

### 2. 方案选择一致性（实现 → 设计）
- [ ] 代码实现的关键决策点（如：存储选型、并发模型）是否与 `design.md` 推荐方案一致
- [ ] 若实现过程中改了方案，是否回填更新了 `design.md` 并重走门禁

### 3. 评审条件闭环（实现 → 评审）
- [ ] `review-summary.md` 的「有条件通过」条件是否都对应到任务或 `<文件>:<行号>`，并已闭环
- [ ] 任务与行号都没有的条件视同 Blocker

### 4. 设计阶段可测试性验证（补充设计盲区）
- [ ] 关键业务逻辑是否可单测（外部依赖是否可 mock）
- [ ] 是否需要造测试数据，若需要是否已提供脚本

### 5. 运维成本验证（补充设计盲区）
- [ ] 是否新增需要人工干预的场景（如：死信队列需人工重放）
- [ ] 监控/告警/对账工具是否就位

**有任一未通过项不得归档。** 修复后重跑 Phase 6，若修复过程改了设计则需重走对应维度的 Phase 3 门禁。

</details>

---

## 📐 质量保障理念总结

| 阶段 | 核心机制 | 防止什么问题 |
|------|---------|------------|
| Phase 1 | **第一性原理分析** | 解决错误的问题、过度设计、需求误解 |
| Phase 2 | **候选方案交叉验证** | 锚定单一方案、未考虑权衡、决策不可追溯 |
| Phase 3 | **多角色多维度交叉验证（角色数按分级）** | 单一视角盲区、跨维度冲突未发现 |
| Phase 6 | **实现与设计交叉核对** | 实现偏离设计、评审条件未闭环、可测试性/运维成本被遗忘 |

**三个交叉验证点形成闭环**：Phase 2 的候选方案对比 → Phase 3 的多维度互证 → Phase 6 的实现回溯设计。任一环节断裂都会导致质量缺口。

---

## 📋 评审维度覆盖边界

设计层各维度 + 实现层代码质量维度之外，仍有以下缺口 —— 这些恰恰是上线出事的高频原因。在 `design.md` 中自行补充，或由架构维度兼顾：

| 缺口 | 应当回答的问题 | 当前归属 |
|------|--------------|---------|
| **可观测性** | 关键路径有无日志埋点？监控指标是什么？告警阈值？出问题怎么定位？ | 已并入 architecture 清单 |
| **兼容性与回滚** | 灰度怎么放？有无开关？数据能否回滚？老客户端/存量数据兼容吗？ | 已并入 architecture 清单 |
| **可测试性** | 这个设计怎么写单测？外部依赖能否 mock？有无需要造的测试数据？ | **Phase 6 人工核对清单已补充** |
| **运维成本** | 新增了哪些需要人工干预的场景？有无对账/重跑工具？ | **Phase 6 人工核对清单已补充** |

**签字人应当把 Phase 6 的「设计阶段可测试性」与「运维成本」两项作为签字前的自查清单手动过一遍。**

---

# ═══════════════════════════════════════════
# 第三部分：治理与运维（管理者关注）
# ═══════════════════════════════════════════

## 🔐 签字人的资格与责任

这是团队推行这套流程时第一个会吵起来的问题，提前定清楚：

- **签字含义**：签字不是「我认可 AI 的结论」，而是「**我为这个方案进入实现负责**」。AI 评审是输入，不是免责声明。

- **资格**：签字人应当具备评审该变更等级的能力。L3 变更建议由该领域 owner 或架构负责人签，并由第二人复核。

- **能否自签**：L0/L1 允许作者自签。**L2/L3 不建议自签** —— 自己设计自己批准，门禁就退化成了形式。当前 hook **不校验签字人身份**（写任意非占位字符即放行），这是**依赖团队自觉的约定，不是技术强制**。

- **签字前至少要做**：
  - 读完 `review-summary.md` 全文
  - 逐条确认 Blocker 已闭环
  - 确认「有条件通过」的条件都进了 `tasks.md`
  - 对驳回/risk accepted 项独立判断而非照单全收

- **不看就签的后果**：等于取消门禁。若团队普遍出现盲签，应当调整的是分级规则（降低门禁频次、提高单次质量），而不是继续走过场。

**签字格式**：

```markdown
Gate-Level: L3
Gate-Verdict: READY_FOR_HUMAN_APPROVAL
Technical Review Approved: 张三  2026-08-26
复核: 李四  2026-08-26
```

hook 只认从行首写起的签字行，行首只能有列表标记、引用标记与空白；有多行时取最后一行。

前两行由门禁汇总生成，人只填签字行；`Gate-Verdict: BLOCKED` 时签字也不放行。`复核:` 行是 L3 的建议项，留空不拦截。格式见 `skills/openspec-technical-review/shared/gate-policy.md`「机器可读裁决行」。

---

## 📂 门禁产物的git归属与生命周期

**结论先说：门禁产物提交git，随变更归档，不删除。**

| 产物 | 提交git | 归档后去向 | 是否进 `specs/` |
|------|---------|-----------|----------------|
| `review/<role>.md` | 是 | `openspec/changes/archive/<name>/review/` | 否 |
| `review-summary.md`（含签字行） | 是 | `openspec/changes/archive/<name>/` | 否 |
| `review/code-quality.md`（历史变更） | 是 | 同上 | 否 |
| `review/standards.md`、`review/spec-fidelity.md`、`review/code-review-summary.md` | 是 | 同上 | 否 |
| `evidence/slice-<id>.md` | 是 | 同上 | 否 |
| `discussion-log.md` | 是 | 同上 | 否 |
| `research.md` | 是 | 同上 | 否 |
| `overview.md`、`overview.html`（有变更模型时） | 是 | 同上 | 否 |
| `video/storyboard.md`（含人工签署）、`video/explainer.srt` | 是 | 同上 | 否 |
| `video/media/`（音频、mp4、渲染缓存） | **否**，项目 `.gitignore` 加 `openspec/changes/*/video/media/` | 本地随目录移动，不进 git | 否 |

`openspec archive` 把整个 `changes/<name>/` 目录搬到 `changes/archive/<name>/`，上述提交 git 的文件**自动随之归档，不需要额外操作，也不要在归档前手工删除**。

**项目决定优先，agent 不执行提交**：上表是项目的保留策略，不是 agent 的操作步骤，项目 `.gitignore` 的决定优先。agent 写完产物后不执行 `git add` 或 `git commit`。项目 `.gitignore` 忽略 `openspec/` 时，不得用 `git add -f` 加入产物。是否提交由用户决定。

**双轴评审与切片证据的两条边界**：一是**不追溯**——只对按新规则创建的变更生效（`tasks.md` 切片声明了 `Evidence:`，或已生成双轴评审产物；双轴评审还包括 `overview.md` 分级行为 MVP、L2、L3 的变更，分级行晚于双轴评审引入），历史变更与历史 archive 不补造证据、不补跑双轴；二是**不外发**——证据与评审动作只在本地读写变更目录，不自动执行 git push、创建 PR、部署、发布或云舟等外部任务回写，这些动作需另行授权；托管时另行授权的方式是出口动作的决策卡片。

---

<details>
<summary>📚 为什么这么设计？（管理者视角）</summary>

### 为什么不是「开发完就删」

- **签字是责任凭证**。`Technical Review Approved: 张三 2026-08-26` 删掉之后，就没有任何记录能回答「这个方案当初谁批的、基于什么结论批的」。签字人承担的责任需要有据可查。

- **驳回与 risk accepted 是决策记录**。`SEC-01 判定误报` / `PERF-03 risk accepted，触发阈值 5 万条` 这类记录，价值恰恰在出事之后 —— 半年后数据量涨到 5 万条时，只有这份记录能告诉你当初约定的复查触发点。

- **弃案防止重复劳动**。`discussion-log.md` 里「考虑过 X 方案，因为 Y 否掉」，是下一个接手的人（或下一轮全新上下文的 AI）不再把死路重走一遍的唯一依据。

- **体积可忽略**。全是纯文本 Markdown，一个变更几十 KB 量级，不构成仓库负担。

### 为什么不进 `specs/`

`specs/` 沉淀的是**系统当前应该具备的能力**，是「现在是什么样」。评审记录是**过程决策**，是「当时为什么这么定」。两者混在一起会让 spec 越读越乱 —— spec 要能被当作契约直接读，不该夹带历史评审意见。

### 落地检查

确认 `.gitignore` 没有排除这些路径：

```bash
git check-ignore -v openspec/changes/*/review-summary.md openspec/changes/*/review/ || echo "未被忽略，正常"
```

有输出说明被 `.gitignore` 排除了，需要移除对应规则 —— 否则签字凭证只存在于本地，等同于没有。

</details>

---

## ⚙️ 门禁的真实强制力（重要）

**门禁是流程纪律工具，不是安全边界。** 它拦得住「忘了」，拦不住「铁了心要绕」。

### 三道防线

| 防线 | 覆盖范围 | 拦不住什么 |
|------|---------|-----------|
| ① `skills/openspec-technical-review/hooks/check-review-approval.sh`（PreToolUse/Bash） | Bash 执行 `openspec apply` / `openspec apply` | **`/opsx:apply` 斜杠命令与 skill 调用** —— 它们不产生 Bash 命令，PreToolUse(Bash) 永不触发 |
| ② apply skill / command 的前置校验 | `/opsx:apply` 与 `openspec-apply-change` 两条路径 | 提示词级约束，可能被用户明确指令覆盖 |
| ③ 人工签字 + PR review | 最终把关 | 签字人不看就签 |

**始终存在的绕过路径**：直接让 Agent 用 Edit/Write 改代码，完全不经过任何 apply 入口 —— 三道防线全部看不到。

**所以**：别把门禁当成「代码不可能未经评审进主干」的保证。**真正的兜底仍然是 PR review 与 CI。** 门禁的价值在于让正常路径上「评审」成为默认动作而非可选动作。

**产物检查的强制力与第②道相同**：STE 检查与变更模型检查只在 propose / update / apply / verify 四个卡点由 skill 或 command 调用，属于提示词级约束。`/opsx:ff` 与 propose 同属卡点①；`/opsx:explore` 生成或修改产物时不运行，产物问题要到下一个卡点才被拦下。对话回复的 STE 阻断只有 Claude Code 能做，需单独注册 Stop hook（见下方部署说明）。

---

<details>
<summary>🔧 门禁启用与部署（点击展开）</summary>

### hook 必须注册后才生效

未注册时第一道防线为零 —— 这是最常见的「以为有门禁其实没有」的原因。

> hook 注册是 **Claude Code 特有机制**（`~/.claude/settings.json`），下面的注册步骤仅适用于 Claude Code。其他 agent（Codex / opencode / Cursor / Gemini）没有等价的 PreToolUse 拦截，第一道防线天然为零，只剩第②③道 —— 这些环境下更要靠 apply skill 的前置校验与人工签字。

#### 先确认要注册哪个路径

skills 根目录随 agent 而不同，且其中的同名目录很可能是符号链接，指向别处的独立副本。**那些副本未必包含本仓的门禁修复** —— 指过去等于启用了一个看似生效、实则放行的旧版 hook。

先查清楚（把路径换成你实际的 skills 根目录）：

```bash
ls -ld ~/.claude/skills/openspec-technical-review
```

若输出以 `l` 开头（符号链接）且箭头指向非本仓路径，**改为直接指向本仓源文件**，或先把本仓内容同步过去。

用下面这条命令得到确切路径（在本仓根目录执行）：

```bash
realpath skills/openspec-technical-review/hooks/check-review-approval.sh
```

#### 在 settings.json 中注册

在 `~/.claude/settings.json` 中注册（把 `<上一步的输出>` 替换为实际绝对路径，此处不能用 `~` 以外的相对路径）：

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "command": "bash <上一步的输出>"
          }
        ]
      }
    ]
  }
}
```

#### 注册后必须验证内容版本

只看「有没有 hooks 字段」不够 —— 注册路径可能指向不含本仓修复的旧副本。不要靠 grep 某句提示文案判断版本（文案会改），直接与本仓源文件逐字节比对（在本仓根目录执行）：

```bash
HOOK="$(jq -r '.hooks.PreToolUse[0].hooks[0].command' ~/.claude/settings.json | sed 's/^bash //')"
cmp "$HOOK" skills/openspec-technical-review/hooks/check-review-approval.sh && echo 一致
```

输出「一致」才是本仓当前版本；输出差异说明指向了旧副本，必须改路径或先同步。

#### 行为验证

造一个签字行仍为空白占位的变更，hook 应拦截（沿用上一步的 `$HOOK`）：

```bash
T="$(mktemp -d)" && mkdir -p "$T/openspec/changes/demo"
printf 'Technical Review Approved: __________\n' > "$T/openspec/changes/demo/review-summary.md"
printf '{"tool_input":{"command":"openspec apply demo"}}' | CLAUDE_PROJECT_DIR="$T" bash "$HOOK" | grep -c '"deny"'
rm -rf "$T"
```

输出 `1` 表示拦截生效；输出 `0` 说明 hook 没有按预期工作。缺 `review-summary.md` 的变更**按设计放行**（该变更未启用门禁，见 `apply-gate-check.md`「何时执行」），不要拿它做行为验证。本段命令由 `scripts/test-approval-hook.mjs` 实际执行，改动时测试会同步校验。

#### 依赖检查

hook 依赖 `jq`，缺失时脚本会失败。确认已安装：

```bash
jq --version
```

#### STE 回复检查 hook（可选）

与评审门禁 hook 无关，用于在对话回复出现 CONTEXT.md 禁用别名时让 Claude 改写。安装 skill 不会自动注册。

- 注册位置：`~/.claude/settings.json`（全局）或项目 `.claude/settings.json`；事件为 `Stop`，命令为 `node <STE_DIR>/scripts/ste-lint.mjs reply-hook`
- 生效条件：hook 读取 `$CLAUDE_PROJECT_DIR/CONTEXT.md`，项目没有 CONTEXT.md 时直接放行
- 注册格式与回退方法的唯一事实源：`skills/openspec-ste/SKILL.md`「对话回复检查」

</details>

---

## 🔄 重走门禁（迭代回路操作手册）

**定稿前后采用不同规则**。是否重走与如何留痕，见 [门禁规则第 2、3、5 节](../skills/openspec-technical-review/shared/gate-policy.md#2-什么时候重走门禁)。

- [第 5 节「定稿与签字后修改」](../skills/openspec-technical-review/shared/gate-policy.md#5-定稿与签字后修改)：处理开放 finding，登记规划修改。apply 按[前置门禁规则](../skills/openspec-technical-review/shared/apply-gate-check.md)核对签字及规划输入版本，再由 `admit` 复核条件和原快照；仅更新任务进度不需要重新签字。
- [第 6 节「收敛检查」](../skills/openspec-technical-review/shared/gate-policy.md#6-收敛检查)：第 3 轮起冻结方案，只展示收窄范围、移到后续变更与 risk accepted 三个选项，由用户选择。

**判断口诀**：宁可多跑一个维度，不可漏跑被牵连的维度。

完整的场景判定表与**牵连关系速查表**（改了表结构要连带重跑哪些维度等）见 `skills/openspec-technical-review/shared/gate-policy.md` 第 2、3 节 —— 那是唯一事实源，本文不复制。

### 操作命令

```bash
/opsx:review <change>                          # 全量重走
/opsx:review <change> --roles security         # 增量重走，其余纳入维度沿用上轮 review/<role>.md
```

**裁决始终对全部纳入维度求值**：沿用维度若仍有未闭环 Blocker，门禁仍 `BLOCKED`。

---

# ═══════════════════════════════════════════
# 第四部分：项目衔接
# ═══════════════════════════════════════════

## 🤝 与项目既有约定的衔接

- 沟通/注释中文、禁止魔法值、异常打印堆栈（见 `AGENTS.md`）在各阶段 Agent 提示词中作为约束继承。
- SQL 变更规范（init 建表 / test update.sql / 禁改 upgrade）在数据库评审与 `apply` 阶段强制。
- Subagent 准则（见 `AGENTS.md`）：评审子 agent 只报告 findings 不改代码；主 agent 负责汇总、集成与最终验证。

---

**最后更新**：2026-10-12  
**文档版本**：v2.2（v2.1 基础上同步双轴独立评审、切片新鲜证据、STE 检查、变更模型与讲解视频）  
**维护者**：[AI Skills 开发团队]

---

## 📚 扩展阅读

- **快速上手指南**：[quickstart-guide.md](quickstart-guide.md)（新手必读）
- **文档导航页**：[README.md](README.md)（三个场景入口）
