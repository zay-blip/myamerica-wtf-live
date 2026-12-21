import { generateText as generate, streamText as stream } from 'ai'
import { factoryModel, telemetry } from './gateway'
import { observe } from './observe'

export function generateText(prompt: string) {
  return generate({
    prompt, model: factoryModel(observe('generate-text')), telemetry, maxRetries: 2,
  })
}

export function streamText(prompt: string) {
  const observer = observe('stream-text')
  let finished: Promise<void> | undefined
  const end = (ok: boolean) => finished ??= observer.finish(ok)
  return stream({
    prompt, model: factoryModel(observer), telemetry, maxRetries: 2,
    onEnd: ({ finishReason }) => end(finishReason !== 'error'),
    onAbort: () => end(false),
    onError: () => end(false),
  })
}
