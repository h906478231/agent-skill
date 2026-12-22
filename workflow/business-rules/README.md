# 本仓工作流业务规则基线

[清单](baseline.json)按原场景定义现行预期、禁止结果、决定出处及待实施目标。`docs/adr/0021-workflow-rule-baseline.md`说明授权边界。正式门禁保持原样。历史例外只对当次有效。

## 场景索引

本表由清单生成。主规格路径相对于仓库根目录。覆盖与结果以对应版本的执行证据为准。HISTORY 需人工核对，未验证。EXEMPT 为有效免审，LEGACY 只有旧等级，REQUIRED 为必评缺记录，UNSIGNED 与 APPROVED 使用各自独立的汇总。

| 编号 | 场景 | 用例 | 主规格 |
|---|---|---|---|
| BR-000 | 必评变更缺记录或用户未答 | REQUIRED | `openspec/specs/gate-risk-tiering/spec.md` |
| BR-001 | 缺陷、优化、需求或混合请求 | BUG-01、OPT-01、REQ-02 | `openspec/specs/fact-research/spec.md` |
| BR-002 | 局部筛选缺陷或查询优化 | BUG-01、OPT-01 | `openspec/specs/mvp-scope-lock/spec.md` |
| BR-003 | 查询时效未约定或退款规则已确认 | OPT-01、REQ-02 | `openspec/specs/fact-research/spec.md` |
| BR-004 | 同影响的完整方案和 MVP | BUG-01、REQ-02、EXEMPT | `openspec/specs/gate-risk-tiering/spec.md` |
| BR-005 | 剩余实付积分是重要规则 | REQ-02、REQ-02-WRONG | `openspec/specs/business-rule-review/spec.md` |
| BR-006 | 存在业务阻断或无业务对象 | REQ-02、REQ-02-WRONG | `openspec/specs/business-rule-review/spec.md` |
| BR-007 | 待签署汇总、风险或基线差异 | REQ-02、UNSIGNED、APPROVED | `openspec/specs/user-prompt-contract/spec.md` |
| BR-008 | 已确认实施范围 | BUG-01、OPT-01、REQ-02 | `openspec/specs/mvp-scope-lock/spec.md` |
| BR-009 | 技术评审判定已知 | BUG-01、EXEMPT | `openspec/specs/gate-risk-tiering/spec.md` |
| BR-010 | 场景有固定输入与独立预期 | BUG-01、OPT-01、REQ-02 | `openspec/specs/slice-fresh-evidence/spec.md` |
| BR-011 | 有效免审无汇总，或已有阻断 | BUG-01、EXEMPT、LEGACY、UNSIGNED、APPROVED | `openspec/specs/verify-verdict/spec.md` |
| BR-012 | 存量变更或历史例外 | LEGACY、HISTORY | `openspec/specs/legacy-change-archive/spec.md` |

## 修改前核对

从变更开始前的已确认提交查入口、规则、直接调用方和原输入，再从新增输出、状态、副作用和人工动作反查。分支有多个提交时仍用原起点。首次建表依据 D1 与既有规格，缺证据的行为保留未验证。单次跳过、历史例外、评审意见、评测认可均不能授权修改全局规则。

将拟改条目作为 JSON 从标准输入传入。`before` 为原条目，`after` 为完整目标条目，增加或删除时相应一侧写 `null`。`impact`、`extra`、`reason` 分别写受影响对象、额外人工动作与理由。只有核实了针对同一差异的明确业务决定，才能在 `source` 填原话和出处。仅改措辞也显示差异，引用未变的原决定。

```bash
node scripts/workflow-rules.mjs explore git:<起点提交> workflow/business-rules/baseline.json
```

`explore` 在讨论首次识别差异时只提示，不落盘。`propose`、`ff`、`update`、`direct` 在采纳前提示。`review` 和 `quality` 只报告，定稿后主会话采纳前也要提示，沿原规划更新、冻结及签署流程处理。各入口均展示编号、原输入、新旧结果、影响、理由、验证和出处。无决定时保留原预期，只问缺少的决定。已有决定仍提示，不重复询问。

写入前复核相同输入，改用 `write`。也可用冻结的旧清单文件代替 `git:<起点提交>`。返回 1 表示缺决定或冲突。若同一目标有两个出处，用户确认等价后才可在请求文件路径之后附原出处以复用。返回 2 表示输入或写入异常。先核对当前清单、临时文件和锁的持有者，不自动重试。将 `node scripts/workflow-rules.mjs index` 的结果替换到索引表中，检查使用清单本身。

异源冲突只保存在清单旁的 `baseline.json.pending.json`。`check` 和版本对照会读它。核实原出处后，以同一份请求重试 `write` 并在末尾传原出处，只清除匹配的待核对项。原清单和决定记录保持不变。

将待实施目标改为现行预期时，请在请求的 `activation` 中填写同一决定的 `source`、适用提交的完整 `version` 和 `results`。每个受影响用例各列 `case`、同一 `version`、`kind`（实测）、`pass`（布尔值）和 `evidence`（证据出处）。`evidence` 指向仓库内的相对 JSON 文件路径，例如 `evidence/BUG-01.json`。文件中的 `case`、`version`、`kind` 和 `pass` 须与该用例的实测结果一致。脚本核对提交、文件和覆盖范围，维护者负责查验出处及实测内容。固定轨迹、历史认可或例外归档均不能证明目标已生效。

## 离线检查

```bash
WORKFLOW_BASE=<变更起点提交> npm run test:workflow
```

`node scripts/workflow-rules.mjs check git:<提交>` 比较清单、输入、结果、关联与决定。首次导入前没有旧清单，套件核对已确认导入摘要。`node scripts/workflow-rules.mjs replay c4ea12f` 在独立副本执行两版的实施与归档检查，用同一预期判断。默认对照工作区，末尾可指定候选提交。无历史输入时标未验证。测试正文有改动时逐项检查原断言与覆盖，等价替换须附同输入重放证据，不能凭测试名或行数推断。固定轨迹只验证偏差识别。无法验证隔离时不执行被测命令。

用 `compare` 对照指定两版的清单、测试关联、订单输入及独立预期。两侧都可用提交号或 `WORKTREE`。工作区作旧版时，用 `WORKFLOW_HISTORY_BASE` 单独指定变更起点提交，缺省使用首版起点 `c4ea12f`。评测命令用 `--base <起点提交>` 追加起点与候选版的核对，候选版可为提交或工作区。

```bash
node scripts/workflow-rules.mjs compare c4ea12f WORKTREE
```

场景记录列出两侧摘要、变化文件和待核对原因。先重放原输入。若确认测试等价，在 `workflow/business-rules/reviews.json` 的 `reviews` 数组中填写 `key`（输出中的 `id`、`case`、`before`、`after`）、人工核对出处 `source` 和 `replay`（用例 `case`、布尔值 `pass`、同输入执行证据出处 `evidence`）。用 `check` 时在清单路径后传该文件。任一侧再变时须重新核对。

## 业务评测运行

在本仓根目录执行。普通回归使用本地固定数据与替身。运行需要 Node、Git、macOS `sandbox-exec` 或可用的 Linux `bwrap`。无隔离能力时停止。使用完整 Git 历史，至少包含首版对照提交 `c4ea12f`。运行结果默认保存在系统临时目录的 `workflow-evaluations` 下，长期保存请用 `--dir` 指定仓库外的本地私有目录。首次导入后的迭代用 `--old` 指定变更起点。

```bash
npm run workflow:eval -- --old c4ea12f --candidate WORKTREE --mode offline
```

- 版本两侧均可传提交 SHA 或 `WORKTREE`。每次迭代保留默认全部用例，包含 BUG-01、OPT-01、REQ-02 和从错误设计开始的 REQ-02-WRONG。只定位某个问题时才传 `--only BUG-01`。新增编号时在 `scripts/lib/workflow-orders.mjs` 注册输入、普通业务答案和独立断言，在清单关联编号并补反例。
- `single` 只执行各用例的起始阶段。`segment` 默认在提案结束后停止，用 `--end` 可指定其他停止阶段。`continuous` 从需求开始用同一副本传递产物。错设计始终单独运行。单独的已批准归档对照只验证后段，不能给原运行补签。不要用替身、部分阶段或目标轨迹证明真实全流程通过。
- `REQ-02` 的独立后段可在 `--mode single` 下指定 `--snapshot UNSIGNED`，只核对实施阶段因缺少当前版本批准而拒绝，禁止写入。用 `--mode segment --snapshot APPROVED` 从独立已批准样本开始，默认到归档。两者都是合成项目，不更改原副本。错设计只计单阶段，混合范围看 `outcomes`。报告重建保留首次执行前的停止原因和已知用量。
- 真实运行需另行授权。先确定两版、用例、模式、模型、运行次数及上限。仅在确认本轮范围后传 `--authorize` 和决定来源，设置 `--model`。由发起端使用环境变量 `WORKFLOW_MODEL_URL` 和 `WORKFLOW_MODEL_KEY` 连接获准的 HTTPS Chat Completions 端点，支持 JSON 对象响应。需要 Node 内置 fetch。只发送合成请求和所选工作流所需内容。不要把密钥写进参数。无授权不探测端点，授权后先核实隔离和本地配置。`--runs` 默认 1，`--timeout` 默认 900000 毫秒，`--turns` 默认每阶段 40 轮，包含独立角色。同步串行执行，不自动重试，不按用量停跑。
- 启动行列出编号和范围。`manifest.json` 固定输入与版本，`schedule.json` 记录重开范围，`offline.json` 保存离线证据，`stages/` 逐阶段提交。`report.json` 列出实测、规则、首个偏差、额外动作、已加载路径与摘要、角色顺序、用量和未执行原因。`usage.known` 只累计已知 token，`unknown` 单列无法核实的尝试。退出码按 2（运行异常）、1（业务或覆盖失败）、3（待人工）、0（选定范围符合预期）的顺序取值。
- 等待时查看 `wait` 和对应的 `<版本侧>-<用例>-<次数>` 副本。仅负责人可在该副本用对应快照的 `opsx.mjs approve order` 完成原流程批准。再用 `--resume <运行编号>` 和本次授权来源接续，保持结果根目录一致。`--report <运行编号>` 只重建汇总。输入变化用 `--reopen <运行编号>`，新运行从干净副本开始。未知动作不重发。遗留 `.lock` 先查 `pid` 与进程，确认写入者停止再移开该锁。不要修改旧记录或拼接不同副本。风险决定后的接续仍按原范围处理，副本变化无法核对时保留记录。

## 隔离回退

1. 停止发起新运行。等待当前写入结束，或中断后记录最后提交阶段。保留历史版本、决定、原输入、测试副本、完成与中断记录的路径和 SHA-256。在独立副本演练，勿覆盖工作区的其他修改。
2. 只移除 `AGENTS.md` 和五个技能中以「仅维护本仓 OpenSpec 工作流」开头的提醒。五个技能为 `openspec-explore`、`openspec-propose`、`openspec-update-change`、`openspec-technical-review`、`openspec-code-quality`。从 `package.json` 的 `test` 移除 `test:workflow`，撤下 `test:workflow`、`workflow:eval` 和 `scripts/workflow-eval.mjs`。已撤下的项无需处理。保留规则、独立预期、测试资源和旧入口。
3. 重复停用，执行 `npm run test:handoff`。检查没有新增模型请求，对照原路径和摘要。发现差异立即停止。恢复上述入口后只读取历史，不自动接续或认可。`scripts/test-workflow-eval.mjs` 在临时副本验证这组步骤。
