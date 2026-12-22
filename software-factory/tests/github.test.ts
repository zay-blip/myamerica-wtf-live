import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { publishDraft } from '../lib/github'

const day = '2026-10-18'
const branch = 'chore/trace-reflection-' + day
const skill = 'skills/grokbot/trace-harvester/SKILL.md'
const base = '1'.repeat(40)
const previousTree = '2'.repeat(40)
const tree = '3'.repeat(40)
const change = '4'.repeat(40)
const render = (original: string) => ({ skill: original + ' updated', test: 'assert.ok(true)' })

function fakeHub(t: TestContext) {
  const saved = process.env
  process.env = { ...saved, FACTORY_GITHUB_TOKEN: 'test-only', FACTORY_REPOSITORY: 'team/factory' }
  t.after(() => { process.env = saved })
  const state = { private: true, ref: false, tree, parent: base, pulls: 0, interrupt: false }
  const writes: { path: string, data: Record<string, unknown> }[] = []
  const requests: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.ok(url.startsWith('https://api.github.com/repos/team/factory'))
    assert.equal(init.redirect, 'error')
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer test-only')
    const path = url.slice('https://api.github.com/repos/team/factory'.length)
    requests.push(path)
    if (init.method === 'POST') writes.push({ path, data: JSON.parse(String(init.body)) })
    else assert.equal(init.method, 'GET')
    switch (path) {
      case '':
        return Response.json({ private: state.private, visibility: state.private ? 'private' : 'public' })
      case '/pulls?state=all&base=staging&head=team%3Achore%2Ftrace-reflection-' + day + '&per_page=1':
        return Response.json(state.pulls ? [{ state: 'closed' }] : [])
      case '/commits/staging':
        return Response.json({ sha: base, commit: { tree: { sha: previousTree } }, parents: [] })
      case '/contents/' + skill + '?ref=' + base:
        return Response.json({ type: 'file', encoding: 'base64', content: Buffer.from('original').toString('base64') })
      case '/git/ref/heads/' + branch:
        return state.ref ? Response.json({ object: { sha: change } }) : new Response(null, { status: 404 })
      case '/git/trees':
        return Response.json({ sha: tree })
      case '/git/commits':
        return Response.json({ sha: change })
      case '/git/refs':
        state.ref = true
        if (state.interrupt) throw new Error('private response payload')
        return Response.json({})
      case '/commits/' + change:
        return Response.json({ sha: change, commit: { tree: { sha: state.tree } }, parents: [{ sha: state.parent }] })
      case '/pulls':
        state.pulls++
        return Response.json({ draft: true })
      default:
        throw new Error('Unexpected API request')
    }
  })
  return { state, writes, requests }
}

test('one commit contains exactly the proposed skill and test, then a staging draft', async t => {
  const { state, writes } = fakeHub(t)
  await publishDraft(day, render)
  await publishDraft(day, () => { throw new Error('closed proposals should stay closed') })
  assert.equal(state.pulls, 1)
  const title = 'Propose trace-harvester regression coverage for ' + day
  assert.deepEqual(writes, [
    { path: '/git/trees', data: { base_tree: previousTree, tree: [
      { path: skill, mode: '100644', type: 'blob', content: 'original updated' },
      { path: 'software-factory/tests/reflection-' + day + '.test.ts', mode: '100644', type: 'blob', content: 'assert.ok(true)' },
    ] } },
    { path: '/git/commits', data: { message: title, tree, parents: [base] } },
    { path: '/git/refs', data: { ref: 'refs/heads/' + branch, sha: change } },
    { path: '/pulls', data: { title, base: 'staging', head: branch, draft: true } },
  ])
})

test('interruption after creating a branch resumes only for a matching tree and parent', async t => {
  const { state, writes } = fakeHub(t)
  state.interrupt = true
  await assert.rejects(publishDraft(day, render), { message: 'Draft publication failed' })
  state.tree = '5'.repeat(40)
  await assert.rejects(publishDraft(day, render), { message: 'Draft publication failed' })
  state.tree = tree
  state.parent = '6'.repeat(40)
  await assert.rejects(publishDraft(day, render), { message: 'Draft publication failed' })
  assert.equal(state.pulls, 0)
  state.parent = base
  await publishDraft(day, render)
  assert.equal(state.pulls, 1)
  assert.equal(writes.filter(write => write.path === '/git/refs').length, 1)
})

test('bad destinations, malformed dates, public repos and empty proposals never publish', async t => {
  const { state, writes, requests } = fakeHub(t)
  await assert.rejects(publishDraft('2026-02-30', render))
  process.env.FACTORY_REPOSITORY = 'team/../elsewhere'
  await assert.rejects(publishDraft(day, render))
  assert.equal(requests.length, 0)
  process.env.FACTORY_REPOSITORY = 'team/factory'
  state.private = false
  await assert.rejects(publishDraft(day, render))
  assert.deepEqual(requests, [''])
  state.private = true
  await publishDraft(day, () => null)
  assert.deepEqual(writes, [])
})
