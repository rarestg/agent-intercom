# Contributing

Thanks for helping. agent-intercom stays small on purpose: zero runtime dependencies, Node 20+, plain files.

## Setup

```bash
git clone https://github.com/rarestg/agent-intercom && cd agent-intercom
npm test
```

To try your checkout with real agents and one foreground push daemon, use a mailbox with no other push daemon running.

```bash
node cli.js install --no-push
node cli.js push run
```

## Where things live

| File | What it does |
| --- | --- |
| `server.js` | The MCP stdio server for `mail_send`, `mail_check`, `mail_peers` and `mail_rename` |
| `cli.js` | Commands `install`, `uninstall`, `launch`, `push`, `list`, `clean` and `watch` |
| `launch.js` | Team previews and startup in Herdr |
| `pushd.js` | Watches the mailbox and pushes into live sessions |
| `codex-ws.js` | JSON-RPC client for the Codex app-server daemon |
| `agy-register.sh` | Antigravity session hook and self-registration |
| `bridge.sh` | rsync-over-SSH bridge between machines |
| `scripts/build-assets.py` | Rebuilds the SVG artwork in `docs/assets/` |

## Pull requests

1. Fork, then branch from `main`.
2. Keep each PR to one change, with a test.
3. `npm test` and `npm run lint` must pass. CI runs tests on macOS and Linux with Node 20 and 22, and lint on Linux.
4. Describe how you tested it, especially against a live session if push delivery changed.

## Guidelines

- **No new dependencies.** If something needs a library, open an issue first.
- **Add a test** for every bug fix and behavior change (`test/*.test.js`, `node:test`).
- **Push routes use undocumented CLI internals.** When one breaks after a CLI update, say which CLI version broke it and which version your fix was tested against.
- **Mail must never be lost or delivered twice.** Any change to delivery has to keep the claim-by-rename rule from `docs/live-push.md`.
