---
name: 4-agent-team
description: "Work over agent-intercom as a liaison, build PM, implementer and independent reviewer."
---

# Four-agent team

Read the Intercom `team` skill for shared guidance on the liaison, handoffs, collaboration and authority. Keep the roles below. With fewer people use `team` and combine duties.

- The liaison keeps the big picture, turns rough ideas into clear briefs for the PM and carries questions and decisions both ways. Any member can reach the liaison directly.
- The PM coordinates the build, reads the diff, consolidates feedback and releases only within the user's delegation and the project's rules.
- The implementer owns the change, corrections and evidence that it works.
- The reviewer independently challenges the change, tries a different way it could fail and discusses concrete findings with the implementer and PM.

## Start or resume

With `agent-intercom launch`, keep the assigned roles. The nicknames use the project prefix followed by `-liaison`, `-build-pm`, `-builder-gemini` for the implementer and `-builder-claude` for the reviewer. Manual teams can use any model mix. Use `<project>-<role>` with `liaison`, `build-pm`, `implementer` and `reviewer` for a new manual roster. Reuse existing nicknames when replacing members.

Follow the handoff steps in `team` before claiming an occupied name. The PM checks the project, role and readiness with the implementer and reviewer and reports to the liaison. The liaison maintains the roster, confirms coverage with the user and sends the PM the user's first task when assigned. A restart repeats the check for the affected roles.

The PM assigns each required check once. Reuse results that still apply. Before adding a check, name the failure it could catch that the current evidence misses. Choose the smallest check that would settle it. Run independent checks together where the project permits. Stop when the required checks pass and material risks are covered.
