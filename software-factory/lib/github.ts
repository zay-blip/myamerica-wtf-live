import { z } from 'zod'

const skillPath = 'skills/grokbot/trace-harvester/SKILL.md'
const object = z.object({ sha: z.string().regex(/^[0-9a-f]{40}$/) })
const reference = z.object({ object })
const commit = object.extend({ commit: z.object({ tree: object }), parents: object.array() })
const file = z.object({ type: z.literal('file'), encoding: z.literal('base64'), content: z.string().min(1) })

export async function publishDraft(
  day: string,
  render: (currentSkill: string) => { skill: string, test: string } | null,
): Promise<void> {
  const token = process.env.FACTORY_GITHUB_TOKEN
  const repo = process.env.FACTORY_REPOSITORY
  if (!token || !repo || !/^[a-z0-9-]+\/[a-z0-9_-][a-z0-9._-]*$/i.test(repo)) {
    throw new Error('Invalid draft publisher configuration')
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) ||
      new Date(day).toISOString().slice(0, 10) !== day) throw new Error('Invalid reflection day')

  const branch = 'chore/trace-reflection-' + day
  const head = encodeURIComponent(repo.split('/')[0] + ':' + branch)
  const ref = '/git/ref/heads/' + branch
  async function api(path: string, body?: unknown): Promise<unknown> {
    const response = await fetch('https://api.github.com/repos/' + repo + path, {
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
      headers: {
        authorization: 'Bearer ' + token,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
      },
      method: body ? 'POST' : 'GET',
      body: JSON.stringify(body),
    })
    if (path === ref && response.status === 404) return null
    if (!response.ok) throw new Error()
    return response.json()
  }

  try {
    z.object({ private: z.literal(true), visibility: z.literal('private') }).parse(await api(''))
    const pulls = await api('/pulls?state=all&base=staging&head=' + head + '&per_page=1')
    // Respect closed and merged proposals as well as open drafts.
    if (z.array(z.unknown()).parse(pulls).length) return

    const base = commit.parse(await api('/commits/staging'))
    const current = file.parse(await api('/contents/' + skillPath + '?ref=' + base.sha))
    const proposal = render(Buffer.from(current.content, 'base64').toString('utf8'))
    if (!proposal) return

    const existing = reference.nullable().parse(await api(ref))
    const tree = object.parse(await api('/git/trees', {
      base_tree: base.commit.tree.sha,
      tree: [
        { path: skillPath, mode: '100644', type: 'blob', content: proposal.skill },
        { path: 'software-factory/tests/reflection-' + day + '.test.ts', mode: '100644', type: 'blob', content: proposal.test },
      ],
    }))
    const title = 'Propose trace-harvester regression coverage for ' + day
    let expected: string
    if (existing) {
      // Resume an interrupted publication only for precisely the expected change.
      const prior = commit.parse(await api('/commits/' + existing.object.sha))
      if (prior.parents.length !== 1 || prior.parents[0]?.sha !== base.sha ||
          prior.commit.tree.sha !== tree.sha) throw new Error()
      expected = prior.sha
    } else {
      const change = object.parse(await api('/git/commits', {
        message: title, tree: tree.sha, parents: [base.sha],
      }))
      await api('/git/refs', { ref: 'refs/heads/' + branch, sha: change.sha })
      expected = change.sha
    }
    if (reference.parse(await api(ref)).object.sha !== expected) throw new Error()
    await api('/pulls', { title, base: 'staging', head: branch, draft: true })
  } catch {
    // Neither upstream responses nor rendered content belong in workflow errors.
    throw new Error('Draft publication failed')
  }
}
