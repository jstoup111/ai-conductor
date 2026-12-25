# PRD: Keep shared memory and local run state out of commits (#3708)

**Date:** 2026-12-24
**Status:** Approved

## Problem / Background

Two November changes merged project memory into the default branch. Checkouts could replace the shared memory link with a local directory. One feature stopped twice over the resulting cleanup. A separate feature committed its live task records. Replaying that history later erased local progress three times. Ignoring these files by default has proved insufficient.

## Goals & Non-Goals

**Goals**
- Keep local state out of new commits by catching mistakes at their source and identifying all affected paths.
- Give maintainers and agents the same protection during everyday and managed development.

**Non-Goals**
- Repairing past commits, reconstructing evidence or changing rebase behavior.
- Controlling copies of the repository outside the registered project or preventing deliberate removal of local controls.

## Users / Personas

- An operator commits from an ordinary checkout, directly or while using an interactive skill.
- An agent commits in an isolated feature checkout, including a child of a larger change.
- A consumer project maintainer expects existing project checks to remain effective.

## Functional Requirements

- **FR-1:** Refuse a commit that stages either reserved project root or any descendant, including an explicitly forced addition, a replacement, a removal, or a rename in either direction. Keep the previous revision intact and identify every offending path even in a mixed change.
- **FR-2:** Permit otherwise valid work outside the reserved roots, including similar names. A refusal leaves the proposed edits available for correction.
- **FR-3:** Apply the same rule to operators and agents in the primary checkout, existing and future linked checkouts, and managed checkouts of a registered project. Direct skill work and commits outside an active build receive the same protection.
- **FR-4:** Retain the existing explicit engine bookkeeping exemption. Ordinary work gains no exemption from its author, phase, branch or use of force staging.
- **FR-5:** Preserve existing project checks and their ability to reject work, including when a project selects its own location for checks. Adoption and repeat adoption leave those checks intact without duplicate invocations.
- **FR-6:** Give new, existing and scaffolded consumer projects the same protection. Report any inability to activate it with the affected location and a corrective action. Leave existing checks usable and never report incomplete activation as successful.

## Non-Functional Requirements

- Keep the decision local and independent of model provider, interactive session and network availability. Preserve the existing protection for approved design artifacts and stacked work.
- Keep diagnostics confined to path names and corrective guidance. Do not expose the contents of runtime state.

## Acceptance Criteria / Success Metrics

The incident paths are refused before a new revision appears in each supported checkout. Correcting the selection permits a normal commit. Existing project refusals still stop a clean-looking change. Authorized bookkeeping continues to work. Repeating adoption yields one effective protection and one invocation of each applicable existing check.

## Scope

### In Scope
The two reserved project roots in registered projects, including the harness itself. Adoption includes current installations and consumer updates.

### Out of Scope
Unregistered repositories, unrelated nested project data, global developer policy changes and historical cleanup.

## Key Decisions & Rationale

The operator selected full checkout coverage. A guard limited to managed builds would miss everyday work. Preserving the project's existing checks is part of successful adoption.

## Dependencies

Git and the project's existing reserved roots, `.memory` and `.pipeline`, including the shared memory link. Existing authorized bookkeeping carries `CONDUCT_ENGINE_COMMIT=1`.

## Open Questions

None for product scope.
