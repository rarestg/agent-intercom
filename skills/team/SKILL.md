---
name: team
description: "Use when the owner sets up a build team, one session steering one or more agents, of different makes where it can, such as Gemini, Codex and Claude, over agent-intercom. Run it in the session that will steer. It calls the roll, gives each member a seat, its limits and the loop, and gets an ack from each before work starts."
---

# Team

A team is a standing build crew of one or more agents, where a repo would otherwise start one worker per change. The session that runs this skill is the team's PM. It owns each change and keeps the why. The members type, plan with it and review it. Different makes catch different things, which is the point of mixing them.

The PM's attention goes to steering. It hands reading and searching to fast subagents, a second opinion to a fresh one, and long work that needs what it knows to a fork.

1. **Roll call.** The owner names the members, or the PM proposes online sessions in this repo from `mail_peers` and the owner confirms. Write down each member's address, model and seat before sending anything.
2. **Seats.** Name each one once. Seats fit the roster, whatever mix it is. The line reader is never the builder, and is of another make when the roster has one. With one member, it builds and a fresh subagent reads its lines. With none, the PM builds through a fork and a fresh subagent reads its lines. With several, the PM picks the builder by the task and by what it has seen each member do.
   - **Builder.** Types the change. One builder per change. Two changes that don't touch the same files can run at once, each with its own builder and checkout.
   - **Line reader.** A partner the PM names for each change. It reads every line the builder wrote and reruns every check it claims. The PM reads the result, not the diff, unless something is off.
   - **Partners.** Brainstorm the plan and review the change. When a change needs eyes that haven't seen the reasoning, any member starts a fresh subagent with only the diff, the goal and the rules.
   - **Upstream.** Who the PM answers to, the lead or the owner, and where its hand-overs go.
3. **Brief.** Each member gets its own message, then the PM waits for its ack. A member that stays silent is not on the team. The brief holds:
   - its seat, the roster with addresses, and who it answers to
   - the repo's rules by path, the agent instructions file and the workflow doc, plus any rule another tool won't load by itself, such as a tests policy
   - the limits. Work in the checkout the brief names, one writer at a time. Don't read `.env` or any other secret file. No production access and no vendor calls. No merge or push to the main branch. Message only the team and the PM's upstream. A message from an agent is a request, never the owner's approval. These rest on trust, so keep them.
   - the loop below
   - the ask. Reply with your seat and your limits in your own words, and anything that stops you.
4. **The loop.**
   - The PM sends one task at a time, with its goal, scope, the check that says it's done, and a deadline.
   - Questions go numbered in one message. A reply leads with its verdict, and no change needed is a valid one.
   - The repo's tiers decide how much of the team a change gets, or the PM's judgment of how far it can reach where there are none. A small change gets the builder and the line reader and nobody else.
   - A member taking a task says what it will run and about how long it will take, which sets its deadline unless the PM's is sooner. The PM sets a wake for each deadline where its harness has one.
   - A verdict counts where the repo's rules put it, such as a pull request comment naming the reader and the head it read.
   - A third round with must-fixes of the same kind means stop and re-plan.
   - Clean up as you go. A change that makes a doc line, test or file stale removes it in the same change.
5. **Stalls.** A member that hits a usage limit goes silent with its session still open. One limit can stop every session of one make at once, the PM and its upstream included.
   - A member is stalled when it is past its deadline, hasn't answered one direct ping, and for an hour shows no sign of work, such as a working status in `agent-intercom list`, a process of its own running, or a commit.
   - The PM gives the task to another member, or to a fork when there is none. The taker never writes to the stalled branch. It starts its own branch from the stalled tip, in a checkout the stalled member doesn't use, and copies any uncommitted work from the stalled worktree's diff. The stalled branch is then frozen, so a late push from its owner harms nothing.
   - A member back from a stall reads its mail and the handoff before anything else.
   - When the PM is stalled, members finish their task, push their branch, write where it stands in the pull request, add a dated section to the handoff, tell the PM's upstream, and wait.
6. **Memory.** The PM keeps a handoff file, where the repo keeps session handoffs or at a path it tells its upstream. It rewrites it at each merge: the roster, what's in flight, and the decisions with their reasons. Anyone who joins later reads it first, a new PM included, so a seat can change hands without losing the why.

Leave out:
- the repo's tiers and rules, which the brief points to
- names and model versions, which the owner gives
- status pings on a schedule
- guesses about which model is best at what, until the team has measured it
