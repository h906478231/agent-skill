# opsx-artifact-rendering Specification

## Purpose
定义 `opsx` 如何从结构化 JSON 生成技术评审、质量评审和验证报告。规定发布时的输入校验、报告写入与状态更新。规定基线后规划和代码修改的登记条件。

## Requirements

### Requirement: opsx SHALL render review, quality and verification Markdown from structured JSON

`opsx` SHALL provide `review-publish`, `quality-publish` and `verify-publish` subcommands that validate structured JSON input (rejecting payloads > 512 KiB or > 100 findings, unclosed fenced code blocks, and line-leading gate machine keys), escape table pipes and newlines in cell text, render canonical Markdown tables, finding cards and tail-exclusive machine headers, and persist artifacts under a single-layer `.review-write.lock` with `.opsx/state.json` atomically replaced last as the commit point. `review-publish` and `verify-publish` SHALL delegate locked writes (with optional `statePatch`) to `review-write.mjs publish` and `review-write.mjs verify`, and `Review-Conditions-SHA256` SHALL be generated solely by `review-write.mjs verify`.

All three publish commands SHALL default to stdin and reject input beyond 524,288 bytes with exit code 1 before parsing. If `--input <file>` is supported, it SHALL reuse the `readState` `lstatSync` checks for a non-symlink regular file before reading, apply the same byte limit while reading, and reject invalid file inputs with exit code 2 without writing artifacts or state.

`review-publish` SHALL require the `expected` snapshot and registration baseline sequence fixed before review dispatch. `review-write.mjs publish` SHALL compare the planning file set, raw file SHA-256 values, task content SHA-256, and baseline sequence under lock before the first write. The summary SHALL transcribe the fixed input hashes and baseline sequence verbatim. A missing or stale snapshot SHALL cause exit code 1 with no publication.

The CLI SHALL ignore caller-provided verdicts, issue counts, and fingerprints. `review-publish` SHALL derive role verdicts, open counts, and `Gate-Verdict` from findings, ledger, and conditions. `quality-publish` SHALL derive open counts and `Code Review Verdict` from both review axes and obtain the current fingerprint from `implementation-gate.mjs fingerprint`. `verify-publish` SHALL count CRITICAL issues and obtain the applicable implementation fingerprint from `implementation-gate.mjs facts`. It SHALL permit `Verify-Verdict: PASS` only for zero CRITICAL issues and successful fingerprint, evidence freshness, and condition checks, with `review-write.mjs verify` rechecking the fingerprint and conditions under lock.

`.opsx/state.json` SHALL store only finding indexes (`id`, `role`, `severity`, `goalRelation`, `actionCategory`, `status`), verdicts, counts, fingerprints, condition hashes, and bounded structured metadata for change identity, slices, approvals, and updates. Full finding text and rendered report bodies SHALL reside only in Markdown reports. The complete serialized UTF-8 state SHALL fit within 65,536 bytes with 100 findings and 50 total post-baseline update records, including current approval metadata and immutable approval history for distinct approved planning versions in the size test. A state payload over 65,536 bytes SHALL fail with exit code 2 before replacing any artifact or state.

#### Scenario: Publish technical review from role JSON
- **WHEN** `opsx review-publish demo-change` receives valid role findings JSON with its matching dispatch-time `expected` snapshot and 0 open `[目标 N]` Blockers and 1 `[原有]` Blocker
- **THEN** `opsx` renders `review/<role>.md` and `review-summary.md` via `render-markdown.mjs` and delegates locked writing to `review-write.mjs publish` (writing BLOCKED summary first, then reports, final summary, and `.opsx/state.json` last), transcribes the fixed input version and registration baseline sequence, and exits with code 0

#### Scenario: Invalid finding schema is rejected before writing
- **WHEN** `opsx review-publish demo-change` receives JSON missing a trigger scenario or goal relation on a Blocker
- **THEN** `opsx` exits with code 1 and writes no files

#### Scenario: Malicious or malformed Markdown tokens are escaped or rejected
- **WHEN** `opsx review-publish demo-change` receives free text containing `|` or newlines in table cells, or a line starting with `Gate-Verdict:` / `Technical Review Approved:` or an unclosed code fence
- **THEN** `opsx` escapes table cell pipes and newlines to preserve 10 columns, and exits with code 1 without writing when free text contains forbidden line-leading gate keys or unclosed fenced code blocks

#### Scenario: Publish verification report with exact machine headers
- **WHEN** `opsx verify-publish demo-change` receives verification JSON with 0 critical issues and fresh evidence
- **THEN** `opsx` renders candidate `verification.md` without `Review-Conditions-SHA256` and delegates locked persistence to `review-write.mjs verify`, which appends the exact `Review-Conditions-SHA256` header and updates `.opsx/state.json` last

#### Scenario: Publish input beyond the byte limit or from an invalid file is rejected
- **WHEN** an otherwise valid input is 524,288 bytes or 524,289 bytes, or a supplied `--input` path is a symlink or non-regular file
- **THEN** every publish command accepts the byte boundary for valid input and rejects larger input before parsing with exit code 1 for stdin or exit code 2 for file input, rejects a symlink or non-regular file with exit code 2 where file input is supported, and leaves existing artifacts and state unchanged on rejection

#### Scenario: Stale technical review input is rejected before writing
- **WHEN** `review-publish` receives no `expected` snapshot, or the planning file set or contents have changed since the snapshot was fixed
- **THEN** it exits with code 1 before any write and leaves the prior reports and state intact

#### Scenario: Reported verdicts counts and fingerprints are recomputed
- **WHEN** the input reports passage and zero issues despite an open goal Blocker, an open dual-axis Blocker, a CRITICAL issue, or stale evidence, as applicable to the command, and supplies a stale fingerprint
- **THEN** the CLI uses its recomputed counts and applicable fingerprint and does not publish a passing verdict for the failing input

#### Scenario: Managed state stays within the byte limit at configured scale
- **WHEN** the state represents 100 findings, 50 total planning or code update records, and current and historical approval metadata
- **THEN** the serialized state contains only the compact data and fits within 65,536 bytes, while finding text is available in Markdown. A 65,536-byte state is accepted and a 65,537-byte state exits with code 2 before any write

### Requirement: opsx diff-check SHALL unify post-baseline planning and code change accounting

`opsx diff-check <change>` SHALL compare current planning files and working-tree implementation fingerprint against the approved/reviewed baseline in `.opsx/state.json` under explicit confirmation boundaries: for post-implementation code diffs, only script-verified `non-behavioral` and `test-only` diffs MAY auto-record without TTY (rejecting `--tier` overrides that contradict `implementation-gate.mjs classify`), `equivalent` diffs SHALL require `/dev/tty` 4-digit human confirmation, and `behavioral` diffs MAY record non-interactively to require re-review; for post-sign-off planning edits, `opsx diff-check` SHALL record `state.planningUpdates` without preserving prior approval and SHALL require the human owner to re-run `opsx approve <change>` to approve the new planning version.

`diff-check` SHALL capture the planning file set and hashes before computing the planning diff, or the code fingerprint before classification and any TTY confirmation. It SHALL compare the same snapshot or fingerprint under the existing lock before recording either type of update. Drift SHALL cause exit code 1 without changing update records or baselines.

#### Scenario: Test-only edit after quality baseline is auto-recorded
- **WHEN** only files under test paths changed since the quality baseline and `opsx diff-check demo-change` runs
- **THEN** `opsx` verifies the diff via `implementation-gate.mjs classify`, records a `test-only` entry in `.opsx/state.json` without opening a new review round, and exits with code 0

#### Scenario: Behavior-changing edit requires slice update or re-review
- **WHEN** production source files changed with behavioral differences and `opsx diff-check demo-change --tier behavioral` runs
- **THEN** `opsx` marks the change in `.opsx/state.json` as requiring a new task, fresh slice evidence, and incremental quality review

#### Scenario: Diff drift after evaluation is rejected under lock
- **WHEN** planning files change after the diff is evaluated, or implementation files change after code classification or `equivalent` confirmation, before `diff-check` obtains its lock
- **THEN** the lock-time comparison rejects the stale snapshot or fingerprint with exit code 1 and leaves the planning and code update records and baselines intact
