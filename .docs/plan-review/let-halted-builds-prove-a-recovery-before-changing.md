# Plan review

Integrity: sha256:83ed31b119217cd5b160f3e4030602c8c75dfc145444e012dee1f32428ff49bc

```json
{
  "round": 2,
  "authoringHost": "codex",
  "reviewerProvider": "claude",
  "independence": "cross-provider",
  "findings": [
    {
      "id": "PR-1",
      "severity": "significant",
      "lens": "contradiction",
      "artifact": ".docs/plans/let-halted-builds-prove-a-recovery-before-changing.md",
      "reference": "Task 5",
      "relatedReference": "adr-2026-07-26-concurrent-task-telemetry-and-symmetric-self-host-isolation#D1",
      "resolvesPrior": null,
      "summary": "Task 5 puts a fail-on-contention exclusive lock around `conduct task` commands. Ordinary BUILD runs those commands concurrently for up to three tasks, so sibling `task start` or `task done` calls would be refused spuriously. The plan only proves that a single dispatched task does not self-deadlock. It needs a bounded wait for ordinary task commands, or it must limit fail-fast behavior to recovery, plus a check that parallel task commands all still succeed.",
      "evidence": [
        "Plan Task 5 step 2: \"Use the same mutation exclusion around competing task commands and halt clearance for that feature ... Fail on contention, release in reverse order in finally.\"",
        "Plan Task 5 Done when covers only \"a normal dispatched task does not self-deadlock\". No check covers two sibling task commands contending.",
        "adr-2026-07-26 D1: \"multiple rows may be `in_progress`\". Its approval line says \"concurrent tasks are required\".",
        "skills/pipeline/SKILL.md:357: \"Dispatch at most 3 independent tasks concurrently\". The same skill closes each task with `conduct task done <id>`.",
        "src/conductor/src/engine/feature-dispatch-lease.ts:345 (acquireFeatureDispatchLease), the implementation Task 5 says to reuse, returns `{ kind: 'live-owner' }` immediately when a live process holds the lease. It has no wait or retry.",
        "src/conductor/test/engine/task-cli.test.ts:880 fires five concurrent runTaskStart calls and expects results `[0, 0, 0, 0, 0]`."
      ]
    },
    {
      "id": "PR-2",
      "severity": "significant",
      "lens": "feasibility",
      "artifact": ".docs/plans/let-halted-builds-prove-a-recovery-before-changing.md",
      "reference": "Task 5",
      "relatedReference": "Task 7",
      "resolvesPrior": null,
      "summary": "Task 5 leaves out `done-when accept`, an operator command that rewrites the whole task-status.json and can close repair obligations on a halted feature. It takes neither the dispatch lease nor any mutation lock. If it reads before recovery's rename and writes after it, it silently overwrites the published correction. Task 5's guarantee that concurrent task edits cannot race a publication is therefore not met. Add done-when-accept-cli.ts to the exclusion and to the contention test.",
      "evidence": [
        "Plan Task 5 Done when: \"Concurrent recovery, task edits, dispatch or clearance cannot race a publication.\"",
        "Task 5 files likely touched include only task-cli.ts and halt-clear-cli.ts as competing writers.",
        "src/conductor/src/engine/done-when-accept-cli.ts:45 reads `.pipeline/task-status.json`. Line 97 writes the entire parsed object back, with no lease or lock between them.",
        "src/conductor/src/engine/done-when-accept-cli.ts:88 also calls `repairs.close(...)`, which changes the obligation state Task 6 binds.",
        "No call to acquireFeatureDispatchLease, acquireMarkerMutationLock or withFeatureDispatchSerialization exists in done-when-accept-cli.ts."
      ]
    },
    {
      "id": "PR-3",
      "severity": "significant",
      "lens": "contradiction",
      "artifact": ".docs/plans/let-halted-builds-prove-a-recovery-before-changing.md",
      "reference": "Task 8",
      "relatedReference": "Task 2",
      "resolvesPrior": null,
      "summary": "Task 8 enforces fresh gate verification only inside `halt clear`, but the daemon's eligible halt body tells the operator to delete HALT by hand. Following that printed procedure after a possible application skips the gate, and the next dispatch does not reliably re-run it. Task 2 already edits this halt body, yet no task replaces the instruction with `ai-conductor halt clear`.",
      "evidence": [
        "Plan Task 8 Done when: \"Failure, exception or uncertain application keeps the feature halted on clearance until fresh gate success.\"",
        "src/conductor/src/engine/rebase.ts:887, in the `completed-rebase` note used for eligible daemon halts: \"3. rm .pipeline/HALT\", followed by \"4. Re-queue the feature for the daemon.\"",
        "src/conductor/src/engine/daemon-rekick.ts:1398 and :1408 write the completed BUILD evidence halt through that note with resumeShape 'completed-rebase'.",
        "src/conductor/src/engine/daemon-rekick.ts:1152 returns 'skipped' when no REKICK sentinel exists. A manual `rm` creates none, so this path's BUILD pre-verify does not run.",
        "src/conductor/src/engine/conductor.ts:21355 checks completed BUILD evidence only when `outcome.kind === 'changed'`. A re-run against an already-integrated base is a noop and skips the check.",
        "Plan Task 2 step 2 changes the body only by adding a generation: \"issue one random generation bound into the existing halt body\"."
      ]
    },
    {
      "id": "PR-4",
      "severity": "advisory",
      "lens": "test-impact",
      "artifact": ".docs/plans/let-halted-builds-prove-a-recovery-before-changing.md",
      "reference": "Task 9",
      "relatedReference": null,
      "resolvesPrior": null,
      "summary": "Adding a persisted `task_recovery` event will break the exact persisted-event inventory test and leave the total audit classification and fixture records incomplete. Task 9 lists neither test file. If the event is audited, audit-trail.ts also needs a mapping. The failures are loud and mechanical to fix, but the task should name these files.",
      "evidence": [
        "src/conductor/test/engine/event-sinks.test.ts:2013 asserts `new Set(persistedEventTypes())` equals `new Set(PINNED_PERSISTED_EVENT_TYPES)`.",
        "src/conductor/test/integration/audit-trail-completeness.integration.test.ts:58 declares EVENT_TYPE_CLASSIFICATION as a Record over the event union, and :324 requires one fixture per ConductorEvent member.",
        "src/conductor/src/engine/audit-trail.ts:244 maps halt_clear_authorized explicitly. Audited events need such a case to produce a record.",
        "Task 9 files likely touched: types/events.ts, event-sinks.ts, task-recovery-events.ts, event-persister.ts and task-recovery-9.test.ts only."
      ]
    },
    {
      "id": "PR-5",
      "severity": "advisory",
      "lens": "test-impact",
      "artifact": ".docs/plans/let-halted-builds-prove-a-recovery-before-changing.md",
      "reference": "Task 11",
      "relatedReference": null,
      "resolvesPrior": null,
      "summary": "Registering `recover-task` in the pre-dispatch registry breaks an exact command-visibility test unless the command is added to its visible or hidden list. Task 11 does not list that test and does not say whether the command is visible in top-level help.",
      "evidence": [
        "src/conductor/test/cli/index.test.ts:724 asserts that every PRE_DISPATCH_COMMANDS name not in VISIBLE_PRE_DISPATCH_COMMANDS exactly equals HIDDEN_PRE_DISPATCH_COMMANDS.",
        "src/conductor/test/cli/index.test.ts:41 lists `halt-clear` among the hidden commands. `recover-task` appears in neither list.",
        "Plan Task 11 step 2: \"Declare recover-task in createProgram and the pre-dispatch registry\". Its only listed test file is task-recovery-11.test.ts."
      ]
    },
    {
      "id": "PR-6",
      "severity": "advisory",
      "lens": "feasibility",
      "artifact": ".docs/plans/let-halted-builds-prove-a-recovery-before-changing.md",
      "reference": "Task 8",
      "relatedReference": "Task 2",
      "resolvesPrior": null,
      "summary": "The child-scope recovery path appears to have no production producer. When durable child state exists, both rebase paths take the stacked branch and return before the completed BUILD evidence refusal, so no child-scoped eligible halt is issued. Task 8's child-scope proof would rest on a hand-built fixture. Either state that stacked features are out of scope or add issuance to the stacked paths.",
      "evidence": [
        "Plan Task 8 Done when: \"The original live BUILD gate runs after publication in flat and child scope\". Plan Task 2: \"Carry the original verifier source and child scope.\"",
        "src/conductor/src/engine/durable-child-state.ts:67 returns true whenever `.pipeline/children` is non-empty.",
        "src/conductor/src/engine/conductor.ts:21126 enters the stacked branch on durable child state and returns at :21245, before the evidence refusal at :21355.",
        "src/conductor/src/engine/daemon-rekick.ts:1203 enters the stacked branch and returns 'rebased' at :1290, before the evidence refusal at :1389."
      ]
    },
    {
      "id": "PR-7",
      "severity": "advisory",
      "lens": "feasibility",
      "artifact": ".docs/plans/let-halted-builds-prove-a-recovery-before-changing.md",
      "reference": "Task 5",
      "relatedReference": null,
      "resolvesPrior": null,
      "summary": "Task 5 does not say where the new mutation lock lives. If it reuses the lease layout under the main repository root, `conduct task` commands run inside a Codex build session would have to write outside that session's workspace. The strict variant also refuses when /proc is unavailable. Pin the lock inside the feature worktree and state what ordinary task commands do when ownership cannot be determined.",
      "evidence": [
        "Plan Task 5 step 2: \"an exclusive local mutation lock for the halted feature ... Reuse the feature lease implementation with a disjoint internal lock namespace and strict ownership checks.\"",
        "src/conductor/src/engine/feature-dispatch-lease.ts builds the lease path as `join(repositoryRoot, '.daemon', 'leases', slug)`.",
        "src/conductor/src/execution/codex-provider.ts:1122 runs builds with `sandbox_mode=\"workspace-write\"`, and :1204 notes that this mode \"confines writes to the workspace\". Only the external memory root is added there.",
        "acquireFeatureDispatchLease returns `unavailable` when linuxProcessStartTime cannot read `/proc/<pid>/stat`."
      ]
    }
  ],
  "dispositions": [],
  "reviewedDigest": {
    "planTaskDigests": {
      "1": "sha256:d536234e032e59ad31eb9f72905e626492125f105a58d1e3a27bd643f41ff116",
      "2": "sha256:6453ea0d978d89b30b3d738f156306a1047069a217ed7cad419a43f0adce9164",
      "3": "sha256:8a2fe223faf4b8f47fa139deb5de9db543064b4ea680b18cdf58336108267e2e",
      "4": "sha256:90abf817bd29cab68a6092219e98b2328fadf8a21c8597a642843955f012d697",
      "5": "sha256:d10400b0e13c320e49d5201718cabb06ddfed0fd7697feb67403cdddac9de9ac",
      "6": "sha256:73f6debebdc3b01114b829f3af3fd4049182f8a41d413620381b7e6d56c63f37",
      "7": "sha256:e4446352da01b84cefd90e0dfc82ffa20fd9dc395521e5e742d263273bcd79e7",
      "8": "sha256:2a264065fea301286b075e5b8301402f975905808a6de893a7971bc9b17fafbe",
      "9": "sha256:c9b449ea66c5964dfbfdf098a034657ce07dfdfc030323ae933af5318c1e1308",
      "10": "sha256:297cc82d25979181300b01e17ea02009bb787efef25aefb354f1ca50f26a3e2c",
      "11": "sha256:443af70593b5c67e0bb0e38ec2a30e4e123f294dfe919b261335dde0670f5185"
    },
    "storyDigests": {
      "1": "sha256:e5d990c2a604a5f8956d64c5244cf48b9f860c6786ce5f0336d24dc6e6b2e36b",
      "2": "sha256:ed253745a5de153fd5f4eb3d1a449027cf63a2796753b5ea5cda1a8088929959",
      "3": "sha256:928ddb3ca0334e90e0ec3b50627cbac91bde8f3efaf6660f2a51b1a11937764c",
      "4": "sha256:38fe7082f2cd79bc7af41e166616b8b24072fa89657c13606dcf01c4fe86749f",
      "5": "sha256:93a004f33ee380bc32e5580eabcb8dd720ed78e2aa4bd13e777666d7c9d17a3b"
    },
    "adrDecisionDigests": {
      "adr-2026-12-24-task-recovery-rehearsal#D1": "sha256:45d29becc632a07b26928fd15ed2f626f77473e7f1e18d4b5f88232d121e34f4",
      "adr-2026-12-24-task-recovery-rehearsal#D2": "sha256:74ae697013c4713b25a03df380602a411953e1afa6522ebe48a85cde4b5bbffd",
      "adr-2026-12-24-task-recovery-rehearsal#D3": "sha256:9e7f819aa2af5fe435d6a55c82ed8d7ece5c0ed2c86a176a9354812d25ff9ebc",
      "adr-2026-12-24-task-recovery-rehearsal#D4": "sha256:0262b68f2e30f83bd6b3107aec3848e3df496b6ba959543f7f2afdf7c8256ea0"
    },
    "artifactDigests": {
      ".docs/coherence/let-halted-builds-prove-a-recovery-before-changing.md": "sha256:1af26c1ca150e0a4587e76ef37ec792f9556000a610c530165a1b70f285b159a"
    },
    "digest": "sha256:216de9bc3ee9dc78af366238f809d4bb95ef6f9dab6046c6a1211d78ca98d087"
  }
}
```
