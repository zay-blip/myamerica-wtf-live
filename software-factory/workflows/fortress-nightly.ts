import inventory from '../lib/fortress-inventory.generated.json'
import { runAgent } from '../lib/agent'
import { traceDrive, readTraceSweep, drain } from '../lib/drive'
import { requireSafePayload } from '../lib/fortress-core'
import { scanRegistryAdvisories } from '../lib/fortress-audit'
import { publishDraft } from '../lib/github'
import { candidates, renderProposal, selectCandidate, type Candidate } from '../lib/reflection'
import { createHash } from 'node:crypto'
import type { Trajectory } from '../lib/trajectory'

async function collect(day: string) {
  'use step'
  const sweep = await readTraceSweep(await traceDrive(), day)
  const { registryPackages, ...counts } = inventory
  const advisory = await scanRegistryAdvisories(registryPackages)
  const audit = { ...counts, ...advisory, traceCount: sweep.inspected, rejectedTraceCount: sweep.rejected }
  requireSafePayload(audit)
  return { audit, choices: candidates(sweep.records) }
}

async function recordSweep(day: string, flags: Trajectory['failed_paths'], complete: boolean) {
  'use step'
  const id = createHash('sha256').update('fortress-sweep:' + day).digest('hex').slice(0, 32)
  await drain(await traceDrive(), day, id, {
    trigger: 'fortress-sweep', failed_paths: flags, unblocking_move: 'none',
    verification_proof: !complete ? 'audit-pending' : flags.length ? 'audit-review-required' : 'audit-cleared',
  })
}

async function propose(day: string, choice: Candidate) {
  'use step'
  await publishDraft(day, current => renderProposal(current, choice))
}

export async function fortressNightly(day: string) {
  'use workflow'
  const { audit, choices } = await collect(day)
  const flags: Trajectory['failed_paths'] = []
  if (audit.routeReviewCount) flags.push('route-review')
  if (audit.dependencyReviewCount || audit.registryAdvisoryCount || audit.registryAuditUnavailable) flags.push('dependency-review')
  if (audit.routeInputFindings || audit.dependencyInputFindings || audit.registryInputFindings || audit.rejectedTraceCount) flags.push('untrusted-input')
  await recordSweep(day, flags, false)
  try {
    const response = await runAgent(
      'Review these defensive inventory counts as cyber auditor. Return exactly CLEAR or REVIEW. Escalate any route, dependency, or untrusted-input finding. Do not suggest or take actions.',
      JSON.stringify(audit), 'cyber-auditor',
    )
    if (response.trim() !== 'CLEAR' && response.trim() !== 'REVIEW') throw new Error('Invalid cyber-auditor decision')
    if (response.trim() === 'REVIEW') flags.push('audit-model-review')
  } catch {
    flags.push('audit-model-review')
    await recordSweep(day, flags, true)
    throw new Error('Fortress cyber-auditor review required')
  }
  await recordSweep(day, flags, true)
  if (!choices.length) return
  const lesson = await runAgent(
    'Rank these observed recovery patterns. Return exactly one observed lesson identifier. Do not return code or commands.',
    JSON.stringify(choices),
  )
  await propose(day, selectCandidate(lesson, choices))
}
