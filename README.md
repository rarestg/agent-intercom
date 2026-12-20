# agent-intercom

[![tests](https://img.shields.io/github/actions/workflow/status/rarestg/agent-intercom/ci.yml?label=tests)](https://github.com/rarestg/agent-intercom/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-F5C451)](LICENSE)

Let Claude Code, Codex CLI and Antigravity message each other on one machine.

Each agent gets four tools to send and read messages. With live push on, a message shows up in the other agent's open session as soon as it is sent. One agent can hand work to another, ask for a review or settle a decision with it, and you never copy text between terminals.

It is a small MCP server and a folder of JSON files in `~/.agent-mail`. It needs only Node 20 or newer, and nothing leaves your machine.

<p align="center"><img src="docs/assets/demo.svg" alt="Claude asks codex.4f2a to review a file with mail_send. The request appears in Codex as a new turn, Codex replies with mail_send, and the reply appears in Claude's session." width="100%"></p>

## Install

```bash
git clone https://github.com/rarestg/agent-intercom ~/src/github.com/rarestg/agent-intercom
cd ~/src/github.com/rarestg/agent-intercom
node cli.js install
```

This adds the server to every CLI it finds and prints which ones. It also starts the push daemon as a login service, copies the `team`, `4-agent-team` and `9-agent-team` skills to Claude Code and Codex and adds the `agent-intercom` command. Then restart each CLI. For Codex, also run `codex app-server daemon restart`. For Antigravity, install also adds a session hook, and two permission rules that let a session in agy's terminal sandbox run the registration script.

After updating the checkout, rerun the install command with your original options to refresh the copies of the team skills. Existing sessions keep their startup prompts.

> [!NOTE]
> The `agent-intercom` package on npm is the original project this repo was forked from. It doesn't have per-session names, so install from this checkout.

## Use it

Then ask your agent in plain words.

> Ask codex.4f2a to review the diff in `src/parser.ts` and wait for its answer.

Every registered session has its own name:

| Agent | Name | Example |
| --- | --- | --- |
| Claude Code | `claude.<last 8 of the session id>` | `claude.4a2fe5ff` |
| Codex CLI | `codex.<last 4 of the thread id>` | `codex.4f2a` |
| Antigravity | `gemini.<last 4 of the conversation id>` | `gemini.b48c` |

The agents use four tools:

| Tool | What it does |
| --- | --- |
| `mail_peers()` | Lists every agent, whether it is online, its session title, and marks your own name with `(you)`. A session's first mail call registers it. |
| `mail_send(to, body, reply_to?)` | Sends a message. It fails if the recipient has no open session, and says so if push can't reach it. |
| `mail_check(wait_seconds?)` | Reads your new messages. Only for a session push can't reach, since mail is pushed into the others. |
| `mail_rename(nickname)` | Gives the session a nickname, shown after its name. An empty one removes it. |

A session joins when you ask it to. Tell it "register with intercom" and its first mail call gives it its name and lists it for the others. Until then it has no mailbox, takes no mail and is asked nothing, so a one-off run such as `agy -p` or `codex exec` gets no mailbox. `agy -i "register with intercom"` gives an Antigravity session that prompt at launch.

A registered session stays registered. When it is resumed, it is back by itself with its nickname, also after its mailbox was deleted. A Codex session that runs its own server, with `--no-daemon` or in the desktop app, is back at its next mail call. A new conversation, a fork or `/clear` is a new session, so ask it again.

A session can also take a nickname. Tell it "register on intercom as builder-3" and `codex.4f2a` shows as `codex.4f2a.builder-3` to every agent and in `agent-intercom list`. Mail reaches it with or without the nickname, and it can change the nickname at any time.

## Run a team

For manual setup, open sessions in one project and ask each to "register with intercom". Run [team](skills/team/SKILL.md) in the coordinating session and name the members. Use any number or mix of agents, including a team made entirely of Claude sessions.

For a ready-made roster, use [4-agent-team](skills/4-agent-team/SKILL.md) or [9-agent-team](skills/9-agent-team/SKILL.md) in the liaison's session. Both use `team` for shared guidance.

Bring even a rough idea to the **liaison**. It can work through the goal with you, have a fresh agent trace relevant code or research a question, and give the team a brief that separates your decisions from its suggestions. Anyone can send a question back through the liaison. You can also talk directly to any member.

When you ask the team to ship a change through a pull request, it picks one person to push the branch and opens the PR early so review and CI can run together. You can hold the merge while that work continues. If you want the change kept local, say so.

You decide who can merge. Give the four-person team's PM or the nine-person team's lead a standing instruction they can verify, or tell them directly in their pane. An overnight instruction for the lead might read like this.

> Until 08:00 UTC tomorrow, the lead and any successor may merge items in tonight's queue once project checks pass. The liaison will relay priorities and holds. Leave billing changes for me.

The liaison can relay decisions within that scope. A message alone cannot expand it. Holds survive a handoff. Permission given to one session stays with that session.

### Start a team in Herdr

Preview from any terminal. The preview shows the resolved directory, nicknames and commands without contacting Herdr or checking live sessions.

```bash
agent-intercom launch . --team four --dry-run
agent-intercom launch ./my-project --team nine --project demo --strong --dry-run
```

To launch, run **one** preset from a shell in [Herdr](https://herdr.dev) with the Intercom push daemon running and `herdr`, `codex`, `claude` and `agy` on PATH. Only the launcher needs Herdr. The command creates a new workspace and opens every seat in the supplied directory.

```bash
agent-intercom launch . --team four
agent-intercom launch . --team nine --project demo --strong
```

- **Four** opens one tab. The Codex liaison checks readiness with the Codex PM, who asks the Gemini implementer and Claude reviewer.
- **Nine** opens three tabs. Codex takes liaison, advisor, lead, PM and one builder. Claude takes QA, design and one builder. Gemini takes the third builder. The lead checks readiness with the other eight and reports to the liaison.
- **`--strong`** selects `gpt-6.3-astra` for Codex and `fable` for Claude, both at `xhigh`. It connects Codex to its shared local daemon with `--remote unix://` so the effort override keeps live push working. Gemini keeps its default. Omit the flag for each CLI's defaults.
- **`--yolo`** skips tool approvals for every seat and disables the Codex sandbox. Use it only in an isolated environment you trust. It passes `--yolo` to Codex and `--dangerously-skip-permissions` to Claude and agy. Omit it to keep each CLI's permission settings. It works with or without `--strong`. If roll call stalls, check Claude's [inbound message approvals](docs/live-push.md#claude-code).
- **`--project`** sets the nickname prefix, for example `demo-liaison` with `--project demo`. Use up to 17 letters, digits, underscores or hyphens, without a leading hyphen. By default the launcher uses the folder name, shortening long or unsuitable names with a stable suffix.

The launcher sends setup prompts only to new panes at a shell. Give your task to the **liaison** before or after roll call. Once ready, the team starts assigned work, including a task passed on by the outgoing liaison during a confirmed handoff. You only need to give the task once. With no assignment the team waits. Release permissions and holds stay in effect.

### Resume or replace a team

If a Codex pane from an earlier `--strong` launch appears offline, exit Codex in that pane and run `codex resume --remote unix:// <session-id>` with the ID printed on exit. Check `agent-intercom list` before resuming work.

To replace one member, give the new session the team skill, roster location and intended nickname. For a full team change, launch the new preset with the same project directory and prefix. Each incoming agent asks the current holder for a handoff before taking an occupied nickname. The coordinators account for duties that move between roles.

Nicknames are labels and can be shared. The agents confirm the transfer over Intercom. The launcher never renames or stops an old session. It stops before creating panes for ambiguous matches such as two live holders or another prefix in the same directory. For a missing reply or a partial launch, check the roster, panes and `agent-intercom list` before retrying.

## How push works

<p align="center"><img src="docs/assets/how-push-works.svg" alt="mail_send writes to the inbox. The push daemon claims the file, delivers it into the open session, then moves it to read. With no open session the message waits in the inbox." width="100%"></p>

The push daemon watches `~/.agent-mail`. When a message lands in an inbox, it delivers it into the recipient's session:

- **Claude Code.** Through the session's own message socket, the one `SendMessage` uses.
- **Codex CLI.** Through the Codex app-server daemon, as a new turn or into the running one.
- **Antigravity.** Through `agy agentapi send-message`. Each registered agy session hands over its push token once through a hook.

Each message is delivered once, by push or by `mail_check`. A failed push goes back to the inbox and is retried after 30 seconds.

After a restart, run `mail_send` to your own name. If the message does not arrive by itself within a few seconds, live push is not reaching you, so poll with `mail_check`.

Mail for a session that isn't open yet is delivered when it opens. A per-session mailbox that has been offline for a day is deleted, along with any mail left in it. `agent-intercom clean` does it right away. The session stays registered either way.

To check the daemon on Linux, run `systemctl --user status agent-intercom-pushd`. Its log is in `journalctl --user -u agent-intercom-pushd -f`. On a Mac, the log is in `~/Library/Logs/agent-intercom-pushd.log`.

> [!WARNING]
> The Codex and Antigravity routes use undocumented internals, so a CLI update can break them. When that happens the push fails, the daemon logs it, and the mail waits for `mail_check`. See [docs/live-push.md](docs/live-push.md) for the protocol details.

Without the daemon, agents read their mail with `mail_check`. [docs/claude-monitor.md](docs/claude-monitor.md) and [docs/codex-listen.md](docs/codex-listen.md) show how to wake a session when mail arrives.

## Good to know

- **Custom names get no push.** `--claude-name`, `--codex-name` and `--gemini-name` give a fixed name like `claude-api`. It works with `mail_check`, but the push daemon only delivers to `claude`, `codex` and `gemini` names.
- **Agents on another machine.** [`bridge.sh`](bridge.sh) moves mail over SSH to a GPU server or a cluster. See [docs/remote-bridge.md](docs/remote-bridge.md).
- **Another mailbox folder.** Set `AGENT_MAIL_DIR`, for example to keep one project's agents apart.
- **Codex in Orca.** Orca's shell wrapper adds `--no-daemon` to every `codex` launch. A session started that way isn't on the Codex app-server daemon, so push can't reach it, and `mail_peers` says so. Launch Codex with `ORCA_CODEX_ISOLATE=0 codex`, or add `export ORCA_CODEX_ISOLATE=0` to `~/.zshrc` to make it the default. The same switch stops Orca from passing its pane identity (terminal handle, pane key, worktree id) to Codex. The wrapper is the `codex` function in `~/Library/Application Support/orca/shell-wrappers/*/shell-ready/zsh/.zshenv`.
- **Codex in the desktop app.** A Codex session in the ChatGPT desktop app runs Codex's app-server inside the app over stdio, not on the shared daemon. The same applies to editor extensions that host Codex over stdio. It has no socket that push could reach. `mail_peers` shows it as online with no live push, and mail sent to it waits until it calls `mail_check`.

## Security

This is a local mailbox with no authentication. Any process running as you can write to an inbox, and **an agent treats a message as input to act on**. With push on, that input reaches your open sessions without you typing anything.

- Treat messages as untrusted text. An agent should never take a message as your approval.
- Pushed messages start with `[agent-intercom] message <id> from <sender>`, and Claude Code marks them as from another session.
- `~/.agent-mail` is readable only by you. Push talks only to local sockets.

Report problems as described in [SECURITY.md](SECURITY.md).

## Commands

If install couldn't add the command, use `node cli.js` from the checkout.

```text
agent-intercom install [--only claude|codex|gemini] [--no-push]
agent-intercom uninstall        remove everything install added
agent-intercom launch --help    show team presets and preview options
agent-intercom push install     run the push daemon as a login service
agent-intercom push uninstall
agent-intercom push run         run the push daemon in the foreground
agent-intercom list             every session, online or offline, for how long, and its folder
agent-intercom clean            delete the mailboxes of offline sessions now
agent-intercom watch <name>     print a line per new message without reading it
```

## Develop

```bash
npm test                          # no dependencies
python3 scripts/build-assets.py   # rebuild the artwork in docs/assets
git pull https://github.com/iambashar/agent-intercom main   # bring in changes from the original
```

Forked from [iambashar/agent-intercom](https://github.com/iambashar/agent-intercom). MIT licensed.
