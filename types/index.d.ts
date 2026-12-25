/** One task made with TaskCreate or the `tasks` tool, as last updated; `percent` as the model last reported it, `by` the subagent that made it. */
export type Task = { subject: string; status: string; percent?: number; by?: string }

/** One subagent spawned this session, as its last turn left it, with the `percent` it last reported, and its tool calls since then. */
export type Agent = { description: string; type: string; status: string; percent?: number; callsSinceReport?: number }

/** One swarm: who joined, what they said, and who holds each claimed unit or file. Agents go by id. */
export type Swarm = {
  /** Members by agent id; `read` is how many of `messages` each has been given. */
  members: Record<string, { name: string; read: number }>
  /** `from` is the sender's agent id, or `main`. */
  messages: { from: string; name: string; text: string }[]
  /** The claiming agent's id by unit or path. */
  claims: Record<string, string>
}

/** Which panel the band shows under its row. */
export type View = 'none' | 'details' | 'tasks' | 'agents'

declare module 'claude-code' {
  interface PluginState {
    wdev: {
      /** `$.session.usage()` as last read; null before the first read. */
      usage: SessionUsage | null
      /** The session's tasks by id, its subagents' included; kept with the conversation. */
      tasks: Record<string, Task>
      /** Subagents by id. */
      agents: Record<string, Agent>
      view: View
      /** Swarms by name. */
      swarms: Record<string, Swarm>
    }
  }
}
