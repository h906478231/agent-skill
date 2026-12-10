---
name: openspec-change-overview
description: 为一个 OpenSpec 变更生成单页总览 overview.md，把分散在 proposal/design/specs/tasks/review 中的信息汇成文档地图、端到端运行流程、字段变更台账、规则条件可追溯矩阵与未决问题。用于回答「规则条件有没有遗漏」「整体运行流程与过程中的字段怎么变」两类问题；按需入口：L2/L3 或字段与规则条件较多的变更推荐在 design 定稿后、门禁出结论后刷新（verify 直接核对 review-summary.md 的条件，不要求刷新总览），L0/L1 不要求（分级行只需一行，不必为它生成总览）。由一个子 agent 整体生成，主会话只接收结论。
---

# OpenSpec 变更总览（Change Overview）
## 解决什么问题

从规划、任务和评审派生一页总览，汇总运行流程、字段和缺少落点的条件。

## 铁律

- **overview.md 是派生视图，不是事实源**。事实源永远是 `proposal.md` / `design.md` / `specs/*/spec.md` / `tasks.md` / `review-summary.md`。
- **整体重新生成，禁止手改**。发现内容不对，改事实源再重跑本命令。手改会造成两处不一致，且下次重跑被覆盖。`overview.html` 与第 2 块标记之间的 Mermaid 同样只由脚本生成。
- 生成的文件头必须带这段声明：

  ```markdown
  > 本文件由 `/opsx:overview` 生成，**请勿手动编辑**。
  > 事实源：proposal.md / design.md / specs/*/spec.md / tasks.md / review-summary.md。
  > 内容有误请改事实源后重新运行 `/opsx:overview <change>`。
  > 最近生成：<日期> ｜ 依据轮次：<如 R2>
  > 分级：<L0 豁免 / L1 / L2 / L3，或方案类型 MVP> ｜ 判定人：<人或 agent> ｜ 日期：<YYYY-MM-DD> ｜ 依据：<命中信号或豁免理由>
  ```

- **分级行是长期记录，重跑必须保留**。该行由分级判定产生（规则见 `../openspec-technical-review/shared/gate-levels.md`），不是从事实源推导的内容：重跑时从原 `overview.md` 原样搬过来；原文件没有该行且变更未做分级判定时，写 `> 分级：未判定 ｜ 判定人：— ｜ 日期：— ｜ 依据：—`，不要凭空补一个等级。分级行沿用 `gate-levels.md` 规定的写法（等级或方案类型 + 命中信号 + 判定人 + 日期），已按其中一种写法写过的原样保留，不要求改写。
- **只为记录分级结论（L0 豁免 / MVP 判定）而存在的 `overview.md` 只需文件头与分级行**，不必跑下面五块生成，由 `/opsx:propose`、`/opsx:ff` 或 `/opsx:review` 写入（`../openspec-technical-review/shared/gate-levels.md`「分级决策责任」）；这类文件在变更后续走完本命令时，按上一条保留分级行。
- **不臆造**。事实源没写的内容标 `未定义`，不要用常识补全 —— 标出来正是为了暴露缺口。
- **回归结论只写本次引入的失败**。引用切片证据或完整套件结果时，写成「完整回归：PASS_WITH_BASELINE（本次引入的失败：0）」或「完整回归：FAIL（本次引入：<测试名>，修复任务 <编号>）」。**禁止列出基线失败的测试名或数量**（规则见 `../openspec-apply-change/shared/slice-evidence.md`「结果取值」）。
## 前置（主会话）

1. 解析变更名（参数 / 上下文推断 / `openspec list --json` 让用户选）。
2. `openspec status --change "<name>" --json` 取 `changeRoot`。
3. 只为记录分级结论而写的 `overview.md`（见「铁律」）由主会话直接写，不启动子 agent。
## 执行方式：一个子 agent 生成

把变更根、角色规则和旧分级行交给同一个子 agent。读取所有已有事实源，只写 `overview.md` 与需要的 `overview.html`；缺 design 时提示未定稿。子 agent 只返回结果、条件数和未落地项、无来源任务、未决问题与变更模型阻断项。主会话复核分级行和显示统计，存在变更模型时复核 HTML 和 check 命令。环境不支持子 agent 时主会话执行并说明。
## 产出结构

子 agent 写入 `<changeRoot>/overview.md`，固定五块。`design.md` 缺失时第 2、3 块多处标 `未定义`。
### 1. 文档地图

一行一个 artifact：

| 文档 | 回答什么问题 | 路径 | 状态 | 是否最新 |
|------|------------|------|------|---------|

- 状态：`已定稿` / `草稿` / `缺失`。
- 是否最新：与 `design.md` 的最后修改时间比较，早于它的标 `可能滞后`。
### 2. 端到端运行流程

先判断 `design.md` 是否有变更模型（`change-model` 代码块，格式见 [shared/change-model.md](shared/change-model.md)）。下文 `<CM>` = `scripts/change-model.mjs`（相对本 SKILL.md）。

**有变更模型时**：图由脚本确定性生成，不手画。

1. 运行 `node <CM> render <changeRoot>`，写入 `<changeRoot>/overview.html`（变更前 / 对比 / 变更后三个视图共用并集布局，可点击查看触发条件、guard、旧值与 Scenario）。
   - 退出码 `1`：变更模型存在阻断项。**停止**，逐项列出 `blocking`（`design.md:行号`、规则、`text`、`detail`），不写 overview.md；建议 `/opsx:update` 修正后重跑。
   - 退出码 `2`：原样报告错误并停止，不得当作通过。
2. 运行 `node <CM> mermaid <changeRoot>`，把输出**原样**插入第 2 块的固定标记之间，一个字符都不改；标记之后附 `overview.html` 链接：

   ```markdown
   <!-- change-model:begin -->
   <mermaid 子命令的输出>
   <!-- change-model:end -->

   交互式对比视图：[overview.html](overview.html)
   ```

3. 图下方用列表补充下面四项标注中图里没有的内容（变更模型只描述状态、迁移与步骤）。

**没有变更模型时**：保持现有行为，用 ASCII 画出这次变更后的实际执行路径（时序图或状态机，取更贴切的一种），不运行 `render`，不创建 `overview.html`。

两种情况都必须标注：

- 每一步的**输入与输出**；
- **同步 / 异步边界**（哪一步之后调用方就返回了）；
- **失败分支**（超时、校验不过、下游异常各走哪条路）；
- **重试与幂等点**（哪一步重复执行是安全的）。

design 里没写失败分支的，画成 `?` 并在第 5 块记为未决问题 —— 这是评审最常漏的地方。
### 3. 字段变更台账

按字段列来源、当前类型与约束、转换步骤、写入/读取位置和旧数据兼容。
### 4. 规则条件可追溯矩阵

为每条需求、设计约束、Scenario 和评审条件记录来源、判断表达式、实现任务和证据。无落点标未落地，写出条数。检查无来源的任务。
### 5. 未决问题与假设

记录事实待查、用户待决定事项和候选选项。
## 刷新时机

本命令是**按需入口**：L2/L3 或字段与规则条件较多的变更，推荐在下列时机各刷新一次；L0/L1 与未生成 `overview.md` 的变更不要求。Verify 不刷新总览，直接核对 `review-summary.md` 的条件清单（见 `../openspec-technical-review/shared/phase6-verification.md`）。

| 时机 | 目的 |
|------|------|
| `design.md` 定稿后首次生成 | 让评审者进门禁前先看懂全貌 |
| 门禁产出 `review-summary.md` 后 | 把「有条件通过」的条件并入第 4 块矩阵 |

每次都整体重新生成。文件头的「依据轮次」要更新为当前门禁轮次。有变更模型时同时重新运行 `render` 与 `mermaid`：`design.md` 改了而 `overview.html` 没重跑，两者就会不一致。
## 目录与第三方许可证

实现与打包文件位于本 skill 的 `scripts/`、`assets/` 与 `vendor/`。Dagre 衍生文件保留原许可。

## 与其他环节的关系

- 上游：`/opsx:explore`、`/opsx:propose` 产出事实源。
- 下游：`/opsx:review` 评审者用它对齐；`/opsx:verify` 不读取总览，直接核对 `review-summary.md` 的条件（`../openspec-technical-review/shared/phase6-verification.md`），存在完整版总览时在报告「评审条件」小节写出它的「最近生成」日期与「依据轮次」。
- 下游：讲解视频读取 `node <CM> layout <changeRoot>` 输出的布局 JSON，与 `overview.html` 画面一致。
- 产物（`overview.md`，有变更模型时还有 `overview.html`）随 `openspec archive` 归档到 `changes/archive/<name>/`。本 skill 不执行 `git add` 或 `git commit`。项目 `.gitignore` 忽略 `openspec/` 时，不得用 `git add -f` 加入产物。是否提交由用户决定。
