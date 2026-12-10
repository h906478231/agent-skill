# unified-opsx-cli Specification

## Purpose
定义跨 agent 统一的 `opsx` CLI 入口、`.opsx/state.json` 受管状态结构、终端 `TTY` 防代签批准、切片自动跑测取证与生命周期收口规则。

## Requirements

### Requirement: opsx CLI SHALL reside under skills and expose unified subcommands

`skills/openspec-technical-review/scripts/opsx.mjs` SHALL provide a zero-dependency Node.js CLI wrapping `openspec` and internal gate scripts with subcommands `init`, `status`, `check-plan`, `approve`, `slice-done`, `finish`, `cleanup` and `ci-check`. It SHALL validate `<change>` and `<sliceId>` against `/^[A-Za-z0-9][A-Za-z0-9._-]*$/` with real-directory confinement under `openspec/changes/`, validate `--task` against `/^[A-Za-z0-9._-]+$/`, invoke `openspec` and internal scripts via `execFileSync` argument arrays without `shell: true`, enforce non-symlink regular file and 64 KiB maximum size on `.opsx/state.json`, write `opsx_managed: true` into `.openspec.yaml` on `init`, and register `/^\.opsx\/state\.json$/` in `implementation-gate.mjs` `ARTIFACT_ALLOWLIST`. It SHALL exit with code 0 on success, code 1 on gate blocks, and code 2 on argument or environment errors.

#### Scenario: Initialize change with enhanced scaffold
- **WHEN** an agent runs `opsx init demo-change --task 97425`
- **THEN** `opsx` creates `openspec/changes/demo-change/` with `.openspec.yaml` containing `opsx_managed: true`, `proposal.md` containing `云舟任务：97425`, the summary line placeholder and the first-principles section, plus `.opsx/state.json`

#### Scenario: Invalid identifiers or symlinked state.json are rejected
- **WHEN** a caller supplies `<change>` or `<sliceId>` containing path traversal characters, a multi-line `--task`, or a symlinked or oversized (> 64 KiB) `.opsx/state.json`
- **THEN** `opsx` exits with code 2 without modifying files outside the active change directory

#### Scenario: Check plan runs all planning checks in one call
- **WHEN** an agent runs `opsx check-plan demo-change` on a valid MVP change with no upgrade signals
- **THEN** `opsx` runs required-section validation, STE check and change-model check, records the MVP tier in `.opsx/state.json` and `overview.md`, and exits with code 0

### Requirement: opsx approve SHALL prevent non-interactive agent forgery

`opsx approve <change>` SHALL support only interactive terminal TTY approval in MVP (remote Feishu approval is deferred out of scope). Before acquiring `.review-write.lock`, it SHALL run `review-write.mjs plan-check <changeRoot> --pre-sign` (checking `Gate-Verdict === "READY_FOR_HUMAN_APPROVAL"`, all conditions resolved, no pending withdrawals, and planning matching the reviewed input while skipping the post-sign `signed` check), verify that `process.stdin.isTTY` and `process.stdout.isTTY` are both true, capture the planning snapshot (`planningHashes` and `taskContentHash`), and prompt the user on `/dev/tty` for a random 4-digit confirmation code without holding `.review-write.lock`. Upon code match, it SHALL acquire `.review-write.lock`, re-run `plan-check --pre-sign` and CAS-verify the planning snapshot against the displayed snapshot, and atomically update `Technical Review Approved:` in `review-summary.md` first and `.opsx/state.json` (`approval` with approver, timestamp, `method: "tty"`, `planningHashes`, and `taskContentHash`) last as the commit point.

#### Scenario: Non-TTY shell invocation by agent is rejected
- **WHEN** an agent invokes `opsx approve demo-change` from a non-TTY subprocess
- **THEN** `opsx` exits with code 1 without modifying `.opsx/state.json` or `review-summary.md`, and prints instructions for the human to run `opsx approve demo-change` in an interactive terminal

#### Scenario: Interactive terminal approval binds planning hashes
- **WHEN** a human runs `opsx approve demo-change` in an interactive TTY and enters the displayed 4-digit code while planning matches the reviewed input
- **THEN** `opsx` verifies the snapshot under `.review-write.lock`, writes `review-summary.md` then `.opsx/state.json` with current `planningHashes` and `taskContentHash`, and exits with code 0

#### Scenario: Unreviewed planning edit or pending withdrawal blocks approval
- **WHEN** planning files differ from the reviewed version in `review-summary.md` (or a pending withdrawal exists, or planning changes while waiting for TTY input) and `opsx approve demo-change` runs
- **THEN** `opsx` exits with code 1 without modifying `review-summary.md` or `.opsx/state.json`

#### Scenario: Interrupted two-file approval write fails closed and recovers on retry
- **WHEN** `opsx approve demo-change` terminates after updating `review-summary.md` and before committing `.opsx/state.json`
- **THEN** admission and hooks fail closed with code 1 because `state.approval` is still empty, and re-running `opsx approve demo-change` idempotently completes both files

#### Scenario: Direct Markdown signature edit without matching state record is blocked
- **WHEN** `.opsx/state.json` exists with no valid approval record for the current planning hashes, and an agent edits `review-summary.md` directly to fill `Technical Review Approved:`
- **THEN** admission and `ci-check` reject the change with code 1

### Requirement: opsx slice-done SHALL execute tests and write fresh evidence atomically

`opsx slice-done <change> <sliceId> --cmd "<testCmd>"` SHALL compute `preFingerprint` before executing `<testCmd>` without holding `.review-write.lock`, execute `<testCmd>` and require exit code 0, recompute `postFingerprint` and exit with code 1 if `preFingerprint !== postFingerprint`, and upon match acquire `.review-write.lock` to atomically write `evidence/slice-<sliceId>.md` (recording the verbatim test command, exit code and fingerprint), `.opsx/state.json`, and uncompleted `- [ ]` items in that slice of `tasks.md` in strict order.

#### Scenario: Failing test command blocks slice completion
- **WHEN** `opsx slice-done demo-change 01 --cmd "node --test failing.mjs"` runs and the test exits with non-zero code
- **THEN** `opsx` exits with code 1, does not check off `tasks.md`, and does not mark the slice passed

#### Scenario: Passing test command records fingerprint and checks tasks
- **WHEN** `opsx slice-done demo-change 01 --cmd "node --test passing.mjs"` runs and exits with code 0 while the working tree fingerprint stays unchanged
- **THEN** `opsx` acquires `.review-write.lock`, writes `evidence/slice-01.md` with verbatim command, exit code `0` and fingerprint, updates `.opsx/state.json`, checks off Slice 01 tasks in `tasks.md`, and exits with code 0

#### Scenario: Mid-run workspace modification rejects slice completion
- **WHEN** implementation files change between `preFingerprint` and `postFingerprint` while `<testCmd>` is executing
- **THEN** `opsx` exits with code 1 without writing evidence or checking off `tasks.md`

### Requirement: opsx finish, cleanup and ci-check SHALL close the change lifecycle

`opsx finish <change>` SHALL verify implementation gates and `verification.md`, read `specs_mode` from `<planningHome>/openspec/config.yaml` (defaulting to `tracked`): when `specs_mode` is `local` (or `tracked` with no delta specs under `specs/`), it SHALL invoke `review-write.mjs archive` with `sync: { choice: "not-needed" }` to move the change under `<planningHome>/openspec/changes/archive/YYYY-MM-DD-<change>/` and print `/opsx:recap <change>` guidance; when `specs_mode` is `tracked` and delta specs exist, it SHALL fail closed with exit code 1 without modifying files and instruct the caller to use `/opsx:archive <change>`. `opsx cleanup` SHALL list active changes untouched for at least `--days` days (default 14) and support `--pause <reason>` for batch pausing. `opsx ci-check [--base <rev>]` SHALL default to `origin/HEAD` as the comparison base, validate any active or newly archived `.opsx/state.json` touched in `<base>...HEAD`, and exit with code 2 with a clear error message when the comparison base ref is missing.

#### Scenario: Finish archives completed change in local specs mode
- **WHEN** `specs_mode: local` is set, all gates pass, and `opsx finish demo-change` runs
- **THEN** the change is moved under `openspec/changes/archive/` via `review-write.mjs archive` with `not-needed`, prints `/opsx:recap demo-change` guidance, and exits with code 0

#### Scenario: Finish fails closed in tracked specs mode when delta specs require sync
- **WHEN** `specs_mode: tracked` is active (or omitted) and the change contains `specs/**/*.md` delta specs, and `opsx finish demo-change` runs
- **THEN** `opsx` exits with code 1 without moving the change directory or modifying main specs, and instructs the caller to run `/opsx:archive demo-change`

#### Scenario: Cleanup lists stale changes without modifying by default
- **WHEN** `opsx cleanup --days 14` runs without `--pause`
- **THEN** it prints stale active changes with their progress stage and modifies no files

#### Scenario: ci-check reports missing base ref with exit code 2
- **WHEN** `opsx ci-check` runs in a repository where the default `origin/HEAD` or supplied `--base <rev>` ref does not exist
- **THEN** `opsx` prints a clear message naming the missing ref and exits with code 2
