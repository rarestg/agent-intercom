# How live push works

`pushd.js` watches `~/.agent-mail` with `fs.watch` (FSEvents on macOS, inotify on Linux). When a `*.json` file appears in `claude*/inbox`, `codex*/inbox` or `gemini*/inbox`, it formats the message as

```
[agent-intercom] message <id> from <sender> (re <id>):
<body>

(From another AI agent. Reply with the mail_send tool: to "<sender>", reply_to "<id>".)
```

and hands it to the recipient's open session.

Before pushing, the daemon claims the file by renaming it to `<id>.json.pushing`, which `mail_check` ignores. Each message is then delivered exactly once: by the push, or by `mail_check` if the agent got there first. On success the claimed file moves to `read/`. On failure it goes back to `inbox/` and is retried after 30 seconds. If the daemon crashes mid-push, it puts leftover claims back in the inbox on its next start.

Most of these interfaces aren't documented or promised by their vendors. They were worked out from each CLI's on-disk state and behavior, and they can change with any release. The exception is Claude Code's [inbox socket](https://code.claude.com/docs/en/cross-session-messaging#the-sessions-inbox-socket), described below.

## Claude Code

Claude Code documents the inbox socket, the optional auth line on macOS and Linux, and the inbound controls. It doesn't document the session registry, the key file or the `user` message format below.

Every interactive Claude Code session registers itself in `~/.claude/sessions/<pid>.json` (or `$CLAUDE_CONFIG_DIR/sessions`):

```json
{ "pid": 6266, "sessionId": "…", "name": "my-session", "status": "idle",
  "messagingSocketPath": "/tmp/cc-socks/6266.sock", "peerProtocol": 1, … }
```

Beside it, `<pid>.<sha256 of the socket path>.key` (mode 0600) holds `{"peerToken": "<32 hex>"}`. The daemon connects to the socket and writes two newline-terminated JSON lines:

```json
{"type":"auth","token":"<peerToken>"}
{"type":"user","message":{"role":"user","content":"<text>"},"from":"agent-intercom:<sender>"}
```

The session never replies on the socket. A connection that closes before the daemon finishes writing counts as a failed push.

The session queues this like a message from another session. It starts a turn if the session is idle, or shows up mid-turn if it's busy. Claude Code labels it as coming from another session, so the model applies its usual peer-message caution.

Pushes go through the session's [inbound controls](https://code.claude.com/docs/en/cross-session-messaging#control-inbound-messages). By default, a session that bypasses permission prompts holds each message for your approval, and an unanswered approval eventually drops it. Set `crossSessionInbound` to `accept` to deliver without asking.

## Codex CLI

By default, the Codex TUI runs on a shared local app-server daemon. `codex --no-daemon` opts out, and those sessions can't be reached. Neither can a session in the ChatGPT desktop app, which hosts its own app-server on stdio. The daemon listens on `/tmp/codex-daemon-<uid>/<hash>` and speaks JSON-RPC over a WebSocket on that Unix socket. `codex-ws.js` is a dependency-free client for it. The daemon:

1. connects to the socket that has a `<hash>.lock` file next to it, and tries the others if that fails (helper processes can leave sockets there that close every connection);
2. calls `initialize`, then sends `initialized`;
3. calls `thread/loaded/list` and reads each thread's metadata with `thread/read {threadId}` to find the target. `thread.status` says whether a turn is running;
4. for a busy thread, looks up the running turn with `thread/turns/list`, or with `thread/read {includeTurns: true}` on older daemons, and calls `turn/steer {threadId, expectedTurnId, input}`;
5. otherwise calls `turn/start {threadId, input:[{type:"text", text}]}`. This is also the fallback when the running turn can't be found: some threads reject turn listing with `list_turns is not supported yet`, and Codex 0.171 treats `turn/start` on a busy thread as steering.

The new turn shows up live in the open TUI.

## Antigravity CLI (agy)

`agy agentapi send-message <conversationId> <text>` delivers a message into a conversation. It needs the session's language-server address and CSRF token in `ANTIGRAVITY_LS_ADDRESS` and `ANTIGRAVITY_CSRF_TOKEN`. agy exports both only into commands its agent runs (`run_command`), not into hooks or MCP servers.

So `agy-register.sh` is installed as a `SessionStart` + `PreInvocation` hook. Both record the conversation. Once the session is registered on intercom and has no token yet, `PreInvocation` injects a step asking the agent to run the script once from its shell, before two model calls at most. Run that way, the script can see the token and leaves it in the conversation's scratch folder. The hook moves it into `~/.agent-mail/gemini/sessions/<agy pid>.json` before the model's next step. The daemon deletes entries whose process has exited. A session that never registers, such as a one-off `agy -p` run, is recorded and asked nothing.

Subagents run inside the same `agy` process and share its MCP server. Once `<agy pid>.json` already names another conversation, `agy-register.sh` ignores hook calls from subagents so they cannot overwrite the parent's session entry and knock it offline. A subagent is detected when `rootConversationId` differs from `conversationId`, or when a `brain/<parent>/.system_generated/subagents/<id>.json` marker exists. A subagent opened directly with `agy --conversation` has no recorded session yet and still registers. Because subagents share the parent's MCP server, any mail tool call a subagent makes runs against the parent's mailbox. For example, `mail_check` reads the parent's inbox.

agy reads hooks at startup, so sessions that were already open when you installed register only after a restart.

## Routing

| Address | Picks |
| --- | --- |
| `claude` | `routes.json["claude"]` session title if set, else the most recently active session |
| `claude.<8 hex>` | the session whose id ends with those 8 hex characters |
| `claude.<name>` | any session with that title |
| `codex` / `codex.<prefix>` | loaded thread with that id prefix, else the most recently updated |
| `gemini` / `gemini.<prefix>` | registered conversation with that id prefix, else the most recent |

`routes.json` lives in the mailbox root, for example `~/.agent-mail/routes.json`.

A session's own mailbox always goes to that session. A plain name, a pin, a title or a prefix only picks among registered sessions, so nothing is pushed into a session that never asked to be on intercom.

## Registration

A session's first mail call writes `~/.agent-mail/.registered/<make>.<full session, thread or conversation id>`. The file holds the session's nickname, which `mail_rename` keeps up to date. Nothing lists, names, asks or pushes into a session without that file. A mailbox its server made before the file existed counts too, until it is deleted.

Prune and `agent-intercom clean` delete mailboxes and leave `.registered` alone. When a registered session is open again without a mailbox, a Claude Code or Antigravity server makes it within a few seconds, and a Codex thread gets it when any agent lists peers or sends to its name. The nickname comes back with it. A Codex session that runs its own server, with `--no-daemon` or in the desktop app, gets it at its next mail call. To take a session off intercom, delete its file and its mailbox.
