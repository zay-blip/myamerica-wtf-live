import { generateText as generate, streamText as stream } from 'ai'
import { factoryModel } from './gateway'
import { getFortressModelConfig, requireSafePayload } from './fortress-core'
import { observe } from './observe'

export function generateText(prompt: string) {
  requireSafePayload(prompt)
  const config = getFortressModelConfig()
  return generate({
    prompt, model: factoryModel(config, observe('generate-text')), telemetry: config.telemetry, maxRetries: 2,
  })
}

export function streamText(prompt: string) {
  requireSafePayload(prompt)
  const config = getFortressModelConfig()
  return stream({
    prompt, model: factoryModel(config, observe('stream-text')), telemetry: config.telemetry, maxRetries: 2,
    onError: () => {},
  })
}
