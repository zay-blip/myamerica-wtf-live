import { inspectUntrustedPayload } from './fortress-core'

const packageName = /^(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/
const exactVersion = /^\d+\.\d+\.\d+(?:-[0-9a-z.-]+)?$/i
const severities = ['info', 'low', 'moderate', 'high', 'critical'] as const

export async function scanRegistryAdvisories(packages: Record<string, string[]>) {
  const report = { registryAuditUnavailable: false, registryAdvisoryCount: 0, registryHighOrCritical: 0, registryInputFindings: 0 }
  const entries = Object.entries(packages)
  if (!entries.length || entries.length > 2000 || entries.some(([name, versions]) => !packageName.test(name) || !versions.length || !versions.every(version => exactVersion.test(version)))) {
    return { ...report, registryAuditUnavailable: true }
  }
  if (!inspectUntrustedPayload(packages).allowed) return { ...report, registryAuditUnavailable: true, registryInputFindings: 1 }
  // This fixed npm registry advisory endpoint receives only public registry
  // package names and pinned versions. No auth headers, source, or trace data.
  try {
    const response = await fetch('https://registry.npmjs.org/-/npm/v1/security/advisories/bulk', {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(packages), redirect: 'error', signal: AbortSignal.timeout(15_000), cache: 'no-store',
    })
    if (!response.ok || !response.body) return { ...report, registryAuditUnavailable: true }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let body = ''
    let bytes = 0
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      bytes += part.value.byteLength
      if (bytes > 1_048_576) { await reader.cancel(); return { ...report, registryAuditUnavailable: true } }
      body += decoder.decode(part.value, { stream: true })
    }
    const payload: unknown = JSON.parse(body + decoder.decode())
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { ...report, registryAuditUnavailable: true }
    for (const [name, advisories] of Object.entries(payload)) {
      if (!Object.hasOwn(packages, name) || !Array.isArray(advisories)) { report.registryInputFindings++; continue }
      for (const advisory of advisories) {
        const inspection = inspectUntrustedPayload(advisory)
        if (!inspection.allowed) report.registryInputFindings++
        if (!advisory || typeof advisory !== 'object' || !severities.includes(advisory.severity)) { report.registryInputFindings++; continue }
        report.registryAdvisoryCount++
        if (advisory.severity === 'high' || advisory.severity === 'critical') report.registryHighOrCritical++
      }
    }
    return report
  } catch { return { ...report, registryAuditUnavailable: true } }
}
