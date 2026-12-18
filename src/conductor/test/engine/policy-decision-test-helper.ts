import { policyFindingIdentity } from '../../src/engine/accepted-widenings.js';
import type {
  AcceptedWideningDecision,
  AcceptedWideningDecisionInput,
  AcceptedWideningPolicyDecisionInput,
} from '../../src/engine/accepted-widenings.js';

export function isPolicyDecisionInput(
  input: AcceptedWideningDecisionInput,
): input is AcceptedWideningPolicyDecisionInput {
  return 'actor' in input && input.actor === 'policy';
}

export function recordedPolicyAwareDecision(
  input: AcceptedWideningDecisionInput,
  id: string,
  revision: number,
): AcceptedWideningDecision {
  return isPolicyDecisionInput(input)
    ? { ...input, id, revision, findingId: policyFindingIdentity(input.criterion, input.finding) }
    : { ...input, id, revision };
}
