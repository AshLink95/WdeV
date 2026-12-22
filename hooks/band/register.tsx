import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionUsage } from 'claude-code'

import type { Agent, Task, View } from '../../types'
import { registerSwarm } from '../swarm/swarm'

const usage = atom({ plugin: 'wdev', key: 'usage' } as const, null)
const tasks = atom({ plugin: 'wdev', key: 'tasks' } as const, {})
const agents = atom({ plugin: 'wdev', key: 'agents' } as const, {})
const view = atom({ plugin: 'wdev', key: 'view' } as const, 'none')

const LIMITS: Record<string, string> = { five_hour: '5h', seven_day: '7d' }

/** A rate-limit kind as the band names it: `5h`, `7d`, or the kind as-is. */
const limitName = (kind: string) => LIMITS[kind] ?? kind

/** How often an idle band reads usage again, which keeps its countdowns moving. */
const TICK_MS = 60_000

/** The time left from `time` until `resetsAt`, to the minute: `3d8h`, `2h14m`, `14m`, or `<1m`. */
const until = (resetsAt: string, time: number) => {
  const minutes = Math.floor((Date.parse(resetsAt) - time) / 60_000)
  if (minutes < 1) return '<1m'
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor(minutes / 60) % 24
  if (days > 0) return `${days}d${hours}h`
  return hours > 0 ? `${hours}h${minutes % 60}m` : `${minutes}m`
}

/** The status an agent's ended turn leaves it in, by the turn's reason; any other reason is `failed`. */
const ENDED: Record<string, string> = { answer: 'completed', aborted: 'killed' }

/** `done` of `total` as a whole percentage. */
const percent = (done: number, total: number) => Math.round((done / total) * 100)

/** The rounded average of items' percents, an unreported one counting 0. */
const average = (percents: (number | undefined)[]) => Math.round(percents.reduce<number>((sum, each) => sum + (each ?? 0), 0) / percents.length)

/** The most anything unfinished shows. */
const UNFINISHED_MAX = 99

/** A button's label with how many finished and the average completion: `Tasks 1/2 75%`. */
const progress = (name: string, done: number, percents: (number | undefined)[]) =>
  `${name} ${done}/${percents.length} ${Math.min(average(percents), done < percents.length ? UNFINISHED_MAX : 100)}%`

/** A task's completion: 100% once completed, else what the model reported; undefined when in progress without a report. */
const taskPercent = ({ status, percent: reported }: Task) => {
  if (status === 'completed') return 100
  if (reported !== undefined) return Math.min(reported, UNFINISHED_MAX)
  return status === 'pending' ? 0 : undefined
}

/** An agent's completion: 100% once completed, else what it reported, else its own tasks' average; undefined when running without either. */
const agentPercent = ({ status, tasks, percent: reported }: Agent) => {
  const own = Object.values(tasks)
  if (status === 'completed') return 100
  if (reported !== undefined) return Math.min(reported, UNFINISHED_MAX)
  if (own.length > 0) return Math.min(average(own.map(taskPercent)), UNFINISHED_MAX)
  return status === 'running' ? undefined : 0
}

/** An item's line, without a figure when its percent is undefined: `#1 40% in_progress write tests`. */
const itemLine = (name: string, percent: number | undefined, status: string, title: string) =>
  `${name}${percent === undefined ? '' : ` ${percent}%`} ${status} ${title}`

/** What is wrong with a progress report's figures, if anything. */
const reportError = (done: unknown, total: unknown) => {
  if (!Number.isInteger(done) || Number(done) < 0) return 'done must be an integer of 0 or more'
  if (!Number.isInteger(total) || Number(total) < 1) return 'total must be an integer of 1 or more'
  return Number(done) > Number(total) ? 'done must not exceed total' : undefined
}

/** The tool the model reports progress through, as the model calls it. */
const PROGRESS = 'mcp__wdev__progress'

/** The tool the model sets the main task list through where TaskCreate is missing, as the model calls it. */
const TASKS = 'mcp__wdev__tasks'

const STATUSES = ['pending', 'in_progress', 'completed']

type Item = { id: string; subject: string; status: string }

/** Whether a value the model sent is a task list's item. */
const isItem = (item: unknown): item is Item => {
  const { id, subject, status } = (item ?? {}) as Partial<Item>
  return typeof id === 'string' && typeof subject === 'string' && STATUSES.includes(status as string)
}

/** How many tool calls a subagent makes without a report before each reminder. */
const NUDGE_EVERY = 8

const NUDGE = `No progress reported in a while: call ${PROGRESS} with done and total, counting only units finished and checked.`

type TaskList = Record<string, Task>

/** A task list as a TaskUpdate leaves it: a task it never saw, or a deleted one, stays out. */
const updated = (list: TaskList, id: string, change: { subject?: string; status?: string }): TaskList => {
  const { [id]: task, ...rest } = list
  return task === undefined || change.status === 'deleted'
    ? rest
    : { ...rest, [id]: { ...task, subject: change.subject ?? task.subject, status: change.status ?? task.status } }
}

/** Tokens in thousands: `84k`. */
const k = (tokens: number) => `${Math.round(tokens / 1000)}k`

/** The compact row's figures, each left out when the engine has none; a limit goes by its time to reset, else its name. */
const summary = ({ context, rateLimits }: SessionUsage, time: number) =>
  [
    context.percent !== undefined && `ctx ${context.percent}%`,
    context.tokens !== undefined && `${k(context.tokens)} tok`,
    ...rateLimits.map(limit => `${limit.resetsAt ? until(limit.resetsAt, time) : limitName(limit.kind)} ${limit.percentUsed}%`),
  ]
    .filter(Boolean)
    .join(' · ')

/** The details view's lines: context fill, each limit's reset, and cost. */
const details = ({ context, rateLimits, cost }: SessionUsage) => [
  `context ${context.tokens === undefined ? '?' : k(context.tokens)} / ${k(context.window)}`,
  ...rateLimits.map(limit => `${limitName(limit.kind)} ${limit.percentUsed}%${limit.resetsAt ? ` resets ${limit.resetsAt}` : ''}`),
  ...(cost ? [`cost $${cost.usd.toFixed(2)}`] : []),
]

const readUsage = async ($: EngineInterface) => {
  const now = await $.session.usage()
  await update($, usage, () => now)
}

/** Changes a tracked agent; one the band never saw spawn stays out. */
const updateAgent = ($: EngineInterface, id: string, change: (agent: Agent) => Agent) =>
  update($, agents, list => {
    const agent = list[id]
    return agent === undefined ? list : { ...list, [id]: change(agent) }
  })

/** Changes the main session's task list, or, from inside a subagent (`agentId`), that agent's own. */
const updateTasks = ($: EngineInterface, agentId: string | undefined, change: (list: TaskList) => TaskList) =>
  agentId === undefined ? update($, tasks, change) : updateAgent($, agentId, agent => ({ ...agent, tasks: change(agent.tasks) }))

/** The agent whose own list holds the task, else undefined for the main session's. */
const taskOwner = async ($: EngineInterface, agentId: string | undefined, taskId: string) =>
  agentId !== undefined && (await read($, agents))[agentId]?.tasks[taskId] !== undefined ? agentId : undefined

/** The band above the prompt: session usage, task and agent counters, and Review/Tasks/Agents/Details. */
export const register: Register = (on, options) => {
  registerSwarm(on, options)

  on('session.start', async ($, e, next) => {
    await readUsage($)
    const started = await next(e)
    await $.tool.register({
      name: 'progress',
      description:
        'Reports measured progress for the wdev bar: `done` units finished and checked, out of `total` units counted before starting (files, tests, steps). Recount `total` if the scope changes. With taskId: that task. Without: your own progress, when you are a subagent.',
      inputSchema: {
        type: 'object',
        properties: { done: { type: 'integer', minimum: 0 }, total: { type: 'integer', minimum: 1 }, taskId: { type: 'string' } },
        required: ['done', 'total'],
      },
      isDeferred: false,
    })
    await $.tool.register({
      name: 'tasks',
      description:
        'Sets the task list the wdev bar shows, for sessions without TaskCreate. Send every task each time: one left out is dropped. Progress reported on a task stays with its id, so give a new task a new id. Main session only.',
      inputSchema: {
        type: 'object',
        properties: {
          tasks: {
            type: 'array',
            items: {
              type: 'object',
              properties: { id: { type: 'string' }, subject: { type: 'string' }, status: { type: 'string', enum: STATUSES } },
              required: ['id', 'subject', 'status'],
            },
          },
        },
        required: ['tasks'],
      },
      isDeferred: false,
    })
    $.clock.every(TICK_MS, () => readUsage($))

    return started
  })

  on('session.measure', async ($, e, next) => {
    await readUsage($)

    return next(e)
  })

  // /clear and /resume swap the conversation without a session.start; its tasks and agents go with it.
  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear' || e.reason === 'resume') {
      await update($, tasks, () => ({}))
      await update($, agents, () => ({}))
      await update($, view, () => 'none' as const)
    }

    return next(e)
  })

  // A subagent's TaskCreate (agentId set) goes to its own list; a TaskUpdate goes to whichever list holds the task.
  // Both only observe, so their .catch hands back the tool's own result instead of refusing it.
  on('tool.call', { tool: 'TaskCreate' }, async ($, e, next) => {
    const ran = await next(e)
    const { task } = (ran.result ?? {}) as { task?: { id: string } }
    const id = task?.id
    if (id !== undefined && !ran.isError) {
      await updateTasks($, e.agentId, list => ({ ...list, [id]: { subject: e.subject, status: 'pending' } }))
    }

    return ran
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'TaskUpdate' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.result !== undefined && !ran.isError) {
      await updateTasks($, await taskOwner($, e.agentId, e.taskId), list => updated(list, e.taskId, e))
    }

    return ran
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: PROGRESS }, async ($, e) => {
    const { done, total, taskId } = e as unknown as { done: number; total: number; taskId?: string }
    const error = reportError(done, total)
    if (error !== undefined) return { result: error }
    const reported = percent(done, total)
    const owner = taskId === undefined ? undefined : await taskOwner($, e.agentId, taskId)
    if (taskId !== undefined) {
      await updateTasks($, owner, list => {
        const task = list[taskId]
        return task === undefined ? list : { ...list, [taskId]: { ...task, percent: reported } }
      })
    }
    // A report on one of the agent's own tasks measures that task, not the agent.
    if (e.agentId !== undefined) {
      await updateAgent($, e.agentId, agent => ({ ...agent, callsSinceReport: 0, ...(owner === undefined && { percent: reported }) }))
    }

    return { result: 'ok' }
  })

  on('tool.call', { tool: TASKS }, async ($, e) => {
    const { tasks: items } = e as unknown as { tasks: unknown }
    if (e.agentId !== undefined) return { result: `only the main session sets the task list; report on a task with ${PROGRESS} and its taskId` }
    if (!Array.isArray(items) || !items.every(isItem)) return { result: `tasks must be a list of { id, subject, status }, status one of ${STATUSES.join(', ')}` }
    if (new Set(items.map(({ id }) => id)).size < items.length) return { result: 'each id must be unique' }
    const isFirst = Object.keys(await read($, tasks)).length === 0
    await update($, tasks, list => Object.fromEntries(items.map(({ id, subject, status }) => [id, { ...list[id], subject, status }])))
    if (isFirst && items.length > 0) await update($, view, () => 'tasks' as const)

    return { result: 'ok' }
  })

  // Reminds a subagent that works on without reporting; a refused call has no result to carry the reminder, so it is not counted.
  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    if (e.agentId === undefined || e.tool === PROGRESS || ran.deny !== undefined) return ran
    const list = await updateAgent($, e.agentId, agent => ({ ...agent, callsSinceReport: (agent.callsSinceReport ?? 0) + 1 }))
    const calls = list[e.agentId]?.callsSinceReport

    return calls !== undefined && calls % NUDGE_EVERY === 0 ? { ...ran, context: [...(ran.context ?? []), NUDGE] } : ran
  }).catch(($, e, next) => next(e))

  on('agent.spawn', async ($, e, next) => {
    const ran = await next(e)
    const id = ran.agentId
    if (id !== undefined) {
      await update($, agents, list => ({ ...list, [id]: { description: e.description, type: e.subagentType, status: 'running', tasks: {} } }))
    }

    return ran
  }).catch(($, e, next) => next(e))

  // A message can resume an ended agent under the same id.
  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) await updateAgent($, e.agentId, agent => ({ ...agent, status: 'running' }))

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const ran = await next(e)
    if (e.agentId !== undefined) await updateAgent($, e.agentId, agent => ({ ...agent, status: ENDED[e.reason] ?? 'failed' }))

    return ran
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const now = await read($, usage)
    if (now === null || e.props.hasSurvey) return next(e)

    const list = Object.entries(await read($, tasks))
    const spawned = Object.entries(await read($, agents))
    const open = await read($, view)
    const time = await $.clock.now()
    const done = list.filter(([, task]) => task.status === 'completed').length
    const ended = spawned.filter(([, agent]) => agent.status !== 'running').length
    const toggle = (to: View) => () => update($, view, v => (v === to ? 'none' : to))
    const lines =
      open === 'details'
        ? details(now).map(line => [line, line])
        : open === 'tasks'
          ? list.map(([id, task]) => [id, itemLine(`#${id}`, taskPercent(task), task.status, task.subject)])
          : open === 'agents'
            ? spawned.map(([id, agent]) => [id, itemLine(agent.type, agentPercent(agent), agent.status, agent.description)])
            : []

    const { Box, Button, Text } = $.ui.resolve(e)
    // bodyColumns counts terminal cells; a graphical surface draws Buttons wider than their cells, so a row sized to it wraps there.
    const width = e.surface === 'terminal' ? e.props.bodyColumns : undefined

    return (
      <Box flexDirection="column" width={width}>
        <Box flexDirection="row" gap={2}>
          <Text>
            <Text color="suggestion">●</Text> wdev
          </Text>
          <Text dimColor>{summary(now, time)}</Text>
          <Box flexGrow={1} />
          <Button key="review" plain label="Review" onPress={() => $.command.run({ command: 'wdev:review', args: '' })} />
          {list.length > 0 && <Button key="tasks" plain label={progress('Tasks', done, list.map(([, task]) => taskPercent(task)))} onPress={toggle('tasks')} />}
          {spawned.length > 0 && <Button key="agents" plain label={progress('Agents', ended, spawned.map(([, agent]) => agentPercent(agent)))} onPress={toggle('agents')} />}
          <Button key="details" plain label="Details" onPress={toggle('details')} />
        </Box>
        {lines.map(([key, line]) => (
          <Text key={key} dimColor>
            {line}
          </Text>
        ))}
      </Box>
    )
  })
}
