import { APICallError, gateway, wrapLanguageModel } from 'ai'
import { getFortressModelConfig, requireSafePayload, type FortressModelConfig } from './fortress-core'

export const telemetry = getFortressModelConfig().telemetry

// Gateway HTTP errors can embed raw request and response bodies in their message.
// Preserve only status and retry eligibility across the durable step boundary.
function safeGatewayError(error: unknown) {
  if (!(error instanceof Error)) return new Error('AI Gateway request failed')
  const candidate = error as Error & { statusCode?: unknown, isRetryable?: unknown }
  const status = typeof candidate.statusCode === 'number' && Number.isInteger(candidate.statusCode) &&
    candidate.statusCode >= 100 && candidate.statusCode <= 599 ? candidate.statusCode : undefined
  if (status === undefined && !APICallError.isInstance(error)) return new Error('AI Gateway request failed')
  return new APICallError({
    message: status === undefined ? 'AI Gateway request failed' : `AI Gateway request failed (${status})`,
    url: 'https://ai-gateway.vercel.sh', requestBodyValues: undefined,
    statusCode: status, isRetryable: candidate.isRetryable === true,
  })
}

// Apply policy at the provider boundary, including retries and later steps.
// No caller-supplied BYOK, routing, fallback or provider-hosted tools.
export function factoryModel(config: FortressModelConfig = getFortressModelConfig(), observer?: {
  attempt(): void
  finish(ok: boolean): Promise<void>
}) {
  const enforced = getFortressModelConfig(config.tier)
  return wrapLanguageModel({
    model: gateway(enforced.modelId),
    middleware: {
      specificationVersion: 'v4',
      async transformParams({ params }) {
        if (params.tools?.some(tool => tool.type === 'provider')) {
          throw new Error('Provider-hosted tools are disabled')
        }
        requireSafePayload(params.prompt)
        requireSafePayload(params.tools ?? [])
        observer?.attempt()
        return {
          ...params,
          headers: undefined,
          includeRawChunks: false,
          providerOptions: {
            gateway: {
              ...enforced.providerOptions.gateway,
              only: [...enforced.providerOptions.gateway.only],
            },
          },
        }
      },
      async wrapGenerate({ doGenerate }) {
        let result
        try {
          result = await doGenerate()
        } catch (error) {
          await observer?.finish(false)
          throw safeGatewayError(error)
        }
        await observer?.finish(result.finishReason.unified !== 'error')
        return { ...result, request: undefined, response: undefined }
      },
      async wrapStream({ doStream }) {
        let result
        try {
          result = await doStream()
        } catch (error) {
          await observer?.finish(false)
          throw safeGatewayError(error)
        }
        const source = result.stream.getReader()
        type StreamPart = Exclude<Awaited<ReturnType<typeof source.read>>, { done: true }>['value']
        let completed = false
        let errored = false
        let finished: Promise<void> | undefined
        const finish = (ok: boolean) => finished ??= observer?.finish(ok) ?? Promise.resolve()
        const stream = new ReadableStream<StreamPart>({
          async pull(controller) {
            try {
              const chunk = await source.read()
              if (chunk.done) {
                await finish(completed && !errored)
                controller.close()
                return
              }
              if (chunk.value.type === 'error') {
                errored = true
                controller.enqueue({ type: 'error', error: safeGatewayError(chunk.value.error) })
              } else {
                if (chunk.value.type === 'finish') {
                  completed = chunk.value.finishReason.unified !== 'error'
                  await finish(completed && !errored)
                }
                controller.enqueue(chunk.value)
              }
            } catch (error) {
              await finish(false).catch(() => undefined)
              controller.error(safeGatewayError(error))
            }
          },
          async cancel() {
            try { await finish(false) }
            finally { await source.cancel() }
          },
        })
        return { ...result, stream, request: undefined, response: undefined }
      },
    },
  })
}
