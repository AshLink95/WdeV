import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On, SessionUsage } from 'claude-code'

const BAND = {
  plugin: 'wdev',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 12, bodyColumns: 100, scroll: { offset: 0, bodyRows: 12 }, view: {} },
} as const

const USAGE: SessionUsage = {
  startedAt: 0,
  context: { tokens: 84_000, window: 200_000, percent: 42 },
  rateLimits: [
    { kind: 'five_hour', percentUsed: 31, resetsAt: '2026-11-16T18:00:00Z' },
    { kind: 'seven_day', percentUsed: 12 },
  ],
  cost: { usd: 1.5 },
}

const SURFACES = ['terminal', 'desktop'] as const

test('the row shows usage once read, and the engine draws until then', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-11-16T15:46:00Z') })
  on('session.usage', () => ({ value: USAGE }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })

  const before = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await before.find({ key: 'review' })).toBeUndefined()
  await before.unmount()

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect((await ui.find({ type: 'Text', text: /ctx/ }))?.text).toBe('ctx 42% · 84k tok · 2h14m 31% · 7d 12%')
    expect(await ui.find({ key: 'review' })).toBeDefined()
    expect(await ui.find({ key: 'details' })).toBeDefined()
    expect(await ui.find({ key: 'tasks' })).toBeUndefined()
    await ui.unmount()
  }
})

test('the row counts down to each reset while idle, then drops the limit that reset', async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse('2026-11-16T15:46:00Z') })
  const rateLimits = [
    { kind: 'five_hour', percentUsed: 31, resetsAt: '2026-11-16T18:00:00Z' },
    { kind: 'seven_day', percentUsed: 12, resetsAt: '2026-11-20T00:00:00Z' },
  ]
  on('session.usage', () => ({ value: { ...USAGE, rateLimits } }))
  on('tool.register', (_, e) => ({ value: { tool: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const row = async () => (await ui.find({ type: 'Text', text: /ctx/ }))?.text
  expect(await row()).toBe('ctx 42% · 84k tok · 2h14m 31% · 3d8h 12%')
  await clock.advance(2 * 60 * 60_000)
  expect(await row()).toBe('ctx 42% · 84k tok · 14m 31% · 3d6h 12%')
  await clock.advance(13.5 * 60_000)
  // The band draws again on its next tick, a whole minute later at most.
  await clock.advance(60_000)
  expect(await row()).toBe('ctx 42% · 84k tok · 3d6h 12%')
  await ui.unmount()
})

test('Details and Tasks each toggle their view, one open at a time', async ($, on) => {
  mock.clock(on)
  on('session.usage', () => ({ value: USAGE }))
  on('tool.call', () => ({ result: { task: { id: '1', subject: 'write tests' } } }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  await $.session.measure({ ...USAGE, changed: ['context'] })
  await $.tool.call({ tool: 'TaskCreate', subject: 'write tests', description: '' })

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND, surface })
    await ui.press({ key: 'details' })
    expect((await ui.find({ type: 'Text', text: /^context/ }))?.text).toBe('context 84k / 200k')
    expect((await ui.find({ type: 'Text', text: /^5h/ }))?.text).toBe('5h 31% resets 2026-11-16T18:00:00Z')
    expect((await ui.find({ type: 'Text', text: /^cost/ }))?.text).toBe('cost $1.50')

    await ui.press({ key: 'tasks' })
    expect(await ui.find({ type: 'Text', text: /^context/ })).toBeUndefined()
    expect((await ui.find({ type: 'Text', text: /^#1/ }))?.text).toBe('#1 0% pending write tests')

    await ui.press({ key: 'tasks' })
    expect(await ui.find({ type: 'Text', text: /^#1/ })).toBeUndefined()
    await ui.unmount()
  }
})

test('TaskCreate and TaskUpdate move the counter', async ($, on) => {
  mock.clock(on)
  let id = 0
  on('session.usage', () => ({ value: USAGE }))
  on('tool.call', ($, e) =>
    e.tool === 'TaskCreate'
      ? { result: { task: { id: String(++id), subject: e.subject } } }
      : { result: { success: true, taskId: '', updatedFields: [] } },
  )
  on('session.measure', (_, e) => ({ changed: e.changed }))
  await $.session.measure({ ...USAGE, changed: ['context'] })
  await $.tool.call({ tool: 'TaskCreate', subject: 'a', description: '' })
  await $.tool.call({ tool: 'TaskCreate', subject: 'b', description: '' })
  await $.tool.call({ tool: 'TaskCreate', subject: 'c', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'completed' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: '3', status: 'deleted' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: '2', status: 'in_progress', subject: 'b2' })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ key: 'tasks' }))?.text).toBe('Tasks 1/2 50%')
  await ui.press({ key: 'tasks' })
  expect((await ui.find({ type: 'Text', text: /^#2/ }))?.text).toBe('#2 in_progress b2')
  expect(await ui.find({ type: 'Text', text: /^#3/ })).toBeUndefined()
  await ui.unmount()
})

test('a TaskCreate result without a task leaves the list alone', async ($, on) => {
  mock.clock(on)
  on('session.usage', () => ({ value: USAGE }))
  on('tool.call', () => ({ result: {} as never }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  await $.session.measure({ ...USAGE, changed: ['context'] })
  const ran = await $.tool.call({ tool: 'TaskCreate', subject: 'a', description: '' })
  expect(ran.result).toEqual({})

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ key: 'tasks' })).toBeUndefined()
  await ui.unmount()
})

test('spawned agents show with their completion, ended by their last turn', async ($, on) => {
  mock.clock(on)
  let id = 0
  on('session.usage', () => ({ value: USAGE }))
  on('agent.spawn', () => ({ model: 'opus', agentId: `a${++id}` }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  await $.session.measure({ ...USAGE, changed: ['context'] })
  const turn = { answer: '', durationMs: 1, isAborted: false, turnId: 't' }
  const spawn = { prompt: 'p', tool_use_id: 'u', provider: { plugin: 'engine', tier: 'builtin' }, parentModel: 'opus', background: true, fork: false } as const

  await $.agent.spawn({ ...spawn, description: 'audit hooks', subagentType: 'Explore' })
  await $.agent.spawn({ ...spawn, description: 'audit skills', subagentType: 'general-purpose' })
  await $.agent.spawn({ ...spawn, description: 'audit evals', subagentType: 'general-purpose' })
  await $.turn.complete({ ...turn, agentId: 'a1', reason: 'answer' })
  await $.turn.complete({ ...turn, agentId: 'a2', reason: 'aborted', isAborted: true })
  await $.turn.complete({ ...turn, agentId: 'a3', reason: 'error' })
  await $.turn.start({ text: 'more', turnId: 't2', agentId: 'a3' })
  await $.turn.complete({ ...turn, reason: 'answer' })

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect((await ui.find({ key: 'agents' }))?.text).toBe('Agents 2/3 33%')
    await ui.press({ key: 'agents' })
    expect((await ui.find({ type: 'Text', text: /hooks$/ }))?.text).toBe('Explore 100% completed audit hooks')
    expect((await ui.find({ type: 'Text', text: /skills$/ }))?.text).toBe('general-purpose 0% killed audit skills')
    expect((await ui.find({ type: 'Text', text: /evals$/ }))?.text).toBe('general-purpose running audit evals')
    await ui.press({ key: 'agents' })
    await ui.unmount()
  }
})

test('a cleared conversation takes its tasks and agents with it', async ($, on) => {
  mock.clock(on)
  on('session.usage', () => ({ value: USAGE }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('agent.spawn', () => ({ model: 'opus', agentId: 'a1' }))
  on('tool.call', () => ({ result: { task: { id: '1', subject: 'old' } } }))
  await $.session.measure({ ...USAGE, changed: ['context'] })
  await $.tool.call({ tool: 'TaskCreate', subject: 'old', description: '' })
  await $.agent.spawn({
    prompt: 'p', tool_use_id: 'u', provider: { plugin: 'engine', tier: 'builtin' }, parentModel: 'opus',
    background: true, fork: false, description: 'old', subagentType: 'Explore',
  })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'tasks' })
  expect(await ui.find({ type: 'Text', text: /^#1/ })).toBeDefined()
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } } as never)
  expect(await ui.find({ key: 'tasks' })).toBeUndefined()
  expect(await ui.find({ key: 'agents' })).toBeUndefined()
  expect(await ui.find({ key: 'details' })).toBeDefined()
  await ui.unmount()
})

const SPAWN = { prompt: 'p', tool_use_id: 'u', provider: { plugin: 'engine', tier: 'builtin' }, parentModel: 'opus', background: true, fork: false } as const

/** An engine that numbers the session's tasks from 1, whoever makes them, names an agent by its description, and answers any other tool with context of its own. */
const engine = async ($: Engine, on: On) => {
  mock.clock(on)
  let made = 0
  on('session.usage', () => ({ value: USAGE }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('agent.spawn', (_, e) => ({ model: 'opus', agentId: e.description }))
  on('tool.call', (_, e) => {
    if (e.tool !== 'TaskCreate') return { result: { success: true, taskId: '', updatedFields: [] }, context: ['engine'] }
    return { result: { task: { id: String(++made), subject: e.subject } } }
  })
  await $.session.measure({ ...USAGE, changed: ['context'] })
  const call = (tool: string, input: object, agentId?: string) => $.tool.call({ tool, ...input, ...(agentId && { agentId }) } as never)

  return {
    call,
    spawn: (name: string) => $.agent.spawn({ ...SPAWN, description: name, subagentType: 'Explore' }),
    create: (subject: string, agentId?: string) => call('TaskCreate', { subject, description: '' }, agentId),
    setStatus: (taskId: string, status: string, agentId?: string) => call('TaskUpdate', { taskId, status }, agentId),
    report: (done: unknown, total: unknown, agentId?: string, taskId?: string) =>
      call('mcp__wdev__progress', { done, total, ...(taskId && { taskId }) }, agentId),
  }
}

/** What the band shows: both buttons' labels, each followed by its lines. */
const shown = async ($: Engine, surface: (typeof SURFACES)[number] = 'terminal') => {
  const ui = await $.ui.mount({ ...BAND, surface })
  const texts: (string | undefined)[] = []
  for (const [key, line] of [['tasks', /^#/], ['agents', /^Explore/]] as const) {
    const button = await ui.find({ key })
    if (button === undefined) continue
    texts.push(button.text)
    await ui.press({ key })
    texts.push(...(await ui.findAll({ type: 'Text', text: line })).map(found => found.text))
    await ui.press({ key })
  }
  await ui.unmount()

  return texts
}

test('reported units show as a percent per task and per agent, and the buttons average them', async ($, on) => {
  const { spawn, create, setStatus, report } = await engine($, on)
  await create('counted')
  await create('done')
  await create('silent')
  await report(2, 3, undefined, '1')
  await setStatus('1', 'in_progress')
  await setStatus('2', 'completed')
  await setStatus('3', 'in_progress')
  await spawn('reporter')
  await report(1, 10, 'reporter')
  await spawn('silent')

  for (const surface of SURFACES) {
    expect(await shown($, surface)).toEqual([
      'Tasks 1/3 56%', '#1 67% in_progress counted', '#2 100% completed done', '#3 in_progress silent',
      'Agents 0/2 5%', 'Explore 10% running reporter', 'Explore running silent',
    ])
  }
})

test('a bad report says what is wrong and changes nothing', async ($, on) => {
  const { spawn, report } = await engine($, on)
  await spawn('a')
  await report(1, 2, 'a')
  for (const done of [undefined, -1, 1.5, '1']) expect((await report(done, 4, 'a')).result).toBe('done must be an integer of 0 or more')
  for (const total of [undefined, 0, 2.5]) expect((await report(0, total, 'a')).result).toBe('total must be an integer of 1 or more')
  expect((await report(5, 4, 'a')).result).toBe('done must not exceed total')

  expect(await shown($)).toEqual(['Agents 0/1 50%', 'Explore 50% running a'])
})

test("subagents share the session's task list, and a report on a task one made measures only that task", async ($, on) => {
  const { spawn, create, setStatus, report } = await engine($, on)
  await create('main')
  await create('main too')
  await spawn('worker')
  await spawn('lister')
  await create('own', 'lister')
  await setStatus('1', 'in_progress', 'worker')
  await report(1, 4, 'worker', '1')
  await report(1, 2, 'lister', '3')
  await setStatus('2', 'completed', 'lister')

  expect(await shown($)).toEqual([
    'Tasks 1/3 58%', '#1 25% in_progress main', '#2 100% completed main too', '#3 50% pending own',
    'Agents 0/2 38%', 'Explore 25% running worker', 'Explore 50% running lister',
  ])
  await report(1, 5, 'lister')
  expect((await shown($)).at(-1)).toBe('Explore 20% running lister')
  await setStatus('3', 'completed')
  expect((await shown($))[0]).toBe('Tasks 2/3 75%')
})

test('an agent without reports averages its own tasks', async ($, on) => {
  const { spawn, create, setStatus, report } = await engine($, on)
  await spawn('a')
  await create('x', 'a')
  await create('y', 'a')
  await create('z', 'a')
  await setStatus('1', 'completed', 'a')
  await report(1, 2, 'a', '2')

  expect((await shown($)).slice(-2)).toEqual(['Agents 0/1 50%', 'Explore 50% running a'])
})

test('a TaskUpdate that did not succeed changes nothing', async ($, on) => {
  mock.clock(on)
  on('session.usage', () => ({ value: USAGE }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('tool.call', (_, e) =>
    e.tool === 'TaskCreate' ? { result: { task: { id: '1', subject: e.subject } } } : { result: { success: false, taskId: '1', updatedFields: [] } },
  )
  await $.session.measure({ ...USAGE, changed: ['context'] })
  await $.tool.call({ tool: 'TaskCreate', subject: 'a', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'completed' })

  expect(await shown($)).toEqual(['Tasks 0/1 0%', '#1 0% pending a'])
})

test('an answered turn ends an agent only when the engine does not hold it, and new work starts unmeasured', async ($, on) => {
  let status = 'waiting'
  on('agent.list', () => ({ value: [{ id: 'a', status }] }) as never)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  const { spawn, report } = await engine($, on)
  const start = () => $.turn.start({ text: 'more', turnId: 't', agentId: 'a' })
  const answer = () => $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', agentId: 'a', reason: 'answer' })
  const line = async () => (await shown($)).at(-1)

  await spawn('a')
  await report(3, 4, 'a')
  await answer()
  expect(await shown($)).toEqual(['Agents 0/1 75%', 'Explore 75% waiting a'])
  await start()
  expect(await line()).toBe('Explore 75% running a')
  status = 'idle'
  await answer()
  expect(await line()).toBe('Explore 75% idle a')
  await start()
  expect(await line()).toBe('Explore running a')
  await report(3, 3, 'a')
  status = 'completed'
  await answer()
  expect(await shown($)).toEqual(['Agents 1/1 100%', 'Explore 100% completed a'])
  await start()
  expect(await line()).toBe('Explore running a')
})

test('an agent that ended before its spawn settled shows as ended', async ($, on) => {
  on('agent.list', () => ({ value: [{ id: 'a', status: 'failed' }] }) as never)
  const { spawn } = await engine($, on)
  await spawn('a')
  expect(await shown($)).toEqual(['Agents 1/1 0%', 'Explore 0% failed a'])
})

test('the task list is kept with the conversation', async ($, on) => {
  const kept: unknown[] = []
  on('state.set', { plugin: 'wdev', key: 'tasks' }, (_, e, next) => {
    kept.push(e.lasts)
    return next(e)
  })
  const { call, create, setStatus, report } = await engine($, on)
  await create('a')
  await setStatus('1', 'in_progress')
  await report(1, 2, undefined, '1')
  await call('mcp__wdev__tasks', { tasks: [{ id: '1', subject: 'a', status: 'pending' }] })
  expect(kept).toEqual(['transcript', 'transcript', 'transcript', 'transcript'])
})

test('the tools register when usage cannot be read', async ($, on) => {
  const registered: string[] = []
  mock.clock(on)
  on('session.usage', () => {
    throw new Error('no usage')
  })
  on('tool.register', (_, e) => {
    registered.push(e.name)
    return { value: { tool: e.name } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(registered.sort()).toEqual(['progress', 'swarm', 'tasks'])
})

test('nothing unfinished shows 100%', async ($, on) => {
  const { spawn, create, setStatus, report } = await engine($, on)
  await create('open')
  await report(3, 3, undefined, '1')
  await setStatus('1', 'in_progress')
  await create('done')
  await setStatus('2', 'completed')
  await spawn('a')
  await report(3, 3, 'a')

  expect(await shown($)).toEqual([
    'Tasks 1/2 99%', '#1 99% in_progress open', '#2 100% completed done',
    'Agents 0/1 99%', 'Explore 99% running a',
  ])
  await setStatus('1', 'completed')
  expect((await shown($))[0]).toBe('Tasks 2/2 100%')
})

test('every 8th call a subagent makes without a report asks for one', async ($, on) => {
  const { call, spawn, report } = await engine($, on)
  /** Which of `count` calls came back with the reminder, after the engine's own context. */
  const nudged = async (count: number, agentId?: string) => {
    const at: number[] = []
    for (let i = 1; i <= count; i++) {
      const { context } = await call('Read', { file_path: '/a' }, agentId)
      expect(context?.[0]).toBe('engine')
      if (context?.[1]?.includes('mcp__wdev__progress')) at.push(i)
    }
    return at
  }
  await spawn('a')

  expect(await nudged(17, 'a')).toEqual([8, 16])
  await report(1, 2, 'a')
  expect(await nudged(7, 'a')).toEqual([])
  await report(3, 2, 'a')
  expect(await nudged(1, 'a')).toEqual([1])
  expect(await nudged(9)).toEqual([])
  expect(await nudged(9, 'untracked')).toEqual([])
})

test('the tasks tool sets the list, keeps reported progress, and opens the view once', async ($, on) => {
  const { call, report } = await engine($, on)
  const set = (...tasks: [string, string, string][]) =>
    call('mcp__wdev__tasks', { tasks: tasks.map(([id, subject, status]) => ({ id, subject, status })) })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const lines = async () => (await ui.findAll({ type: 'Text', text: /^#/ })).map(found => found.text)

  await set(['1', 'a', 'in_progress'], ['2', 'b', 'pending'], ['3', 'c', 'pending'])
  expect(await lines()).toEqual(['#1 in_progress a', '#2 0% pending b', '#3 0% pending c'])
  await report(1, 4, undefined, '1')
  await ui.press({ key: 'tasks' })
  await set(['1', 'a2', 'in_progress'], ['2', 'b', 'completed'])
  expect(await lines()).toEqual([])
  expect(await shown($)).toEqual(['Tasks 1/2 63%', '#1 25% in_progress a2', '#2 100% completed b'])
  await ui.unmount()
})

test('the tasks tool refuses a bad list and a subagent, changing nothing', async ($, on) => {
  const { call, create } = await engine($, on)
  await create('kept')
  const good = { id: '2', subject: 'x', status: 'pending' }
  for (const tasks of [undefined, [null], [{ ...good, id: 2 }], [{ ...good, subject: undefined }], [{ ...good, status: 'done' }]]) {
    expect((await call('mcp__wdev__tasks', { tasks })).result).toMatch(/^tasks must be/)
  }
  expect((await call('mcp__wdev__tasks', { tasks: [good, good] })).result).toBe('each id must be unique')
  expect((await call('mcp__wdev__tasks', { tasks: [good] }, 'a')).result).toMatch(/^only the main session/)

  expect(await shown($)).toEqual(['Tasks 0/1 0%', '#1 0% pending kept'])
})
