import { requireSafePayload, sanitizeOutboundSearchQuery } from './fortress-core'

export const sanitizeQuery = sanitizeOutboundSearchQuery

// External search/grounding receives only a fixed, canonical public query.
// Untrusted results must also pass inspection before returning to an agent.
export async function publicLookup<T>(input: string, lookup: (query: string) => Promise<T>) {
  const query = sanitizeOutboundSearchQuery(input)
  if (!query) throw new Error('No approved public search topic')
  const result = await lookup(query)
  requireSafePayload(result)
  return result
}
