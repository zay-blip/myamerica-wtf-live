import assert from 'node:assert/strict'
import test from 'node:test'
import { OpenTelemetry, OpenTelemetryIdGenerator } from '@ai-sdk/otel'
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base'
import { Drive, DriveFsError } from '@vercel/drives'
import { Sandbox } from '@vercel/sandbox'
import { drain, readEligible, traceDrive, type TraceStore } from '../lib/drive'
import { telemetry } from '../lib/gateway'
import { launchSandbox } from '../lib/sandbox'
import { metadataOnly } from '../lib/telemetry'
import { parseLine, trajectory } from '../lib/trajectory'

const day = '2026-12-20'
const dir = '/traces/' + day
const id = 'a'.repeat(32)
const path = dir + '/' + id + '.jsonl'

function memoryStore() {
  const files = new Map<string, string>()
  const extra: { path: string, type: string, size: number }[] = []
  const reads: string[] = []
  const store: TraceStore = {
    async batch(ops, options) {
      assert.deepEqual(options, { flush: true })
      assert.equal(ops.length, 2)
      assert.deepEqual(ops[0], { op: 'mkdir', path: dir, recursive: true, mode: 0o700 })
      const write = ops[1]
      assert.ok(write?.op === 'writeFile' && typeof write.data === 'string')
      assert.equal(write.mode, 0o600)
      files.set(write.path, write.data)
    },
    async readdir(directory) {
      assert.equal(directory, dir)
      return (async function* () {
        for (const [path, data] of files) yield { path, type: 'file', size: Buffer.byteLength(data) }
        yield* extra
      })()
    },
    async readFile(path, options) {
      assert.equal(options.encoding, 'utf8')
      reads.push(path)
      const data = files.get(path)
      assert.ok(data)
      return data
    },
  }
  return { store, files, extra, reads }
}

test('drain writes one four-field JSONL record and discards all unreviewed data', async () => {
  const { store, files } = memoryStore()
  await drain(store, day, id, {
    headers: { authorization: 'Bearer dummy-credential' },
    trigger: 'API_KEY=sk-dummy-credential',
    failed_paths: ['retryable-request', 'Bearer dummy-credential', { unknown: true }],
    unblocking_move: 'customer@example.org',
    verification_proof: '+1 (202) 555-0101',
    extra: 'internal formula',
  })
  assert.deepEqual([...files.keys()], [path])
  assert.equal(files.get(path), JSON.stringify({
    trigger: '[redacted]',
    failed_paths: ['retryable-request', '[redacted]', '[redacted]'],
    unblocking_move: '[redacted]',
    verification_proof: '[redacted]',
  }) + '\n')
  const completed = trajectory('stream-text', 1, true)
  await drain(store, day, id, completed)
  assert.equal(files.get(path), JSON.stringify(completed) + '\n')
})

test('unsafe paths cannot escape the task directory and failed flushes propagate', async () => {
  const { store, files } = memoryStore()
  for (const badId of ['../' + id, id + '/a', 'someone@example.org', id + '\n']) {
    await assert.rejects(drain(store, day, badId, {}))
  }
  for (const badDay of ['../' + day, '2026-02-30', day + '/..']) {
    await assert.rejects(drain(store, badDay, id, {}))
    await assert.rejects(readEligible(store, badDay))
  }
  assert.equal(files.size, 0)
  store.batch = async () => { throw new Error('flush failed') }
  await assert.rejects(drain(store, day, id, {}), /flush failed/)
  for (const retries of [-1, 1.2, 32]) assert.throws(() => trajectory('board-task', retries, true))
})

test('nightly selection counts retries, accepts recovery and rejects untrusted entries', async () => {
  const { store, files, extra, reads } = memoryStore()
  const failedTwice = trajectory('generate-text', 2, false)
  const recovered = trajectory('stream-text', 1, true)
  const renewed = { ...trajectory('board-task', 0, true), unblocking_move: 'lease-renewed' }
  const second = dir + '/' + 'b'.repeat(32) + '.jsonl'
  const invalid = { ...recovered, extra: 'secret' }
  files.set(path, [
    trajectory('generate-text', 1, false), trajectory('stream-text', 0, true),
    failedTwice, invalid, { ...recovered, trigger: 'secret' },
  ].map(row => JSON.stringify(row)).join('\n') + '\n{invalid JSON}\n')
  files.set(second, JSON.stringify(renewed) + '\n' + JSON.stringify(recovered) + '\n')
  extra.push(
    { type: 'symlink', path, size: 1 }, { type: 'dir', path, size: 1 },
    { type: 'file', path, size: 65537 }, { type: 'file', path: path + '.bak', size: 1 },
    { type: 'file', path: dir + '/../' + id + '.jsonl', size: 1 },
    { type: 'file', path: '/outside/' + id + '.jsonl', size: 1 },
  )
  assert.deepEqual(await readEligible(store, day), [failedTwice, renewed, recovered])
  assert.deepEqual(reads, [path, second])
  assert.equal(parseLine(' '.repeat(2048) + JSON.stringify(recovered)), null)
  store.readdir = async () => { throw new DriveFsError(new Response(null, { status: 404 }), '{"error":{"code":"ENOENT"}}') }
  assert.deepEqual(await readEligible(store, day), [])
  store.readdir = async () => { throw new Error('access denied') }
  await assert.rejects(readEligible(store, day), /access denied/)
})

test('Trace Drive must exist in the bound project and US region', async t => {
  const previous = process.env
  process.env = { ...previous, TRACE_PROJECT_ID: 'expected', VERCEL_PROJECT_ID: 'different' }
  t.after(() => { process.env = previous })
  const { store } = memoryStore()
  const drive = { projectId: 'different', region: 'iad1', fs: store }
  const get = t.mock.method(Drive, 'get', async (options: unknown) => {
    assert.deepEqual(options, { name: 'prod-agent-traces' })
    return drive
  })
  await assert.rejects(traceDrive(), /not bound/)
  assert.equal(get.mock.callCount(), 0)
  process.env.VERCEL_PROJECT_ID = 'expected'
  await assert.rejects(traceDrive(), /Unexpected trace drive/)
  drive.projectId = 'expected'
  drive.region = 'fra1'
  await assert.rejects(traceDrive(), /Unexpected trace drive/)
  drive.region = 'iad1'
  assert.equal(await traceDrive(), store)
  get.mock.mockImplementation(async () => { throw new Error('unauthorized') })
  await assert.rejects(traceDrive(), /unauthorized/)
})

test('Sandbox receives only the platform Gateway credential and limited network access', async t => {
  const create = t.mock.method(Sandbox, 'create', async (options: unknown) => {
    assert.deepEqual(options, {
      credentials: { aiGateway: true },
      networkPolicy: { allow: ['ai-gateway.vercel.sh'] },
      region: 'iad1', persistent: false,
    })
  })
  await launchSandbox()
  assert.equal(create.mock.callCount(), 1)
})

test('live model spans join the two replayed steps and only metadata survives export', async t => {
  const exporter = new InMemorySpanExporter()
  const durable = new OpenTelemetryIdGenerator()
  const provider = new BasicTracerProvider({
    idGenerator: durable, sampler: durable, spanProcessors: [new SimpleSpanProcessor(exporter)],
  })
  t.after(() => provider.shutdown())
  const tracer = provider.getTracer('private-scope')
  const integration = () => new OpenTelemetry({ durable, tracer })
  const replay = integration()
  const event = {
    ...telemetry, operationId: 'ai.workflowAgent.stream', callId: 'run-a', provider: 'gateway',
    modelId: 'private-model', messages: [], instructions: 'private-prompt', steps: [],
    tools: undefined, toolChoice: undefined, activeTools: undefined, toolOrder: undefined,
    timeout: undefined, maxRetries: 1, headers: undefined, providerOptions: undefined,
    output: undefined, toolsContext: {}, runtimeContext: {},
  }
  const run = await replay.experimental_durable.captureContext(event)
  assert.ok(run)
  assert.ok(!JSON.stringify(run).includes('private-prompt'))
  // Each live model step sees a serialized context and no open spans from earlier steps.
  for (const stepNumber of [0, 1]) {
    const live = integration()
    live.onLanguageModelCallStart({
      ...event, durableContext: { run: structuredClone(run), phase: 'live', stepNumber },
    })
    live.onAbort(event)
  }
  replay.onStart({ ...event, durableContext: { run, phase: 'replay' } })
  for (const stepNumber of [0, 1]) {
    const step = { ...event, stepNumber }
    replay.onStepStart(step)
    replay.onStepError({ ...step, error: new Error('private-exception') })
  }
  replay.onAbort(event)
  await provider.forceFlush()
  const spans = exporter.getFinishedSpans().map(metadataOnly)
  assert.equal(spans.length, 5)
  assert.ok(spans.every(span => span.ended && span.duration && span.spanContext().traceId === run.traceId))
  const steps = spans.filter(span => span.name === 'step')
  const calls = spans.filter(span => span.name === 'chat')
  assert.equal(new Set(steps.map(span => span.spanContext().spanId)).size, 2)
  assert.ok(steps.every(span => span.parentSpanContext?.spanId === run.rootSpanId))
  assert.deepEqual(calls.map(span => span.parentSpanContext?.spanId), steps.map(span => span.spanContext().spanId))
  assert.ok(spans.some(span => span.spanContext().spanId === run.rootSpanId))
  assert.ok(!JSON.stringify(spans).includes('private-'))
})
