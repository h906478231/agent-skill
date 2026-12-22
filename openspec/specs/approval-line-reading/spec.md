# approval-line-reading Specification

## Purpose
规定 apply 前的签字 hook 如何读取评审汇总中的裁决行与签字行，以及共用样本、测试和规则文本的要求。
## Requirements
### Requirement: The approval hook SHALL read the verdict line and the signature line from the last key line

`skills/openspec-technical-review/hooks/check-review-approval.sh` SHALL read the verdict line only from lines that match `^[-*>\s]*Gate-Verdict[:：]`. It SHALL read the signature line only from lines of the original text that match `^[-*>\s]*Technical Review Approved:`. White space in these patterns SHALL be ASCII white space and the non-ASCII characters in `UNICODE_SPACES` of `scripts/lib/review-approval-samples.mjs`. When more than one line matches a pattern, the hook SHALL use the last matching line. A key in the middle of a line, in backticks, in a table cell, or after other text at the start of the line SHALL NOT make the line a verdict line or a signature line.

The rules for the verdict value and for the signature value SHALL NOT change: the verdict value is the first word of ASCII letters and underscores after the last marker of the line, and the signature value is the text after the last `Technical Review Approved:` of the line and before `签署人`, without white space. The hook SHALL give the same result in the C locale and in a UTF-8 locale.

When no line matches the signature pattern, the hook SHALL deny apply, and the reason SHALL say that the signature line starts at the start of a line.

#### Scenario: Signed signature in the body before a blank signature line
- **WHEN** the body of `review-summary.md` contains the line ``R3 已签字（`Technical Review Approved: tigger`），本轮重走后签字作废。``
- **AND** the last lines of the file are `Gate-Verdict: READY_FOR_HUMAN_APPROVAL` and `Technical Review Approved: __________`
- **THEN** the hook denies apply because the signature line is blank

#### Scenario: Ready verdict of the previous round before a blocked verdict line
- **WHEN** the body of `review-summary.md` contains the line `- Gate-Verdict: READY_FOR_HUMAN_APPROVAL（R3 的裁决）`
- **AND** the human confirmation section contains `Gate-Verdict: BLOCKED` and `Technical Review Approved: tigger 2026-11-08`
- **THEN** the hook denies apply because the verdict is `BLOCKED`

#### Scenario: Quoted signature line before a blank signature line
- **WHEN** the body of `review-summary.md` contains the line `> Technical Review Approved: tigger`
- **AND** the last line of the file is `Technical Review Approved: __________`
- **THEN** the hook denies apply because the signature line is blank

#### Scenario: Blocked verdict of the previous round before a ready verdict line
- **WHEN** the body of `review-summary.md` contains the line `- Gate-Verdict: BLOCKED（R2 的裁决）`
- **AND** the human confirmation section contains `Gate-Verdict: READY_FOR_HUMAN_APPROVAL` and `Technical Review Approved: tigger 2026-11-08`
- **THEN** the hook allows apply

#### Scenario: Signed line after the placeholder
- **WHEN** `review-summary.md` contains the line `Technical Review Approved: __________`
- **AND** the user adds the line `Technical Review Approved: 张三 2026-11-08` at the end of the file
- **THEN** the hook allows apply

#### Scenario: Example in a sentence after a blank signature line
- **WHEN** the line after `Technical Review Approved: __________` is ``签字行写成 `Technical Review Approved: 张三 2026-11-08`。``
- **THEN** the hook denies apply because the signature line is blank

#### Scenario: Signature only in the middle of a line
- **WHEN** the only lines of `review-summary.md` that contain `Technical Review Approved:` are `签字：Technical Review Approved: 张三` and `| Technical Review Approved: 张三 |`
- **THEN** the hook denies apply because the signature line is missing
- **AND** the reason contains `行首`

#### Scenario: Signature line after a full-width space
- **WHEN** a line of `review-summary.md` starts with a full-width space (U+3000) followed by `Technical Review Approved: 张三 2026-11-08`, and no other line matches the signature pattern
- **THEN** the hook allows apply in the C locale and in a UTF-8 locale

#### Scenario: Marker broken by a no-break space
- **WHEN** the only signature-like line is `Technical` followed by a no-break space (U+00A0) and `Review Approved: 张三 2026-10-14`
- **THEN** the hook denies apply because the signature line is missing

### Requirement: The shared samples SHALL contain whole summaries that the hook test and the gate test both run

`scripts/lib/review-approval-samples.mjs` SHALL export summary samples. Each summary sample SHALL contain a name, the lines of one `review-summary.md`, and the expected result that the gate rules give: whether the hook allows apply, the `approval` value and the `gateVerdict` value of `facts`. The expected result SHALL come from the gate rules, not from one of the implementations. The first summary sample SHALL be a signed signature mentioned in the body before a blank signature line.

The file SHALL also export single lines that mention the signature marker but are not signature lines, and signature lines after non-ASCII white space. The single-line groups SHALL be added to the signature samples that both tests already run. The summary samples and the single-line samples SHALL together cover each scenario of the requirement above.

`scripts/test-approval-hook.mjs` SHALL assert the hook result of each summary sample in the C locale and in a UTF-8 locale. `scripts/test-implementation-gate.mjs` SHALL assert the `facts` result of each summary sample, and it SHALL assert that the hook result and the `facts` result agree for each summary sample in both locales.

#### Scenario: New summary sample runs in both tests
- **WHEN** a summary sample is added to `scripts/lib/review-approval-samples.mjs`
- **THEN** `npm run test:hook` and `npm run test:gate` both run it without a change to the test files

#### Scenario: Hook and facts disagree on a summary sample
- **WHEN** the hook allows a summary sample and `facts` reports `blank` or `missing` for it
- **THEN** `npm run test:gate` fails and names the sample

#### Scenario: Expected result differs from the hook
- **WHEN** the hook denies a summary sample whose expected result allows apply
- **THEN** `npm run test:hook` fails and names the sample and the locale

### Requirement: The rule text SHALL state the same reading rule as the hook

`skills/openspec-technical-review/shared/gate-policy.md`「机器可读裁决行」and `skills/openspec-technical-review/shared/apply-gate-check.md` SHALL state the reading rule of the requirement above: the key at the start of the line, and the last matching line. The commands in `apply-gate-check.md` SHALL list all matching lines and SHALL NOT use `grep -m1`.

`skills/openspec-technical-review/SKILL.md` Step 2 item 16 and the summary prompt of `skills/openspec-technical-review/technical-review-gate.workflow.js` SHALL state the rule for the writer of the summary: the human confirmation section is the last section, and a quote of the verdict line or the signature line in the body does not start at the start of a line. The 「签字格式」 section of `workflow/OpenSpec-AI-研发流程.md` SHALL state that the signature key starts the line and the last matching line applies. `scripts/test-doc-consistency.mjs` SHALL assert these texts.

#### Scenario: Apply gate check lists all matching lines
- **WHEN** `apply-gate-check.md` is read
- **THEN** its commands do not contain `grep -m1`
- **AND** its text contains `行首` and `最后一行`

#### Scenario: Writer rule in the review skill and the workflow prompt
- **WHEN** `SKILL.md` Step 2 item 16 and the summary prompt of `technical-review-gate.workflow.js` are read
- **THEN** both state that the human confirmation section is the last section
- **AND** both state that a quote of the verdict line or the signature line in the body does not start at the start of a line

#### Scenario: Rule text removed from one place
- **WHEN** `gate-policy.md` no longer contains `最后一行`
- **THEN** `npm run test:consistency` fails and names the file

### Requirement: Gate and hook SHALL verify state.json approval with legacy fallback

`check-review-approval.sh`、`implementation-gate.mjs` 与 `review-write.mjs` SHALL 共用 Node 入口 `verify-approval`。先核对是否受管，再核对编码前判定。存在 `.opsx/state.json` 即受管；`.openspec.yaml` 声明 `opsx_managed: true` 但缺状态时返回 1，不回退。损坏状态不得按非受管处理。

新版无汇总时 SHALL 只允许已核对的明确免审，且不得存在冲突的评审发布或批准记录。受管免审须核对状态、分级行及当前规划，保持 `approval: null`。准入通过不表示签字。必评缺汇总、判定过期、发布中断或缺应有报告时拒绝。已有汇总不得改用免审。历史无汇总只保留原有 L0、已开工旧 MVP 和已有任务勾选的未分级旧记录例外。

受管必评变更 SHALL 核对有效终端批准、非占位末尾签字、可签字裁决、无待撤销项，新版还核对本次判定和已提交的应审报告、无待执行角色、条件已处理且无需重审。旧受管变更不得降为只查签字行。核对批准中的 `planningHashes` 与 `taskContentHash`，进度变化仍按 `taskContent()` 排除。

签字后改规划正文须重新批准。唯一例外是 `opsx-artifact-rendering` 规定的受管纯修复：从当前真实终端批准到当前任务版本只有连续且可核对的 `auto-verified` 记录，核对原判定、评审凭据、非任务文件集合和内容、任务摘要与登记末版本，无待批或重审。例外只免重复签字，不免首次批准、不改原批准、不豁免其他检查。仅有非方案登记或状态名不够。`verify-approval`、实施、归档、hook 与 `ci-check` SHALL 一致。

仅当无受管标记且无状态时，已有汇总的变更才 SHALL 按原 Markdown 裁决、签字、登记与准入规则核对。新判定仍须与当前规划一致，不自动创建受管状态。

#### Scenario: Legacy change without state.json uses Markdown fallback
- **WHEN** there is no managed marker, `<changeRoot>/.opsx/state.json` does not exist and `review-summary.md` has `Gate-Verdict: READY_FOR_HUMAN_APPROVAL` and `Technical Review Approved: tigger 2026-11-08`
- **THEN** both the hook and `implementation-gate.mjs` treat the change as approved

#### Scenario: Task progress edits after approval remain valid
- **WHEN** `<changeRoot>/.opsx/state.json` has a valid `approval` record with `taskContentHash`, and apply writes the baseline task count line and checks off `- [x] T1.1` in `tasks.md`
- **THEN** both `check-review-approval.sh` (via the shared Node verification entry) and `implementation-gate.mjs` treat the change as approved

#### Scenario: Managed change with forged Markdown line but empty state.json approval is denied
- **WHEN** `<changeRoot>/.opsx/state.json` exists with `approval: null` and `review-summary.md` contains `Technical Review Approved: Codex 记录`
- **THEN** both the hook and `implementation-gate.mjs` deny admission

#### Scenario: Managed change missing state.json fails closed instead of falling back
- **WHEN** `.openspec.yaml` contains `opsx_managed: true`, `<changeRoot>/.opsx/state.json` is missing, and `review-summary.md` contains a non-placeholder `Technical Review Approved:` line
- **THEN** the hook, `implementation-gate.mjs`, `review-write.mjs` and `ci-check` deny admission with exit code 1

#### Scenario: 明确免审不产生批准
- **WHEN** 新版受管 L1 免审，判定和当前规划一致，无汇总、无评审记录且 `approval` 为空
- **THEN** 准入和 hook 通过，不写签字或批准，签字事实仍为缺失

#### Scenario: 受管必评没有汇总
- **WHEN** 受管新判定仅需业务复核，汇总尚不存在
- **THEN** `verify-approval`、hook、实施和归档均拒绝，不把缺汇总认作未启用门禁

#### Scenario: 分级行不能替代发布或批准
- **WHEN** 已有汇总却把分级行改成免审，或汇总可签字但业务报告缺失、发布未提交或仍有待执行专项
- **THEN** 共享入口拒绝准入，保留原有报告和批准记录

#### Scenario: 已登记非方案修改仍须重新批准
- **WHEN** 受管变更签字后为技术评审条件或补任务改了任务正文，确认属于条件落点且登记通过，无须重审
- **THEN** 旧批准和原签字行不能放行，负责人批准当前规划后才允许开工

#### Scenario: 共享批准入口只对已批准的纯修复免重签
- **WHEN** 有效批准后只增已核验的纯代码修复任务，连续登记和其余检查均通过
- **THEN** 实施、归档、hook 与 `ci-check` 的批准检查通过，不修改签字、批准和批准历史
- **AND** 首签缺失、补任务待批、技术条件待批、断链、凭据不符或仍有待执行专项时均拒绝

