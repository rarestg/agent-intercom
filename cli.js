#!/usr/bin/env node
// agent-intercom CLI: install/uninstall the MCP server into Claude Code, Codex and Antigravity (agy),
// run or install the push daemon, watch an inbox.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = process.env.AGENT_MAIL_DIR || path.join(os.homedir(), '.agent-mail');
const CODEX_CONFIG = path.join(os.homedir(), '.codex', 'config.toml');
const AGY_HOOKS = path.join(os.homedir(), '.gemini', 'config', 'hooks.json');
const AGY_SETTINGS = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'settings.json');
// agy's terminal sandbox hides ~/.agent-mail. These rules let a sandboxed session read and run the registration
// script and nothing else. Older installs also opened the sessions folder for writing, which let any sandboxed
// command read every session's push token, so install and uninstall remove that rule.
const agyRules = (script) => [`read_file(${path.dirname(script)})`, `command(${script})`];
const AGY_OLD_RULE = `write_file(${path.join(ROOT, 'gemini', 'sessions')})`;
const HOOK_NAME = 'agent-intercom-register';
const PUSH_LABEL = 'dev.agent-intercom.pushd';
const LAUNCHD_PLIST = path.join(os.homedir(), 'Library', 'LaunchAgents', `${PUSH_LABEL}.plist`);
const SYSTEMD_UNIT = path.join(os.homedir(), '.config', 'systemd', 'user', 'agent-intercom-pushd.service');
const BEGIN = '# >>> agent-intercom (managed) >>>';
const END = '# <<< agent-intercom (managed) <<<';
const [cmd, ...rest] = process.argv.slice(2);
const flag = (f) => rest.includes(f);
// Takes `--f value` or `--f=value`. A flag given without a value is an error, not a silent default.
function opt(f, d) {
  const eq = rest.find((a) => a.startsWith(`${f}=`));
  if (eq === `${f}=`) { console.error(`${f} needs a value`); process.exit(1); }
  if (eq) return eq.slice(f.length + 1);
  const i = rest.indexOf(f);
  if (i < 0) return d;
  const v = rest[i + 1];
  if (!v || v.startsWith('--')) { console.error(`${f} needs a value`); process.exit(1); }
  return v;
}
const NAME = /^[\w-]+(\.[\w-]+)*$/; // the mailbox name rule server.js enforces

// Always this checkout: the agent-intercom package on npm is the original project, without per-session names.
function serverCommand() {
  return { command: 'node', args: [path.join(__dirname, 'server.js')] };
}

// The agent-intercom command, through npm link, so it follows this checkout. npm's global folder belongs to root
// with some Node installs, and then the link needs sudo, which install leaves to the user.
const CLI = fs.realpathSync(path.join(__dirname, 'cli.js'));
const real = (p) => { try { return fs.realpathSync(p); } catch { return null; } };
const onPath = () => real(spawnSync('which', ['agent-intercom'], { encoding: 'utf8' }).stdout?.trim() || '');
// npm's global copy, which npm link makes a link to this checkout, whether or not its bin folder is on PATH.
const linked = () => { const r = spawnSync('npm', ['root', '-g'], { encoding: 'utf8' }); return r.status === 0 && real(path.join(r.stdout.trim(), 'agent-intercom')) === path.dirname(CLI); };
const npmFailed = (what, r) => {
  const err = (r.stderr || '').split('\n').find((l) => /ERR!/.test(l)) || r.error?.message || 'unknown error';
  const sudo = /EACCES|EPERM/.test(r.stderr || '') ? `Run \`sudo ${what}\` in ${path.dirname(CLI)}, or use node ${CLI}` : `Use node ${CLI} instead`;
  console.log(`command: ${what} failed with ${err.trim()}\n  ${sudo}.`);
};
// The skills in skills/, such as team, copied where Claude Code and Codex look for user skills. A marker file says the
// folder is ours, so a skill of the same name the user wrote is never replaced or removed.
// Codex reads ~/.agents/skills, which may not exist yet on a fresh Codex install.
const SKILL_HOMES = [[path.join(os.homedir(), '.claude'), path.join(os.homedir(), '.claude', 'skills')], [path.join(os.homedir(), '.codex'), path.join(os.homedir(), '.agents', 'skills')]];
const SKILL_MARK = '.agent-intercom';
const ourSkills = () => fs.readdirSync(path.join(__dirname, 'skills'));
function installSkills() {
  for (const [cli, home] of SKILL_HOMES) {
    if (!fs.existsSync(cli)) continue;
    for (const name of ourSkills()) {
      const dest = path.join(home, name);
      if (fs.existsSync(dest) && !fs.existsSync(path.join(dest, SKILL_MARK))) { console.log(`skills: ${dest} is someone else's, left alone`); continue; }
      fs.cpSync(path.join(__dirname, 'skills', name), dest, { recursive: true });
      fs.writeFileSync(path.join(dest, SKILL_MARK), '');
      console.log(`skills: ${name} in ${home}`);
    }
  }
}
function uninstallSkills() {
  for (const [, home] of SKILL_HOMES) for (const name of ourSkills()) {
    const dest = path.join(home, name);
    if (fs.existsSync(path.join(dest, SKILL_MARK))) { fs.rmSync(dest, { recursive: true, force: true }); console.log(`skills: removed ${dest}`); }
  }
}

function linkCommand() {
  if (onPath() === CLI) return console.log('command: agent-intercom is ready');
  if (!has('npm')) return console.log(`command: npm not found, so use node ${CLI}`);
  // Never replace another agent-intercom, such as the original package installed globally.
  const root = spawnSync('npm', ['root', '-g'], { encoding: 'utf8' }).stdout?.trim();
  if (root && fs.existsSync(path.join(root, 'agent-intercom')) && !linked()) return console.log(`command: another agent-intercom is installed in ${root}, left alone, so use node ${CLI}`);
  const r = spawnSync('npm', ['link'], { cwd: path.dirname(CLI), encoding: 'utf8' });
  if (r.status !== 0) return npmFailed('npm link', r);
  console.log(onPath() === CLI ? 'command: added agent-intercom' : `command: linked, but another agent-intercom comes first on your PATH or npm's bin folder isn't on it, so use node ${CLI}`);
}
function unlinkCommand() {
  if (!has('npm') || !linked()) return;
  const r = spawnSync('npm', ['unlink', '-g', 'agent-intercom'], { encoding: 'utf8' });
  if (r.status !== 0) return npmFailed('npm unlink -g agent-intercom', r);
  console.log('command: removed agent-intercom');
}

const has = (bin) => spawnSync('which', [bin]).status === 0;
// A custom mailbox folder has to reach every server, or a CLI launched later uses ~/.agent-mail instead.
const mailEnv = process.env.AGENT_MAIL_DIR ? [`AGENT_MAIL_DIR=${process.env.AGENT_MAIL_DIR}`] : [];

function installClaude(name) {
  if (!has('claude')) return console.log('claude: CLI not found, skipped');
  const { command, args } = serverCommand();
  spawnSync('claude', ['mcp', 'remove', '-s', 'user', 'agent-intercom'], { stdio: 'ignore' });
  const r = spawnSync('claude', ['mcp', 'add', '-s', 'user', 'agent-intercom', '-e', `AGENT_NAME=${name}`, ...mailEnv.flatMap((v) => ['-e', v]), '--', command, ...args], { encoding: 'utf8' });
  console.log(r.status === 0 ? `claude: registered as "${name}" (user scope). Restart Claude Code.` : `claude: failed\n${r.stderr}`);
}

function stripBlock(text) {
  const re = new RegExp(`\\n?${BEGIN.replace(/[>()]/g, '\\$&')}[\\s\\S]*?${END.replace(/[<()]/g, '\\$&')}\\n?`);
  return text.replace(re, '\n');
}

function installCodex(name) {
  if (!fs.existsSync(path.dirname(CODEX_CONFIG))) return console.log('codex: ~/.codex not found, skipped');
  const { command, args } = serverCommand();
  const cur = fs.existsSync(CODEX_CONFIG) ? fs.readFileSync(CODEX_CONFIG, 'utf8') : '';
  if (/^\s*\[\s*mcp_servers\.agent-intercom\s*\]/m.test(stripBlock(cur))) {
    return console.log('codex: an unmanaged [mcp_servers.agent-intercom] block already exists, left alone');
  }
  if (cur) fs.copyFileSync(CODEX_CONFIG, `${CODEX_CONFIG}.bak-agentmail`);
  const block = [
    BEGIN,
    '[mcp_servers.agent-intercom]',
    `command = ${JSON.stringify(command)}`,
    `args = ${JSON.stringify(args)}`,
    'tool_timeout_sec = 330',
    '',
    '[mcp_servers.agent-intercom.env]',
    `AGENT_NAME = ${JSON.stringify(name)}`,
    ...mailEnv.map((v) => `AGENT_MAIL_DIR = ${JSON.stringify(v.slice('AGENT_MAIL_DIR='.length))}`),
    END,
    '',
  ].join('\n');
  fs.writeFileSync(CODEX_CONFIG, stripBlock(cur).replace(/\s*$/, '\n\n') + block);
  console.log(`codex: registered as "${name}" in ${CODEX_CONFIG}. Restart Codex.`);
}

function installGemini(name) {
  if (!has('agy')) return console.log('gemini: agy (Antigravity CLI) not found, skipped');
  const { command, args } = serverCommand();
  spawnSync('agy', ['mcp', 'remove', 'agent-intercom'], { stdio: 'ignore' });
  const r = spawnSync('agy', ['mcp', 'add', '-e', `AGENT_NAME=${name}`, ...mailEnv.flatMap((v) => ['-e', v]), 'agent-intercom', '--', command, ...args], { encoding: 'utf8' });
  if (r.status !== 0) return console.log(`gemini: failed\n${r.stderr}`);
  // The hook lets each live agy session register itself so the push daemon can reach it. It is copied into the
  // mailbox, where the sandbox rules below let a sandboxed session run it.
  const script = path.join(ROOT, 'bin', 'agy-register.sh');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'agy-register.sh'), script);
  fs.chmodSync(script, 0o755);
  const hooks = readHooks();
  if (fs.existsSync(AGY_HOOKS)) fs.copyFileSync(AGY_HOOKS, `${AGY_HOOKS}.bak`);
  const hook = [{ type: 'command', command: script, timeout: 10 }];
  hooks[HOOK_NAME] = { SessionStart: hook, PreInvocation: hook };
  fs.mkdirSync(path.dirname(AGY_HOOKS), { recursive: true });
  fs.writeFileSync(AGY_HOOKS, JSON.stringify(hooks, null, 2) + '\n');
  const settings = readJsonFile(AGY_SETTINGS);
  settings.permissions ||= {};
  const allow = settings.permissions.allow = (settings.permissions.allow || []).filter((r) => r !== AGY_OLD_RULE);
  for (const r of agyRules(script)) if (!allow.includes(r)) allow.push(r);
  if (fs.existsSync(AGY_SETTINGS)) fs.copyFileSync(AGY_SETTINGS, `${AGY_SETTINGS}.bak`);
  fs.mkdirSync(path.dirname(AGY_SETTINGS), { recursive: true });
  fs.writeFileSync(AGY_SETTINGS, JSON.stringify(settings, null, 2) + '\n');
  console.log(`gemini: registered as "${name}" in agy, session hook in ${AGY_HOOKS}. Restart agy.`);
}

// agy's hooks and settings files are the user's own: stop rather than overwrite one that doesn't parse.
function readJsonFile(file) {
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, 'utf8');
  if (!text.trim()) return {};
  try { return JSON.parse(text); } catch (e) {
    console.error(`gemini: ${file} is not valid JSON (${e.message}); fix it and run this again`);
    process.exit(1);
  }
}
const readHooks = () => readJsonFile(AGY_HOOKS);

function uninstallGemini() {
  if (has('agy')) spawnSync('agy', ['mcp', 'remove', 'agent-intercom'], { stdio: 'inherit' });
  const settings = readJsonFile(AGY_SETTINGS);
  const rules = [...agyRules(path.join(ROOT, 'bin', 'agy-register.sh')), AGY_OLD_RULE];
  if (settings.permissions?.allow?.some((r) => rules.includes(r))) {
    settings.permissions.allow = settings.permissions.allow.filter((r) => !rules.includes(r));
    fs.writeFileSync(AGY_SETTINGS, JSON.stringify(settings, null, 2) + '\n');
    console.log('gemini: removed sandbox rules');
  }
  if (!fs.existsSync(AGY_HOOKS)) return;
  const hooks = readHooks();
  if (!(HOOK_NAME in hooks)) return;
  delete hooks[HOOK_NAME];
  fs.writeFileSync(AGY_HOOKS, JSON.stringify(hooks, null, 2) + '\n');
  console.log('gemini: removed session hook');
}

function pushInstall() {
  const node = process.execPath;
  const script = path.join(__dirname, 'pushd.js');
  const mailDir = process.env.AGENT_MAIL_DIR; // a custom mailbox has to reach the daemon too
  const xml = (v) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const envPath = [path.dirname(node), path.join(os.homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].join(':');
  if (process.platform === 'darwin') {
    const log = path.join(os.homedir(), 'Library', 'Logs', 'agent-intercom-pushd.log');
    fs.mkdirSync(path.dirname(LAUNCHD_PLIST), { recursive: true });
    fs.writeFileSync(LAUNCHD_PLIST, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${PUSH_LABEL}</string>
  <key>ProgramArguments</key><array><string>${xml(node)}</string><string>${xml(script)}</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(envPath)}</string>${mailDir ? `<key>AGENT_MAIL_DIR</key><string>${xml(mailDir)}</string>` : ''}</dict>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict></plist>
`);
    const uid = process.getuid();
    spawnSync('launchctl', ['bootout', `gui/${uid}`, LAUNCHD_PLIST], { stdio: 'ignore' });
    const r = spawnSync('launchctl', ['bootstrap', `gui/${uid}`, LAUNCHD_PLIST], { encoding: 'utf8' });
    console.log(r.status === 0 ? `push: daemon running (launchd ${PUSH_LABEL}), log ${log}` : `push: launchctl failed\n${r.stderr}`);
  } else if (process.platform === 'linux') {
    fs.mkdirSync(path.dirname(SYSTEMD_UNIT), { recursive: true });
    fs.writeFileSync(SYSTEMD_UNIT, `[Unit]
Description=agent-intercom push daemon

[Service]
ExecStart=${JSON.stringify(node)} ${JSON.stringify(script)}
Environment=${JSON.stringify(`PATH=${envPath}`)}
${mailDir ? `Environment=${JSON.stringify(`AGENT_MAIL_DIR=${mailDir}`)}\n` : ''}Restart=always

[Install]
WantedBy=default.target
`);
    // Reload so an edited unit is read, and restart so a reinstall runs the new code and paths.
    spawnSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' });
    spawnSync('systemctl', ['--user', 'enable', 'agent-intercom-pushd.service'], { stdio: 'ignore' });
    const r = spawnSync('systemctl', ['--user', 'restart', 'agent-intercom-pushd.service'], { encoding: 'utf8' });
    console.log(r.status === 0 ? 'push: daemon running (systemd --user agent-intercom-pushd)' : `push: systemctl failed\n${r.stderr}`);
  } else console.log(`push: no service manager support for ${process.platform}; run "agent-intercom push run" yourself`);
}

function pushUninstall() {
  if (fs.existsSync(LAUNCHD_PLIST)) {
    spawnSync('launchctl', ['bootout', `gui/${process.getuid()}`, LAUNCHD_PLIST], { stdio: 'ignore' });
    fs.unlinkSync(LAUNCHD_PLIST);
    console.log('push: launchd daemon removed');
  }
  if (fs.existsSync(SYSTEMD_UNIT)) {
    spawnSync('systemctl', ['--user', 'disable', '--now', 'agent-intercom-pushd.service'], { stdio: 'ignore' });
    fs.unlinkSync(SYSTEMD_UNIT);
    console.log('push: systemd unit removed');
  }
}

function uninstall() {
  if (has('claude')) spawnSync('claude', ['mcp', 'remove', '-s', 'user', 'agent-intercom'], { stdio: 'inherit' });
  if (fs.existsSync(CODEX_CONFIG)) {
    const cur = fs.readFileSync(CODEX_CONFIG, 'utf8');
    if (cur.includes(BEGIN)) {
      fs.writeFileSync(CODEX_CONFIG, stripBlock(cur));
      console.log('codex: removed managed block');
    } else console.log('codex: no managed block found (remove [mcp_servers.agent-intercom] by hand if you added it yourself)');
  }
  uninstallGemini();
  pushUninstall();
  uninstallSkills();
  unlinkCommand();
}

const ago = (t) => {
  const m = Math.round((Date.now() - t) / 60000);
  return m < 60 ? `${m}m` : m < 48 * 60 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};

// Working or idle where the agent's own records say. Claude Code and Codex do, Antigravity doesn't.
const activity = (s) => ({ busy: 'working', active: 'working', idle: 'idle' })[s] || 'online';

// One line per mailbox: online or offline, for how long, and unread mail. Kept marks a mailbox clean never deletes:
// a plain claude, codex or gemini one, or a custom name.
async function list() {
  if (!fs.existsSync(ROOT)) return console.log(`no mailbox yet at ${ROOT}`);
  const rows = (await require('./pushd.js').mailboxes()).sort((a, b) => b.live - a.live || a.name.localeCompare(b.name));
  // The Codex daemon knows each live thread's folder and whether a turn is running.
  const ask = rows.filter((m) => m.live && !m.ownServer && m.thread && m.name.startsWith('codex.')); // the daemon never has an own-server thread
  const threads = ask.length ? await require('./codex-ws.js').interactiveThreads(ask.map((m) => m.thread)) : null;
  for (const m of ask) {
    const t = threads?.get(m.thread);
    m.cwd ||= t?.cwd || null;
    m.status = t?.status?.type || null;
  }
  const state = (m) => (m.remote ? 'on another machine' : m.sessions > 1 ? `online, ${m.sessions} sessions share this mailbox` : m.ownServer ? `online ${m.ownServer === 'no-daemon' ? 'with --no-daemon' : 'in a desktop app or editor'}, so no push, started ${m.started ? ago(m.started) : '?'} ago` : m.noSocket ? `online, no live push socket, started ${m.started ? ago(m.started) : '?'} ago` : m.live ? `${activity(m.status)}, started ${m.started ? ago(m.started) : '?'} ago` : `offline for ${m.lastActive ? ago(m.lastActive) : '?'}${m.perSession ? '' : ', kept'}`);
  const shown = (m) => (m.nick ? `${m.name}.${m.nick}` : m.name);
  const w = Math.max(4, ...rows.map((m) => shown(m).length));
  const sw = Math.max(5, ...rows.map((m) => state(m).length));
  console.log(`${'NAME'.padEnd(w)}  ${'STATE'.padEnd(sw)}  UNREAD  FOLDER`);
  for (const m of rows) console.log(`${shown(m).padEnd(w)}  ${state(m).padEnd(sw)}  ${String(m.unread).padEnd(6)}  ${m.cwd ? path.basename(m.cwd) : ''}`.trimEnd());
  if (!require('./pushd.js').pushdAlive()) console.log('\nThe push daemon is not running, so no mail is pushed. Start it with `agent-intercom push install`.');
}

// Deletes every offline per-session mailbox now, unread mail included, as prune does after a day. Keeps the plain
// claude, codex and gemini mailboxes, custom names and bridged ones.
// A session active in the last minute is kept, in case it is just starting and has no pid file yet.
async function clean() {
  if (!fs.existsSync(ROOT)) return console.log(`no mailbox yet at ${ROOT}`);
  const gone = (await require('./pushd.js').mailboxes()).filter((m) => m.perSession && m.known && !m.remote && !m.live && Date.now() - m.lastActive > 60000);
  for (const m of gone) {
    fs.rmSync(m.dir, { recursive: true, force: true });
    console.log(`deleted ${m.name}, offline for ${ago(m.lastActive)}${m.unread ? `, ${m.unread} unread` : ''}`);
  }
  if (!gone.length) console.log('no offline sessions');
}

// Prints one line per new message and does NOT consume it, so it is safe to run
// under Claude Code's Monitor tool: each line wakes the session, which then calls mail_check.
function watch(name) {
  const inbox = path.join(ROOT, name, 'inbox');
  fs.mkdirSync(inbox, { recursive: true });
  const seen = new Set();
  const tick = () => {
    for (const f of fs.readdirSync(inbox).filter((x) => x.endsWith('.json')).sort()) {
      if (seen.has(f)) continue;
      seen.add(f);
      try {
        const m = JSON.parse(fs.readFileSync(path.join(inbox, f), 'utf8'));
        console.log(`new mail for ${name} from ${m.from}: ${m.body.replace(/\s+/g, ' ').slice(0, 120)}`);
      } catch {}
    }
  };
  tick();
  setInterval(tick, 1000);
}

switch (cmd) {
  case 'install': {
    const only = opt('--only');
    if (only && !['claude', 'codex', 'gemini'].includes(only)) { console.error('--only takes claude, codex or gemini'); process.exit(1); }
    if (!only || only === 'claude') installClaude(opt('--claude-name', 'claude'));
    if (!only || only === 'codex') installCodex(opt('--codex-name', 'codex'));
    if (!only || only === 'gemini') installGemini(opt('--gemini-name', 'gemini'));
    if (!flag('--no-push')) pushInstall();
    installSkills();
    linkCommand();
    break;
  }
  case 'push':
    if (rest[0] === 'install') pushInstall();
    else if (rest[0] === 'uninstall') pushUninstall();
    else if (rest[0] === 'run') require('./pushd.js').main();
    else { console.error('usage: agent-intercom push install|uninstall|run'); process.exit(1); }
    break;
  case 'uninstall':
    uninstall();
    break;
  case 'launch':
    require('./launch')(rest, has).catch((error) => { console.error(`launch: ${error.message}`); process.exitCode = 1; });
    break;
  case 'list':
  case 'status':
    list();
    break;
  case 'clean':
    clean();
    break;
  case 'watch':
    if (!NAME.test(rest[0] || '')) { console.error('usage: agent-intercom watch <name>, a mailbox name as mail_peers lists it'); process.exit(1); }
    watch(require('./pushd.js').folder(rest[0])); // before watch makes the folder, so a nicknamed name never gets its own
    break;
  default:
    if (cmd === 'help' && rest[0] === 'launch') { console.log(require('./launch').help); break; }
    console.log(`agent-intercom <command>

  install [--only claude|codex|gemini] [--claude-name N] [--codex-name N] [--gemini-name N] [--no-push]
                   add the server to each CLI, start the push daemon, add the skills and this command
  uninstall        remove all of that
  launch <repo> --team four|nine [--project name] [--strong] [--yolo] [--dry-run]
                   start a team in Herdr, or preview it anywhere. See launch --help
  push install     run the push daemon as a login service (launchd / systemd --user)
  push uninstall
  push run         run the push daemon in the foreground
  list             every mailbox, online or offline and for how long, with unread counts
  clean            delete the mailboxes of sessions that are offline now
  watch <name>     print a line per new message (for Claude Code's Monitor)`);
}
