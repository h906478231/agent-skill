# agent-skills

跨 coding agent 复用的 Agent Skills 仓库。基于开放的 `SKILL.md` 标准，同一份资产可在 Claude Code、Codex CLI、opencode、Cursor 等 70+ agent 中使用。

## 目录结构

```
skills/          跨 agent 通用能力（46 个），SKILL.md 标准格式
optional/        按需安装的 skill
claude/          Claude Code 专用资产（command / subagent），其他 agent 不支持
plugins/         Claude Code 插件（browser-bookmarks：收藏网页管理），市场清单在 `.claude-plugin/marketplace.json`
workflow/        云舟编排脚本（`.workflow.js`）与研发流程文档
mcp-servers/     云舟平台 MCP 集成服务器
scripts/         打包、引用校验、配置向导
docs/            接入与使用文档
```

`npx skills` 默认发现 `skills/` 中的通用能力，也可能列出 `plugins/` 中的插件 skill。按需安装时指定 `optional/` 下的 skill 目录。`claude/` 中的命令与子 agent 需手动链接或复制。

## 快速开始

[![skill.sh](https://img.shields.io/badge/skill.sh-agent--skills-blue?logo=github)](https://github.com/h906478231/agent-skill)
[![License](https://img.shields.io/badge/license-Apache%202.0-green.svg)](LICENSE)

### 前置要求

- ✅ Git（已添加到系统 PATH）
- ✅ Node.js >= 16
- ✅ 网络可访问 GitHub

### 一键安装（推荐）

将 `skills/` 中的 46 个通用 skill 安装到支持的 AI 编码工具：

```bash
npx skills add h906478231/agent-skill -g -a '*'
```

### 安装到特定 agent

```bash
# Claude Code
npx skills add h906478231/agent-skill -g -a claude-code

# Cursor
npx skills add h906478231/agent-skill -g -a cursor

# Codex CLI
npx skills add h906478231/agent-skill -g -a codex

# opencode
npx skills add h906478231/agent-skill -g -a opencode
```

### 本机集中安装到 ~/.tigger（手动同步当前仓库）

`migrate-skills.sh` 把当前仓库的受管资产复制到 `~/.tigger`，包含未提交修改与新增 skill。仓库保留开发源。工具入口使用安装副本的软链接；后续仓库修改要再次手动同步才生效。脚本需要 Node.js >= 16.15，低于该版本时在写入前退出。

首次合并已有安装，先退出 cc-switch 与资产更新进程，再预览：

```bash
bash migrate-skills.sh --migrate-legacy --dry-run
```

预览逐行列出候选的原路径、实际来源、目标、版本和内容摘要。核对候选后，将 `PLAN_FINGERPRINT` 替换为预览输出的 `sha256:…` 指纹：

```bash
bash migrate-skills.sh --migrate-legacy --expect-plan PLAN_FINGERPRINT
```

如果来源、目标或入口在确认后发生变化，脚本会停止。重新预览并核对后再执行。

没有旧安装时，或以后更新仓库内容时，手动同步：

```bash
bash migrate-skills.sh
```

只读核验当前文件与入口：

```bash
bash migrate-skills.sh --check
```

实际文件集中在 `~/.tigger/{skills,commands,agents/claude,workflows}`。脚本只维护两处工具入口：`~/.agents/skills` 整目录链接到 `~/.tigger/skills`；`~/.claude` 下的 skills、commands、agents、workflows 使用逐项链接。新增普通 skill 后再次运行脚本补齐入口。agent 只发布 Claude Code 格式的定义，opencode 与 Codex 格式的定义跳过并逐个输出说明。

opencode 与 Codex 经这两处读取普通 skill：Codex 读取 `~/.agents/skills`，opencode 自动加载 `~/.claude/skills` 与 `~/.agents/skills`。设置 `OPENCODE_DISABLE_EXTERNAL_SKILLS`、`OPENCODE_DISABLE_CLAUDE_CODE_SKILLS` 或 `OPENCODE_DISABLE_CLAUDE_CODE` 后，opencode 看不到这些 skill。脚本不再创建、更新或删除 `~/.config/opencode` 与 `~/.codex` 下的链接，也不再更新 `~/.tigger/agents/opencode` 与 `~/.tigger/agents/codex`。早期同步在这些目录中创建的链接保持原状，需要时人工删除；删除前后 `--check` 的结果相同。只从主检出运行脚本：`.claude/worktrees` 中的旧检出可能带旧版脚本，运行后会重新创建这些链接。决策见 [ADR-0018](docs/adr/0018-tigger-entries-claude-and-agents-only.md)。

首次迁移只扫描 `~/.cc-switch`、`~/.agents` 与 `~/.claude`：合并同名 skill，把独有 skill 迁入后在原入口建链接。`~/.cc-switch` 只作为来源读取，其中的条目不改为链接，也不移入备份。首次迁移不扫描 `~/.codex` 与 `~/.config/opencode`，也不读取或改写 Codex 配置。首次及后续同步都禁止旧版覆盖新版：例如本仓 `flows-role-comment` v7 不覆盖已安装 v8。版本或来源无法判定的差异会阻断写入；按输出创建 JSON 对象，将目标相对路径映射到本次候选来源的绝对路径，然后运行：

```bash
bash migrate-skills.sh --migrate-legacy --dry-run --resolutions /absolute/path/resolutions.json
```

使用这次预览的指纹和同一份来源选择执行：

```bash
bash migrate-skills.sh --migrate-legacy --resolutions /absolute/path/resolutions.json --expect-plan PLAN_FINGERPRINT
```

来源选择不能绕过已确认的版本防降级。备份与操作记录位于 `~/.tigger/.backups/<run-id>`，可按输出的运行编号恢复；后续修改会阻止覆盖式回滚：

```bash
bash migrate-skills.sh --rollback RUN_ID
```

飞书仍使用 `npx skills` 更新，`~/.agents/.skill-lock.json` 留在原位。云舟仍使用自身更新机制。仓库同步保留外部独有资产，不自动跟踪仓库，也不卸载 cc-switch。文件核验通过后，还需在实际工具中检查加载与第三方更新；供应商备份和卸载由用户完成。

也可直接使用安装器的链接模式；该布局由安装器管理，与上面的 tigger 安装布局分别使用：

```bash
npx skills add ./ -g -a claude-code -a codex -a opencode
```

### 只装其中几个

```bash
npx skills add ./ -g --skill ddd-aggregate --skill ddd-overview
```

### 查看 / 更新 / 移除

```bash
npx skills list
npx skills update
npx skills remove --skill ddd-aggregate
```

安装前可用 `npx skills add ./ --list` 预览会识别到哪些 skill，不做实际写入。

## 各 agent 全局安装目录

| Agent | `-a` 取值 | 全局目录 |
|---|---|---|
| Claude Code | `claude-code` | `~/.claude/skills/` |
| Codex CLI | `codex` | `~/.codex/skills/` |
| opencode | `opencode` | `~/.config/opencode/skills/` |
| Cursor | `cursor` | `~/.cursor/skills/` |
| Gemini CLI | `gemini-cli` | `~/.gemini/skills/` |

去掉 `-g` 则安装到当前项目目录（如 `.claude/skills/`），可随项目提交、团队共享。

补充：opencode 原生兼容 Claude Code 目录，会直接读取 `~/.claude/skills/`；如需关闭，设置环境变量 `OPENCODE_DISABLE_CLAUDE_CODE_SKILLS=1`。

## skills 清单

### DDD 建模（23 个）

`ddd-overview` `ddd-aggregate` `ddd-value-object` `ddd-domain-command` `ddd-domain-event`
`ddd-domain-service` `ddd-application-orchestration-modeling` `ddd-artifact-contract`
`ddd-coding-workflow` `ddd-modeling-workflow` `ddd-requirement-clarification`
`ddd-event-storming` `ddd-event-sourcing-lmax` `ddd-cqrs` `ddd-saga`
`ddd-persistence` `ddd-ports-adapters` `ddd-unit-testing`
`ddd-suitability-analyzer` `ddd-code-doc-analyzer` `ddd-visual-modeling`
`ddd-event-storm-visualizer` `ddd-flow-generator`

### OpenSpec 工作流（7 个）

`openspec-verify-change` `openspec-propose` `openspec-apply-change`
`openspec-update-change` `openspec-archive-change` `openspec-explore` `openspec-sync-specs`

### OpenSpec 流程增强（12 个）

| skill                      | 作用 | 命令 |
|---|---|---|
| `openspec-grill`               | Phase 1 决策树分轮访谈：消除隐含假设，沉淀 CONTEXT.md 领域术语与 ADR（项目级资产） | `/opsx:grill` |
| `openspec-fact-research` | 事实预调研：explore 之前由一个只读子 agent 针对一个主题或云舟任务取证，带编号的事实写入变更根目录的 `research.md`；只写事实，不推荐方案，不写云舟 | `/opsx:research` |
| `openspec-technical-review`    | 编码前多维度技术评审门禁（含 `shared/` 规则事实源、roles、hook、workflow） | `/opsx:review` |
| `openspec-change-overview` | 变更总览：文档地图 / 端到端流程 / 字段变更台账 / 规则条件可追溯矩阵；由一个子 agent 生成，主会话只接收结论 | `/opsx:overview` |
| `openspec-code-quality`    | 实现后双轴独立评审：同一固定基线并行跑 Standards Review 与 Spec Fidelity Review，汇总按任一轴未闭环 Blocker 阻断；项目配置了 Sonar 时最后扫描本次修改的行 | `/opsx:quality` |
| `openspec-discussion-sync` | OpenSpec 流程内子 agent 讨论结论回流契约与落盘规则 | 无（由主 agent 加载） |
| `openspec-finding-explain` | 为单个 finding 生成业务场景解析文档，解释它对业务意味着什么 | `/opsx:explain` |
| `openspec-ste` | STE 检查在 propose / update / apply / verify 四个卡点默认只阻断禁用别名（`C-R1.11`），非受控通用词（`C-R1.1`）与模糊词（`C-R4.1`）只告警。可在 `openspec/ste.yaml` 单独或同时启用 `block_vocabulary: true` 和 `block_vague: true`，分别阻断 `C-R1.1` 和 `C-R4.1`。含 Claude Code Stop hook（需手动注册） | 无（由四个卡点调用） |
| `openspec-explainer-video` | 按人工要求为含变更模型的变更生成讲解视频：AI 编写分镜，人工签署后用 Manim 渲染配音与中文硬字幕；默认离线 TTS，不进入默认流程。依赖由 `video.mjs doctor` 给出安装指引 | `/opsx:video` |
| `openspec-change-recap` | 完成清单：为已归档变更按新增、修改、删除、修复、没做与遗留列出事项，以实际结果为准；脚本按主题打印跨变更总表。archive 归档后自动生成，由一个子 agent 生成 | `/opsx:recap` |
| `openspec-change-progress` | 进度视图：只读当前项目的 `openspec/`，为每个活跃变更列出分级、阶段、任务勾选数、待决定条数、卡点与下一步命令；阶段推导读取门禁脚本 `facts` 的输出，`--json` 供 agent 读取 | `/opsx:progress` |
| `openspec-autopilot` | 托管：签字后把变更交给本机调度脚本（launchd），按进度规则依次运行 apply、quality、verify、archive；agent 的提问、告警与出口动作（提交与合并、推送）变成飞书决策卡片，用户点选后继续；不代签，不写云舟 | `/opsx:autopilot` |

### 可选 Grill 门禁

需要在项目中记录访谈、签字放行和批量检查时，单独安装 `optional/openspec-grill-policy/`。默认工作流的访谈入口为 `/opsx:grill`。 [安装步骤](docs/grill-quickstart.md)

### 云舟任务评论（3 个）

| skill | 写什么 | 何时 |
|---|---|---|
| `flows-solution-comment` | 需求方案评论：目标、方案对比、选定方案、影响范围、评审结论 | 需求、优化任务实施前 |
| `flows-defect-investigation-comment` | 缺陷排查评论：现象、复现、证据、根因、排除的假设 | 缺陷排查中与修复后 |
| `flows-role-comment` | 研发说明与协作说明，并登记 commit；随云舟插件市场每日自动更新，本仓不修改 | 代码提交后 |

三个 skill 都用 `flows-cli` 读写，先出草稿，用户确认后才发布。归档后经用户确认完成云舟任务的规则见 `skills/openspec-archive-change/shared/yunzhou-task-completion.md`。

### 其他（1 个）

`concurrency-analysis`

## 研发流程

云舟编排的必要判定直接内置于 workflow 与 `skills/openspec-technical-review/shared/phases.md`：按未决项选择 grill/explore，已有共识直接复用，阶段通过需证据，Git 与外部操作单独授权，不额外加载编排 skill。可执行脚本见 `workflow/devops-automation-loop-yunzhou.workflow.js`，参数与用法见 `docs/yunzhou-automation-loop-readme.md`。opencode / Codex / Cursor 等非 Claude Code 环境统一通过 `npx skills` 安装到各自的 skills 目录使用；本仓不再提供 agent 级编排文件（早期的 YAML 形态已废弃）。

`workflow/OpenSpec-AI-研发流程.md` —— OpenSpec + 技术评审门禁的完整研发流程：分级规则、门禁裁决、闭环留痕、签字责任、**门禁产物的 git 归属与生命周期**、门禁强制力边界与部署方法。

规则的事实源划分：**面向人的策略**（分级 / 签字责任 / 强制力边界 / git 生命周期）只写在 `workflow/OpenSpec-AI-研发流程.md`；**面向 agent 的执行规则**（分级判定 / finding 字段 / 闭环验证 / 裁决判定 / apply 签字校验）只写在 `skills/openspec-technical-review/shared/`。其余文件一律引用，不复制 —— 改规则时只改事实源那一处。唯一例外是 `workflow/devops-automation-loop-yunzhou.workflow.js`：workflow 运行时无法读取外部文件，所需的判定口令必须内联在脚本里。

门禁 hook 需在 `~/.claude/settings.json` 注册后才生效，注册方法见该文档「门禁启用与部署」。

## claude/ 专用资产

| 资产 | 说明 | 手动安装位置 |
|---|---|---|
| `commands/opsx/` | opsx 命令组（18 个），调用形式 `/opsx:propose` 等 | `~/.claude/commands/opsx/` |
| `agents/ddd-modeler.md` | DDD 建模 subagent | `~/.claude/agents/` |
| `agents/ddd-architect-claude.md` | DDD 主控 subagent（含子 agent 结论回流规则） | `~/.claude/agents/` |
| `agents/ddd-architect.md` | 同上能力的 opencode 形态（`mode: primary` + permission 白名单） | 按目标 agent 的 agents 目录放置 |

注意：`commands/opsx/` 与 `skills/openspec-*` 是同一套 OpenSpec 能力的两种形态。command 仅 Claude Code 可用，skill 跨平台可用。两者同时安装会出现重复能力，建议按平台择一。

### 关于 vendored 资产的重复

`skills/openspec-{explore,propose,apply-change,update-change,sync-specs,archive-change,verify-change}/SKILL.md` 与 `claude/commands/opsx/{explore,propose,apply,update,sync,archive,verify,ff}.md` 是 OpenSpec CLI 生成的上游副本（`ff` 只有命令形态，没有对应 skill）（skill 侧 frontmatter 标 `generatedBy`，命令侧没有该字段），两两高度重复。**这部分刻意不做去重** —— 改动会在上游升级时产生冲突。

**例外：本仓在其中追加了增强。** 范围是 explore / propose / apply / update / archive / verify 六个 skill、对应的六个命令，再加 `ff` 命令，共 13 个文件；`sync` 的两份保持上游原样。增强内容包括 Phase 1/2 检查点、技术评审门禁校验、STE 与变更模型检查、任务切片与 TDD 纪律、切片证据、基线任务数、归档前置校验、交叉验证 III 核对清单、门禁提示等。其中门禁校验与 STE 处理口径已抽到 `skills/openspec-technical-review/shared/apply-gate-check.md`、`skills/openspec-ste/shared/gate-check.md`，各处只保留引用。增强段落大多带「本仓自加」标注；步骤重新编号这类连带改动没有逐行标注。

**升级 OpenSpec 时**：重新生成会整文件覆盖上述增强。`scripts/test-upstream-additions.mjs`（已接入 `npm test`）为每个增强主题登记了一句锚点原文，覆盖后测试会失败并列出丢失的增强。按列表用 git diff 找回内容，与新版上游合并后再提交。

本仓自建资产（13 个 `openspec-*` 流程增强 skill 与 `grill`/`research`/`review`/`overview`/`quality`/`explain`/`video`/`recap`/`progress`/`autopilot` 十个命令）则严格遵守单一事实源，命令文件均为薄壳。

## 编写规范

`SKILL.md` 的 frontmatter 必须包含：

- `name`：须与所在目录名完全一致，格式 `^[a-z0-9]+(-[a-z0-9]+)*$`
- `description`：1–1024 字符，需足够具体，agent 靠它判断何时加载

不满足则 CLI 无法识别。新建 skill 可用 `npx skills init <name>` 生成模板。

技术参考：[vercel-labs/skills](https://github.com/vercel-labs/skills) · [skills.sh](https://www.skills.sh) · [opencode skills 文档](https://opencode.ai/docs/skills/)
