# OpenSpec 工作流文档导航

> **🎯 你想做什么？选择对应的入口**

---

## 🧭 先看这个：主流程与副流程

**主流程（每次变更都跑）**

```text
explore → propose（含 tasks） → 分级判定 → （纳入范围时）review + 人工签字 → apply → quality → verify → archive
```

**副流程（按需触发，不进默认路径）**

| 副流程 | 什么时候用 |
|--------|-----------|
| `/opsx:grill` | 存在未决决策，需要分轮访谈消除假设（L2/L3 检查决策充分性，有共识只问未决项） |
| `/opsx:overview` | 字段或规则条件较多的变更（L2/L3）需要一页看懂流程与条件矩阵 |
| `/opsx:explain` | 看不明白某个 Blocker，需要展开业务场景 |
| `/opsx:video` | 需要向他人讲解含变更模型的变更 |
| `/opsx:recap` | 回看已归档的变更做了什么、没做什么；为旧的归档变更补生成完成清单（archive 归档后自动生成） |
| `/opsx:progress` | 会话开始或接续变更前，查看每个活跃变更走到哪个阶段、卡在哪里、下一步运行哪个命令，并只读展示归档后遗留问题摘要 |
| `/opsx:backlog` | 归档后遗留问题清单：查询、历史预览导入（`/opsx:backlog import`）、五种处理方式、独立修复关联、失败恢复与人工解锁 |
| 讨论回流（skill `openspec-discussion-sync`，无独立命令） | grill 派查证子 agent 后，把结论按五段契约回流并落盘；explore 不派子 agent |

拿不准该用 `/opsx:explore` 还是 `/opsx:grill`？见 [工作流选择指南](../docs/openspec-workflow-guide.md)。

想一页看完各阶段的分支与回路，并区分已生效和待实现的规则？见 [OpenSpec 工作流速览](OpenSpec-工作流速览.md)。

想由浅到深系统学习整个流程（7 层，带图例与自测题）？见 [OpenSpec 工作流学习路径](OpenSpec-学习路径.md)。

**按等级选路径**

| 等级 | 典型变更 | 你要跑的 |
|------|---------|---------|
| L0 | 无业务或关键技术行为改变 | 有依据免审 |
| L1 | 局部修复，无信号或重要规则 | 有对象则评对应专项，无对象且有依据才免审 |
| L2 | 重要规则、跨模块或技术信号 | 重要规则先独立复核，技术专项按影响选择；需要签字 |
| L3 | 重大不可逆损失或分布式一致性 | 逐项判断适用性，建议第二人复核 |

拿不准就升一级。分级规则与信号清单的正式定义见 [OpenSpec-AI-研发流程.md](OpenSpec-AI-研发流程.md)「🚦 门禁适用范围分级」。

---

## 📖 我是新手，第一次使用

**直达** → [5分钟快速上手指南](quickstart-guide.md)

**内容**：
- 三句话理解核心理念
- 3个问题判断你的变更类型
- 完整示例：给用户表加字段
- 8个高频FAQ

**适合**：
- ✅ 第一次接触 OpenSpec
- ✅ 只想快速上手，不关心原理
- ✅ 遇到问题需要快速查答案

---

## 🎨 我要做方案设计（需求澄清 + 方案探索）

**直达** → [OpenSpec-AI-研发流程.md](OpenSpec-AI-研发流程.md) 第二部分「📐 Phase 1: 需求澄清」「📐 Phase 2: 方案探索」

**内容**：
- Phase 1: 需求澄清（第一性原理分析）
- Phase 2: 方案探索（候选方案交叉验证）
- Phase 3: 任务拆解（验收标准）
- 全景流程图见 [OpenSpec-AI-研发流程.md](OpenSpec-AI-研发流程.md) 的「🗺️ 全景流程」；各阶段职责与产物见同文档「📊 各阶段职责与产物」

**适合**：
- ✅ 只需要方案设计，不需要实施
- ✅ 需要深度思考和方案对比
- ✅ 通用技术方案（不限于编码项目）

**使用工具**：`/opsx:propose`（生成 proposal / design / specs / tasks）；决策未定时先用 `/opsx:grill`

---

## 🏗️ 我要完整研发流程（需求 → 评审 → 实施 → 验证 → 归档）

**直达** → [OpenSpec-AI-研发流程.md](OpenSpec-AI-研发流程.md)

**内容**：
- Phase 1-6 完整端到端流程
- 技术评审门禁（5角色并行评审）
- 分级门禁（L0/L1/L2/L3）
- 人工签字与闭环验证
- 双轴独立评审与验证
- 产物检查卡点（STE 检查、变更模型检查）

**适合**：
- ✅ 企业级项目，需要完整流程
- ✅ 需要技术评审门禁（架构/并发/性能/数据库/安全）
- ✅ 需要人工签字和责任追溯

**使用工具**：`/opsx:*` 命令（`/opsx:explore` / `/opsx:review` / `/opsx:apply` 等）

---

维护本仓工作流时，先查[业务规则基线与场景索引](business-rules/README.md)，按原输入核对差异。此步骤只适用于本仓。

## 🔧 工具速查

| 工具/命令 | 用途 | 所属流程 |
|---------|------|---------|
| `/opsx:grill` | 决策访谈（消除隐含假设、沉淀 CONTEXT.md / ADR） | 完整流程 |
| `/opsx:explore` | 需求澄清 + 方案探索 | 完整流程 |
| `/opsx:propose` | 生成 proposal / design / specs / tasks；产物写完后跑 STE 与变更模型检查 | 完整流程 |
| `/opsx:update` | 修改已有产物；写入后跑 STE 与变更模型检查 | 完整流程 |
| `/opsx:overview` | 变更总览（有变更模型时另生成 overview.html） | 按需（L2/L3 推荐） |
| `/opsx:review` | 技术评审门禁（多角色） | 完整流程 |
| `/opsx:apply` | 代码实施；开始前校验签字、STE、变更模型 | 完整流程 |
| `/opsx:quality` | 双轴独立评审（Standards + Spec Fidelity） | 完整流程 |
| `/opsx:verify` | 验证（三维校验 + 证据 + 双轴裁决 + STE / 变更模型检查） | 完整流程 |
| `/opsx:archive` | 归档 | 完整流程 |
| `/opsx:explain` | 解析单个 finding | 按需 |
| `/opsx:video` | 讲解视频（人工签署分镜后渲染） | 按需 |
| `/opsx:recap` | 完成清单：补生成单个变更的 `recap.md`，不带参数时打印跨变更总表 | 按需 |
| `/opsx:progress` | 进度视图：活跃变更的阶段、卡点、下一步命令与只读遗留问题摘要 | 按需 |
| `/opsx:backlog` | 遗留问题清单：历史确认导入、查询筛选、五种处理、发起独立修复与缺失恢复 | 按需 |

---

## 📚 进阶阅读

### 两个阶段的衔接

**推荐组合使用**：
1. 先用 `/opsx:grill` + `/opsx:explore` 澄清决策与关键未知
2. 再用 `/opsx:propose` 生成 proposal.md + design.md + specs + tasks.md
3. 然后走门禁与交付：`/opsx:review` → `/opsx:apply` → `/opsx:quality` → `/opsx:verify` → `/opsx:archive`

详见：[OpenSpec-AI-研发流程.md](OpenSpec-AI-研发流程.md)

新业务项目接入 OpenSpec 工作流时，可直接复用 [业务项目 AGENTS.md 模板](AGENTS.template.md)。

---

## 💬 团队分享

如果要在团队内推广，可以参考：[团队分享会演讲稿](演讲-从一问一答到工程化工作流.md)

---

## ❓ 仍然不知道从哪开始？

**问自己这个问题**：

```
我现在要做的事情是？
  │
  ├─ 有依据、无审查对象的 L0/L1 → 明确免审
  ├─ 重要规则 → 先独立业务复核，再执行适用专项
  ├─ 仅有技术风险 → 只派所需专项
  ├─ L3 → 逐项核对适用性，建议第二人复核
  ├─ MVP 和完整方案的编码前判定相同；MVP 实现后仍须双轴评审
  │
  └─ 只想先想清楚方案，暂不实施
     └─ /opsx:propose（产出 proposal / design / specs / tasks）
```

**还是不确定？** 先看 [5分钟快速上手指南](quickstart-guide.md)，看完自然就知道了。
