#!/usr/bin/env node
// @ts-check
/**
 * wdev git guard. Pairs with the Git rule in AGENTS.md. By argument:
 *
 * (none)   PreToolUse for shell tools (Bash, Monitor, PowerShell): asks the user before git that
 *          adds, removes, commits, rewrites history or can destroy work, whoever runs it (main
 *          agent or subagent). Other git runs freely, plain pushes, pulls and branch switches included.
 * prompt   UserPromptSubmit: records the git the user's message asks for by spelling it out
 *          (`git commit`): until the next message, that runs without asking. What can destroy work
 *          (`--hard`, `--force`) has to be spelled out itself.
 * created  PostToolUse: marks a branch the agent created, which it may then delete without asking.
 *
 * A tripwire, not a sandbox: git behind a variable (`${G} commit`) or in a script file gets past it.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { invocations, named, words } = require('./git-parse');

/** @typedef {import('./git-parse').Git} Git */

/** Subcommands that always ask; `isGuarded` has the ones that ask only in some forms. */
const GUARDED = new Set(['add', 'rm', 'commit', 'cherry-pick', 'revert', 'am', 'reset', 'rebase', 'filter-branch', 'filter-repo']);

/** `-f`, alone or among other short flags. */
const FORCE = /^(?:--force|-[a-zA-Z]*f[a-zA-Z]*)$/;

/** A path that takes in the whole tree. */
const WHOLE = /^(?:\.\/?|:\/?|\*)$/;

/**
 * Per subcommand, the arguments that make it destroy work, by the name they are asked for under.
 * @type {Record<string, Record<string, RegExp>>}
 */
const DESTROYS = {
  reset: { '--hard': /^--hard$/, '--merge': /^--merge$/ },
  checkout: { '--force': FORCE, '-B': /^-B/, '--': /^--$/, '--pathspec-from-file': /^--pathspec-from-file/, '.': WHOLE },
  switch: { '--force': FORCE, '--discard-changes': /^--discard-changes$/, '-C': /^(?:-C|--force-create)/ },
  merge: { '--abort': /^--abort$/ },
  restore: { '.': WHOLE },
  clean: { '-d': /^-[a-zA-Z]*d/, '-x': /^-[a-zA-Z]*x/i },
  stash: { drop: /^drop$/, clear: /^clear$/ },
  branch: { '--force': /^(?:--force|-[a-zA-Z]*[fMC][a-zA-Z]*)$/ },
  push: {
    '--force': /^(?:--force(?:-with-lease|-if-includes)?(?:=.*)?|-[a-zA-Z]*f[a-zA-Z]*|\+.+)$/,
    '--delete': /^(?:--delete|-[a-zA-Z]*d[a-zA-Z]*|:.+)$/,
    '--mirror': /^--mirror$/,
    '--prune': /^--prune$/,
  },
  worktree: { '--force': FORCE },
  rm: { '--force': FORCE },
  gc: { '--prune': /^--prune/ },
  reflog: { expire: /^expire$/, delete: /^delete$/ },
  'update-ref': { '-d': /^(?:-d|--stdin)$/ },
};

/** The flag of a `git branch` that deletes. */
const BRANCH_DELETE = /^(?:--delete|-[a-zA-Z]*[dD][a-zA-Z]*)$/;

/** Where the git subcommands of each session's last message are kept: one file per session that has any. */
const ASKED = path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), 'wdev', 'git-asked');

/** @param {string} session */
const askedFile = (session) => path.join(ASKED, `${session.replace(/[^\w-]/g, '_')}.json`);

/** @param {string} reason */
const ask = (reason) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: `wdev: ${reason}` } });

/** @typedef {(word: string) => boolean} IsPath Whether `git checkout <word>` would overwrite a file, not switch branches. */

/** `git checkout` flags that make a branch, so what follows is its name and start, not files. */
const CHECKOUT_BRANCH = /^(?:-[bB]|--orphan|-t|--track(?:=.*)?)$/;

/**
 * The files a `git checkout` without `--` overwrites: `<file>`, or anything after a first `<commit>`.
 * @param {string[]} given
 * @param {IsPath} isPath
 */
function overwritten(given, isPath) {
  if (given.includes('--') || given.some((word) => CHECKOUT_BRANCH.test(word))) return [];
  return given.filter((word) => !word.startsWith('-') && !WHOLE.test(word)).filter((word, i) => i > 0 || isPath(word));
}

/**
 * Whether one git invocation asks although it destroys nothing by a form in `destroys`.
 * @param {Git} git
 */
function isGuarded({ sub = '', args }) {
  const given = words(args);
  if (sub === 'clean') return !given.some((word) => /^(?:--dry-run|-[a-zA-Z]*n[a-zA-Z]*)$/.test(word));
  // Unstaging alone leaves the files as they are.
  if (sub === 'restore') return !given.some((word) => /^(?:--staged|-S)$/.test(word)) || given.some((word) => /^(?:--worktree|-[A-Z]*W[A-Z]*)$/.test(word));
  return GUARDED.has(sub);
}

/**
 * What an invocation destroys work by, each as it has to be asked for: `reset --hard`,
 * `branch -d <name>` for each branch it deletes, or `checkout <file>` for each file it overwrites.
 * @param {Git} git
 * @param {IsPath} isPath
 * @returns {string[]}
 */
function destroys({ sub = '', args }, isPath) {
  const given = words(args);
  if (sub === 'branch' && given.some((word) => BRANCH_DELETE.test(word))) {
    const names = given.filter((word) => !word.startsWith('-'));
    return names.length > 0 ? names.map((name) => `branch -d ${name}`) : ['branch -d'];
  }
  const forms = Object.hasOwn(DESTROYS, sub) ? Object.entries(DESTROYS[sub]) : [];
  const files = sub === 'checkout' ? overwritten(given, isPath) : [];
  return [...forms.filter(([, form]) => given.some((word) => form.test(word))).map(([name]) => name), ...files].map((name) => `${sub} ${name}`);
}

/**
 * What has to be asked for before an invocation runs: each way it destroys work, else its subcommand.
 * @param {Git} git
 * @param {IsPath} isPath
 * @returns {string[]}
 */
function needs(git, isPath) {
  // `clean -n` and a plain unstaging `restore` destroy nothing, whatever their other arguments.
  if ((git.sub === 'clean' || git.sub === 'restore') && !isGuarded(git)) return [];
  const destroyed = destroys(git, isPath);
  if (destroyed.length > 0) return destroyed;
  return isGuarded(git) ? [git.sub || ''] : [];
}

/** A command that may work on another repository than its working directory's. */
const ELSEWHERE = /\b(?:cd|pushd|popd)\b|\s-C|--git-dir|--work-tree|GIT_/;

/**
 * Hook output for one PreToolUse payload, or null to let the call through untouched.
 * @param {{tool_input?: {command?: string}}} input
 * @param {string[]} asked what the user's last message spelled out, as `needs` names it
 * @param {{aliases?: Record<string, string>, isAgents?: (branch: string) => boolean, isPath?: IsPath}} [repo] its aliases, whether the agent created a branch, and whether a word names a file
 * @returns {object | null}
 */
function decide(input, asked = [], { aliases, isAgents = () => false, isPath = () => false } = {}) {
  const command = String(input.tool_input?.command || '');
  const own = (need) => need.startsWith('branch -d ') && !ELSEWHERE.test(command) && isAgents(need.slice('branch -d '.length));
  // Globs, variables and pathspecs, or another directory's files, can't be looked up: they count as files.
  const isFile = (word) => /[*?[$`:]/.test(word) || ELSEWHERE.test(command) || isPath(word);
  const missing = [...new Set(invocations(command, aliases).flatMap((git) => needs(git, isFile)))].filter((need) => !asked.includes(need) && !own(need));
  return missing.length > 0 ? ask(`your message didn't ask for ${missing.map((need) => `\`git ${need}\``).join(', ')}, so it needs your approval.`) : null;
}

/** Runs git in a directory; its output, or empty when it fails. */
function git(cwd, ...args) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return '';
  }
}

/** The git aliases in effect in a directory, read only for a text that names git. */
const aliasesFor = (text, cwd) => (/\bgit\b/.test(text)
  ? Object.fromEntries(git(cwd, 'config', '-z', '--get-regexp', '^alias\\.').split('\0').filter(Boolean).map((entry) => {
    const [key, ...value] = entry.split('\n');
    return [key.slice('alias.'.length), value.join('\n')];
  }))
  : {});

/** The config key that marks a branch as the agent's. Git drops it with the branch and moves it on a rename. */
const markOf = (branch) => `branch.${branch}.wdev-agent`;

/**
 * The branches a command that succeeded must have created: only where each part had to succeed (`&&`)
 * and in the working directory's repository. Forced creation (`-B`) may have taken over a branch, so it doesn't count.
 * @param {string} command
 * @returns {string[]}
 */
function createdBranches(command) {
  const plain = command.replace(/\d*>&\d/g, '');
  if (/[;|\n()`$]/.test(plain) || /&/.test(plain.replace(/&&/g, '')) || ELSEWHERE.test(plain)) return [];
  return named(plain).flatMap(({ sub, args }) => {
    const given = words(args);
    const after = (flag) => given[given.findIndex((word) => flag.test(word)) + 1];
    const isFlagged = (flag) => given.some((word) => flag.test(word));
    if (sub === 'branch') return given.length > 0 && !isFlagged(/^-/) ? [given[0]] : [];
    if (sub === 'checkout' || (sub === 'worktree' && given[0] === 'add')) return isFlagged(/^-b$/) ? [after(/^-b$/)] : [];
    return sub === 'switch' && isFlagged(/^(?:-c|--create)$/) ? [after(/^(?:-c|--create)$/)] : [];
  }).filter(Boolean);
}

/**
 * Marks the branches a finished shell call created as the agent's. One sent to the background has not succeeded yet.
 * @param {{cwd?: string, tool_input?: {command?: string, run_in_background?: boolean}, tool_response?: {backgroundTaskId?: string}}} input
 */
function mark({ cwd, tool_input, tool_response }) {
  if (tool_input?.run_in_background || tool_response?.backgroundTaskId) return;
  for (const branch of createdBranches(String(tool_input?.command || ''))) {
    if (git(cwd, 'show-ref', '--verify', `refs/heads/${branch}`)) git(cwd, 'config', markOf(branch), 'true');
  }
}

/**
 * A clause that rules something out, up to its punctuation: `don't git push`, `hold off on git push`.
 * One that ends in a colon takes the lines below it, up to a blank one.
 */
const NEGATED = /\b(?:no|not|never|cannot|without|avoid|stop|skip|wait|hold off|before|until|instead of|rather than|\w+n['’]t|dont|cant|wont|shouldnt|mustnt)\b(?:,[^,;!?\n]*,)?(?:(?!\w\.\s)[^,;!?\n])*(?:(?<=:\s*)\n(?:[^\n]+(?:\n|$))*)?/gi;

/** A sentence that asks about git, not for it; `can you git push?` asks for it. */
const QUESTION = /^(?!\W*(?:can|could|would|will) you\b)(?:.*\?\W*$|\W*(?:what|why|how|when|where|which|who|does|did|is|are|should|explain)\b)/i;

/** What comes before a git that is asked for: the start of a clause, or a request word. */
const REQUESTED = /(?:^|[,;:&|()–—]|\b(?:run|do|execute|try|use|please|then|and|also|just|now|you|to|with|yes|ok|okay|finally|next))\s*["'`*$>-]*\s*$/i;

/** What follows a git that is only talked about: `git push failed`. */
const STATED = /^["'`]?\s+(?:is|was|has|had|does|did|fail(?:s|ed)?|should|must|can|could|would|will|keeps|gives|gave|says|said|errors?)\b/i;

/**
 * The guarded git a message asks for by spelling it out, as `needs` names it. Ones it rules out,
 * asks about or only mentions don't count; when in doubt it grants nothing, so the hook asks.
 * @param {string} prompt
 * @param {Record<string, string>} [aliases]
 * @returns {string[]}
 */
function spelledOut(prompt, aliases) {
  const sentences = prompt.replace(NEGATED, '').split(/(?<=[.!?])\s+|\n+/).filter((sentence) => !QUESTION.test(sentence));
  return [...new Set(sentences.flatMap((sentence) => sentence.split(/(?=\bgit\b)/).flatMap((text, i, parts) => {
    if (!text.startsWith('git') || !REQUESTED.test(parts.slice(0, i).join(''))) return [];
    // Punctuation that ends a word is the sentence's, but a lone `.` is a path.
    return named(text.replace(/(?<=\S)[.,!?:]+(?=\s|$)/g, ''), aliases).flatMap((git) => {
      const asked = STATED.test(git.args) ? [] : needs(git, () => true);
      return git.sub && asked.length > 0 ? [git.sub, ...asked] : [];
    });
  })))];
}

/**
 * Records the git subcommands the user's message spells out, replacing the last message's. Prompts
 * the machine sends (task notifications, wakeups) are not the user's and leave the record alone.
 * @param {{session_id?: string, cwd?: string, prompt?: string, source?: string}} input
 */
function record(input) {
  if (!input.session_id || (input.source && input.source !== 'user' && input.source !== 'sdk')) return;
  const file = askedFile(input.session_id);
  // The old grant goes first, so a failed write can't leave it standing.
  fs.rmSync(file, { force: true });
  const prompt = String(input.prompt || '');
  const asked = spelledOut(prompt, aliasesFor(prompt, input.cwd));
  if (asked.length === 0) return;
  fs.mkdirSync(ASKED, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(asked));
}

/**
 * The subcommands the session's last message spelled out; none without a record for that session.
 * @param {string | undefined} session
 * @returns {string[]}
 */
function askedFor(session) {
  try {
    return session ? JSON.parse(fs.readFileSync(askedFile(session), 'utf8')) : [];
  } catch {
    return [];
  }
}

if (require.main === module) {
  const mode = process.argv[2];
  let raw = '';
  process.stdin.on('data', (c) => { raw += c; });
  process.stdin.on('end', () => {
    try {
      const input = JSON.parse(raw.replace(/^﻿/, ''));
      if (mode === 'prompt') return record(input);
      if (mode === 'created') return mark(input);
      const out = decide(input, askedFor(input.session_id), {
        aliases: aliasesFor(String(input.tool_input?.command || ''), input.cwd),
        isAgents: (branch) => git(input.cwd, 'config', '--get', markOf(branch)).trim() === 'true',
        isPath: (word) => fs.existsSync(path.resolve(input.cwd || '.', word)),
      });
      if (out) process.stdout.write(JSON.stringify(out));
    } catch (e) {
      // Unparseable tool input can't rule out git, so fail closed; a prompt or branch not recorded grants nothing.
      if (!mode) process.stdout.write(JSON.stringify(ask('could not read this command, so it needs your approval.')));
    }
  });
}

module.exports = { decide, spelledOut, createdBranches };
