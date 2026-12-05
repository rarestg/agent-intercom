const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CLI = path.join(__dirname, '..', 'cli.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-cli-'));
const run = (...args) => spawnSync('node', [CLI, ...args], { encoding: 'utf8', env: { ...process.env, AGENT_MAIL_DIR: dir }, timeout: 5000 });

test('status lists mailboxes only, not helper folders like bin', () => {
  fs.mkdirSync(path.join(dir, 'codex.4f2a', 'inbox'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
  const out = run('status').stdout;
  assert.match(out, /^codex\.4f2a: 0 unread, 0 read$/m);
  assert.doesNotMatch(out, /^bin:/m);
});

test('watch refuses a name that would leave the mailbox', () => {
  const r = run('watch', '../escape');
  assert.strictEqual(r.status, 1);
  assert.ok(!fs.existsSync(path.join(dir, '..', 'escape')));
});

test('install rejects --only without a valid value instead of installing everything', () => {
  assert.match(run('install', '--only', '--push').stderr, /--only needs a value/);
  assert.match(run('install', '--only=claud').stderr, /--only takes claude, codex or gemini/);
  assert.match(run('install', '--only=').stderr, /--only needs a value/);
});

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
