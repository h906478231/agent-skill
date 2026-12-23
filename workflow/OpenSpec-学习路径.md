# OpenSpec 工作流学习路径（由浅到深）

> 本文是学习路线图：按 7 层由浅到深讲解当前 OpenSpec 工作流的业务流程，每层写目标、图、要点、要读的文件与自测题。
>
> 规则以各 skill 的事实源文件为准（每层「读什么」列出）。本文与事实源不一致时，以事实源为准。
>
> 核对基线：`dev-2.0.0` 的 `6b642ce`，核对日期 2026-12-23。

---

## 图例

| 符号 | 含义 |
|---|---|
| `──▶` | 流程方向 |
| `◆` | 产物检查卡点：先跑 STE 检查，再跑变更模型检查 |
| `【人】` | 只能由用户完成的动作：签字、确认档位、写变更终点 |
| `（按需）` | 不进默认路径，触发条件命中时才运行 |
| `⟲` | 回路：修正后重跑 |
| `✗` | 阻断：条件不满足时停止或拒绝 |

## 学习地图

```text
深 ▲
   │  第 7 层  V2 统一入口、遗留问题清单与基线    → 用好 opsx 与 backlog  约 30 分钟
   │  第 6 层  运行机制：进度规则、暂缓恢复与脚本 → 能排查卡点           约 45 分钟
   │  第 5 层  实现 → 质量评审 → 验证 → 归档     → 能处理实现后修改     约 1.5 小时
   │  第 4 层  技术评审：裁决、收敛、签字后修改  → 能处理 BLOCKED       约 1.5 小时
   │  第 3 层  质量护栏：分析方法、卡点、签字    → 知道哪一步会被拦下   约 45 分钟
   │  第 2 层  分级：业务复核、升级信号与 L0–L3   → 能判断流程要走多重   约 30 分钟
   │  第 1 层  主干：命令与产物                  → 能走通一个变更       约 30 分钟
浅 │
```

阅读建议：

1. 第 1–3 层一次读完，再用附录 C 的入门示例对照一遍。
2. 第 4、5 层在第一次遇到 `BLOCKED` 或实现后修改时细读。
3. 第 6 层在要排查卡点或暂缓/恢复变更时读。
4. 第 7 层在了解 `opsx` 统一入口、归档后遗留问题清单（`/opsx:backlog`）与 V1 历史演进时读。

---

## 第 1 层：主干——命令与产物

**目标**：说出每个命令做什么、读哪些文件、写哪些文件。

### 1.1 主干流程

```text
（按需）/opsx:grill ──── 有未决的业务决策时：分轮访谈，写 CONTEXT.md、docs/adr/、discussion-log.md
（按需）/opsx:research ─ 决策前要先查清事实时：只读子 agent 取证，写 research.md
        │
        ▼
/opsx:explore ───────── 与用户讨论需求和方案（在主会话中进行，不写代码）
        │
        ▼
/opsx:propose（或 /opsx:ff）──▶ proposal.md、design.md、specs/、tasks.md      ◆ 卡点①
        │
        ▼
     分级判定 ──┬── 有依据免审（L0 或无审查对象的 L1）──────────────┐
                │                                                     │
                └── 需要评审（有对象的 L1、L2、L3；MVP 与完整方案同判）│
                        ▼                                             │
                /opsx:review ──▶ review/<维度>.md、review-summary.md   │
                        ▼                                             │
                【人】终端运行 opsx approve（旧变更手写签字行）         │
                        ▼                                             │
/opsx:apply ◀─────────────────────────────────────────────────────────┘
   ◆ 卡点③ ──▶ 代码、evidence/slice-<id>.md、勾选 tasks.md
        ▼
/opsx:quality ──▶ review/standards.md、review/spec-fidelity.md、review/code-review-summary.md
        ▼
/opsx:verify  ◆ 卡点④ ──▶ verification.md
        ▼
/opsx:archive ──▶ 同步主规格 openspec/specs/、移入 changes/archive/、生成 recap.md、按需登记 openspec/backlog/

改规划：任何阶段要改 proposal / design / specs / tasks ──▶ /opsx:update  ◆ 卡点② ⟲
旁路：/opsx:progress、/opsx:backlog、/opsx:overview、/opsx:explain、/opsx:recap、/opsx:video（不阻断流程）
```

默认路径只有 8 步：explore → propose → 分级判定 → （纳入范围时）review + 签字 → apply → quality → verify → archive。grill、research、overview、recap、video 都是按需步骤。

### 1.2 变更目录里有什么

```text
openspec/
├── specs/<能力>/spec.md               主规格：归档时由 delta spec 同步而来
├── backlog/<归档目录名>/<维度>-<ID>.json （按需）归档后遗留问题清单（由 /opsx:backlog 管理）
└── changes/
    ├── <变更名>/
    │   ├── .opsx/state.json           受管变更的结构化状态（分级、批准、切片、评审索引）
    │   ├── proposal.md                为什么做、做什么（含第一性原理分析）
    │   ├── design.md                  怎么做（候选方案对比、测试 Seam、运行假设）
    │   ├── specs/<能力>/spec.md       delta spec：本变更新增或修改的需求与场景
    │   ├── tasks.md                   垂直切片任务；末尾可能有「变更终点」「实现后修改登记」
    │   ├── overview.md                开头的分级行；总览正文按需生成
    │   ├── research.md                （按需）事实预调研
    │   ├── discussion-log.md          （按需）grill 共识与查证回流
    │   ├── review/                    技术评审各维度报告、质量评审报告
    │   ├── review-summary.md          技术评审汇总、裁决行、签字行（启用技术评审时才有）
    │   ├── evidence/slice-<id>.md     切片证据
    │   ├── verification.md            verify 报告
    │   └── deployment.md              （按需）验收部署文档：归档后才执行的工作
    └── archive/YYYY-MM-DD-<变更名>/   归档后整个目录移到这里，另生成 recap.md
```

本仓库的 `.gitignore` 忽略 `/openspec`，只有主规格用 `git add -f` 提交。其他项目按各自的约定处理。

### 1.3 每个命令读什么、写什么

| 命令 | 读取 | 写入 | 能否在新会话开始 |
|---|---|---|---|
| grill | `CONTEXT.md`、`docs/adr/`、已有的 proposal 与 design | `CONTEXT.md`、`docs/adr/`、`discussion-log.md` | 能 |
| research | 主题或云舟任务、已有的 `research.md` | `research.md` | 能 |
| explore | 对话；有变更时读产物与 `research.md` | 用户要求时才写产物 | 否：讨论在主会话中进行 |
| propose / ff | 需求、`discussion-log.md`、`research.md` | 四份规划产物；不评审时写 `overview.md` 分级行 | 能 |
| update | 修改依据与全部产物 | 四份规划产物 | 通常在讨论的会话中执行 |
| review | `proposal.md`、`design.md` | `review/`、`review-summary.md` | 能 |
| apply | 四份规划产物、`review-summary.md` | 代码、`evidence/`、`tasks.md` 勾选 | 能 |
| quality | 固定基线 diff、产物、`evidence/` | `review/` 下三份报告（配置 Sonar 时四份） | 推荐新会话 |
| verify | 产物、门禁脚本输出、`review-summary.md` | `verification.md` | 推荐新会话 |
| archive | `verification.md`、门禁脚本输出 | 主规格、归档目录、`recap.md`、按需登记 `openspec/backlog/` | 能 |

完整表格见 `skills/openspec-technical-review/shared/phases.md`「各阶段的输入与新会话」。

### 读什么

- [OpenSpec-工作流速览.md](OpenSpec-工作流速览.md)：一页总图。
- [quickstart-guide.md](quickstart-guide.md)：「给用户表加昵称字段」完整示例。
- [OpenSpec-AI-研发流程.md](OpenSpec-AI-研发流程.md)「🗺️ 全景流程」「📊 各阶段职责与产物」「命令-Skill 对照表」。

### 自测

<details>
<summary>1. explore 会写文件吗？</summary>

不主动写，也不写代码。用户要求时才把讨论结果写入 proposal、design 等产物。
</details>

<details>
<summary>2. 规划写好后发现 design 要改，应该怎么做？</summary>

运行 `/opsx:update`。它修改产物、保持各产物一致，并在卡点②重跑检查。不要直接改代码绕过规划。
</details>

<details>
<summary>3. 哪个命令会把变更的需求写入主规格？</summary>

`/opsx:archive`。它把 delta spec 同步到 `openspec/specs/`，再把变更目录移入 `changes/archive/`。
</details>

---

## 第 2 层：分级——决定流程走多重

**目标**：拿到一个需求，能判断它是否触发重要业务规则复核或技术升级信号、落在哪个 L 等级，以及编码前和实现后各要跑什么评审。

> 完整分级表、业务规则触发条件与六类升级信号映射以唯一事实源 `skills/openspec-technical-review/shared/gate-levels.md` 为准，本层只讲判断顺序与容易混淆的点，不复制规则正文。

### 2.1 判断顺序：先查规则与信号，再定 L0–L3

只检查本次新增或修改的行为。背景说明或未修改的系统描述不算命中；拿不准先查事实，仍有风险时纳入。多个条件取最高等级。

```text
1. 查重要业务规则（权益、资格、数据归属、关键状态、重要规则组合）
   └─ 命中 ──▶ 至少 L2，必须先由未参与设计的 business 角色独立复核，再派适用技术专项

2. 查六类技术升级信号（异步/并发/状态机、批量 ≥ 1 万、建表/唯一索引/改字段类型、
   对外接口/上传内容、租户/权限/敏感数据、跨模块依赖/新建模块）
   └─ 命中 ──▶ 至少 L2，信号映射的维度并集是下限，禁止跳过命中项

3. 按整体影响定统一分级（详细判据见 gate-levels.md）：
   - L0：无业务或关键技术行为变化、无审查对象 ──▶ 有依据免审
   - L1：局部变更、无重要规则与升级信号 ────────▶ 有审查对象派对应专项；能证明范围/保留行为/验证且无对象才免审
   - L2：重要业务规则、技术信号、新流程或跨模块 ─▶ 至少一个角色，须签字
   - L3：多模块分布式一致性、核心表、全栈重大改造或不可逆重大损失 ─▶ 逐项核对适用性，须签字，建议第二人复核
```

### 2.2 编码前评审 vs 实现后双轴评审

- **MVP 与完整方案在编码前同判**：推荐方案决定范围，但**不从候选名（MVP）、工时或缺少信号直接推断免审**。无论 MVP 还是完整方案，只要命中重要业务规则、升级信号或存在审查对象，编码前都按 L 等级走评审与签字。
- **实现后双轴评审另判**：MVP、L2、L3 **必需**；L0、L1 **推荐**（未生成不阻断归档，但一旦生成双轴报告，门禁会检查其裁决与新鲜度）。

### 2.3 容易错的三点

1. **免审不能创建 `review-summary.md`**。这个文件存在就表示启用了技术评审，门禁会要求裁决与批准。免审依据通过 `opsx check-plan <变更名> --pre-review` 写入 `overview.md` 开头分级行（受管变更同步写入 `.opsx/state.json`）。
2. **分级结论必须绑定规划摘要**：`overview.md` 开头写唯一分级行（等级、方案、编码前是否免审、业务复核、专项、信号、判定人、日期、依据、规划 SHA-256）。只写这一行时不必生成总览正文；修改规划后须重跑 `opsx check-plan` 核对或重判。
3. **修复型变更不继承父变更的等级**：按本次实际修改涉及的影响与信号重新判定，不自动沿用已归档父变更的 L3。

### 读什么

- `skills/openspec-technical-review/shared/gate-levels.md`（分级、重要业务规则与升级信号的唯一事实源）。
- `skills/openspec-technical-review/shared/mvp-review-standard.md`（MVP 评审标准）。
- [OpenSpec-AI-研发流程.md](OpenSpec-AI-研发流程.md)「🚦 门禁适用范围分级」「⏱️ 门禁耗时与成本预期」。

### 自测

<details>
<summary>1. 给订单表的 order_no 字段加唯一索引。几级？</summary>

命中「对既有表加唯一索引」信号，映射 `database`，至少 L2（不论完整方案还是 MVP），且须人工签字。若同时涉及其他审查对象，再补选对应专项。
</details>

<details>
<summary>2. 只改了日志文案，变更已在 OpenSpec 中。要做什么？</summary>

L0。通过 `opsx check-plan <变更名> --pre-review` 在 `overview.md` 开头写明分级与免审依据，不创建 `review-summary.md`，直接 apply。
</details>

<details>
<summary>3. 为什么 MVP 方案在编码前不能凭「它是 MVP」就自动免审，实现后又必须做双轴评审？</summary>

按 `gate-levels.md`，MVP 与完整方案在编码前同判，避免高风险或涉及重要业务规则的最小方案漏审；而实现后双轴评审对 MVP、L2、L3 都是必需的，用来在代码层核对工程质量与实现忠实度。
</details>

---

## 第 3 层：质量护栏——在哪一步会被拦下

**目标**：知道每份规划产物必须含哪些区块，四个卡点和签字门禁在哪里拦截，以及门禁拦不住什么。

### 3.1 一条主线：第一性原理 + 三次交叉验证

```text
 explore（Phase 1）     explore（Phase 2）      review（Phase 3–4）     verify（Phase 6）
       │                      │                       │                      │
  第一性原理分析          交叉验证 I              交叉验证 II            交叉验证 III
  方向对不对？            方案选得对不对？        方案有没有漏洞？        实现与设计一致吗？
  表面需求 vs 底层问题    MVP + 候选方案          多个维度并行评审        Completeness
  基本约束                四维对比：成本、性能、   同一方案，互相印证      Correctness
  必要性验证              复杂度、风险                                    Coherence
       │                      │                       │                      │
       ▼                      ▼                       ▼                      ▼
  proposal.md             design.md               review-summary.md      verification.md
```

核心原则：**需求未明确，不分析性能；方案未确定，不开始编码。**

### 3.2 规划产物的必含区块

| 区块 | 写在哪 | 什么时候必写 | 作用 |
|---|---|---|---|
| 第一性原理分析 | proposal.md | 全部 | 区分表面需求与底层问题；列出约束；回答「不做会怎样」 |
| MVP 锁 | proposal.md | 用户确认最小方案时 | 写确认人原话、文件数或行数上限、统计起点、保留行为；超出时单独询问 |
| 候选方案交叉验证矩阵 | design.md | L2/L3 至少 2 个方案；L0/L1 可单一方案加不选其他方案的理由 | MVP 方案必须是第一个候选项 |
| 测试 Seam 决策 | design.md | L2/L3 | 从哪些公共边界验证行为；每个验收行为挂哪个 Seam、属于哪种测试分类 |
| 运行假设 | design.md | L2/L3（不论 MVP 或完整方案） | 用户、威胁模型、规模上限三行，是评审判断 finding 是否成立的边界（第 4 层细讲） |
| 可视化判定 | design.md | 状态或流程变动命中时必写 | 命中时同时写「可视化判定」小节与 `change-model` 代码块；两者都未命中且都省略时直接通过 |

### 3.3 tasks.md 的拆分规则

```text
禁止按技术层拆分（先写全部 DAO，再写全部 Service）。
按垂直切片拆分：每个切片是一个端到端可演示的行为。

Slice 01：用户可以创建订单 ──┐
                            ├──▶ Slice 03：用户可以取消已支付订单（Blocked by: 01, 02）
Slice 02：用户可以支付订单 ──┘
   ↑ 01 与 02 没有阻塞边，同在 frontier 上，可以并行

发布前四问（用户确认后 tasks.md 才算定稿）：
  1. 粒度是否合适    2. 阻塞边是否真实    3. 是否需要合并或再拆    4. 有没有排除清单中的内容
```

排除清单（E1–E9）列出不写成勾选项的内容。例如只改规划产物的评审条件不写成任务，对应到 `<文件>:<行号>`（E3）。

### 3.4 四个产物检查卡点

| 卡点 | 命令 | 检查内容 | 被拦下后 |
|---|---|---|---|
| ◆① | `/opsx:propose`、`/opsx:ff` | STE 检查 → 变更模型检查 | 修正产物后重跑 |
| ◆② | `/opsx:update` | 同上 | 修正产物后重跑 |
| ◆③ | `/opsx:apply` | 签字与规划输入版本校验 → STE 检查 → 变更模型检查 | 停止，不开始实现 |
| ◆④ | `/opsx:verify` | STE 检查、变更模型检查 | 阻断项记为 CRITICAL |

- **STE 检查**（`ste-lint.mjs`）：默认只阻断 `CONTEXT.md` 的禁用别名（C-R1.11）；非受控通用词（C-R1.1）与模糊词（C-R4.1）默认告警，项目可在 `openspec/ste.yaml` 分别设为阻断。
- **变更模型检查**（`change-model.mjs check`）：核对 design 的「可视化判定」小节与 `change-model` 代码块，共 6 项阻断检查；两者同时缺失时直接通过。
- 对话回复的 STE 阻断只有 Claude Code 能做，靠 Stop hook。

### 3.5 签字是硬门禁

受管变更由负责人在真实终端运行 `opsx approve <变更名>` 并输入 4 位确认码完成批准，系统将批准与当前规划文件 SHA-256 绑定写入 `.opsx/state.json` 并同步 `review-summary.md`；无 `.opsx/state.json` 的存量旧变更沿用 `review-summary.md` 末尾手写签字行：

```text
Gate-Level: L2
Gate-Verdict: BLOCKED 或 READY_FOR_HUMAN_APPROVAL
Technical Review Approved: <签字人>  <日期>
```

- `READY_FOR_HUMAN_APPROVAL` 只表示可以交给人审，不表示可以 apply。
- `Gate-Verdict: BLOCKED` 时，签字行即使已签也禁止 apply。
- 签字是签署动作：只能由用户亲自完成（终端运行 `opsx approve` 或旧变更手写签字行）。聊天回复「同意」不能代替签署，agent 也不能代办。
- 脚本读取旧变更签字行时只认行首键名，取全部键名行中的最后一行。

### 3.6 门禁拦不住什么

```text
防线 ①  hook check-review-approval.sh（PreToolUse/Bash）  只拦 Bash 中的 openspec apply 命令
防线 ②  apply skill / command 的前置校验                  提示词级约束，可能被用户明确指令覆盖
防线 ③  人工签字 + PR review                              签字人不看就签时失效

始终存在的绕过路径：直接让 agent 用 Edit/Write 改代码，三道防线都看不到。
```

门禁是流程纪律工具，不是安全边界：它能拦住「忘了」，拦不住故意绕过。最后的后备仍是 PR review 与 CI。

### 读什么

- `skills/openspec-explore/shared/`：`first-principles.md`、`cross-validation.md`、`seam-decisions.md`、`mvp-lock.md`、`quality-framework.md`。
- `skills/openspec-propose/shared/task-slicing.md`。
- `skills/openspec-ste/shared/gate-check.md`、`skills/openspec-change-overview/shared/change-model.md`。
- [OpenSpec-AI-研发流程.md](OpenSpec-AI-研发流程.md)「⚙️ 门禁的真实强制力」。
- ADR-0003（禁用别名阻断）、ADR-0004（变更模型）、ADR-0005（STE 基线）。

### 自测

<details>
<summary>1. 交叉验证 I、II、III 分别验证什么？</summary>

I：候选方案之间的四维对比（方案选得对不对）。II：多个评审维度并行评审同一方案（方案有没有漏洞）。III：verify 核对实现与设计是否一致。
</details>

<details>
<summary>2. 裁决是 READY，签字也写了，但之后有人把 Gate-Verdict 改回 BLOCKED。能 apply 吗？</summary>

不能。`Gate-Verdict: BLOCKED` 时即使已签字也禁止 apply。
</details>

<details>
<summary>3. 用户在对话中说「评审我看过了，同意」，agent 可以替用户写签字行吗？</summary>

不能。签字行是签署字段，只能由用户写。agent 输出手写操作卡，告诉用户打开哪个文件、写什么、写完运行什么。
</details>

---

## 第 4 层：技术评审——裁决、收敛与签字后修改

**目标**：读懂一份 `review-summary.md`；遇到 `BLOCKED` 时知道下一步有哪几种选择、要不要重走评审；签字后改规划时知道怎样登记。

这是最难的一层。建议分三次读：4.1–4.3 讲一轮评审，4.4–4.6 讲多轮收敛，4.7–4.9 讲签字后修改与留痕。

### 4.1 一轮评审怎么跑

```text
/opsx:review
  │ 1. 前置：L2/L3 时检查 design「运行假设」三行             ✗ 缺失 → 停止，用 update 补写
  │ 2. 固定评审输入：snapshot 记录逐文件 SHA-256、任务内容 SHA-256 与基线序号
  │ 3. 分发：命中重要业务规则时先派独立 business 复核，再并行分发适用技术专项，只审分发的版本
  │      business（命中重要规则时先独立复核）
  │      architecture / concurrency / performance / database / security（按分级与信号选用）
  │         ──▶ review/<维度>.md：Findings、Finding 台账、处理记录、当轮附录、维度结论
  │ 4. 汇总与发布：核对规划未变 → 跨维度冲突检测 → 疑似误报检测 → 经 opsx review-publish 渲染裁决
  ▼
review-summary.md：业务影响地图 + 问题卡片 + 条件清单 + 裁决行 + 批准/签字区
```

各维度并行，墙钟时间接近最慢的维度：L1 约 2–4 分钟，L3 约 4–8 分钟，增量重走一个维度约 1–3 分钟。

### 4.2 一条 finding 的结构

每条 finding 必须含 10 个字段：

```text
ID ── 严重级别 ── 影响业务功能 ── 位置 ── 涉及代码模块 ── 一句话白话
   ── 触发场景 ── 不修的后果 ── 建议修复 ── 闭环状态

触发场景（Blocker、Major）以触发方式代码开头：
  [T1] 正常使用：按规格使用就会发生
  [T2] 出错：流程内 agent 写错格式、漏写或判断错
  [T3] 走捷径：流程内 agent 放宽判断、复用以前的同意或改写记录
  [T4] 外部输入：按攻击者假设判断
  不属于这四种，或涉及数量超过规模上限 → 写入「假设外观察」：不计数、不影响裁决、不问用户

不修的后果（Blocker、Major）以目标关系前缀开头：
  [目标 N]  问题出在 proposal「What Changes」第 N 条要做的事上      → 计入裁决
  [原有]    不应用本变更也会发生                                     → 不计入裁决，推荐移到后续变更
  [不命中]  要求增加目标外的能力或边缘场景的防护                     → 不计入裁决，推荐移到后续变更
```

### 4.3 裁决规则

| 条件 | 裁决 |
|---|---|
| 任一维度结论为「打回」，或有未闭环 Blocker（不含 `[不命中]`、`[原有]`） | `BLOCKED` |
| 纳入维度没有评审产物 | `BLOCKED` |
| 声称已闭环但实际未闭环 | 按未闭环 Blocker 计入，`BLOCKED` |
| 全部「通过」或「有条件通过」，无未闭环 Blocker、无待处理条件、无待完成的撤销 | `READY_FOR_HUMAN_APPROVAL` |

Blocker 与 Major 按「不修的后果」定级，不按修复难度定级。

**有条件通过的条件**：每个条件有五种状态。

| 状态 | 含义 | 「对应任务或行号」列 |
|---|---|---|
| `待处理` | 还没选处理方式，或已选修复但未写入规划 | 空 |
| `已写入` | 已用 `/opsx:update` 写入规划 | 要改代码时写任务编号；只改规划时写 `<文件>:<行号>` |
| `risk-accepted` | 接受风险 | 维度报告中的处理记录 |
| `false-positive` | 误报 | 同上 |
| `deferred` | 移到后续变更 | 同上 |

### 4.4 多轮收敛：BLOCKED 之后怎么办

```text
R1 ──▶ BLOCKED ──▶ /opsx:update 改 design ──▶ 在 design 末尾「评审意见闭环记录」逐条登记 ──▶ R2
                                              （不登记，下一轮评审 agent 会重复报同一个问题）

R2 ──▶ BLOCKED ──▶ 同上 ──▶ R3

R3 起仍为 BLOCKED：冻结方案，不再为闭环回改 design，也不启动新一轮维度评审
        只提供三个选项（都不重走评审）：
          收窄范围      把命中的需求移出本变更，写入 proposal「不做」，登记为范围收窄
          移到后续变更  写 deferred 记录与去向，不改规划
          risk accepted 具名留痕，写复查触发阈值
        从 R3 起在汇总写「收敛检查」表：每轮的纳入维度数、新增 Blocker、新增 Major、开放 Blocker

任一轮裁决首次为 READY_FOR_HUMAN_APPROVAL ──▶ 这一轮是「定稿轮」──▶ 提示【人】签字
```

收窄范围只能关闭这样的 Blocker：它的「位置」与「涉及代码模块」都已从保留的 design、specs、tasks 中移除。根源仍支撑保留的需求时，Blocker 保持 open。

**减法对比**：为闭环 Blocker 要新增持久文件、新状态、恢复状态机或跨模块机制时，先用弹窗并列显示「新增机制」与「减法替代」（删除、收窄或失败关闭），用户选择后再改 design。

### 4.5 什么时候重走、重走哪些维度

| 场景 | 做法 |
|---|---|
| 放宽运行假设的任一行 | 全量重走，全部纳入维度审全文 |
| 用户选择的措辞修改或收窄运行假设 | 不重走 |
| 修改牵动跨维度地基（模块归属、一致性口径、表模型） | 全量重走 |
| 修改只碰单一维度（纯转义、纯索引调整） | 增量重走受影响维度，其余沿用上轮报告 |
| 不认可结论（误报、risk accepted） | 不重走，留痕 |
| 实现阶段改了技术方案（换存储、改并发模型、改表结构） | 按牵连关系重走 |
| 实现阶段纯 bug 修复，未动 design | 不重走 |

牵连关系（改了左边，右边也要重跑）：

```text
表结构 / 索引         ──▶ database + performance + concurrency
幂等 / 状态机设计      ──▶ concurrency + database
同步改异步（引入 MQ） ──▶ 全部维度
批大小 / 并发度        ──▶ performance + concurrency + database
接口出入参            ──▶ security + architecture
加密 / 脱敏方案        ──▶ security + database
```

增量重走时，裁决仍对全部纳入维度求值。口诀：**宁可多跑一个维度，不可漏跑被牵连的维度。**

### 4.6 定稿前处理开放的 Major

实质 Blocker 清除后、提示签字前，主会话逐条询问每条开放 Major（以及 `[不命中]`、`[原有]` 的开放 Blocker）。

| 处理 | 写入 | 重走 |
|---|---|---|
| 修复 | 一次 `/opsx:update` 写入条件原文，登记为条件落点 | 不重走；放宽运行假设时全量重走 |
| risk accepted | 接受记录与复查触发阈值 | 不重走 |
| 误报 | 驳回记录 | 不重走 |
| 移到后续变更 | 处理记录与去向 | 不重走 |

推荐项按顺序取第一条符合的：

```text
1. 汇总的疑似误报检测判为误报                       → 推荐误报
2. 目标关系为 [不命中] 或 [原有]                    → 推荐移到后续变更
3. 修复只改既有决策内的参数、边界、顺序或拒绝分支    → 推荐修复
4. 修复要新增状态、持久文件、子命令或协议            → 推荐 risk accepted
5. 其他                                             → 推荐移到后续变更
第 3 轮起冻结方案：不提供「修复」，推荐顺序跳过第 3 条
```

开放 Major 不超过 4 条时逐条弹窗询问；超过 4 条时先输出 `ID | 一句话白话 | 推荐处理 | 理由` 表，请用户确认整表或改写行。

### 4.7 签字后改规划：四种规划档位

从定稿轮开始，每次修改 proposal、design、specs 或 tasks，都要按四种规划档位登记（受管变更走 `opsx diff-check --tier <档位>`，存量旧变更记在 `review-summary.md`「定稿与签字后修改」节）。完整判据与登记规则见唯一事实源 `skills/openspec-technical-review/shared/gate-policy.md` 与 `skills/openspec-technical-review/shared/artifact-publication.md`。

- **措辞 / 条件落点 / 范围收窄**：不重走技术评审；受管变更除已核实的纯实现修复（`auto-verified`）外须重新终端批准，存量旧变更沿用签字。
- **方案变更**：其余改变已评审行为的修改（判据不确定时取此档），须重走受影响维度并重新批准/签字。
- `apply` 前置校验发现规划已改而没有登记时直接阻断停止。

### 4.8 运行假设：评审的边界

`design.md` 的「运行假设」三行是技术评审的边界（L2/L3 必写，完整规则与修改方向判据表见唯一事实源 `skills/openspec-explore/shared/operating-assumptions.md`）：

```markdown
## 运行假设

- 用户：<谁使用，几个人，签字人与作者是否为同一人>
- 威胁模型：按技能共享规则
- 规模上限：<每类对象及其数字上限；没有数量对象时写「无数量对象」>
```

- **威胁模型判据**（详见 `skills/openspec-technical-review/shared/finding-format.md`「运行假设与威胁模型」，旧设计中的「按 ADR-0016」继续沿用同一判据，无需改写旧设计）：
  - **流程内 agent**（主会话与子 agent）：按会出错、会走捷径、不会有意伪造评审；需要防有意伪造的检查须在运行假设中单独列出。
  - **外部输入**（回调、第三方返回值、业务请求参数、上传文件等）：按攻击者评审。
- **修改运行假设的方向规则**（详见 `operating-assumptions.md`「修改运行假设」）：
  - **措辞 / 收窄**：只能由用户选择，不重走评审（受管变更须重新批准，存量旧变更沿用签字）；由 agent 自行判定的措辞或收窄一律按放宽处理。
  - **放宽**（含同批既有收窄又有放宽或方向无法判断）：登记为方案变更，全部纳入维度按新假设全量重审，原批准/签字失效。

### 4.9 不认可评审结论：留痕方式

| 处理 | 闭环状态 | 必写内容 |
|---|---|---|
| 误报 | `false-positive` | 决定人与日期、回复来源、驳回理由、完整原发现 |
| risk accepted | `risk-accepted` | 同上，另写复查触发阈值 |
| 移到后续变更 | `deferred` | 同上，另写捡起条件与去向（未建写「未建」） |
| 收窄范围 | `closed` | 处理依据写「范围收窄 #<登记序号>，已移除：<位置>」 |

- 每次决定用 `R<轮次>:<finding ID>:<序号>` 作唯一标识，写在维度报告的 `## 处理记录` 下。
- 撤销决定时增加撤销记录，保留原记录，闭环状态改回 open。
- 用户写理由时，agent 先拟好草稿（理由、复查触发阈值、捡起条件、去向），用户核对即可。

### 读什么

- `skills/openspec-technical-review/shared/gate-policy.md`：第 1–6 节，本层的唯一事实源。
- `skills/openspec-technical-review/shared/finding-format.md`、`closed-loop-verification.md`、`finding-card.md`。
- `skills/openspec-explore/shared/operating-assumptions.md`。
- ADR-0015、ADR-0016、ADR-0019。
- `/opsx:explain <变更名>`：为看不懂的 finding 生成业务场景解析。

### 自测

<details>
<summary>1. 第 3 轮仍有一条 [目标 2] 的 Blocker。能回改 design 再评审一轮吗？</summary>

不能。第 3 轮起冻结方案，只能收窄范围、移到后续变更或 risk accepted，三者都不重走评审。
</details>

<details>
<summary>2. 签字后把 design 里「最多重试 3 次」改成「最多重试 5 次」。签字会失效吗？</summary>

会失效。这是改变已评审行为的修改，不是措辞、条件落点或范围收窄，应登记为方案变更：重走受影响维度（重试属于 concurrency），再由人工签字。只有当它正好是汇总已列条件的原文时，才算条件落点。
</details>

<details>
<summary>3. 运行假设的用户从「作者本人 1 人」改为「团队 5 人」。怎么处理？</summary>

人数增加是放宽，登记为方案变更，全部纳入维度按新假设全量重审，签字失效。
</details>

<details>
<summary>4. 一条 Blocker 的触发场景要求同时有 10 万个变更，规模上限写的是 50 个。怎么处理？</summary>

超出规模上限，汇总核对后移入「假设外观察」：不计数、不影响裁决、不问用户，并在疑似误报检测中保留原 ID 与依据。
</details>

---

## 第 5 层：从实现到归档

**目标**：按切片实现并留证据；勾选后再改代码时能选对修改档位；看懂 quality 的询问选项；知道 verify 与 archive 在核对什么。

### 5.1 apply 的前置校验（卡点③）

```text
/opsx:apply
  │ 1. review-write.mjs snapshot ── 固定一份快照，后续核对都用它
  │ 2. review-write.mjs plan-check ── 核对裁决、签字、待完成的撤销、评审输入版本与登记
  │        PASS          ──▶ 继续
  │        NEED_CONFIRM  ──▶ 【人】确认待确认登记行的规划档位，未确认则停止
  │        BLOCKED       ──▶ ✗ 列出问题后停止（签字、用 update 修正登记，或重走维度）
  │ 3. review-write.mjs admit ── 用原快照做最终准入（没有 review-summary.md 时跳过）
  │ 4. STE 检查 → 变更模型检查 ── 任一项阻断即停止
  ▼
按已评审通过的设计实现，不重新设计
```

### 5.2 切片循环与 TDD 纪律

```text
取 frontier 上的切片 N
  │
  ├─▶ 写一个失败测试（只在声明的 Seam 上写）──▶ red
  ├─▶ 写刚好让它通过的实现                  ──▶ green
  ├─▶ 下一个行为（一次一个行为）            ──⟲
  │
  ├─▶ 运行验证命令，记录实现指纹 git-tree:<sha>
  ├─▶ 写 evidence/slice-N.md（Result: PASS）
  └─▶ 勾选 tasks.md                         ← 证据先于勾选
```

四条纪律：

1. **Seam-first**：只在「测试 Seam 决策」声明的公共边界写测试。
2. **Red before green**：先写失败测试，再写最小实现。
3. **一次一个切片**：切片内一次一个行为。
4. **只测外部行为**：不测私有方法，不 mock 内部协作者，不靠查库断言接口行为。

三个反模式（发现即停）：实现耦合测试、同义反复测试（用实现的方式重算期望值）、水平切片测试（先写完全部测试再实现）。

测试分类（ADR-0007）：

| 分类 | 运行依赖 | 门禁 |
|---|---|---|
| 单元测试 | 不启动外部进程（内存数据库也算） | 写入切片证据，失败或过期阻断归档 |
| 集成测试 | 真实的数据库、MQ、Redis 等 | 本地能启动时同单元测试；不能时登记待环境补测，用户确认后只记 WARNING |
| e2e 测试 | 部署后的完整系统 | 测试代码是交付物，执行写入 `deployment.md`「上线后验收」，不阻断归档 |

### 5.3 切片证据与新鲜度

证据文件头写 `Slice`、`Behavior`、`Seam`、`Recorded At`、`Fingerprint`、`Fingerprint Source`、`Result`，正文写变更文件、验证命令、覆盖的验收行为、剩余风险。

实现指纹是整个工作区的 git tree，规划目录不计入（ADR-0002）。

```text
证据指纹 == 当前指纹                              ──▶ 新鲜
不一致，但中间只有注释差异                        ──▶ 新鲜（经豁免，脚本判定，ADR-0006）
不一致，有从证据指纹连到当前指纹的有效豁免链      ──▶ 新鲜（经豁免）
不一致，变化可能影响该切片，或无法判断            ──▶ 过期：重跑该切片验证并更新证据
证据缺失、字段不完整、Result: FAIL、过期          ──▶ verify 记 CRITICAL，不得归档（待环境补测除外）
```

### 5.4 勾选后再改代码：四种修改档位

不在某个未勾选任务内进行的代码修改都是实现后修改。在下一次 quality 或 verify 之前，在 `tasks.md`「实现后修改登记」表新增一行。

```text
node <GATE> classify <changeRoot> --from <修改前的指纹>
  │
  ├─ commentOnly 中的文件 ─────────────────▶ 非行为  agent 直接登记
  │
  └─ other 中的文件 ─┬─ 在测试路径下 ───────▶ 仅测试  agent 直接登记
                     │
                     └─ 生产代码 ─┬─ 不改输入、输出、数据写入、外部调用、异常路径
                                  │      ──▶ 等价  agent 提议，【人】确认后写入
                                  └─ 其他 ──▶ 行为  agent 登记，同时新增任务
拿不准时取较高档位。
```

| 档位 | 验证 | 双轴评审 |
|---|---|---|
| 非行为 | 编译或等价的静态检查 | 不开新一轮 |
| 仅测试 | 修改的测试套件 + 编译 | 不开新一轮；verify 核对被修改或删除的断言（ADR-0010） |
| 等价 | 受影响模块的完整测试套件 + 编译 | 只重跑 Standards，Spec Fidelity 沿用 |
| 行为 | 新增任务、切片证据、完整测试套件 | 两轴增量重跑 |

注意区分两个档位概念：

```text
规划档位（第 4 层）：签字后改「规划」── 措辞 / 条件落点 / 范围收窄 / 方案变更 ── 决定是否重走技术评审
修改档位（本层）  ：勾选后改「代码」── 非行为 / 仅测试 / 等价 / 行为       ── 决定是否重跑双轴评审
```

**变更终点**：本变更的实现已经提交、之后又有其他变更的提交时，由用户在 `tasks.md`「变更终点」写本变更最后一个提交的全量 SHA。之后评审范围为 `Base Commit..变更终点`，终点之后的修改不要求登记（ADR-0008）。变更终点是签署字段，agent 不写。

### 5.5 quality：双轴独立评审

```text
                     同一固定基线的 diff
              ┌──────────────┴──────────────┐
         Standards Review              Spec Fidelity Review        ← 两个子 agent 并行，互不读取对方报告
         重复与复用、可读性、          需求、场景、任务、设计决策、
         死代码、复杂度、              Seam 的实现忠实度
         测试可维护性、项目约定
              └──────────────┬──────────────┘
              review/code-review-summary.md：任一轴有 open 的 Blocker ──▶ BLOCKED，不得归档
              （项目配置了 Sonar 时，最后扫描本次修改的行 ──▶ review/sonar.md）
```

Blocker 只有五种（B1–B5），其他问题最高定为 Major：

```text
B1 写错数据，或写到错误的归属方、租户或路径    B4 输入正常、依赖健康时，已有功能失败
B2 允许跨租户访问或越权访问                    B5 吞掉异常，把失败的操作记录为成功
B3 已勾选的任务没有实现
```

收尾询问（ADR-0009）：开放的 Blocker、Major 与列为条件的 Minor 逐条询问，裁决为 PASSED 时也问；普通 Minor 不问。Spec Fidelity 的 finding 按**动作类别**区分处理路径（兼容历史 `[根因 B/C1/C2/C3]`，完整选项表见唯一事实源 `skills/openspec-code-quality/shared/dual-axis-review.md`）：

- **Standards、`fix-code`（修代码）、`add-task`（补任务）**：可选 `修复`、`risk accepted`、`误报`。无 `review-summary.md` 时直接向 `tasks.md` 补未勾选修复任务；有 `review-summary.md` 时经 `/opsx:update` 登记条件落点（受管变更走 `opsx diff-check`）。
- **`fix-wording`（改措辞）**：可选 `修复`、`risk accepted`、`误报`；只由 `/opsx:update` 改措辞，不新增代码任务。
- **`update-design`（改设计）**：修复需方案变更档，**不提供直接修复**；可选 `risk accepted`、`收窄范围`、`改变技术决策`、`误报`。判据不确定时取 `update-design`，不把尚未评审的规划修改带进实现。
- quality 只报告，不改代码，也不改已有规划；受管变更通过 `opsx quality-publish` 渲染落盘。

### 5.6 verify：交叉验证 III

```text
/opsx:verify
  │ 增量复核：上一份报告为 PASS、Critical-Count 为 0，classify 没有未登记文件，也没有「行为」档位
  │           ──▶ 只重跑脚本检查，三维结论沿用
  │
  │ 全量复核：
  │   ├─ 三维校验：Completeness（完整）、Correctness（正确）、Coherence（与设计一致）
  │   ├─ 评审条件：逐条对应到已勾选任务、<文件>:<行号> 或有效处理记录；都没有时视同 Blocker
  │   ├─ 切片证据新鲜度 + 双轴裁决核对：缺失、过期、BLOCKED 都是 CRITICAL
  │   ├─ 「仅测试」登记行：被修改或删除的断言没写原因 → WARNING
  │   ├─ ◆ 卡点④：STE、变更模型的阻断项 → CRITICAL
  │   └─ 人工核对清单：回溯第一性原理、方案选择一致性、可测试性、运维成本；不通过视同 Blocker
  ▼
verification.md 头部：Fingerprint、Verify-Verdict: PASS | FAIL、Critical-Count: N
```

verify 在主会话中执行，不交给子 agent：豁免判定要问用户。

### 5.7 archive：前置阻断与收口

```text
/opsx:archive
  │ 前置校验（任一项不通过就拒绝归档）：
  │   ✗ 有 review-summary.md 但缺签字或裁决为 BLOCKED
  │   ✗ 技术评审有未闭环 Blocker
  │   ✗ implementation-gate.mjs archive 退出码非 0
  │       （双轴未闭环 Blocker、MVP 与 L2/L3 缺双轴报告、切片证据缺失或过期、verify 结论为 FAIL）
  │   ✗ 没有 verification.md（2026-10-23 之前创建的旧变更可由用户确认「验证已通过」）
  │   ✗ verification.md 的「评审条件」有未闭环的条件
  │   tasks.md 中写着「归档前」「未运行」的行：只列出给用户看，不阻断
  │
  │ 主规格同步 ──▶ openspec/specs/
  │ 移动目录   ──▶ changes/archive/YYYY-MM-DD-<变更名>/
  │
  │ 归档后：
  │   ├─ 生成 recap.md（完成清单：新增、修改、删除、修复、没做与遗留；失败不回退归档）
  │   ├─ 将技术评审明确 deferred 或质量评审明确约定后续处理的项非阻断登记到 openspec/backlog/
  │   ├─ 关联云舟任务时（proposal 第一行「云舟任务：<taskId>」），经用户确认后标记任务完成
  │   └─ 在工作树中归档且 openspec/ 被 git 忽略时，把归档目录复制回主检出
  ▼
完成
```

### 读什么

- `skills/openspec-technical-review/shared/apply-gate-check.md`。
- `skills/openspec-apply-change/shared/`：`tdd-discipline.md`、`slice-evidence.md`、`post-implementation-changes.md`、`deployment-document.md`。
- `skills/openspec-code-quality/shared/dual-axis-review.md`、`sonar-scan.md`。
- `skills/openspec-verify-change/SKILL.md`、`skills/openspec-technical-review/shared/phase6-verification.md`。
- `skills/openspec-archive-change/SKILL.md`「归档前置校验」。
- ADR-0002、ADR-0006、ADR-0007、ADR-0008、ADR-0009、ADR-0010、ADR-0017。

### 自测

<details>
<summary>1. 切片全部勾选后，给一个 Service 加了 3 条 INFO 日志。选哪个档位？</summary>

等价：不改输入、输出、数据写入、外部调用与异常路径。agent 提议，用户确认后登记；验证跑受影响模块的完整测试套件，只重跑 Standards。
</details>

<details>
<summary>2. Spec Fidelity 报了一条 Major：design 写的超时策略在实际依赖下不可行，要改 design 才能修。quality 会给「修复」选项吗？</summary>

不会。这是 `update-design`（改设计）动作类别，可选 risk accepted、收窄范围、改变技术决策、误报。选「收窄范围」或「改变技术决策」时，quality 不写入，提示运行 `/opsx:update`。
</details>

<details>
<summary>3. 为什么 quality 与 verify 推荐在新会话中运行？</summary>

apply 的会话带着实现过程读过的代码与工具输出；quality 与 verify 只需要文件中的结果。新会话上下文更小，也不带实现过程中形成的判断。推荐不是强制。
</details>

---

## 第 6 层：运行机制——进度规则、暂缓恢复与脚本

**目标**：用 `/opsx:progress` 判断变更卡在哪里；会用 `opsx pause` / `opsx resume` 暂缓与恢复变更；知道各项检查由哪个脚本执行。

### 6.1 进度规则（progress.mjs）

`/opsx:progress` 为每个活跃变更从上到下取第一条命中的规则（唯一事实源见 `skills/openspec-change-progress/scripts/progress.mjs` 的 `RULES` 常量），并只读汇总 `openspec/backlog/` 的遗留问题摘要：

```text
规则  阶段      命中条件                                     下一步
R1    propose   缺少产物                                     /opsx:propose 补齐
R2    review    需要编码前评审，但没有 review-summary.md      /opsx:review
R3    review    Gate-Verdict: BLOCKED                        /opsx:update，然后 /opsx:review
R4    review    没有 Gate-Verdict 行，或值无法识别            人工核对门禁裁决项
R5    approval  签字行缺失或空白                             opsx approve（旧变更手写签字）
R6    apply     任务没有全部勾选                             /opsx:apply
R7    apply     切片证据有问题                               /opsx:apply，重跑切片验证
R8    quality   双轴评审缺失、未通过或评审后实现有变化         /opsx:quality
R12   archive   旧变更（早于 verify 规则）没有 verify 报告   /opsx:archive（用户确认）
R9    verify    没有 verify 报告，或报告不是最新             /opsx:verify
R10   verify    还有归档卡点                                 处理卡点后 /opsx:verify
R11   archive   全部就绪                                     /opsx:archive
```

新会话中先运行 `/opsx:progress`，确认变更名与阶段。`--json` 供 agent 读取。已暂缓的变更在下一步直接提示 `opsx resume <变更名>`。

### 6.2 同一检出只实现一个变更

```text
grill / explore / propose / update / review  ── 只写 openspec/，可以几个变更同时进行
apply ─────────────────────────▶ archive     ── 同一检出同一时间只有一个变更

原因：实现指纹按整个工作区计算。另一个变更改代码时，本变更的切片证据过期，
      双轴评审与 verify 的 diff 也会混入另一个变更的代码。

要并行实现：用 git worktree add 给第二个变更单独的检出，从 propose 到 archive 都在工作树中运行。
```

`/opsx:progress` 发现两个以上变更已开始实现时输出提示，不阻断。

### 6.3 检查由哪些脚本执行

| 脚本 | 子命令 | 用途 |
|---|---|---|
| `skills/openspec-technical-review/scripts/opsx.mjs` | `init`、`status`、`check-plan`、`approve`、`review-publish`、`quality-publish`、`verify-publish`、`diff-check`、`slice-done`、`finish`、`cleanup`、`ci-check`、`pause`、`resume` | 统一 CLI 入口：受管状态、分级提交、终端批准、结构化报告发布、切片验证、暂缓恢复 |
| `skills/openspec-technical-review/scripts/implementation-gate.mjs` | `fingerprint`、`classify`、`baseline`、`review`、`evidence`、`archive`、`facts`、`pre-review`、`state`、`hygiene` | 实现指纹、修改分类、评审基线、切片证据、归档门禁、事实与状态只读输出 |
| `skills/openspec-technical-review/scripts/review-write.mjs` | `snapshot`、`publish`、`plan-check`、`admit`、`withdraw`、`recover`、`facts`、`archive` | 评审产物的受保护写入、规划核对、apply 准入、撤销与恢复 |
| `skills/openspec-change-progress/scripts/progress.mjs` | — | 进度规则 R1–R12 与只读遗留问题摘要 |
| `skills/openspec-backlog/scripts/backlog.mjs` | `preview-import`、`import`、`list`、`summary`、`audit`、`register`、`recover`、`suggest-groups`、`postpone`、`stop`、`reopen`、`reserve-repair`、`commit-repair`、`release-pending`、`render-proposal-table`、`unlock` | 归档后遗留问题清单的导入、查询、修复关联与恢复 |
| `skills/openspec-ste/scripts/ste-lint.mjs` | `check`、`text`、`reply-hook`、`config-snippet` | 产物 STE 检查、纯文本检查、对话回复检查 |
| `skills/openspec-change-overview/scripts/change-model.mjs` | `check`、`layout`、`render`、`mermaid` | 变更模型检查与渲染 |
| `skills/openspec-technical-review/hooks/check-review-approval.sh` | — | PreToolUse hook：拦截未签字时的 `openspec apply` |

评审产物（汇总、维度报告、同批规划修改）通过 `review-write.mjs publish` 写入，不用 Edit/Write 直接改。

### 6.4 用户提问的约定

| 约定 | 用在哪里 | 要点 |
|---|---|---|
| 问题卡片 | 技术评审与质量评审汇总 | 每条开放问题一张：卡住什么、在哪一步、会看到什么、什么时候碰到、你可以怎么选 |
| 手写操作卡 | 等用户写签署字段时 | 固定 4 行：要亲自改文件、文件与位置、预查参考值、保存后运行的命令 |
| 预拟草稿 | 要用户写理由、阈值、捡起条件时 | agent 先拟好草稿，用户只需核对 |
| 选项后果 | 流程弹窗的选项标签 | 写成 `<选项原名>（<选完后的下一步>）` |

签署字段一共四个：签字行 `Technical Review Approved:`、变更终点区块、待环境补测的「确认人」、分镜签署行 `Storyboard Approved:`。

### 6.5 暂缓与恢复（opsx pause / resume）

按 [ADR-0020](../docs/adr/0020-retire-autopilot-keep-pause.md)，早期的后台托管调度已废弃并从仓库移除；签字后由用户在会话中按 `/opsx:progress` 的下一步逐个运行阶段命令。独立保留的暂缓与恢复能力迁移到 `opsx` CLI，任一包含 `openspec/` 的仓库都可以直接使用：

```text
opsx pause <变更名> --reason "<暂缓原因>"   ──▶ 将变更标为 paused（进度视图提示 opsx resume）
opsx resume <变更名>                        ──▶ 恢复为 enabled，继续按进度规则推进
```

- 暂缓状态保存在变更目录内，由 `implementation-gate.mjs state` 只读解析；并发写入受变更目录锁与摘要核对保护。
- 暂缓作用在进度视图与 `opsx cleanup --pause`：暂停中的变更不再计入「同一检出同时实现多个变更」的冲突提示，也不影响其他变更的推进。

### 读什么

- `skills/openspec-technical-review/shared/phases.md`「各阶段的输入与新会话」「同一检出只实现一个变更」。
- `skills/openspec-change-progress/SKILL.md` 与 `skills/openspec-change-progress/scripts/progress.mjs` 的 `RULES` 常量。
- `skills/openspec-technical-review/shared/user-prompt-contract.md`、`finding-card.md`。
- `docs/adr/0020-retire-autopilot-keep-pause.md`（废弃托管、暂缓与恢复迁入 `opsx`）。
- [OpenSpec-AI-研发流程.md](OpenSpec-AI-研发流程.md)「🔐 签字人的资格与责任」「📂 门禁产物的git归属与生命周期」「⚙️ 门禁的真实强制力」。

### 自测

<details>
<summary>1. 对一个已开始实现的变更运行 opsx pause 后，/opsx:progress 会给出什么下一步？</summary>

给出 `opsx resume <变更名>`，并在表格下方列出暂缓原因与时间；同时该变更不再触发「同一检出同时实现多个变更」的冲突提示。
</details>

<details>
<summary>2. 变更 A 在 quality 阶段，想同时实现变更 B。怎么做？</summary>

用 `git worktree add` 给 B 单独的检出，B 从 propose 到 archive 都在工作树中运行。在同一检出实现 B 会让 A 的切片证据过期。
</details>

---

## 第 7 层：V2 统一入口、遗留问题清单与基线

**目标**：理解 `dev-2.0.0` 相比早期 V1 的变化；会用 `/opsx:backlog` 管理归档后遗留问题；知道维护本仓规则时的约束。

### 7.1 dev-2.0.0 已合入的核心演进

早期 V2 的三项基础变更（收缩默认阻断与本地主规格模式、统一 `opsx` CLI 与终端签署、JSON 渲染报告与动作类别）均已合入 `dev-2.0.0` 并生效；随后又合入了分级重整（业务规则独立复核）、废弃托管保留 `opsx pause/resume`（ADR-0020）、业务规则基线（ADR-0021）以及归档后遗留问题清单（`/opsx:backlog`）。

| 方面 | 早期 V1 | 当前 dev-2.0.0 现行 |
|---|---|---|
| STE 阻断 | 禁用别名、非受控通用词、模糊词都阻断 | 默认只阻断禁用别名；`openspec/ste.yaml` 的 `block_vocabulary`、`block_vague` 可按需开启阻断 |
| 可视化判定 | 每份 design 都要写 | 没有 `change-model` 代码块也没有该小节时直接通过 |
| 主规格 | 归档时比较并同步 | `openspec/config.yaml` 写 `specs_mode: local` 时跳过同步，以现行代码为基线 |
| grill 门禁资产 | 默认随 skill 扫描 | 移至 `optional/openspec-grill-policy/`，按需启用 |
| 命令入口与状态 | 多个脚本 + 散在 Markdown 的键名行 | 统一 `opsx` CLI + `.opsx/state.json`；无该文件的存量旧变更仍读 Markdown |
| 签字与切片证据 | 手写签字行、agent 手写证据 | `opsx approve`（真实终端 4 位确认码绑定规划 SHA-256）、`opsx slice-done`（跑测试算指纹写证据） |
| 评审报告与修改登记 | 模型手写表格与两张手工登记表 | `opsx review-publish` / `quality-publish` / `verify-publish` 渲染 + `opsx diff-check` 登记 |
| quality 分类 | 根因类别 A/B/C1/C2/C3 | 动作类别：`fix-code`、`add-task`、`update-design`、`fix-wording`（兼容历史前缀） |
| 暂缓与归档后跟踪 | 绑定已废弃的后台托管 | `opsx pause/resume` 独立可用；归档后明确延期/后续处理项进入 `/opsx:backlog` |

### 7.2 不变的核心判据

入口与记录方式升级为脚本与结构化状态，但第 4、5 层学到的业务判据保持不变：

- 本次修改是否改变已批准的行为、是否放宽运行假设，决定要不要重走评审。
- 第一性原理分析与 MVP 锁、重要业务规则与信号触发的评审、切片证据与实现指纹、新会话双轴评审。
- 批准只能由人完成；`opsx approve` 用真实终端确认码把这一点从提示词约束升级为脚本检查。

### 7.3 归档后遗留问题清单（`/opsx:backlog`）

完整规则见唯一事实源 `skills/openspec-backlog/SKILL.md`：

- **只收明确决定**：仅跟踪技术评审明确 `deferred` 或质量评审明确约定后续处理的项，不收普通 risk accepted、开放项或建议。
- **本地可移植**：按 `openspec/backlog/<归档目录名>/<评审维度>-<问题编号>.json` 存放，只存相对路径与脱敏信息。
- **五种状态**：待处理（`pending`）、已延期（`postponed`）、修复中（`fixing`）、已解决（`solved`）、不再处理（`stopped`）。
- **常用入口**：`/opsx:backlog import` 先预览后确认导入历史归档；`/opsx:backlog` 默认只读查询并给出分组建议，提供全部修复、按组修复、指定修复、继续延期、不再处理五种处理方式。发起修复时创建独立修复变更，归档核验时要求验证报告 `backlogChecks` 逐项绑定完整复合定位键、已勾选任务与同版切片证据。

### 7.4 维护本仓工作流的两条约束

- **执行规则随 Skill 提供**：业务项目只安装 Skill 与命令，没有本仓的 `docs/adr/` 与 `workflow/`，因此 Skill 与命令中的执行规则只引用随 Skill 分发的共享文件或业务项目自己的文件（由 `npm run test:consistency` 守护）。
- **业务规则基线（仅维护本仓时生效）**：修改工作流核心规则前先核对 [业务规则基线与场景索引](business-rules/README.md)（ADR-0021），用固定输入与独立预期验证，不凭单次例外改动全局规则。

### 读什么

- `skills/openspec-technical-review/shared/artifact-publication.md`（统一 `opsx` 发布与 `diff-check` 契约）。
- `skills/openspec-backlog/SKILL.md`（归档后遗留问题清单唯一事实源）。
- [业务规则基线与场景索引](business-rules/README.md) 与 `docs/adr/0021-workflow-rule-baseline.md`。

### 自测

<details>
<summary>1. 在后台工具调用中，agent 能用 opsx approve 替用户签字吗？</summary>

不能。`opsx approve` 检查标准输入与标准输出都是真实终端，并要求输入随机 4 位确认码；后台非交互调用会被直接拒绝。
</details>

<details>
<summary>2. 归档后，技术评审中标为 risk-accepted 的普通风险会自动进入 openspec/backlog/ 吗？</summary>

不会。`/opsx:backlog` 只跟踪技术评审明确 `deferred` 或经用户明确约定后续处理的决定；普通风险接受与复查阈值不构成入库授权。
</details>

---

## 附录 A：术语速查（按层）

术语的正式定义见项目根 `CONTEXT.md`。

| 层 | 术语 | 一句话说明 |
|---|---|---|
| 1 | 事实预调研 | explore 之前由只读子 agent 取证，只写事实，写入 `research.md` |
| 1 | 完成清单 | 归档目录中的 `recap.md`，以实际结果为准列出新增、修改、删除、修复、没做与遗留 |
| 1 | 进度视图 | `/opsx:progress` 的只读输出：阶段、卡点与下一步命令 |
| 3 | 禁用别名 | `CONTEXT.md` 中术语 `_Avoid_` 列出的叫法，出现即阻断 |
| 3 | 变更模型 | design 中的 `change-model` 代码块，状态图与流程图的事实源 |
| 3 | MVP 锁 | proposal 中写确认人原话、规模上限与保留行为的一节 |
| 3 | 签署字段 | 只能由用户写的字段：签字行、变更终点、待环境补测确认人、分镜签署行 |
| 4 | 运行假设 | design 中的用户、威胁模型、规模上限三行，是评审的边界 |
| 4 | 流程内 agent | 用户启动、在仓库中执行 OpenSpec 阶段的 agent；默认会出错、会走捷径，不会有意伪造 |
| 4 | 外部输入 | 不经过流程内 agent、由网络或第三方直接进入脚本的内容；按攻击者评审 |
| 4 | 走捷径 / 有意伪造 | 前者是为通过门禁而放宽判断，必须拦住；后者是专门构造输入绕开检查，默认不防 |
| 4 | 目标关系 | finding 与 proposal「What Changes」的关系：`[目标 N]`、`[原有]`、`[不命中]` |
| 4 | 假设外观察 | 超出运行假设的发现：不计数、不影响裁决、不问用户 |
| 4 | 定稿轮 | 技术评审首次达到 `READY_FOR_HUMAN_APPROVAL` 的轮次，不等同于签字 |
| 4 | 签字后规划修改登记 | 汇总「定稿与签字后修改」节的登记表 |
| 4 | 规划档位 | 措辞、条件落点、范围收窄、方案变更 |
| 4 | 问题卡片 | 汇总中为每条开放问题写的白话转述 |
| 5 | 实现后修改登记 | `tasks.md` 中记录实现后修改的表，不含勾选项 |
| 5 | 修改档位 | 非行为、仅测试、等价、行为 |
| 5 | 变更终点 | 用户写的本变更最后一个实现提交，评审范围以它为界 |
| 5 | 测试分类 | 单元、集成、e2e，按运行依赖划分 |
| 5 | 待环境补测 | 集成测试本地无法运行时登记的补测计划，用户确认后只记 WARNING |
| 5 | 验收部署文档 | `deployment.md`，记录归档后才执行的工作 |
| 5 | 动作类别 | Spec Fidelity finding 的处理路径：`fix-code`、`add-task`、`update-design`、`fix-wording` |
| 5 | 留痕字段 | quality 处理记录中写决策人的字段：驳回人、接受人、决策人 |
| 5 | verify 结论 | `verification.md` 头部的 `Verify-Verdict` 与 `Critical-Count` |
| 6 | 手写操作卡 | 等用户写签署字段时输出的 4 行提示 |
| 7 | 遗留问题清单 | 归档后明确延期或约定后续处理的问题记录，保存在 `openspec/backlog/`，由 `/opsx:backlog` 管理 |
| 7 | 业务规则基线 | 按编号固定工作流场景、预期与禁止结果的基线（仅维护本仓时生效） |

## 附录 B：ADR 索引

| ADR | 决定 | 对应层 |
|---|---|---|
| 0001 | Grill 门禁的 skill 职责划分与文档单一事实源 | 1 |
| 0002 | 切片证据与双轴评审基线统一用 git tree 实现指纹 | 5 |
| 0003 | `_Avoid_` 从约定升级为阻断式禁用别名 | 3 |
| 0004 | 状态图与流程图以变更模型为事实源 | 3 |
| 0005 | STE 规则以 ASD-STE100 为基线 | 3 |
| 0006 | 只有注释差异的变化按非行为修改处理，由脚本判定 | 5 |
| 0007 | 测试按运行依赖分为单元、集成、e2e 三类 | 5 |
| 0008 | 评审范围与修改登记以用户写的变更终点为界 | 5 |
| 0009 | quality 用弹窗询问 Blocker、Major 与 Sonar 问题的处理方式 | 5 |
| 0010 | 只改测试的实现后修改登记为仅测试，不开新一轮双轴评审 | 5 |
| 0011 | 托管期间的用户决策只经飞书卡片进入（已被 ADR-0020 取代） | 6 |
| 0012 | 事实预调研交给只读子 agent，explore 的讨论仍留在主会话 | 1 |
| 0013 | 用 `~/.tigger` 保存实际资产，各工具通过软链接使用 | 安装 |
| 0014 | 事实预调研写入单独的 `research.md` | 1 |
| 0015 | 不改变已评审行为的规划修改不使签字失效 | 4 |
| 0016 | 技术评审按输入来源确定威胁模型 | 4 |
| 0017 | 质量评审按类别选择处理路径（现演进为动作类别） | 5 |
| 0018 | 迁移脚本只维护 `~/.claude` 与 `~/.agents` 的工具入口 | 安装 |
| 0019 | 运行假设修改按方向确定重走范围，只有放宽全量重走 | 4 |
| 0020 | 废弃托管，暂缓与恢复迁到 `opsx` | 6 |
| 0021 | 按原始业务场景维护工作流规则 | 7 |

## 附录 C：对照实例

`openspec/` 被 git 忽略，下面的归档目录只在本机主检出中存在。

| 用途 | 归档目录 | 看点 |
|---|---|---|
| 入门 | `openspec/changes/archive/2026-11-27-split-assumption-change-by-direction/` | 范围清晰，单维度评审并走完全流程 |
| 多轮收敛 | `openspec/changes/archive/2026-11-26-add-review-assumptions/` | 多轮收敛与收敛检查表 |
| V2 | `openspec/changes/archive/2026-12-10-add-unified-opsx-cli/` | 签字与收口由 `opsx` 承担 |

入门示例的阅读顺序：

```text
overview.md（分级行）→ proposal.md → design.md → review/security.md → review-summary.md
→ tasks.md → evidence/ → review/code-review-summary.md → verification.md → recap.md
```

## 附录 D：文档状态说明（2026-12-23 核对）

1. 本文以 `dev-2.0.0`（`6b642ce`）为核对基线，已按 ADR-0020 移除废弃的托管流程与失效路径，并对齐现行 `gate-levels.md`、`operating-assumptions.md`、`dual-axis-review.md` 与 `openspec-backlog/SKILL.md`。
2. 为避免重复副本漂移，详细规则表、信号映射与方向判据均以各 skill 的 `shared/` 与 `SKILL.md` 唯一事实源为准。
