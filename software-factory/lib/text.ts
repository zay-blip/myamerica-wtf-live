import { generateText as generate, streamText as stream } from 'ai'
import { factoryModel, telemetry } from './gateway'
import { observe } from './observe'

export function generateText(prompt: string) {
  return generate({
    prompt, model: factoryModel(observe('generate-text')), telemetry, maxRetries: 2,
  })
}

export function streamText(prompt: string) {
  return stream({
    prompt, model: factoryModel(observe('stream-text')), telemetry, maxRetries: 2,
    onError: () => {},
  })
}
