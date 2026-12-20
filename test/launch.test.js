const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const cli = path.join(__dirname, '..', 'cli.js');
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'intercom-launch-')));
const cwd = path.join(home, "a very long project's $(pwd)");
const mail = path.join(home, 'mail');
const log = path.join(home, 'calls');
fs.mkdirSync(cwd);
fs.mkdirSync(mail);
fs.writeFileSync(path.join(mail, '.pushd.alive'), String(process.pid));
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

// Keep both the terminal and the mailbox local to this test. A fresh ID for every
// creation makes a command sent to any other pane visible in the trace.
for (const tool of ['codex', 'claude', 'agy']) fs.writeFileSync(path.join(home, tool), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
fs.writeFileSync(path.join(home, 'herdr'), `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
const { LOG, FAULT } = process.env;
fs.appendFileSync(LOG, JSON.stringify(args) + '\\n');
const n = fs.readFileSync(LOG, 'utf8').trim().split('\\n').length;
const pane = { pane_id: 'w7:p' + (FAULT === 'duplicate' ? 1 : n) };
const process_info = { shell_pid: 42, foreground_process_group_id: FAULT === 'busy' ? 99 : 42 };
console.log(JSON.stringify({ result: { workspace: { workspace_id: 'w7' }, tab: { tab_id: 'w7:t' + n }, root_pane: pane, pane, process_info } }));
`, { mode: 0o755 });

function run(args, extra) {
  const env = { HOME: home, PATH: home + ':/usr/bin:/bin', CODEX_DAEMON_DIR: home + '/missing', AGENT_MAIL_DIR: mail, LOG: log, ...extra };
  fs.writeFileSync(log, '');
  const r = spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: 'utf8', timeout: 15000 });
  const calls = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return { ...r, calls };
}
const inside = { HERDR_ENV: '1' };
const four = ['launch', '.', '--team', 'four', '--project', 'demo'];

test('help and previews work without Herdr, agent CLIs or a mailbox', () => {
  assert.match(run(['--help']).stdout, /launch <repo>/);
  for (const args of [['launch', '--help'], ['launch', '-h'], ['help', 'launch']]) {
    assert.match(run(args).stdout, /--dry-run.*\n.*--help, -h/);
  }
  const args = ['launch', '.', '--team', 'four', '--dry-run'];
  const r = run(args, { PATH: '', HERDR_ENV: '1', AGENT_MAIL_DIR: path.join(home, 'missing') });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, run(args).stdout);
  assert.match(r.stdout, /^a-very-lon-[0-9a-f]{6}-builder-gemini +agy -i$/m);
  assert.equal(r.stdout.split('\n').filter((line) => line.includes('  codex')).length, 2);
  assert.doesNotMatch(r.stdout, /--model/);
  assert.equal(run(four).status, 1);
});

test('ambiguous launches and misspelled preview options fail before touching Herdr', () => {
  for (const args of [['launch', '.'], ['launch', '.', '--team', 'five'], [...four, '..'], [...four, '--team=nine'],
    [...four, '--dry-rnu'], ['launch', '.', '--team=four', '--project', "bad'prefix"], [...four.slice(0, 4), '--project=--bad'],
    [...four.slice(0, 4), '--project=toolongforanickname'], ['launch', cli, '--team', 'four']]) {
    const r = run(args, inside);
    assert.equal(r.status, 1, args.join(' '));
    assert.deepEqual(r.calls, []);
  }
});

test('hold for a missing daemon, any occupied seat across rosters or a renamed team in the same directory', () => {
  assert.match(run(four, { ...inside, AGENT_MAIL_DIR: path.join(home, 'missing') }).stderr, /push daemon/);
  const box = path.join(mail, 'gemini.1111');
  fs.mkdirSync(path.join(box, 'inbox'), { recursive: true });
  fs.mkdirSync(path.join(box, 'pids'));
  fs.writeFileSync(path.join(box, 'pids', String(process.pid)), '');
  const alias = path.join(home, 'linked');
  fs.symlinkSync(cwd, alias);
  for (const [nick, dir] of [['demo-advisor', home], ['another-build-pm', alias]]) {
    fs.writeFileSync(path.join(box, 'nick'), nick);
    fs.writeFileSync(path.join(box, 'cwd'), dir);
    const r = run(four, inside);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes(nick), r.stderr);
    assert.deepEqual(r.calls, []);
  }
  fs.unlinkSync(path.join(box, 'pids', String(process.pid)));
});

test('a duplicate or busy pane receives no command', () => {
  for (const fault of ['duplicate', 'busy']) {
    const r = run(four, { ...inside, FAULT: fault });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Check the new workspace/);
    assert.ok(!r.calls.some(([, verb]) => verb === 'run'));
  }
});

test('four and nine use distinct new shell panes and submit only readiness prompts', () => {
  for (const [team, count, codex, claude] of [['four', 4, 2, 1], ['nine', 9, 5, 3]]) {
    const r = run(['launch', '.', '--team', team, '--project', 'demo', '--strong'], inside);
    assert.equal(r.status, 0, r.stderr);
    const made = r.calls.filter(([, verb]) => ['create', 'split'].includes(verb));
    assert.equal(made.length, count);
    assert.equal(made.filter(([kind]) => kind === 'workspace').length, 1);
    for (const args of made) {
      assert.equal(args[args.indexOf('--cwd') + 1], cwd);
      assert.ok(args.includes('--no-focus'));
    }
    const runs = r.calls.filter(([, verb]) => verb === 'run');
    assert.equal(new Set(runs.map(([, , id]) => id)).size, count);
    const commands = runs.map(([, , , cmd]) => cmd);
    assert.equal(commands.filter((s) => s.startsWith(`codex --model gpt-6.3-astra -c 'model_reasoning_effort="xhigh"'`)).length, codex);
    assert.equal(commands.filter((s) => s.startsWith('claude --model fable --effort xhigh')).length, claude);
    assert.equal(commands.filter((s) => s.startsWith("agy -i 'You are demo-builder-gemini")).length, 1);
    for (const call of runs) {
      const [, , id, cmd] = call;
      assert.deepEqual(r.calls[r.calls.indexOf(call) - 1], ['pane', 'process-info', '--pane', id]);
      assert.ok(made.some((m) => id === 'w7:p' + (r.calls.indexOf(m) + 1)));
      // Have a shell parse the command as arguments to printf, without starting an agent.
      const argv = spawnSync('/bin/sh', ['-c', `printf '%s\\n' ${cmd}`], { encoding: 'utf8', env: { PATH: home } });
      assert.equal(argv.status, 0, argv.stderr);
      assert.match(argv.stdout.trim().split('\n').at(-1), /^You are demo-.*mail_peers.*mail_rename.*readiness only.*No project work.*project's instructions/);
      assert.ok(!cmd.includes(cwd));
    }
    if (team === 'four') assert.match(commands.join('\n'), /demo-builder-claude, the reviewer only/);
  }
});
