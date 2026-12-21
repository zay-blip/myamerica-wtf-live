import { gateway, wrapLanguageModel } from 'ai'

const policy = {
  zeroDataRetention: true,
  disallowPromptTraining: true,
  inferenceRegion: 'us',
  only: ['anthropic', 'bedrock'],
} as const

export const telemetry = Object.freeze({
  isEnabled: true, recordInputs: false, recordOutputs: false,
})

// Apply policy at the provider boundary, including retries and later steps.
// No caller-supplied BYOK, routing, fallback or provider-hosted tools.
export function factoryModel(observer?: {
  attempt(): void
  finish(ok: boolean): Promise<void>
}) {
  return wrapLanguageModel({
    model: gateway('anthropic/claude-sonnet-4.6'),
    middleware: {
      specificationVersion: 'v4',
      async transformParams({ params }) {
        if (params.tools?.some(tool => tool.type === 'provider')) {
          throw new Error('Provider-hosted tools are disabled')
        }
        observer?.attempt()
        return {
          ...params,
          headers: undefined,
          providerOptions: {
            gateway: {
              ...policy,
              only: [...policy.only],
              // Gateway v4 documents the US zone using this object on the wire.
              inferenceRegion: { scope: 'zone', geoRegion: policy.inferenceRegion },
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
          throw error
        }
        await observer?.finish(result.finishReason.unified !== 'error')
        return result
      },
    },
  })
}
