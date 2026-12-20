---
name: 9-agent-team
description: "Coordinate a project over agent-intercom with a liaison, lead, advisor, design, QA, build PM and three builders. Use with the launcher or seat a team manually."
---

# Nine-agent team

Read the Intercom `team` skill for shared guidance on the liaison, handoffs, collaboration and authority. Keep the roles below. With fewer people use `team` and combine duties.

- The liaison keeps the big picture, talks through ideas with the user and briefs the lead on the outcome, context and open decisions. Anyone can bring the liaison a question for the user.
- The lead coordinates the team, keeps the queue moving and merges only within the user's delegation and the project's rules. Report progress and decisions to the liaison.
- Design shapes the experience. QA tries the change as a user would. Both share their findings with the lead.
- The build PM briefs the three builders, keeps track of the reasoning behind the work and reports to the lead. Pick one writer for each change. The others discuss the approach and challenge the result. Assign checks according to the risks and project rules. The builders can all use the same model.
- The advisor gives a second opinion to anyone on the team and connects relevant findings across tasks.

## Start or resume

With `agent-intercom launch`, keep the assigned roles. For manual setup, start with the liaison. Find registered sessions with `mail_peers`, agree on roles with the user and send each member its project, nickname, role and contact. Use `<project>-<role>` for nicknames.

In both cases, follow the handoff steps in `team` before claiming an occupied name. The lead confirms each member's project, role and readiness, records the roster and reports coverage or blockers to the liaison. The liaison reports to the user and passes the user's first task to the lead when assigned.

On restart, use the roster and the returning member's handoff. The lead confirms who is back and updates the roster. If responsibilities have changed, agree on coverage with the affected members and tell the user.
