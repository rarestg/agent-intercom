const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CLI = path.join(__dirname, '..', 'cli.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-cli-'));
const run = (...args) => spawnSync('node', [CLI, ...args], { encoding: 'utf8', env: { ...process.env, AGENT_MAIL_DIR: dir, CLAUDE_CONFIG_DIR: dir }, timeout: 5000 });

test('list shows mailboxes only, and clean deletes the offline sessions', () => {
  for (const n of ['gemini.4f2a', 'claude.00004a11', 'claude.nosock', 'codex', 'claude-gpu']) fs.mkdirSync(path.join(dir, n, 'inbox'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'claude.00004a11', 'pids'));
  fs.writeFileSync(path.join(dir, 'claude.00004a11', 'pids', String(process.pid)), '');
  fs.mkdirSync(path.join(dir, 'claude.nosock', 'pids'));
  fs.writeFileSync(path.join(dir, 'claude.nosock', 'pids', String(process.pid)), '');
  fs.writeFileSync(path.join(dir, 'claude-gpu', 'remote'), '');
  fs.writeFileSync(path.join(dir, 'claude.00004a11', 'cwd'), '/home/me/src/my-app');
  fs.writeFileSync(path.join(dir, 'claude.00004a11', 'nick'), 'lead\n');
  fs.writeFileSync(path.join(dir, 'claude.00004a11', 'alive'), String(Date.now())); // its server made it, before there was a record
  fs.writeFileSync(path.join(dir, 'gemini.4f2a', 'thread'), 'conv-4f2a');
  const old = new Date(Date.now() - 3600 * 1000);
  fs.utimesSync(path.join(dir, 'gemini.4f2a', 'inbox'), old, old); // an hour quiet, so clean takes it
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
  // A live Claude session on record with no mailbox yet, busy by its own registry, one that never made a mail call,
  // plus a socket for claude.00004a11.
  fs.mkdirSync(path.join(dir, '.registered'));
  fs.writeFileSync(path.join(dir, '.registered', 'claude.sess-000077b1'), '');
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sessions', '9.json'), JSON.stringify({ pid: process.pid, sessionId: 'sess-0000dead', name: 'stranger', messagingSocketPath: path.join(dir, 'busy.sock') }));
  fs.writeFileSync(path.join(dir, 'busy.sock'), '');
  fs.writeFileSync(path.join(dir, 'open.sock'), '');
  fs.writeFileSync(path.join(dir, 'sessions', '7.json'), JSON.stringify({ pid: process.pid, sessionId: 'sess-000077b1', name: 'busy one', status: 'busy', cwd: '/src/api', messagingSocketPath: path.join(dir, 'busy.sock') }));
  fs.writeFileSync(path.join(dir, 'sessions', '8.json'), JSON.stringify({ pid: process.pid, sessionId: 'sess-00004a11', name: 'open', messagingSocketPath: path.join(dir, 'open.sock') }));
  const out = run('list').stdout;
  fs.rmSync(path.join(dir, 'sessions'), { recursive: true });
  assert.match(out, /^claude\.000077b1 +working, started .* api$/m);
  assert.match(out, /^claude\.00004a11\.lead +online, started .* my-app$/m, 'a nickname is shown after the name');
  assert.match(out, /^claude\.nosock +online, no live push socket, started/m);
  assert.match(out, /^gemini\.4f2a +offline for 1h +0$/m);
  assert.match(out, /^claude-gpu +on another machine/m);
  assert.match(out, /^codex +offline for \d+m, kept/m);
  assert.doesNotMatch(out, /^bin /m);
  assert.doesNotMatch(out, /0000dead|registered/, 'a session that is not on record is not listed, and neither is the record');
  assert.doesNotMatch(out, /push daemon is not running/);
  fs.writeFileSync(path.join(dir, '.pushd.alive'), String(2 ** 22 + 1));
  assert.match(run('list').stdout, /\nThe push daemon is not running, so no mail is pushed\. Start it with `agent-intercom push install`\.$/m);
  assert.match(run('clean').stdout, /^deleted gemini\.4f2a, offline for 1h$/m);
  for (const n of ['claude.00004a11', 'claude.nosock', 'codex', 'claude-gpu']) assert.ok(fs.existsSync(path.join(dir, n)), `${n} kept`);
  assert.ok(!fs.existsSync(path.join(dir, 'gemini.4f2a')));
  assert.ok(fs.existsSync(path.join(dir, '.registered', 'claude.sess-000077b1')), 'clean deletes mailboxes, not the record of who registered');
});

test('watch refuses a name that would leave the mailbox', () => {
  const r = run('watch', '../escape');
  assert.strictEqual(r.status, 1);
  assert.ok(!fs.existsSync(path.join(dir, '..', 'escape')));
});

test('watch follows a nicknamed name to its folder instead of making a new one', () => {
  const box = path.join(dir, 'codex.aaaa');
  fs.mkdirSync(path.join(box, 'inbox'), { recursive: true });
  fs.writeFileSync(path.join(box, 'nick'), 'scout');
  fs.writeFileSync(path.join(box, 'inbox', '1-a.json'), JSON.stringify({ from: 'claude', body: 'for the scout' }));
  // watch runs until it is stopped, so give it a moment and read what it printed.
  const r = spawnSync('node', [CLI, 'watch', 'codex.aaaa.scout'], { encoding: 'utf8', env: { ...process.env, AGENT_MAIL_DIR: dir }, timeout: 1500 });
  assert.match(r.stdout, /^new mail for codex\.aaaa from claude: for the scout$/m);
  assert.ok(!fs.existsSync(path.join(dir, 'codex.aaaa.scout')), 'no folder that would swallow mail sent to the nickname');
  fs.rmSync(box, { recursive: true });
});

test('install rejects --only without a valid value instead of installing everything', () => {
  assert.match(run('install', '--only', '--push').stderr, /--only needs a value/);
  assert.match(run('install', '--only=claud').stderr, /--only takes claude, codex or gemini/);
  assert.match(run('install', '--only=').stderr, /--only needs a value/);
});

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('install adds the skills for Claude Code and Codex, and uninstall removes only its own', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-home-'));
  fs.mkdirSync(path.join(home, '.claude'));
  fs.mkdirSync(path.join(home, '.codex'));
  fs.mkdirSync(path.join(home, '.agents', 'skills', 'team'), { recursive: true }); // the user's own skill of the same name
  fs.writeFileSync(path.join(home, '.agents', 'skills', 'team', 'SKILL.md'), 'mine');
  // No CLIs on PATH, so only the skill step does anything.
  const sh = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { HOME: home, PATH: '/usr/bin:/bin', AGENT_MAIL_DIR: dir, npm_config_prefix: path.join(home, 'npm') }, timeout: 5000 });
  sh('install', '--no-push');
  assert.match(fs.readFileSync(path.join(home, '.claude', 'skills', 'team', 'SKILL.md'), 'utf8'), /^name: team$/m);
  assert.match(fs.readFileSync(path.join(home, '.agents', 'skills', '4-agent-team', 'SKILL.md'), 'utf8'), /^name: 4-agent-team$/m);
  assert.strictEqual(fs.readFileSync(path.join(home, '.agents', 'skills', 'team', 'SKILL.md'), 'utf8'), 'mine');
  sh('uninstall');
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'skills', 'team')));
  assert.ok(!fs.existsSync(path.join(home, '.agents', 'skills', '4-agent-team')));
  assert.strictEqual(fs.readFileSync(path.join(home, '.agents', 'skills', 'team', 'SKILL.md'), 'utf8'), 'mine');
});
