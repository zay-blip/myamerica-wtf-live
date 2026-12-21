import { Drive, DriveFsError, type DriveFsBatchOp } from '@vercel/drives'
import { eligible, parseLine, redact, type Trajectory } from './trajectory'

export interface TraceStore {
  batch(ops: DriveFsBatchOp[], options: { flush: true }): Promise<unknown>
  readdir(path: string): Promise<AsyncIterable<{ path: string, size: number, type: string }>>
  readFile(path: string, options: { encoding: 'utf8' }): Promise<string>
}

export async function traceDrive(): Promise<TraceStore> {
  const project = process.env.TRACE_PROJECT_ID
  if (!project || process.env.VERCEL_PROJECT_ID !== project) throw new Error('Trace project not bound')
  // No creation or cross-project fallback, including on a preview deployment.
  const drive = await Drive.get({ name: 'prod-agent-traces' })
  if (drive.projectId !== project || drive.region !== 'iad1') throw new Error('Unexpected trace drive')
  return drive.fs
}

function directory(day: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) ||
      new Date(day).toISOString().slice(0, 10) !== day) throw new Error('Invalid trace day')
  return '/traces/' + day
}

// A task is one SDK call or durable model step. A retry replaces its
// provisional outcome under the same opaque ID, never appending a duplicate.
export async function drain(store: TraceStore, day: string, taskId: string, raw: unknown) {
  if (!/^[a-f0-9]{32}$/.test(taskId)) throw new Error('Expected opaque task ID')
  const dir = directory(day)
  const path = dir + '/' + taskId + '.jsonl'
  const data = JSON.stringify(redact(raw)) + '\n'
  await store.batch([
    { op: 'mkdir', path: dir, recursive: true, mode: 0o700 },
    { op: 'writeFile', path, data, mode: 0o600 },
  ], { flush: true })
}

export async function readEligible(store: TraceStore, day: string) {
  const dir = directory(day)
  const found: Trajectory[] = []
  let files
  try {
    files = await store.readdir(dir)
  } catch (error) {
    if (error instanceof DriveFsError && error.code === 'ENOENT') return []
    throw error
  }
  for await (const file of files) {
    if (file.type !== 'file' || file.size > 65536 || !file.path.startsWith(dir + '/') ||
        !/^[a-f0-9]{32}\.jsonl$/.test(file.path.slice(dir.length + 1))) continue
    const lines = (await store.readFile(file.path, { encoding: 'utf8' })).split('\n')
    for (const line of lines) {
      const record = parseLine(line)
      if (record && eligible(record)) found.push(record)
    }
  }
  return found
}
