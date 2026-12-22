import { eligible, parseLine, type Trajectory } from './trajectory'

const lessons = {
  'retry-succeeded': 'When a Gateway retry succeeds, keep the same opaque task ID. Verify the final response and record the recovery even if only one retry was needed.',
  'lease-renewed': 'After recovering a lease, verify the new expiry and task ownership before continuing. Keep the recovery eligible for review even without a model retry.',
  'public-query': 'After a blocked search, use a fixed public documentation topic. Verify that only the public topic left the host and record the recovery.',
  'exhausted': 'After a second retry without recovery, preserve the terminal failure separately. Stop retrying and send Dot the opaque reference for investigation.',
} as const

type Lesson = keyof typeof lessons
export interface Candidate { lesson: Lesson, example: Trajectory, count: number }

// The model ranks patterns. It never chooses filenames or writes executable
// code, shell commands, skill prose, commit messages or PR instructions.
export function candidates(records: Trajectory[]) {
  const groups = new Map<Lesson, Candidate>()
  for (const example of records) {
    if (!eligible(example)) continue
    const move = example.unblocking_move
    if (move === '[redacted]') continue
    const lesson = move === 'none' ? 'exhausted' : move
    const current = groups.get(lesson)
    if (current) current.count++
    else groups.set(lesson, { lesson, example, count: 1 })
  }
  return Array.from(groups.values())
}

export function selectCandidate(response: string, choices: Candidate[]) {
  const chosen = choices.find(item => item.lesson === response.trim())
  if (!chosen) throw new Error('Reflection did not select an observed pattern')
  return chosen
}

export function renderProposal(currentSkill: string, candidate: Candidate) {
  const { lesson, example } = candidate
  const parsed = parseLine(JSON.stringify(example))
  if (!parsed || candidates([parsed])[0]?.lesson !== lesson) throw new Error('Invalid evidence')
  const instruction = lessons[lesson]
  if (currentSkill.includes(instruction)) return null
  const skill = currentSkill.trimEnd() + '\n\n- ' + instruction + '\n'
  if (skill.trimEnd().split(/\r?\n/).length >= 500) throw new Error('Skill line limit exceeded')
  const test = [
    "import test from 'node:test'",
    "import assert from 'node:assert/strict'",
    "import { candidates } from '../lib/reflection'",
    "import { parseLine } from '../lib/trajectory'",
    "import { serializeSafeTrace } from '../lib/fortress-core'",
    '',
    "test('regression for " + lesson + " in the trace drain', () => {",
    '  const input = ' + JSON.stringify(parsed),
    "  const line = serializeSafeTrace({ ...input, email: 'synthetic@example.invalid' })",
    '  const record = parseLine(line)',
    '  assert.ok(record)',
    '  assert.deepEqual(record, input)',
    "  assert.equal(candidates([record])[0]?.lesson, '" + lesson + "')",
    "  assert.deepEqual(candidates([{ ...record, failed_paths: ['retryable-request'], unblocking_move: 'none' }]), [])",
    '})', '',
  ].join('\n')
  return { skill, test }
}
