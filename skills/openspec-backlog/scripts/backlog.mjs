#!/usr/bin/env node
/**
 * 归档后遗留问题清单 CLI 入口（Seam S1）。
 * 零外部依赖，兼容 Node.js >= 16。
 *
 * 子命令：
 *   preview-import          只读预览历史归档中的明确后续处理与技术延期候选
 *   import                  按 stdin JSON 确认写入历史候选（绑定摘要与版本）
 *   list                    只读查询当前清单记录
 *   summary                 只读输出状态统计、到期、待核对、遗漏与业务场景（供 progress.mjs 与入口调用）
 *   audit                   只读对账遗漏登记与未结算修复归档
 *   register                归档后独立登记与修复结果结算（--archive <dir> [--source-mode auto|copy-back]）
 *   recover                 显式恢复缺失记录或未结算修复结果
 *   suggest-groups          为可处理项生成只读分组建议
 *   postpone                继续延期（stdin JSON，必填理由与新提醒条件）
 *   stop                    不再处理（stdin JSON，必填理由）
 *   reopen                  承接取消或移除任务后回到待处理（stdin JSON）
 *   reserve-repair          阶段 1：全批持锁预占（stdin JSON）
 *   release-pending         人工显式确认后 CAS 释放预占（stdin JSON）
 *   commit-repair           阶段 2：核对提案与任务后全批 CAS 转修复中（stdin JSON）
 *   render-proposal-table   渲染转义后的提案「## 来源遗留问题」表格（stdin JSON）
 *   unlock <itemKey>        人工显式解除已退出进程的遗留锁（--confirm-stale [--expected-uuid <uuid>]）
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'

import { BacklogSecurityError } from './lib/security.mjs'
import { BacklogConflictError, BacklogLockError, unlockStaleLock } from './lib/store.mjs'
import {
  auditBacklog,
  buildBacklogSummary,
  commitRepair,
  confirmImport,
  listBacklog,
  previewImport,
  recoverBacklog,
  registerAfterArchive,
  releasePendingRepair,
  renderProposalSourceTable,
  reserveRepair,
  suggestGroups,
  updateDecisionStatus,
} from './lib/workflow.mjs'

const EXIT = Object.freeze({ OK: 0, BLOCKED: 1, ERROR: 2 })
const CLI_ENV = { ...process.env, OPENSPEC_TELEMETRY: '0' }

function parseCliArgs(argv) {
  const positionals = []
  const flags = {}
  const boolFlags = new Set(['--json', '--due-only', '--confirm-stale', '--help', '-h'])
  const valueFlags = new Set([
    '--root', '--today', '--archive', '--source-mode', '--status', '--source',
    '--severity', '--id', '--dimension', '--condition-type', '--repair-change',
    '--expected-uuid', '--request-id',
  ])
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i]
    if (boolFlags.has(tok)) {
      flags[tok] = true
    } else if (valueFlags.has(tok)) {
      if (i + 1 >= argv.length) throw new Error(`参数 ${tok} 缺少取值`)
      flags[tok] = argv[++i]
    } else if (tok.startsWith('--')) {
      throw new Error(`不支持的参数：${tok}`)
    } else {
      positionals.push(tok)
    }
  }
  return { positionals, flags }
}

/**
 * 定位规划库根（D2）：
 * 优先使用 --root；未传时先查 openspec list --json，若存在活跃变更则调用 openspec status 优先取 planningHome.root，
 * 无活跃变更或未返回 planningHome 时使用 openspec list 的 root.path，最后回退当前目录。
 */
function resolvePlanningRoot(flagRoot) {
  if (flagRoot) {
    const abs = path.resolve(flagRoot)
    if (!existsSync(path.join(abs, 'openspec'))) {
      throw new Error(`指定规划根下找不到 openspec/ 目录：${abs}`)
    }
    return realpathSync(abs)
  }
  const listed = spawnSync('openspec', ['list', '--json'], {
    encoding: 'utf8',
    env: CLI_ENV,
    timeout: 15000,
    shell: process.platform === 'win32',
  })
  if (listed.status === 0 && listed.stdout) {
    try {
      const parsed = JSON.parse(listed.stdout)
      const firstActive = Array.isArray(parsed?.changes) ? parsed.changes.find(c => c?.name)?.name : null
      if (firstActive) {
        const statusRes = spawnSync('openspec', ['status', '--change', firstActive, '--json'], {
          encoding: 'utf8',
          env: CLI_ENV,
          timeout: 15000,
          shell: process.platform === 'win32',
        })
        if (statusRes.status === 0 && statusRes.stdout) {
          try {
            const st = JSON.parse(statusRes.stdout)
            const homeRoot = st?.planningHome?.root
              || (st?.planningHome?.changesDir ? path.dirname(path.dirname(st.planningHome.changesDir)) : null)
            if (homeRoot && existsSync(path.join(homeRoot, 'openspec'))) return realpathSync(homeRoot)
          } catch { /* fallback to list root below */ }
        }
      }
      const root = parsed?.root?.path
      if (root && existsSync(path.join(root, 'openspec'))) return realpathSync(root)
    } catch { /* fallback below */ }
  }
  const cwd = process.cwd()
  if (existsSync(path.join(cwd, 'openspec'))) return realpathSync(cwd)
  throw new Error('无法定位规划库根（请传入 --root <planningRoot> 或在含 openspec/ 的项目中运行）')
}

function readStdinJson() {
  const raw = readFileSync(0, 'utf8').trim()
  if (!raw) return {}
  return JSON.parse(raw)
}

function renderSummaryText(summary) {
  const { counts, due, pendingChecks, missing, businessConditions, warnings } = summary
  const lines = [
    `遗留问题汇总：待处理 ${counts.pending}、已延期 ${counts.postponed}、修复中 ${counts.fixing}、已解决 ${counts.solved}、不再处理 ${counts.stopped}（无条件 ${counts.noCondition}）`,
  ]
  if (due.length) {
    lines.push('', `到期提醒（${due.length} 项）：`)
    for (const d of due) {
      lines.push(`- ${d.itemKey} [${d.severity}]（${d.reason}）${d.destination && d.destination !== '未建' ? ` [原去向：${d.destination}]` : ''}`)
    }
  }
  if (missing.length) {
    lines.push('', `遗漏登记（${missing.length} 项）：请运行 /opsx:backlog 恢复登记`)
    for (const m of missing) lines.push(`- ${m.itemKey}（${m.source}）`)
  }
  if (pendingChecks.length) {
    lines.push('', `待核对（${pendingChecks.length} 项）：`)
    for (const p of pendingChecks) lines.push(`- ${p.itemKey}：${p.reason}`)
  }
  if (businessConditions.length) {
    lines.push('', `业务场景条件（${businessConditions.length} 项，需结合当前场景人工核对）：`)
    for (const b of businessConditions.slice(0, 10)) lines.push(`- ${b.itemKey}：${b.scenario}`)
    if (businessConditions.length > 10) lines.push(`- 其余 ${businessConditions.length - 10} 项请运行 /opsx:backlog 查看`)
  }
  if (warnings.length) {
    lines.push('', '清单告警：')
    for (const w of warnings) lines.push(`- ${w}`)
  }
  return `${lines.join('\n')}\n`
}

function renderListText(data) {
  if (!data.items.length) return '当前没有符合条件的遗留问题记录。\n'
  const lines = [
    '| 定位键 | 状态 | 级别 | 提醒 | 摘要 |',
    '| --- | --- | --- | --- | --- |',
  ]
  for (const it of data.items) {
    lines.push(`| ${it.itemKey} | ${it.status} | ${it.problem.severity} | ${it.reminderEval.reason} | ${it.problem.summary} |`)
  }
  if (data.warnings.length) {
    lines.push('', '告警：', ...data.warnings.map(w => `- ${w}`))
  }
  return `${lines.join('\n')}\n`
}

function main(argv) {
  const { positionals, flags } = parseCliArgs(argv)
  const [sub, arg1] = positionals
  if (!sub || flags['--help'] || flags['-h']) {
    process.stdout.write(
      '用法：node backlog.mjs <preview-import|import|list|summary|audit|register|recover|suggest-groups|postpone|stop|reopen|reserve-repair|release-pending|commit-repair|render-proposal-table|unlock> [options]\n',
    )
    return EXIT.OK
  }

  const planningRoot = resolvePlanningRoot(flags['--root'])
  const asJson = Boolean(flags['--json'])

  let result
  switch (sub) {
    case 'preview-import':
      result = previewImport(planningRoot, { onlyArchiveDir: flags['--archive'] || null })
      break
    case 'import':
      result = confirmImport(planningRoot, readStdinJson())
      break
    case 'list':
      result = listBacklog(planningRoot, {
        today: flags['--today'],
        status: flags['--status'],
        source: flags['--source'],
        severity: flags['--severity'],
        id: flags['--id'],
        dimension: flags['--dimension'],
        dueOnly: Boolean(flags['--due-only']),
        conditionType: flags['--condition-type'],
        repairChange: flags['--repair-change'],
      })
      if (!asJson) {
        process.stdout.write(renderListText(result))
        return EXIT.OK
      }
      break
    case 'summary':
      result = buildBacklogSummary(planningRoot, { today: flags['--today'] })
      if (!asJson) {
        process.stdout.write(renderSummaryText(result))
        return EXIT.OK
      }
      break
    case 'audit':
      result = auditBacklog(planningRoot, { onlyArchiveDir: flags['--archive'] || null })
      break
    case 'register': {
      if (!flags['--archive']) throw new Error('register 需要 --archive <归档目录路径>')
      result = registerAfterArchive(planningRoot, flags['--archive'], {
        sourceMode: flags['--source-mode'] || 'auto',
        requestId: flags['--request-id'] || null,
      })
      break
    }
    case 'recover':
      result = recoverBacklog(planningRoot, readStdinJson())
      break
    case 'suggest-groups':
      result = suggestGroups(planningRoot, { today: flags['--today'] })
      break
    case 'postpone':
      result = updateDecisionStatus(planningRoot, 'postponed', readStdinJson())
      break
    case 'stop':
      result = updateDecisionStatus(planningRoot, 'stopped', readStdinJson())
      break
    case 'reopen':
      result = updateDecisionStatus(planningRoot, 'pending', readStdinJson())
      break
    case 'reserve-repair':
      result = reserveRepair(planningRoot, readStdinJson())
      break
    case 'release-pending':
      result = releasePendingRepair(planningRoot, readStdinJson())
      break
    case 'commit-repair':
      result = commitRepair(planningRoot, readStdinJson())
      break
    case 'render-proposal-table': {
      const md = renderProposalSourceTable(planningRoot, readStdinJson())
      if (asJson) process.stdout.write(`${JSON.stringify({ markdown: md })}\n`)
      else process.stdout.write(md)
      return EXIT.OK
    }
    case 'unlock': {
      if (!arg1) throw new Error('用法：node backlog.mjs unlock <itemKey> --confirm-stale [--expected-uuid <uuid>] [--root <dir>]')
      result = unlockStaleLock(planningRoot, arg1, {
        confirmStale: Boolean(flags['--confirm-stale']),
        expectedUuid: flags['--expected-uuid'] || null,
      })
      break
    }
    default:
      throw new Error(`未知子命令：${sub}`)
  }

  process.stdout.write(`${JSON.stringify(result, null, asJson ? 2 : 0)}\n`)
  return EXIT.OK
}

try {
  process.exitCode = main(process.argv.slice(2))
} catch (error) {
  const isBlocked = error instanceof BacklogConflictError || error instanceof BacklogLockError || error instanceof BacklogSecurityError
  const payload = {
    error: error.message,
    code: error.code || (isBlocked ? 'BLOCKED' : 'ERROR'),
    ...(error.details ? { details: error.details } : {}),
  }
  process.stderr.write(`${JSON.stringify(payload)}\n`)
  process.exitCode = isBlocked ? EXIT.BLOCKED : EXIT.ERROR
}
