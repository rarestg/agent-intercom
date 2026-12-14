#!/usr/bin/env node
// agent-intercom push daemon: when a message lands in ~/.agent-mail/<name>/inbox, push it straight into the
// recipient's live session instead of waiting for it to poll mail_check.
//   claude[.<session-id>]     -> Claude Code peer socket (/tmp/cc-socks/<pid>.sock, same path SendMessage uses)
//   codex[.<thread-id-prefix>] -> codex app-server daemon, turn/start (or turn/steer if a turn is running)
//   gemini[.<conversation id start or end>] -> agy `agentapi send-message` (sessions self-register via agy-register.sh)
// No live session -> the file stays in the inbox and the agent reads it with mail_check as before.
// A message is claimed (renamed to <id>.json.pushing, which mail_check ignores) before it is pushed, so it is
// delivered once: either by the push or by mail_check, never both.
// Default session per agent: <mailbox>/routes.json, e.g. {"claude": "my-session"}; else most recently active.
// Apart from Claude Code's inbox socket, these are undocumented CLI internals, so an update can break a route; failures fall back to the inbox.
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { session, loadedThreads, interactive, ownServerMailbox } = require('./codex-ws.js');

const ROOT = process.env.AGENT_MAIL_DIR || path.join(os.homedir(), '.agent-mail');
const CLAUDE_SESSIONS = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'sessions');
const PUSHD_ALIVE = path.join(ROOT, '.pushd.alive');
const PUSHD_TTL_MS = 60000;
const DAEMON_NAME = /^(claude|codex|gemini)(\.|$)/;
const AGY = process.env.AGY_BIN || 'agy';
const log = (...a) => console.log(new Date().toISOString(), ...a);
// EPERM means another user's process now has the pid: this user's server is gone.
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
function pushdAlive() {
  try {
    if (Date.now() - fs.statSync(PUSHD_ALIVE).mtimeMs > PUSHD_TTL_MS) return false;
    const pid = Number(fs.readFileSync(PUSHD_ALIVE, 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 && alive(pid);
  } catch (e) { return e.code === 'ENOENT'; }
}
const cleanName = (s) => s.replace(/[^\w-]+/g, '-');
const readPids = (d) => { try { return fs.readdirSync(path.join(d, 'pids')); } catch { return []; } };
// Online means a session's server is running for the mailbox: each server leaves its pid in <mailbox>/pids while
// it runs. codex.<thread> and gemini.<conversation> are served by the codex or gemini server, so check that too.
const running = (name) => readPids(path.join(ROOT, name)).some((p) => alive(Number(p)));
const routes = () => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'routes.json'), 'utf8')); } catch { return {}; } };
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };

function pick(list, want, match) {
  list.sort((a, b) => b.t - a.t); // most recently active first, also among several matches
  return want ? list.find((s) => match(s, want)) : list[0];
}

// A session's nickname, set with mail_rename, is one line in <mailbox>/nick. It is a label shown after the name, as in
// gemini.b28d.builder-3. The folder keeps its name and stays the address, so nothing moves when a nickname changes.
// Only a session's own mailbox has one, a name with a dot, since a plain name plus a nickname could spell a session's
// name, as claude plus lead spells claude.lead. A nickname that spells another mailbox's name is ignored, as that
// name wins.
const NICK = /^[\w-]{1,32}$/;
function nick(name) {
  if (!name.includes('.')) return null;
  try {
    const n = fs.readFileSync(path.join(ROOT, name, 'nick'), 'utf8').trim();
    return NICK.test(n) && !fs.existsSync(path.join(ROOT, `${name}.${n}`)) ? n : null;
  } catch { return null; }
}
// The mailbox folder for a name someone typed, which may end in the session's current nickname, as mail_peers and
// list show it. An exact folder name wins.
function folder(name) {
  const i = name.lastIndexOf('.');
  return i > 0 && !fs.existsSync(path.join(ROOT, name)) && nick(name.slice(0, i)) === name.slice(i + 1) ? name.slice(0, i) : name;
}

// The header shows the sender's nickname. The reply goes to its folder name, which a later rename doesn't change.
function render(m) {
  return `[agent-intercom] message ${m.id} from ${m.from}${m.nick ? `.${m.nick}` : ''}${m.reply_to ? ` (re ${m.reply_to})` : ''}:\n${m.body}\n\n` +
    `(This came from another AI agent through agent-intercom. Reply with the mail_send tool: to "${m.from}", reply_to "${m.id}".)`;
}

// A session is on intercom once it makes a mail call of its own. That is kept as a file named by its make and its
// session, thread or conversation id, apart from the mailbox, so a session that comes back after its mailbox was
// deleted gets one again without being told to register twice. Nothing lists, names, nudges or pushes into a session
// that is not on record. A mailbox its server made before there was a record counts too, until it is deleted.
const REGISTERED = path.join(ROOT, '.registered');
const registered = (base, id) => typeof id === 'string' && /^[\w-]+$/.test(id) && fs.existsSync(path.join(REGISTERED, `${base}.${id}`));

// ---- Claude Code: peer messaging socket ----
const claudeBox = (id) => (typeof id === 'string' && /[0-9a-f]{8}$/i.test(id) ? `claude.${id.slice(-8)}` : null);

function claudeSessions(socketOnly = true) {
  let files = [];
  try { files = fs.readdirSync(CLAUDE_SESSIONS); } catch { return []; }
  return files.filter((f) => /^\d+\.json$/.test(f)).map((f) => readJson(path.join(CLAUDE_SESSIONS, f)))
    .filter((r) => r && alive(r.pid) && (!socketOnly || (r.messagingSocketPath && fs.existsSync(r.messagingSocketPath))))
    .map((r) => ({ ...r, t: r.statusUpdatedAt || r.updatedAt || 0 }))
    .sort((a, b) => b.t - a.t);
}

// The live Claude Code sessions on intercom that push can reach (or all of them when socketOnly is false), by mailbox
// name.
function liveClaude(socketOnly = true) {
  const out = new Map();
  for (const r of claudeSessions(socketOnly)) {
    const name = claudeBox(r.sessionId);
    if (!name || !(registered('claude', r.sessionId) || fs.existsSync(path.join(ROOT, name, 'alive')))) continue;
    out.set(name, [...(out.get(name) || []), r]);
  }
  return out;
}

// The socket never acknowledges a message, so the best available check is that the session kept the
// connection open after reading both lines; one that drops or errors instead counts as a failed push.
function claudePush(sess, m) {
  const hash = crypto.createHash('sha256').update(path.resolve(sess.messagingSocketPath)).digest('hex');
  const key = readJson(path.join(CLAUDE_SESSIONS, `${sess.pid}.${hash}.key`));
  if (!key?.peerToken) throw new Error(`no peer key for claude pid ${sess.pid}`);
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      c.destroy();
      err ? reject(err) : resolve(`claude session ${sess.name || sess.sessionId} (pid ${sess.pid})`);
    };
    const c = net.createConnection({ path: sess.messagingSocketPath }, () => {
      c.write(JSON.stringify({ type: 'auth', token: key.peerToken }) + '\n');
      c.write(JSON.stringify({ type: 'user', message: { role: 'user', content: render(m) }, from: `agent-intercom:${m.from}` }) + '\n',
        () => { setTimeout(() => { c.end(); finish(); }, 300); });
    });
    const timer = setTimeout(() => finish(new Error('claude socket timeout')), 5000);
    c.on('error', finish);
    c.on('close', () => finish(new Error('claude session closed the connection before accepting the message')));
  });
}

// ---- Codex: app-server daemon ----
// Id of the thread's running turn, or null. Newer daemons page turns with thread/turns/list, older ones return
// them from thread/read includeTurns, and both fail with "list_turns is not supported yet" for some threads.
async function codexActiveTurn(s, threadId) {
  const r = await s.call('thread/turns/list', { threadId, limit: 1 }); // newest first
  const turns = r.result?.data || (await s.call('thread/read', { threadId, includeTurns: true })).result?.thread?.turns;
  return (turns || []).find((x) => x.status === 'inProgress')?.id || null;
}

// Returns a target with push()/close(), or why there is none.
async function codexTarget(want, on) {
  let s;
  try { s = await session(); } catch { return 'no Codex app-server daemon is running'; } // nobody to push to
  try {
    const loaded = (await s.call('thread/loaded/list', {})).result?.data || [];
    const threads = [];
    for (const id of loaded) {
      // Metadata only: includeTurns fails on some threads and hydrates the whole history on the rest.
      const r = await s.call('thread/read', { threadId: id });
      if (r.error) { log(`codex thread/read ${id} failed: ${r.error.message}`); continue; }
      const t = r.result?.thread;
      if (interactive(t) && on(t.id)) threads.push({ ...t, t: t.updatedAt || 0 });
    }
    const th = pick(threads, want, (t, w) => t.id.startsWith(w) || t.id.endsWith(w)); // codex.<id start> or codex.<id end>
    // A thread whose session runs its own server (--no-daemon, which Orca's codex wrapper adds, or a desktop app) isn't
    // on the daemon.
    if (!th) { s.close(); return `Codex thread ${want || '(any)'} is not loaded in the app-server daemon: its session is closed or runs its own app-server`; }
    return {
      close: s.close,
      async push(m) {
        const input = [{ type: 'text', text: render(m) }];
        // Old daemons have no thread.status, so look for a running turn unless the thread is known to be idle.
        const turnId = th.status?.type === 'idle' ? null : await codexActiveTurn(s, th.id);
        if (turnId) {
          const r = await s.call('turn/steer', { threadId: th.id, expectedTurnId: turnId, input });
          if (!r.error) return `codex thread ${th.id} (steered running turn)`;
          log(`codex turn/steer ${th.id} failed, trying turn/start: ${r.error.message}`); // e.g. the turn just ended
        }
        // Codex 0.171 also steers through turn/start when a turn is running, which covers threads whose turns
        // can't be listed.
        const r = await s.call('turn/start', { threadId: th.id, input });
        if (r.error) throw new Error(`codex turn/start: ${r.error.message}`);
        return `codex thread ${th.id} (${th.status?.type === 'active' ? 'turn/start on a busy thread' : 'new turn'})`;
      },
    };
  } catch (e) { s.close(); throw e; }
}

// ---- Antigravity (agy): agentapi send-message ----
// Every live agy session the hook recorded, with or without a token.
function agySessions() {
  const d = path.join(ROOT, 'gemini', 'sessions');
  let files = [];
  try { files = fs.readdirSync(d); } catch { return []; }
  return files.filter((f) => f.endsWith('.json')).map((f) => {
    const r = readJson(path.join(d, f));
    if (r && !alive(r.pid)) { try { fs.unlinkSync(path.join(d, f)); } catch {} return null; }
    return r?.conversationId && { ...r, t: r.updatedAt || 0 };
  }).filter(Boolean);
}

function agyPush(sess, m) {
  return new Promise((resolve, reject) => {
    execFile(AGY, ['agentapi', 'send-message', sess.conversationId, render(m)], {
      env: { ...process.env, ANTIGRAVITY_LS_ADDRESS: sess.lsAddress, ANTIGRAVITY_CSRF_TOKEN: sess.csrfToken },
      timeout: 20000,
    }, (err, out) => {
      if (err) return reject(err);
      let res;
      try { res = JSON.parse(out); } catch { return reject(new Error(`agentapi: unexpected output: ${out.trim().slice(0, 200)}`)); }
      if (res.error) return reject(new Error(`agentapi: ${res.error}`));
      resolve(`agy conversation ${sess.conversationId} (pid ${sess.pid})`);
    });
  });
}

// Returns a target with push(), or a string saying why the mailbox has no live session.
// own: the mailbox is one Codex or agy session's own and want is that session's full id, so no other session is a
// candidate. Any other route, a plain name, a pin, a title or a prefix, picks only among sessions on record.
async function target(kind, want, byId = false, own = false) {
  const on = (id) => (own ? id === want : registered(kind, id));
  if (kind === 'claude') {
    // claude.<8 hex> goes to the session with that id, if it is on intercom. Bare claude, routes.json pins and other
    // names match the title of a session on record.
    const s = byId ? liveClaude().get(want)?.[0]
      : pick(claudeSessions().filter((x) => on(x.sessionId)), want, (x, w) => x.name === w || (typeof x.name === 'string' && cleanName(x.name) === w));
    return s ? { push: (m) => claudePush(s, m) } : `no live Claude session named ${want || '(any)'}`;
  }
  if (kind === 'codex') return codexTarget(want, on);
  if (kind === 'gemini') {
    const match = (x, w) => x.conversationId.startsWith(w) || x.conversationId.endsWith(w);
    const all = agySessions().filter((x) => on(x.conversationId));
    const s = pick(all.filter((x) => x.csrfToken), want, match);
    if (s) return { push: (m) => agyPush(s, m) };
    // A session the hook recorded but that never ran the registration has no token, so it can't take a push yet.
    const bare = pick(all, want, match);
    if (!bare) return `no live agy process is on conversation ${want || '(any)'}`;
    return `agy conversation ${bare.conversationId} (pid ${bare.pid}) has no push token: ` +
      (bare.registerError ? `its registration was rejected: ${bare.registerError}` : 'agy-register.sh has not run in it');
  }
  return `no push for ${kind} mailboxes`;
}

// Push one inbox file. Returns false when the mailbox has no live session. Throws on a failed push, after putting
// the file back in the inbox.
async function deliver(name, file) {
  const [kind, ...rest] = name.split('.');
  // A per-session mailbox names its session's full thread or conversation id, so a short suffix never picks the wrong one.
  let thread = null;
  try { thread = fs.readFileSync(path.join(ROOT, name, 'thread'), 'utf8'); } catch {}
  const byId = kind === 'claude' && /^claude\.[0-9a-f]{8}$/i.test(name);
  const want = byId ? name : thread || rest.join('.') || routes()[name] || routes()[kind];
  const m = readJson(file);
  if (!m) return;
  const t = await target(kind, want, byId, !!thread);
  if (typeof t === 'string') {
    const own = kind === 'codex' && ownServerMailbox(path.join(ROOT, name));
    const why = own ? `Codex thread ${want} runs ${own === 'no-daemon' ? 'with --no-daemon' : 'in a desktop app or editor'}, so it is not on the app-server daemon` : t;
    if (!waiting.has(file)) log(`${m.id} -> ${name}: no live session (${why}), left in inbox`);
    waiting.add(file); // log once; the sweep keeps retrying quietly until a session opens
    return false;
  }
  waiting.delete(file);
  const claimed = `${file}.pushing`;
  try {
    try { fs.renameSync(file, claimed); } catch { return; } // mail_check took it first
    let where;
    try { where = await t.push(m); } catch (e) { try { fs.renameSync(claimed, file); } catch {} throw e; }
    const read = path.join(ROOT, name, 'read');
    fs.mkdirSync(read, { recursive: true });
    fs.renameSync(claimed, path.join(read, path.basename(file)));
    log(`${m.id} ${m.from} -> ${name}: pushed into ${where}`);
  } finally { t.close?.(); }
}

const RETRY_MS = Number(process.env.AGENT_MAIL_RETRY_MS) || 30000;
const busy = new Set();
const again = new Set();
const backoff = new Map(); // file -> time before which a failed push is not retried
const waiting = new Set(); // files already logged as having no live session
async function scan(name) {
  if (busy.has(name)) { again.add(name); return; }
  busy.add(name);
  try {
    do {
      again.delete(name);
      const inbox = path.join(ROOT, name, 'inbox');
      let files = [];
      try { files = fs.readdirSync(inbox).filter((f) => f.endsWith('.json')).sort(); } catch {}
      for (const f of files) {
        const file = path.join(inbox, f);
        if ((backoff.get(file) || 0) > Date.now()) continue;
        try {
          const live = await deliver(name, file);
          backoff.delete(file);
          if (live === false) break; // no session for this mailbox: the rest would only repeat the lookup
        } catch (e) {
          log(`${f} -> ${name}: push failed, retry in ${RETRY_MS / 1000}s: ${e.message}`);
          backoff.set(file, Date.now() + RETRY_MS);
          setTimeout(() => scan(name), RETRY_MS + 50).unref?.();
        }
      }
    } while (again.has(name));
  } finally { busy.delete(name); }
}

// A crash mid-push leaves <id>.json.pushing behind; put those back so they are delivered once.
function recoverClaims(name) {
  const inbox = path.join(ROOT, name, 'inbox');
  let files = [];
  try { files = fs.readdirSync(inbox).filter((f) => f.endsWith('.json.pushing')); } catch {}
  for (const f of files) try { fs.renameSync(path.join(inbox, f), path.join(inbox, f.slice(0, -'.pushing'.length))); } catch {}
}

// Every mailbox with what list, clean and prune need to know. Live: a running server holds it, or a live Claude session
// has its name, or, for a Codex thread, the daemon has the thread loaded, server or not, the same rule as mail_send.
// Last active: when its inbox or pid files last changed. A server touches its pid file on every call.
async function mailboxes() {
  const loaded = await loadedThreads();
  const claude = liveClaude();
  const out = [];
  for (const n of fs.readdirSync(ROOT)) {
    const d = path.join(ROOT, n);
    if (!fs.existsSync(path.join(d, 'inbox'))) continue;
    try { // a mailbox can vanish mid-read, deleted by a rename or by clean
    const read = (f) => { try { return fs.readFileSync(path.join(d, f), 'utf8'); } catch { return null; } };
    const pids = readPids(d);
    const thread = read('thread');
    const served = pids.some((p) => alive(Number(p)));
    // A thread the daemon has after all takes push, so only one it doesn't have counts as on its own server.
    const ownServer = (n.startsWith('codex.') && !(thread && loaded?.has(thread)) && ownServerMailbox(d)) || null;
    const files = ['inbox', 'pids', ...pids.map((p) => path.join('pids', p))];
    out.push({
      name: n,
      nick: nick(n),
      dir: d,
      // Made for one session: a Claude session name, or a Codex or agy mailbox that holds its thread. A custom name
      // like codex.cafe has no thread file, so cleanup leaves it alone.
      perSession: /^claude\.[\w.-]+$/.test(n) || (/^(codex|gemini)\.[\w.-]+$/.test(n) && thread !== null),
      // A Codex thread whose daemon didn't answer can't be judged, so cleanup waits for an answer.
      known: !(n.startsWith('codex.') && thread && !loaded),
      remote: read('remote') !== null,
      // A Codex session on its own server isn't on the daemon but takes mail_send, so it is live and cleanup keeps it.
      live: (n.startsWith('codex.') && thread && loaded ? loaded.has(thread) : served || claude.has(n)) || !!ownServer,
      ownServer,
      noSocket: n.startsWith('claude.') && served && !claude.has(n),
      started: Number(read('alive')) || 0,
      lastActive: Math.max(...files.map((f) => { try { return fs.statSync(path.join(d, f)).mtimeMs; } catch { return 0; } })),
      thread,
      cwd: read('cwd') || claude.get(n)?.[0].cwd || null,
      sessions: claude.get(n)?.length || 0,
      status: claude.get(n)?.[0].status || null,
      unread: fs.readdirSync(path.join(d, 'inbox')).filter((f) => f.endsWith('.json')).length,
    });
    } catch {}
  }
  // A live Claude session that hasn't made a mail call has no mailbox yet, but push reaches it.
  for (const [n, [s, ...more]] of claude) {
    if (!out.some((m) => m.name === n)) out.push({ name: n, nick: null, dir: null, perSession: true, remote: false, live: true, ownServer: null, noSocket: false, started: s.startedAt || 0, lastActive: 0, thread: null, known: true, cwd: s.cwd || null, sessions: more.length + 1, status: s.status || null, unread: 0 });
  }
  return out;
}

// Per-session mailboxes (claude.<id>, codex.<id>, gemini.<id>) pile up as sessions close. Delete one, mail and all,
// once it has been offline for a day by this daemon's hourly checks. The time a mailbox was first seen offline is kept
// in its offline file, so a restart of this daemon doesn't start the day over. Activity since then starts it over.
const PRUNE_AFTER_MS = 24 * 3600 * 1000;
async function prune(now = Date.now()) {
  for (const m of await mailboxes()) {
    if (!m.perSession || m.remote || !m.dir || !m.known) continue;
    const mark = path.join(m.dir, 'offline');
    if (m.live) { fs.rmSync(mark, { force: true }); continue; }
    let since = NaN;
    try { since = Number(fs.readFileSync(mark, 'utf8')); } catch {}
    if (!(since >= m.lastActive)) fs.writeFileSync(mark, String(since = Math.max(now, m.lastActive)));
    if (now - since < PRUNE_AFTER_MS) continue;
    fs.rmSync(m.dir, { recursive: true, force: true });
    log(`deleted mailbox ${m.name}: offline for a day`);
  }
}

function main() {
  fs.mkdirSync(ROOT, { recursive: true, mode: 0o700 });
  // A mailbox bridge.sh marked remote belongs to another machine: the bridge carries its mail there.
  const local = (n) => DAEMON_NAME.test(n) && !fs.existsSync(path.join(ROOT, n, 'remote'));
  for (const n of fs.readdirSync(ROOT)) if (local(n)) recoverClaims(n);
  let watcher;
  try {
    watcher = fs.watch(ROOT, { recursive: true }, (_ev, rel) => {
      if (!rel) return;
      const parts = rel.split(path.sep);
      if (parts[1] === 'inbox' && rel.endsWith('.json') && local(parts[0])) setTimeout(() => scan(parts[0]), 150);
      // An agy session just registered: flush gemini mail that was waiting for one.
      if (parts[0] === 'gemini' && parts[1] === 'sessions' && rel.endsWith('.json')) {
        setTimeout(() => { for (const n of fs.readdirSync(ROOT)) if (/^gemini(\.|$)/.test(n) && local(n)) scan(n); }, 150);
      }
    });
  } catch (e) {
    // Recursive fs.watch needs Node 20+ on Linux.
    console.error(`agent-intercom pushd: cannot watch ${ROOT} recursively (${e.code || e.message}); Node 20 or newer is required`);
    process.exit(1);
  }
  watcher.on('error', (e) => { console.error(`agent-intercom pushd: watch failed: ${e.message}`); process.exit(1); });
  // Mail that arrived while the daemon was down, then a slow sweep: it delivers mail that was waiting for a session
  // to open, and catches files the recursive watch can miss in a mailbox created a moment earlier.
  const sweep = () => {
    try {
      const tmp = `${PUSHD_ALIVE}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, String(process.pid));
      fs.renameSync(tmp, PUSHD_ALIVE);
    } catch (e) { log(`heartbeat refresh failed: ${e.message}`); }
    for (const f of [...backoff.keys(), ...waiting]) if (!fs.existsSync(f)) { backoff.delete(f); waiting.delete(f); }
    for (const n of fs.readdirSync(ROOT)) if (local(n)) scan(n);
  };
  sweep();
  setInterval(sweep, 15000);
  const cleanup = () => prune().catch((e) => log(`mailbox cleanup failed: ${e.message}`));
  cleanup();
  setInterval(cleanup, 3600 * 1000);
  log(`agent-intercom pushd watching ${ROOT}`);
}

if (require.main === module) main();

module.exports = { deliver, scan, render, main, recoverClaims, prune, mailboxes, pushdAlive, DAEMON_NAME, ROOT, CLAUDE_SESSIONS, REGISTERED, registered, cleanName, claudeBox, liveClaude, running, NICK, nick, folder };
