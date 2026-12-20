---
slug: over-scope-halts-with-a-policy-obvious-answer-wait
spec_hash: 3d2ba36c778bc954a30f2b2fe29667683a19c2384ad7019788610e641f344200
pr: https://github.com/jstoup111/ai-conductor/pull/3839
shipped: 2026-12-20
engine_version: 20261219T132855Z-b9d117088a11
findings:
  - gate: prd_audit
    grade: OVER_SCOPE
    criterion: NC-1
    summary: "No planned task covers reformatting unrelated code. Help text, CLI results and persisted state are unchanged. The halt record is a resolved engine bookkeeping artifact, not feature behavior. The only effect is extra review noise."
    accepted: false
    authority: engine
  - gate: architecture_review_as_built
    finding: "as-built:33311aba-d9de-4aef-9095-8a864b268100:1"
    class: REMEDIABLE
    governing_clause: "Task 1"
    outcome: remediated
    summary: "Verified, 99% confidence: readDirectPolicyArtifactApprovals at src/conductor/src/engine/prd-policy-evidence.ts:118 has no production caller. directPolicyApprovalStorePath at :55 is called only by that unreachable reader at :122. Searching production source found no entry-point chain for either primitive. Wire the approval reader into the planned authority-resolution path."
  - gate: architecture_review_as_built
    finding: "as-built:33311aba-d9de-4aef-9095-8a864b268100:2"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-explicit-policy-over-scope-authority decision 4"
    outcome: remediated
    summary: "Verified, 99% confidence: shared routing at src/conductor/src/engine/conductor.ts:4875 proceeds from prior-decision reconciliation to routeTypedPrdAuditOverScope at :4937 without independent authority resolution, validity checks, applicability assessment, policy evaluation, or policy-decision publication. No production policy-decision producer exists. Required evaluated/unresolved/recorded events and distinct-finding reporting are also absent: src/conductor/src/types/events.ts:1091 retains only the existing reconciliation event, emitted at conductor.ts:4556 and :4831. This contradicts the approved diagram's evidence/evaluation/publication and reporting flows at .docs/architecture/over-scope-halts-with-a-policy-obvious-answer-wait.md:17 and :27."
  - gate: architecture_review_as_built
    finding: "as-built:33311aba-d9de-4aef-9095-8a864b268100:3"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-explicit-policy-over-scope-authority decision 3"
    outcome: remediated
    summary: "Verified, 99% confidence: newly admitted policy rows inherit unconditional human-decision semantics. src/conductor/src/engine/prd-widening-classification.ts:115 and src/conductor/src/engine/prd-audit-routing.ts:166 select story decisions by criterion alone, without checking policy finding identity or authority validity. NC selection at prd-widening-classification.ts:40 and :64 likewise lacks policy-validity checks. Update all these consumers so changed findings or expired authority cannot reuse automatic permission, while preserving human decisions and history."
  - gate: architecture_review_as_built
    finding: "as-built:33311aba-d9de-4aef-9095-8a864b268100:4"
    class: REMEDIABLE
    governing_clause: "adr-2026-11-07-external-boundary-ports-registry-and-ratchet decision 4"
    outcome: remediated
    summary: "Verified, 99% confidence: src/conductor/src/engine/prd-policy-evidence.ts:104 introduces a direct clock read, and src/conductor/test/structural/boundary-allowlist.txt:294 adds its exemption despite the approved shrink-only rule. Supply the timestamp through the existing production caller and remove the added exemption."
  - gate: architecture_review_as_built
    finding: "as-built:d927df92-9836-4be8-9f76-fe1729082961:1"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-explicit-policy-over-scope-authority decision 4"
    outcome: remediated
    summary: "Prior finding 2 remains unresolved (verified, 99% confidence). conductor.ts:4884 reconciles prior decisions, then :4935 reads state and :4946 routes without policy evaluation or publication. The approval read at :4340 is discarded at :4341. Production-source searches find no callers for resolveTrustedPolicyEvidence (prd-policy-evidence.ts:168), evaluatePolicyGrantValidity (prd-policy-validity.ts:22), evaluatePrdWideningPolicy (prd-widening-policy.ts:29), or parsePrdPolicyApplicability (prd-policy-applicability.ts:29), and no producer of the applicability request recognized at step-runners.ts:1757. No production policy-decision producer exists. Required policy outcome events and distinct-finding reporting remain absent from types/events.ts:1093 and report-renderer.ts. The approved diagram at .docs/architecture/over-scope-halts-with-a-policy-obvious-answer-wait.md:17–29 therefore remains unimplemented."
  - gate: architecture_review_as_built
    finding: "as-built:d927df92-9836-4be8-9f76-fe1729082961:2"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-explicit-policy-over-scope-authority decision 3"
    outcome: remediated
    summary: "Prior finding 3 is partially resolved (verified, 99% confidence). The shared classifier now checks policy finding identity, but prd-audit-routing.ts:167 still selects story decisions by criterion alone and derives acceptance at :170, bypassing that protection. Policy selections at prd-widening-classification.ts:46 and :145 still omit current-authority revision and expiry validation. Changed findings can therefore inherit acceptance through story routing, and expired authority remains reusable across routing and artifact projection."
  - gate: architecture_review_as_built
    finding: "as-built:975a050c-b14e-4bcc-b249-3220b8e35253:1"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-explicit-policy-over-scope-authority decision 4"
    outcome: remediated
    summary: "Verified, 99% confidence: prior integration finding remains unresolved. conductor.ts:4884 reconciles decisions, :4935 reads state, and :4946 routes without policy evaluation or publication; approvals read at :4340 are discarded at :4341. Production-source searches find no callers for resolveTrustedPolicyEvidence, evaluatePolicyGrantValidity, evaluatePrdWideningPolicy, parsePrdPolicyApplicability or its schema, and no applicability-request or policy-decision producer. The approved diagram at .docs/architecture/over-scope-halts-with-a-policy-obvious-answer-wait.md:17–25 remains unimplemented. Connect evidence, validity, applicability, evaluation and durable publication at shared routing."
  - gate: architecture_review_as_built
    finding: "as-built:975a050c-b14e-4bcc-b249-3220b8e35253:2"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-explicit-policy-over-scope-authority decision 3"
    outcome: remediated
    summary: "Verified, 99% confidence: prior freshness finding remains partially unresolved. prd-widening-classification.ts:46–65 checks policy finding identity but not current authority revision or expiry. This affects NC classification at :85, story classification at :149, story routing at prd-audit-routing.ts:185, NC routing at :216, and completion through artifacts.ts:4953. Revalidate policy authority before reuse while preserving history. The earlier criterion-only identity bypass is repaired."
  - gate: architecture_review_as_built
    finding: "as-built:975a050c-b14e-4bcc-b249-3220b8e35253:3"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-explicit-policy-over-scope-authority decision 4"
    outcome: remediated
    summary: "Verified, 99% confidence: newly added telemetry counts non-blocking observations as operator stops. prd-audit-routing.ts:169–178 returns within/harmless findings without a decision; conductor.ts:5026–5041 emits these as pending even on a successful record route, and report-renderer.ts:342 increments stops. Count actual pending halts separately from non-blocking observations. This finding concerns telemetry introduced since the prior review."
  - gate: architecture_review_as_built
    finding: "as-built:48e1f7b0-66ed-49a7-8e45-1175a1088072:1"
    class: REMEDIABLE
    governing_clause: "Task 4"
    outcome: remediated
    summary: "Verified, 99% confidence: evaluatePolicyGrantValidity at src/conductor/src/engine/prd-policy-validity.ts:22 still has no production caller; searching src/conductor/src finds only its declaration. conductor.ts:4970 supplies no validity conditions and proceeds through evaluation at :5050 to publication at :5096. Expiry, completion witnesses and supersession therefore do not gate initial automation. This is the unresolved validity portion of the prior integration finding and contradicts the diagram's validity node at .docs/architecture/over-scope-halts-with-a-policy-obvious-answer-wait.md:17."
  - gate: architecture_review_as_built
    finding: "as-built:48e1f7b0-66ed-49a7-8e45-1175a1088072:2"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-explicit-policy-over-scope-authority decision 3"
    outcome: remediated
    summary: "Verified, 99% confidence: prior authority-freshness finding remains unresolved. prd-widening-classification.ts:46 checks policy finding identity but not current authority validity; affected consumers are NC classification at :88, story classification at :152, story routing at prd-audit-routing.ts:185, NC routing at :216, and completion at artifacts.ts:4953. The newly added conductor.ts:5013 provider await also proceeds to append at :5096 without rechecking report, code, authority or case snapshots captured at :4946, :4950 and :4955. The decision-store human override protects only that dimension. Revalidate authority before reuse and reject stale assessment publication while retaining history."
  - gate: architecture_review_as_built
    finding: "as-built:48e1f7b0-66ed-49a7-8e45-1175a1088072:3"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-explicit-policy-over-scope-authority decision 2"
    outcome: remediated
    summary: "Verified, 99% confidence: new rule classification at conductor.ts:4993 tests 'must not' before 'must not exceed' at :4995. A clause such as 'must not exceed 10 tasks' becomes a prohibition instead of a ceiling. After subject rewriting at :5049, prd-widening-policy.ts:59 refuses any matched finding without the quantity/unit comparison at :50. Preserve ceiling direction so equality and cross-unit findings cannot become categorical refusals."
  - gate: architecture_review_as_built
    finding: "as-built:48e1f7b0-66ed-49a7-8e45-1175a1088072:4"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-explicit-policy-over-scope-authority decision 2"
    outcome: remediated
    summary: "Verified, 99% confidence: new integration at conductor.ts:5035 retains only matching applicability links, discarding uncertain links; :5047 then passes only matched rules to evaluation. A valid complete assessment containing a matching permission and an uncertain potentially governing rule can consequently be accepted by prd-widening-policy.ts:69. Preserve uncertainty in disposition so the affected finding remains pending as D2 requires."
  - gate: architecture_review_as_built
    finding: "as-built:48e1f7b0-66ed-49a7-8e45-1175a1088072:5"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-explicit-policy-over-scope-authority decision 4"
    outcome: remediated
    summary: "Verified, 98% confidence: the new pending-event filter at conductor.ts:5218 collects immutable offer criteria, then :5224 compares them against current report criteria. prd-audit-routing.ts:264 overlays the persisted offer into the editable list returned at :312; prd-widening-offers.ts:90 supplies its original offeredCriterion. route.findings retains current criteria at prd-audit-routing.ts:225 and :251. An unresolved NC.1 renumbered NC.2 therefore halts without a pending observation, omitting its stop and coverage denominator entry. Match current blocking findings through classification/case identity rather than comparing current and original presentation keys."
  - gate: architecture_review_as_built
    finding: "as-built:6bd670b2-3ff7-4d6a-8906-0d12c2b47dc6:1"
    class: REMEDIABLE
    governing_clause: "Task 4"
    outcome: remediated
    summary: "Verified, 99% confidence: prior validity finding remains unresolved. Production-source searches find evaluatePolicyGrantValidity only at src/conductor/src/engine/prd-policy-validity.ts:22. The resolver publishes clauses at prd-policy-evidence.ts:228 while merely carrying conditions at :237; conductor.ts:4973 supplies no validity conditions and proceeds through evaluation at :5064 to publication at :5114. Expiry, completion witnesses and supersession do not gate initial automation. Wire task 4 into authority resolution, as also required by the approved diagram at .docs/architecture/over-scope-halts-with-a-policy-obvious-answer-wait.md:17."
  - gate: architecture_review_as_built
    finding: "as-built:6bd670b2-3ff7-4d6a-8906-0d12c2b47dc6:2"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-explicit-policy-over-scope-authority decision 3"
    outcome: remediated
    summary: "Verified, 99% confidence: prior freshness finding remains unresolved. conductor.ts:4949, :4953 and :4958 capture cases, approvals and HEAD before the provider await at :5019, then append at :5114 without rechecking report, code, authority or case snapshots. accepted-widenings.ts:666 protects human decisions but does not validate those snapshots. Automatic reuse at prd-widening-classification.ts:46 checks finding identity without current authority validity; affected consumers are NC classification at :88, story classification at :152, story routing at prd-audit-routing.ts:185, NC routing at :216, shared routing at conductor.ts:5155 and completion at artifacts.ts:4953. Reject stale publication and invalidate expired or changed policy authority before reuse while preserving history."
  - gate: architecture_review_as_built
    finding: "as-built:6bd670b2-3ff7-4d6a-8906-0d12c2b47dc6:3"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-explicit-policy-over-scope-authority decision 4"
    outcome: remediated
    summary: "Verified, 99% confidence: prior pending-observation finding remains unresolved. conductor.ts:5236 collects immutable offer criteria, then :5242 compares them with current report criteria. prd-audit-routing.ts:269 overlays persisted offers returned at :312, using the original offeredCriterion from prd-widening-offers.ts:90, while routing.ts:251 preserves current finding keys. An undecided NC.1 renumbered NC.2 therefore halts without a pending observation, omitting its stop and denominator contribution from report-renderer.ts:339–348. Identify current pending findings through classification or case identity."
  - gate: architecture_review_as_built
    finding: "as-built:3eeeb9bb-4e84-46ae-87ad-d3c3b81361ae:1"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-explicit-policy-over-scope-authority decision 3"
    outcome: remediated
    summary: "Verified, 99% confidence: prior stale-publication finding remains unresolved. conductor.ts:4956, :4960 and :4969 capture cases, approvals and HEAD; :5030 checks validity before the provider await at :5076. Decision publication at :5182, case binding at :5209 and routing at :5275 use those snapshots without rechecking report, code, authority, case or expiry. Store-level human precedence protects only the human-decision dimension. Revalidate the complete snapshot before publication and reuse."
  - gate: architecture_review_as_built
    finding: "as-built:3eeeb9bb-4e84-46ae-87ad-d3c3b81361ae:2"
    class: REMEDIABLE
    governing_clause: "Task 4"
    outcome: remediated
    summary: "Verified, 99% confidence: prior validity finding is only partially resolved. prd-policy-evidence.ts:354 returns all approval receipts; conductor.ts:5010 enumerates them. The resolver at prd-policy-evidence.ts:290–325 verifies ancestry and original receipt/content, without establishing intervening supersession. conductor.ts:5035 asserts approvalHistoryVerified:true and supplies no supersededBy. Previously approved but withdrawn or superseded grants can therefore remain authoritative. Recognized dated expiry and unverifiable completion conditions now correctly block automation."
  - gate: architecture_review_as_built
    finding: "as-built:3eeeb9bb-4e84-46ae-87ad-d3c3b81361ae:3"
    class: REMEDIABLE
    governing_clause: "adr-2026-09-07-durable-prd-widening-decision-reconciliation decision 8"
    outcome: remediated
    summary: "Verified, 99% confidence: the freshness repair introduces a completion regression. prd-widening-classification.ts:69–75 now requires currentPolicyAuthority, but artifacts.ts:4961 supplies none. Consequently even valid policy decisions become unresolved through completion at artifacts.ts:2933 and gap classification at :5046, which returns needs-decide at :5060. Routing supplies authority at conductor.ts:5281. Make all consumers use the same verified current authority; this is newly changed behavior, not an unchanged earlier-review omission."
  - gate: architecture_review_as_built
    finding: "as-built:3eeeb9bb-4e84-46ae-87ad-d3c3b81361ae:4"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-explicit-policy-over-scope-authority decision 4"
    outcome: remediated
    summary: "Verified, 99% confidence: prior pending-observation finding remains unresolved. conductor.ts:5358–5365 compares current finding criteria with immutable offer criteria. prd-audit-routing.ts:274–275 overlays the persisted offer, whose criterion comes from prd-widening-offers.ts:90; routing returns current findings at :317 and original offers at :318. An undecided NC.1 renumbered NC.2 therefore halts without an observation, omitting its stop and denominator contribution from report-renderer.ts:339–348. Identify pending findings through current classification or case identity."
  - gate: architecture_review_as_built
    finding: "as-built:3eeeb9bb-4e84-46ae-87ad-d3c3b81361ae:5"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-explicit-policy-over-scope-authority decision 1"
    outcome: remediated
    summary: "Verified, 99% confidence: the newly added Composer loader trusts candidate-authored approval evidence. conductor.ts:4969 selects candidate HEAD and passes it at :4994. prd-policy-evidence.ts:117 reads its approval record there; :137–146 binds sources to that same revision; :290–323 validates self-ancestry and matching candidate artifact digests. No independent approved baseline authenticates the record. A candidate commit can supply both amended terms and their claimed approval. This path was introduced by 764b760e0e after the prior review and contradicts the diagram's independent-evidence node at .docs/architecture/over-scope-halts-with-a-policy-obvious-answer-wait.md:17."
  - gate: architecture_review_as_built
    finding: "as-built:3eeeb9bb-4e84-46ae-87ad-d3c3b81361ae:6"
    class: REMEDIABLE
    governing_clause: "adr-2026-11-07-external-boundary-ports-registry-and-ratchet decision 4"
    outcome: remediated
    summary: "Verified, 99% confidence: commit 894164a93c adds engine/prd-policy-revise-cli.ts -> filesystem at src/conductor/test/structural/boundary-allowlist.txt:296 despite the approved shrink-only rule. The bypassing import is prd-policy-revise-cli.ts:1 and direct read is :88. Use the existing decision-store reader and remove the new exemption. This exemption was added after the prior review; the earlier evidence-module clock exemption is resolved."
  - gate: architecture_review_as_built
    finding: "as-built:598b4669-be7b-4ef9-a8c9-971a1ab30163:1"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-explicit-policy-over-scope-authority decision 3"
    outcome: remediated
    summary: "Verified, 99% confidence: prior stale-publication finding remains unresolved. src/conductor/src/engine/conductor.ts captures approvals at :5186, HEAD at :5199 and validity at :5287 before the provider await at :5341. Decision publication at :5447, case binding at :5474 and routing at :5540 proceed without rechecking report, code, authority, case freshness or expiry. Store-level human precedence protects only the human-decision dimension. Recheck the complete snapshot before publication and reuse, as also required by the approved diagram's freshness node."
  - gate: architecture_review_as_built
    finding: "as-built:598b4669-be7b-4ef9-a8c9-971a1ab30163:2"
    class: REMEDIABLE
    governing_clause: "adr-2026-09-07-durable-prd-widening-decision-reconciliation decision 8"
    outcome: remediated
    summary: "Verified, 99% confidence: prior completion-divergence finding remains unresolved. src/conductor/src/engine/prd-widening-classification.ts:69 requires currentPolicyAuthority, but artifacts.ts:5032 supplies none. Valid policy decisions therefore become unresolved through completion at artifacts.ts:2977 and gap classification at :5117, while conductor routing supplies authority at conductor.ts:5546. Supply the same verified current authority to every consumer."
  - gate: architecture_review_as_built
    finding: "as-built:598b4669-be7b-4ef9-a8c9-971a1ab30163:3"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-explicit-policy-over-scope-authority decision 1"
    outcome: remediated
    summary: "Verified, 99% confidence: prior withdrawn-authority finding is only partially resolved. The revised supersession check at src/conductor/src/engine/conductor.ts:5285 reads the current trusted artifact, but :5286 treats undefined content as not withdrawn. A deleted or unreadable current artifact can therefore retain historical authority through :5294 and :5300 when no successor exists. Missing current evidence must leave authority unresolved rather than authorize automation."
  - gate: architecture_review_as_built
    finding: "as-built:d87c2b41-21f7-4519-83e9-f925e36cb1bf:1"
    class: REMEDIABLE
    governing_clause: "adr-2026-12-13-explicit-policy-over-scope-authority decision 3"
    outcome: remediated
    summary: "Verified, 99% confidence: the prior freshness finding remains partially unresolved. conductor.ts:5202 captures authority before assessment. The recheck at :5267 detects changed or expired authority, but :5277 refreshes currentPolicyAuthority only when the snapshot is not stale. The stale branch suppresses publication at :5291 yet passes the old authority to routing at :5495. prd-widening-classification.ts:69 consequently admits an existing matching policy acceptance even when its grant expired during assessment. Pending explanations do not invalidate it. Fail closed on stale snapshots for existing-decision reuse as well as new publication, preserving history."
---

## Cost
input: 8292356
output: 888149
cache_read: 145585265
cache_creation: 8675838
cost_usd: 143.5684
dispatches: 166
retries: 35
halts: 11
unmetered: count: 0, duration_ms: 0
cost_unmetered: count: 1
providers:
  codex: input: 8291824, output: 514111, cache_read: 109317042, cache_creation: 0, cost_usd: 59.1275, dispatches: 110, cost_unmetered: 1
  claude: input: 532, output: 374038, cache_read: 36268223, cache_creation: 8675838, cost_usd: 84.4409, dispatches: 56, cost_unmetered: 0

## Time
state: partial
reason: open-executions:step:execution\u0000["timing-rollup","persisted-ledger","35811846-784b-4bdc-ad7d-754511b71fa2","lifecycle-step","build_review"],step:execution\u0000["timing-rollup","persisted-ledger","a402b097-975c-4c4f-9fc8-16a5f2070bde","lifecycle-step","finish"]

## Build Review
laps_to_pass: 3
skipped: 17
cache_hits: 6
infrastructure_failures: 2
rubrics:
  eventSpine: failures: 0, judged: 17
  implementationQuality: failures: 15, judged: 15
  security: failures: 0, judged: 17
  testQuality: failures: 3, judged: 17
skip_reasons:
  paths-unmatched: 17
