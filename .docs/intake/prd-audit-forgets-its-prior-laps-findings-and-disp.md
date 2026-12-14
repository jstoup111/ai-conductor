# Intake origin: prd-audit-forgets-its-prior-laps-findings-and-disp

Source-Ref: jstoup111/ai-conductor#2440
Owner: jstoup111

## Desired outcome

- PRD audit persists each lap's findings, both criterion findings and NC findings, together with their dispositions and the repair attempts made for them, durably across laps and restarts.
- The next PRD-audit lap receives that history as bounded, engine-owned input with one contract for Claude and Codex.
- Carrying history does not change what the gate decides on its own. Reconciliation is #3126.
- PRD audit keeps its requirement/criterion authority; history from other gates does not grant approval here.
