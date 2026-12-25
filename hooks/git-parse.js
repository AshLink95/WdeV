// @ts-check
/**
 * Finds the git a shell command would run, for the git guard. Regexes over the command's text, not a
 * shell: quoted, aliased and listed (`['git', 'push']`) spellings are found, and git in text that is
 * only data (`grep "git push"`, a commit message) is not. In doubt it counts as run.
 */

/** @typedef {{sub: string | undefined, args: string}} Git One invocation: its subcommand and the text of its arguments. */

/** A quoted string. */
const QUOTED = /"(?:[^"\\]|\\[\s\S])*"|'[^']*'/.source;

/** One shell word: quoted parts, substitutions (one nesting deep), escaped characters, plain ones. */
const WORD = `(?:${QUOTED}|\\$\\((?:[^()]|\\([^()]*\\))*\\)|\`[^\`]*\`|\\\\.|\\$(?!\\()|[^\\s"'\`\\\\$;&|()<>])+`;

/** Space between words of one command; a newline ends the command. */
const GAP = /[^\S\r\n]+/.source;

/**
 * Each `git` command word (bare, quoted, next to a shell operator, or a path like `/usr/bin/git`),
 * skipping global options and their values: group 2 is its subcommand. A `git-<sub>` binary
 * (e.g. `/usr/lib/git-core/git-commit`) gives `<sub>` in group 3. Group 4 is the arguments, up to
 * the next shell operator or parenthesis, so git nested in `$(...)` matches on its own.
 */
const GIT = new RegExp(
  `(^|[^\\w.-])git(?:(?:\\.exe)?["']?(?![\\w./-])`
  + `(?:${GAP}(?:(?:-[Cc]|--(?:git-dir|work-tree|namespace|config-env|attr-source))${GAP}${WORD}|-{1,2}[\\w-]+(?:=${WORD})?))*`
  + `(?:${GAP}([\\w-]+))?|-([\\w-]+)(?![\\w./-]))([^;&|\\n()\`]*)`, 'gm');

/** Subcommands whose arguments can hold a command to run (`git submodule foreach 'git pull'`). */
const RUNNERS = new Set(['submodule', 'bisect']);

/** A backslash-newline, which the shell reads as a space between words. */
const CONTINUATION = /\\\r?\n/g;

/** Redirects and comments: shell syntax among the arguments, not arguments. */
const NOT_ARGS = /\d*>{1,2}\s*\S*|\s#.*/g;

/** Commands that only read, print or send their arguments. */
const READERS = 'grep|egrep|fgrep|rg|ag|ack|echo|printf|man|which|type|cat|tee|ls|head|tail|wc|gh';

/** A command that could run text it is given, or a file just written. Where one is, no text is only data. */
const RUNS_TEXT = /(?:^|[\s;&|(/])(?:(?:ba|z|da|k|fi)?sh|xargs|eval|source|parallel|python[\d.]*|node|perl|ruby|ssh|chmod)(?=\s|$)|(?:^|[;&|(\n])\s*\.{0,2}\/|(?:^|[;&|(\n])\s*\.\s/;

/** Command substitution, which runs even inside data. */
const SUBSTITUTES = /\$\(|`|<\(/;

/** A heredoc fed to a reader or git: head, quote of its delimiter, delimiter, body, end. */
const HEREDOC = new RegExp(`(\\b(?:${READERS}|git)\\b[^\\n;&|]*<<-?\\s*(["']?)(\\w+)\\2[^\\n]*\\n)([\\s\\S]*?)(^\\s*\\3(?=\\s|\\)|$))`, 'gm');

/** Left to right, so nothing inside quotes is taken for a command: a message option and its value, a quoted string, an escape, a comment, a reader and its arguments. */
const DATA = new RegExp(
  `(\\s(?:-[a-zA-Z]*m|--message|--grep|-S|-G)(?:=|\\s+)?)(${QUOTED})|${QUOTED}|\\\\.|(?<![^\\s;&|(])(#)[^\\n]*`
  + `|(?<=^|[;&|(\\n])(\\s*(?:${READERS})(?=\\s))((?:${GAP}${WORD})*)`, 'g');

/** A command's text without the parts that are only data. */
function withoutData(text) {
  const bodiless = text.replace(HEREDOC, (all, head, quote, _, body, end) => (!quote && SUBSTITUTES.test(body) ? all : head + end));
  const bare = bodiless.replace(new RegExp(QUOTED, 'g'), (quoted) => (SUBSTITUTES.test(quoted) ? quoted : ''));
  if (RUNS_TEXT.test(bare)) return text;
  return bodiless.replace(DATA, (all, option, value, comment, reader, args) => {
    if (comment) return '';
    if (option) return SUBSTITUTES.test(value) ? all : option;
    return reader && !SUBSTITUTES.test(args) ? reader : all;
  });
}

/** A command's text as the shell joins its words (`git "push"`, `g\it`), a list of strings (`['git', 'push']`) spelled as words. */
const unquoted = (text) => text.replace(/["'],\s*["']/g, ' ').replace(/["']|\\(?=\S)/g, '');

/**
 * Each git a text names, those a runner subcommand or an alias holds included.
 * @param {string} text
 * @param {Record<string, string>} [aliases]
 * @returns {Git[]}
 */
function named(text, aliases = {}) {
  return [...text.matchAll(GIT)].flatMap((m) => {
    const git = { sub: m[2] || m[3], args: m[4].replace(NOT_ARGS, '') };
    if (git.sub && Object.hasOwn(aliases, git.sub)) {
      const { [git.sub]: value, ...rest } = aliases;
      return named(value.startsWith('!') ? `${value.slice(1)} ${git.args}` : `git ${value} ${git.args}`, rest);
    }
    return git.sub && RUNNERS.has(git.sub) ? [git, ...named(git.args, aliases)] : [git];
  });
}

/**
 * Each git a shell command would run; one may be listed twice.
 * @param {string} command
 * @param {Record<string, string>} [aliases]
 * @returns {Git[]}
 */
function invocations(command, aliases) {
  const text = withoutData(command.replace(CONTINUATION, ' '));
  return [...named(text, aliases), ...named(unquoted(text), aliases)];
}

/** An invocation's arguments as words, without their quotes. */
const words = (args) => (args.match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g) || []).map((word) => word.replace(/["']/g, ''));

module.exports = { invocations, named, words };
