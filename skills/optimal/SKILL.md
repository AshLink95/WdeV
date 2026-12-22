---
name: optimal
description: Run a prompt through the workflow that fits it, from inline work to a planned mix of sequential, parallel and swarm stages, with measured progress in the bar. Use when the user invokes /optimal.
argument-hint: "<prompt>"
disable-model-invocation: true
---

Arguments: $ARGUMENTS

Invoking this is the go for the whole job: it overrides the stop after each task. The only stop before the report is plan approval, for a large job. If there is no prompt in the arguments, take it from the conversation; if that's unclear, ask.

## 1. Size it up

Read just enough to know what the job touches and which parts depend on each other.

- **Small**: one reviewable change, or a question. Skip to section 4 with a single inline stage. No plan, no task list.
- **Medium**: several units, approach clear. Skip section 2.
- **Large**: a non-trivial feature or refactor, unfamiliar code, or design decisions that are the user's. Do section 2.

## 2. Plan (large only)

Enter plan mode. The plan holds the decisions, the tasks, and the stages with their shapes (section 4). Its approval is the go: create the tasks and start, without stopping again.

## 3. Create the tasks

One per reviewable change, with `TaskCreate`, or `mcp__wdev__tasks` in sessions without it. Each has:

- **Units** that can be counted before starting: files, tests, cases, steps. They are the `total` its progress is reported against. A task with one unit can only show 0 or 100%, so split it into steps that can each be checked.
- **A done condition** that can be checked.

## 4. Pick a shape per stage

Group the tasks into stages by dependency, then give each stage the cheapest shape that fits, in this order:

| Shape | When |
| --- | --- |
| inline | small, self-contained, or needs this session's context |
| seq | each step needs the last one's output, and is big enough to deserve a clean context |
| par | independent parts that touch separate files |
| swarm | parts affect each other, or work is discovered along the way |

Say the choice and why in one line, e.g. `par (3 separate modules), then inline (wire them up)`. If a stage's result changes what fits, pick again and say so.

## 5. Run

- **inline**: do it here.
- **seq, par**: follow sections 3 and 4 of `../delegate/SKILL.md` (relative to this skill's base directory), one segment per task.
- **swarm**: follow sections 2 to 6 of `../swarm/SKILL.md`, with the stage as the goal and its tasks as the pool.

Mark a task `in_progress` when its work starts and `completed` only once its done condition is checked. Report `mcp__wdev__progress` with the `taskId` after each finished unit; workers report their own. Every worker is also told: no git commands.

If a task fails, fix it or relaunch it once with what went wrong. If it fails again, leave it open, go on with what doesn't depend on it, and report it.

## 6. Verify

Check the whole result yourself, not only the workers' word: run the tests, or read the code against each done condition.

## 7. Report

Outcome first. Then one line per task: result, files changed. Then failures and anything unverified. Commit only when the user asks.
