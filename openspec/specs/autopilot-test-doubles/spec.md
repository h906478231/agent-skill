# autopilot-test-doubles Specification

## Purpose
托管测试在写出替身入口后，用预热参数执行一次。预热不运行替身实现，也不写调用记录。首次执行检查不占用计时预算。预热退出码不为 0 时，该用例失败。

## Requirements

### Requirement: 托管测试的替身入口 SHALL 写出后先预热

`scripts/lib/autopilot-doubles.mjs` 写出 `launchctl`、`claude`、`lark-cli` 的 sh 入口后，SHALL 用预热参数执行一次该入口。入口收到预热参数时 SHALL 直接退出，SHALL 不运行替身实现，SHALL 不写调用记录。预热的退出码不为 0 时，用例 SHALL 失败。

#### Scenario: 预热后服务查询不计入首次检查
- **WHEN** 用例「两次查询与一次探测合计超过 5 秒」的两项服务各设 `delayMs` 为 1500
- **THEN** 第一次服务查询在 2000 毫秒之内返回，用例在只读版本探测超时后通过

#### Scenario: 预热不写替身调用记录
- **WHEN** 用例写出 `claude` 替身，调度运行时没有调用 claude
- **THEN** `claude.log` 中没有记录，`claudeCalls()` 的长度为 0

#### Scenario: 全量测试一次通过
- **WHEN** 在本机运行全量 `npm test`
- **THEN** test:autopilot 不再出现「定时服务查询超时（2000 毫秒）」的失败
