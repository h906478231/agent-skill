# 质量保障体系总览
## 检查点的事实源（本文件不复制条目）

| 阶段 | 检查点事实源 |
|------|------------|
| Phase 1 第一性原理 | `first-principles.md`（同目录） |
| Phase 2 候选方案交叉验证 | `cross-validation.md`（同目录） |
| Phase 2 测试 Seam 决策 | `seam-decisions.md`（同目录） |
| Phase 3 门禁分级与裁决 | `../../openspec-technical-review/shared/gate-levels.md`、`gate-policy.md` |
| Phase 6 验证与人工核对清单 | `../../openspec-technical-review/shared/phase6-verification.md` |

**不通过时的处理**：Phase 1 未通过 → 继续澄清需求；Phase 2 未通过 → 补充候选方案或完善对比矩阵；Phase 3 `BLOCKED` → 回改 `design.md` 闭环 Blocker 后重走门禁；Phase 6 有 CRITICAL → 修复后重跑验证，若改了设计需重走对应维度门禁。
## 评审维度覆盖边界

先按 `first-principles.md` 核对规则与业务不变量。专项清单不能替代用户对业务预期的决定，也不要求把局部缺陷扩大到其他流程。

在 `design.md` 中补充直接相关的约束，或由架构维度兼顾：

| 缺口 | 应当回答的问题 | 当前归属 |
|------|--------------|---------|
| **可观测性** | 关键路径有无日志埋点？监控指标是什么？告警阈值？出问题怎么定位？ | 已并入 architecture 清单 |
| **兼容性与回滚** | 灰度怎么放？有无开关？数据能否回滚？老客户端/存量数据兼容吗？ | 已并入 architecture 清单 |
| **可测试性** | 这个设计怎么写单测？外部依赖能否 mock？有无需要造的测试数据？ | **Phase 6 人工核对清单已补充** |
| **运维成本** | 新增了哪些需要人工干预的场景？有无对账/重跑工具？ | **Phase 6 人工核对清单已补充** |

**签字人应当把 Phase 6 的「设计阶段可测试性」与「运维成本」两项作为签字前的自查清单手动过一遍。**
