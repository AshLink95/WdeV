#!/usr/bin/env node
// @ts-check
/**
 * wdev hook. Usage: `node wdev.js session|subagent|plan`, hook JSON on stdin.
 *
 * session:  injects AGENTS.md with the user's name for the canary, plus a
 *           pending `.wdev/handoff.md` on startup/clear (consumed once).
 * subagent: injects AGENTS.md minus the main-session-only sections (canary,
 *           plans and stops, spawning subagents); SessionStart context never
 *           reaches subagents.
 * plan:     after ExitPlanMode, tells the agent to create the task list, then stop.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const RULES_PATH = path.join(__dirname, '..', 'AGENTS.md');

/** AGENTS.md sections a subagent can't follow: it has no user to talk to and must not fan out. */
const MAIN_ONLY = /^## (Response|Plan first|Subagents)\r?\n[\s\S]*?(?=^## |(?![\s\S]))/gm;

/** Most characters of additionalContext Claude Code shows whole; past it, the model gets a preview. */
const CONTEXT_MAX = 10_000;

/** Claude Code hookEventName per CLI event. */
const HOOK_EVENTS = { session: 'SessionStart', subagent: 'SubagentStart', plan: 'PostToolUse' };

/**
 * User name for the canary: WDEV_NAME, then wdev config.json `name`, then git user.name.
 * @returns {string | null} null if none is set
 */
function resolveName() {
  const fromEnv = process.env.WDEV_NAME?.trim();
  if (fromEnv) return fromEnv;
  const configDir = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  try {
    const { name } = JSON.parse(fs.readFileSync(path.join(configDir, 'wdev', 'config.json'), 'utf8').replace(/^\uFEFF/, ''));
    const fromConfig = String(name ?? '').trim();
    if (fromConfig) return fromConfig;
  } catch (e) {}
  try {
    return execFileSync('git', ['config', 'user.name'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch (e) {
    return null;
  }
}

/**
 * Returns the pending handoff and renames it to handoff.last.md; where that fails it stays pending.
 * Only a regular file in a real directory counts: a cloned repo could ship a symlink to a secret.
 * @param {string} cwd project root
 * @returns {{text: string, file: string} | null} the text and where it now is; null if none is pending
 */
function takeHandoff(cwd) {
  const dir = path.join(cwd, '.wdev');
  const file = path.join(dir, 'handoff.md');
  const last = path.join(dir, 'handoff.last.md');
  let text;
  try {
    if (!fs.lstatSync(dir).isDirectory() || !fs.lstatSync(file).isFile()) return null;
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    return null;
  }
  try {
    fs.renameSync(file, last);
    return { text, file: last };
  } catch (e) {
    return { text, file };
  }
}

/**
 * Builds the additionalContext string for a hook event from its stdin payload.
 * @param {string} event `session`, `subagent` or `plan`
 * @param {{source?: string, cwd?: string}} input
 * @returns {string}
 */
function buildContext(event, input) {
  if (event === 'plan') return 'Plan approved. Before any other work: create the plan\'s task list with `TaskCreate`, or `mcp__wdev__tasks` in sessions without it (one item per reviewable commit) and show it. Then stop and wait for the user to say go. Exception: under `/wdev:optimal` the approval is the go, so start without stopping.';
  const rules = fs.readFileSync(RULES_PATH, 'utf8');
  if (event === 'subagent') return rules.replace(MAIN_ONLY, '');

  const name = resolveName();
  let out = (name
    ? `User name: ${name}`
    : 'User name: unknown. Ask for it once, then suggest setting WDEV_NAME.') + '\n\n' + rules;
  if (input.source === 'startup' || input.source === 'clear') {
    const handoff = takeHandoff(input.cwd || process.cwd());
    if (handoff) {
      const title = '\n\n# HANDOFF FROM PREVIOUS SESSION\n\n';
      const whole = out + title + 'Continue from here.\n\n' + handoff.text;
      out = whole.length <= CONTEXT_MAX ? whole : out + title + `Too long to show here. Read all of \`${handoff.file}\` before anything else, then continue from there.`;
    }
  }
  return out;
}

if (require.main === module) {
  const event = process.argv[2];
  let raw = '';
  process.stdin.on('data', (c) => { raw += c; });
  process.stdin.on('end', () => {
    try {
      let input = {};
      try { input = JSON.parse(raw.replace(/^\uFEFF/, '')); } catch (e) {}
      const hookEventName = HOOK_EVENTS[event];
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: { hookEventName, additionalContext: buildContext(event, input) },
      }));
    } catch (e) {
      // Silent fail: a broken hook must never block the session.
    }
  });
}

module.exports = { HOOK_EVENTS, buildContext, resolveName, takeHandoff };
