export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  const { registerOTel } = await import('@vercel/otel')
  const { OpenTelemetry, OpenTelemetryIdGenerator } = await import('@ai-sdk/otel')
  const { registerTelemetry } = await import('ai')
  const { metadataProcessor } = await import('./lib/telemetry')
  const durable = new OpenTelemetryIdGenerator()
  registerOTel({
    serviceName: 'software-factory',
    idGenerator: durable,
    traceSampler: durable,
    instrumentations: [],
    spanProcessors: [metadataProcessor()],
  })
  registerTelemetry(new OpenTelemetry({ durable, providerMetadata: false, headers: false }))
}
