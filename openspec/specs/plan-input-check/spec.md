# plan-input-check Specification

## Purpose
在编码前只读核对规划文件、签字与已核对版本。实施入口以原快照复核输入，证据无法核实时停止。旧版汇总只在可以核实登记先后关系时沿用原核对规则。

## Requirements

### Requirement: review-write plan-check SHALL compare planning inputs with the review record read-only

`skills/openspec-technical-review/scripts/review-write.mjs` SHALL expose a read-only subcommand `plan-check <changeRoot>`. The subcommand SHALL NOT read stdin, SHALL NOT take the write protection, SHALL NOT depend on git, and SHALL NOT write any file. It SHALL use the same functions as `snapshot` and `admit` to read files (`contents`), list `specs/` (`specPaths`), find sections (`section`), read the verdict and the signature (`verdict`, `signed`), and compute the task content SHA-256 (`taskContent`), so that the commands cannot compute different values for the same files.

`plan-check` SHALL write JSON to stdout containing `command: "plan-check"`, `applicable`, `verdict` (`PASS` | `NEED_CONFIRM` | `BLOCKED`), `issues`, `changedFiles` and `rowsToConfirm`. Its exit codes SHALL be:

- `0`: `verdict === 'PASS'`
- `1`: `verdict === 'NEED_CONFIRM'` or `verdict === 'BLOCKED'`, with the JSON still on stdout
- `1` with the reason on stderr and no JSON on stdout: invalid arguments, or the change directory cannot be read as an active change directory

`plan-check` SHALL execute the checks in order:

1. When `<changeRoot>/review-summary.md` does not exist, return `applicable: false`, `verdict: 'PASS'`.
2. Block when the summary has a pending withdrawal, when the last `Gate-Verdict` row is not `READY_FOR_HUMAN_APPROVAL`, or when the signature is blank, using the same rules as `admit`.
3. Read the「评审输入版本」section (heading ending with `评审输入版本`) only up to its first level-3 heading, so that history subsections are not read as the current review input. Require a per-file table with relative paths and 64-character hexadecimal original SHA-256 values. Read the optional `任务内容 SHA-256` and the optional `登记基线序号`. Block when the per-file table is missing or a value is invalid.
4. Build the comparison file set as the union of the files listed in「评审输入版本」and the currently existing `proposal.md`, `design.md`, `tasks.md` and all regular files under `specs/`.
5. Read the 7-column registration table in「定稿与签字后修改」only up to its first level-3 heading. Require strictly increasing positive integer sequence numbers. When `登记基线序号` is non-zero, require a row with that sequence number. Select the rows with a sequence number greater than `登记基线序号`. Block when any selected row has `规划档位 = 方案变更`, even when the file hashes match.
6. Compare the current file hashes with「评审输入版本」. A file present on only one side counts as changed. When `tasks.md` exists on both sides and the original SHA-256 values differ, treat `tasks.md` as unchanged only when「评审输入版本」has a valid `任务内容 SHA-256` equal to the current `taskContent` value. When no file has changed, return `verdict: 'PASS'` without rows to confirm.
7. When a file has changed and the summary has no `登记基线序号`, block, because the rows after the review input cannot be identified.
8. When a file has changed, read the last level-3 subsection of「定稿与签字后修改」whose heading starts with `已核对版本`. Require its file set and per-file SHA-256 to match the current files (with the same `tasks.md` rule as step 6), and require its `已核对登记的最后序号` to equal the last sequence number in the registration table. Block when the subsection is missing, incomplete, or does not match.
9. When all checks pass and a file has changed, return `verdict: 'NEED_CONFIRM'` and `rowsToConfirm` with all 7 cells of each selected row.

`plan-check` SHALL NOT read or check the condition list. `admit` checks the condition status.

#### Scenario: Change without review-summary.md passes immediately
- **WHEN** `plan-check` runs on a change directory that has no `review-summary.md`
- **THEN** it exits with code `0` and returns `applicable: false` and `verdict: "PASS"`

#### Scenario: Signed summary with unchanged planning files passes
- **WHEN** `review-summary.md` has `Gate-Verdict: READY_FOR_HUMAN_APPROVAL`, a non-blank signature, per-file SHA-256 values that match the current files, and no `方案变更` row after `登记基线序号`
- **THEN** `plan-check` exits with code `0` and returns `verdict: "PASS"` with an empty `rowsToConfirm`

#### Scenario: Design-change registration row blocks even when hashes match
- **WHEN** the registration table contains a row after `登记基线序号` with `规划档位 = 方案变更`
- **THEN** `plan-check` exits with code `1` and returns `verdict: "BLOCKED"` naming the row sequence number

#### Scenario: Added or deleted planning file without verified version blocks
- **WHEN** a new file `specs/new-cap/spec.md` exists on disk and is absent from「评审输入版本」and from the last「已核对版本」
- **THEN** `plan-check` exits with code `1` and returns `verdict: "BLOCKED"` listing `specs/new-cap/spec.md` in `changedFiles`

#### Scenario: Legacy summary without verified version blocks on substantive diff
- **WHEN** an older `review-summary.md` has per-file SHA-256 values but no「已核对版本」subsection, and `design.md` differs from「评审输入版本」
- **THEN** `plan-check` exits with code `1` and returns `verdict: "BLOCKED"`

#### Scenario: Invalid registration baseline sequence blocks
- **WHEN** `review-summary.md` states `登记基线序号：5` and the registration table has no row with sequence `5`
- **THEN** `plan-check` exits with code `1` and returns `verdict: "BLOCKED"`

#### Scenario: History input subsections are not read as the current review input
- **WHEN**「评审输入版本」has a level-3 subsection `R1 历史输入` whose table lists a file hash that differs from the current file, and the table before that subsection matches the current files
- **THEN** `plan-check` exits with code `0` and returns `verdict: "PASS"`

#### Scenario: Verified non-design-change diff returns NEED_CONFIRM
- **WHEN** `design.md` changed after the review input, a `条件落点` row after `登记基线序号` records the change, and the last「已核对版本」matches the current files and the last sequence number
- **THEN** `plan-check` exits with code `1` and returns `verdict: "NEED_CONFIRM"` with `rowsToConfirm` containing that row

### Requirement: plan-check SHALL compute the task content SHA-256 with the snapshot function

`plan-check` SHALL compute the task content SHA-256 of `tasks.md` with the `taskContent` function that `snapshot` uses. The change SHALL NOT add a second implementation of the rules in `gate-policy.md` section 5.

#### Scenario: Baseline line and checked top-level tasks keep the task content hash
- **WHEN** `tasks.md` gains a valid baseline task-count line after the `# ` title and top-level tasks change from `- [ ] ` to `- [x] `, while task text and fenced code blocks stay the same
- **THEN** `plan-check` computes the same task content SHA-256 as recorded in「评审输入版本」and returns `verdict: "PASS"` with exit code `0`

#### Scenario: Editing task wording or code-block checkbox changes the task content hash
- **WHEN** a top-level task's acceptance text is edited, or a `- [x] ` line inside a fenced code block changes
- **THEN** the task content SHA-256 differs and `plan-check` treats `tasks.md` as changed

### Requirement: apply-gate-check SHALL invoke plan-check between snapshot and admit

`apply-gate-check.md` SHALL instruct `/opsx:apply` to take `review-write.mjs snapshot <changeRoot>` before selecting how to check the signed summary. The selection SHALL use the same summary version as the snapshot. A current「评审输入版本」section with one valid nonnegative `登记基线序号` outside examples and history, including `0`, SHALL use `plan-check`. For this path, branch on the `plan-check` verdict:

- `PASS`: continue to `admit` with the kept snapshot. `PASS` SHALL NOT count as admission, because only `admit` checks the condition status. Only a change without `review-summary.md` skips `admit`.
- `BLOCKED`: stop, report `issues`, and do not modify the approval line.
- `NEED_CONFIRM`: display `rowsToConfirm` and ask the user to confirm the planning tier of these rows with `AskUserQuestion`. Stop when the user does not confirm. After the confirmation, continue to `admit` with the kept snapshot; do not take a new snapshot.

A verifiable legacy summary without an explicit registration baseline SHALL retain the existing planning check in `technical-review-convergence`: verify the signature, verdict, file set and hashes, and all registrations demonstrably later than the review input. A later design change SHALL block even when hashes match. When a design-change registration exists and its order relative to the corresponding review cannot be established from the existing record, the caller SHALL stop for human review even if the hashes match. With substantive differences and no baseline, stop. When confirmation is required, display the applicable rows. Before any write, use the original snapshot with `admit` to re-check the evidence and conditions.

For the modern path, `plan-check` SHALL return SHA-256 evidence for the exact summary and full set of planning paths and bytes used to decide the result. The caller SHALL match that evidence to the original snapshot before using `PASS` or displaying `NEED_CONFIRM`. Missing paths, missing evidence or any mismatch SHALL stop without refreshing the snapshot or switching paths. A separate before/after read SHALL NOT substitute for this evidence. Final `admit` SHALL still use the original snapshot and retain its task-progress exception.

A malformed or repeated baseline field, unverifiable format, or summary version different from the snapshot SHALL stop. A rejected or unavailable `plan-check` result SHALL NOT switch the caller to the legacy path. The modern path SHALL NOT repeat the manual planning checks; the legacy procedure SHALL have one source in `apply-gate-check.md`.

#### Scenario: PASS with a pending condition fails admission
- **WHEN** `review-summary.md` is signed, the planning files are unchanged, and a condition in the condition list has the status `待处理`
- **THEN** `plan-check` exits with code `0` and returns `verdict: "PASS"`
- **AND** the following `admit` with the kept snapshot exits with code `1`

#### Scenario: Planning or summary change during the confirmation fails admission
- **WHEN** `plan-check` returns `NEED_CONFIRM`, and before `admit` runs the `design.md` body or a displayed registration row changes
- **THEN** `admit` with the snapshot taken before `plan-check` exits with code `1`

#### Scenario: Task checkbox change during the confirmation keeps admission
- **WHEN** `plan-check` returns `NEED_CONFIRM`, and before `admit` runs only a top-level task checkbox in `tasks.md` changes
- **THEN** `admit` with the snapshot taken before `plan-check` exits with code `0`

#### Scenario: apply-gate-check delegates the planning comparison to plan-check
- **GIVEN** the fixed current review input has one valid registration baseline (including `0`)
- **WHEN** `scripts/test-doc-consistency.mjs` inspects `apply-gate-check.md` and `claude/commands/opsx/apply.md`
- **THEN** `apply-gate-check.md` specifies `snapshot`, `plan-check` and `admit` in that order, handles `PASS`, `NEED_CONFIRM` and `BLOCKED`, does not mention `--confirm-token`, writes `admit` in both the `PASS` branch and the `NEED_CONFIRM` branch, and keeps the prohibition on modifying the approval line

#### Scenario: Legacy summary retains the existing planning check
- **WHEN** a signed, verifiable legacy summary has no registration baseline
- **THEN** apply keeps the existing planning check instead of invoking `plan-check`
- **AND** a demonstrably later design-change registration stops apply even when hashes match
- **AND** on success after any required confirmation, `admit` uses the original snapshot before the first write

#### Scenario: Invalid or uncertain summary format stops without fallback
- **WHEN** the current input has a malformed or duplicate baseline, differs from the snapshot, or cannot be classified
- **THEN** apply stops before the first write and does not treat the summary as legacy
- **AND** a `BLOCKED` or unavailable `plan-check` result on the modern path also stops without fallback

#### Scenario: Modern planning result must match the original snapshot
- **WHEN** a modern `plan-check` result lacks the input proof or the proof differs from the original snapshot, even if the files later return to their original contents
- **THEN** apply does not use `PASS` or display `NEED_CONFIRM` and stops without a new snapshot or legacy fallback
- **AND** when proof matches and the applicable checks pass, final `admit` uses the same original snapshot

#### Scenario: Legacy summary with unverified design-change timing stops
- **WHEN** a verifiable legacy summary has a design-change registration and the existing record cannot establish its order relative to the review, even if the planning hashes match
- **THEN** apply stops for human review without treating the registration as earlier or invoking `admit` to proceed
