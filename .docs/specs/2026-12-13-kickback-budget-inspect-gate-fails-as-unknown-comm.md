# PRD: Explain incorrect recovery budget requests

**Date:** 2026-12-13
**Status:** Approved

## Problem / Background
An operator recovering two halted features tried to select a single gate during budget inspection. The tool claimed the entire command was unknown and suggested starting an unrelated workflow. The operator had to inspect source code to work out which argument to remove.

## Goals & Non-Goals
Help operators correct a request directly from the refusal. Keep the budget policy and available operations unchanged.

## Users / Personas
Operators inspecting a halted feature or authorizing further repairs.

## Functional Requirements
- **FR-1:** Inspection with a gate selector fails and identifies the unsupported option. Help makes clear that only adjustments select a gate.
- **FR-2:** For any malformed budget request, identify an offending argument or missing input and explain the problem without claiming the command is unknown or suggesting an unrelated workflow.
- **FR-3:** Valid inspection, adjustment and help requests retain their existing behavior, including authorization checks and outcomes, apart from the help clarification.

## Non-Functional Requirements
Refuse malformed requests before they change budget or recovery state.

## Acceptance Criteria / Success Metrics
The reported interaction identifies the selector. Each invalid-input category yields a specific refusal. Existing valid recovery operations still work.

## Scope
### In Scope
Argument diagnostics and operator guidance for budget inspection, increases and resets.
### Out of Scope
New filters, changes to budget accounting, and diagnostics for unrelated operations.

## Key Decisions & Rationale
Inspection remains an overview. Naming the rejected option corrects the misunderstanding and avoids changing the data operators see.

## Dependencies
The existing operator recovery interface reserves gate selection for increases and resets.

## Open Questions
None.
