# Bounded auth recovery

**Last updated:** 2026-12-13
**Scope:** Proposed handling of repeated authentication failures after a recovered credential, for the serial step loop and the validation-group join in #3689.

```mermaid
sequenceDiagram
    participant C as Conductor (serial loop or group join)
    participant R as Auth recovery (park and readiness check)
    participant P as Provider invocation
    participant H as Halt marker and loop-halt event
    C->>P: Dispatch step or group member
    P-->>C: Authentication failure
    loop Until a non-auth result or the bound is reached
        C->>R: Park on the failed provider and auth source
        alt Credential does not recover before the timeout
            R-->>C: Halt (existing timeout wording)
            C->>H: Write needs-human halt
        else Probe failed
            R-->>C: One real trial (existing rule)
        else Recovered
            R-->>C: Recovered
            C->>C: Check consecutive contradicted recoveries for this provider and source
            alt Three already counted
                C->>H: Write needs-human halt naming provider and auth source
            else Fewer than three
                C->>P: Redispatch the same step or member
                alt Authentication fails again
                    P-->>C: Authentication failure
                    C->>C: Count one contradicted recovery
                else Any other result
                    P-->>C: Success or non-auth failure
                    C->>C: Reset the count and continue ordinary handling
                end
            end
        end
    end
```

The conductor owns the count. Auth recovery still reports only whether the credential source looks ready, timed out or needs one trial. A recovered credential that a real invocation rejects is the new case. Three in a row for one provider and auth source end the run with a halt the operator can act on.

The count lives in the running conductor. A halt ends that run, so a restart begins a new count and reaches the same bound again if the credential is still dead. Completed steps keep their recorded results, so clearing the halt resumes at the stopped step. The group join records members that passed in the halted round before it stops, so only the stopped member runs again.

## Change log

2026-12-13 — Added the proposed bounded recovery flow for #3689.
