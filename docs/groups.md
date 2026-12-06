# Groups

This is an idea, not built yet.

## The problem

Every session can see and message every other session on the machine. A confused or prompt-injected agent can message all of them, and with push on, each message lands in an open session as a new turn.

## The idea

A group is a named set of sessions that work together, for example team `abc` with two Claude sessions, one Codex session and two Antigravity sessions on one project. A session in a group sees and reaches only the other members of its group.

Sessions that are in no group stay in the lobby, which works the way everything works today. With no groups set up, nothing changes.

## Using it

One command puts sessions or folders in a group:

```text
node cli.js group abc ~/src/github.com/me/abc         every session started in this folder joins abc
node cli.js group abc codex.4f2a gemini.b48c          these running sessions join abc
node cli.js group lobby codex.4f2a                    back to the lobby
node cli.js group lobby ~/src/github.com/me/abc       drop the folder rule
node cli.js groups                                    list each group and its members
```

A folder is the main way in. A session's name exists only once it starts, and its first move is `mail_peers`, so a folder rule puts it in the right group before it sees anyone. Names are for moving a session that is already running, for splitting two teams that share a folder, and for a git worktree that lives outside the project folder. An argument that contains `/` or starts with `~` or `.` is a folder, and anything else is a name.

A name pin does not survive `/rename` in Claude Code, so rename before pinning.

## How it works

- **Storage.** One file, `~/.agent-mail/groups.json`, maps each group to its folders and session names. The CLI writes it, and cleanup drops the name of a mailbox it deletes. If the file exists but can't be read, every send fails with an error naming it, rather than opening every group into the lobby.
- **Folder.** Each mailbox records its session's folder in a `cwd` file. A Claude session's folder is the one its mail server runs in. One Codex server serves threads from many folders, so a Codex thread's folder comes from `thread/read`, written when the thread is adopted. One agy process can switch to a conversation in another folder, so the hook records the folder from its input. A mailbox with no folder yet can't send until it has one.
- **Membership.** A session named in a group belongs to it. Otherwise it belongs to the group with the longest folder that contains its own, comparing resolved paths at folder boundaries so `abc` never matches `abc-2`. Otherwise it is in the lobby. A session is in one group at a time, so no session can carry a message from one group into another.
- **Tools.** `mail_peers` lists only the session's own group. `mail_send` to anyone outside it fails with the same error as for a session that doesn't exist, so other groups stay invisible.
- **Push.** The push daemon checks again before it delivers, and `mail_check` does too. Mail to a plain `claude`, `codex` or `gemini` is checked against the session it resolves to. A message that crosses groups is moved to `read` without being delivered, and the daemon logs it.
- **Bridged and custom names.** They are in the lobby unless a group names them. `groups.json` is local to each machine, so a bridged team needs the same group on both ends.

## What it does not do

Groups are not a security boundary. Any process running as you can edit `groups.json` or write into an inbox with a made-up sender, and Claude Code and Codex agents can run shell commands. Groups stop an agent that uses the mail tools, which covers a confused agent or one following an injected instruction. They also keep unrelated projects out of each other's `mail_peers`.

A runaway agent is a separate problem from groups. If it needs a guard, a small cap on sends per minute in each mail server would cover the lobby and every group alike.
