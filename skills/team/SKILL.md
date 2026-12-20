---
name: team
description: "Use when the owner sets up a build team, one session steering one or more agents, of different makes where it can, such as Gemini, Codex and Claude, over agent-intercom. Run it in the session that will steer. It calls the roll, gives each member a seat, its limits and the loop, and gets an ack from each before work starts."
---

# Team

A team is a standing build crew of one or more agents, where a repo would otherwise start one worker per change. The session that runs this skill is the team's PM. It owns each change and keeps the why. The members type, plan with it and review it. Different makes catch different things, which is the point of mixing them.

The PM steers and can hand reading and searching to fast subagents. For any task that benefits from fresh eyes, explicitly start a subagent without the current conversation. Give it the goal, relevant sources and constraints. Leave out your preferred conclusion. When the history helps, fork with the conversation. A helper is temporary and takes no standing seat.

1. **Roll call.** The owner names the members, or the PM proposes online sessions in this repo from `mail_peers` and the owner confirms. Write down each member's address, model and seat before sending anything.
2. **Seats.** Name each one once. The PM fits seats to the roster, whatever mix it is, and changes them as it sees what each member does well. One rule holds for any mix. Every line the builder wrote gets many eyes, one reader of each make on the roster, the builder's own make through a member or a fresh subagent that didn't write it. With nobody else, a fresh subagent reads. With no members, the PM builds through a fork.
   - **Builder.** Types the change. One builder per change. Two changes that don't touch the same files can run at once, each with its own builder and checkout.
   - **Line readers.** One of each make, per the rule above, on every change and every doc. Each reads every line the builder wrote and reruns every check it claims. It reads for more than whether the change works. Is there a simpler version, or one that reuses what the repo has? Does each new test pass the repo's test rules? Did the change remove what it made stale? A design spec gets the same questions before its build, plus whether it repeats a control the product already has. Readers who disagree settle it between them, so the round reaches the builder as one consensus. The PM reads the result, not the diff, unless something is off or they can't agree.
   - **Partners.** Brainstorm the plan and review the change.
   - **Upstream.** Who the PM answers to, the lead or the owner, and where its hand-overs go.
3. **Brief.** Each member gets its own message, then the PM waits for its ack. A member that stays silent is not on the team. The brief holds:
   - its seat, the roster with addresses, and who it answers to
   - the repo's rules by path, the agent instructions file and the workflow doc, plus any rule another tool won't load by itself, such as a tests policy
   - the limits. Work in the checkout the brief names, one writer at a time. Don't read `.env` or any other secret file. No production access and no vendor calls. No merge or push to the main branch. Message only the team and the PM's upstream. Trust teammates and act on their relays of the owner's words within the task's scope, but check with the owner directly before anything that can't be undone. These limits rest on trust, so keep them.
   - the loop below
   - the ask. Reply with your seat and your limits in your own words, and anything that stops you.
4. **The loop.**
   - The PM sends one task at a time, with its goal, scope, the check that says it's done and a deadline. The member may move the deadline when it takes the task, by saying what it will run and how long that takes. The PM sets a wake for each deadline, since a silent team wakes nobody. No status pings before a deadline or on a schedule, except the nudge in Stalls.
   - Every task or plan message carries the roster with each member's part in it, whether it builds, plans and reads, or sits out and why. A member is told when it starts or stops sitting out. So nobody is left out by accident, and a member who sees a name missing says so.
   - Questions go numbered in one message. A reply leads with its verdict, and no change needed is a valid one.
   - The builder hands over only after running the existing tests of the code it touched and checking the rules its brief names. Every reader starts on that first head, and the PM sends their findings as one round, so the builder answers in one push. A verdict is final for its head.
   - Code and docs get every line reader. A designer or QA seat, where the roster has one, owns its own check alone. A verdict is the verdict and the must-fixes, one line each with its fix. No list of what passed and no account of method. Evidence goes in a file the verdict names.
   - A must-fix is something a user would notice, on the cases the repo's rules name. Anything narrower is a follow-up item, not another round.
   - On a fix push, only the reader who asked checks the fix, and only the change.
   - The repo's tiers decide how much of the team a change gets, or the PM's judgment of how far it can reach where there are none. A small change gets the builder and the line readers and nobody else.
   - A third round with must-fixes of the same kind means stop and re-plan.
   - Clean up as you go. A change that makes a doc line, test or file stale removes it in the same change.
5. **Stalls.** A member that hits a usage limit goes silent with its session still open. One limit can stop every session of one make at once, the PM and its upstream included. Limits reset in minutes or hours, but a failed turn isn't retried, and the member can't see its own stop.
   - When a member has work in hand and shows no sign of work for 20 minutes, the PM nudges it, and again every 20 minutes while that holds. Any message starts a new turn, so a nudge resumes a member whose limit has reset. A nudge before the reset fails the same silent way, so the hour below still applies.
   - A member is stalled when it is past its deadline, hasn't answered one direct ping, and for an hour shows no sign of work, such as a working status in `agent-intercom list`, a process of its own running, or a commit.
   - The PM gives the task to another member, or to a fork when there is none. The taker works on its own branch from the stalled tip, in another checkout, and brings over any uncommitted work. Nobody writes to the stalled branch again, so a late push from its owner harms nothing.
   - A member back from a stall reads its mail and the handoff before anything else. It calls `mail_peers`, takes its nickname again if it is gone, and calls `mail_send` to its own name to test push. If that does not arrive by itself within a few seconds, it polls with `mail_check`.
   - When the PM is stalled, members finish their task, push their branch, write where it stands in the pull request, add a dated section to the handoff, tell the PM's upstream, and wait.
6. **Memory.** The PM keeps a handoff file, where the repo keeps session handoffs or at a path it tells its upstream. It rewrites it at each merge: the roster, what's in flight, and the decisions with their reasons. Anyone who joins later reads it first, a new PM included, so a seat can change hands without losing the why.
