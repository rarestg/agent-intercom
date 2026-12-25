# Changelog

All notable changes to this project. Versions follow [semver](https://semver.org).

## [Unreleased]

### Added
- `launch --yolo` opts every seat into skipping tool approvals and disables the Codex sandbox.
- The `4-agent-team` skill for a liaison, a build PM, an implementer and a reviewer. Use `agent-intercom launch` to start four or nine fresh sessions in Herdr, or preview the team anywhere with `--dry-run`.
- `mail_send`, `mail_peers` and `agent-intercom list` report when the push daemon is down or a Claude session has no push socket, using a daemon heartbeat in `.pushd.alive`. `mail_send` also reports when sending to a custom name or when push cannot reach the sender's own session.
- Lint with Biome on `npm run lint` and in CI, with zero installed dependencies.
- Nicknames. A session takes one with the new `mail_rename` tool, for example when told "register on intercom as builder-3", and `codex.4f2a` then shows as `codex.4f2a.builder-3` in `mail_peers`, in message headers and in `agent-intercom list`. The mailbox folder keeps its name, so nothing moves when a nickname changes. Mail reaches the session with or without its current nickname, and replies go to the folder name. A plain or custom mailbox such as `codex` or `claude-api` takes no nickname.
- The `9-agent-team` skill. Both presets direct the user to the liaison, keep a roster for restarts and request handoffs from existing members. Use `team` for smaller groups or any mix of models.

### Fixed
- Antigravity subagents no longer knock their parent session offline or misattribute its outgoing mail. Subagents share the parent `agy` process and its MCP server, so their `SessionStart` and `PreInvocation` hooks were overwriting `~/.agent-mail/gemini/sessions/<agy pid>.json` with the subagent's conversation id. `agy-register.sh` now ignores subagent hooks once another conversation is recorded, while still letting a subagent opened directly with `agy --conversation` register.
- `launch --strong` connects Codex to its shared local daemon. On Codex CLI 0.177.4 the effort override alone put the session in embedded mode, so teammates saw it as offline.
- An Antigravity session that skips the ask to register is asked once more before its next model call. The hook runs for `SessionStart` and `PreInvocation`, which both come before the first model call, so both asks were spent at once and the session saw the same message twice. Now `SessionStart` only records the session and `PreInvocation` asks.
- Antigravity push works on macOS. `agy-register.sh` checked the session's language-server address with `ss`, which macOS doesn't have, and the failed check silently dropped the token while the script reported success. It now uses `lsof` where `ss` is missing.
- A rejected agy registration is no longer silent: the hook tells the session why, keeps the reason in the session file as `registerError`, and asks the agent to register once more. A session that never registered is also asked a second time.

### Changed
- The line that ends a pushed message is now `(From another AI agent. Reply with the mail_send tool: to "…", reply_to "…".)`. The header already names agent-intercom, so the line says the same in about 7 tokens less.
- Registration is opt in for every make. A session is on intercom once it makes a mail call of its own, such as when told "register with intercom". Until then it has no mailbox, is not listed, takes no mail and is not asked to register for push, so a one-off run such as `agy -p` gets no mailbox. Before, a Claude Code session was listed as soon as it was open, a Codex thread when another agent listed peers, and an Antigravity session at its first prompt. A mailbox made before this change keeps working until it is deleted.
- A registered session stays registered. It is kept on record by make and full id in `.registered`, apart from its mailbox, with its nickname. When it is resumed after its mailbox was pruned or cleaned, it is back by itself, nickname included. A Codex session that runs its own server, with `--no-daemon` or in the desktop app, is back at its next mail call. A session whose mailbox was made before this change goes on record at its first mail call on this version. A new conversation, a fork or `/clear` starts off again.
- Mail in a plain, pinned, titled or prefix mailbox is only pushed to registered sessions. A waiting `mail_check` stays on the mailbox it started on for every make but Codex. `mail_peers` is no longer marked read only, since a first call registers the session.
- Claude Code mailboxes are now named by session id, `claude.<last 8 of the session id>`, so restarts and `/rename` keep the same address. `/rename` updates only the session title shown in `mail_peers`, while a new session id such as after `/clear` gets its own mailbox.
- `mail_peers` ends with one line for a session push can't reach, whatever the reason: why, and to read its mail with `mail_check` until it can. A session with a custom name now counts as one, since the daemon doesn't deliver to custom names.
- `mail_check` is for sessions push can't reach, and the server instructions, the tool description and the plugin skill now say so in the same words. Don't call it to wait or poll, unless `mail_peers` says push can't reach this session or the user says push is off.
- The `team` skill puts the roster on every task message, with each member's part or why it sits out, so a member is never left out by accident.
- The push daemon's "no live session" log line says why, for example an agy conversation without a push token or a Codex thread that isn't on the daemon.
- A Codex session started with `--no-daemon`, which Orca's codex wrapper adds, now takes `mail_send` instead of refusing it. The sender is told it arrives only through `mail_check`, `mail_peers` shows "no live push" with the reason, and `agent-intercom list` shows it as online with `--no-daemon`. Cleanup keeps its mailbox. The README says how to launch Codex in Orca so push reaches it.
- `mail_peers` and `mail_send` also say when an agy conversation is open but not registered for push.
- A Codex session in the ChatGPT desktop app, or any app that hosts Codex's app-server on stdio, now takes `mail_send` instead of showing offline. Like a `--no-daemon` session it gets mail through `mail_check`, `mail_peers` shows "no live push" with the reason, and `agent-intercom list` shows it as online in a desktop app or editor. Unlike a `--no-daemon` TUI, it keeps every thread it serves. Both kinds now get their folder from their server when it has one, so `list` shows it. After updating, re-run `agent-intercom install` so the push daemon restarts on the new code. An older push daemon counts these sessions as offline and can prune a mailbox that holds their queued mail.

### Removed
- Upstream publishing workflow and registry metadata, the npm pack CI step, the Claude Code plugin bundle and CLI serve command, unused GitHub community templates, unused artwork and demo media, and the stale groups and agent-authoring docs.

## [0.2.6] - 2026-11-23

### Fixed
- Codex push works again on Codex CLI 0.163 and newer ([#12](https://github.com/iambashar/agent-intercom/issues/12), reported by christineecker). The daemon read threads with `thread/read {includeTurns: true}`, which now fails on some threads with `list_turns is not supported yet`, so every push ended in "no live session". It now reads metadata only, uses `thread.status` to tell idle from busy, and finds the running turn through `thread/turns/list` (or `includeTurns` on older daemons) only when it needs to steer. Failed `thread/read` calls are logged.
- Codex push no longer gives up when the daemon directory holds a stale socket. It tries the socket with the `.lock` file first, then the others.

### Changed
- The docs say which push routes are documented: Claude Code documents its inbox socket, while the Codex and Antigravity routes rely on undocumented internals. They also note that a Claude Code session that bypasses permission prompts holds pushed messages for your approval by default.

## [0.2.5] - 2026-10-18

### Changed
- Clearer tool definitions: each tool now says when to use it, what it changes and what it returns. `mail_check` now states that reading consumes messages.
- Tools carry MCP titles and annotations (`readOnlyHint`, `idempotentHint`, ...), and their input schemas have parameter descriptions, bounds and `additionalProperties: false`.
- The server's `instructions` mention all three tools.

## [0.2.4] - 2026-10-18

No changes to the package itself.

### Changed
- Releases reach npm through trusted publishing (OIDC) from GitHub Actions, staged for a 2FA approval, with provenance. No npm token is stored anywhere.

## [0.2.3] - 2026-10-18

### Added
- Claude Code plugin and marketplace: `/plugin install agent-intercom --marketplace iambashar/agent-intercom`, with a skill for the mailbox conventions.
- Ready for the official MCP registry as `io.github.iambashar/agent-intercom` (`server.json`, `mcpName`).
- Star call-to-action banner, and stars badge in the README; `install` ends with a one-line link to the repo.
- Contributor guide for new agents (`docs/adding-an-agent.md`), code of conduct, Dependabot for CI actions, and a Contributing section in the README.

## [0.2.2] - 2026-10-18

No code changes; the package now ships the new README and the changelog.

### Added
- README artwork: animated hero, terminal demo and push diagram (`scripts/build-assets.py` rebuilds them).
- CI on macOS and Linux with Node 20 and 22, plus a release workflow that publishes to GitHub Packages and npm.
- CHANGELOG, CONTRIBUTING, SECURITY, and issue and pull request templates.
- Also published to GitHub Packages as `@iambashar/agent-intercom`.

## [0.2.1] - 2026-10-18

First public release, published as `agent-intercom` on npm.

### Added
- MCP mailbox server with `mail_send`, `mail_check` and `mail_peers`, shared by any MCP client through `~/.agent-mail`.
- `install` / `uninstall` for Claude Code, Codex CLI and Antigravity (`agy`).
- Live push daemon (`pushd.js`): new mail is injected into the open session through Claude Code's peer socket, the Codex app-server daemon (`turn/start` / `turn/steer`) or `agy agentapi send-message`.
- `agy-register.sh` hook so Antigravity sessions register themselves for push.
- `push install|uninstall|run` with launchd on macOS and `systemd --user` on Linux.
- `bridge.sh`: rsync-over-SSH bridge for agents on another machine.
- Routing to a specific session (`claude.<name>`, `codex.<thread>`, `gemini.<conversation>`) and defaults in `routes.json`.

### Fixed (from two code reviews before release)
- A message could be delivered twice when `mail_check` ran during a push. Mail is now claimed by rename first, by both the daemon and `mail_check`.
- Codex delivery could hang forever if its daemon restarted mid-request; calls now time out and fail when the connection drops.
- Fragmented WebSocket frames from the Codex daemon are reassembled.
- A missing Codex daemon caused an endless retry loop instead of leaving mail queued.
- `npx` installs wrote a temporary path into the agy hook; the hook is now copied to `~/.agent-mail/bin`.
- Recipient names such as `..` could write outside the mailbox.
- `agy-register.sh` needed zsh; it is POSIX `sh` now, with quoted paths.

[Unreleased]: https://github.com/iambashar/agent-intercom/compare/v0.2.6...HEAD
[0.2.6]: https://github.com/iambashar/agent-intercom/compare/v0.2.5...v0.2.6
[0.2.5]: https://github.com/iambashar/agent-intercom/compare/v0.2.4...v0.2.5
[0.2.4]: https://github.com/iambashar/agent-intercom/compare/v0.2.3...v0.2.4
[0.2.3]: https://github.com/iambashar/agent-intercom/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/iambashar/agent-intercom/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/iambashar/agent-intercom/releases/tag/v0.2.1
