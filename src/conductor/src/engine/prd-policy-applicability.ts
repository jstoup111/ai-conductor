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
/** Every supplied finding must occur exactly once and each link must name supplied facts. */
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
  const ruleIds = new Set(rules.map((rule) => rule.id));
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
      !['matches', 'mismatch', 'uncertain'].includes(String(item.relation))
    )
      return { ok: false, reason: 'invalid-link' };
    const finding = byFinding.get(item.findingId);
    if (!finding || !ruleIds.has(item.ruleId) || !finding.behaviors.includes(item.behavior) || seen.has(item.findingId))
      return {
        ok: false,
        reason: !finding || !ruleIds.has(item.ruleId) ? 'unsupplied-reference' : 'duplicate-finding',
      };
    seen.add(item.findingId);
    links.push(item as unknown as PolicyApplicabilityLink);
  }
  if (seen.size !== findings.length) return { ok: false, reason: 'missing-finding' };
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
