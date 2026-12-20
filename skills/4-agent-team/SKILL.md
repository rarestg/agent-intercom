---
name: 4-agent-team
description: "Use when an owner chooses four agent-intercom sessions to work together as liaison, build PM, implementer and reviewer."
---

# Four-agent team

Read the project's instructions. Use its build, review, QA and release rules. Flag any conflict with the assigned roles to the liaison.

- The liaison talks to the owner, dispatches one outcome at a time to the PM and reports results.
- The PM owns scope, reads the diff, decides how much verification is needed and consolidates feedback for the implementer. The PM owns release only when the owner and project authorize it.
- The implementer owns the change, corrections and evidence that it works.
- The reviewer independently challenges the change, tries a different way it could fail and reports concrete findings to the PM.

Confirm the project and each role over Intercom. The implementer and reviewer reply to the PM, who confirms readiness to the liaison. Check for one reachable address per role at startup and after a restart. Stop on missing or duplicate names. Readiness alone authorizes no work or release.

For any task that benefits from fresh eyes, explicitly start a subagent without the current conversation. Give it the goal, relevant sources and constraints. Leave out your preferred conclusion. When the history helps, fork with the conversation. A helper is temporary and takes no standing seat.

The PM assigns each required check once. Reuse results that still apply. Before adding a check, name the failure it could catch that the current evidence misses. Choose the smallest check that would settle it. Run independent checks together where the project permits. Stop when the required checks pass and material risks are covered.
