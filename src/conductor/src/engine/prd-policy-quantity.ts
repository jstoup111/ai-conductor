import { normalizePolicyUnit } from './prd-policy-evidence.js';

/**
 * Extract one unambiguous proposed setting value from reviewer evidence.
 *
 * A before/after description commonly contains both values. Its destination
 * ("to 20 tasks") is the proposed value; treating both as an ambiguity would
 * make a verified ceiling silently inapplicable. Conversely, values outside
 * the matched setting are deliberately ignored rather than compared.
 */
export function extractProposedPolicyQuantity(
  text: string,
  subject?: string,
): { proposed: number; unit: string } | undefined {
  const subjectText = subject?.trim().toLowerCase();
  // Applicability selects a behavior, not an entire reviewer finding.  A
  // compound finding can carry unrelated quantities, so isolate the one
  // fragment which names the matched behavior.  More than one matching
  // fragment is ambiguous and must remain pending.
  const fragments = text
    .split(/\s*(?:;|\band\b)\s*/i)
    .map((fragment) => fragment.trim())
    .filter(Boolean);
  const matched = subjectText
    ? fragments.filter((fragment) => fragment.toLowerCase().includes(subjectText))
    : fragments;
  if (matched.length !== 1) return undefined;
  const scope = matched[0];
  if (!scope) return undefined;
  const values = [...scope.matchAll(/(?<![\d.])(\d+)(?!\.\d)(?:\s*-\s*|\s+)(tasks?|minutes?|hours?|items?)\b/gi)]
    .map((match) => ({ proposed: Number(match[1]), unit: normalizePolicyUnit(match[2]) }))
    .filter((value): value is { proposed: number; unit: string } => value.unit !== undefined);
  const unique = values.filter(
    (value, index) =>
      values.findIndex((other) => other.proposed === value.proposed && other.unit === value.unit) === index,
  );
  const destinations = [
    ...scope.matchAll(/\b(?:to|into)\s+(?<![\d.])(\d+)(?!\.\d)(?:\s*-\s*|\s+)(tasks?|minutes?|hours?|items?)\b/gi),
  ]
    .map((match) => ({ proposed: Number(match[1]), unit: normalizePolicyUnit(match[2]) }))
    .filter((value): value is { proposed: number; unit: string } => value.unit !== undefined)
    .filter(
      (value, index, all) =>
        all.findIndex((other) => other.proposed === value.proposed && other.unit === value.unit) === index,
    );
  const sources = [
    ...scope.matchAll(/\bfrom\s+(?<![\d.])(\d+)(?!\.\d)(?:\s*-\s*|\s+)(tasks?|minutes?|hours?|items?)\b/gi),
  ]
    .map((match) => ({ proposed: Number(match[1]), unit: normalizePolicyUnit(match[2]) }))
    .filter((value): value is { proposed: number; unit: string } => value.unit !== undefined);
  if (
    destinations.length === 1 &&
    unique.every(
      (value) =>
        (value.proposed === destinations[0].proposed && value.unit === destinations[0].unit) ||
        sources.some((source) => source.proposed === value.proposed && source.unit === value.unit),
    )
  )
    return destinations[0];
  return unique.length === 1 ? unique[0] : undefined;
}
