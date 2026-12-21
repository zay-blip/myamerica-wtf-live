import { start } from 'workflow/api'
import { HookConflictError } from 'workflow/errors'

// The World atomically acquires this project-wide token on admission and
// releases it when the run ends. Multiple cron deliveries cannot overlap.
export const workerOptions = {
  experimental_retention: 0,
  region: 'iad1',
  hook: { token: 'software-factory:production-worker' },
} as const

export async function startWorker(worker: (day: string) => Promise<void>, day: string) {
  try {
    const run = await start(worker, [day], workerOptions)
    return { runId: run.runId, duplicate: false }
  } catch (error) {
    if (HookConflictError.is(error)) return { runId: error.conflictingRunId, duplicate: true }
    throw error
  }
}
