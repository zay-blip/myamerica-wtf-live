import type { Board } from '@vercel/board'
import { requireSafePayload } from './fortress-core'

const lease = 5 * 60 // Hosted team boards cap each grant at five minutes.
const gates = ['deploy', 'database-edit', 'price-edit', 'public-post'] as const
type Restricted = typeof gates[number]

export async function routeToDot(team: Board, reference: string) {
  if (!/^[a-f0-9]{32}$/.test(reference)) throw new Error('Expected an opaque work reference')
  requireSafePayload(reference)
  const owner = team.as('grokbot')
  const [grokbot, dot] = await Promise.all([owner.me(), team.as('dot').me()])
  if (dot.principal !== grokbot.principal || dot.profile !== 'dot') {
    throw new Error('Verify the Dot profile under the same Board principal')
  }
  const { task } = await owner.tasks.create('factory', {
    text: 'Review restricted work reference ' + reference + ' on the trusted host',
    for: dot.actor, noSync: true, id: reference,
  })
  return task.id
}

// Keep the claim token on this host. The worker may only return a staging
// result or stop at the approval gate. It cannot execute a guarded action.
export async function claimAsDot(team: Board, id: string) {
  requireSafePayload(id)
  const dot = team.as('dot')
  let claim = await dot.tasks.claim(id, { lease })
  const deadline = Date.now() + 15 * 60_000
  let active = true

  function assertCurrent() {
    if (!active || Date.now() >= Math.min(Date.parse(claim.until), deadline)) {
      throw new Error('Lease expired or ended')
    }
  }
  return {
    get until() { return claim.until },
    async renew() {
      assertCurrent()
      try {
        claim = await claim.renew(lease)
      } catch (error) {
        active = false
        throw error
      }
      return claim.until
    },
    async pause(action: Restricted) {
      assertCurrent()
      active = false
      if (!gates.includes(action)) throw new Error('Unknown approval request')
      await claim.block('Owner approval required for ' + action, { kind: 'awaiting_approval' })
    },
    async completeStaging() {
      assertCurrent()
      active = false
      await claim.complete('Staging checks passed')
    },
    async release() {
      active = false
      await claim.release()
    },
  }
}
