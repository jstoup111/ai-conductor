/** Closed, evidence-only provider contract. It intentionally has no disposition or write fields. */
export const PRD_POLICY_APPLICABILITY_VERSION = 'v1' as const;
export interface PolicyApplicabilityFinding {
  readonly id: string;
  readonly behaviors: readonly string[];
}
export interface PolicyApplicabilityRule {
  readonly id: string;
  readonly passage: string;
}
export interface PolicyApplicabilityLink {
  readonly findingId: string;
  readonly ruleId: string;
  readonly behavior: string;
  readonly relation: 'matches' | 'mismatch' | 'uncertain';
  readonly evidence: string;
}
export interface PolicyApplicabilityBatch {
  readonly version: typeof PRD_POLICY_APPLICABILITY_VERSION;
  readonly links: readonly PolicyApplicabilityLink[];
}
export type PolicyApplicabilityValidation =
  { readonly ok: true; readonly value: PolicyApplicabilityBatch } | { readonly ok: false; readonly reason: string };

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** Every supplied rule must be assessed against every supplied behavior. */
export function parsePrdPolicyApplicability(
  raw: unknown,
  findings: readonly PolicyApplicabilityFinding[],
  rules: readonly PolicyApplicabilityRule[],
): PolicyApplicabilityValidation {
  let value: unknown = raw;
  if (typeof raw === 'string')
    try {
      value = JSON.parse(raw);
    } catch {
      return { ok: false, reason: 'invalid-json' };
    }
  if (
    !object(value) ||
    Object.keys(value).length !== 2 ||
    value.version !== PRD_POLICY_APPLICABILITY_VERSION ||
    !Array.isArray(value.links)
  )
    return { ok: false, reason: 'invalid-shape' };
  const byFinding = new Map(findings.map((finding) => [finding.id, finding]));
  const rulesById = new Map(rules.map((rule) => [rule.id, rule]));
  const seen = new Set<string>();
  const links: PolicyApplicabilityLink[] = [];
  for (const item of value.links) {
    if (
      !object(item) ||
      Object.keys(item).length !== 5 ||
      typeof item.findingId !== 'string' ||
      typeof item.ruleId !== 'string' ||
      typeof item.behavior !== 'string' ||
      typeof item.evidence !== 'string' ||
      (item.relation !== 'matches' && item.relation !== 'mismatch' && item.relation !== 'uncertain')
    )
      return { ok: false, reason: 'invalid-link' };
    const finding = byFinding.get(item.findingId);
    const rule = rulesById.get(item.ruleId);
    // A batch is complete only when it accounts for every supplied behavior,
    // not merely every finding.  A finding may contain several independently
    // governed behaviors.
    const coverage = `${item.findingId}\u0000${item.behavior}\u0000${item.ruleId}`;
    if (!finding || !rule || !finding.behaviors.includes(item.behavior) || seen.has(coverage))
      return {
        ok: false,
        reason: !finding || !rule ? 'unsupplied-reference' : 'duplicate-finding',
      };
    if (item.evidence.trim().length === 0) return { ok: false, reason: 'invalid-evidence' };
    // A positive match must point back into the supplied immutable rule text;
    // otherwise an invented or unrelated citation could manufacture authority.
    if (item.relation === 'matches' && !rule.passage.includes(item.evidence)) {
      return { ok: false, reason: 'unbound-evidence' };
    }
    seen.add(coverage);
    links.push({
      findingId: item.findingId,
      ruleId: item.ruleId,
      behavior: item.behavior,
      relation: item.relation,
      evidence: item.evidence,
    });
  }
  const expected = new Set(
    findings.flatMap((finding) =>
      finding.behaviors.flatMap((behavior) => rules.map((rule) => `${finding.id}\u0000${behavior}\u0000${rule.id}`)),
    ),
  );
  if (seen.size !== expected.size || [...expected].some((coverage) => !seen.has(coverage))) {
    return { ok: false, reason: 'missing-finding' };
  }
  return { ok: true, value: { version: PRD_POLICY_APPLICABILITY_VERSION, links } };
}

export const PRD_POLICY_APPLICABILITY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['version', 'links'],
  properties: {
    version: { const: PRD_POLICY_APPLICABILITY_VERSION },
    links: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['findingId', 'ruleId', 'behavior', 'relation', 'evidence'],
        properties: {
          findingId: { type: 'string' },
          ruleId: { type: 'string' },
          behavior: { type: 'string' },
          relation: { enum: ['matches', 'mismatch', 'uncertain'] },
          evidence: { type: 'string' },
        },
      },
    },
  },
} as const;
