const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { decide, spelledOut, createdBranches } = require('../hooks/git-guard');

const HOOK = path.join(__dirname, '../hooks/git-guard.js');
const asks = (command, asked) => decide({ tool_name: 'Bash', tool_input: { command } }, asked)?.hookSpecificOutput.permissionDecision === 'ask';

test('reading, diffing and other git runs freely', () => {
  for (const command of [
    'git status', 'git -C x log', 'git --no-pager diff', '"git" log', 'git log | head',
    'git diff && git status', 'cd repo && git log --oneline', 'git-log -1', '/usr/lib/git-core/git-status',
    'git -c core.pager=x log', 'git', 'git;ls', 'git fetch', 'git tag v1', 'git log --grep=commit',
    'git branch', 'git branch -a', 'git branch -vv', 'git branch --show-current', "git branch --list 'feat*'",
    'git branch --contains HEAD', 'git rev-parse --abbrev-ref HEAD', 'git stash list', 'git stash show -p',
  ]) assert.ok(!asks(command), command);
});

test('commits, resets, adds, removes and history rewrites need approval', () => {
  for (const command of [
    'git commit -m x', 'git rm', 'git add .', 'ls; git reset --hard', 'git log && git rm', 'git revert',
    'git branch -D foo', 'git rebase main', '/usr/bin/git add x', 'git rm --cached a', 'sh -c "git add x"', 'git.exe rm', "'git' rm", 'git -C x commit -m y', 'git -c a=b rm',
    'git --git-dir .git add x', 'git-commit -m x', '/usr/lib/git-core/git-commit', 'git status;git-commit', 'git-reset --hard',
  ]) assert.ok(asks(command), command);
});

test('branch switches and creation, plain pushes, pulls, merges and stashes run freely', () => {
  for (const command of [
    'git push', 'git push -u origin x', 'git pull', 'git pull --rebase', 'git stash', 'git stash pop', 'git merge x', 'git branch foo', 'git branch -m a b',
    'git checkout main', 'git checkout -', 'git checkout -b foo origin/main', 'git checkout --track origin/x', 'git switch main', 'git switch -c x',
  ]) assert.ok(!asks(command), command);
});

test('a checkout that overwrites files needs approval, by the file', () => {
  const isPath = (word) => word === 'a.txt';
  const missing = (command, asked) => decide({ tool_input: { command } }, asked, { isPath })?.hookSpecificOutput.permissionDecisionReason;
  for (const command of ['git checkout a.txt', 'git checkout HEAD a.txt', 'git checkout main gone.txt', 'git checkout "*.js"', 'git checkout $F', 'cd x && git checkout b', 'git merge --abort']) {
    assert.ok(missing(command), command);
  }
  assert.strictEqual(missing('git checkout main'), undefined);
  assert.strictEqual(missing('git checkout a.txt', spelledOut('git checkout a.txt')), undefined);
  assert.match(missing('git checkout a.txt', spelledOut('git checkout main')), /`git checkout a.txt`/);
});

test('the hook looks files up in the working directory', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wdev-'));
  fs.writeFileSync(path.join(cwd, 'a.txt'), '');
  const run = (command) => spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ cwd, tool_input: { command } }) }).stdout.toString();
  assert.match(run('git checkout a.txt'), /"ask"/);
  assert.strictEqual(run('git checkout main'), '');
});

test('quoted option values, nested git and continued lines still need approval', () => {
  for (const command of [
    'git -C "/a b/c" commit -m x', 'git -c user.name="A B" commit -m x', "git -c user.name='A B' rm",
    'git --git-dir="/a b/.git" add .', 'git log $(git add x)', 'git log "$(git commit -m x)"', 'git \\\n commit',
    'git branch -D foo 2>/dev/null', 'git branch 2>/dev/null -D foo',
  ]) assert.ok(asks(command), command);
});

test('each line is its own command', () => {
  for (const command of ['cd ~/git\ngit rm', 'git --version\ngit commit -m x', 'which git\r\ngit add .']) assert.ok(asks(command), command);
  assert.ok(!asks('cat ~/git\nadd x'));
});

test('substituted, escaped and separate option values still need approval', () => {
  for (const command of [
    'git -C $(git rev-parse --show-toplevel) commit -m x', 'git -C "$(dirname "$0")" rm', 'git -C $(dirname $(pwd)) rm',
    'git -C `git rev-parse --show-toplevel` rm', 'git -C $HOME/x rm', 'git -C my\\ dir rm',
    'git -c user.name=A\\ B commit -m x', 'git --config-env a=B rm',
  ]) assert.ok(asks(command), command);
  assert.ok(!asks('git -C $(git rev-parse --show-toplevel) log'));
});

test('git run by git, and other ways to commit, need approval', () => {
  for (const command of [
    "git submodule foreach 'git revert'", 'git submodule foreach git add x', 'git bisect run git reset',
    'git cherry-pick abc', 'git revert HEAD', 'git am x.patch',
  ]) assert.ok(asks(command), command);
  for (const command of ['git submodule status', "git submodule foreach 'git log'", 'git log --grep="git rm"']) assert.ok(!asks(command), command);
});

test('redirects and comments do not make a branch listing a write', () => {
  for (const command of [
    'git branch 2>/dev/null', 'git branch -a 2>&1', 'git branch --show-current 2>/dev/null', 'git branch > out.txt',
    'git branch # list', 'git -C "/a b" log', 'git branch -a --format="%(refname)"',
  ]) assert.ok(!asks(command), command);
});

test('non-git commands are untouched', () => {
  for (const command of ['cat .gitignore', 'ls .git/', 'npm run digit', 'npm i simple-git', 'cat ~/.config/git/config', 'cat git.txt']) {
    assert.ok(!asks(command), command);
  }
  assert.strictEqual(decide({ tool_input: {} }), null);
});

test('a subcommand the user spelled out runs without asking; others still ask', () => {
  assert.ok(!asks('git commit -m x && git rm', ['commit', 'rm']));
  assert.ok(asks('git commit -m x && git rm', ['commit']));
});

test('git that can destroy work needs approval', () => {
  for (const command of [
    'git reset --hard', 'git clean -fdx', 'git clean -f', 'git restore .', 'git restore a.txt', 'git restore --staged --worktree a', 'git checkout -- a',
    'git stash drop', 'git stash clear', 'git push --force', 'git rm -rf src', 'git worktree remove --force ../x', 'git gc --prune=now',
    'git reflog expire --all', 'git update-ref -d refs/heads/x', 'git filter-branch --all', 'git clean -f -e "x -n"',
  ]) assert.ok(asks(command), command);
  for (const command of [
    'git clean -n', 'git clean -fdn', 'git restore --staged a', 'git worktree remove ../x', 'git worktree add -b foo ../x', 'git fetch origin main:main',
    'git gc', 'git reflog', 'git update-ref refs/heads/x HEAD',
  ]) assert.ok(!asks(command), command);
});

test('what destroys work has to be spelled out itself', () => {
  for (const [prompt, command, isAsked] of [
    ['git reset', 'git reset', false], ['git reset', 'git reset --hard', true], ['git reset --hard', 'git reset --hard HEAD~1', false],
    ['git push', 'git push -u origin x', false], ['git push', 'git push -f', true], ['git push', 'git push origin +main', true], ['git push', 'git push origin :old', true],
    ['git push --force', 'git push --force-with-lease', false], ['git push --force', 'git push --delete origin x', true],
    ['git stash', 'git stash clear', true], ['git stash drop', 'git stash clear', true], ['git checkout main', 'git checkout .', true],
    ['git clean -fd', 'git clean -fd', false], ['git clean -fd', 'git clean -fdx', true], ['git branch -D old', 'git branch -D old', false], ['git branch -D old', 'git branch -D main', true],
  ]) assert.strictEqual(asks(command, spelledOut(prompt)), isAsked, `${prompt} -> ${command}`);
});

test('quoted, listed and aliased spellings need approval', () => {
  for (const command of ['git "rm"', "git 'rm'", 'git com"mit"', 'g\\it rm', '\\git rm', "python3 -c \"subprocess.run(['git', 'rm'])\""]) assert.ok(asks(command), command);
  const aliases = { ci: 'commit', wipe: '!git add . && git reset --hard', loop: 'loop', st: 'status' };
  const missing = (command, asked) => decide({ tool_input: { command } }, asked, { aliases })?.hookSpecificOutput.permissionDecisionReason;
  assert.match(missing('git ci -m x'), /`git commit`/);
  assert.match(missing('git wipe'), /`git add`, `git reset --hard`/);
  assert.strictEqual(missing('git st && git loop'), undefined);
  assert.strictEqual(missing('git ci -m x', spelledOut('git ci', aliases)), undefined);
});

test('git in text that is only data runs freely', () => {
  for (const command of [
    'grep -rn "git rm" docs/', 'cd x && rg "git checkout" src | head', 'echo "then run git commit"', 'gh pr create --body "undo with git reset"', 'man git-commit',
    'git log --grep "git rm"', 'git log | grep "git rm"', "cat > a.md <<'EOF'\nUse git rm, don't wait\nEOF", 'ls # then git rm',
  ]) assert.ok(!asks(command), command);
  assert.ok(!asks('git commit -m "fix(guard): git rm asks"', ['commit']));
  assert.ok(!asks("git commit -m \"$(cat <<'EOF'\nfix(guard): git rm asks\nEOF\n)\"", ['commit']));
});

test('data that is run, or sits beside git that is, still needs approval', () => {
  for (const command of [
    'echo "git rm" | sh', 'echo "git rm" | xargs -I{} sh -c {}', "bash <<'EOF'\ngit rm\nEOF", "cat > x.sh <<'EOF'\ngit rm\nEOF\n./x.sh",
    'echo "$(git rm)"', 'cat <<EOF\n$(git rm)\nEOF', 'grep x y && git rm', 'echo hi; git rm', 'echo hi\ngit rm', 'foo "a; echo b" && git rm "x"',
    "# don't\nfoo 'a; echo b' && git rm 'x'", 'git commit -m "$(git rm)"', 'grep "a\\"b" c && git rm "x"',
  ]) assert.ok(asks(command, ['commit']), command);
});

test('only a branch the command must have created counts as created', () => {
  for (const [command, created] of [
    ['git checkout -b foo', ['foo']], ['git switch -c foo main', ['foo']], ['git branch foo && git status', ['foo']], ['git worktree add -b foo ../x', ['foo']],
    ['git checkout -b foo 2>&1', ['foo']], ['git checkout foo', []], ['git checkout -B foo', []], ['git branch -D foo', []], ['git branch', []],
    ['git branch foo; true', []], ['git branch foo || true', []], ['git branch foo & ls', []], ['cd x && git branch foo', []], ['git -C x branch foo', []],
  ]) assert.deepStrictEqual(createdBranches(command), created, command);
});

test('the agent deletes the branches it created without asking, and no others', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wdev-'));
  const git = (...args) => assert.strictEqual(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd }).status, 0, args.join(' '));
  const env = { ...process.env, XDG_STATE_HOME: cwd };
  const run = (args, command) => spawnSync(process.execPath, [HOOK, ...args], { input: JSON.stringify({ session_id: 's1', cwd, tool_input: { command } }), env }).stdout.toString();
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'x');
  git('branch', 'users');
  git('branch', 'agents');
  run(['created'], 'git branch agents');

  assert.strictEqual(run([], 'git branch -D agents'), '');
  assert.match(run([], 'git branch -D users'), /branch -d users/);
  assert.match(run([], 'git branch -D agents users'), /"ask"/);
  assert.match(run([], 'cd ../other && git branch -D agents'), /"ask"/);
  git('branch', '-D', 'agents');
  git('branch', 'agents');
  assert.match(run([], 'git branch -D agents'), /"ask"/);
});

test('a prompt naming git grants it to its own session until the next prompt', () => {
  const env = { ...process.env, XDG_STATE_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'wdev-')) };
  const run = (args, input) => spawnSync(process.execPath, [HOOK, ...args], { input: JSON.stringify(input), env }).stdout.toString();
  const rm = (session_id) => run([], { session_id, tool_name: 'Bash', tool_input: { command: 'git rm' } });

  assert.strictEqual(run(['prompt'], { session_id: 's1', prompt: 'please git rm now' }), '');
  assert.strictEqual(rm('s1'), '');
  assert.match(rm('s2'), /"ask"/);
  run(['prompt'], { session_id: 's1', prompt: 'rm it' });
  assert.match(rm('s1'), /"ask"/);
});

test('a prompt grants each git it asks for, not what it rules out', () => {
  for (const [prompt, asked] of [
    ['git commit and git rm', ['commit', 'rm']],
    ["don't git rm", []],
    ["don't git add . or git rm", []],
    ['git commit but do not git rm', ['commit']],
    ['never git rm, git commit instead', ['commit']],
    ["don't git add a.txt. Then git rm", ['rm']],
  ]) assert.deepStrictEqual(spelledOut(prompt), asked, prompt);
});

test('a prompt that asks for git grants it, however it is put', () => {
  for (const [prompt, asked] of [
    ['run `git rm`', ['rm']],
    ['can you git rm?', ['rm']],
    ['git add . && git commit -m "x" && git rm', ['add', 'commit', 'rm']],
    ['Do these:\n- git add .\n- git commit', ['add', 'commit']],
    ['no problem, git rm', ['rm']],
    ['git branch foo and git rm', ['rm']],
    ['git branch -D old', ['branch', 'branch -d old']],
    ['please git reset --hard.', ['reset', 'reset --hard']],
    ['git restore .', ['restore', 'restore .']],
    ['git stash then git revert', ['revert']],
  ]) assert.deepStrictEqual(spelledOut(prompt), asked, prompt);
});

test('ruling git out, asking about it, mentioning it or listing with it grants nothing', () => {
  for (const prompt of [
    'no git rm please', "you shouldn't git rm", "you can't git rm yet", 'hold off on git rm', "don't, ever, git rm",
    'Never run these:\ngit rm\ngit reset', 'Wait for me before git rm', 'what does git reset do?', 'how to git reset',
    'why did git rm fail?', 'my git rm failed', 'git rm failed', 'can you explain git rm?',
    'show me git stash list', 'run git stash list', 'run git branch', 'run git branch to see them',
  ]) assert.deepStrictEqual(spelledOut(prompt), [], prompt);
});

test("sessions keep their own grants, and a prompt drops the old one even if its file is read-only", () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'wdev-'));
  const run = (args, input) => spawnSync(process.execPath, [HOOK, ...args], { input: JSON.stringify(input), env: { ...process.env, XDG_STATE_HOME: state } }).stdout.toString();
  const rm = () => run([], { session_id: 's1', tool_input: { command: 'git rm' } });

  run(['prompt'], { session_id: 's1', prompt: 'git rm' });
  run(['prompt'], { session_id: 's2', prompt: 'hi' });
  assert.strictEqual(rm(), '');
  fs.chmodSync(path.join(state, 'wdev', 'git-asked', 's1.json'), 0o444);
  run(['prompt'], { session_id: 's1', prompt: 'stop, no pushing' });
  assert.match(rm(), /"ask"/);
});

test('a machine-sent prompt neither grants git nor clears the grant', () => {
  const env = { ...process.env, XDG_STATE_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'wdev-')) };
  const run = (args, input) => spawnSync(process.execPath, [HOOK, ...args], { input: JSON.stringify({ session_id: 's1', ...input }), env }).stdout.toString();

  run(['prompt'], { source: 'user', prompt: 'git rm' });
  run(['prompt'], { source: 'system', prompt: 'task done: git reset' });
  assert.strictEqual(run([], { tool_input: { command: 'git rm' } }), '');
  assert.match(run([], { tool_input: { command: 'git reset' } }), /"ask"/);
});

test('malformed hook input fails closed', () => {
  const run = spawnSync(process.execPath, [HOOK], { input: '{not json' });
  assert.strictEqual(JSON.parse(run.stdout.toString()).hookSpecificOutput.permissionDecision, 'ask');
});
