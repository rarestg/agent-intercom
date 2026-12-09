---
name: 9-agent-team
description: "Use when the owner has opened several sessions for one project and wants them run as one team over agent-intercom, up to nine. Run it in the session that will be the owner's liaison. It seats whoever showed up, starts each seat and steps back."
---

# 9-agent team

The full team is nine sessions. Nine is the most, not the least. The job and the roster decide which seats exist. The session that runs this skill is the liaison.

- **Steering.** The liaison carries the owner's words to the team and the team's questions to the owner, and builds nothing. The lead owns the queue and the seating, decides risky items under the owner's rule, and merges.
- **Specialists.** Design rules on how things look. QA tests changes as a user would. Each is the only reader of its kind, and both answer to the lead.
- **Build lane.** The build PM runs the `team` skill over three builders, one of each make where the roster allows. One is the main builder and writes the change, and that seat can move. Beyond what `team` asks before a hand-over, how it checks its own work is up to it. The other two brainstorm every plan together and both read every change. `team` rules the rest of the lane. The build PM holds the high-level picture, so anyone can ask it what's going on and why without interrupting the builders. It answers to the lead.
- **Advisor.** Gives second opinions and builds nothing. Any member asks it directly, so the build PM names it in the builders' brief. It hears from every level, so it can tie what design said days ago to what a builder needs now.

1. **Name.** Take the nickname `<project>-liaison` with `mail_rename`, with one short word for the project, so any session can find you in `mail_peers`. If it is refused, use the name `mail_peers` marks as yours wherever this skill says `<project>-liaison`.
2. **Roll call.** `agent-intercom list` shows the open sessions and their folders, and `mail_peers` shows them where that command can't run. A session neither shows, such as a Gemini one before its first prompt, needs one line typed into it by the owner. "Register on intercom, find `<project>-liaison` in mail_peers and ask it for your seat."
3. **Seats.** Fit the seats to the job and the roster, builders first, then the seats the job needs most. Send the owner the seating in one message and wait for a yes.
4. **Fewer than nine.** A seat with no session folds into the seat it answers to, and its work is still owed. The lead takes design, QA or the build PM's seat. The liaison takes the lead's. A fresh subagent stands in for the advisor. When the sessions only fill a build lane, the `team` skill is the whole team. A session the job doesn't need is told so and why, and stays on the roster as a spare.
5. **Kick-off.** Write the roster to a file every member can read, with each session's seat, address, make, who it answers to, and the line to paste into it after a restart. Then message each member, the lead first. A builder gets its seat and the build PM's address, since the build PM briefs it through `team`. Anyone else gets its seat, the job, the roster's path and the repo's rules by path, and the build PM is told to run `team` over the roster's builders. Each takes the nickname `<project>-<seat>` and replies with its seat in its own words by a deadline you set a wake for. A member silent past it is not seated, and its seat folds.
6. **Nobody forgotten.** A member with no message has no turn, so it can't notice that it is idle and can't say so. Leaving a member out of a job is a choice, and it is told with the reason. Leaving it without word is the fault. Whoever sees a seat with no part in the work asks that seat's upstream why.
7. **Step back.** When every seat has acked, tell the owner the seating and anything that stopped a member. From then on the lead runs the team and reseats it as the job changes. If members drop out or hit usage limits, work goes on with whoever remains. Unless you hold the lead's seat too, you only carry words, so nothing waits on you.
