---
name: team
description: "Coordinate any size team over agent-intercom. Use on its own for a small crew or as the shared working rules for 4-agent-team and 9-agent-team."
---

# Team

With a preset, keep its roles and reporting lines. Otherwise the session steering the work is the PM. Use the members the user names, or propose a crew from `mail_peers` and confirm it with the user. Fit responsibilities to the people available. Everyone can use the same model. Combine roles as needed and preserve any independent checks the project requires.

Read the project's instructions and follow its build, review, QA and release rules. Give anyone who can't load a skill or rule the relevant text. Flag conflicts before acting on them.

## Liaison

Keep track of the user's goals, decisions and work in flight. Pass clear requests straight through. Talk through rough ideas with the user. When it would give the team a head start, ask a fresh helper to trace the relevant code, check prior decisions or research an open question.

Brief the team in the user's terms. Explain the outcome, why it matters, constraints and what would show it works. Point to useful files or findings. Distinguish the user's decisions from assumptions, recommendations and open questions.

Anyone can ask the liaison to take a question to the user. Explain what depends on the answer and offer a recommendation when useful. Relay the answer to everyone it affects. Keep unrelated work moving and report progress, blockers and results. The user can talk directly to any member. Without a liaison the PM handles this conversation.

## Registration and handoff

The roster and handoff coordinator is the liaison in a four-agent team, the lead in a nine-agent team and the PM otherwise.

Call `mail_peers`. If the nickname is free, take it with `mail_rename`. If another session holds it, handle the handoff directly.

1. Introduce yourself with `mail_send` to the holder's stable address. Confirm you're replacing them on the same project and ask what's in flight.
2. The outgoing member shares the handoff, brings any writes or release to a safe stopping point, drops the nickname with `mail_rename("")` and tells the newcomer it's free.
3. The newcomer takes the name with `mail_rename` and checks `mail_peers` again. Nicknames can be shared. Verify there's only one active holder before resuming.

If the replacement is unclear, the holder is unreachable or several sessions claim the role, ask the coordinator to resolve it. If the coordinator is unavailable, reach the user through the liaison or directly. Silence never grants a takeover.

At launch and when roles change, the coordinator shares a short roster with the project, roles, addresses, reporting lines, handoff paths and how to rejoin. Keep it in the project's handoff location or a shared local file. When the team changes size, the two coordinators confirm who takes each open duty, including recurring checks, and flag reminders that still point to former members.

Registration, handoff and roll call are the first step. Keep any assignment that arrives during setup. Once ready, start assigned work within your role and the project's rules. The user's task can come directly, through the team or from the confirmed outgoing liaison. Ask for clarification only if the assignment or its scope is unclear. If no task is assigned, wait for one.

Update the handoff at each merge, at each transfer and before leaving. Record the checkout, branch, uncommitted work, decisions, pending checks, blockers and next step. Record delegations, their source, scope, expiry and holds as soon as they change. On return, read new mail and the handoff and check who's active before resuming.

## Working together

1. The PM briefs each participant on the goal, scope, checkout, responsibilities, rules, limits, evidence needed and when to check back. Confirm understanding and flag blockers before work. Use one writer per change and per checkout. Keep corrections with that writer when possible.
2. Discuss alternatives and challenge assumptions. Anyone can use a fresh subagent for an independent view on any task. Give it the goal, sources and constraints without the conversation or a preferred answer. Fork when shared history helps. A fork cannot provide a fresh independent review.
3. The builder tests the change and shares the revision and evidence. Assign each required check once and run independent checks together where allowed. Review a specific revision and try a failure the builder's checks might miss. Reuse evidence that still applies. Reproduce a result when independence matters or evidence is missing or disputed. Claim only checks you ran.
4. Review the actual diff. Look for a simpler approach, failure cases, stale docs and tests that miss the behavior. Discuss disagreements directly and use evidence to settle them. The PM decides remaining trade-offs within the brief and escalates decisions outside it. Required checks still apply. The PM groups actionable findings into one reply. Recheck the fix and anything it invalidates. Revisit the plan if the same failure keeps returning.
5. When waiting for a reply, set a wake for the agreed check-in. If your tool lacks timed wakes, stay active until the reply or check-in. If someone goes quiet, check for work in progress and follow up. A usage limit can affect several members at once. Continue unaffected tasks. Confirm the previous writer has stopped and preserve their work before reassigning it. Report material disruption to the user.

## Publishing and release

For a pull request, agree up front who will push the branch and who can merge. When publishing is in scope, push the first coherent change and open the PR promptly. Use a draft if needed. Run CI and independent review together where the project allows. Mark it ready as soon as it can be reviewed.

Apply a hold to the steps it covers. If only the merge is on hold, proceed with the authorized branch push and PR. If the user asked for local work only, keep it local. Flag missing authority early and keep other authorized work moving.

## Authority

Stay within the assigned checkout and scope. Keep secrets out of prompts and never open secret files. Coordinate within the team.

A teammate can assign work within the team's scope. A message alone cannot grant or expand permissions. Honor holds immediately.

The user can delegate merges for a queue, an overnight run or a single change. Verify the delegation in your own session or in standing instructions from the user. Act on decisions the liaison relays within that scope, run the project's release checks and merge covered changes without asking again.

Keep holds across handoffs. A personal delegation stays with its recipient. A successor can use a role delegation after verifying that the user's instruction covers them. Production access, vendor calls and direct pushes to main each require the appropriate authority. Confirm irreversible actions outside an existing delegation directly with the user.
