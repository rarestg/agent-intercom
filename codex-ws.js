// Minimal JSON-RPC client for the codex app-server daemon (WebSocket over a Unix socket in /tmp/codex-daemon-<uid>).
const net = require('net');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Client frames must be masked (RFC 6455 5.3).
function frame(op, payload) {
  const p = Buffer.from(payload);
  let h;
  if (p.length < 126) h = Buffer.from([0x80 | op, 0x80 | p.length]);
  else if (p.length < 65536) { h = Buffer.alloc(4); h[0] = 0x80 | op; h[1] = 0x80 | 126; h.writeUInt16BE(p.length, 2); }
  else { h = Buffer.alloc(10); h[0] = 0x80 | op; h[1] = 0x80 | 127; h.writeBigUInt64BE(BigInt(p.length), 2); }
  const m = crypto.randomBytes(4);
  for (let i = 0; i < p.length; i++) p[i] ^= m[i & 3];
  return Buffer.concat([h, m, p]);
}

function connect(sock, timeoutMs = 15000) {
  return new Promise((res, rej) => {
    const c = net.createConnection(sock);
    let buf = Buffer.alloc(0), open = false, parts = null, closed = false;
    const handlers = [], closers = [];
    // A socket that accepts but never answers the upgrade would otherwise hang the caller forever.
    const timer = setTimeout(() => shut(new Error('codex daemon WebSocket handshake timed out')), timeoutMs);
    const shut = (err) => {
      clearTimeout(timer);
      if (closed) return;
      closed = true;
      if (!open) rej(err);
      for (const f of closers) f(err);
      c.destroy();
    };
    const api = {
      send: (o) => { if (!closed) c.write(frame(1, JSON.stringify(o))); },
      on: (f) => handlers.push(f),
      onClose: (f) => closers.push(f),
      // Say goodbye, then drop the socket rather than wait on a daemon that may never close its end.
      close: () => { if (!closed) { c.end(frame(8, '')); shut(new Error('codex connection closed')); } },
    };
    c.on('connect', () => c.write(`GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`));
    c.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (!open) {
        const i = buf.indexOf('\r\n\r\n');
        if (i < 0) return;
        if (!/^HTTP\/1\.1 101/.test(buf.slice(0, i).toString())) return shut(new Error('codex daemon refused the WebSocket upgrade'));
        open = true;
        clearTimeout(timer);
        buf = buf.slice(i + 4);
        res(api);
      }
      for (;;) {
        if (buf.length < 2) return;
        let len = buf[1] & 127, off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
        else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
        if (buf[1] & 0x80) off += 4; // servers should not mask, but tolerate it
        if (buf.length < off + len) return;
        const fin = buf[0] & 0x80, op = buf[0] & 15;
        let pl = buf.slice(off, off + len);
        if (buf[1] & 0x80) { const m = buf.slice(off - 4, off); pl = Buffer.from(pl); for (let i = 0; i < pl.length; i++) pl[i] ^= m[i & 3]; }
        buf = buf.slice(off + len);
        if (op === 9) { c.write(frame(10, pl)); continue; } // ping -> pong
        if (op === 8) return shut(new Error('codex daemon closed the connection'));
        if (op === 1) parts = [pl];
        else if (op === 0 && parts) parts.push(pl);
        else continue;
        if (!fin) continue; // wait for the rest of a fragmented message
        const text = Buffer.concat(parts).toString();
        parts = null;
        let msg;
        try { msg = JSON.parse(text); } catch { continue; }
        for (const f of handlers) f(msg);
      }
    });
    c.on('error', shut);
    c.on('close', () => shut(new Error('codex daemon connection closed')));
  });
}

// Candidate sockets, most likely first. The app-server's socket has a <name>.lock next to it. Other sockets in the
// directory can belong to helpers (Codex 0.171 runs `app-server daemon pid-update-loop`) that close every connection.
function daemonSocks() {
  const d = process.env.CODEX_DAEMON_DIR || path.join('/tmp', `codex-daemon-${process.getuid()}`);
  const names = fs.readdirSync(d);
  const socks = names.filter((x) => !x.endsWith('.lock'));
  if (!socks.length) throw new Error(`no codex app-server daemon socket in ${d}`);
  const locked = (x) => (names.includes(`${x}.lock`) ? 1 : 0);
  return socks.sort((a, b) => locked(b) - locked(a)).map((x) => path.join(d, x));
}

// One JSON-RPC session. Every call settles: with the reply, on a timeout, or when the connection drops.
// Without an explicit sock, each candidate socket is tried until one completes initialize.
async function session({ sock, timeoutMs = 15000 } = {}) {
  if (!sock) {
    let err;
    for (const s of daemonSocks()) {
      try { return await session({ sock: s, timeoutMs }); } catch (e) { err = e; }
    }
    throw err;
  }
  const ws = await connect(sock, timeoutMs);
  let id = 0;
  const pend = new Map();
  let dead = null;
  // Only responses settle a call: a request from the daemon can carry an id that collides with ours.
  ws.on((m) => { if (m.method) return; const p = pend.get(m.id); if (p) { pend.delete(m.id); clearTimeout(p.timer); p.resolve(m); } });
  ws.onClose((err) => { dead = err; for (const p of pend.values()) { clearTimeout(p.timer); p.reject(err); } pend.clear(); });
  const call = (method, params) => new Promise((resolve, reject) => {
    if (dead) return reject(dead);
    const i = ++id;
    const timer = setTimeout(() => { pend.delete(i); reject(new Error(`codex ${method} timed out`)); }, timeoutMs);
    pend.set(i, { resolve, reject, timer });
    ws.send({ jsonrpc: '2.0', id: i, method, params });
  });
  try {
    await call('initialize', { clientInfo: { name: 'agent-intercom', version: '0' } });
  } catch (e) { ws.close(); throw e; }
  ws.send({ jsonrpc: '2.0', method: 'initialized' });
  return { call, close: () => ws.close() };
}

// The thread ids the daemons have loaded, i.e. open in a TUI or closed less than a minute or so ago. A socket nobody
// answers on, such as a dead daemon's or a helper's, has no threads. Null when the answer is unknown: no daemon
// answered, or one answered with an error.
async function loadedThreads(timeoutMs = 3000) {
  let socks;
  try { socks = daemonSocks(); } catch { return null; }
  const all = new Set();
  let answered = false;
  for (const sock of socks) {
    let s;
    try { s = await session({ sock, timeoutMs }); } catch { continue; }
    try {
      const data = (await s.call('thread/loaded/list', {})).result?.data;
      if (!Array.isArray(data)) return null;
      for (const id of data) all.add(id);
      answered = true;
    } catch { return null; } finally { s.close(); }
  }
  return answered ? all : null;
}

// Interactive sessions only: push never targets ephemeral threads or a session's background subagents.
const interactive = (t) => t && !t.ephemeral && !t.parentThreadId && !(t.source && typeof t.source === 'object' && t.source.subAgent);

// The interactive threads among the loaded ones, as a map from id to thread, read from the daemon that has them
// loaded. Null when unknown.
async function interactiveThreads(ids, timeoutMs = 3000) {
  const out = new Map();
  let socks;
  try { socks = daemonSocks(); } catch { return null; }
  for (const sock of socks) {
    let s;
    try { s = await session({ sock, timeoutMs }); } catch { continue; }
    try {
      const loaded = new Set((await s.call('thread/loaded/list', {})).result?.data || []);
      for (const id of ids) {
        if (!loaded.has(id)) continue;
        const t = (await s.call('thread/read', { threadId: id })).result?.thread;
        if (interactive(t)) out.set(id, t);
      }
    } catch { return null; } finally { s.close(); }
  }
  return out;
}

// A Codex that runs its own server isn't on the daemon, so push can't reach it: a TUI started with --no-daemon,
// which Orca's codex wrapper adds, or a stdio app-server such as the ChatGPT desktop app's. Such a server marks its pid
// file in the mailbox "no-daemon" or "own-server". Returns the marker of a live one, or null.
function ownServerMailbox(dir) {
  let pids = [];
  try { pids = fs.readdirSync(path.join(dir, 'pids')); } catch {}
  for (const p of pids) {
    if (!/^\d+$/.test(p)) continue; // a pid file being replaced
    try {
      process.kill(Number(p), 0);
      const m = fs.readFileSync(path.join(dir, 'pids', p), 'utf8');
      if (m === 'no-daemon' || m === 'own-server') return m;
    } catch {}
  }
  return null;
}

module.exports = { connect, daemonSocks, session, loadedThreads, interactive, interactiveThreads, ownServerMailbox };
