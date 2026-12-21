// Only fixed public queries may cross the boundary. Never forward arbitrary
// user text, identifiers, URLs, conversation history or model-generated code.
const publicTopics = [
  ['workflow', 'vercel workflow sdk documentation'],
  ['gateway', 'vercel ai gateway documentation'],
  ['sandbox', 'vercel sandbox documentation'],
  ['opentelemetry', 'opentelemetry javascript documentation'],
  ['typescript', 'typescript handbook'],
] as const

export function sanitizeQuery(input: string) {
  if (typeof input !== 'string' || input.length > 4096) return null
  const words = input.normalize('NFKC').toLowerCase()
    .replace(/`{3}[\s\S]*?(?:`{3}|$)|`[^`\n]*`/g, ' ')
    .match(/[a-z]+/g) ?? []
  return publicTopics.find(([topic]) => words.some(word => word === topic))?.[1] ?? null
}

// Adapters for web search and grounding receive the canonical query only.
export async function publicLookup<T>(input: string, lookup: (query: string) => Promise<T>) {
  const query = sanitizeQuery(input)
  if (!query) throw new Error('No approved public search topic')
  return lookup(query)
}
