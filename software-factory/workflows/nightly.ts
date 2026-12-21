import { runAgent } from '../lib/agent'
import { traceDrive, readEligible } from '../lib/drive'
import { publishDraft } from '../lib/github'
import { candidates, renderProposal, selectCandidate, type Candidate } from '../lib/reflection'

async function collect(day: string) {
  'use step'
  return candidates(await readEligible(await traceDrive(), day))
}

async function propose(day: string, choice: Candidate) {
  'use step'
  await publishDraft(day, current => renderProposal(current, choice))
}

export async function nightly(day: string) {
  'use workflow'
  const choices = await collect(day)
  if (!choices.length) return
  const response = await runAgent(
    'Review these recovery patterns. Prioritize the most serious repeated failure or verified recovery. Return exactly one observed lesson identifier and nothing else.',
    JSON.stringify(choices),
  )
  await propose(day, selectCandidate(response, choices))
}
