# Plan review

Integrity: sha256:f9cd35cb700a247690abb571d25d7622a04bd9fcea8e6877fd75f73d3852992f

```json
{
  "round": 2,
  "authoringHost": "codex",
  "reviewerProvider": "claude",
  "independence": "cross-provider",
  "findings": [
    {
      "id": "F1-recurrence-limit-recovery-renderer-absent",
      "severity": "significant",
      "lens": "feasibility",
      "artifact": ".docs/plans/build-review-halts-needs-human-on-the-first-re-rai.md",
      "reference": "Task 8",
      "relatedReference": "Story 3 S3.2",
      "resolvesPrior": null,
      "summary": "Task 8 tells the builder to \"use the existing recurrence-limit recovery renderer\" and its Done-when requires \"existing recovery guidance\", but no such renderer exists and the current recurrence-limit halt carries no recovery instruction. The only reuse-halt renderer, semanticReuseHaltDetail, handles halt-repeat and halt-regression only. Reusing the current limit path as written would leave Story 3's recovery criterion unmet. The plan should say which guidance the halt renders (the bound owner is still open here, so resolve-case applies) and whether the resolved-owner limit text also changes, since existing tests pin that text exactly.",
      "evidence": [
        "Plan Task 8 step 2: \"Keep halting evidence attached to the current authoritative owner and use the existing recurrence-limit recovery renderer.\"",
        "src/conductor/src/engine/build-review-adjudication-coordinator.ts:1723-1726 builds the limit halt inline as `semantic remediation case recurrence limit ${caseId}: lineage ... has N applied attempts (limit 3)`, with no recovery command.",
        "src/conductor/src/engine/build-review-adjudication-coordinator.ts:1002-1021: semanticReuseHaltDetail accepts only 'halt-repeat' | 'halt-regression'; it is not used by the recurrence-limit branch.",
        "Story 3 negative: \"review stops with recurrence-limit evidence, the affected case and existing recovery guidance, without a fourth repair or charge.\"",
        "src/conductor/test/engine/build-review-adjudication-coordinator.test.ts:2840, 5198 and 5359 pin the full current detail string with no recovery text, so adding guidance to the shared branch changes those expectations.",
        "docs/runbooks/stalled-or-stuck-feature.md:2164 shows the same halt text without a command; recovery at lines 2174-2192 lives only in the runbook and offers accept or a fix, not resolve-case."
      ]
    },
    {
      "id": "F2-transferred-predecessor-still-advertised-bindable",
      "severity": "advisory",
      "lens": "feasibility",
      "artifact": ".docs/plans/build-review-halts-needs-human-on-the-first-re-rai.md",
      "reference": "Task 3",
      "relatedReference": "Task 9",
      "resolvesPrior": null,
      "summary": "After a transfer, the judge's context will show the closed predecessor and the open successor with the same source id, and will still list the predecessor as bindable for act and defer. No task changes bindableDispositions or the prior-case projection to mark transferredTo. The engine would therefore offer bindings that Tasks 3 and 9 make it refuse, and a defer binding would try to reopen the predecessor, which Task 2's invariant rejects at the store. Because the binding is advertised as legal, the one-round inadmissible-binding correction never runs and the lap stops instead. Consider having bindableDispositions exclude transferred rows or projecting transferredTo to the judge.",
      "evidence": [
        "src/conductor/src/engine/remediation-case-reconciler.ts:106-122: bindableDispositions returns ['act','defer'] for any act case with an applied action effect, regardless of resolution.",
        "src/conductor/src/engine/build-review-adjudication-context.ts:712-744: freezePriorCase projects an explicit field list including bindableDispositions and recurrenceOf; a new transferredTo field would not reach the judge, and no plan task lists this file.",
        "src/conductor/src/engine/remediation-case-reconciler.ts:390-393 and 486-501: a defer binding to an applied act case is admitted without checking resolution and rewrites the row to disposition 'defer', resolution 'open'.",
        "Plan Task 2 step 2: \"Require a resolved applied predecessor and a different action successor linked back via recurrenceOf.\"",
        "src/conductor/src/engine/build-review-adjudication-coordinator.ts:1462-1473: the correction round runs only when validation returns 'inadmissible-case-binding', which depends on bindableDispositions.",
        "Plan Task 3 step 2 covers only carry eligibility, ordinary resolved recurrence reuse and retries referencing an old transfer; it does not mention bindable dispositions."
      ]
    },
    {
      "id": "F3-remediate-skill-contract-test-unlisted",
      "severity": "advisory",
      "lens": "test-impact",
      "artifact": ".docs/plans/build-review-halts-needs-human-on-the-first-re-rai.md",
      "reference": "Task 1",
      "relatedReference": null,
      "resolvesPrior": null,
      "summary": "Task 1 edits skills/remediate/SKILL.md, but the contract test that pins its reRaise wording is in no task's file list. The skill's current default, that an absent reRaise is a residual gap, is wrong for open cases under this plan, so that sentence needs qualifying. The test requires the phrase to survive, so the edit must either keep the pinned wording and scope it to resolved cases or update the test in Task 1.",
      "evidence": [
        "Plan Task 1 Files list skills/remediate/SKILL.md and remediation-case-validator.test.ts, but not src/conductor/test/engine/remediate-skill-contract.test.ts.",
        "src/conductor/test/engine/remediate-skill-contract.test.ts:176-182 reads the skill and requires /absent `reRaise` is treated as a residual gap/i, /`repeat` halts the lap/i and the resolved act case wording.",
        "skills/remediate/SKILL.md:164-167: \"A bound `act` row on a resolved `act` case with an applied action effect may carry `reRaise` ... An absent `reRaise` is treated as a residual gap.\"",
        "Story 1 negative: \"Given the same open case, when the judge reports a repeat or omits the progress verdict, then review halts as already attempted with the case and recovery guidance.\""
      ]
    }
  ],
  "dispositions": [],
  "reviewedDigest": {
    "planTaskDigests": {
      "1": "sha256:5b9572c9a75b854ae49fb35b005f1d6d770b76be9a90dfa8f66772f1bca23327",
      "2": "sha256:811f2081abcdade4742c2b77e70153f0c8d5e70c5148472623a90c10759c994d",
      "3": "sha256:ac76d5a1c7a66cc6a9fdb3fdd91e26c11e5d2d9eb7176c4598f2c79d127bfae7",
      "4": "sha256:bd83014abdd76da987908c1d440251da523fd591436d985bd3bc3b5b0a7f22a2",
      "5": "sha256:cd81e28b3e2251d769838b3f620e5e321017b9ad13d220a970770225a79c8add",
      "6": "sha256:628277717d19a296eddd02a94bc29f21b5f443b700a2bcc68d2d38b906c9aa4b",
      "7": "sha256:0aeaf528c0cbec1d95f0722855d934e9c39edd445b5638af8140d0a096a474cb",
      "8": "sha256:95f789088abcbd6e873014afa11a37f0523e2629b3ca2539792317e5053fc198",
      "9": "sha256:80d5242df3a7291093d21c784e6772f8dbf5446cb582497f4e3c8083905bbbe7"
    },
    "storyDigests": {
      "1": "sha256:2fa04594700f45dcc529cde42f75ec08b976afd3f816a22196d615b9a5cf8bfc",
      "2": "sha256:c98e19adadb8c6781e903d8198cd1ef6de23df6cb9af5a25029c2e0e351a84d4",
      "3": "sha256:0601778acc40653beec9bd9e650cfe25e20118f70b1635304c3fa4a02b8ad010"
    },
    "adrDecisionDigests": {
      "adr-2026-08-29-build-review-remediate-case-adjudication#D1": "sha256:e0cb6c042249eedb411b38cb3c83d7ca798b61e38f196605f1effffce774fd7e",
      "adr-2026-08-29-build-review-remediate-case-adjudication#D10": "sha256:88901edde83cca652d1d645358196caf468e053aa089423e9f60a5c6ffa7afad",
      "adr-2026-08-29-build-review-remediate-case-adjudication#D2": "sha256:e0851036d3a5195e5802fb52159fd57d54fff8ade13e7efd4ab3bd1bb52eb2fe",
      "adr-2026-08-29-build-review-remediate-case-adjudication#D3": "sha256:bb23c87a81ce81cc6c73c6a7e302af06da303cd0d0f914e4b02864c7a84c7e55",
      "adr-2026-08-29-build-review-remediate-case-adjudication#D4": "sha256:8cb4369e170e601d5f1cf77458401524852e98503e36e845dedae90e531c2df1",
      "adr-2026-08-29-build-review-remediate-case-adjudication#D5": "sha256:fd0f3164a2ee6d08a716337e2808843548420b49bc4fe20c0315e08e42b0c085",
      "adr-2026-08-29-build-review-remediate-case-adjudication#D6": "sha256:9daff968d418ba20ce58f0a21ff1f566e2e10a78ed7a0e7eaac457d52b7d864e",
      "adr-2026-08-29-build-review-remediate-case-adjudication#D7": "sha256:dfcd76b6ca8445066a55948a38552fa0a2d7b33ac239625ce55ffa4fdfa1c020",
      "adr-2026-08-29-build-review-remediate-case-adjudication#D8": "sha256:763a787b93b8feaca7cc1a166979980833829e3fcd7421fbd7bfe75a84c38806",
      "adr-2026-08-29-build-review-remediate-case-adjudication#D9": "sha256:8e88bc8f47841fcd68da181f5d7332d9505248b7058a0b47dcd532d8d7e9054e",
      "adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication#D1": "sha256:ec850620f11c934bf4cc096149eca965b6157e32e1dc080bff311a329f384225",
      "adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication#D2": "sha256:242721b414fa5382638623431ef965328fa5b8cae28e7ab4910cee75068736fc",
      "adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication#D3": "sha256:bafb5224f5f9477cf995b20448ead65bae69db254dca994d292f4ad3356dc8a4",
      "adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication#D4": "sha256:d6ea797fbd04b4e247fbdc511d3bf3ea020f66eb2b4d3825b4c49aad7403131d",
      "adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication#D5": "sha256:f96578d1959a6f97186fa7e0556ecbd9917b5bf3b9e3710c3fa0599b335e78e9",
      "adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication#D6": "sha256:5f6c699fa8f143f39919bae2c7c742c448c3090d4805537c19b308baf0b75693",
      "adr-2026-08-29-mixed-build-review-laps-preserve-content-adjudication#D7": "sha256:ecabf7154f6c19eaba43016e30263b56f8167ef3a28282ef17dd5db0d9a3545d",
      "adr-2026-10-20-operator-acceptance-is-durable-case-state#D1": "sha256:0413db9e3a805e03a1f639514f7a2022775031ef4ab0b5aba68940e856fe8d6f",
      "adr-2026-10-20-operator-acceptance-is-durable-case-state#D2": "sha256:f673514298f465b29c95fb4167d229656ab9307c058f030030ef876fba073e66",
      "adr-2026-10-20-operator-acceptance-is-durable-case-state#D3": "sha256:4211e1b09fc5abd4c790b15eb25fafecc0530665eca4cd6fbd6c04e4015c9595",
      "adr-2026-10-20-operator-acceptance-is-durable-case-state#D4": "sha256:48e08e0062ccc36c6c09587498c17eebc3964fea6999e3056d527a6086d5487c",
      "adr-2026-10-20-operator-acceptance-is-durable-case-state#D5": "sha256:352274500e9927c2990e3c519ff5202302845dffc163f291bca43085b0db5556",
      "adr-2026-10-20-operator-acceptance-is-durable-case-state#D6": "sha256:4dc2ada96859a7b47efb6b15a4d3af73191868b593ac7ac7699d9fca72ba7d58",
      "adr-2026-10-20-operator-acceptance-is-durable-case-state#D7": "sha256:fbfa02ffc305295f7df20da38cc89d6792109e599547449db8e44f34cced3fb1",
      "adr-2026-10-20-operator-acceptance-is-durable-case-state#D8": "sha256:989c45f616d3c38c5f1c2add43b15bf9d36c4df4813c23d62e1d9d23ac3c20c2",
      "adr-2026-10-20-operator-acceptance-is-durable-case-state#D9": "sha256:cfb69ce2e7cc8f674620d857bfab1a886084b012f464681539c294d9d36a3e7a"
    },
    "artifactDigests": {
      ".docs/coherence/build-review-halts-needs-human-on-the-first-re-rai.md": "sha256:3ba3b17be192f2fe5bc0387218b885b86de787129a11b36d544eb8ae2afa4d89"
    },
    "digest": "sha256:343af67b1d550b940d202d88dc60d267d205ad249b58fb9c741f7de716db7f4e"
  }
}
```
