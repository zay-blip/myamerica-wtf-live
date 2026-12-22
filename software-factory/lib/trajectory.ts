import { z } from 'zod'

// Keep only reviewed labels. Raw headers, prompts, stack traces, arbitrary
// identifiers and unknown field values cannot enter a file or a model prompt.
const hidden = '[redacted]' as const
const trigger = z.enum(['generate-text', 'stream-text', 'workflow-agent', 'board-task', 'fortress-sweep', hidden])
const failure = z.enum(['retryable-request', 'terminal-error', 'lease-lost', 'query-blocked', 'route-review', 'dependency-review', 'untrusted-input', 'audit-model-review', hidden])
const recovery = z.enum(['none', 'retry-succeeded', 'lease-renewed', 'public-query', hidden])
const proof = z.enum(['response-complete', 'stream-complete', 'tests-passed', 'audit-pending', 'audit-cleared', 'audit-review-required', 'failed', hidden])

const schema = z.strictObject({
  trigger,
  failed_paths: z.array(failure).max(32),
  unblocking_move: recovery,
  verification_proof: proof,
})
export type Trajectory = z.infer<typeof schema>
export type Trigger = Exclude<Trajectory['trigger'], typeof hidden>

export function redact(raw: unknown): Trajectory {
  const fields = z.record(z.string(), z.unknown()).parse(raw)
  return {
    trigger: trigger.catch(hidden).parse(fields.trigger),
    failed_paths: z.array(failure.catch(hidden)).max(32).catch([hidden]).parse(fields.failed_paths),
    unblocking_move: recovery.catch(hidden).parse(fields.unblocking_move),
    verification_proof: proof.catch(hidden).parse(fields.verification_proof),
  }
}

export function trajectory(kind: Trigger, retries: number, completed: boolean): Trajectory {
  if (!Number.isSafeInteger(retries) || retries < 0 || retries > 31) throw new Error('Invalid retries')
  const paths: Trajectory['failed_paths'] = Array(retries).fill('retryable-request')
  if (!completed) paths.push('terminal-error')
  return {
    trigger: kind,
    failed_paths: paths,
    unblocking_move: completed && retries > 0 ? 'retry-succeeded' : 'none',
    verification_proof: !completed ? 'failed' :
      kind === 'stream-text' ? 'stream-complete' : 'response-complete',
  }
}

export function eligible(record: Trajectory): boolean {
  const retries = record.failed_paths.filter(path => path === 'retryable-request').length
  const recovered = record.unblocking_move !== 'none' && record.unblocking_move !== hidden
  return retries > 1 || recovered
}

export function parseLine(line: string): Trajectory | null {
  if (!line || line.length > 2048) return null
  try {
    const result = schema.safeParse(JSON.parse(line))
    return result.success ? result.data : null
  } catch {
    return null
  }
}
