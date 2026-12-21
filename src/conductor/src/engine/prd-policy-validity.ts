/** Trusted witnesses are supplied by the routing boundary, never by a candidate diff. */
export interface PolicyValidityWitness {
  readonly name: string;
  readonly verified: boolean;
}
export interface PolicyGrantValidityInput {
  readonly revision: string;
  readonly now: Date;
  readonly expiresAt?: string;
  readonly supersededBy?: string;
  readonly endsWhenAll?: readonly string[];
  readonly unverifiableLifetime?: string;
  readonly witnesses?: readonly PolicyValidityWitness[];
  readonly approvalHistoryVerified: boolean;
}
export type PolicyGrantValidity =
  | { readonly kind: 'valid' }
  | { readonly kind: 'expired'; readonly reason: string }
  | { readonly kind: 'superseded'; readonly revision: string }
  | { readonly kind: 'unresolved'; readonly missing: readonly string[] };

/** Fail closed when an expiry predicate or the approval history cannot be witnessed. */
export function evaluatePolicyGrantValidity(input: PolicyGrantValidityInput): PolicyGrantValidity {
  const missing: string[] = [];
  if (!input.approvalHistoryVerified) missing.push('approval history');
  if (input.unverifiableLifetime) missing.push(`verifiable lifetime condition: ${input.unverifiableLifetime}`);
  if (input.endsWhenAll && input.endsWhenAll.length === 0)
    return { kind: 'unresolved', missing: ['non-empty completion predicates'] };
  if (input.endsWhenAll)
    for (const name of input.endsWhenAll) {
      const witness = input.witnesses?.find((candidate) => candidate.name === name);
      if (!witness) missing.push(`completion witness: ${name}`);
    }
  if (missing.length) return { kind: 'unresolved', missing };
  if (input.supersededBy) return { kind: 'superseded', revision: input.supersededBy };
  if (input.expiresAt) {
    const end = Date.parse(input.expiresAt);
    if (!Number.isFinite(end)) return { kind: 'unresolved', missing: ['verifiable expiry date'] };
    if (input.now.getTime() >= end) return { kind: 'expired', reason: `expired at ${input.expiresAt}` };
  }
  if (
    input.endsWhenAll &&
    input.endsWhenAll.every((name) => input.witnesses!.some((w) => w.name === name && w.verified))
  ) {
    return { kind: 'expired', reason: `ended when ${input.endsWhenAll.join(' and ')} passed` };
  }
  return { kind: 'valid' };
}
