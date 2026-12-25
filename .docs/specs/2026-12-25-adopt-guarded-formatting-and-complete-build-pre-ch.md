# Guarded formatting and complete BUILD diagnostics

**Status:** Approved

## Problem and Background
Four of fifteen halted features on December 14 needed formatting alone. A fifth spent a retry on December 15. One formatting failure hid errors in four test files. The issue is #3852.

## Goals and Non-Goals
Complete valid work without operator formatting and make all independent static failures visible together. Preserve write ownership and verification requirements. Do not change delivery order or authorize edits to earlier work.

## Users and Personas
Project maintainers define automation. Operators monitor completion, and builders repair genuine failures.

## Functional Requirements
- FR-1 Project automation and its static checks can use the same verified comparison point for a feature or active child. An unverified comparison must never authorize wider edits.
- FR-2 This repository automatically corrects eligible formatting before validating either completion path. Formatting alone consumes no retry, manual formatting or halt.
- FR-3 A syntax error prevents all automatic formatting edits in that pass and remains visible to validation.
- FR-4 The operator sees every failing independent stage for formatting, production typing and test typing in one pre-check result. Successful stages are excluded.
- FR-5 A genuine type failure continues to block completion and returns work to BUILD under the existing retry limit. A successful pre-check alone cannot satisfy aggregate verification.

## Non-Functional Requirements
Preserve current limits on execution time, diagnostic size, automated commits and recovery. Maintain compatibility for projects without these automations.

## Acceptance Criteria and Success Metrics
Zero manual formatting actions and zero additional attempts on eligible formatting-only examples. Mixed syntax and type failures identify all three failing stages with no partial edit. Stacked children never rewrite inherited files outside their work.

## Scope
In scope are shared comparison context and local adoption. Out of scope are new approval mechanisms, unrelated project policy and changing aggregate selection.

## Key Decisions and Rationale
Use the operator-approved medium approach. A repository-wide correction could change a previous child's work. The current child owns only its changes.

## Dependencies
Existing guarded project commands and independent pre-check reporting are available on main.

## Open Questions
None.
