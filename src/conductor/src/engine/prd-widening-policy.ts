import { normalizePolicyUnit } from './prd-policy-evidence.js';

export type PolicyRule = {
  readonly id: string;
  readonly kind: 'ceiling' | 'prohibition' | 'requirement' | 'permission' | 'unclassified';
  readonly subject: string;
  readonly scope: string;
  readonly passage: string;
  readonly limit?: number;
  readonly unit?: string;
  readonly supersedes?: string;
};
export interface PolicyFinding {
  readonly subject: string;
  readonly behaviors: readonly string[];
  readonly scope: string;
  readonly proposed?: number;
  readonly unit?: string;
  readonly removal?: boolean;
}
export type PolicyEvaluation =
  | {
      readonly kind: 'accept' | 'refuse';
      readonly rule: PolicyRule;
      readonly rationale: string;
      readonly scope: string;
    }
  | { readonly kind: 'pending'; readonly reason: string };

/**
 * A ceiling is a qualified negative, not a blanket prohibition.
 *
 * Classification fails closed: wording is open-ended, so a clause carrying a
 * negation or a quantity that the recognized forms above do not cover is never
 * read as a grant. It stays `unclassified`, which can block but never authorize
 * an automatic acceptance.
 */
export function classifyPrdPolicyClause(passage: string): PolicyRule['kind'] {
  // Test qualified negatives before general prohibitions: "may not exceed"
  // constrains a quantity, it does not prohibit the behavior altogether.
  if (/\b(?:must|shall|may)\s+not\s+exceed\b|\bmay\b(?:(?![.;\n]).)*?\bup\s+to\s+\d+\b|\bmaximum\b/i.test(passage))
    return 'ceiling';
  if (/\b(prohibited|shall not|must not|may not|must never)\b|\b(?:not permitted|not allowed)\b/i.test(passage))
    return 'prohibition';
  if (/\b(not|never|no|nor|cannot|without)\b|n't\b|\d/i.test(passage)) return 'unclassified';
  if (/\b(must|shall)\b/i.test(passage)) return 'requirement';
  if (/\b(may|permitted|allowed)\b/i.test(passage)) return 'permission';
  return 'requirement';
}
/** Deterministic policy layer: absence, ambiguity, and cross-unit comparison stay with the operator. */
export function evaluatePrdWideningPolicy(finding: PolicyFinding, rules: readonly PolicyRule[]): PolicyEvaluation {
  // A finding may describe more than its headline subject.  Rules governing a
  // named behavior are just as applicable as rules governing the headline;
  // otherwise a secondary prohibition could be silently discarded.
  const subjects = new Set([finding.subject, ...finding.behaviors]);
  const applicable = rules.filter(
    (rule) =>
      subjects.has(rule.subject) &&
      rule.scope === finding.scope &&
      !rules.some((other) => other.supersedes === rule.id),
  );
  if (!applicable.length) return { kind: 'pending', reason: 'No applicable explicit policy rule.' };
  const findingUnit = normalizePolicyUnit(finding.unit);
  const allCeilings = applicable.filter(
    (rule) => rule.kind === 'ceiling' && rule.limit !== undefined && normalizePolicyUnit(rule.unit) !== undefined,
  );
  const conflicting = [...new Set(allCeilings.map((rule) => normalizePolicyUnit(rule.unit)!))]
    .map((unit) => allCeilings.filter((rule) => normalizePolicyUnit(rule.unit) === unit))
    .find((group) => new Set(group.map((rule) => rule.limit)).size > 1);
  if (conflicting)
    return {
      kind: 'pending',
      reason: `Conflicting ceilings: ${conflicting.map((rule) => `${rule.limit} ${normalizePolicyUnit(rule.unit)}`).join(' and ')}.`,
    };
  const ceilings = allCeilings.filter((rule) => normalizePolicyUnit(rule.unit) === findingUnit);
  const ceiling = ceilings[0];
  if (ceiling && finding.proposed !== undefined && finding.proposed > ceiling.limit!)
    return {
      kind: 'refuse',
      rule: ceiling,
      scope: ceiling.scope,
      rationale: `Proposed ${finding.proposed} ${findingUnit} exceeds governing ${ceiling.limit} ${normalizePolicyUnit(ceiling.unit)}: ${ceiling.passage}`,
    };
  const contradiction = applicable.find(
    (rule) =>
      (rule.kind === 'prohibition' && finding.behaviors.some((behavior) => behavior === rule.subject)) ||
      (rule.kind === 'requirement' && finding.removal),
  );
  if (contradiction)
    return {
      kind: 'refuse',
      rule: contradiction,
      scope: contradiction.scope,
      rationale: `${contradiction.passage}; finding contradicts the named behavior.`,
    };
  // Acceptance needs every applicable clause understood. An unclassified
  // clause, or a ceiling whose proposed quantity is unknown, might forbid this
  // widening, so the decision stays with the operator.
  const unclassified = applicable.find((rule) => rule.kind === 'unclassified');
  if (unclassified)
    return { kind: 'pending', reason: `Policy clause could not be classified: ${unclassified.passage}` };
  if (allCeilings.length > 0 && finding.proposed === undefined)
    return { kind: 'pending', reason: 'A governing ceiling applies but the proposed quantity is unknown.' };
  const permissions = applicable.filter((rule) => rule.kind === 'permission');
  if (
    finding.behaviors.length > 0 &&
    permissions.length &&
    finding.behaviors.every((behavior) =>
      permissions.some((rule) => rule.subject === behavior && rule.scope === finding.scope),
    )
  ) {
    const rule = permissions[0];
    return { kind: 'accept', rule, scope: rule.scope, rationale: rule.passage };
  }
  return { kind: 'pending', reason: 'No affirmative permission covers the entire finding.' };
}
