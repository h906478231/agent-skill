import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import assert from 'node:assert/strict'

// 命令副本只声明入口与适用要点。入口规则从对应的技能加载。
const coupledSkills = {
  "apply": "openspec-apply-change",
  "archive": "openspec-archive-change",
  "explore": "openspec-explore",
  "ff": "openspec-propose",
  "propose": "openspec-propose",
  "update": "openspec-update-change",
  "verify": "openspec-verify-change",
  "quality": "openspec-code-quality",
  "review": "openspec-technical-review",
  "overview": "openspec-change-overview",
  "recap": "openspec-change-recap",
  "explain": "openspec-finding-explain",
  "sync": "openspec-sync-specs"
}

const read = file => readFile(new URL(`../${file}`, import.meta.url), 'utf8')

for (const [command, skill] of Object.entries(coupledSkills)) {
  test(`/opsx:${command} 读取对应技能，避免复制产物排版`, async () => {
    const commandFile = await read(`claude/commands/opsx/${command}.md`)
    assert.ok(commandFile.includes(`skills/${skill}/SKILL.md`))
    assert.match(await read(`skills/${skill}/SKILL.md`), new RegExp(`^name: ${skill}$`, 'm'))
    assert.doesNotMatch(commandFile, /^Technical Review Approved:|^Gate-Verdict:|\| ID \| 严重级别/m)
  })
}

test('实施与验证入口保留准入、测试 Seam、证据和机器裁决', async () => {
  const apply = await read('skills/openspec-apply-change/SKILL.md')
  for (const rule of ['apply-gate-check.md', 'review-write.mjs admit', 'tdd-discipline.md', 'slice-evidence.md', 'ste-lint.mjs', 'change-model.mjs', 'mvp-lock.md', 'opsx diff-check']) {
    assert.ok(apply.includes(rule), rule)
  }
  const verify = await read('skills/openspec-verify-change/SKILL.md')
  for (const rule of ['phase6-verification.md', 'evidence', 'review', 'Spec Fidelity', 'Verify-Verdict', 'opsx verify-publish', 'verification.md']) {
    assert.ok(verify.includes(rule), rule)
  }
})
