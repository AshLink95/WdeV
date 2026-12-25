<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo.png">
    <img src="assets/logo.png" width="240" alt="WdeV, the chill expert peer">
  </picture>
</p>

# <div align=center> WdeV </div>

Agentic coding plugin for working with an agent as an expert peer: the agent writes most of the code, you own the engineering.

Built for Claude Code. Other agents get the rules only (see [Other agents](#other-agents)).

- **Rules** (`AGENTS.md`): chill peer tone that reads you charitably and confirms or corrects your explain-backs, YAGNI, DRY, modular, review-sized diffs, doc comments over inline comments, follow hand-written code's style, docs both descriptive and concise, plan first on big work, a task list and a stop after each plan and each task, commits, pushes and destructive git only on request, reviews by a panel unless you ask for a brief or quick take, deliberate subagent use, XP on fresh repos. Injected at session start. Subagents get them minus the Response, Plan first and Subagents sections.
- **Plan hook**: approving a plan makes the agent create its task list, show it, and wait for your go. Under `/wdev:optimal` the approval is the go.
- **Git guard**: asks for your approval, from the main agent or any subagent, before git that:
  - adds, removes, commits or rewrites history: `add`, `rm`, `commit`, `cherry-pick`, `revert`, `am`, `reset`, `rebase`, `filter-branch`
  - can destroy work: `reset --hard`, `clean`, `restore`, `checkout <file>`, `merge --abort`, `stash drop`/`clear`, `branch -d`, `push --force`/`--delete`, `worktree remove --force` and the like

  Everything else runs freely, including plain `push`, `pull`, `merge`, `stash` and creating or switching branches. A git command your message asks for by spelling it out (`git commit`) runs without asking until your next message; one you rule out, ask about or only mention doesn't. What destroys work must be spelled out itself: `git reset` doesn't cover `git reset --hard`. The agent deletes branches it created without asking (marked in the repo's git config); any other branch asks.
- **Bar**: a one-line row above the prompt showing context % used, tokens, and each rate limit's % with the time until it renews. **Review** runs `/wdev:review` on the conversation's current target, **Tasks n/m %** (once the main session has tasks) expands the task list (in sessions without Claude Code's task tools the model sets it through a `tasks` tool, and it opens by itself the first time), **Agents n/m %** (once a subagent spawns) expands the subagents, each line with its status and %, **Details** expands tokens/window, limit reset times and session cost.
- **Progress**: measured, not guessed. The model counts the units of a task (files, tests, steps) up front and reports `done` of `total` through a `progress` tool; the bar does the division. Nothing unfinished shows 100%, running work without a report shows no figure, and the bar's totals average their items. A subagent that goes 8 tool calls without reporting gets a reminder.
- **Canary**: every response starts with your name, then your requests as simple bullets, and ends with short, direct answers to any questions you asked along with them. When that shape goes missing, the rules likely fell out of context.
- **`/wdev:handoff [focus]`**: writes `.wdev/handoff.md`: the canary in short form, then only what the next session needs for that focus. Run `/clear` after; the new session loads it once (or is told to read it, when it's too long to inject) and keeps it as `.wdev/handoff.last.md`.
- **`/wdev:delegate`, `/wdev:delegate-seq`, `/wdev:delegate-par`**: hand prompts to clean-context subagents, each briefed with only what it needs. Chain them in one message:

  ```
  /wdev:delegate-par audit hooks/ /wdev:delegate-par audit skills/ /wdev:delegate-seq merge both audits into one list
  ```

  Consecutive par segments run together. A seq segment gets the previous group's output and passes its own to the next group. Plain `/wdev:delegate` lets the model choose per segment.
- **`/wdev:delegate-par-tasks [instructions]`**: runs pending tasks with no unfinished blockers in parallel, one worker per task, and lists the rest as skipped. Workers don't commit; ask afterwards and each task gets its own commit with only its files.
- **`/wdev:swarm <goal>`**: 3-5 workers share one pool of units and coordinate themselves, for goals whose parts affect each other or turn up along the way. Through a `swarm` tool they message each other (delivered with the reader's next tool call) and claim units and files, first claim wins. The main session settles conflicts and checks the outcome.
- **`/wdev:optimal <prompt>`**: sizes the job up and runs the cheapest workflow that fits: inline, sequential, parallel or a swarm, mixed per stage. A large job stops once, for you to approve its plan; the rest runs through to a checked result. Doesn't commit unless you ask.
- **`/wdev:review [target] [short]`**: full review panel. 2-3 clean-context reviewers, each with a different lens, then `judge` settles on one verdict. `short` shortens only the report. Asking for a review in plain words runs the panel; say brief or quick for an inline answer without one.
- **`judge` agent**: settles between independent perspectives.
- **`physicist` agent**: classical mechanics, E&M, thermo/stat mech, quantum up to quantum information. Derives from postulates; anything looked up gets cited. Looks things up only on arXiv, APS, SciPost, Quantum, IOP, DOAJ, INSPIRE and doi.org; a hook blocks every other domain.

## Install

```
/plugin marketplace add AshLink95/WdeV
/plugin install wdev@wdev
```

If the shorthand fails: `/plugin marketplace add https://github.com/AshLink95/WdeV.git`.

Try it without installing: `git clone https://github.com/AshLink95/WdeV && claude --plugin-dir ./WdeV`.

Requires Node on `PATH`: every hook runs on Node. Without it the rules, canary, git guard and handoff silently do nothing.

## Limits

- **The git guard is a tripwire, not a sandbox.** It reads the command's text. Quoted, aliased and inline-script spellings are caught; git behind a variable (`$G commit`) or inside a script file is not. It covers git only, not `rm` and the like.
- **It can ask when it needn't**, e.g. for a request worded unusually, or git text next to a command that could run it.
- **`git checkout <name>` after a `cd` or with `-C` asks**, since the guard can't tell there whether it names a branch or a file. `git switch` doesn't.
- **No Node, no protection**, and nothing in the session says so. Check with `node --version`.
- **`/wdev:review` starts 3-4 agents**, and asking for a review or an opinion in plain words does too. Say brief or quick to avoid the cost.
- **All or nothing**: the canary, tone, stops and guard can't be turned off separately.
- **Tested on Claude Code 2.1.355 only.** The bar, progress and swarm need a version that supports plugin hook modules.
- **No benchmark results yet**: whether it improves outcomes, alone or next to other plugins, is unmeasured.

## Other agents

Copy `AGENTS.md` into your project root, or into the agent's global rules file. Add `User name: <your name>` at the top for the canary. Hooks and commands are Claude Code only: no git guard, physicist source allowlist, handoff loading, or slash commands. The copy mentions things those agents lack (hook approval for git, the `progress` tool, the `judge` and `physicist` agents, the review skill): adapt or drop those lines.

Don't copy `AGENTS.md` into a project that also uses the plugin. Claude Code loads it too, doubling the rules and giving subagents the main-session sections.

## Config

Canary name, first found wins:

1. `WDEV_NAME` environment variable
2. `name` in `~/.config/wdev/config.json` (`$XDG_CONFIG_HOME/wdev/config.json` if set)
3. `git config user.name`

Add `.wdev/` to your projects' `.gitignore`

## Develop

```
node --test tests/
claude plugin test .
```

`node --test` covers the hooks. The bar's and swarm's tests (`hooks/band/`, `hooks/swarm/`) import `claude-code/testing`, so only `claude plugin test` runs them.

Release: set the new version in `.claude-plugin/plugin.json` and in the loading lines of `hooks/hooks.json` (a test keeps them equal), then push. Installs update only when the version changes.

Benchmark (with vs without the plugin; costs API usage, 5 cases × 2 arms):

```
claude plugin eval . --scaffold --runs 1 --max-cost-usd 3 --no-publish --allow-tools "Bash(git:*)"
```

## License

[MIT with the Commons Clause](LICENSE): use, change and share it freely, but don't sell it.
