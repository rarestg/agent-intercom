const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

// Unix socket paths are capped near 104 bytes on macOS, so keep the fixture under /tmp.
const tmp = fs.mkdtempSync('/tmp/am-');
const MAIL = path.join(tmp, 'mail');
const CLAUDE = path.join(tmp, 'claude');
fs.mkdirSync(path.join(CLAUDE, 'sessions'), { recursive: true });

// Fake agy: records its argv and the two env vars agentapi needs, answers like `agy agentapi send-message`.
// Prints AGY_OUT instead when that file exists, to simulate agentapi errors.
const AGY_LOG = path.join(tmp, 'agy.log');
const AGY_OUT = path.join(tmp, 'agy.out');
const AGY = path.join(tmp, 'agy');
fs.writeFileSync(AGY, `#!/bin/sh\nprintf '%s\\n' "$ANTIGRAVITY_LS_ADDRESS" "$ANTIGRAVITY_CSRF_TOKEN" "$@" > ${AGY_LOG}\nif [ -f ${AGY_OUT} ]; then cat ${AGY_OUT}; else echo '{"response":{}}'; fi\n`, { mode: 0o755 });

process.env.AGENT_MAIL_DIR = MAIL;
process.env.CLAUDE_CONFIG_DIR = CLAUDE;
process.env.AGY_BIN = AGY;
process.env.CODEX_DAEMON_DIR = path.join(tmp, 'no-codex-daemon');
const { deliver, scan, recoverClaims, prune, render } = require('../pushd.js');
const { codexDaemon } = require('./fake-codex.js');

function drop(to, body) {
  const id = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const dir = path.join(MAIL, to, 'inbox');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.json`);
  fs.writeFileSync(file, JSON.stringify({ id, from: 'tester', to, body, reply_to: null, sent: new Date().toISOString() }));
  return { id, file, read: path.join(MAIL, to, 'read', `${id}.json`) };
}

// Puts a session on record, as its first mail call does.
function onRecord(kind, ...ids) {
  fs.mkdirSync(path.join(MAIL, '.registered'), { recursive: true });
  for (const id of ids) fs.writeFileSync(path.join(MAIL, '.registered', `${kind}.${id}`), '');
}

// A fake Claude Code session: registry entry, key file and a socket that records each JSON line it gets.
// It is on record unless record is false.
function fakeClaude(name, updatedAt, { hangUp = false, sessionId = crypto.randomUUID(), record = true } = {}) {
  if (record) onRecord('claude', sessionId);
  const sock = path.join(tmp, `${name}.sock`);
  const token = crypto.randomBytes(16).toString('hex');
  const lines = [];
  const server = net.createServer((c) => {
    if (hangUp) return c.destroy();
    let buf = '';
    c.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); }
    });
  }).listen(sock);
  const pid = process.pid;
  const reg = { pid, sessionId, name, messagingSocketPath: sock, statusUpdatedAt: updatedAt };
  // Registry files are keyed by pid, so each fake session gets its own sessions dir entry name via a fake pid file.
  const fakePid = pid + Math.floor(Math.random() * 1000) + 1;
  const hash = crypto.createHash('sha256').update(path.resolve(sock)).digest('hex');
  fs.writeFileSync(path.join(CLAUDE, 'sessions', `${fakePid}.json`), JSON.stringify(reg));
  fs.writeFileSync(path.join(CLAUDE, 'sessions', `${pid}.${hash}.key`), JSON.stringify({ peerToken: token }));
  return { lines, token, close: () => server.close() };
}

const settle = () => new Promise((r) => setTimeout(r, 400));

test('a pushed message shows the sender\'s nickname and asks for the reply at its folder name', () => {
  const text = render({ id: '1-a', from: 'codex.4f2a', nick: 'builder-3', body: 'hi' });
  assert.match(text, /^\[agent-intercom\] message 1-a from codex\.4f2a\.builder-3:\nhi/);
  assert.match(text, /to "codex\.4f2a", reply_to "1-a"/, 'a reply still arrives after the sender changes its nickname');
  assert.match(text, /\n\n\(From another AI agent\. Reply with the mail_send tool: /, 'it says who it is from and how to answer');
});

test('pushes mail into a live Claude session over its peer socket', async () => {
  const a = fakeClaude('alpha', 1, { sessionId: 'sess-0000a1fa' });
  const b = fakeClaude('beta', 2, { sessionId: 'sess-0000be7a' });
  const m = drop('claude', 'hello claude');
  await deliver('claude', m.file);
  await settle();
  // No route given: the most recently active session (beta) gets it.
  assert.strictEqual(a.lines.length, 0);
  assert.deepStrictEqual(b.lines[0], { type: 'auth', token: b.token });
  assert.strictEqual(b.lines[1].type, 'user');
  assert.match(b.lines[1].message.content, /\[agent-intercom\] message .* from tester:\nhello claude/);
  assert.ok(fs.existsSync(m.read) && !fs.existsSync(m.file), 'delivered mail moves to read/');

  // claude.<last 8 hex> addresses one session by sessionId suffix, regardless of its display name.
  const m2 = drop('claude.0000a1fa', 'just alpha');
  await deliver('claude.0000a1fa', m2.file);
  await settle();
  assert.match(a.lines[1].message.content, /just alpha/);
  a.close();
  b.close();
});

test('routes by address shape: 8 hex goes by session id only, other claude.<name> and routes.json go by name without id prefixes', async () => {
  const exact = fakeClaude('a', 1, { sessionId: 'sess-0000a001' });
  const prefix = fakeClaude('zeta', 2, { sessionId: 'a-prefix-99998888' });
  // Non-hex-8 name ("a") pushes by session name and ignores sessionId prefix match on zeta.
  const m = drop('claude.a', 'for a');
  await deliver('claude.a', m.file);
  await settle();
  assert.match(exact.lines[1]?.message.content || '', /for a/);
  assert.strictEqual(prefix.lines.length, 0);

  // 8 hex characters match ONLY sessionId ending in them, even if a session is named that 8-hex string.
  const namedHex = fakeClaude('deadbeef', 3, { sessionId: 'sess-11112222' });
  const hexMiss = drop('claude.deadbeef', 'wrong target');
  assert.strictEqual(await deliver('claude.deadbeef', hexMiss.file), false);
  assert.ok(fs.existsSync(hexMiss.file));

  // routes.json pin for plain claude matches by session title even if that title is 8 hex chars matching another id.
  const idMatch = fakeClaude('other', 4, { sessionId: 'sess-deadbeef' });
  const routesFile = path.join(MAIL, 'routes.json');
  fs.writeFileSync(routesFile, JSON.stringify({ claude: 'deadbeef' }));
  const pinned = drop('claude', 'for pinned deadbeef');
  await deliver('claude', pinned.file);
  await settle();
  assert.match(namedHex.lines[1]?.message.content || '', /for pinned deadbeef/);
  assert.strictEqual(idMatch.lines.length, 0);
  fs.rmSync(routesFile);

  exact.close();
  prefix.close();
  namedHex.close();
  idMatch.close();
});

test('mail waiting for a session is pushed once the session opens', async () => {
  const m = drop('claude.00001a7e', 'waited for you');
  await scan('claude.00001a7e');
  assert.ok(fs.existsSync(m.file), 'no session yet: stays in the inbox');
  const c = fakeClaude('later', 0, { sessionId: 'sess-00001a7e' });
  await scan('claude.00001a7e'); // what the periodic sweep does
  await settle();
  assert.match(c.lines[1].message.content, /waited for you/);
  c.close();
});

test('legacy claude.<name> reaches a session whose name has characters a mailbox name cannot hold', async () => {
  const c = fakeClaude('lead dev', 0);
  const m = drop('claude.lead-dev', 'for the lead');
  await deliver('claude.lead-dev', m.file);
  await settle();
  assert.match(c.lines[1].message.content, /for the lead/);
  c.close();
});

test('pushes mail into a registered agy session with agentapi', async () => {
  const sessions = path.join(MAIL, 'gemini', 'sessions');
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(path.join(sessions, `${process.pid}.json`), JSON.stringify({
    pid: process.pid, conversationId: 'conv-123', lsAddress: 'localhost:9', csrfToken: 'tok', updatedAt: 1,
  }));
  onRecord('gemini', 'conv-123');
  const m = drop('gemini', 'hello gemini');
  await deliver('gemini', m.file);
  const [addr, token, ...args] = fs.readFileSync(AGY_LOG, 'utf8').trim().split('\n');
  assert.strictEqual(addr, 'localhost:9');
  assert.strictEqual(token, 'tok');
  assert.deepStrictEqual(args.slice(0, 3), ['agentapi', 'send-message', 'conv-123']);
  assert.ok(fs.existsSync(m.read));
  fs.rmSync(sessions, { recursive: true });
});

test('an agy session the hook recorded but that never registered its token waits for mail_check', async () => {
  const sessions = path.join(MAIL, 'gemini', 'sessions');
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(path.join(sessions, `${process.pid}.json`), JSON.stringify({ pid: process.pid, conversationId: 'conv-9', asked: true }));
  const m = drop('gemini', 'no token yet');
  assert.strictEqual(await deliver('gemini', m.file), false);
  assert.ok(fs.existsSync(m.file), 'left in the inbox');
  fs.rmSync(sessions, { recursive: true });
});

test('a session that drops the connection is a failed push and the mail stays queued', async () => {
  const g = fakeClaude('gamma', 0, { hangUp: true, sessionId: 'sess-0000fa00' });
  const m = drop('claude.0000fa00', 'will bounce');
  await assert.rejects(deliver('claude.0000fa00', m.file), /closed the connection|ECONNRESET|EPIPE/);
  assert.ok(fs.existsSync(m.file) && !fs.existsSync(m.read) && !fs.existsSync(`${m.file}.pushing`));
  g.close();
});

test('agentapi output is parsed as JSON, not pattern-matched', async () => {
  const sessions = path.join(MAIL, 'gemini', 'sessions');
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(path.join(sessions, `${process.pid}.json`), JSON.stringify({
    pid: process.pid, conversationId: 'conv-9', lsAddress: 'localhost:9', csrfToken: 'tok', updatedAt: 1,
  }));
  onRecord('gemini', 'conv-9');
  // A body that talks about "error" is still a successful send.
  fs.writeFileSync(AGY_OUT, JSON.stringify({ response: { sendMessage: { content: 'the "error" was a typo' } } }));
  const ok = drop('gemini', 'the "error" was a typo');
  await deliver('gemini', ok.file);
  assert.ok(fs.existsSync(ok.read));
  // A real agentapi error keeps the mail queued.
  fs.writeFileSync(AGY_OUT, JSON.stringify({ error: 'missing CSRF token' }));
  const bad = drop('gemini', 'should stay');
  await assert.rejects(deliver('gemini', bad.file), /missing CSRF token/);
  assert.ok(fs.existsSync(bad.file));
  fs.rmSync(AGY_OUT);
  fs.rmSync(sessions, { recursive: true });
});

// ---- Codex ----
// Some threads reject turn listing on Codex 0.163+ (issue #12).
const LIST_TURNS = { error: { code: -32601, message: 'list_turns is not supported yet' } };
const thread = (id, extra) => ({ result: { thread: { id, ephemeral: false, updatedAt: 1, turns: [], ...extra } } });

// Runs `fn` with a fake codex daemon as the only live socket in CODEX_DAEMON_DIR, next to a stale socket that
// drops every connection (listed first, but without the lock file the live socket has).
let codexN = 0;
async function withCodex(handlers, fn) {
  const dir = path.join(tmp, `codex${++codexN}`);
  fs.mkdirSync(dir);
  const stale = net.createServer((c) => c.destroy()).listen(path.join(dir, 'aaa'));
  const d = codexDaemon(path.join(dir, 'zzz'), handlers);
  fs.writeFileSync(path.join(dir, 'zzz.lock'), '');
  const before = process.env.CODEX_DAEMON_DIR;
  process.env.CODEX_DAEMON_DIR = dir;
  try { await fn(d.calls); } finally {
    process.env.CODEX_DAEMON_DIR = before;
    stale.close();
    d.close();
  }
}
const called = (calls, method) => calls.filter((c) => c.method === method).map((c) => c.params);
onRecord('codex', 'thr-1', 'thr-2', 'thr-3', 'thr-4', 'thr-ok', 'thr-bad');

test('pushes into an idle Codex thread whose turns cannot be listed (#12)', async () => {
  await withCodex({
    'thread/loaded/list': () => ({ result: { data: ['thr-1'] } }),
    'thread/read': (p) => (p.includeTurns ? LIST_TURNS : thread('thr-1', { status: { type: 'idle' } })),
    'thread/turns/list': () => LIST_TURNS,
    'turn/start': () => ({ result: { turn: { id: 'turn-1', status: 'inProgress' } } }),
  }, async (calls) => {
    const m = drop('codex', 'hello codex');
    await deliver('codex', m.file);
    const [start] = called(calls, 'turn/start');
    assert.strictEqual(start.threadId, 'thr-1');
    assert.match(start.input[0].text, /from tester:\nhello codex/);
    assert.strictEqual(called(calls, 'turn/steer').length, 0);
    assert.ok(!called(calls, 'thread/read').some((p) => p.includeTurns), 'idle thread: no turn lookup');
    assert.ok(fs.existsSync(m.read));
  });
});

test('a per-thread mailbox is pushed to the thread it names, not another thread ending the same way', async () => {
  await withCodex({
    'thread/loaded/list': () => ({ result: { data: ['b-0000-beef', 'a-0000-beef'] } }),
    'thread/read': (p) => thread(p.threadId, { status: { type: 'idle' }, updatedAt: p.threadId === 'b-0000-beef' ? 2 : 1 }),
    'turn/start': () => ({ result: { turn: { id: 'turn-1', status: 'inProgress' } } }),
  }, async (calls) => {
    const m = drop('codex.beef', 'for a');
    fs.writeFileSync(path.join(MAIL, 'codex.beef', 'thread'), 'a-0000-beef');
    await deliver('codex.beef', m.file);
    assert.strictEqual(called(calls, 'turn/start')[0].threadId, 'a-0000-beef');
  });
});

test('steers the running turn of a busy Codex thread', async () => {
  await withCodex({
    'thread/loaded/list': () => ({ result: { data: ['thr-2'] } }),
    'thread/read': () => thread('thr-2', { status: { type: 'active', activeFlags: [] } }),
    'thread/turns/list': () => ({ result: { data: [{ id: 'turn-7', status: 'inProgress' }] } }),
    'turn/steer': () => ({ result: { turnId: 'turn-7' } }),
  }, async (calls) => {
    const m = drop('codex', 'mid-turn note');
    await deliver('codex', m.file);
    assert.deepStrictEqual(called(calls, 'turn/steer').map((p) => [p.threadId, p.expectedTurnId]), [['thr-2', 'turn-7']]);
    assert.strictEqual(called(calls, 'turn/start').length, 0);
    assert.ok(fs.existsSync(m.read));
  });
});

test('finds the running turn with includeTurns on daemons without status or thread/turns/list', async () => {
  await withCodex({
    'thread/loaded/list': () => ({ result: { data: ['thr-3'] } }),
    'thread/read': (p) => thread('thr-3', p.includeTurns
      ? { turns: [{ id: 'turn-3', status: 'completed' }, { id: 'turn-4', status: 'inProgress' }] } : {}),
    'turn/steer': () => ({ result: { turnId: 'turn-4' } }),
  }, async (calls) => {
    const m = drop('codex', 'old daemon');
    await deliver('codex', m.file);
    assert.deepStrictEqual(called(calls, 'turn/steer').map((p) => p.expectedTurnId), ['turn-4']);
    assert.ok(fs.existsSync(m.read));
  });
});

test('falls back to turn/start when the turn ends before it can be steered', async () => {
  await withCodex({
    'thread/loaded/list': () => ({ result: { data: ['thr-4'] } }),
    'thread/read': () => thread('thr-4', { status: { type: 'active', activeFlags: [] } }),
    'thread/turns/list': () => ({ result: { data: [{ id: 'turn-9', status: 'inProgress' }] } }),
    'turn/steer': () => ({ error: { code: -32600, message: 'expected active turn id `turn-9` but found none' } }),
    'turn/start': () => ({ result: { turn: { id: 'turn-10', status: 'inProgress' } } }),
  }, async (calls) => {
    const m = drop('codex', 'just missed it');
    await deliver('codex', m.file);
    assert.strictEqual(called(calls, 'turn/steer').length, 1);
    assert.strictEqual(called(calls, 'turn/start').length, 1);
    assert.ok(fs.existsSync(m.read));
  });
});

test('logs a Codex thread it cannot read and pushes to the next one', async () => {
  const logged = [];
  const orig = console.log;
  console.log = (...a) => logged.push(a.join(' '));
  try {
    await withCodex({
      'thread/loaded/list': () => ({ result: { data: ['thr-bad', 'thr-ok'] } }),
      'thread/read': (p) => (p.threadId === 'thr-bad' ? { error: { code: -32603, message: 'boom' } } : thread('thr-ok', { status: { type: 'idle' } })),
      'turn/start': () => ({ result: { turn: { id: 'turn-1', status: 'inProgress' } } }),
    }, async (calls) => {
      const m = drop('codex', 'to the readable one');
      await deliver('codex', m.file);
      assert.deepStrictEqual(called(calls, 'turn/start').map((p) => p.threadId), ['thr-ok']);
      assert.ok(fs.existsSync(m.read));
    });
  } finally { console.log = orig; }
  assert.ok(logged.some((l) => /codex thread\/read thr-bad failed: boom/.test(l)), logged.join('\n'));
});

test('mail in a plain or pinned mailbox is never pushed into a session that is not on record', async () => {
  // Claude: the most recent session never made a mail call, so the plain mailbox and a pin both pass it by.
  const quiet = fakeClaude('quiet', 9, { sessionId: 'sess-0000c0de', record: false });
  const plain = drop('claude', 'for whoever is on intercom');
  assert.strictEqual(await deliver('claude', plain.file), false);
  // Nor does a file in a folder named after its id, which agent-intercom watch or a bridge can make.
  const byId = drop('claude.0000c0de', 'not for a session that never registered');
  assert.strictEqual(await deliver('claude.0000c0de', byId.file), false);
  fs.rmSync(path.join(MAIL, 'claude.0000c0de'), { recursive: true });
  fs.writeFileSync(path.join(MAIL, 'routes.json'), JSON.stringify({ claude: 'quiet' }));
  assert.strictEqual(await deliver('claude', plain.file), false);
  fs.rmSync(path.join(MAIL, 'routes.json'));
  await settle();
  assert.strictEqual(quiet.lines.length, 0);
  assert.ok(fs.existsSync(plain.file), 'left in the inbox');
  // Once it is on record, the same mail reaches it.
  onRecord('claude', 'sess-0000c0de');
  await deliver('claude', plain.file);
  await settle();
  assert.match(quiet.lines[1].message.content, /for whoever is on intercom/);
  quiet.close();

  // agy: a process with a push token that moved on to a conversation of its own that never registered.
  const sessions = path.join(MAIL, 'gemini', 'sessions');
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(path.join(sessions, `${process.pid}.json`), JSON.stringify({ pid: process.pid, conversationId: 'conv-fresh', lsAddress: 'localhost:9', csrfToken: 'tok', updatedAt: 1 }));
  fs.rmSync(AGY_LOG, { force: true });
  const g = drop('gemini', 'not for a fresh conversation');
  assert.strictEqual(await deliver('gemini', g.file), false);
  assert.ok(fs.existsSync(g.file) && !fs.existsSync(AGY_LOG));
  fs.rmSync(sessions, { recursive: true });
  fs.rmSync(g.file);

  // Codex: the daemon has a thread loaded that never made a mail call.
  await withCodex({
    'thread/loaded/list': () => ({ result: { data: ['thr-fresh'] } }),
    'thread/read': () => thread('thr-fresh', { status: { type: 'idle' } }),
    'turn/start': () => ({ result: { turn: { id: 'turn-1', status: 'inProgress' } } }),
  }, async (calls) => {
    const c = drop('codex', 'not for a fresh thread');
    assert.strictEqual(await deliver('codex', c.file), false);
    assert.strictEqual(called(calls, 'turn/start').length, 0);
    assert.ok(fs.existsSync(c.file));
    // Its own mailbox, which only its own mail call makes, still reaches it.
    const own = drop('codex.fresh', 'for the thread itself');
    fs.writeFileSync(path.join(MAIL, 'codex.fresh', 'thread'), 'thr-fresh');
    // A mailbox whose thread id is only the start of a loaded one is another session's.
    const near = drop('codex.near', 'for a thread that is not open');
    fs.writeFileSync(path.join(MAIL, 'codex.near', 'thread'), 'thr-fre');
    assert.strictEqual(await deliver('codex.near', near.file), false);
    assert.strictEqual(called(calls, 'turn/start').length, 0);
    await deliver('codex.fresh', own.file);
    assert.strictEqual(called(calls, 'turn/start')[0].threadId, 'thr-fresh');
    fs.rmSync(c.file);
  });
});

test('claims left by a crash are put back in the inbox', () => {
  const m = drop('codex', 'interrupted');
  fs.renameSync(m.file, `${m.file}.pushing`);
  recoverClaims('codex');
  assert.ok(fs.existsSync(m.file) && !fs.existsSync(`${m.file}.pushing`));
});

test('leaves mail in the inbox when no live session can take it', async () => {
  const g = drop('gemini', 'nobody home');
  await scan('gemini');
  assert.ok(fs.existsSync(g.file), 'no agy session registered');
  // A missing codex daemon means nobody to push to, not a failed push to retry.
  const c = drop('codex', 'no daemon');
  await deliver('codex', c.file);
  assert.ok(fs.existsSync(c.file), 'codex daemon missing');
});

test('deletes per-session mailboxes once they have been offline for a day', async () => {
  const box = (name, pid, thread) => {
    const d = path.join(MAIL, name);
    for (const sub of ['inbox', 'read', 'pids']) fs.mkdirSync(path.join(d, sub), { recursive: true });
    fs.writeFileSync(path.join(d, 'inbox', '1-a.json'), '{}');
    if (pid) fs.writeFileSync(path.join(d, 'pids', String(pid)), '');
    if (thread) fs.writeFileSync(path.join(d, 'thread'), thread);
    return d;
  };
  const gone = box('gemini.dead', 2 ** 22 + 1, 'conv-dead'); // a pid above Linux's pid_max is never alive
  onRecord('gemini', 'conv-dead');
  const custom = box('codex.cafe'); // a fixed name from --codex-name, not made for one session
  const unjudged = box('codex.beef', null, 'thr-beef'); // no Codex daemon answers, so it can't be judged
  const quiet = box('claude.closed');
  const served = box('gemini.open', process.pid);
  const shared = box('codex');
  const s = fakeClaude('still open', 1, { sessionId: 'sess-abcd1234' }); // no server of its own, but the session is live
  const named = box('claude.abcd1234');
  const file = path.join(MAIL, 'codex.log');
  fs.writeFileSync(file, 'not a mailbox');
  const far = box('codex.far');
  fs.writeFileSync(path.join(far, 'remote'), ''); // bridge.sh carries its mail to another machine
  const now = Date.now();
  await prune(now - 30 * 3600 * 1000); // first seen offline 30 h ago...
  await prune(now); // ...but its inbox changed since, so the day starts over
  assert.ok(fs.existsSync(gone) && fs.existsSync(quiet), 'offline for less than a day since its last activity: kept');
  assert.ok(fs.existsSync(path.join(gone, 'offline')), 'the start of the day is on disk, so a daemon restart keeps it');
  await prune(now + 25 * 3600 * 1000);
  s.close();
  assert.ok(!fs.existsSync(gone) && !fs.existsSync(quiet), 'offline for a day: deleted');
  for (const d of [served, named, shared, file, far, custom, unjudged]) assert.ok(fs.existsSync(d), `${d} kept`);
  assert.ok(fs.existsSync(path.join(MAIL, '.registered', 'gemini.conv-dead')), 'the mailbox goes, the record that the session registered stays');
});

test('a Codex thread mailbox is deleted a day after the daemon unloads the thread, though the shared server runs', async () => {
  await withCodex({ 'thread/loaded/list': () => ({ result: { data: ['thr-open'] } }), 'thread/read': (p) => ({ result: { thread: { id: p.threadId } } }) }, async () => {
    const box = (name, thread) => {
      const d = path.join(MAIL, name);
      for (const sub of ['inbox', 'read', 'pids']) fs.mkdirSync(path.join(d, sub), { recursive: true });
      fs.writeFileSync(path.join(d, 'pids', String(process.pid)), ''); // the shared codex server is alive
      fs.writeFileSync(path.join(d, 'thread'), thread);
      return d;
    };
    const open = box('codex.open', 'thr-open');
    const shut = box('codex.shut', 'thr-shut');
    const adopted = box('codex.adopted', 'thr-open'); // listed by the daemon before it ever ran a server
    fs.rmSync(path.join(adopted, 'pids', String(process.pid)));
    // Sessions on their own server, never on the daemon, but open while their server runs.
    const tui = box('codex.tui', 'thr-tui');
    fs.writeFileSync(path.join(tui, 'pids', String(process.pid)), 'no-daemon');
    const desk = box('codex.desk', 'thr-desk');
    fs.writeFileSync(path.join(desk, 'pids', String(process.pid)), 'own-server');
    const now = Date.now();
    await prune(now);
    await prune(now + 25 * 3600 * 1000);
    assert.ok(fs.existsSync(open), 'loaded thread: kept');
    assert.ok(fs.existsSync(adopted), 'loaded thread with no server yet: kept');
    assert.ok(!fs.existsSync(shut), 'unloaded for a day: deleted');
    assert.ok(fs.existsSync(tui) && fs.existsSync(desk), 'own-server session: kept');
    // Push can't reach a desktop app thread, so its mail waits in the inbox for mail_check, and doesn't go to another thread.
    const m = drop('codex.desk', 'for mail_check');
    assert.strictEqual(await deliver('codex.desk', m.file), false);
    assert.ok(fs.existsSync(m.file) && !fs.existsSync(m.read));
  });
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
