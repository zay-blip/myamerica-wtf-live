import { createHash, randomUUID } from 'node:crypto'
import { drain, traceDrive, type TraceStore } from './drive'
import { trajectory, type Trigger } from './trajectory'

// Each SDK retry reuses its observer. A terminal failure is not a retry.
// Never use user data in the task ID or accept a customer-supplied filename.
export function observe(kind: Trigger, task: string = randomUUID(), at = new Date(), store?: TraceStore) {
  const id = createHash('sha256').update(task).digest('hex').slice(0, 32)
  const day = at.toISOString().slice(0, 10)
  let attempts = 0
  return {
    attempt() { attempts++ },
    async finish(ok: boolean) {
      const record = trajectory(kind, Math.max(0, attempts - 1), ok)
      try { await drain(store ?? await traceDrive(), day, id, record) }
      catch { throw new Error('Trace logging failed') }
    },
  }
}
