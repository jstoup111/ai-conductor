# PRD audit finding reconciliation

## Diagram

```mermaid
flowchart TD
  H["Admitted audit history"] --> P["Bounded audit input"]
  W["Existing widening decisions and cases"] --> P
  P --> R["Current audit reviewer"]
  R --> V["Validate grades and source links"]
  V -->|invalid| F["Record diagnostic and block"]
  V -->|valid| L["Persist verdict and lap with reasons"]
  L --> H
  L --> A["Existing scope and repair checks"]
  W --> A
  A -->|same obligation| B["Reuse authorized work or halt"]
  A -->|new or changed| C["Ordinary admission rules"]
```

## Legend

Arrows carry evidence between existing owners. Only a subsequent audit consumes the updated history. Operator approval comes from the widening authority. An unresolved identity cannot authorize work.

## Change Log

2026-12-25 · Initial component flow for #3126.
