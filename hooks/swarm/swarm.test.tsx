import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

const TOOL = 'mcp__wdev__swarm'

/** Stubs the engine beneath the plugin: a spawned agent's id is its description's first letter, and any other tool answers `ran`. */
const stub = (on: On) => {
  on('agent.spawn', (_, e) => ({ model: 'opus', agentId: e.description[0]! }))
  on('tool.call', () => ({ result: 'ran', context: ['kept'] }) as never)
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
}

const spawn = ($: Engine, description: string) =>
  $.agent.spawn({
    prompt: 'p', tool_use_id: 'u', provider: { plugin: 'engine', tier: 'builtin' }, parentModel: 'opus',
    background: true, fork: false, description, subagentType: 'Explore',
  } as never)

/** The text a swarm call by `agentId` (the main session without one) answers with. */
const swarm = async ($: Engine, agentId: string | undefined, input: Record<string, unknown> = {}) =>
  (await $.tool.call({ tool: TOOL, swarm: 's', ...input, ...(agentId && { agentId }) } as never)).result as string

/** An unrelated tool call by `agentId`. */
const other = ($: Engine, agentId?: string) =>
  $.tool.call({ tool: 'Bash', command: 'ls', ...(agentId && { agentId }) } as never)

const PUSHED = 'Messages from other agents in swarm "s", not from the user:\n'
const EMPTY = 'Messages:\nnone\n\nClaims:\nnone'

test('the first call joins under the agent description and gets the backlog once', async ($, on) => {
  stub(on)
  await spawn($, 'audit hooks')
  expect(await swarm($, 'a', { text: 'one' })).toBe('Sent.\n\nNo unread messages.')
  expect(await swarm($, undefined, { text: 'two' })).toContain('audit hooks: one\nmain: two')

  expect(await swarm($, 'unknown')).toBe(`${PUSHED}audit hooks: one\nmain: two`)
  expect(await swarm($, 'unknown')).toBe('No unread messages.')
  await swarm($, 'unknown', { text: 'three' })
  expect(await swarm($, 'a')).toBe(`${PUSHED}main: two\nunknown: three`)
})

test("a member's other tool calls deliver its unread messages exactly once", async ($, on) => {
  stub(on)
  await swarm($, 'a')
  await swarm($, 'b')
  await swarm($, 'a', { text: 'hi' })

  expect((await other($, 'a')).context).toEqual(['kept'])
  expect((await other($, 'outsider')).context).toEqual(['kept'])
  expect((await other($)).context).toEqual(['kept'])
  const both = await Promise.all([other($, 'b'), other($, 'b')])
  expect(both.map(ran => ran.result)).toEqual(['ran', 'ran'])
  expect(both.flatMap(ran => ran.context ?? []).sort()).toEqual([`${PUSHED}a: hi`, 'kept', 'kept'])
  expect(await swarm($, 'b')).toBe('No unread messages.')
})

test('a denied call cannot carry messages, so they stay unread', async ($, on) => {
  on('tool.call', () => ({ deny: 'no' }))
  await swarm($, 'b')
  await swarm($, undefined, { text: 'hi' })
  expect((await other($, 'b')).deny).toBe('no')
  expect(await swarm($, 'b')).toBe(`${PUSHED}main: hi`)
})

test('the first claim wins, also between concurrent ones', async ($, on) => {
  stub(on)
  await spawn($, 'audit hooks')
  expect(await swarm($, 'a', { claim: 'x.ts', text: 'mine' })).toBe('Sent.\nClaimed "x.ts".\n\nNo unread messages.')
  expect(await swarm($, 'a', { claim: 'x.ts' })).toContain('"x.ts" is already yours.')
  expect(await swarm($, 'b', { claim: 'x.ts' })).toContain('Not claimed: "x.ts" is held by audit hooks.')

  const raced = await Promise.all(['a', 'b', 'c'].map(id => swarm($, id, { claim: 'constructor' })))
  expect(raced.filter(result => result.includes('Claimed "constructor".')).length).toBe(1)
  expect(raced.filter(result => result.includes('Not claimed')).length).toBe(2)
})

test('names match whatever space surrounds them', async ($, on) => {
  stub(on)
  await swarm($, 'a', { claim: 'x.ts' })
  expect(await swarm($, 'b', { swarm: 's ', claim: ' x.ts' })).toContain('Not claimed: "x.ts" is held by a.')
  expect(await swarm($, 'a', { release: 'x.ts\n' })).toContain('Released "x.ts".')
})

test('a released claim is free for another member; only its holder or main releases it', async ($, on) => {
  stub(on)
  await swarm($, 'a', { claim: 'x.ts' })
  expect(await swarm($, 'b', { release: 'x.ts', claim: 'x.ts' })).toBe(
    'Not released: "x.ts" is held by a.\nNot claimed: "x.ts" is held by a.\n\nNo unread messages.',
  )
  expect(await swarm($, 'b', { release: 'y.ts' })).toContain('Not released: nobody holds "y.ts".')
  expect(await swarm($, 'a', { release: 'x.ts', claim: 'y.ts' })).toContain('Released "x.ts".\nClaimed "y.ts".')
  expect(await swarm($, 'b', { claim: 'x.ts' })).toContain('Claimed "x.ts".')

  expect(await swarm($, undefined, { release: 'x.ts' })).toBe('Released "x.ts".\n\nMessages:\nnone\n\nClaims:\ny.ts: a')
  expect(await swarm($, 'a', { claim: 'x.ts' })).toContain('Claimed "x.ts".')
})

test('the main session always sees the full log and the claims, and cannot claim', async ($, on) => {
  stub(on)
  expect(await swarm($, undefined)).toBe(EMPTY)
  await swarm($, 'a', { text: 'hi', claim: 'x.ts' })
  const log = 'Messages:\na: hi\nmain: hello\n\nClaims:\nx.ts: a'
  expect(await swarm($, undefined, { text: 'hello', claim: 'y.ts' })).toBe(`Sent.\nNot claimed: only members can claim.\n\n${log}`)
  expect(await swarm($, undefined)).toBe(log)
})

test('a bad input says what is wrong and changes nothing', async ($, on) => {
  stub(on)
  expect(await swarm($, 'a', { swarm: ' ' })).toBe('swarm must be a non-empty name')
  expect(await swarm($, 'a', { text: 1, claim: 'x.ts' })).toBe('text must be a string')
  expect(await swarm($, 'a', { text: 'hi', claim: 1 })).toBe('claim must be a string')
  expect(await swarm($, 'a', { text: 'hi', release: 1 })).toBe('release must be a string')
  expect(await swarm($, undefined)).toBe(EMPTY)
})

test('a cleared or resumed conversation drops its swarms; another end keeps them', async ($, on) => {
  stub(on)
  const end = (reason: string) => $.session.end({ reason, sessionId: 's1', resume: { id: 's1' } } as never)
  for (const reason of ['clear', 'resume']) {
    await swarm($, 'a', { text: 'hi', claim: 'x.ts' })
    await end('other')
    expect(await swarm($, undefined)).toContain('a: hi')
    await end(reason)
    expect(await swarm($, undefined)).toBe(EMPTY)
  }
})

test('the swarm tool registers at every session start', async ($, on) => {
  const registered: string[] = []
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200_000 }, rateLimits: [] } }) as never)
  on('tool.register', (_, e) => {
    registered.push(e.name)
    return { value: { tool: e.name } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  expect(registered.filter(name => name === 'swarm').length).toBe(2)
})
