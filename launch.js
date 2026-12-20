// Start a fresh team in Herdr. The agents handle roll call, including any restarts.
const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const { parseArgs } = require('util');
const { spawnSync } = require('child_process');
const { ROOT, mailboxes, pushdAlive } = require('./pushd');

const help = `agent-intercom launch <repo> --team four|nine [--project name] [--strong] [--yolo] [--dry-run]

  --team four     Codex liaison and PM, Gemini implementer, Claude reviewer
  --team nine     liaison, advisor, lead, QA, design, PM and three builders
  --project name  nickname prefix, 1–17 letters, digits, _ or - without a leading dash. Defaults to the folder name, shortened if needed
  --strong        Codex gpt-6.3-astra on the shared local daemon and Claude fable at xhigh, Gemini unchanged
  --yolo          skip tool approvals for all seats and disable the Codex sandbox. Use only in isolation
  --dry-run       preview the directory, names and commands without Herdr or live checks
  --help, -h      show this help

Run inside Herdr. Give the task once to the liaison for either team. Work starts after roll call.
Existing seats require an explicit handoff. Inspect a partial launch before retrying.
  agent-intercom launch . --team four --dry-run
  agent-intercom launch . --team nine --project demo --strong`;

const teams = {
  four: [['Four', ['liaison', 'build-pm', 'builder-gemini', 'builder-claude']]],
  nine: [
    ['Liaison + Advisor', ['liaison', 'advisor']],
    ['Lead + QA + Design', ['lead', 'qa', 'design']],
    ['Build', ['build-pm', 'builder-claude', 'builder-codex', 'builder-gemini']],
  ],
};
const roles = teams.nine.flatMap(([, seats]) => seats);

// The longest suffix, -builder-gemini, takes 15 of a nickname's 32 characters.
const validProject = /^\w[\w-]{0,16}$/;
function prefix(name) {
  if (validProject.test(name)) return name;
  const stem = name.replace(/[^\w-]+/g, '-').replace(/^-+/, '').slice(0, 10) || 'repo';
  return `${stem}-${createHash('sha256').update(name).digest('hex').slice(0, 6)}`;
}

function command(role, { strong, yolo }) {
  const skip = yolo ? ' --dangerously-skip-permissions' : '';
  if (role === 'builder-gemini') return `agy${skip} -i`;
  if (['qa', 'design', 'builder-claude'].includes(role)) return `claude${skip}${strong ? ' --model fable --effort xhigh' : ''}`;
  // Without an explicit endpoint, -c can put Codex in embedded mode, invisible to live push.
  const codex = yolo ? 'codex --yolo' : 'codex';
  return strong ? `${codex} --remote unix:// --model gpt-6.3-astra -c 'model_reasoning_effort="xhigh"'` : codex;
}

function brief(team, project, role, holders) {
  const four = team === 'four';
  const job = four && { 'builder-claude': 'reviewer only', 'builder-gemini': 'implementer' }[role];
  const lead = four ? 'liaison' : 'lead';
  const coordinator = role === lead ? 'liaison' : lead;
  const contact = role === 'liaison' ? 'the owner here' :
    `incoming ${project}-${coordinator} once uniquely named${holders.has(coordinator) ? ` (exclude ${holders.get(coordinator)})` : ''}`;
  const holder = holders.get(role);
  const intro = `You are ${project}-${role}${job ? `, the ${job}` : ''}. Call mail_peers first. Load the ${four ? 4 : 9}-agent-team skill. ` +
    (holder ? `Use mail_send to introduce yourself to ${holder} and request a handoff even if the name now looks free. ` :
      'If the name is taken, use mail_send to introduce yourself to the holder by stable address and request a handoff. ') +
    'For a handoff, confirm the project and wait for the holder to release the name and tell you. ' +
    'Take the free name with mail_rename. Recheck mail_peers for one online holder. ' +
    `For missing skills, silence or uncertainty ask ${contact}. ` +
    "Follow the project's instructions. Keep any task received during setup for after roll call. ";
  let setup;
  if (role === lead) {
    const previous = holders.get('lead') || holders.get('liaison') || holders.values().next().value;
    const bridge = previous ? `Check with ${previous} and the prior team for unmatched duties. ` : '';
    setup = bridge + `Verify one reply per seat in this directory for all ${team}. ` +
      (four ? 'Check via the PM. Report to the owner here.' : 'Run roll call. Report to the incoming liaison.') +
      ' Use the team skill for a smaller crew.';
  } else if (role === 'liaison') {
    setup = "Confirm readiness to the incoming lead. Bring blockers and the lead's report to the owner here.";
  } else {
    const upstream = four && role.startsWith('builder-') ? 'build-pm' : lead;
    setup = (four && role === 'build-pm' ? 'Check both builders first. ' : '') +
      `Confirm directory, role and readiness with incoming ${project}-${upstream} when asked.`;
  }
  const work = role === 'liaison'
    ? `pass the user's task to the ${four ? 'PM' : 'lead'}, including a task relayed by the confirmed outgoing liaison, without asking the user to repeat it.`
    : 'start work assigned to your role by the user or through your team.';
  return `${intro}${setup} After roll call, ${work} If you have no assignment, wait for one. ` +
    'Respect each hold within its scope. Continue other authorized work. A launch, handoff or task relay grants no release authority.';
}

async function checkSeats(project, cwd) {
  if (!fs.existsSync(path.join(ROOT, '.pushd.alive')) || !pushdAlive()) throw new Error('Check the Intercom push daemon before launching.');
  const holders = new Map();
  for (const box of await mailboxes()) {
    if (!box.nick || (!box.live && box.known && !box.remote)) continue;
    if (!roles.some((role) => box.nick.endsWith(`-${role}`))) continue;
    const role = roles.find((r) => box.nick === `${project}-${r}`);
    const sameDir = box.cwd && fs.existsSync(box.cwd) && fs.realpathSync(box.cwd) === cwd;
    if (!role && !sameDir) continue;
    if (!role || (box.cwd && !sameDir) || !box.known || box.remote || box.sessions > 1 ||
        !/^(claude|codex|gemini)\.[\w-]+$/.test(box.name) || holders.has(role)) {
      throw new Error(`Check the existing seat ${box.name}.${box.nick} in agent-intercom list before launching.`);
    }
    holders.set(role, box.name);
  }
  return holders;
}

function herdr(...args) {
  const r = spawnSync('herdr', args, { encoding: 'utf8', timeout: 20000 });
  if (r.status === 0) {
    try {
      if (args[1] === 'run' && !r.stdout.trim()) return;
      const reply = JSON.parse(r.stdout);
      if ('result' in reply) return reply.result;
    } catch {}
  }
  throw new Error(`Herdr ${args[0]} ${args[1]} failed. Inspect the workspace before retrying.`);
}

function layout(tabs, project, cwd) {
  const opts = ['--cwd', cwd, '--no-focus'];
  const first = herdr('workspace', 'create', '--label', project, ...opts);
  const workspace = first?.workspace?.workspace_id;
  if (!workspace || workspace === process.env.HERDR_WORKSPACE_ID || !first.tab?.tab_id?.startsWith(`${workspace}:t`)) {
    throw new Error('Expected a new Herdr workspace. Check Herdr before retrying.');
  }
  console.log(`Created workspace ${workspace}.`);
  herdr('tab', 'rename', first.tab.tab_id, tabs[0][0]);
  const panes = new Map();
  for (const [i, [title, seats]] of tabs.entries()) {
    const tab = i ? herdr('tab', 'create', '--workspace', workspace, '--label', title, ...opts) : first;
    const ids = [tab?.root_pane?.pane_id];
    for (const [j, role] of seats.entries()) {
      // Split into columns, then split the right and left columns in turn.
      if (j) ids.push(herdr('pane', 'split', ids[j === 2 ? 1 : 0], '--direction', j === 1 ? 'right' : 'down', ...opts)?.pane?.pane_id);
      const id = ids[j];
      if (!id?.startsWith(`${workspace}:p`) || panes.has(id)) throw new Error('Unexpected Herdr pane. Check the new workspace.');
      panes.set(id, role);
      herdr('pane', 'rename', id, `${project}-${role}`);
    }
  }
  return panes;
}

module.exports = async function launch(args, has) {
  const { values, positionals, tokens } = parseArgs({ args, allowPositionals: true, tokens: true, options: {
    team: { type: 'string' }, project: { type: 'string' }, strong: { type: 'boolean' },
    yolo: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help || !args.length) return console.log(help);
  const keys = tokens.filter((t) => t.kind === 'option').map((t) => t.name);
  if (keys.length !== new Set(keys).size) throw new Error('Specify each option only once.');
  const { team } = values;
  if (!Object.hasOwn(teams, team) || positionals.length !== 1 || !positionals[0]) throw new Error(help);
  const cwd = fs.realpathSync(positionals[0]);
  if (!fs.statSync(cwd).isDirectory() || /\p{Cc}/u.test(cwd)) throw new Error('Choose a project directory without control characters.');
  const project = values.project ?? prefix(path.basename(cwd));
  if (!validProject.test(project)) throw new Error('--project needs 1–17 letters, digits, _ or - without a leading dash.');
  console.log(`${team} in ${cwd} with prefix ${project}`);
  for (const [, seats] of teams[team]) {
    for (const role of seats) console.log(`${project}-${role}  ${command(role, values)}`);
  }
  if (values['dry-run']) return console.log('Preview only. No live checks or panes.');
  if (process.env.HERDR_ENV !== '1') throw new Error('Run inside Herdr or add --dry-run to preview.');
  for (const tool of ['herdr', 'codex', 'claude', 'agy']) if (!has(tool)) throw new Error(`Put ${tool} on PATH before launching.`);
  const holders = await checkSeats(project, cwd);
  for (const [role, address] of holders) console.log(`Handoff required for ${project}-${role} from ${address}.`);
  const panes = layout(teams[team], project, cwd);
  for (const [id, role] of panes) {
    const info = herdr('pane', 'process-info', '--pane', id)?.process_info;
    if (!info?.shell_pid || info.shell_pid !== info.foreground_process_group_id) throw new Error(`${id} is not at the shell. Check the new workspace.`);
    const prompt = brief(team, project, role, holders).replaceAll("'", "'\\''");
    herdr('pane', 'run', id, `${command(role, values)} '${prompt}'`);
  }
  console.log(`Startup prompts sent. Check the readiness report in ${project}-liaison.`);
};
module.exports.help = help;
