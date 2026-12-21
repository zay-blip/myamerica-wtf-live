import assert from 'node:assert/strict'
import test from 'node:test'
import { factoryModel, telemetry } from '../lib/gateway'
import { publicLookup } from '../lib/search'

test('Gateway protects both generation modes at the HTTP boundary', async t => {
  const previous = process.env.AI_GATEWAY_API_KEY
  process.env.AI_GATEWAY_API_KEY = 'test-only'
  t.after(() => {
    if (previous === undefined) delete process.env.AI_GATEWAY_API_KEY
    else process.env.AI_GATEWAY_API_KEY = previous
  })

  const requests: unknown[] = []
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    const headers = new Headers(init.headers)
    const streaming = headers.get('ai-language-model-streaming') === 'true'
    assert.ok(headers.get('authorization') === 'Bearer test-only')
    assert.equal(headers.has('x-customer'), false)
    assert.equal(String(init.body).includes('caller-supplied'), false)
    requests.push({ streaming, options: JSON.parse(String(init.body)).providerOptions })
    return streaming
      ? new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
      : Response.json({ content: [], warnings: [] })
  })

  const model = factoryModel()
  const options = {
    prompt: [],
    headers: { authorization: 'Bearer caller-supplied', 'x-customer': 'caller-supplied' },
    providerOptions: {
      gateway: {
        zeroDataRetention: false, disallowPromptTraining: false,
        inferenceRegion: 'global', only: ['other'], models: ['other/model'],
        byok: { other: [{ apiKey: 'dummy' }] },
      },
      other: { enableLogging: true },
    },
  }
  await model.doGenerate(options)
  const { stream } = await model.doStream(options)
  await stream.cancel()

  const unsafe = {
    ...options,
    tools: [{ type: 'provider' as const, id: 'gateway.search' as const, name: 'search', args: {} }],
  }
  await assert.rejects(async () => model.doGenerate(unsafe), /Provider-hosted tools are disabled/)
  await assert.rejects(async () => model.doStream(unsafe), /Provider-hosted tools are disabled/)
  assert.deepEqual(requests, [false, true].map(streaming => ({
    streaming,
    options: {
      gateway: {
        zeroDataRetention: true,
        disallowPromptTraining: true,
        inferenceRegion: { scope: 'zone', geoRegion: 'us' },
        only: ['anthropic', 'bedrock'],
      },
    },
  })))
  assert.deepEqual(telemetry, { isEnabled: true, recordInputs: false, recordOutputs: false })
})

test('only a fixed public query reaches a search or grounding adapter', async () => {
  const calls: string[] = []
  const lookup = async (query: string) => { calls.push(query); return 'docs' }
  const input = [
    'Gateway options for Alice, alice@example.org, +1 (202) 555-0102',
    'Our price = (wholesale + $7) * 1.43, discount 8%',
    '```ts\nconst workflow = internal.customerPrice(id)\n```',
  ].join('\n')
  assert.equal(await publicLookup(input, lookup), 'docs')
  assert.deepEqual(calls, ['vercel ai gateway documentation'])
})

test('unknown, code-only and oversized queries fail before calling search', async () => {
  let calls = 0
  for (const input of ['', 'customer@example.org', '`sandbox`', '```ts\nworkflow()', 'gateway'.repeat(600)]) {
    await assert.rejects(publicLookup(input, async () => ++calls), /No approved public search topic/)
  }
  assert.equal(calls, 0)
})
