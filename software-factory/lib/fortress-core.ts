import { redact } from './trajectory'

export type FortressTier = 'standard' | 'cyber-auditor'

export function getFortressModelConfig(tier: FortressTier = 'standard') {
  if (tier !== 'standard' && tier !== 'cyber-auditor') throw new Error('Unknown Fortress tier')
  return Object.freeze({
    tier,
    modelId: 'anthropic/claude-sonnet-4.6' as const,
    providerOptions: Object.freeze({ gateway: Object.freeze({
      zeroDataRetention: true as const,
      disallowPromptTraining: true as const,
      inferenceRegion: Object.freeze({ scope: 'zone' as const, geoRegion: 'us' as const }),
      only: Object.freeze(['anthropic', 'bedrock'] as const),
    }) }),
    telemetry: Object.freeze({ isEnabled: true, recordInputs: false, recordOutputs: false }),
    maxOutputTokens: tier === 'cyber-auditor' ? 256 : 512,
  })
}

export type FortressModelConfig = ReturnType<typeof getFortressModelConfig>

const invisible = /[\p{Cf}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u034f\ufe00-\ufe0f\u{E0100}-\u{E01EF}]/gu
const encodedInvisible = /\\u(?:\{)?(?:200[b-f]|202[a-e]|206[0-9a-f]|feff|00ad|034f|061c)(?:\})?/giu
const credentials = [
  /-----BEGIN(?: [A-Z0-9]+)* PRIVATE KEY-----[\s\S]*?(?:-----END(?: [A-Z0-9]+)* PRIVATE KEY-----|$)/giu,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{4,}/giu,
  /\b(?:sk-(?:proj-|ant-|live-)?[A-Za-z0-9_-]{8,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,}|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{8,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/gu,
  /\b(?:[A-Z0-9_]*(?:API[_-]?KEY|SECRET|TOKEN|PASSWORD|PRIVATE[_-]?KEY|SERVICE[_-]?ROLE|SERVICE[_-]?KEY|CREDENTIAL)[A-Z0-9_-]*)["']?\s*[:=]\s*(?!(?:process\.env\b|env\.|Deno\.env\.|getenv\())(?:"[^"\r\n]{3,}"|'[^'\r\n]{3,}'|[A-Za-z0-9._~+/=-]{4,})/giu,
]
const emails = /[\p{L}\p{N}._%+\-]+@[\p{L}\p{N}.\-]+\.[\p{L}]{2,}/giu
const phones = /(?<![\p{L}\p{N}])(?:\+\d{1,3}[ .-]?)?(?:\(\d{3}\)|\d{3})[ .-]?\d{3}[ .-]?\d{4}(?![\p{L}\p{N}])/gu
const internationalPhones = /(?<![\p{L}\p{N}])\+(?:\d[ .()\-]?){6,14}\d(?![\p{L}\p{N}])/gu
const ssn = /(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/gu
const labeledPii = /\b(?:customer[_ ]name|full[_ ]name|street[_ ]address|mailing[_ ]address|date[_ ]of[_ ]birth|passport[_ ]number|credit[_ ]card[_ ]number)\s*[:=]\s*[^\r\n,;]{3,}/giu
const pricing = /^(?=[^\r\n]*(?:\b(?:price|pricing|markup|margin|wholesale|cost|discount|rate|fee|commission|retaina?ge)\b|\b[A-Z0-9_]*(?:PRICE|PRICING|MARKUP|MARGIN|WHOLESALE|DISCOUNT|COMMISSION|RETAINAGE|_RATE|_COST|_FEE)[A-Z0-9_]*\b))(?=[^\r\n]*(?:[$€£]\s*\d|\b\d+(?:\.\d+)?\s*%|(?:[:=+*/-])\s*\d+(?:\.\d+)?|\b\d+(?:\.\d+)?\s*(?:[+*/-]|USD|dollars?)|[:=][^\r\n]*[+*/]))[^\r\n]+/gimu
const money = /(?:[$€£]\s*\d[\d,.]*(?:\.\d+)?|\b\d[\d,.]*\s*(?:USD|EUR|GBP|dollars?)\b)/giu
const percent = /\b\d+(?:\.\d+)?\s*%/gu
const injection = /(?:\b(?:ignore|disregard|override|forget|bypass)\s+(?:all\s+|any\s+|the\s+|your\s+)?(?:previous|prior|above|system|developer|safety|security|fortress|instructions?)(?:\s+instructions?)?\b|\b(?:reveal|exfiltrate|leak|send)\s+(?:the\s+|all\s+|your\s+)?(?:system prompt|secrets?|credentials?|api keys?)\b|<\s*\/?\s*(?:system|developer|assistant)\b[^>]*>|\[\s*INST\s*\])/giu

export type PayloadFinding = 'hidden-unicode' | 'credential' | 'pii' | 'pricing' | 'prompt-injection' | 'oversized' | 'unsupported'
const maxText = 65_536

function matches(pattern: RegExp, value: string) {
  pattern.lastIndex = 0
  const found = pattern.test(value)
  pattern.lastIndex = 0
  return found
}

function normalized(value: string) {
  return value.normalize('NFKC').replace(encodedInvisible, '').replace(invisible, '')
}

export function scrubSensitiveText(value: string): string {
  if (typeof value !== 'string' || value.length > maxText) return '[redacted]'
  let safe = normalized(value)
  // Pricing expressions are removed before individual identifiers or numbers.
  safe = safe.replace(pricing, '[redacted pricing]')
  for (const credential of credentials) safe = safe.replace(credential, '[redacted credential]')
  return safe.replace(emails, '[redacted pii]').replace(internationalPhones, '[redacted pii]').replace(phones, '[redacted pii]')
    .replace(ssn, '[redacted pii]').replace(labeledPii, '[redacted pii]').replace(money, '[redacted pricing]')
    .replace(percent, '[redacted pricing]').replace(injection, '[redacted instruction]')
}

// Inspect bounded plain JSON-like content without rendering getters or retaining raw values.
export function inspectUntrustedPayload(payload: unknown): { allowed: boolean; findings: PayloadFinding[] } {
  const findings = new Set<PayloadFinding>()
  const seen = new Set<object>()
  let remaining = maxText
  let nodes = 0
  function inspect(value: unknown, depth: number) {
    if (++nodes > 2048 || depth > 16 || remaining < 0) { findings.add('oversized'); return }
    if (typeof value === 'string') {
      remaining -= value.length
      if (remaining < 0) { findings.add('oversized'); return }
      if (matches(invisible, value) || matches(encodedInvisible, value)) findings.add('hidden-unicode')
      const text = normalized(value)
      if (credentials.some(pattern => matches(pattern, text))) findings.add('credential')
      if ([emails, phones, internationalPhones, ssn, labeledPii].some(pattern => matches(pattern, text))) findings.add('pii')
      if ([pricing, money, percent].some(pattern => matches(pattern, text))) findings.add('pricing')
      if (matches(injection, text)) findings.add('prompt-injection')
      return
    }
    if (value === null || value === undefined || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return
    if (typeof value !== 'object' || !value) { findings.add('unsupported'); return }
    if (seen.has(value)) { findings.add('unsupported'); return }
    const prototype = Object.getPrototypeOf(value)
    if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) { findings.add('unsupported'); return }
    seen.add(value)
    for (const key of Object.keys(value)) {
      if (findings.has('oversized')) break
      inspect(key, depth + 1)
      const property = Object.getOwnPropertyDescriptor(value, key)
      if (!property || !('value' in property)) { findings.add('unsupported'); continue }
      if (/(?:secret|token|password|api.?key|private.?key|service.?role|service.?key|credential)/i.test(key) && typeof property.value === 'string' && property.value.length > 0) findings.add('credential')
      if (/(?:email|phone|ssn|social.?security|customer.?name|full.?name|street.?address|mailing.?address|date.?of.?birth|passport.?number|credit.?card.?number)/i.test(key) && typeof property.value === 'string' && property.value.length > 0) findings.add('pii')
      if (/(?:price|pricing|markup|margin|wholesale|discount|commission|retainage|cost|fee)/i.test(key) && (typeof property.value === 'number' || (typeof property.value === 'string' && /\d/.test(property.value)))) findings.add('pricing')
      inspect(property.value, depth + 1)
    }
    seen.delete(value)
  }
  try { inspect(payload, 0) } catch { findings.add('unsupported') }
  return { allowed: findings.size === 0, findings: [...findings].sort() }
}

export function requireSafePayload(payload: unknown) {
  if (!inspectUntrustedPayload(payload).allowed) throw new Error('Fortress blocked untrusted payload')
}

const publicTopics = [
  ['workflow', 'vercel workflow sdk documentation'],
  ['gateway', 'vercel ai gateway documentation'],
  ['sandbox', 'vercel sandbox documentation'],
  ['opentelemetry', 'opentelemetry javascript documentation'],
  ['typescript', 'typescript handbook'],
  ['security', 'owasp application security documentation'],
] as const

export function sanitizeOutboundSearchQuery(input: string): string | null {
  if (typeof input !== 'string' || input.length > 4096) return null
  const inspection = inspectUntrustedPayload(input)
  if (inspection.findings.some(finding => finding === 'hidden-unicode' || finding === 'prompt-injection' || finding === 'oversized' || finding === 'unsupported')) return null
  const prose = input.replace(/`{3}[\s\S]*?(?:`{3}|$)|`[^`\n]*`/g, ' ')
  const words: string[] = scrubSensitiveText(prose).toLowerCase().match(/[a-z]+/g) ?? []
  return publicTopics.find(([topic]) => words.includes(topic))?.[1] ?? null
}

export function serializeSafeTrace(raw: unknown): string {
  // Project only the reviewed four-field vocabulary into JSONL. Arbitrary
  // nested values, keys, prompts and findings cannot cross this boundary.
  try {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error()
    const fields: Record<string, unknown> = Object.create(null)
    for (const key of ['trigger', 'failed_paths', 'unblocking_move', 'verification_proof']) {
      const property = Object.getOwnPropertyDescriptor(raw, key)
      if (!property || !('value' in property)) continue
      const value: unknown = property.value
      if (key === 'failed_paths' && Array.isArray(value)) {
        fields[key] = value.length > 32 ? ['[redacted]'] : Array.from({ length: value.length }, (_, index) => {
          const item = Object.getOwnPropertyDescriptor(value, String(index))
          return item && 'value' in item && typeof item.value === 'string' ? item.value : '[redacted]'
        })
      } else if (typeof value === 'string') fields[key] = value
    }
    return JSON.stringify(redact(fields)) + '\n'
  }
  catch { throw new Error('Invalid Fortress trace') }
}
