import { OTLPHttpJsonTraceExporter } from '@vercel/otel'
import { resourceFromAttributes } from '@opentelemetry/resources'
import { BatchSpanProcessor, type ReadableSpan, type SpanProcessor } from '@opentelemetry/sdk-trace-base'

// recordInputs/recordOutputs do not remove exception messages or HTTP events.
// Project spans down to their timing, fixed operation names and relationships.
export function metadataOnly(span: ReadableSpan): ReadableSpan {
  return {
    kind: span.kind, startTime: span.startTime, endTime: span.endTime,
    duration: span.duration, ended: span.ended,
    parentSpanContext: span.parentSpanContext && { ...span.parentSpanContext, traceState: undefined },
    spanContext: () => ({ ...span.spanContext(), traceState: undefined }),
    resource: resourceFromAttributes({ 'service.name': 'software-factory' }),
    instrumentationScope: { name: 'software-factory' },
    droppedAttributesCount: 0, droppedLinksCount: 0, droppedEventsCount: 0,
    name: span.name.split(' ')[0]?.match(/^(invoke_agent|chat|execute_tool|generate_text|step)$/)?.[0] ?? 'operation',
    status: { code: span.status.code },
    attributes: {},
    links: [],
    events: [],
  }
}

export function metadataProcessor(): SpanProcessor {
  const url = process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT
  const processor = url ? new BatchSpanProcessor(new OTLPHttpJsonTraceExporter({ url })) : undefined
  return {
    onStart() {},
    onEnd(span) { processor?.onEnd(metadataOnly(span)) },
    forceFlush: async () => processor?.forceFlush(),
    shutdown: async () => processor?.shutdown(),
  }
}
