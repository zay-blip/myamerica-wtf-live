import assert from 'node:assert/strict'
import test from 'node:test'
import type { Board } from '@vercel/board'
import { claimAsDot, routeToDot } from '../lib/board'

test('Dot receives only an opaque work reference and refuses a different principal', async () => {
  const reference = 'f'.repeat(32)
  let dotPrincipal = 'owner'
  const writes: unknown[] = []
  const board = {
    as(profile: string) {
      return {
        me: async () => ({ principal: profile === 'dot' ? dotPrincipal : 'owner', profile, actor: profile }),
        tasks: { create: async (_channel: string, options: unknown) => {
          writes.push(options)
          return { task: { id: 'task-id' } }
        } },
      }
    },
  } as unknown as Board
  assert.equal(await routeToDot(board, reference), 'task-id')
  assert.deepEqual(writes, [{ text: 'Review restricted work reference ' + reference + ' on the trusted host', for: 'dot', noSync: true, id: reference }])
  dotPrincipal = 'other-owner'
  await assert.rejects(routeToDot(board, reference), /Verify the Dot profile/)
  await assert.rejects(routeToDot(board, 'sensitive@example.invalid'), /opaque work reference/)
  assert.equal(writes.length, 1)
})

test('approval gate ends the claim and a renewal failure stops further operations', async () => {
  const calls: unknown[] = []
  let failRenew = false
  const claim = {
    until: new Date(Date.now() + 240_000).toISOString(),
    async renew(seconds: number) {
      calls.push(['renew', seconds])
      if (failRenew) throw new Error('lost lease')
      return claim
    },
    async block(reason: string, options: unknown) { calls.push(['block', reason, options]) },
    async complete(message: string) { calls.push(['complete', message]) },
  }
  const board = {
    as: (profile: string) => ({ tasks: { claim: async (id: string, options: unknown) => {
      calls.push(['claim', profile, id, options])
      return claim
    } } }),
  } as unknown as Board
  const held = await claimAsDot(board, 'test-task')
  await held.renew()
  await held.pause('deploy')
  await assert.rejects(held.completeStaging(), /Lease expired or ended/)
  assert.deepEqual(calls, [
    ['claim', 'dot', 'test-task', { lease: 300 }], ['renew', 300],
    ['block', 'Owner approval required for deploy', { kind: 'awaiting_approval' }],
  ])
  failRenew = true
  const second = await claimAsDot(board, 'second-task')
  await assert.rejects(second.renew(), /lost lease/)
  await assert.rejects(second.completeStaging(), /Lease expired or ended/)
})
