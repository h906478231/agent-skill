#!/usr/bin/env node
/**
 * OpenSpec 统一 CLI 入口（opsx）。
 *
 * 所属：skill openspec-technical-review。零第三方运行时依赖（Node.js >= 16.15）。
 * 子命令：init / status / check-plan / approve / slice-done / finish / cleanup / ci-check。
 * 退出码：0 成功；1 门禁阻断；2 参数或环境错误。
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { randomInt, randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** 退出码常量：成功 / 门禁阻断 / 参数或环境错误。 */
const EXIT = Object.freeze({ OK: 0, BLOCKED: 1, ERROR: 2 })

/** 合法变更名与切片编号正则：禁止路径遍历与空白字符。 */
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/** 合法任务号正则：单行非空标识，防多行模板注入。 */
const SAFE_TASK_ID = /^[A-Za-z0-9._-]+$/

/** `.opsx/state.json` 最大允许体积（64 KiB）。 */
const STATE_MAX_BYTES = 64 * 1024

/** 与 review-write.mjs 共用的目录锁名称。 */
const LOCK_NAME = '.review-write.lock'

/** 相对本脚本解析同仓库/同安装根内的既有门禁与检查脚本路径。 */
const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const SKILLS_ROOT = path.resolve(SCRIPTS_DIR, '../..')
const REVIEW_WRITE_BIN = path.join(SCRIPTS_DIR, 'review-write.mjs')
const GATE_BIN = path.join(SCRIPTS_DIR, 'implementation-gate.mjs')
const PROGRESS_BIN = path.join(SKILLS_ROOT, 'openspec-change-progress/scripts/progress.mjs')
const STE_LINT_BIN = path.join(SKILLS_ROOT, 'openspec-ste/scripts/ste-lint.mjs')
const CHANGE_MODEL_BIN = path.join(SKILLS_ROOT, 'openspec-change-overview/scripts/change-model.mjs')
const AUTOPILOT_BIN = path.join(SKILLS_ROOT, 'openspec-autopilot/scripts/autopilot.mjs')

/** 禁用 openspec 遥测，避免离线环境阻塞。 */
const CLI_ENV = { ...process.env, OPENSPEC_TELEMETRY: '0' }

/** 带退出码语义的受控错误。 */
class OpsxError extends Error {
  constructor(message, code = EXIT.ERROR) {
    super(message)
    this.code = code
  }
}

/** 校验标识合法性，非法时抛出退出码 2 错误。 */
function assertSafeId(value, label) {
  if (typeof value !== 'string' || !SAFE_ID.test(value)) {
    throw new OpsxError(`非法${label}：${String(value ?? '')}（仅允许字母、数字、点、下划线与短横线）`, EXIT.ERROR)
  }
  return value
}

/** 校验 --task 参数为单行合法标识。 */
function assertSafeTaskId(value) {
  if (typeof value !== 'string' || !SAFE_TASK_ID.test(value)) {
    throw new OpsxError(`非法任务号：${String(value ?? '')}（仅允许单行字母、数字、点、下划线与短横线）`, EXIT.ERROR)
  }
  return value
}

/** 解析项目根目录（优先 --repo，否则向上寻找最近含 openspec/ 或 .git 的目录，兜底 cwd）。 */
function resolveRepoRoot(explicitRepo) {
  if (explicitRepo) {
    const resolved = path.resolve(explicitRepo)
    if (!existsSync(resolved) || !lstatSync(resolved).isDirectory()) {
      throw new OpsxError(`指定仓库目录不存在：${explicitRepo}`, EXIT.ERROR)
    }
    return realpathSync(resolved)
  }
  let cursor = realpathSync(process.cwd())
  while (true) {
    if (existsSync(path.join(cursor, 'openspec')) || existsSync(path.join(cursor, '.git'))) return cursor
    const parent = path.dirname(cursor)
    if (parent === cursor) return realpathSync(process.cwd())
    cursor = parent
  }
}

/**
 * 解析并验证活跃变更真实目录：必须位于 `<repo>/openspec/changes/<change>` 且不是符号链接逃逸或 archive。
 */
function resolveActiveChangeRoot(repoRoot, changeName) {
  assertSafeId(changeName, '变更名')
  if (changeName === 'archive') throw new OpsxError('变更名不能为 archive', EXIT.ERROR)
  const changesDir = path.join(repoRoot, 'openspec', 'changes')
  if (!existsSync(changesDir) || !lstatSync(changesDir).isDirectory()) {
    throw new OpsxError(`未找到活跃变更目录：${changesDir}`, EXIT.ERROR)
  }
  const realChanges = realpathSync(changesDir)
  const target = path.join(realChanges, changeName)
  if (!existsSync(target)) throw new OpsxError(`变更不存在：${changeName}`, EXIT.ERROR)
  const stat = lstatSync(target)
  if (!stat.isDirectory()) throw new OpsxError(`变更路径不是真实目录：${target}`, EXIT.ERROR)
  const realTarget = realpathSync(target)
  if (path.dirname(realTarget) !== realChanges || path.basename(realTarget) === 'archive') {
    throw new OpsxError(`变更目录越出活跃目录边界：${changeName}`, EXIT.ERROR)
  }
  return realTarget
}

/** 返回目录 dev/ino 身份，用于锁内防目录替换核对。 */
function dirIdentity(dir) {
  const st = lstatSync(dir, { bigint: true })
  if (!st.isDirectory()) throw new OpsxError(`不是真实目录：${dir}`, EXIT.ERROR)
  return `${st.dev}:${st.ino}`
}

/** 与 review-write.mjs 同款的目录锁封装：独占创建 `.review-write.lock` 与 owner 标记。 */
function withLock(changeRoot, action) {
  const beforeId = dirIdentity(changeRoot)
  const lockDir = path.join(changeRoot, LOCK_NAME)
  try {
    mkdirSync(lockDir, { mode: 0o700 })
  } catch (err) {
    if (err.code === 'EEXIST') throw new OpsxError(`写入保护被占用：${lockDir}`, EXIT.BLOCKED)
    throw new OpsxError(`创建写入保护失败：${err.message}`, EXIT.ERROR)
  }
  const ownerPath = path.join(lockDir, 'owner')
  const token = `${process.pid} ${randomUUID()}\n`
  let fd
  try {
    fd = openSync(ownerPath, 'wx', 0o600)
    writeFileSync(fd, token)
    closeSync(fd)
    fd = undefined
  } catch (err) {
    if (fd !== undefined) {
      try { closeSync(fd) } catch { /* 保留原始错误 */ }
      try { unlinkSync(ownerPath) } catch { /* 保留原始错误 */ }
    }
    try { rmdirSync(lockDir) } catch { /* 保留原始错误 */ }
    throw new OpsxError(`初始化写入保护失败：${err.message}`, EXIT.ERROR)
  }
  try {
    if (dirIdentity(changeRoot) !== beforeId) {
      throw new OpsxError('取得写入保护时变更目录实例已变化', EXIT.BLOCKED)
    }
    return action()
  } finally {
    if (readFileSync(ownerPath, 'utf8') !== token) {
      throw new OpsxError('无法确认写入保护持有者', EXIT.ERROR)
    }
    unlinkSync(ownerPath)
    rmdirSync(lockDir)
  }
}

/** 同目录临时文件加 rename 原子替换。 */
function atomicWriteFile(filePath, content) {
  const tmp = `${filePath}.tmp.${randomUUID()}`
  try {
    writeFileSync(tmp, content, { flag: 'wx', mode: 0o600 })
    renameSync(tmp, filePath)
  } finally {
    try { unlinkSync(tmp) } catch (err) { if (err.code !== 'ENOENT') throw err }
  }
}

/**
 * 校验并读取 `<changeRoot>/.opsx/state.json`：禁止符号链接、非普通文件或超过 64 KiB。
 * 文件不存在时返回 null。
 */
function readState(changeRoot) {
  const opsxDir = path.join(changeRoot, '.opsx')
  if (!existsSync(opsxDir)) return null
  const dirStat = lstatSync(opsxDir)
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
    throw new OpsxError(`.opsx 目录不能是符号链接或非目录：${opsxDir}`, EXIT.ERROR)
  }
  const statePath = path.join(opsxDir, 'state.json')
  if (!existsSync(statePath)) return null
  const fileStat = lstatSync(statePath)
  if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
    throw new OpsxError(`.opsx/state.json 必须是非符号链接的普通文件：${statePath}`, EXIT.ERROR)
  }
  if (fileStat.size > STATE_MAX_BYTES) {
    throw new OpsxError(`.opsx/state.json 超过 64 KiB 上限（${fileStat.size} bytes）`, EXIT.ERROR)
  }
  let parsed
  try {
    parsed = JSON.parse(readFileSync(statePath, 'utf8'))
  } catch (err) {
    throw new OpsxError(`.opsx/state.json JSON 解析失败：${err.message}`, EXIT.ERROR)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.schemaVersion !== 1) {
    throw new OpsxError('.opsx/state.json 格式或 schemaVersion 无效', EXIT.ERROR)
  }
  return parsed
}

/** 在已持锁前提下校验 `.opsx` 目录安全并原子写入 `.opsx/state.json`。 */
function writeStateUnlocked(changeRoot, state) {
  const body = `${JSON.stringify(state, null, 2)}\n`
  if (Buffer.byteLength(body, 'utf8') > STATE_MAX_BYTES) {
    throw new OpsxError('.opsx/state.json 序列化体积超过 64 KiB 上限', EXIT.ERROR)
  }
  const opsxDir = path.join(changeRoot, '.opsx')
  if (existsSync(opsxDir)) {
    const dirStat = lstatSync(opsxDir)
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
      throw new OpsxError(`.opsx 目录不能是符号链接或非目录：${opsxDir}`, EXIT.ERROR)
    }
  } else {
    mkdirSync(opsxDir, { mode: 0o700 })
  }
  const statePath = path.join(opsxDir, 'state.json')
  if (existsSync(statePath)) {
    const fileStat = lstatSync(statePath)
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
      throw new OpsxError(`.opsx/state.json 必须是非符号链接的普通文件：${statePath}`, EXIT.ERROR)
    }
  }
  atomicWriteFile(statePath, body)
}

/** 调用 review-write.mjs snapshot 获取规划文件哈希与 taskContent 哈希。 */
function capturePlanningSnapshot(changeRoot) {
  const res = spawnSync(process.execPath, [REVIEW_WRITE_BIN, 'snapshot', changeRoot], {
    encoding: 'utf8',
    env: CLI_ENV,
  })
  if (res.status !== 0) {
    throw new OpsxError(`获取规划快照失败：${(res.stderr || res.stdout || '').trim()}`, EXIT.ERROR)
  }
  return JSON.parse(res.stdout)
}

/** 格式化当天 YYYY-MM-DD 日期。 */
function todayDate() {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** 简易选项解析（避免外部依赖，保留位置参数与键值标志）。 */
function parseArgs(argv, valueFlags = new Set(), boolFlags = new Set()) {
  const positionals = []
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (valueFlags.has(token)) {
      const next = argv[++i]
      if (next === undefined) throw new OpsxError(`参数 ${token} 缺少取值`, EXIT.ERROR)
      flags[token] = next
    } else if (boolFlags.has(token)) {
      flags[token] = true
    } else if (token.startsWith('--')) {
      throw new OpsxError(`未知参数：${token}`, EXIT.ERROR)
    } else {
      positionals.push(token)
    }
  }
  return { positionals, flags }
}

/** 封装 `opsx init <change> [--task <id>] [--repo <dir>]`。 */
function cmdInit(argv) {
  const { positionals, flags } = parseArgs(argv, new Set(['--task', '--repo']))
  if (positionals.length !== 1) {
    throw new OpsxError('用法：opsx init <change> [--task <id>] [--repo <dir>]', EXIT.ERROR)
  }
  const changeName = assertSafeId(positionals[0], '变更名')
  if (changeName === 'archive') throw new OpsxError('变更名不能为 archive', EXIT.ERROR)
  const taskId = flags['--task'] !== undefined ? assertSafeTaskId(flags['--task']) : null
  const repoRoot = resolveRepoRoot(flags['--repo'])

  const changesDir = path.join(repoRoot, 'openspec', 'changes')
  mkdirSync(changesDir, { recursive: true })
  const changeDir = path.join(changesDir, changeName)
  if (existsSync(changeDir)) {
    throw new OpsxError(`变更已存在：${changeName}`, EXIT.ERROR)
  }

  // 优先调用原生 openspec new change（禁用 shell: true）；若本机无 openspec 则降级直接建骨架。
  const cliRes = spawnSync('openspec', ['new', 'change', changeName], {
    cwd: repoRoot,
    env: CLI_ENV,
    encoding: 'utf8',
  })
  if (cliRes.error && cliRes.error.code === 'ENOENT') {
    mkdirSync(changeDir, { recursive: true })
    writeFileSync(
      path.join(changeDir, '.openspec.yaml'),
      `schema: spec-driven\ncreated: ${todayDate()}\n`,
      'utf8'
    )
  } else if (cliRes.status !== 0) {
    throw new OpsxError(`openspec new change 失败：${(cliRes.stderr || cliRes.stdout || '').trim()}`, EXIT.ERROR)
  }

  const changeRoot = resolveActiveChangeRoot(repoRoot, changeName)
  // 在 .openspec.yaml 写入 opsx_managed: true，防止受管变更缺失 state.json 时静默降级。
  const metaPath = path.join(changeRoot, '.openspec.yaml')
  const metaRaw = existsSync(metaPath)
    ? readFileSync(metaPath, 'utf8')
    : `schema: spec-driven\ncreated: ${todayDate()}\n`
  const metaWithFlag = /^opsx_managed:/m.test(metaRaw)
    ? metaRaw
    : `${metaRaw.trimEnd()}\nopsx_managed: true\n`
  atomicWriteFile(metaPath, metaWithFlag)

  // 生成增强骨架 proposal.md（含任务号、摘要行、第一性原理分析区块）与初始 design.md（含方案对比骨架）。
  const taskLine = taskId ? `云舟任务：${taskId}\n\n` : ''
  const proposalPath = path.join(changeRoot, 'proposal.md')
  if (!existsSync(proposalPath)) {
    writeFileSync(
      proposalPath,
      `> 一句话：<简述本次变更解决的问题与交付成果>\n\n${taskLine}## Why\n\n<说明问题背景与业务痛点>\n\n## 第一性原理分析\n\n### 表面需求 vs 底层问题\n\n- 表面需求：<描述>\n- 底层问题：<描述>\n\n### 基本约束\n\n- <不可绕过的约束>\n\n### 必要性验证\n\n- 必要性结论：<必须做 / 暂缓>\n\n## What Changes\n\n1. <核心改动>\n\n## Capabilities\n\n### New Capabilities\n\n- <能力名>\n\n## Impact\n\n- <影响模块与测试范围>\n`,
      'utf8'
    )
  }

  const designPath = path.join(changeRoot, 'design.md')
  if (!existsSync(designPath)) {
    writeFileSync(
      designPath,
      `## Context\n\n<上下文>\n\n## Goals / Non-Goals\n\n**Goals:**\n- <目标>\n\n**Non-Goals:**\n- <非目标>\n\n## 候选方案交叉验证矩阵\n\n| 维度 | 方案 MVP（推荐） | 方案 B |\n|---|---|---|\n| 成本 | <评估> | <评估> |\n\n### 推荐方案及决策依据\n\n- **推荐**：方案 MVP（方案类型为 MVP）。\n\n## Decisions\n\n- <关键决策>\n\n## 测试 Seam 决策\n\n- <公共边界与测试分类>\n`,
      'utf8'
    )
  }

  const snap = capturePlanningSnapshot(changeRoot)
  withLock(changeRoot, () => {
    writeStateUnlocked(changeRoot, {
      schemaVersion: 1,
      changeName,
      taskId,
      tier: null,
      planningHashes: snap.planning,
      taskContentHash: snap.taskContent,
      approval: null,
      slices: {},
    })
  })
  process.stdout.write(JSON.stringify({ ok: true, change: changeName, changeRoot, taskId }) + '\n')
  return EXIT.OK
}

/** 封装 `opsx status [change] [--json] [--repo <dir>]`，复用 progress.mjs。 */
function cmdStatus(argv) {
  const { positionals, flags } = parseArgs(argv, new Set(['--repo']), new Set(['--json']))
  if (positionals.length > 1) {
    throw new OpsxError('用法：opsx status [change] [--json] [--repo <dir>]', EXIT.ERROR)
  }
  const changeName = positionals[0] ? assertSafeId(positionals[0], '变更名') : null
  const repoRoot = resolveRepoRoot(flags['--repo'])

  // 若指定了单变更，按 JSON 读取后过滤输出，避免重复实现推导规则。
  const wantJson = Boolean(flags['--json'])
  const runProgress = (extraArgs) =>
    spawnSync(process.execPath, [PROGRESS_BIN, ...extraArgs], {
      cwd: repoRoot,
      env: CLI_ENV,
      encoding: 'utf8',
    })

  const baseArgs = (wantJson || changeName) ? ['--json'] : []
  let res = runProgress(baseArgs)
  // 当从源码仓直接运行且默认门禁位于项目检出内时，若 ~/.tigger/skills 已安装则委托可信安装副本。
  const installedGate = path.join(homedir(), '.tigger/skills/openspec-technical-review/scripts/implementation-gate.mjs')
  if (res.status !== 0 && existsSync(installedGate) && (res.stderr || res.stdout).includes('安装来源无法核验')) {
    res = runProgress([...baseArgs, '--gate', installedGate])
  }
  if (res.status !== 0) {
    throw new OpsxError((res.stderr || res.stdout || 'progress.mjs 执行失败').trim(), EXIT.ERROR)
  }

  if (!changeName) {
    process.stdout.write(res.stdout)
    return EXIT.OK
  }
  const parsed = JSON.parse(res.stdout)
  const item = (parsed.active || []).find(entry => entry.change === changeName)
  if (!item) {
    throw new OpsxError(`未找到活跃变更：${changeName}`, EXIT.ERROR)
  }
  if (wantJson) {
    process.stdout.write(`${JSON.stringify(item, null, 2)}\n`)
  } else {
    process.stdout.write(
      `变更：${item.change} | 分级：${item.tier ?? '未判定'} | 阶段：${item.stage} | 任务：${item.tasks.done}/${item.tasks.total} | 下一步：${item.next}\n`
    )
  }
  return EXIT.OK
}

/** 识别 design.md 是否标注 MVP 方案且未命中升级信号。 */
function detectMvpSignals(proposalText, designText) {
  const isMvp = /方案\s*MVP|MVP\s*方案|方案类型为\s*MVP/i.test(designText)
  if (!isMvp) return { isMvp: false, signals: [] }
  // 若 design.md 已显式声明「未命中升级信号」，尊重显式结论；否则按新增行为关键词保守检测。
  if (/未命中升级信号|升级信号[：:]\s*无/.test(designText)) {
    return { isMvp: true, signals: [] }
  }
  const combined = `${proposalText}\n${designText}`
  const checks = [
    ['concurrency', /异步|MQ|并发消费|重试|幂等|状态机|目录锁|原子锁/],
    ['security', /租户隔离|权限判定|敏感数据|对外开放接口|用户上传|防代签/],
    ['database', /新建表|唯一索引|修改字段类型/],
    ['performance', /批量.*(?:1\s*万|10000)|大数据量/],
    ['architecture', /新增跨模块依赖|新建模块/],
  ]
  const signals = checks.filter(([, re]) => re.test(combined)).map(([dim]) => dim)
  return { isMvp: true, signals }
}

/** 封装 `opsx check-plan <change> [--repo <dir>]`：串联必填区块、STE、change-model 与无信号 MVP 分级。 */
function cmdCheckPlan(argv) {
  const { positionals, flags } = parseArgs(argv, new Set(['--repo']))
  if (positionals.length !== 1) {
    throw new OpsxError('用法：opsx check-plan <change> [--repo <dir>]', EXIT.ERROR)
  }
  const changeName = assertSafeId(positionals[0], '变更名')
  const repoRoot = resolveRepoRoot(flags['--repo'])
  const changeRoot = resolveActiveChangeRoot(repoRoot, changeName)

  // 若存在 .opsx/state.json，先行校验其合法性（非软链接、≤ 64 KiB、有效 JSON）。
  const existingState = readState(changeRoot)

  const proposalPath = path.join(changeRoot, 'proposal.md')
  const designPath = path.join(changeRoot, 'design.md')
  const issues = []
  if (!existsSync(proposalPath) || !readFileSync(proposalPath, 'utf8').trim()) {
    issues.push('缺少或为空：proposal.md')
  }
  if (!existsSync(designPath) || !readFileSync(designPath, 'utf8').trim()) {
    issues.push('缺少或为空：design.md')
  }
  if (issues.length) {
    process.stderr.write(`规划检查未通过：\n- ${issues.join('\n- ')}\n`)
    return EXIT.BLOCKED
  }

  const proposalText = readFileSync(proposalPath, 'utf8')
  const designText = readFileSync(designPath, 'utf8')
  if (!proposalText.includes('第一性原理分析')) issues.push('proposal.md 缺少「第一性原理分析」区块')
  if (!designText.includes('推荐方案')) issues.push('design.md 缺少「推荐方案」区块')

  // 运行 STE 检查（禁用 shell: true）。
  const steRes = spawnSync(process.execPath, [STE_LINT_BIN, 'check', changeRoot, '--repo', repoRoot], {
    cwd: repoRoot,
    env: CLI_ENV,
    encoding: 'utf8',
  })
  if (steRes.status === 2) {
    throw new OpsxError(`ste-lint 执行错误：${(steRes.stderr || steRes.stdout).trim()}`, EXIT.ERROR)
  }
  if (steRes.status !== 0) {
    issues.push(`STE 检查存在阻断项：${(steRes.stdout || steRes.stderr).trim()}`)
  }

  // 运行 change-model 检查（禁用 shell: true）。
  const cmRes = spawnSync(process.execPath, [CHANGE_MODEL_BIN, 'check', changeRoot, '--repo', repoRoot], {
    cwd: repoRoot,
    env: CLI_ENV,
    encoding: 'utf8',
  })
  if (cmRes.status === 2) {
    throw new OpsxError(`change-model 检查执行错误：${(cmRes.stderr || cmRes.stdout).trim()}`, EXIT.ERROR)
  }
  if (cmRes.status !== 0) {
    issues.push(`change-model 检查存在阻断项：${(cmRes.stdout || cmRes.stderr).trim()}`)
  }

  if (issues.length) {
    process.stderr.write(`规划检查未通过：\n- ${issues.join('\n- ')}\n`)
    return EXIT.BLOCKED
  }

  const { isMvp, signals } = detectMvpSignals(proposalText, designText)
  const exemptMvp = isMvp && signals.length === 0
  if (exemptMvp) {
    const overviewPath = path.join(changeRoot, 'overview.md')
    if (!existsSync(overviewPath)) {
      const overview = `> 本文件由 \`opsx check-plan\` 写入分级行，完整总览可按需运行 \`/opsx:overview ${changeName}\` 生成。\n> 事实源：proposal.md / design.md / specs/*/spec.md / tasks.md / review-summary.md。\n> 分级：方案类型 MVP；升级信号：无 ｜ 判定人：opsx check-plan ｜ 日期：${todayDate()} ｜ 依据：方案标为 MVP 且未命中升级信号\n`
      atomicWriteFile(overviewPath, overview)
    }
  }

  const snap = capturePlanningSnapshot(changeRoot)
  withLock(changeRoot, () => {
    const base = existingState ?? {
      schemaVersion: 1,
      changeName,
      taskId: null,
      tier: null,
      planningHashes: {},
      taskContentHash: null,
      approval: null,
      slices: {},
    }
    writeStateUnlocked(changeRoot, {
      ...base,
      tier: isMvp ? 'MVP' : base.tier,
      planningHashes: snap.planning,
      taskContentHash: snap.taskContent,
    })
  })

  const next = exemptMvp ? `/opsx:apply ${changeName}` : `/opsx:review ${changeName}`
  process.stdout.write(
    JSON.stringify({ ok: true, change: changeName, tier: isMvp ? 'MVP' : null, signals, exempt: exemptMvp, next }) + '\n'
  )
  return EXIT.OK
}

/** 调用 review-write.mjs plan-check --pre-sign 核对评审结论、条件状态、无待完成撤销与已评审规划输入。 */
function runPreSignPlanCheck(changeRoot) {
  const res = spawnSync(process.execPath, [REVIEW_WRITE_BIN, 'plan-check', changeRoot, '--pre-sign'], {
    encoding: 'utf8',
    env: CLI_ENV,
  })
  let parsed = null
  try { parsed = JSON.parse(res.stdout || '{}') } catch { /* 下方统一处理非 JSON 错误 */ }
  if (!parsed || parsed.command !== 'plan-check') {
    throw new OpsxError(`plan-check --pre-sign 执行失败：${(res.stderr || res.stdout || '').trim()}`, EXIT.BLOCKED)
  }
  if (!parsed.applicable) {
    throw new OpsxError('未找到 review-summary.md，不能执行 opsx approve', EXIT.BLOCKED)
  }
  if (parsed.verdict === 'BLOCKED' || (Array.isArray(parsed.issues) && parsed.issues.length > 0)) {
    throw new OpsxError(`评审前置核对未通过：${(parsed.issues || []).join('；') || 'BLOCKED'}`, EXIT.BLOCKED)
  }
  return parsed
}

/** 比较两份快照的规划文件哈希、任务内容哈希与 review-summary.md 哈希是否完全一致。 */
function snapshotsMatchForApproval(a, b) {
  const keysA = Object.keys(a.planning).sort()
  const keysB = Object.keys(b.planning).sort()
  if (keysA.length !== keysB.length) return false
  if (!keysA.every((k, i) => k === keysB[i] && a.planning[k] === b.planning[k])) return false
  if (a.taskContent !== b.taskContent) return false
  if (a.reports['review-summary.md'] !== b.reports['review-summary.md']) return false
  return true
}

/** 直接从控制终端 /dev/tty 展示提示并读取一行确认码，不经管道读取。 */
function promptOnTty(promptText) {
  let fd
  try {
    fd = openSync('/dev/tty', 'r+')
  } catch {
    throw new OpsxError('无法打开控制终端 /dev/tty；请在真实交互终端中运行 opsx approve', EXIT.BLOCKED)
  }
  try {
    writeFileSync(fd, promptText, 'utf8')
    const chunks = []
    const buf = Buffer.alloc(1)
    while (true) {
      const n = readSync(fd, buf, 0, 1, null)
      if (n === 0) break
      if (buf[0] === 0x0a) break // LF
      if (buf[0] === 0x0d) continue // CR
      chunks.push(Buffer.from(buf))
      if (chunks.length >= 128) break
    }
    return Buffer.concat(chunks).toString('utf8').trim()
  } finally {
    closeSync(fd)
  }
}

/** 将 review-summary.md 最后一个行首 `Technical Review Approved:` 行的签字值替换为批准人与日期。 */
function updateSummarySignature(summaryText, approver) {
  const lines = summaryText.split('\n')
  let targetIdx = -1
  for (let i = 0; i < lines.length; i++) {
    if (/^[-*>\s]*Technical Review Approved:/.test(lines[i])) targetIdx = i
  }
  if (targetIdx === -1) {
    throw new OpsxError('review-summary.md 缺少行首 Technical Review Approved: 签字行', EXIT.BLOCKED)
  }
  const prefixMatch = /^([-*>\s]*Technical Review Approved:)/.exec(lines[targetIdx])
  lines[targetIdx] = `${prefixMatch[1]} ${approver} ${todayDate()}`
  return lines.join('\n')
}

/**
 * 封装 `opsx approve <change> [--repo <dir>]`：
 * 仅支持真实终端 TTY 4 位确认码；输入期间不持锁；确认后在 .review-write.lock 内做 plan-check --pre-sign 与快照 CAS，
 * 固定按先 review-summary.md 后 .opsx/state.json 顺序原子提交。
 */
function cmdApprove(argv) {
  const { positionals, flags } = parseArgs(argv, new Set(['--repo']))
  if (positionals.length !== 1) {
    throw new OpsxError('用法：opsx approve <change> [--repo <dir>]', EXIT.ERROR)
  }
  const changeName = assertSafeId(positionals[0], '变更名')
  const repoRoot = resolveRepoRoot(flags['--repo'])
  const changeRoot = resolveActiveChangeRoot(repoRoot, changeName)

  // 非交互终端直接拒绝（退出码 1），不改任何文件。
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stderr.write(
      `拒绝非交互终端调用：请由负责人在真实交互终端中运行：\n  opsx approve ${changeName}\n`
    )
    return EXIT.BLOCKED
  }

  // 阶段 1（不持有 .review-write.lock）：校验 state.json 合法性、执行 plan-check --pre-sign 并固定展示快照。
  const existingState = readState(changeRoot)
  const preCheck = runPreSignPlanCheck(changeRoot)
  const displaySnap = capturePlanningSnapshot(changeRoot)

  const digestSummary = Object.entries(displaySnap.planning)
    .filter(([, sha]) => sha !== null)
    .map(([file, sha]) => `  - ${file}: ${sha.slice(0, 12)}`)
    .join('\n')
  const confirmRowsNote = preCheck.rowsToConfirm?.length
    ? `\n已核对的签字前条件落点/规划登记：${preCheck.rowsToConfirm.length} 条\n`
    : ''
  const code = String(randomInt(1000, 10000))
  const answer = promptOnTty(
    `变更：${changeName}\n分级：${existingState?.tier ?? 'MVP'}\n规划文件摘要：\n${digestSummary}\n任务内容哈希：${String(displaySnap.taskContent || '').slice(0, 12)}${confirmRowsNote}\n请输入 4 位确认码 ${code} 完成批准：\n`
  )
  if (answer !== code) {
    throw new OpsxError('确认码不匹配，已取消批准', EXIT.BLOCKED)
  }

  // 阶段 2（确认码匹配后获取 .review-write.lock）：锁内重跑 plan-check --pre-sign 并与展示快照做 CAS 核对。
  return withLock(changeRoot, () => {
    runPreSignPlanCheck(changeRoot)
    const lockSnap = capturePlanningSnapshot(changeRoot)
    if (!snapshotsMatchForApproval(displaySnap, lockSnap)) {
      throw new OpsxError('等待确认期间规划或评审汇总已变化（CAS 核对失败），请重新运行 opsx approve', EXIT.BLOCKED)
    }

    const gitName = spawnSync('git', ['-C', repoRoot, 'config', 'user.name'], { encoding: 'utf8', env: CLI_ENV })
    const approver = (gitName.stdout || '').trim()
    if (gitName.status !== 0 || !approver) {
      throw new OpsxError('项目未设置 git user.name，无法记录签署人', EXIT.ERROR)
    }

    // 固定双文件写入顺序：先原子替换 review-summary.md，最后原子替换 .opsx/state.json 作为提交点。
    const summaryPath = path.join(changeRoot, 'review-summary.md')
    const updatedSummary = updateSummarySignature(readFileSync(summaryPath, 'utf8'), approver)
    atomicWriteFile(summaryPath, updatedSummary)

    // 故障注入点（仅测试验证两文件写入间中断仍保持失败关闭；不放松任何安全检查）。
    if (process.env.OPSX_FAULT_INJECT === 'after-summary-write') {
      throw new OpsxError('故障注入：已在写入 review-summary.md 后、提交 .opsx/state.json 前中断', EXIT.BLOCKED)
    }

    const baseState = readState(changeRoot) ?? {
      schemaVersion: 1,
      changeName,
      taskId: null,
      tier: 'MVP',
      planningHashes: {},
      taskContentHash: null,
      approval: null,
      slices: {},
    }
    const approvedAt = new Date().toISOString()
    writeStateUnlocked(changeRoot, {
      ...baseState,
      planningHashes: lockSnap.planning,
      taskContentHash: lockSnap.taskContent,
      approval: {
        approver,
        approvedAt,
        method: 'tty',
        planningHashes: lockSnap.planning,
        taskContentHash: lockSnap.taskContent,
      },
    })
    process.stdout.write(JSON.stringify({ ok: true, change: changeName, approver, approvedAt, method: 'tty' }) + '\n')
    return EXIT.OK
  })
}

/** 调用 implementation-gate.mjs fingerprint 取当前 git-tree 实现指纹。 */
function getFingerprint(changeRoot, repoRoot) {
  const res = spawnSync(process.execPath, [GATE_BIN, 'fingerprint', changeRoot, '--repo', repoRoot], {
    cwd: repoRoot,
    env: CLI_ENV,
    encoding: 'utf8',
  })
  if (res.status !== 0) {
    throw new OpsxError(`获取实现指纹失败：${(res.stderr || res.stdout || '').trim()}`, EXIT.ERROR)
  }
  const fp = (res.stdout || '').trim()
  if (!/^git-tree:[0-9a-f]{40,}$/.test(fp)) {
    throw new OpsxError(`实现指纹格式无效：${fp}`, EXIT.ERROR)
  }
  return fp
}

/** 定位 tasks.md 中指定切片的起止行与标题/Seam 元数据。 */
function findSliceSection(tasksText, sliceId) {
  const lines = tasksText.split('\n')
  const headingRe = new RegExp(`^##\\s+Slice\\s+${sliceId.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}(?:\\s*[:：]\\s*(.*))?$`)
  const start = lines.findIndex(line => headingRe.test(line.trim()))
  if (start === -1) {
    throw new OpsxError(`tasks.md 中未找到 Slice ${sliceId}`, EXIT.ERROR)
  }
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i])) { end = i; break }
  }
  const headingMatch = headingRe.exec(lines[start].trim())
  const title = (headingMatch?.[1] || `Slice ${sliceId}`).trim()
  let seam = 'CLI'
  for (let i = start + 1; i < end; i++) {
    const m = /^Seam:\s*(.+)$/.exec(lines[i].trim())
    if (m) { seam = m[1].trim(); break }
  }
  return { lines, start, end, title, seam }
}

/** 获取工作区中非 openspec/ 的变更文件列表，供切片证据展示。 */
function listChangedWorktreeFiles(repoRoot) {
  const res = spawnSync('git', ['-C', repoRoot, 'status', '--porcelain'], { encoding: 'utf8', env: CLI_ENV })
  if (res.status !== 0) return ['(无法读取 git status)']
  const files = (res.stdout || '')
    .split('\n')
    .filter(Boolean)
    .map(line => line.slice(3).trim().replace(/^"(.*)"$/, '$1'))
    .filter(file => file && !file.startsWith('openspec/'))
  return files.length ? files : ['(工作区无未提交实现改动)']
}

/**
 * 封装 `opsx slice-done <change> <sliceId> --cmd "<testCmd>" [--repo <dir>]`：
 * 跑测前取 preFingerprint（不持锁）→ 执行测试校验退出码 0 → 跑测后核对 postFingerprint === preFingerprint
 * → 落盘阶段持 .review-write.lock 严格按 evidence/slice-<id>.md → .opsx/state.json → tasks.md 顺序原子替换。
 */
function cmdSliceDone(argv) {
  const { positionals, flags } = parseArgs(argv, new Set(['--cmd', '--repo']))
  if (positionals.length !== 2 || !flags['--cmd'] || !flags['--cmd'].trim()) {
    throw new OpsxError('用法：opsx slice-done <change> <sliceId> --cmd "<testCmd>" [--repo <dir>]', EXIT.ERROR)
  }
  const changeName = assertSafeId(positionals[0], '变更名')
  const sliceId = assertSafeId(positionals[1], '切片编号')
  const cmd = flags['--cmd']
  const repoRoot = resolveRepoRoot(flags['--repo'])
  const changeRoot = resolveActiveChangeRoot(repoRoot, changeName)

  // 校验 state.json 合法性与切片存在性。
  readState(changeRoot)
  const tasksPath = path.join(changeRoot, 'tasks.md')
  if (!existsSync(tasksPath)) {
    throw new OpsxError(`缺少 tasks.md：${tasksPath}`, EXIT.ERROR)
  }
  const initialTasks = readFileSync(tasksPath, 'utf8')
  const sliceMeta = findSliceSection(initialTasks, sliceId)

  // 跑测前取指纹（不持锁）。
  const preFingerprint = getFingerprint(changeRoot, repoRoot)
  const testRes = spawnSync(cmd, { cwd: repoRoot, shell: true, stdio: 'inherit', env: CLI_ENV })
  if (testRes.error || testRes.signal || testRes.status !== 0) {
    process.stderr.write(`测试命令未通过（exit code ${testRes.status ?? 'signal'}），拒绝写入证据与勾选任务\n`)
    return EXIT.BLOCKED
  }

  // 跑测后重算指纹，防止测试期间工作区被并发修改。
  const postFingerprint = getFingerprint(changeRoot, repoRoot)
  if (postFingerprint !== preFingerprint) {
    process.stderr.write(
      `跑测期间工作区实现指纹发生变化（${preFingerprint} → ${postFingerprint}），拒绝写入证据与勾选任务，请重跑\n`
    )
    return EXIT.BLOCKED
  }

  const changedFiles = listChangedWorktreeFiles(repoRoot)
  const recordedAt = new Date().toISOString()
  const escapedCmd = cmd.replace(/\|/g, '\\|')
  const evidenceBody = `# Slice ${sliceId} 新鲜证据

- Slice: ${sliceId}
- Behavior: ${sliceMeta.title}
- Seam: ${sliceMeta.seam}
- Recorded At: ${recordedAt}
- Fingerprint: ${postFingerprint}
- Fingerprint Source: node implementation-gate.mjs fingerprint ${changeRoot}
- Result: PASS

## 变更文件
${changedFiles.map(file => `- ${file}`).join('\n')}

## 验证命令
| 命令 | 结果 | 摘要 |
|------|------|------|
| \`${escapedCmd}\` | PASS | exit code 0（由 opsx slice-done 自动执行并核对前后指纹一致） |

## 覆盖的验收行为
- Slice ${sliceId}（${sliceMeta.title}）→ \`${cmd}\`

## 剩余风险
- 无

## 豁免记录
| From Fingerprint | To Fingerprint | 变化文件 | 不影响本切片行为的理由 | 判定人 | 日期 |
|------------------|----------------|---------|--------------------|-------|------|
`

  // 落盘阶段持有 .review-write.lock，严格按 evidence → state.json → tasks.md 顺序原子替换。
  withLock(changeRoot, () => {
    const evDir = path.join(changeRoot, 'evidence')
    if (existsSync(evDir)) {
      const st = lstatSync(evDir)
      if (!st.isDirectory() || st.isSymbolicLink()) {
        throw new OpsxError(`evidence 目录不能是符号链接或非目录：${evDir}`, EXIT.ERROR)
      }
    } else {
      mkdirSync(evDir, { mode: 0o755 })
    }
    const evPath = path.join(evDir, `slice-${sliceId}.md`)
    atomicWriteFile(evPath, evidenceBody)

    const currentTasks = readFileSync(tasksPath, 'utf8')
    const { lines, start, end } = findSliceSection(currentTasks, sliceId)
    for (let i = start + 1; i < end; i++) {
      lines[i] = lines[i].replace(/^- \[ \] /, '- [x] ')
    }
    const updatedTasks = lines.join('\n')

    const baseState = readState(changeRoot) ?? {
      schemaVersion: 1,
      changeName,
      taskId: null,
      tier: null,
      planningHashes: {},
      taskContentHash: null,
      approval: null,
      slices: {},
    }
    const nextSlices = {
      ...(baseState.slices && typeof baseState.slices === 'object' ? baseState.slices : {}),
      [sliceId]: { fingerprint: postFingerprint, exitCode: 0, command: cmd, recordedAt },
    }
    writeStateUnlocked(changeRoot, { ...baseState, slices: nextSlices })
    atomicWriteFile(tasksPath, updatedTasks)
  })

  process.stdout.write(
    JSON.stringify({ ok: true, change: changeName, slice: sliceId, fingerprint: postFingerprint, exitCode: 0 }) + '\n'
  )
  return EXIT.OK
}

/** 按 shared/specs-mode.md 读取 `<repoRoot>/openspec/config.yaml` 的顶层 `specs_mode`（默认 tracked）。 */
function readSpecsMode(repoRoot) {
  const cfgPath = path.join(repoRoot, 'openspec', 'config.yaml')
  if (!existsSync(cfgPath)) return 'tracked'
  const raw = readFileSync(cfgPath, 'utf8')
  const match = /^specs_mode:[ \t]*(.*)$/m.exec(raw)
  if (!match) return 'tracked'
  const cleaned = match[1].replace(/\s+#.*$/, '').trim().replace(/^['"]|['"]$/g, '')
  if (cleaned === 'local' || cleaned === 'tracked') return cleaned
  throw new OpsxError(`无效主规格模式配置：${cfgPath} 中 specs_mode 取值为 "${cleaned || 'null'}"（仅允许 local 或 tracked）`, EXIT.ERROR)
}

/** 递归检测目录下是否存在至少一个 `.md` 增量规格文件。 */
function hasDeltaSpecs(changeRoot) {
  const specsDir = path.join(changeRoot, 'specs')
  if (!existsSync(specsDir) || !lstatSync(specsDir).isDirectory()) return false
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (walk(full)) return true
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        return true
      }
    }
    return false
  }
  return walk(specsDir)
}

/**
 * 封装 `opsx finish <change> [--repo <dir>]`：
 * 校验归档前置门禁；local 模式或无增量规格按 not-needed 调用 review-write.mjs archive 并提示 /opsx:recap；
 * tracked 模式存在增量规格时失败关闭退出码 1 并提示运行 /opsx:archive。
 */
function cmdFinish(argv) {
  const { positionals, flags } = parseArgs(argv, new Set(['--repo']))
  if (positionals.length !== 1) {
    throw new OpsxError('用法：opsx finish <change> [--repo <dir>]', EXIT.ERROR)
  }
  const changeName = assertSafeId(positionals[0], '变更名')
  const repoRoot = resolveRepoRoot(flags['--repo'])
  const changeRoot = resolveActiveChangeRoot(repoRoot, changeName)

  // 1. 核对实现阶段归档门禁（双轴评审、切片新鲜证据、verify 报告）。
  const gateRes = spawnSync(process.execPath, [GATE_BIN, 'archive', changeRoot, '--repo', repoRoot], {
    cwd: repoRoot,
    env: CLI_ENV,
    encoding: 'utf8',
  })
  if (gateRes.status === 2) {
    throw new OpsxError(`归档门禁执行错误：${(gateRes.stderr || gateRes.stdout).trim()}`, EXIT.ERROR)
  }
  if (gateRes.status !== 0) {
    process.stderr.write(`归档前置门禁未通过：\n${(gateRes.stdout || gateRes.stderr).trim()}\n`)
    return EXIT.BLOCKED
  }

  // 2. 读取 specs_mode；tracked 且含增量规格时失败关闭交回 /opsx:archive。
  const specsMode = readSpecsMode(repoRoot)
  const deltaExists = hasDeltaSpecs(changeRoot)
  if (specsMode === 'tracked' && deltaExists) {
    process.stderr.write(
      `当前为 tracked 主规格模式且变更含增量规格需同步，已安全退出。请运行：\n  /opsx:archive ${changeName}\n`
    )
    return EXIT.BLOCKED
  }

  // 3. local 模式或无增量规格：经 review-write.mjs archive 原子移动目录。
  const expected = capturePlanningSnapshot(changeRoot)
  const target = path.join(repoRoot, 'openspec', 'changes', 'archive', `${todayDate()}-${changeName}`)
  const reason = specsMode === 'local' ? 'specs_mode: local' : 'no delta specs'
  const archiveRes = spawnSync(process.execPath, [REVIEW_WRITE_BIN, 'archive', changeRoot], {
    cwd: repoRoot,
    env: CLI_ENV,
    input: JSON.stringify({ expected, repo: repoRoot, target, sync: { choice: 'not-needed', reason } }),
    encoding: 'utf8',
  })
  if (archiveRes.status !== 0) {
    process.stderr.write(`归档失败：${(archiveRes.stderr || archiveRes.stdout || '').trim()}\n`)
    return EXIT.BLOCKED
  }

  const archived = JSON.parse(archiveRes.stdout).archived ?? target
  process.stdout.write(
    JSON.stringify({ ok: true, change: changeName, archived, sync: 'not-needed', next: `/opsx:recap ${changeName}` }) + '\n'
  )
  return EXIT.OK
}

/** 递归求目录内最新修改时间戳（不跟随软链接）。 */
function latestMtimeMs(dir) {
  let latest = lstatSync(dir).mtimeMs
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    const st = lstatSync(full)
    if (st.mtimeMs > latest) latest = st.mtimeMs
    if (st.isDirectory() && !st.isSymbolicLink()) {
      const sub = latestMtimeMs(full)
      if (sub > latest) latest = sub
    }
  }
  return latest
}

/** 封装 `opsx cleanup [--days <N>] [--pause "<reason>"] [--repo <dir>]`。 */
function cmdCleanup(argv) {
  const { positionals, flags } = parseArgs(argv, new Set(['--days', '--pause', '--repo']))
  if (positionals.length !== 0) {
    throw new OpsxError('用法：opsx cleanup [--days <N>] [--pause "<reason>"] [--repo <dir>]', EXIT.ERROR)
  }
  const daysRaw = flags['--days'] ?? '14'
  if (!/^\d+$/.test(daysRaw)) {
    throw new OpsxError(`--days 必须为非负整数：${daysRaw}`, EXIT.ERROR)
  }
  const days = Number(daysRaw)
  const pauseReason = flags['--pause']
  const repoRoot = resolveRepoRoot(flags['--repo'])
  const changesDir = path.join(repoRoot, 'openspec', 'changes')
  if (!existsSync(changesDir) || !lstatSync(changesDir).isDirectory()) {
    process.stdout.write('无活跃变更目录。\n')
    return EXIT.OK
  }

  // 尽量复用 progress.mjs 获取阶段与下一步（不可用时降级显示 unknown，不阻断只读扫描）。
  const stageByChange = new Map()
  const prog = spawnSync(process.execPath, [PROGRESS_BIN, '--json'], { cwd: repoRoot, env: CLI_ENV, encoding: 'utf8' })
  if (prog.status === 0) {
    try {
      const parsed = JSON.parse(prog.stdout)
      for (const item of parsed.active || []) stageByChange.set(item.change, item)
    } catch { /* 忽略解析异常 */ }
  }

  const now = Date.now()
  const thresholdMs = days * 86400 * 1000
  const stale = []
  for (const entry of readdirSync(changesDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'archive' || entry.name.startsWith('.')) continue
    const full = path.join(changesDir, entry.name)
    const ageMs = now - latestMtimeMs(full)
    if (ageMs >= thresholdMs) {
      const info = stageByChange.get(entry.name)
      stale.push({
        change: entry.name,
        days: Math.floor(ageMs / (86400 * 1000)),
        stage: info?.stage ?? 'unknown',
        next: info?.next ?? '—',
      })
    }
  }

  if (stale.length === 0) {
    process.stdout.write(`未发现超过 ${days} 天未更新的活跃变更。\n`)
    return EXIT.OK
  }

  process.stdout.write('| 变更 | 未动天数 | 阶段 | 下一步 |\n|---|---:|---|---|\n')
  for (const row of stale) {
    process.stdout.write(`| ${row.change} | ${row.days} | ${row.stage} | ${row.next} |\n`)
  }

  if (pauseReason !== undefined) {
    if (!pauseReason.trim()) throw new OpsxError('--pause 理由不能为空', EXIT.ERROR)
    let failed = false
    for (const row of stale) {
      const res = spawnSync(process.execPath, [AUTOPILOT_BIN, 'pause', row.change, '--reason', pauseReason], {
        cwd: repoRoot,
        env: CLI_ENV,
        encoding: 'utf8',
      })
      if (res.status !== 0) {
        failed = true
        process.stderr.write(`暂缓 ${row.change} 失败：${(res.stderr || res.stdout || '').trim()}\n`)
      }
    }
    return failed ? EXIT.BLOCKED : EXIT.OK
  }
  return EXIT.OK
}

/** 封装 `opsx ci-check [--base <rev>] [--repo <dir>]`。 */
function cmdCiCheck(argv) {
  const { positionals, flags } = parseArgs(argv, new Set(['--base', '--repo']))
  if (positionals.length !== 0) {
    throw new OpsxError('用法：opsx ci-check [--base <rev>] [--repo <dir>]', EXIT.ERROR)
  }
  const base = flags['--base'] ?? 'origin/HEAD'
  const repoRoot = resolveRepoRoot(flags['--repo'])

  // 核对比较基准引用是否存在，缺失时返回退出码 2 并给出明确提示。
  const verifyBase = spawnSync('git', ['-C', repoRoot, 'rev-parse', '--verify', `${base}^{commit}`], {
    encoding: 'utf8',
    env: CLI_ENV,
  })
  if (verifyBase.status !== 0) {
    throw new OpsxError(`缺少比较基准引用：${base}（可通过 --base <rev> 指定有效提交或分支）`, EXIT.ERROR)
  }

  const diffRes = spawnSync('git', ['-C', repoRoot, 'diff', '--name-only', `${base}...HEAD`], {
    encoding: 'utf8',
    env: CLI_ENV,
  })
  if (diffRes.status !== 0) {
    throw new OpsxError(`git diff 失败：${(diffRes.stderr || '').trim()}`, EXIT.ERROR)
  }

  const touchedActive = new Set()
  const touchedArchived = new Set()
  for (const file of (diffRes.stdout || '').split('\n').filter(Boolean)) {
    const archMatch = /^openspec\/changes\/archive\/([^/]+)\//.exec(file)
    if (archMatch) { touchedArchived.add(archMatch[1]); continue }
    const actMatch = /^openspec\/changes\/([^/]+)\//.exec(file)
    if (actMatch && actMatch[1] !== 'archive') touchedActive.add(actMatch[1])
  }

  const issues = []
  const checked = []
  for (const name of touchedActive) {
    const dir = path.join(repoRoot, 'openspec', 'changes', name)
    if (!existsSync(dir)) continue
    const metaPath = path.join(dir, '.openspec.yaml')
    const hasManaged = existsSync(path.join(dir, '.opsx/state.json')) ||
      (existsSync(metaPath) && /^opsx_managed:[ \t]*true[ \t]*$/m.test(readFileSync(metaPath, 'utf8')))
    if (!hasManaged) continue
    checked.push(`active:${name}`)
    const res = spawnSync(process.execPath, [REVIEW_WRITE_BIN, 'verify-approval', dir], { encoding: 'utf8', env: CLI_ENV })
    if (res.status !== 0) {
      let reason = (res.stderr || res.stdout || '').trim()
      try { reason = JSON.parse(res.stdout).reason || reason } catch { /* 保留原文 */ }
      issues.push(`active:${name}: ${reason}`)
    }
  }

  for (const name of touchedArchived) {
    const dir = path.join(repoRoot, 'openspec', 'changes', 'archive', name)
    if (!existsSync(dir)) continue
    const state = readState(dir)
    const metaPath = path.join(dir, '.openspec.yaml')
    const managedFlag = existsSync(metaPath) && /^opsx_managed:[ \t]*true[ \t]*$/m.test(readFileSync(metaPath, 'utf8'))
    if (!state && !managedFlag) continue
    checked.push(`archive:${name}`)
    if (managedFlag && !state) {
      issues.push(`archive:${name}: 受管归档变更缺少 .opsx/state.json`)
      continue
    }
    const sumPath = path.join(dir, 'review-summary.md')
    if (existsSync(sumPath) && (!state?.approval || state.approval.method !== 'tty' || !state.approval.approver)) {
      issues.push(`archive:${name}: .opsx/state.json 缺少有效的终端签署记录`)
    }
  }

  if (issues.length) {
    process.stderr.write(`CI 检查未通过：\n- ${issues.join('\n- ')}\n`)
    return EXIT.BLOCKED
  }
  process.stdout.write(JSON.stringify({ ok: true, base, checked }) + '\n')
  return EXIT.OK
}

function main() {
  const [subcommand, ...rest] = process.argv.slice(2)
  if (!subcommand || subcommand === '--help' || subcommand === '-h') {
    process.stdout.write(
      '用法：opsx <init|status|check-plan|approve|slice-done|finish|cleanup|ci-check> [args...]\n'
    )
    return EXIT.OK
  }
  switch (subcommand) {
    case 'init': return cmdInit(rest)
    case 'status': return cmdStatus(rest)
    case 'check-plan': return cmdCheckPlan(rest)
    case 'approve': return cmdApprove(rest)
    case 'slice-done': return cmdSliceDone(rest)
    case 'finish': return cmdFinish(rest)
    case 'cleanup': return cmdCleanup(rest)
    case 'ci-check': return cmdCiCheck(rest)
    default:
      throw new OpsxError(`未知子命令：${subcommand}`, EXIT.ERROR)
  }
}

try {
  process.exitCode = main()
} catch (err) {
  const code = err instanceof OpsxError ? err.code : EXIT.ERROR
  process.stderr.write(`${err.message}\n`)
  process.exitCode = code
}
