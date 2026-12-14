const test = require('node:test');
const assert = require('node:assert');
const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SERVER = path.join(__dirname, '..', 'server.js');
const { fakeDaemon, send: daemonReply } = require('./fake-codex.js');

// Puts a session on record, as its first mail call does.
function onRecord(dir, kind, id) {
  fs.mkdirSync(path.join(dir, '.registered'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.registered', `${kind}.${id}`), '');
}

// Minimal MCP stdio client: one server process per agent name.
const spawnClient = (name, dir, env) => client(name, dir, dir, env);

// CLAUDE_CONFIG_DIR defaults to the mailbox dir, which has no session registry, so a test run from inside a real
// Claude Code session doesn't pick up that session's name.
// With a launcher [program, ...args], the server runs as a child of that program, called with the args, the way a
// Codex TUI runs its own server with --no-daemon. The server's path goes in INTERCOM_SERVER, so it isn't one of them.
function client(name, dir, claudeDir = dir, env = {}, launcher, cwd) {
  // CODEX_DAEMON_DIR points at nothing unless a test passes a fake daemon, so the real one is never asked.
  const p = spawn(launcher ? launcher[0] : 'node', launcher ? launcher.slice(1) : [SERVER], { env: { ...process.env, AGENT_NAME: name, AGENT_MAIL_DIR: dir, CLAUDE_CONFIG_DIR: claudeDir, INTERCOM_SERVER: SERVER,
    CODEX_DAEMON_DIR: path.join(dir, 'no-codex-daemon'), ...env }, cwd });
  let buf = '';
  const waiting = new Map();
  p.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      waiting.get(msg.id)?.(msg);
    }
  });
  let id = 0;
  const rpc = (method, params) => new Promise((res) => {
    const myId = ++id;
    waiting.set(myId, res);
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: myId, method, params }) + '\n');
  });
  return {
    init: () => rpc('initialize', {}),
    list: () => rpc('tools/list', {}),
    call: async (tool, args = {}, meta) => (await rpc('tools/call', { name: tool, arguments: args, ...(meta && { _meta: meta }) })).result,
    close: () => { p.stdin.end(); p.kill(); },
    proc: p,
  };
}

test('claude and codex exchange messages', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  const claude = client('claude', dir);
  const codex = client('codex', dir);
  await claude.init();
  await codex.init();
  await codex.call('mail_peers'); // a codex server registers on its first tool call

  const tools = (await claude.list()).result.tools.map((t) => t.name);
  assert.deepStrictEqual(tools, ['mail_send', 'mail_check', 'mail_peers', 'mail_rename']);

  await claude.call('mail_send', { to: 'codex', body: 'review foo.py' });
  const got = await codex.call('mail_check');
  assert.match(got.content[0].text, /from claude/);
  assert.match(got.content[0].text, /review foo\.py/);

  // consumed: second check is empty
  assert.match((await codex.call('mail_check')).content[0].text, /no new messages/);

  // blocking wait returns as soon as a reply lands
  const waiting = claude.call('mail_check', { wait_seconds: 5 });
  setTimeout(() => codex.call('mail_send', { to: 'claude', body: 'lgtm' }), 300);
  assert.match((await waiting).content[0].text, /lgtm/);

  claude.close();
  codex.close();
});

test('rejects send without body', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  const a = client('a', dir);
  await a.init();
  const r = await a.call('mail_send', { to: 'b' });
  assert.strictEqual(r.isError, true);
  a.close();
});

test('rejects recipients that would leave the mailbox', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  const a = client('a', dir);
  await a.init();
  for (const to of ['..', '.', '.hidden', 'a..b', 'claude/advisor', 'code x']) {
    const r = await a.call('mail_send', { to, body: 'x' });
    assert.strictEqual(r.isError, true, to);
  }
  assert.ok(!fs.existsSync(path.join(dir, '..', 'inbox')) || !fs.readdirSync(path.join(dir, '..', 'inbox')).length);
  assert.match((await a.call('mail_send', { to: 'a', body: 'x' })).content[0].text, /^sent /);
  a.close();
});

test('mail_check skips a message the push daemon has claimed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  const b = client('b', dir);
  await b.init();
  assert.ok(!fs.existsSync(path.join(dir, 'b')), 'no mailbox before the first mail call');
  await b.call('mail_check');
  fs.writeFileSync(path.join(dir, 'b', 'inbox', '1-x.json.pushing'), JSON.stringify({ id: '1-x', from: 'a', to: 'b', body: 'mid-push' }));
  assert.match((await b.call('mail_check')).content[0].text, /no new messages/);
  b.close();
});

test('mail_peers lists agent folders only', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  fs.mkdirSync(path.join(dir, 'bin'));
  const a = client('a', dir);
  await a.init();
  const text = (await a.call('mail_peers')).content[0].text;
  // The daemon doesn't deliver to a custom name. Its own row says so, and so does the line that tells it to read its mail.
  assert.match(text, /^a \(you\) - online, no live push: the push daemon does not deliver to custom names/m);
  assert.match(text, /^Live push can't reach this session, since the push daemon does not deliver to custom names\. Read your mail with mail_check until it can\.$/m);
  assert.doesNotMatch(text, /^bin/m);
  a.close();
});

test('a claude server names its mailbox by last 8 of session id, shows name as title, keeps address across /rename, and switches on /clear', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  const cfg = path.join(dir, 'cfg');
  const reg = path.join(cfg, 'sessions', `${process.pid}.json`); // the server's parent is this test process
  fs.mkdirSync(path.dirname(reg), { recursive: true });
  const sock = path.join(dir, 'claude.sock');
  fs.writeFileSync(sock, '');
  fs.writeFileSync(reg, JSON.stringify({ pid: process.pid, sessionId: 'aaaa1111-0000-4a2fe5ff', name: 'advisor', messagingSocketPath: sock }));
  const claude = client('claude', dir, cfg);
  const codex = client('codex', dir);
  await claude.init();
  await codex.init();
  // A live session is not on intercom before it makes a mail call of its own.
  assert.doesNotMatch((await codex.call('mail_peers')).content[0].text, /^claude/m);
  assert.match((await codex.call('mail_send', { to: 'claude.4a2fe5ff', body: 'too early' })).content[0].text, /not online/);
  assert.ok(!fs.existsSync(path.join(dir, 'claude.4a2fe5ff')));

  assert.match((await claude.call('mail_peers')).content[0].text, /^claude\.4a2fe5ff \(you\) - online, "advisor"/m);
  await claude.call('mail_send', { to: 'codex', body: 'hi' });
  assert.match((await codex.call('mail_check')).content[0].text, /from claude\.4a2fe5ff/);
  await codex.call('mail_send', { to: 'claude.4a2fe5ff', body: 'back' });
  assert.match((await claude.call('mail_check')).content[0].text, /back/);

  // /rename changes only the quoted title in mail_peers; the mailbox, unread mail and nickname stay in place.
  await claude.call('mail_rename', { nickname: 'scout' });
  await codex.call('mail_send', { to: 'claude.4a2fe5ff', body: 'sent before the rename' });
  fs.writeFileSync(reg, JSON.stringify({ pid: process.pid, sessionId: 'aaaa1111-0000-4a2fe5ff', name: 'lead dev', messagingSocketPath: sock }));
  const peers = (await claude.call('mail_peers')).content[0].text;
  assert.match(peers, /^claude\.4a2fe5ff\.scout \(you\) - online, "lead dev"/m);
  assert.match((await claude.call('mail_check')).content[0].text, /sent before the rename/);

  // A registry that can't be read for a moment keeps the session id, nickname and mail.
  await codex.call('mail_send', { to: 'claude.4a2fe5ff', body: 'still yours' });
  fs.rmSync(reg);
  assert.match((await claude.call('mail_peers')).content[0].text, /^claude\.4a2fe5ff\.scout \(you\)/m);
  assert.match((await claude.call('mail_check')).content[0].text, /still yours/);

  // A new session id in the same process (such as /clear) drops pid from old mailbox and opens a new one.
  await codex.call('mail_send', { to: 'claude.4a2fe5ff', body: 'for old session' });
  fs.writeFileSync(reg, JSON.stringify({ pid: process.pid, sessionId: 'bbbb2222-0000-99998888', name: 'fresh', messagingSocketPath: sock }));
  assert.doesNotMatch((await codex.call('mail_peers')).content[0].text, /^claude\.99998888/m, 'the new conversation is off until it makes a mail call');
  const afterClear = (await claude.call('mail_peers')).content[0].text;
  assert.match(afterClear, /^claude\.99998888 \(you\) - online, "fresh"/m);
  assert.match(afterClear, /^claude\.4a2fe5ff\.scout - offline/m);
  assert.match((await claude.call('mail_check')).content[0].text, /no new messages/);
  assert.strictEqual(fs.readdirSync(path.join(dir, 'claude.4a2fe5ff', 'inbox')).length, 1);

  claude.close();
  codex.close();
});

test('claude registry skips non-string or non-8-hex session ids instead of throwing or misrouting', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  const cfg = path.join(dir, 'cfg');
  fs.mkdirSync(path.join(cfg, 'sessions'), { recursive: true });
  const sock = path.join(dir, 's.sock');
  fs.writeFileSync(sock, '');
  fs.writeFileSync(path.join(cfg, 'sessions', '1.json'), JSON.stringify({ pid: process.pid, sessionId: 12345, name: 'bad', messagingSocketPath: sock }));
  fs.writeFileSync(path.join(cfg, 'sessions', '2.json'), JSON.stringify({ pid: process.pid, sessionId: 'cccc3333-00nozzzz', name: 'bad-hex', messagingSocketPath: sock }));
  fs.writeFileSync(path.join(cfg, 'sessions', '3.json'), JSON.stringify({ pid: process.pid, sessionId: 'aaaa1111-0000-11112222', name: 'good', messagingSocketPath: sock }));
  for (const id of ['12345', 'cccc3333-00nozzzz', 'aaaa1111-0000-11112222']) onRecord(dir, 'claude', id);
  const codex = client('codex', dir, cfg);
  await codex.init();
  const peers = (await codex.call('mail_peers')).content[0].text;
  assert.match(peers, /^claude\.11112222 - online, "good"/m);
  assert.doesNotMatch(peers, /"bad"|bad-hex|00nozzzz/);
  codex.close();
});

test('mail to an agent without an open session fails and says it is offline', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  fs.chmodSync(dir, 0o755); // mkdtemp makes it private already; the server has to do that itself
  const claude = client('claude', dir);
  const codex = client('codex', dir);
  await claude.init();
  await codex.init();
  await codex.call('mail_peers');

  assert.match((await claude.call('mail_peers')).content[0].text, /^codex - online/m);
  // A suffix no session registered is not online, even with a codex server running.
  assert.match((await claude.call('mail_send', { to: 'codex.019f', body: 'x' })).content[0].text, /not online/);

  const exited = new Promise((r) => codex.proc.once('exit', r));
  codex.close();
  await exited;
  const r = await claude.call('mail_send', { to: 'codex', body: 'anyone there?' });
  assert.strictEqual(r.isError, true);
  assert.match(r.content[0].text, /"codex" is not online/);
  assert.match((await claude.call('mail_peers')).content[0].text, /^codex - offline/m);
  assert.strictEqual(fs.readdirSync(path.join(dir, 'codex', 'inbox')).length, 0, 'nothing queued');
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'codex', 'pids')), [], 'a server stopped by SIGTERM removes its pid');
  assert.strictEqual(fs.statSync(dir).mode & 0o777, 0o700, 'only this user can read the mail');

  const nobody = await claude.call('mail_send', { to: 'nobody', body: 'x' });
  assert.match(nobody.content[0].text, /not online/);
  assert.ok(!fs.existsSync(path.join(dir, 'nobody')), 'no mailbox created for an unknown name');
  claude.close();
});

test('a live Claude session without its own server still counts as online', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  const cfg = path.join(dir, 'cfg');
  fs.mkdirSync(path.join(cfg, 'sessions'), { recursive: true });
  const sock = path.join(dir, 'old-timer.sock'); // push needs the session's socket, so it has to exist
  fs.writeFileSync(sock, '');
  fs.writeFileSync(path.join(cfg, 'sessions', '1.json'), JSON.stringify({ pid: process.pid, sessionId: 'aaaa1111-000001d1', name: 'old-timer', messagingSocketPath: sock }));
  // Another live session, with a socket too, that never made a mail call.
  fs.writeFileSync(path.join(cfg, 'sessions', '4.json'), JSON.stringify({ pid: process.pid, sessionId: 'aaaa1111-0000beef', name: 'stranger', messagingSocketPath: sock }));
  onRecord(dir, 'claude', 'aaaa1111-000001d1');
  const codex = client('codex', dir, cfg);
  await codex.init();
  const first = (await codex.call('mail_peers')).content[0].text;
  assert.match(first, /^claude\.000001d1 - online, "old-timer"/m, 'on record, so listed before it has a mailbox');
  assert.doesNotMatch(first, /0000beef|stranger/, 'not on record, so not listed');
  assert.match((await codex.call('mail_send', { to: 'claude.0000beef', body: 'hi' })).content[0].text, /not online/);
  // A folder alone is no sign that the session registered: agent-intercom watch makes one for any name.
  fs.mkdirSync(path.join(dir, 'claude.0000beef', 'inbox'), { recursive: true });
  assert.match((await codex.call('mail_send', { to: 'claude.0000beef', body: 'hi' })).content[0].text, /not online/);
  fs.writeFileSync(path.join(cfg, 'sessions', '3.json'), JSON.stringify({ pid: process.pid, sessionId: 'aaaa1111-000001d1', name: 'old-timer', messagingSocketPath: sock }));
  const shared = (await codex.call('mail_peers')).content[0].text;
  assert.match(shared, /^claude\.000001d1 - online.*2 sessions share this mailbox and its mail/m);
  assert.doesNotMatch(shared, /\/rename one/);
  fs.rmSync(path.join(cfg, 'sessions', '3.json'));
  assert.match((await codex.call('mail_send', { to: 'claude.000001d1', body: 'hi' })).content[0].text, /^sent /);
  assert.match((await codex.call('mail_send', { to: 'claude.gone', body: 'hi' })).content[0].text, /not online/);
  // A registry entry whose socket is gone can't take a push.
  fs.writeFileSync(path.join(cfg, 'sessions', '2.json'), JSON.stringify({ pid: process.pid, sessionId: 'aaaa1111-00000f00', name: 'no-socket', messagingSocketPath: path.join(dir, 'missing.sock') }));
  onRecord(dir, 'claude', 'aaaa1111-00000f00');
  assert.match((await codex.call('mail_send', { to: 'claude.00000f00', body: 'hi' })).content[0].text, /not online/);
  codex.close();
});

test('each Codex thread gets its own mailbox from the thread id in _meta', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  const codexHome = path.join(dir, 'codex-home');
  fs.mkdirSync(codexHome);
  const A = '01a245d2-37e6-70b1-a694-99a84b6d0657', B = '01a245d2-2a4d-7d23-b976-60ca56df9492';
  const C = '01a245d2-9999-7d23-b976-000011110657'; // same last 4 as A, so it gets 8
  fs.writeFileSync(path.join(codexHome, 'session_index.jsonl'),
    `{"id":"${A}","thread_name":"first title"}\n{"id":"${A}","thread_name":"Fix the parser"}\n`);
  // A fake Codex daemon that has threads A, B and C loaded until a TUI "closes".
  const daemonDir = path.join(dir, 'daemon');
  fs.mkdirSync(daemonDir);
  const loaded = new Set();
  const daemon = fakeDaemon(path.join(daemonDir, 'd.sock'), (m, c) => {
    if (m.method === 'initialize') return daemonReply(c, { id: m.id, result: {} });
    if (m.method === 'thread/loaded/list') daemonReply(c, { id: m.id, result: { data: [...loaded] } });
    if (m.method === 'thread/read') daemonReply(c, { id: m.id, result: { thread: { id: m.params.threadId, ephemeral: m.params.threadId === E, cwd: '/src/parser' } } });
  });
  // E is an ephemeral thread that push never targets, and codex.cafe is someone's custom mailbox.
  const E = '01a1aaaa-0000-0000-0000-00000000cafe';
  fs.mkdirSync(path.join(dir, 'codex.cafe', 'inbox'), { recursive: true });
  loaded.add(A).add(B).add(C).add(E);
  const codex = spawnClient('codex', dir, { CODEX_HOME: codexHome, CODEX_DAEMON_DIR: daemonDir });
  const claude = spawnClient('claude', dir, { CODEX_HOME: codexHome, CODEX_DAEMON_DIR: daemonDir });
  await codex.init();
  await claude.init();

  // The daemon has every open thread loaded, but a thread is not on intercom before it makes a mail call of its own.
  assert.doesNotMatch((await claude.call('mail_peers')).content[0].text, /^codex\.(0657|9492)/m);
  assert.match((await claude.call('mail_send', { to: 'codex.0657', body: 'too early' })).content[0].text, /not online/);
  assert.match((await codex.call('mail_peers', {}, { threadId: A })).content[0].text, /^codex\.0657 \(you\) - online, "Fix the parser"/m);
  assert.match((await codex.call('mail_rename', { nickname: 'parser' }, { threadId: A })).content[0].text, /codex\.0657\.parser/);
  assert.match((await codex.call('mail_peers', {}, { threadId: C })).content[0].text, /^codex\.11110657 \(you\)/m);

  // A's mailbox is deleted, as prune does after a day offline, and A is loaded again. A is on record, so a send to
  // its name gives it the mailbox back, nickname included, without a call of its own. B never made a call, so it
  // stays off, and so does E, which is on record but ephemeral.
  // The server may still be writing the thread's folder into the mailbox, so the removal tries again if it finds it not
  // empty. Only the async rm lists the folder again on a retry. rmSync retries just the last rmdir.
  await fs.promises.rm(path.join(dir, 'codex.0657'), { recursive: true, maxRetries: 5 });
  onRecord(dir, 'codex', E);
  assert.match((await claude.call('mail_send', { to: 'codex.0657.parser', body: 'welcome back' })).content[0].text, /^sent \S+ to codex\.0657\.parser$/, 'the nickname works on the first send');
  assert.match((await claude.call('mail_send', { to: 'codex.9492', body: 'too early' })).content[0].text, /not online/);
  const listed = (await claude.call('mail_peers')).content[0].text;
  assert.match(listed, /^codex\.0657\.parser - online, "Fix the parser"/m);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'codex.0657', 'cwd'), 'utf8'), '/src/parser', 'the thread\'s folder, for list');
  assert.doesNotMatch(listed, /^codex\.9492/m);
  assert.match(listed, /^codex\.cafe - offline/m, 'the custom mailbox stays as it was, and the ephemeral thread is not adopted');
  assert.ok(!fs.existsSync(path.join(dir, 'codex.cafe', 'thread')), 'an existing mailbox is never taken over');
  assert.doesNotMatch(listed, /0000cafe/, 'an ephemeral thread is not adopted');
  assert.match((await codex.call('mail_check', {}, { threadId: A })).content[0].text, /welcome back/);
  await codex.call('mail_peers', {}, { threadId: B });

  await claude.call('mail_send', { to: 'codex.0657', body: 'for A' });
  await claude.call('mail_send', { to: 'codex.9492', body: 'for B' });
  const a = (await codex.call('mail_check', {}, { threadId: A })).content[0].text;
  assert.match(a, /for A/);
  assert.doesNotMatch(a, /for B/);
  assert.match((await codex.call('mail_check', {}, { threadId: B })).content[0].text, /for B/);
  await codex.call('mail_send', { to: 'claude', body: 'hi' }, { threadId: B });
  assert.match((await claude.call('mail_check')).content[0].text, /from codex\.9492/);

  // B's TUI closed and the daemon unloaded it: B is offline while the shared server still runs for A.
  loaded.delete(B);
  const r = await claude.call('mail_send', { to: 'codex.9492', body: 'too late' });
  assert.match(r.content[0].text, /not online/);
  const peers = (await codex.call('mail_peers', {}, { threadId: A })).content[0].text;
  assert.match(peers, /^codex\.9492 - offline/m);
  assert.match(peers, /^codex\.0657\.parser \(you\) - online/m);
  codex.close();
  claude.close();
  daemon.close();
});

// A program named name that runs the server in INTERCOM_SERVER and stays its parent.
function launcher(dir, name) {
  const f = path.join(dir, 'bin', name);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, '#!/bin/sh\nnode "$INTERCOM_SERVER"; :\n', { mode: 0o755 });
  return f;
}

test('a Codex session started with --no-daemon takes mail, and peers and senders hear that push cannot reach it', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  // The daemon runs, but the --no-daemon thread is not on it.
  const daemonDir = path.join(dir, 'daemon');
  fs.mkdirSync(daemonDir);
  const daemon = fakeDaemon(path.join(daemonDir, 'd.sock'), (m, c) => {
    if (m.method === 'initialize') return daemonReply(c, { id: m.id, result: {} });
    if (m.method === 'thread/loaded/list') daemonReply(c, { id: m.id, result: { data: [] } });
  });
  const env = { CODEX_DAEMON_DIR: daemonDir };
  const codex = client('codex', dir, dir, env, [launcher(dir, 'codex'), '--no-daemon']);
  const claude = client('claude', dir, dir, env);
  t.after(() => { codex.close(); claude.close(); daemon.close(); });
  await codex.init();
  await claude.init();
  const T = '01a24f46-543e-7cf0-8955-5ce0d2f16eca';
  await codex.call('mail_peers', {}, { threadId: T });

  assert.match((await claude.call('mail_peers')).content[0].text, /^codex\.6eca - online, no live push: it runs with --no-daemon/m);
  const r = (await claude.call('mail_send', { to: 'codex.6eca', body: 'queued' })).content[0].text;
  assert.match(r, /^sent \S+ to codex\.6eca, but it runs with --no-daemon.*only when it calls mail_check$/);
  assert.match((await codex.call('mail_check', {}, { threadId: T })).content[0].text, /queued/);
  // The TUI moves on to another thread while a wait on the old one is still pending: the old one is closed now, and
  // the pending wait doesn't reopen it.
  const pending = codex.call('mail_check', { wait_seconds: 2 }, { threadId: T });
  await codex.call('mail_peers', {}, { threadId: '01a24f46-0000-7cf0-8955-00000000beef' });
  await pending;
  // A send from the old thread that is still waiting on the daemon when the TUI moves on doesn't take the mailbox back.
  const B = '01a24f46-0000-7cf0-8955-00000000beef';
  await Promise.all([codex.call('mail_send', { to: 'codex.beef', body: 'from 6eca' }, { threadId: T }), codex.call('mail_peers', {}, { threadId: B })]);
  const peers = (await claude.call('mail_peers')).content[0].text;
  assert.match(peers, /^codex\.beef - online, no live push/m);
  assert.match(peers, /^codex\.6eca - offline/m);
  // agent-intercom list shows it too, and as live, so clean leaves its unread mail alone.
  await claude.call('mail_send', { to: 'codex.beef', body: 'unread' });
  // Not spawnSync: the fake daemon in this process has to answer the CLI.
  const cli = (cmd) => new Promise((r) => execFile('node', [path.join(__dirname, '..', 'cli.js'), cmd], { env: { ...process.env, ...env, AGENT_MAIL_DIR: dir } }, (_e, out) => r(out)));
  assert.match(await cli('list'), /^codex\.beef\s+online with --no-daemon, so no push/m);
  await cli('clean');
  assert.strictEqual(fs.readdirSync(path.join(dir, 'codex.beef', 'inbox')).filter((f) => f.endsWith('.json')).length, 2, 'the mail from 6eca and this one');
});

test('with no Codex daemon at all, a --no-daemon session still says push cannot reach it', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  const codex = client('codex', dir, dir, {}, [launcher(dir, 'codex'), '--no-daemon']);
  const claude = client('claude', dir);
  t.after(() => { codex.close(); claude.close(); });
  await codex.init();
  await claude.init();
  await codex.call('mail_peers', {}, { threadId: '01a24f46-543e-7cf0-8955-5ce0d2f16eca' });
  assert.match((await claude.call('mail_peers')).content[0].text, /^codex\.6eca - online, no live push: it runs with --no-daemon/m);
});

test('--no-daemon in the arguments of a program that is not codex does not count', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  const daemonDir = path.join(dir, 'daemon');
  fs.mkdirSync(daemonDir);
  const daemon = fakeDaemon(path.join(daemonDir, 'd.sock'), (m, c) => {
    if (m.method === 'initialize') return daemonReply(c, { id: m.id, result: {} });
    if (m.method === 'thread/loaded/list') daemonReply(c, { id: m.id, result: { data: [] } });
  });
  const env = { CODEX_DAEMON_DIR: daemonDir };
  // A shell running a command that mentions the flag, like the one that runs these tests.
  const codex = client('codex', dir, dir, env, [launcher(dir, 'wrapper'), '--no-daemon']);
  const claude = client('claude', dir, dir, env);
  t.after(() => { codex.close(); claude.close(); daemon.close(); });
  await codex.init();
  await claude.init();
  await codex.call('mail_peers', {}, { threadId: '01a24f46-543e-7cf0-8955-5ce0d2f16eca' });
  assert.match((await claude.call('mail_peers')).content[0].text, /^codex\.6eca - offline/m);
  assert.match((await claude.call('mail_send', { to: 'codex.6eca', body: 'x' })).content[0].text, /not online/);
});

test('a Codex session in a desktop app takes mail and keeps every thread it serves', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  const daemonDir = path.join(dir, 'daemon');
  fs.mkdirSync(daemonDir);
  let loaded = []; // the desktop app's threads are not on the daemon
  const daemon = fakeDaemon(path.join(daemonDir, 'd.sock'), (m, c) => {
    if (m.method === 'initialize') return daemonReply(c, { id: m.id, result: {} });
    if (m.method === 'thread/loaded/list') daemonReply(c, { id: m.id, result: { data: loaded } });
  });
  const env = { CODEX_DAEMON_DIR: daemonDir, CODEX_HOME: dir }; // no thread titles
  // The ChatGPT desktop app's private app-server, on stdio, with config before the subcommand.
  const codex = client('codex', dir, dir, env, [launcher(dir, 'codex'), '-c', 'features.code_mode_host=true', 'app-server', '--analytics-default-enabled', '-c', 'plugins.x.enabled=true']);
  const claude = client('claude', dir, dir, env);
  t.after(() => { codex.close(); claude.close(); daemon.close(); });
  await Promise.all([codex.init(), claude.init()]);
  const T = '01a24f46-543e-7cf0-8955-5ce0d2f16eca';
  const B = '01a24f46-0000-7cf0-8955-00000000beef';
  await codex.call('mail_peers', {}, { threadId: T });
  // The daemon never has its thread, so its folder is the server's own.
  assert.strictEqual(fs.readFileSync(path.join(dir, 'codex.6eca', 'cwd'), 'utf8'), process.cwd());

  const why = /it runs in the ChatGPT\/Codex desktop app \(or another app that hosts Codex's app-server itself\), which has no socket for live push/;
  assert.match((await claude.call('mail_peers')).content[0].text, new RegExp(`^codex\\.6eca - online, no live push: ${why.source}`, 'm'));
  const r = (await claude.call('mail_send', { to: 'codex.6eca', body: 'queued' })).content[0].text;
  assert.match(r, new RegExp(`^sent \\S+ to codex\\.6eca, but ${why.source}, so it sees the message only when it calls mail_check$`));
  assert.doesNotMatch(r, /--no-daemon/);
  assert.match((await codex.call('mail_check', {}, { threadId: T })).content[0].text, /queued/);
  // The sender hears that push can't reach it either.
  assert.match((await codex.call('mail_send', { to: 'claude', body: 'hi' }, { threadId: T })).content[0].text, new RegExp(`^sent \\S+ to claude\n\nLive push can't reach this session, since ${why.source}`));
  // Unlike a --no-daemon TUI, the app serves more than one thread: another thread's call doesn't close the first.
  const pending = codex.call('mail_check', { wait_seconds: 1 }, { threadId: T });
  await codex.call('mail_peers', {}, { threadId: B });
  await pending;
  await claude.call('mail_send', { to: 'codex.6eca', body: 'still open' });
  assert.match((await codex.call('mail_check', {}, { threadId: T })).content[0].text, /still open/);
  const peers = (await claude.call('mail_peers')).content[0].text;
  assert.match(peers, /^codex\.6eca - online, no live push/m);
  assert.match(peers, /^codex\.beef - online, no live push/m);
  const cli = (cmd) => new Promise((res) => execFile('node', [path.join(__dirname, '..', 'cli.js'), cmd], { env: { ...process.env, ...env, AGENT_MAIL_DIR: dir } }, (_e, out) => res(out)));
  assert.match(await cli('list'), /^codex\.beef\s+online in a desktop app or editor, so no push/m);
  // A thread the daemon has after all takes push as usual.
  loaded = [T];
  assert.match((await claude.call('mail_peers')).content[0].text, /^codex\.6eca - online, last started/m);
  assert.doesNotMatch(await cli('list'), /^codex\.6eca\s+online in a desktop app/m);
});

test('only a codex app-server on stdio, or --no-daemon before any --, counts as running its own server', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  const daemonDir = path.join(dir, 'daemon');
  fs.mkdirSync(daemonDir);
  const daemon = fakeDaemon(path.join(daemonDir, 'd.sock'), (m, c) => {
    if (m.method === 'initialize') return daemonReply(c, { id: m.id, result: {} });
    if (m.method === 'thread/loaded/list') daemonReply(c, { id: m.id, result: { data: [] } });
  });
  const env = { CODEX_DAEMON_DIR: daemonDir };
  const cases = {
    aaa1: [['app-server', '--listen', 'unix://', '--analytics-default-enabled', '--managed-daemon'], 'offline'], // the shared daemon
    aaa2: [['app-server', '--listen=unix://'], 'offline'],
    aaa8: [['app-server', '--managed-daemon'], 'offline'],
    aaa3: [['app-server', '--listen', 'ws://127.0.0.1:4500'], 'offline'],
    aaa4: [['app-server', '--listen', 'stdio://'], 'online, no live push: it runs in the ChatGPT/Codex desktop app'],
    aaa5: [['exec', '--', 'app-server'], 'offline'], // a prompt
    aaa9: [['exec', 'explain', 'app-server'], 'offline'], // a prompt too: app-server is not the subcommand
    aaab: [['--yolo', 'exec', 'app-server', 'crashes'], 'offline'], // --yolo takes no value, so exec is the subcommand
    aaac: [['-c', 'features.code_mode_host=true', 'app-server', '--analytics-default-enabled', '-c', 'plugins.x.enabled=true'], 'online, no live push: it runs in the ChatGPT/Codex desktop app'], // the desktop app
    aaad: [['app-server', 'proxy'], 'offline'], // a subcommand of app-server, not a server
    aaae: [['-C', 'app-server', '--yolo'], 'offline'], // a folder named app-server, the value of -C
    aaaf: [['-p', 'app-server', 'app-server'], 'online, no live push: it runs in the ChatGPT/Codex desktop app'], // a profile of that name, then the subcommand
    aaa6: [['--', '--no-daemon'], 'offline'],
    aaa7: [['--no-daemon', 'app-server'], 'online, no live push: it runs with --no-daemon'],
  };
  const bin = launcher(dir, 'codex'); // written once: writing it again would cut it short under a child that is starting on it
  const codexes = Object.values(cases).map(([args]) => client('codex', dir, dir, env, [bin, ...args]));
  const claude = client('claude', dir, dir, env);
  t.after(() => { for (const c of codexes) c.close(); claude.close(); daemon.close(); });
  await Promise.all([...codexes.map((c) => c.init()), claude.init()]);
  await Promise.all(Object.keys(cases).map((k, i) => codexes[i].call('mail_peers', {}, { threadId: `01a24f46-0000-7cf0-8955-00000000${k}` })));
  const peers = (await claude.call('mail_peers')).content[0].text;
  for (const [k, [, state]] of Object.entries(cases)) assert.ok(peers.split('\n').some((l) => l.startsWith(`codex.${k} - ${state}`)), `codex.${k}: ${state}\n${peers}`);
});

test('an agy conversation gets its own mailbox at its first mail call, and not before', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  // agy-register.sh writes <mailbox>/gemini/sessions/<agy pid>.json; this test process stands in for agy.
  const sessions = path.join(dir, 'gemini', 'sessions');
  fs.mkdirSync(sessions, { recursive: true });
  const reg = (conv) => fs.writeFileSync(path.join(sessions, `${process.pid}.json`), JSON.stringify({ pid: process.pid, conversationId: conv }));
  // Titles come from agy's conversation summaries database under $HOME. node:sqlite needs Node 22.5 or newer.
  let sqlite = null;
  try { sqlite = require('node:sqlite'); } catch {}
  if (sqlite) {
    const db = path.join(dir, '.gemini', 'antigravity-cli');
    fs.mkdirSync(db, { recursive: true });
    const d = new sqlite.DatabaseSync(path.join(db, 'conversation_summaries.db'));
    d.exec("CREATE TABLE conversation_summaries (conversation_id text, title text); INSERT INTO conversation_summaries VALUES ('cf0da753-36214f5ab48c', 'List Your Peers')");
    d.close();
  }

  const gemini = client('gemini', dir, dir, { HOME: dir });
  const claude = client('claude', dir);
  await gemini.init();
  await claude.init();
  reg('cf0da753-36214f5ab48c');
  // The hook recorded the conversation, as it does for a one-off agy -p run too. The server's timer has run, and the
  // session, which made no mail call, has no mailbox and does not hold the shared one either.
  await new Promise((r) => setTimeout(r, 3500));
  assert.doesNotMatch((await claude.call('mail_peers')).content[0].text, /^gemini/m);
  assert.match((await claude.call('mail_send', { to: 'gemini.b48c', body: 'too early' })).content[0].text, /not online/);
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'gemini')), ['sessions']);
  let peers = (await gemini.call('mail_peers')).content[0].text;
  // The hook recorded the conversation, but the session never registered its push token.
  assert.match(peers, sqlite ? /^gemini\.b48c \(you\) - online, no live push: it has not registered for live push, "List Your Peers"/m : /^gemini\.b48c \(you\) - online, no live push/m);
  assert.doesNotMatch(peers, /^gemini - /m, 'the shared mailbox was never taken');
  // Its own mail_peers says so in a line of its own, with what to do meanwhile. Nobody else's does.
  const unreached = /^Live push can't reach this session, since it has not registered for live push\. Read your mail with mail_check until it can\.$/m;
  assert.match(peers, unreached);
  assert.doesNotMatch((await claude.call('mail_peers')).content[0].text, /Live push can't reach this session/);

  assert.match((await claude.call('mail_send', { to: 'gemini.b48c', body: 'hi b48c' })).content[0].text, /^sent .*only when it calls mail_check or starts its next turn/);
  assert.match((await gemini.call('mail_check')).content[0].text, /hi b48c/);

  // The same agy process moves on to another conversation while a mail_check waits. The old mailbox goes offline at
  // once, and the wait stays on it: following the session would register a conversation that never asked.
  const wait = gemini.call('mail_check', { wait_seconds: 1 });
  await new Promise((r) => setTimeout(r, 150));
  reg('6af1e1c7-ceff4d82b1b8');
  assert.match((await claude.call('mail_send', { to: 'gemini.b48c', body: 'late' })).content[0].text, /not online/);
  assert.strictEqual((await wait).content[0].text, 'no new messages');
  assert.doesNotMatch((await claude.call('mail_peers')).content[0].text, /^gemini\.b1b8/m);
  assert.ok(!fs.existsSync(path.join(dir, '.registered', 'gemini.6af1e1c7-ceff4d82b1b8')));
  peers = (await gemini.call('mail_peers')).content[0].text;
  assert.match(peers, /^gemini\.b1b8 \(you\) - online/m);
  assert.match(peers, /^gemini\.b48c - offline/m);

  gemini.close();
  claude.close();
});

const stopped = (c) => new Promise((r) => { c.proc.once('exit', r); c.close(); });

test('a server whose folder was deleted still takes mail calls', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  const gone = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-wt-'));
  const gemini = client('gemini', dir, dir, {}, undefined, gone);
  await gemini.init();
  fs.rmSync(gone, { recursive: true }); // as when its worktree is retired, before the server ever asked where it runs
  const r = await gemini.call('mail_peers');
  assert.ok(!r.isError, r.content[0].text);
  assert.match(r.content[0].text, /^gemini \(you\)/m);
  gemini.close();
});

test('a recorded conversation id that is not text does not stop the server', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  fs.mkdirSync(path.join(dir, 'gemini', 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'gemini', 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, conversationId: 12345 }));
  const gemini = client('gemini', dir);
  const up = await Promise.race([gemini.init(), new Promise((r) => gemini.proc.once('exit', () => r(null)))]);
  assert.ok(up, 'the server is still running');
  assert.match((await gemini.call('mail_peers')).content[0].text, /^gemini \(you\)/m);
  gemini.close();
});

test('a registered agy conversation resumed in a new process is back with its nickname after its mailbox was deleted', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  const sessions = path.join(dir, 'gemini', 'sessions');
  fs.mkdirSync(sessions, { recursive: true });
  const file = path.join(sessions, `${process.pid}.json`);
  const reg = (conv) => fs.writeFileSync(file, JSON.stringify({ pid: process.pid, conversationId: conv }));
  reg('cf0da753-36214f5ab48c');
  let gemini = client('gemini', dir);
  const claude = client('claude', dir);
  await gemini.init();
  await claude.init();
  await gemini.call('mail_peers');
  assert.match((await gemini.call('mail_rename', { nickname: 'builder' })).content[0].text, /gemini\.b48c\.builder/);
  assert.strictEqual(fs.readFileSync(path.join(dir, '.registered', 'gemini.cf0da753-36214f5ab48c'), 'utf8'), 'builder');

  // The session closes and its mailbox is deleted, as prune does after a day offline and clean does at once.
  await stopped(gemini);
  fs.rmSync(path.join(dir, 'gemini.b48c'), { recursive: true });
  fs.rmSync(file);
  assert.doesNotMatch((await claude.call('mail_peers')).content[0].text, /^gemini/m, 'a dormant name is not listed');

  // agy resumes the conversation in a new process. The hook records it after the server has started, and the server
  // finds it on record, so it is reachable again with no mail call and nobody telling it to register.
  gemini = client('gemini', dir);
  await gemini.init();
  reg('cf0da753-36214f5ab48c');
  await new Promise((r) => setTimeout(r, 3500));
  assert.match((await claude.call('mail_peers')).content[0].text, /^gemini\.b48c\.builder - online/m);
  assert.match((await claude.call('mail_send', { to: 'gemini.b48c.builder', body: 'welcome back' })).content[0].text, /^sent /);
  assert.match((await gemini.call('mail_check')).content[0].text, /welcome back/);
  gemini.close();
  claude.close();
});

test('a registered Claude session is back after its mailbox was deleted, with its nickname unless it dropped it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  const cfg = path.join(dir, 'cfg');
  fs.mkdirSync(path.join(cfg, 'sessions'), { recursive: true });
  const sock = path.join(dir, 'claude.sock');
  fs.writeFileSync(sock, '');
  fs.writeFileSync(path.join(cfg, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: 'aaaa1111-0000-4a2fe5ff', name: 'advisor', messagingSocketPath: sock }));
  const codex = client('codex', dir, cfg);
  await codex.init();
  let claude = client('claude', dir, cfg);
  await claude.init();
  await claude.call('mail_peers');
  await claude.call('mail_rename', { nickname: 'lead' });
  const box = path.join(dir, 'claude.4a2fe5ff');

  // Its mailbox is deleted, as prune and clean do. The session is on record, so it is listed and takes mail as soon as
  // it is live again, even before its new server has made the mailbox.
  await stopped(claude);
  fs.rmSync(box, { recursive: true });
  assert.match((await codex.call('mail_peers')).content[0].text, /^claude\.4a2fe5ff - online, "advisor"/m);
  assert.match((await codex.call('mail_send', { to: 'claude.4a2fe5ff', body: 'welcome back' })).content[0].text, /^sent /);
  // The server of the resumed session makes the mailbox at its start and puts the nickname back.
  claude = client('claude', dir, cfg);
  await claude.init();
  assert.match((await codex.call('mail_peers')).content[0].text, /^claude\.4a2fe5ff\.lead - online, "advisor"/m);
  assert.deepStrictEqual(fs.readdirSync(path.join(box, 'pids')), [String(claude.proc.pid)]);
  assert.match((await claude.call('mail_check')).content[0].text, /welcome back/);

  // A nickname the session dropped stays dropped.
  await claude.call('mail_rename', { nickname: '' });
  await stopped(claude);
  fs.rmSync(box, { recursive: true });
  claude = client('claude', dir, cfg);
  await claude.init();
  assert.match((await codex.call('mail_peers')).content[0].text, /^claude\.4a2fe5ff - online, "advisor"/m);
  claude.close();
  codex.close();
});

test('a Claude server follows its process to another session only when that session is on record', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  // Two servers, each with a registry of its own, so one wait covers both ways.
  const setup = (n) => {
    const cfg = path.join(dir, `cfg${n}`);
    fs.mkdirSync(path.join(cfg, 'sessions'), { recursive: true });
    return { cfg, reg: (sessionId) => fs.writeFileSync(path.join(cfg, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId, name: 's' })) };
  };
  // One starts in a session that never registered, and its process then resumes one that is on record.
  const a = setup(1);
  a.reg('aaaa1111-0000-0000f4e5');
  onRecord(dir, 'claude', 'bbbb2222-0000-0000b0b0');
  const resumed = client('claude', dir, a.cfg);
  // The other registers, and its process then moves to a new session, as /clear does.
  const b = setup(2);
  b.reg('cccc3333-0000-0000c1ea');
  const cleared = client('claude', dir, b.cfg);
  // The third makes its mail call before its session id can be read, so it gets the plain mailbox for now.
  const c = setup(3);
  const early = client('claude', dir, c.cfg);
  await Promise.all([resumed.init(), cleared.init(), early.init()]);
  await cleared.call('mail_peers');
  assert.match((await early.call('mail_peers')).content[0].text, /^claude \(you\)/m);
  assert.deepStrictEqual(fs.readdirSync(dir).filter((n) => n.startsWith('claude.')), ['claude.0000c1ea']);
  a.reg('bbbb2222-0000-0000b0b0');
  b.reg('dddd4444-0000-0000d00d');
  c.reg('eeee5555-0000-0000ea51');
  await new Promise((r) => setTimeout(r, 3500));
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'claude.0000ea51', 'pids')), [String(early.proc.pid)], 'it asked to be on intercom, so its id is on record once known');
  assert.ok(fs.existsSync(path.join(dir, '.registered', 'claude.eeee5555-0000-0000ea51')));
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'claude', 'pids')), []);
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'claude.0000b0b0', 'pids')), [String(resumed.proc.pid)], 'on record: served without a mail call');
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'claude.0000c1ea', 'pids')), [], 'the session it left is no longer served');
  assert.deepStrictEqual(fs.readdirSync(dir).filter((n) => n.startsWith('claude.')).sort(), ['claude.0000b0b0', 'claude.0000c1ea', 'claude.0000ea51'], 'the new sessions have no mailbox');
  resumed.close();
  cleared.close();
  early.close();
});

test('a nickname is shown after the name, and mail reaches the session with or without it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  const claude = client('claude', dir);
  const codex = client('codex', dir);
  await claude.init();
  await codex.init();
  const meta = { threadId: '019f0000-0000-7000-8000-00000000aaaa' };
  const say = async (c, tool, args, m) => (await c.call(tool, args, m)).content[0].text;

  assert.match(await say(codex, 'mail_rename', { nickname: 'builder-3' }, meta), /^you are now codex\.aaaa\.builder-3\. Mail to codex\.aaaa reaches you too/);
  assert.match(await say(claude, 'mail_peers'), /^codex\.aaaa\.builder-3 - online/m);
  assert.match(await say(codex, 'mail_peers', {}, meta), /^codex\.aaaa\.builder-3 \(you\)/m);

  // The name as mail_peers shows it and the name without the nickname both reach the session.
  assert.match(await say(claude, 'mail_send', { to: 'codex.aaaa.builder-3', body: 'by nickname' }), /^sent \S+ to codex\.aaaa\.builder-3$/);
  await say(claude, 'mail_send', { to: 'codex.aaaa', body: 'by plain name' });
  const both = await say(codex, 'mail_check', {}, meta);
  assert.match(both, /by nickname/);
  assert.match(both, /by plain name/);
  assert.ok(!fs.existsSync(path.join(dir, 'codex.aaaa.builder-3')), 'a nicknamed name never gets a folder of its own');

  // The reader sees who wrote, nickname included. The stored sender is the folder name, so a reply still arrives
  // after the sender changes its nickname.
  await say(codex, 'mail_send', { to: 'claude', body: 'from the builder' }, meta);
  assert.match(await say(claude, 'mail_check'), /from codex\.aaaa\.builder-3 \(reply to codex\.aaaa\) at/);
  const [stored] = fs.readdirSync(path.join(dir, 'claude', 'read')).map((f) => JSON.parse(fs.readFileSync(path.join(dir, 'claude', 'read', f), 'utf8')));
  assert.deepStrictEqual([stored.from, stored.nick], ['codex.aaaa', 'builder-3']);

  // A rename changes only the label. The old nickname stops working, so a typo or a stale name fails out loud.
  await say(codex, 'mail_rename', { nickname: 'reader' }, meta);
  assert.match(await say(claude, 'mail_send', { to: 'codex.aaaa.builder-3', body: 'stale' }), /not online/);
  assert.match(await say(claude, 'mail_send', { to: 'codex.aaaa.reader', body: 'current' }), /^sent/);
  assert.match(await say(claude, 'mail_send', { to: stored.from, body: 'reply' }), /^sent/);

  // A nickname is one segment, and a call without one changes nothing. It can't spell a name another mailbox has.
  assert.match(await say(codex, 'mail_rename', { nickname: 'a.b' }, meta), /^error: a nickname is 1 to 32 letters/);
  assert.match(await say(codex, 'mail_rename', {}, meta), /^error: nickname is required/);
  fs.mkdirSync(path.join(dir, 'codex.aaaa.taken', 'inbox'), { recursive: true });
  assert.match(await say(codex, 'mail_rename', { nickname: 'taken' }, meta), /^error: "codex\.aaaa\.taken" is another agent's name/);
  assert.match(await say(codex, 'mail_peers', {}, meta), /^codex\.aaaa\.reader \(you\)/m);
  // A mailbox that takes that very name later wins it. The nickname is no longer shown, and mail to the name is its own.
  fs.mkdirSync(path.join(dir, 'codex.aaaa.reader', 'inbox'), { recursive: true });
  assert.match(await say(codex, 'mail_peers', {}, meta), /^codex\.aaaa \(you\)/m);
  fs.rmSync(path.join(dir, 'codex.aaaa.reader'), { recursive: true });
  // The plain claude mailbox takes no nickname, since claude plus lead would spell the session claude.lead.
  assert.match(await say(claude, 'mail_rename', { nickname: 'lead' }), /^error: "claude" is not a name of this session's own/);

  assert.match(await say(codex, 'mail_rename', { nickname: '' }, meta), /^you are codex\.aaaa, with no nickname/);
  assert.match(await say(codex, 'mail_peers', {}, meta), /^codex\.aaaa \(you\)/m);

  claude.close();
  codex.close();
});

test('a Codex thread keeps its longer name when the shorter one it collided with is deleted', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  const codex = client('codex', dir);
  await codex.init();
  const peers = async (threadId) => (await codex.call('mail_peers', {}, { threadId })).content[0].text;
  assert.match(await peers('aaaa1111-0000-beef'), /^codex\.beef \(you\)/m);
  assert.match(await peers('bbbb2222-1111-beef'), /^codex\.111-beef \(you\)/m);
  fs.rmSync(path.join(dir, 'codex.beef'), { recursive: true }); // the push daemon's cleanup removed it
  assert.match(await peers('bbbb2222-1111-beef'), /^codex\.111-beef \(you\)/m);
  codex.close();
});

test('mail_peers and mail_send ignore a missing daemon marker and report a stale or dead-pid marker', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  const claude = client('claude', dir);
  const codex = client('codex', dir);
  await claude.init();
  await codex.init();
  await codex.call('mail_peers');
  fs.mkdirSync(path.join(dir, 'claude-gpu', 'inbox'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'claude-gpu', 'remote'), '');

  // Missing .pushd.alive makes no claim, so pre-heartbeat daemons or daemonless setups are not nagged.
  const baseline = (await claude.call('mail_peers')).content[0].text;
  assert.match(baseline, /^claude \(you\) - online,/m);
  assert.doesNotMatch(baseline, /push daemon is not running|Live push can't reach this session/);
  assert.match((await claude.call('mail_send', { to: 'codex', body: 'baseline' })).content[0].text, /^sent \S+ to codex$/);
  assert.match((await codex.call('mail_check')).content[0].text, /baseline/);

  // Stale heartbeat (older than 60s) with a live PID counts as down.
  const aliveFile = path.join(dir, '.pushd.alive');
  fs.writeFileSync(aliveFile, String(process.pid));
  const old = new Date(Date.now() - 120 * 1000);
  fs.utimesSync(aliveFile, old, old);
  const peers = (await claude.call('mail_peers')).content[0].text;
  assert.match(peers, /^claude \(you\) - online, no live push: the push daemon is not running/m);
  assert.match(peers, /^codex - online, no live push: the push daemon is not running/m);
  assert.match(peers, /^claude-gpu - online,/m);
  assert.match(peers, /Live push can't reach this session, since the push daemon is not running\. Read your mail with mail_check until it can\.$/);

  const sent = (await claude.call('mail_send', { to: 'codex', body: 'hi' })).content[0].text;
  assert.match(sent, /^sent \S+ to codex, but the push daemon is not running, so it sees the message only when it calls mail_check\n\nLive push can't reach this session, since the push daemon is not running\. Read your mail with mail_check until it can\.$/);
  assert.doesNotMatch(sent, /starts its next turn/);
  assert.match((await codex.call('mail_check')).content[0].text, /hi/);

  const remoteSent = (await claude.call('mail_send', { to: 'claude-gpu', body: 'remote hi' })).content[0].text;
  assert.match(remoteSent, /^sent \S+ to claude-gpu\n\nLive push can't reach this session, since the push daemon is not running/);

  assert.match((await claude.call('mail_send', { to: 'nobody', body: 'x' })).content[0].text, /"nobody" is not online/);
  const exited = new Promise((r) => codex.proc.once('exit', r));
  codex.close();
  await exited;
  assert.match((await claude.call('mail_send', { to: 'codex', body: 'late' })).content[0].text, /"codex" is not online/);
  assert.match((await claude.call('mail_peers')).content[0].text, /^codex - offline/m);

  // Fresh heartbeat with a dead PID also counts as down immediately.
  fs.writeFileSync(aliveFile, String(2 ** 22 + 1));
  assert.match((await claude.call('mail_peers')).content[0].text, /^claude \(you\) - online, no live push: the push daemon is not running/m);
  claude.close();
});

test('a Claude session without a live push socket is marked in mail_peers and warned on mail_send', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  const cfg = path.join(dir, 'cfg');
  fs.mkdirSync(path.join(cfg, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(cfg, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: 'aaaa1111-11112222', name: 'nosock' }));
  const sock = path.join(dir, 'healthy.sock');
  fs.writeFileSync(sock, '');
  fs.writeFileSync(path.join(cfg, 'sessions', '2.json'), JSON.stringify({ pid: process.pid, sessionId: 'bbbb2222-33334444', name: 'healthy', messagingSocketPath: sock }));
  onRecord(dir, 'claude', 'bbbb2222-33334444');

  const claude = client('claude', dir, cfg);
  const codex = client('codex', dir, cfg);
  await claude.init();
  await codex.init();

  const peers = (await claude.call('mail_peers')).content[0].text;
  assert.match(peers, /^claude\.11112222 \(you\) - online, no live push: it has no live push socket, "nosock"/m);
  assert.match(peers, /^claude\.33334444 - online, "healthy"/m);
  assert.match(peers, /Live push can't reach this session, since it has no live push socket\. Read your mail with mail_check until it can\.$/);

  const toNoSock = (await codex.call('mail_send', { to: 'claude.11112222', body: 'to nosock' })).content[0].text;
  assert.match(toNoSock, /^sent \S+ to claude\.11112222, but it has no live push socket, so it sees the message only when it calls mail_check$/);
  assert.match((await claude.call('mail_check')).content[0].text, /to nosock/);

  const fromNoSock = (await claude.call('mail_send', { to: 'claude.33334444', body: 'ping' })).content[0].text;
  assert.match(fromNoSock, /^sent \S+ to claude\.33334444\n\nLive push can't reach this session, since it has no live push socket\. Read your mail with mail_check until it can\.$/);

  claude.close();
  codex.close();
});

test('a waiting mail_check stays on the claude mailbox it started on across /clear', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  const cfg = path.join(dir, 'cfg');
  const reg = path.join(cfg, 'sessions', `${process.pid}.json`);
  fs.mkdirSync(path.dirname(reg), { recursive: true });
  fs.writeFileSync(reg, JSON.stringify({ pid: process.pid, sessionId: 'aaaa1111-11111111', name: 'first' }));
  const claude = client('claude', dir, cfg);
  await claude.init();
  const wait = claude.call('mail_check', { wait_seconds: 1 });
  await new Promise((r) => setTimeout(r, 150));
  fs.writeFileSync(reg, JSON.stringify({ pid: process.pid, sessionId: 'bbbb2222-22222222', name: 'second' }));
  assert.match((await claude.call('mail_peers')).content[0].text, /^claude\.22222222 \(you\)/m);
  fs.writeFileSync(path.join(dir, 'claude.22222222', 'inbox', '1-new.json'), JSON.stringify({ id: '1-new', from: 'codex', to: 'claude.22222222', body: 'for second' }));
  assert.strictEqual((await wait).content[0].text, 'no new messages');
  assert.strictEqual(fs.readdirSync(path.join(dir, 'claude.22222222', 'inbox')).length, 1);
  claude.close();
});

test('a registered agy session with daemon down omits the unregistered next-turn tail', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  const sessions = path.join(dir, 'gemini', 'sessions');
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(path.join(sessions, `${process.pid}.json`), JSON.stringify({ pid: process.pid, conversationId: 'conv-0000-b48c', lsAddress: '127.0.0.1:1', csrfToken: 'tok-1' }));
  const gemini = client('gemini', dir);
  const claude = client('claude', dir);
  await gemini.init();
  await claude.init();
  await gemini.call('mail_peers');
  fs.writeFileSync(path.join(dir, '.pushd.alive'), String(2 ** 22 + 1));
  const sent = (await claude.call('mail_send', { to: 'gemini.b48c', body: 'hi' })).content[0].text;
  assert.match(sent, /^sent \S+ to gemini\.b48c, but the push daemon is not running, so it sees the message only when it calls mail_check\n\nLive push can't reach this session/);
  assert.doesNotMatch(sent, /starts its next turn/);
  gemini.close();
  claude.close();
});

test('a Codex sender to a non-Codex peer does not wait on loadedThreads', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  const daemonDir = path.join(dir, 'daemon');
  fs.mkdirSync(daemonDir);
  const queries = [];
  // Stalled daemon: answers initialize, never answers thread/loaded/list.
  const daemon = fakeDaemon(path.join(daemonDir, 'd.sock'), (m, c) => {
    if (m.method === 'initialize') return daemonReply(c, { id: m.id, result: {} });
    queries.push(m.method);
  });
  const env = { CODEX_DAEMON_DIR: daemonDir };
  const codex = client('codex', dir, dir, env);
  const noDaemon = client('codex', dir, dir, env, [launcher(dir, 'codex'), '--no-daemon']);
  const claude = client('claude', dir, dir, env);
  t.after(() => { codex.close(); noDaemon.close(); claude.close(); daemon.close(); });
  await Promise.all([codex.init(), noDaemon.init(), claude.init()]);
  await claude.call('mail_check'); // registers it, without asking the Codex daemon as mail_peers would
  for (const [short, threadId] of [['codex.1111', '01a245d2-0000-70b1-a694-99a84b6d1111'], ['codex.2222', '01a245d2-0000-70b1-a694-99a84b6d2222']]) {
    fs.mkdirSync(path.join(dir, short), { recursive: true });
    fs.writeFileSync(path.join(dir, short, 'thread'), threadId);
    fs.writeFileSync(path.join(dir, short, 'cwd'), '/tmp');
  }
  const t0 = Date.now();
  const r1 = (await codex.call('mail_send', { to: 'claude', body: 'fast' }, { threadId: '01a245d2-0000-70b1-a694-99a84b6d1111' })).content[0].text;
  const r2 = (await noDaemon.call('mail_send', { to: 'claude', body: 'fast-nd' }, { threadId: '01a245d2-0000-70b1-a694-99a84b6d2222' })).content[0].text;
  assert.ok(Date.now() - t0 < 1500, 'did not stall waiting on the Codex daemon');
  assert.deepStrictEqual(queries, []);
  assert.match(r1, /^sent \S+ to claude$/);
  assert.match(r2, /^sent \S+ to claude\n\nLive push can't reach this session, since it runs with --no-daemon/);
});

test('a Codex sender ignores another process no-daemon marker in its own mailbox', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-intercom-'));
  const codex = client('codex', dir);
  const claude = client('claude', dir);
  t.after(() => { codex.close(); claude.close(); });
  await Promise.all([codex.init(), claude.init()]);
  await claude.call('mail_check');
  const tid = '01a245d2-0000-70b1-a694-99a84b6d1111';
  fs.mkdirSync(path.join(dir, 'codex.1111', 'pids'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'codex.1111', 'thread'), tid);
  fs.writeFileSync(path.join(dir, 'codex.1111', 'pids', String(process.pid)), 'no-daemon');
  const toClaude = (await codex.call('mail_send', { to: 'claude', body: 'hi' }, { threadId: tid })).content[0].text;
  assert.match(toClaude, /^sent \S+ to claude$/);
  const toSelf = (await codex.call('mail_send', { to: 'codex.1111', body: 'self' }, { threadId: tid })).content[0].text;
  assert.match(toSelf, /^sent \S+ to codex\.1111, but it runs with --no-daemon/);
  assert.doesNotMatch(toSelf, /Live push can't reach this session/);
});
