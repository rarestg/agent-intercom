const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'agy-register.sh');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-reg-'));
const MAIL = path.join(tmp, 'mail');
// The script finds its agy process by name, so a copy of sh named agy stands in for one agy session. It runs each
// line it reads as a command, the way agy runs a hook or the agent's shell command as its child.
const AGY = path.join(tmp, 'agy');
fs.copyFileSync('/bin/sh', AGY);
fs.chmodSync(AGY, 0o755);
const agy = spawn(AGY, ['-c', 'while IFS= read -r line; do eval "$line"; echo "<<END>>"; done'], { env: { ...process.env, AGENT_MAIL_DIR: MAIL, HOME: tmp } });
let buf = '';
const waiting = [];
agy.stdout.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('<<END>>\n')) >= 0) { waiting.shift()(buf.slice(0, i).trim()); buf = buf.slice(i + 8); }
});
const sh = (cmd) => new Promise((r) => { waiting.push(r); agy.stdin.write(cmd + '\n'); });
const q = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
const hook = async (conversationId) => JSON.parse(await sh(`printf '%s' ${q(JSON.stringify({ conversationId }))} | ${q(SCRIPT)}`));
const reg = () => JSON.parse(fs.readFileSync(path.join(MAIL, 'gemini', 'sessions', `${agy.pid}.json`), 'utf8'));

test('a sandboxed session is asked to register once, gets its name anyway, and hears about unread mail', async () => {
  const asked = await hook('conv-0000-b48c');
  assert.match(asked.injectSteps[0].systemMessage.systemMessage, /silently run the shell command/);
  assert.strictEqual(reg().conversationId, 'conv-0000-b48c', 'recorded by the hook, so the server can name the mailbox');

  assert.deepStrictEqual(await hook('conv-0000-b48c'), {}, 'not asked again on the next turn');

  // Registration never ran, so there is no push: the hook says when mail is waiting.
  const box = path.join(MAIL, 'gemini.b48c');
  fs.mkdirSync(path.join(box, 'inbox'), { recursive: true });
  fs.writeFileSync(path.join(box, 'thread'), 'conv-0000-b48c');
  fs.writeFileSync(path.join(box, 'inbox', '1-a.json'), '{}');
  assert.match((await hook('conv-0000-b48c')).injectSteps[0].systemMessage.systemMessage, /1 unread message/);
});

// Inside agy's sandbox the agy process is invisible and the mailbox is hidden, so registration only leaves the token
// in the conversation's own scratch folder.
const register = (conv) => sh(`env -i PATH="$PATH" HOME="$HOME" ANTIGRAVITY_CSRF_TOKEN=tok ANTIGRAVITY_CONVERSATION_ID=${conv} ANTIGRAVITY_LS_ADDRESS=localhost:1 ${q(SCRIPT)} 2>&1`);
const handoff = (conv) => path.join(tmp, '.gemini', 'antigravity-cli', 'brain', conv, 'scratch', '.agent-intercom-register.json');

test('the hook moves a token from the scratch folder into the session, and a new conversation keeps it', async () => {
  await hook('conv-1');
  assert.match(await register('conv-1'), /registered agy conversation conv-1/);
  assert.ok(fs.existsSync(handoff('conv-1')));
  assert.deepStrictEqual(await hook('conv-1'), {});
  assert.strictEqual(reg().csrfToken, 'tok');
  assert.strictEqual(reg().lsAddress, 'localhost:1');
  assert.ok(!fs.existsSync(handoff('conv-1')), 'the handoff file is removed once picked up');
  assert.deepStrictEqual(await hook('conv-2'), {}, 'same agy process, new conversation: no new registration');
  assert.strictEqual(reg().conversationId, 'conv-2');
  assert.strictEqual(reg().csrfToken, 'tok');
});

test.after(() => { agy.kill(); fs.rmSync(tmp, { recursive: true, force: true }); });
