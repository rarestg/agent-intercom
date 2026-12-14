const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'agy-register.sh');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-reg-'));
const MAIL = path.join(tmp, 'mail');
// The script finds its agy process by name, so a node script named agy stands in for one agy session. Like agy, it
// listens on a local port, and runs each line it reads as a shell command, as agy runs a hook or the agent's command.
const AGY = path.join(tmp, 'agy');
fs.writeFileSync(AGY, `#!${process.execPath}
process.title = 'agy'; // node names its process MainThread otherwise
const { spawnSync } = require('child_process');
const srv = require('net').createServer().listen(0, '127.0.0.1', () => process.stderr.write(srv.address().port + '\\n'));
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const r = spawnSync('sh', ['-c', line], { encoding: 'utf8' });
  process.stdout.write(r.stdout + r.stderr + '<<END>>\\n');
});
`, { mode: 0o755 });
// Without the variables a real agy session gives its commands, or the script would take every call for a registration.
const { ANTIGRAVITY_CSRF_TOKEN, ANTIGRAVITY_CONVERSATION_ID, ANTIGRAVITY_LS_ADDRESS, ...env } = process.env;
const agy = spawn(AGY, [], { env: { ...env, AGENT_MAIL_DIR: MAIL, HOME: tmp } });
const port = new Promise((r) => agy.stderr.once('data', (d) => r(String(d).trim())));
let buf = '';
const waiting = [];
agy.stdout.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('<<END>>\n')) >= 0) { waiting.shift()(buf.slice(0, i).trim()); buf = buf.slice(i + 8); }
});
const sh = (cmd) => new Promise((r) => { waiting.push(r); agy.stdin.write(cmd + '\n'); });
const q = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
const hook = async (conversationId, hookEventName = 'PreInvocation') => JSON.parse(await sh(`printf '%s' ${q(JSON.stringify({ conversationId, hookEventName }))} | ${q(SCRIPT)}`));
const reg = () => JSON.parse(fs.readFileSync(path.join(MAIL, 'gemini', 'sessions', `${agy.pid}.json`), 'utf8'));
// Puts a conversation on record, as the server does at the session's first mail call.
const onRecord = (conv) => { fs.mkdirSync(path.join(MAIL, '.registered'), { recursive: true }); fs.writeFileSync(path.join(MAIL, '.registered', `gemini.${conv}`), ''); };

test('a session is asked to register for push once it is on intercom, before two model calls at most, and hears about unread mail', async () => {
  // SessionStart runs before the same model call as the first PreInvocation, so it leaves the asking to PreInvocation.
  assert.deepStrictEqual(await hook('conv-0000-b48c', 'SessionStart'), {}, 'an ask here would be spent before the model has acted');
  assert.strictEqual(reg().conversationId, 'conv-0000-b48c', 'recorded by the hook, so the server can name the mailbox');
  // A session that made no mail call, as a one-off agy -p run never does, is recorded and otherwise left alone.
  assert.deepStrictEqual(await hook('conv-0000-b48c'), {});
  assert.deepStrictEqual(await hook('conv-0000-b48c'), {});
  assert.strictEqual(reg().asks, undefined, 'no ask was spent meanwhile');
  // Its first mail call puts it on record, and the hook asks before the next model call.
  onRecord('conv-0000-b48c');
  assert.match((await hook('conv-0000-b48c')).injectSteps[0].systemMessage.systemMessage, /silently run the shell command/);

  // The first ask left no token, so it asks once more before the next model call, and then stops.
  assert.match((await hook('conv-0000-b48c')).injectSteps[0].systemMessage.systemMessage, /silently run/);
  assert.deepStrictEqual(await hook('conv-0000-b48c'), {}, 'not asked a third time');

  // Registration never ran, so there is no push: the hook says when mail is waiting. A mailbox whose thread file is
  // not text is passed over.
  fs.mkdirSync(path.join(MAIL, 'gemini.bad'));
  fs.writeFileSync(path.join(MAIL, 'gemini.bad', 'thread'), Buffer.from([0xff, 0xfe]));
  const box = path.join(MAIL, 'gemini.b48c');
  fs.mkdirSync(path.join(box, 'inbox'), { recursive: true });
  fs.writeFileSync(path.join(box, 'thread'), 'conv-0000-b48c');
  fs.writeFileSync(path.join(box, 'inbox', '1-a.json'), '{}');
  assert.match((await hook('conv-0000-b48c')).injectSteps[0].systemMessage.systemMessage, /1 unread message/);
  // A new conversation in the same process starts off intercom. Once on record, and still without a token, it is asked too.
  assert.deepStrictEqual(await hook('conv-new'), {});
  onRecord('conv-new');
  assert.match((await hook('conv-new')).injectSteps[0].systemMessage.systemMessage, /silently run/);
  // So is one whose mailbox was made before there was a record.
  fs.mkdirSync(path.join(MAIL, 'gemini.c01d'));
  fs.writeFileSync(path.join(MAIL, 'gemini.c01d', 'thread'), 'conv-0000-c01d');
  assert.match((await hook('conv-0000-c01d')).injectSteps[0].systemMessage.systemMessage, /silently run/);
});

// Inside agy's sandbox the agy process is invisible and the mailbox is hidden, so registration only leaves the token
// in the conversation's own scratch folder.
const register = (conv, addr) => sh(`env -i PATH="$PATH" HOME="$HOME" ANTIGRAVITY_CSRF_TOKEN=tok ANTIGRAVITY_CONVERSATION_ID=${conv} ANTIGRAVITY_LS_ADDRESS=${addr} ${q(SCRIPT)} 2>&1`);
const handoff = (conv) => path.join(tmp, '.gemini', 'antigravity-cli', 'brain', conv, 'scratch', '.agent-intercom-register.json');

test('the hook moves a token from the scratch folder into the session, and a new conversation keeps it', async () => {
  // A session that is not on intercom and ran the script anyway is told nothing when its handoff is rejected, since
  // the hint to read mail would make it register. The reason is still kept.
  await hook('conv-1', 'SessionStart');
  await register('conv-1', 'localhost:1');
  assert.deepStrictEqual(await hook('conv-1'), {});
  assert.match(reg().registerError, /does not listen on localhost:1/);
  onRecord('conv-1');
  await hook('conv-1', 'SessionStart');
  await hook('conv-1');
  // Sandboxed code could point push at some other port: an address agy doesn't listen on is dropped, and the session
  // and the session file say why.
  await register('conv-1', 'localhost:1');
  const rejected = (await hook('conv-1')).injectSteps.map((s) => s.systemMessage.systemMessage);
  assert.strictEqual(rejected.length, 1, 'no second ask in the same step as the failure');
  assert.match(rejected[0], /live push failed: agy \(pid \d+\) does not listen on localhost:1/);
  assert.strictEqual(reg().csrfToken, undefined);
  assert.match(reg().registerError, /does not listen on localhost:1/);
  assert.ok(!fs.existsSync(handoff('conv-1')), 'a rejected handoff is not tried again');
  assert.match((await hook('conv-1')).injectSteps[0].systemMessage.systemMessage, /silently run/, 'asked once more after a failure');
  // A malformed handoff is rejected out loud too.
  fs.writeFileSync(handoff('conv-1'), JSON.stringify({ conversationId: 'conv-1', lsAddress: 'localhost:1', csrfToken: null }));
  assert.match((await hook('conv-1')).injectSteps[0].systemMessage.systemMessage, /live push failed: the handoff has no valid csrfToken/);
  assert.ok(!fs.existsSync(handoff('conv-1')));
  const addr = `127.0.0.1:${await port}`;
  assert.match(await register('conv-1', addr), /registered agy conversation conv-1/);
  assert.ok(fs.existsSync(handoff('conv-1')));
  assert.deepStrictEqual(await hook('conv-1'), {});
  assert.strictEqual(reg().csrfToken, 'tok');
  assert.strictEqual(reg().lsAddress, addr);
  assert.strictEqual(reg().registerError, undefined, 'a good registration clears the old failure');
  assert.ok(!fs.existsSync(handoff('conv-1')), 'the handoff file is removed once picked up');
  assert.deepStrictEqual(await hook('conv-2'), {}, 'same agy process, new conversation: no new registration');
  assert.strictEqual(reg().conversationId, 'conv-2');
  assert.strictEqual(reg().csrfToken, 'tok');
});

test.after(() => { agy.kill(); fs.rmSync(tmp, { recursive: true, force: true }); });
