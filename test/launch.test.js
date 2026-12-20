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
    const output = run(args).stdout;
    assert.match(output, /--dry-run.*\n.*--help, -h/);
    assert.match(output, /--yolo .*sandbox/);
    assert.match(output, /liaison for either team/);
  }
  const args = ['launch', '.', '--team', 'four', '--dry-run'];
  const r = run(args, { PATH: '', HERDR_ENV: '1', AGENT_MAIL_DIR: path.join(home, 'missing') });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, run(args).stdout);
  assert.match(r.stdout, /^a-very-lon-[0-9a-f]{6}-builder-gemini +agy -i$/m);
  assert.equal(r.stdout.split('\n').filter((line) => line.includes('  codex')).length, 2);
  assert.doesNotMatch(r.stdout, /--model/);
  assert.doesNotMatch(r.stdout, /--yolo|--dangerously/);
  assert.equal(run(four).status, 1);
});

test('ambiguous launches and misspelled preview options fail before touching Herdr', () => {
  for (const args of [['launch', '.'], ['launch', '.', '--team', 'five'], [...four, '..'], [...four, '--team=nine'],
    [...four, '--dry-rnu'], [...four, '--yolo', '--yolo'], ['launch', '.', '--team=four', '--project', "bad'prefix"], [...four.slice(0, 4), '--project=--bad'],
    [...four.slice(0, 4), '--project=toolongforanickname'], ['launch', cli, '--team', 'four']]) {
    const r = run(args, inside);
    assert.equal(r.status, 1, args.join(' '));
    assert.deepEqual(r.calls, []);
  }
});

function seat(t, address, nick, dir) {
  const box = path.join(mail, address);
  fs.mkdirSync(path.join(box, 'inbox'), { recursive: true });
  fs.mkdirSync(path.join(box, 'pids'));
  fs.writeFileSync(path.join(box, 'pids', String(process.pid)), '');
  fs.writeFileSync(path.join(box, 'nick'), nick);
  if (dir) fs.writeFileSync(path.join(box, 'cwd'), dir);
  t.after(() => fs.rmSync(box, { recursive: true, force: true }));
}

test('hold for a missing daemon, another project, a different prefix in this directory or duplicate holders', (t) => {
  assert.match(run(four, { ...inside, AGENT_MAIL_DIR: path.join(home, 'missing') }).stderr, /push daemon/);
  seat(t, 'gemini.1111', 'demo-advisor', home);
  seat(t, 'gemini.2222', 'demo-build-pm', cwd);
  for (const [nick, dir] of [['demo-advisor', home], ['another-demo-build-pm', cwd], ['demo-build-pm', cwd]]) {
    fs.writeFileSync(path.join(mail, 'gemini.1111', 'nick'), nick);
    fs.writeFileSync(path.join(mail, 'gemini.1111', 'cwd'), dir);
    const r = run(four, inside);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes(nick), r.stderr);
    assert.deepEqual(r.calls, []);
  }
});

test('replace nine with four through explicit handoffs even if a holder disappears or has no directory', (t) => {
  const alias = path.join(home, 'linked');
  fs.symlinkSync(cwd, alias);
  seat(t, 'gemini.1111', 'demo-advisor', alias);
  const survivor = run(four, inside);
  assert.equal(survivor.status, 0, survivor.stderr);
  assert.match(survivor.calls.find(([, verb]) => verb === 'run')[3], /gemini\.1111.*unmatched duties/);
  seat(t, 'gemini.2222', 'demo-lead', alias);
  seat(t, 'gemini.3333', 'demo-liaison', cwd);
  seat(t, 'gemini.4444', 'demo-builder-gemini');
  seat(t, 'gemini.5555', 'other-demo-builder-gemini', home);
  const r = run(four, inside);
  assert.equal(r.status, 0, r.stderr);
  const commands = r.calls.filter(([, verb]) => verb === 'run').map((args) => args[3]);
  assert.match(commands[0], /gemini\.3333.*handoff even if the name now looks free.*gemini\.2222.*unmatched duties/);
  assert.match(commands[0], /confirmed outgoing liaison/);
  const builder = commands.find((s) => s.startsWith('agy -i'));
  assert.match(builder, /incoming demo-liaison once uniquely named.*exclude gemini\.3333/);
  assert.match(builder, /mail_send.*introduce yourself to gemini\.4444.*handoff.*wait for the holder to release.*mail_rename.*mail_peers/);
  assert.doesNotMatch(commands.join(' '), /gemini\.5555/);
});

test('a duplicate or busy pane receives no command', () => {
  for (const fault of ['duplicate', 'busy']) {
    const r = run(four, { ...inside, FAULT: fault });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Check the new workspace/);
    assert.ok(!r.calls.some(([, verb]) => verb === 'run'));
  }
});

test('--yolo uses each CLI’s permission flag and leaves agy -i next to the prompt', () => {
  for (const [team, extra] of [['four', []], ['nine', ['--strong']]]) {
    const args = ['launch', '.', '--team', team, '--project', 'demo', '--yolo', ...extra];
    const preview = run([...args, '--dry-run']);
    const launched = run(args, inside);
    assert.equal(launched.status, 0, launched.stderr);
    const runs = launched.calls.filter(([, verb]) => verb === 'run');
    assert.equal(runs.length, team === 'four' ? 4 : 9);
    for (const [, , , cmd] of runs) {
      const [command, prompt] = cmd.split(" 'You are ");
      assert.ok(prompt);
      assert.ok(preview.stdout.includes(`  ${command}\n`));
      if (command.startsWith('agy ')) assert.equal(command, 'agy --dangerously-skip-permissions -i');
      else if (command.startsWith('claude ')) assert.equal(command, 'claude --dangerously-skip-permissions' + (extra.length ? ' --model fable --effort xhigh' : ''));
      else assert.equal(command, 'codex --yolo' + (extra.length ? ` --remote unix:// --model gpt-6.3-astra -c 'model_reasoning_effort="xhigh"'` : ''));
    }
  }
});

test('four and nine finish roll call before acting on assigned work', () => {
  for (const [team, count, codex, claude] of [['four', 4, 2, 1], ['nine', 9, 5, 3]]) {
    const r = run(['launch', '.', '--team', team, '--project', 'demo', '--strong'], inside);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /readiness report in demo-liaison/);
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
    assert.doesNotMatch(commands.join('\n'), /--yolo|--dangerously/);
    const strongCodex = `codex --remote unix:// --model gpt-6.3-astra -c 'model_reasoning_effort="xhigh"'`;
    assert.equal(commands.filter((s) => s.startsWith(strongCodex)).length, codex);
    assert.equal(r.stdout.split('\n').filter((s) => s.endsWith(strongCodex)).length, codex);
    assert.equal(commands.filter((s) => s.startsWith('claude --model fable --effort xhigh')).length, claude);
    assert.equal(commands.filter((s) => s.startsWith("agy -i 'You are demo-builder-gemini")).length, 1);
    for (const call of runs) {
      const [, , id, cmd] = call;
      assert.deepEqual(r.calls[r.calls.indexOf(call) - 1], ['pane', 'process-info', '--pane', id]);
      assert.ok(made.some((m) => id === 'w7:p' + (r.calls.indexOf(m) + 1)));
      // Have a shell parse the command as arguments to printf, without starting an agent.
      const argv = spawnSync('/bin/sh', ['-c', `printf '%s\\n' ${cmd}`], { encoding: 'utf8', env: { PATH: home } });
      assert.equal(argv.status, 0, argv.stderr);
      const prompt = argv.stdout.trim().split('\n').at(-1);
      assert.match(prompt, /^You are demo-.*mail_peers.*mail_send.*stable address.*mail_rename.*mail_peers.*project's instructions/);
      assert.doesNotMatch(prompt, /Readiness only|No project work|Wait for owner dispatch|Then wait\./);
      assert.match(prompt, /Keep any task received during setup.*After roll call, .*If you have no assignment, wait for one\./);
      assert.match(prompt, /Respect each hold within its scope\. Continue other authorized work\. .*no release authority/);
      if (prompt.startsWith('You are demo-liaison.')) {
        assert.ok(prompt.includes(`pass the user's task to the ${team === 'four' ? 'PM' : 'lead'}`));
        assert.match(prompt, /confirmed outgoing liaison.*without asking the user to repeat it/);
      } else {
        assert.match(prompt, /start work assigned .*through your team/);
      }
      assert.ok(prompt.includes(`Load the ${count}-agent-team skill`));
      assert.ok(!cmd.includes(cwd));
    }
    assert.match(commands[0], /demo-liaison\..*silence or uncertainty ask the owner here/);
    if (team === 'four') assert.match(commands.join('\n'), /demo-builder-claude, the reviewer only/);
    else assert.match(commands.join('\n'), /demo-lead\..*Run roll call. Report to the incoming liaison/);
  }
});
