import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Swarm } from '../../types'

const swarms = atom({ plugin: 'wdev', key: 'swarms' } as const, {})
const agents = atom({ plugin: 'wdev', key: 'agents' } as const, {})

/** The swarm tool, as the model calls it. */
const SWARM = 'mcp__wdev__swarm'

/** Every other tool. */
const OTHERS = /^(?!mcp__wdev__swarm$)/

/** The main session's sender id and name; it is never a member. */
const MAIN = 'main'

const NEW: Swarm = { members: {}, messages: [], claims: {} }

type Caller = { id: string; name: string }
type Input = { swarm: string; text?: string; claim?: string; release?: string }

/** A record's own entry: names and claims are the model's words, `constructor` included. */
const own = <T>(record: Record<string, T>, key: string): T | undefined => (Object.hasOwn(record, key) ? record[key] : undefined)

/** What is wrong with a call's input, if anything. */
const problem = (input: Record<string, unknown>) => {
  if (typeof input.swarm !== 'string' || input.swarm.trim() === '') return 'swarm must be a non-empty name'
  const bad = ['text', 'claim', 'release'].find(key => input[key] !== undefined && typeof input[key] !== 'string')
  return bad && `${bad} must be a string`
}

/** The input with its names trimmed, so `"x "` is `"x"` to everyone. */
const trimmed = ({ swarm, text, claim, release }: Input): Input => ({ swarm: swarm.trim(), text, claim: claim?.trim(), release: release?.trim() })

/** Adds the caller as a member that has read nothing; the main session and a member change nothing. */
const joined = (swarm: Swarm, { id, name }: Caller): Swarm =>
  id === MAIN || own(swarm.members, id) ? swarm : { ...swarm, members: { ...swarm.members, [id]: { name, read: 0 } } }

const sent = (swarm: Swarm, { id, name }: Caller, text: string): Swarm => ({
  ...swarm,
  messages: [...swarm.messages, { from: id, name, text }],
})

const holderName = (swarm: Swarm, id: string) => own(swarm.members, id)?.name ?? id

/** Gives up a claim its holder, or the main session, releases; with what came of it. */
const released = (swarm: Swarm, { id }: Caller, unit: string): [Swarm, string] => {
  const holder = own(swarm.claims, unit)
  if (holder === undefined) return [swarm, `Not released: nobody holds "${unit}".`]
  if (holder !== id && id !== MAIN) return [swarm, `Not released: "${unit}" is held by ${holderName(swarm, holder)}.`]
  const { [unit]: _, ...claims } = swarm.claims
  return [{ ...swarm, claims }, `Released "${unit}".`]
}

/** Gives a free claim to the member asking first; with what came of it. */
const claimed = (swarm: Swarm, { id }: Caller, unit: string): [Swarm, string] => {
  if (id === MAIN) return [swarm, 'Not claimed: only members can claim.']
  const holder = own(swarm.claims, unit)
  if (holder === id) return [swarm, `"${unit}" is already yours.`]
  if (holder !== undefined) return [swarm, `Not claimed: "${unit}" is held by ${holderName(swarm, holder)}.`]
  return [{ ...swarm, claims: { ...swarm.claims, [unit]: id } }, `Claimed "${unit}".`]
}

const lines = (messages: Swarm['messages']) => messages.map(({ name, text }) => `${name}: ${text}`).join('\n')

/** A member's unread messages from others as it reads them, undefined without any, and the swarm with them read. */
const delivered = (swarm: Swarm, name: string, id: string): [Swarm, string | undefined] => {
  const member = own(swarm.members, id)
  const unread = member ? swarm.messages.slice(member.read).filter(message => message.from !== id) : []
  if (member === undefined || unread.length === 0) return [swarm, undefined]
  return [
    { ...swarm, members: { ...swarm.members, [id]: { ...member, read: swarm.messages.length } } },
    `Messages from other agents in swarm "${name}", not from the user:\n${lines(unread)}`,
  ]
}

/** The whole swarm as the main session reads it. */
const overview = (swarm: Swarm) => {
  const claims = Object.entries(swarm.claims).map(([unit, id]) => `${unit}: ${holderName(swarm, id)}`)
  return `Messages:\n${lines(swarm.messages) || 'none'}\n\nClaims:\n${claims.join('\n') || 'none'}`
}

/** One swarm call: the swarm as it leaves it, and the text it answers. An empty optional string counts as left out. */
const called = (before: Swarm, caller: Caller, { swarm: name, text, claim, release }: Input): [Swarm, string] => {
  const done: string[] = []
  let swarm = joined(before, caller)
  let outcome: string
  if (text) {
    swarm = sent(swarm, caller, text)
    done.push('Sent.')
  }
  if (release) {
    ;[swarm, outcome] = released(swarm, caller, release)
    done.push(outcome)
  }
  if (claim) {
    ;[swarm, outcome] = claimed(swarm, caller, claim)
    done.push(outcome)
  }
  const [after, inbox] = delivered(swarm, name, caller.id)
  const shown = caller.id === MAIN ? overview(after) : (inbox ?? 'No unread messages.')

  return [after, [done.join('\n'), shown].filter(Boolean).join('\n\n')]
}

/** Takes a member's unread messages of every swarm it is in, one text per swarm, and marks them read. */
const takeUnread = async ($: EngineInterface, id: string) => {
  const waits = Object.entries(await read($, swarms)).some(([name, swarm]) => delivered(swarm, name, id)[1] !== undefined)
  let texts: string[] = []
  if (!waits) return texts
  await update($, swarms, all => {
    const taken = Object.entries(all).map(([name, swarm]) => [name, ...delivered(swarm, name, id)] as const)
    texts = taken.flatMap(([, , text]) => text ?? [])
    return Object.fromEntries(taken.map(([name, swarm]) => [name, swarm]))
  })

  return texts
}

/** The `swarm` tool: messages and claims shared by the agents of a swarm. */
export const registerSwarm: Register = on => {
  // The engine allows one matcherless hook per event and module, and the band holds session.start's; this matches every start.
  on('session.start', { isInteractive: [true, false] }, async ($, e, next) => {
    const started = await next(e)
    await $.tool.register({
      name: 'swarm',
      description:
        'Talks to the other agents of a swarm and claims work in it. The first call with a swarm name joins it. Every call returns your unread messages; they also arrive with the results of your other tools. The main session gets the full log and the claims instead, and cannot claim.',
      inputSchema: {
        type: 'object',
        properties: {
          swarm: { type: 'string', description: "The swarm's name" },
          text: { type: 'string', description: 'A message to every other member' },
          claim: { type: 'string', description: 'A unit of work or file path to hold, spelled the same by everyone; the first to claim it holds it' },
          release: { type: 'string', description: 'A claim you hold to give up, applied before claim; the main session may release any' },
        },
        required: ['swarm'],
      },
      isDeferred: false,
    })

    return started
  })

  // /clear and /resume swap the conversation without a session.start; its swarms go with it.
  on('session.end', { reason: ['clear', 'resume'] }, async ($, e, next) => {
    await update($, swarms, () => ({}))

    return next(e)
  })

  on('tool.call', { tool: SWARM }, async ($, e) => {
    const wrong = problem(e as unknown as Record<string, unknown>)
    if (wrong) return { result: wrong }
    const input = trimmed(e as unknown as Input)
    const id = e.agentId ?? MAIN
    const caller = { id, name: own(await read($, agents), id)?.description ?? id }
    let result = ''
    // update runs again when another call wrote first, so the last run's answer is the one that holds.
    await update($, swarms, all => {
      const [swarm, answer] = called(own(all, input.swarm) ?? NEW, caller, input)
      result = answer
      return { ...all, [input.swarm]: swarm }
    })

    return { result }
  })

  // A denied call has no context to carry messages, so they wait for the next one.
  on('tool.call', { tool: OTHERS }, async ($, e, next) => {
    const ran = await next(e)
    if (e.agentId === undefined || ran.deny !== undefined) return ran
    const texts = await takeUnread($, e.agentId)

    return texts.length === 0 ? ran : { ...ran, context: [...(ran.context ?? []), ...texts] }
  }).catch(($, e, next) => next(e))
}
