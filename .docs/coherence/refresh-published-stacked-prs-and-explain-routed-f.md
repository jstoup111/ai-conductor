# Coherence for #3269

The independent checks use temporary local Git, guarded test adapters and reproducible fixtures. Each outcome is verifiable in the change. The cited decision obligations preserve existing refusal paths except for the approved intact routed repair. No waiver is needed.

| Row class | Cited id(s) | Counterpart id(s) | Verdict | Quote / Notes |
| --- | --- | --- | --- | --- |
| outcome | outcome-1 | story-6, story-7, story-8, story-16 | covered | When a routed fix changes an already-published child, that child's PR gets a comment saying what changed and why: the finding, and the routing decision that placed it there. |
| outcome | outcome-2 | story-6, story-8 | covered | The comment is posted once per routed fix. A resumed or retried routing does not post duplicates. |
| outcome | outcome-3 | story-4, story-6, story-16 | covered | Children that were not changed get no comment. Unpublished children and single-PR features see no comments. |
| outcome | outcome-4 | story-9, story-10 | covered | The comment goes through the guarded GitHub operation path and appears in the operation audit. |
| fr | fr-1 | story-15 | covered | Only an intact, eligible published stack can accept a routed correction. Name a blocking member or unresolved placement before allowing unsafe changes. |
| fr | fr-2 | story-13, story-14 | covered | Reopen the affected feature for an authorized correction and stop redispatching it after all pending work is complete. |
| fr | fr-3 | story-11, story-12 | covered | Preserve completed work across restack interruption. A conflict, failed check or ambiguous recovery prevents unsafe publication. |
| fr | fr-4 | story-1, story-2, story-3, story-5 | covered | Publish verified corrections in parent order and resume after interruption without repeating successful updates, overwriting external work or moving an advanced branch backward. |
| fr | fr-5 | story-6, story-7 | covered | Explain each affected reviewable change on its published child pull request, identifying the change, finding or operator reason and why the repair was placed there. |
| fr | fr-6 | story-8 | covered | Deliver each explanation once across retries, interruption and later repairs. Withhold completion while a required explanation is outstanding. |
| fr | fr-7 | story-4, story-16 | covered | Keep unchanged, abandoned, unpublished and single-request cases quiet. Preserve ordinary operation and unrelated publication restrictions. |
| fr | fr-8 | story-9, story-10 | covered | Guard each comment for its intended pull request and make successful updates and explanations auditable, including recovered successes. |
| story | story-1 | task-1 | covered | Preserve repair evidence |
| story | story-2 | task-2 | covered | Avoid backward publication |
| story | story-3 | task-3 | covered | Constrain branch updates |
| story | story-4 | task-4 | covered | Preserve ordinary publication |
| story | story-5 | task-5 | covered | Resume in parent order |
| story | story-6 | task-6 | covered | Attribute each changed diff |
| story | story-7 | task-7 | covered | Explain the decision |
| story | story-8 | task-8 | covered | Recover delivery |
| story | story-9 | task-9 | covered | Enforce operation ownership |
| story | story-10 | task-10 | covered | Replay missing audit evidence |
| story | story-11 | task-11 | covered | Journal refresh authority |
| story | story-12 | task-12 | covered | Reconcile interrupted restacks |
| story | story-13 | task-13 | covered | Resume outstanding work only |
| story | story-14 | task-14 | covered | Revalidate before FINISH |
| story | story-15 | task-15 | covered | Admit eligible host repairs |
| story | story-16 | task-16 | covered | Activate only eligible exits |
| task | task-1 | story-1 | covered | stack-refresh-ledger ref reader |
| task | task-2 | story-2 | covered | refresh pending classifier with local Git |
| task | task-3 | story-3 | covered | executeRemoteGit with an isolated bare remote |
| task | task-4 | story-4 | covered | production FINISH observation and existing N=1 golden tests |
| task | task-5 | story-5 | covered | FINISH production transition using local Git and fake PR responses |
| task | task-6 | story-6 | covered | routedCommentTargets on real parent and child commits |
| task | task-7 | story-7 | covered | rendered routed-fix-comment bodies |
| task | task-8 | story-8 | covered | production FINISH with guarded GitHub fake |
| task | task-9 | story-9 | covered | FINISH through executeGithubOperation and the invocation audit |
| task | task-10 | story-10 | covered | production FINISH through EventPersister and persisted event lines |
| task | task-11 | story-11 | covered | routed exit and teardown with local Git |
| task | task-12 | story-12 | covered | stack preflight invoking actual journal recovery |
| task | task-13 | story-13 | covered | daemon backlog through claims and re-kick |
| task | task-14 | story-14 | covered | Conductor leaf return through FINISH |
| task | task-15 | story-15 | covered | route admission and stack land under the dispatch lease |
| task | task-16 | story-16 | covered | production routing matrix and Conductor through FINISH |
| adr | adr-2026-10-17-stacked-feature-publication-as-native-stack | story-3, story-4, story-5, story-16 | covered | Preserve existing publication lifecycle and gate only the authorized exception. |
| adr | adr-2026-10-12-routed-whole-feature-repair | story-11, story-12, story-14, story-15 | covered | Verify routed exit and revalidation with unchanged single-PR paths. |
| adr | adr-2026-10-24-operator-route-round-for-closed-stacked-children | story-11, story-14, story-15, story-16 | covered | Allow eligible land, retain rewind refusal, no new obligation on abandonment. |
| adr | adr-2026-12-25-published-routed-refresh | story-1, story-2, story-3, story-4, story-5, story-6, story-7, story-8, story-9, story-10, story-11, story-12, story-13, story-14, story-15, story-16 | covered | Verify authority, restart, reviewer targeting and restricted activation. |

## Acceptance criteria

| Row class | Criterion | Task ids | Verdict | Done when quote | Disposition |
| --- | --- | --- | --- | --- | --- |
| criterion | Story 1 happy: Given successive repairs on different children, when state is read after restart, then both original ranges and unpaid explanations survive. | task-1 | covered | both original ranges and unpaid explanations survive | diff-local |
| criterion | Story 1 negative: Given a malformed blob, reused slug or concurrent write, when a writer claims the repair, then the claim fails without replacing stored state. | task-1 | covered | the claim fails without replacing stored state | diff-local |
| criterion | Story 2 happy: Given a receipt equal to or descending from the target, when pending updates are listed, then the member has no pending push. | task-2 | covered | the member has no pending push | diff-local |
| criterion | Story 2 negative: Given an unrelated receipt other than the original lease or unknown ancestry, when pending work is checked, then publication is blocked for that member. | task-2 | covered | publication is blocked for that member | diff-local |
| criterion | Story 3 happy: Given intact members and a verified repair, when FINISH requests the authorized rewrite, then only the intended branch advances under the exact prior lease. | task-3 | covered | only the intended branch advances under the exact prior lease | diff-local |
| criterion | Story 3 negative: Given missing authorization, wrong target, changed sibling or race at push, when a rewrite is attempted, then the update is refused and external edits remain intact. | task-3 | covered | the update is refused and external edits remain intact | diff-local |
| criterion | Story 3 negative: Given active, deferred or unreadable leaf work after a settings change, when a refresh is requested, then the #3860 refusal precedes any push. | task-3 | covered | the #3860 refusal precedes any push | diff-local |
| criterion | Story 4 happy: Given a single PR including a remediated one, when FINISH runs, then Git arguments and rendered output remain byte-identical and there is no routed comment. | task-4 | covered | Git arguments and rendered output remain byte-identical and there is no routed comment | diff-local |
| criterion | Story 4 negative: Given an unpublished or torn-down stack, when FINISH runs, then no refresh or routed comment occurs. | task-4 | covered | no refresh or routed comment occurs | diff-local |
| criterion | Story 5 happy: Given a gated three-member repair interrupted after the first push, when publication resumes, then only remaining changed members push in parent order with the leaf last and assembly is verified before comments. | task-5 | covered | only remaining changed members push in parent order with the leaf last and assembly is verified before comments | diff-local |
| criterion | Story 5 happy: Given a completed remote push with matching intent but missing receipt, when publication resumes, then the receipt is adopted without repeating the push. | task-5 | covered | the receipt is adopted without repeating the push | diff-local |
| criterion | Story 5 negative: Given a newer confirmed descendant receipt, when publication resumes, then the branch never moves backward and that member is never pushed again. | task-5 | covered | the branch never moves backward and that member is never pushed again | diff-local |
| criterion | Story 5 negative: Given a diverged tip, stale intent, lease refusal or failed membership verification, when FINISH reaches the unsafe step, then it names the member and issues no further push, comment or outcome. | task-5 | covered | it names the member and issues no further push, comment or outcome | diff-local |
| criterion | Story 6 happy: Given a changed host and changed member above, when targets are selected, then the host qualifies once per round and the member above once per resulting tip and PR regardless of host. | task-6 | covered | the host qualifies once per round and the member above once per resulting tip and PR regardless of host | diff-local |
| criterion | Story 6 negative: Given an unchanged tip, pure rebase or abandoned repair, when targets are selected, then the unaffected child has no explanation due. | task-6 | covered | the unaffected child has no explanation due | diff-local |
| criterion | Story 6 negative: Given a paid correction on child one then a repair on child two, when targets are selected, then only the second repair earns a new explanation. | task-6 | covered | only the second repair earns a new explanation | diff-local |
| criterion | Story 6 negative: Given a missing parent object or failed comparison, when targets are selected, then selection stops without marking any target paid. | task-6 | covered | selection stops without marking any target paid | diff-local |
| criterion | Story 7 happy: Given an audit correction, when the host explanation is read, then it gives commit subjects, finding, placement decision, available rationale, matching as-built detail and rebase-only members. | task-7 | covered | it gives commit subjects, finding, placement decision, available rationale, matching as-built detail and rebase-only members | diff-local |
| criterion | Story 7 happy: Given operator and revalidation corrections, when the explanations are read, then they give the change and placement with operator identity and reason or failing gate respectively. | task-7 | covered | they give the change and placement with operator identity and reason or failing gate respectively | diff-local |
| criterion | Story 7 happy: Given a changed member above, when its explanation is read, then it identifies the changed diff and links its host PR. | task-7 | covered | it identifies the changed diff and links its host PR | diff-local |
| criterion | Story 7 negative: Given embedded markers or absent optional rationale, when the explanation is rendered, then exactly one canonical marker remains with no fabricated rationale. | task-7 | covered | exactly one canonical marker remains with no fabricated rationale | diff-local |
| criterion | Story 8 happy: Given two changed hosts and a changed child above, when the verified refresh finishes twice, then each affected PR receives one explanation per earned marker and completion follows delivery. | task-8 | covered | each affected PR receives one explanation per earned marker and completion follows delivery | diff-local |
| criterion | Story 8 negative: Given interruption between create and receipt, when a genuine marker is on the last page during resume, then the comment is adopted without duplicate creation or another push. | task-8 | covered | the comment is adopted without duplicate creation or another push | diff-local |
| criterion | Story 8 negative: Given timeout, incomplete lookup, spoofed marker, competing claim or unreadable route, when delivery cannot be confirmed, then bounded recovery names the PR and leaves the explanation unpaid without another create or completion. | task-8 | covered | bounded recovery names the PR and leaves the explanation unpaid without another create or completion | diff-local |
| criterion | Story 8 negative: Given a paid round followed by a different host repair, when FINISH runs again, then the new host receives only its own explanation without older attribution. | task-8 | covered | the new host receives only its own explanation without older attribution | diff-local |
| criterion | Story 9 happy: Given verified ownership, when an explanation is sent, then guarded lookup and pull-request.comment.create target the intended repository and PR. | task-9 | covered | guarded lookup and pull-request.comment.create target the intended repository and PR | diff-local |
| criterion | Story 9 negative: Given a wrong runner or denied ownership, when a comment is attempted, then the refusal is audited and no transport write or completion occurs. | task-9 | covered | the refusal is audited and no transport write or completion occurs | diff-local |
| criterion | Story 10 happy: Given fresh, previously receipted or adopted pushes and comments, when FINISH resumes twice, then each proved effect has exactly one success event identifying its member, target or marker and round. | task-10 | covered | each proved effect has exactly one success event identifying its member, target or marker and round | diff-local |
| criterion | Story 10 negative: Given an interrupted audit write, when the next FINISH resumes, then it restores the missing event without repeating the remote effect. | task-10 | covered | it restores the missing event without repeating the remote effect | diff-local |
| criterion | Story 10 negative: Given an unpaid or refused effect, when recovery inspects evidence, then there is no success event for that effect. | task-10 | covered | there is no success event for that effect | diff-local |
| criterion | Story 11 happy: Given an eligible lower or physical leaf host, when verified work settles, then the repair and its refresh authority commit together exactly once and teardown clears that authority. | task-11 | covered | the repair and its refresh authority commit together exactly once and teardown clears that authority | diff-local |
| criterion | Story 11 negative: Given a conflicting replay, changed ref or failed transaction, when the exit is attempted, then no partial authority, push or comment appears. | task-11 | covered | no partial authority, push or comment appears | diff-local |
| criterion | Story 11 negative: Given an abandoned operator round, when stack land abandons it, then no new refresh entry or explanation appears. | task-11 | covered | no new refresh entry or explanation appears | diff-local |
| criterion | Story 12 happy: Given interruptions before and after application, when recovery runs twice, then completed work is retained once with one settled refresh entry and no base refresh or publication. | task-12 | covered | completed work is retained once with one settled refresh entry and no base refresh or publication | diff-local |
| criterion | Story 12 negative: Given mixed, changed or unverifiable heads, when recovery runs, then it halts without advancing refs, granting new authority or publishing. | task-12 | covered | it halts without advancing refs, granting new authority or publishing | diff-local |
| criterion | Story 13 happy: Given a completed active feature with open work or unpaid pushes, comments or audit, when the daemon selects eligible work, then the present unparked feature is dispatched and after settlement returns to ordinary PR watching. | task-13 | covered | the present unparked feature is dispatched and after settlement returns to ordinary PR watching | diff-local |
| criterion | Story 13 negative: Given a processed shipped slug with a covered descendant receipt and no debt, when the daemon scans twice, then it logs shipped dedup once for that slug and never dispatches it. | task-13 | covered | it logs shipped dedup once for that slug and never dispatches it | diff-local |
| criterion | Story 13 negative: Given a parked, halted or missing checkout, when reopening is evaluated, then there is no dispatch. | task-13 | covered | there is no dispatch | diff-local |
| criterion | Story 14 happy: Given an admitted correction, when the feature returns to the leaf, then stale completion choices clear and required leaf gates and FINISH become pending once while the rebase verdict remains byte-identical. | task-14 | covered | stale completion choices clear and required leaf gates and FINISH become pending once while the rebase verdict remains byte-identical | diff-local |
| criterion | Story 14 negative: Given a failed leaf gate or stale verdict, when the feature reaches validation, then no publication or comment occurs. | task-14 | covered | no publication or comment occurs | diff-local |
| criterion | Story 14 negative: Given an unpublished return, when gates are scheduled, then ordinary rebase and FINISH behavior is preserved. | task-14 | covered | ordinary rebase and FINISH behavior is preserved | diff-local |
| criterion | Story 15 happy: Given an intact published stack with routing enabled, when audit, kickback, remediation or stack land admits an eligible host repair, then one authorized host round opens for each independent case. | task-15 | covered | one authorized host round opens for each independent case | diff-local |
| criterion | Story 15 negative: Given missing, closed, retargeted, lastSeen or diverged members, when admission is requested, then it names the member and #3268 without opening a round or changing completion state. | task-15 | covered | it names the member and #3268 without opening a round or changing completion state | diff-local |
| criterion | Story 15 negative: Given new opted-in leaf execution or active, deferred or unreadable leaf work, when admission is requested even after settings change, then it refuses before mutation and names #3860. | task-15 | covered | it refuses before mutation and names #3860 | diff-local |
| criterion | Story 16 happy: Given an eligible three-child correction, when a lower host exits and the feature resumes through FINISH twice, then changed PRs get exactly one explanation and audit each, unchanged PRs get none and no push repeats. | task-16 | covered | changed PRs get exactly one explanation and audit each, unchanged PRs get none and no push repeats | diff-local |
| criterion | Story 16 negative: Given a raw post-closure commit, when preflight checks it, then it directs intact eligible work to stack land and names the blocking member for divergence without automatic repair. | task-16 | covered | it directs intact eligible work to stack land and names the blocking member for divergence without automatic repair | diff-local |
| criterion | Story 16 negative: Given routing disabled, unrelated repair, base refresh, rewind, CI fix, autoresolve or base re-kick, when the published path is exercised, then no unauthorized rewrite or routed comment occurs and published rewind refuses with #3268. | task-16 | covered | no unauthorized rewrite or routed comment occurs and published rewind refuses with #3268 | diff-local |
| criterion | Story 16 negative: Given stale or diverged heads or new leaf debt after admission, when the exit is requested, then it refuses before restack or publication. | task-16 | covered | it refuses before restack or publication | diff-local |
