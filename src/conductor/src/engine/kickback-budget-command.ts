import { isAcceptableOperatorRationale } from './cli-operator-authority.js';
import { parseChildId } from './child-context.js';

/** Gates accepted by `kickback-budget raise|reset --gate`. */
export const KICKBACK_BUDGET_GATES = ['build_review', 'prd_audit', 'architecture_review_as_built', 'restack'] as const;

const ACTIONS = ['inspect', 'raise', 'reset'] as const;
const FLAGS = ['--feature', '--child', '--gate', '--by', '--rationale', '--format'] as const;
const ACTION_FLAGS: Record<KickbackBudgetDispatch['action'], readonly string[]> = {
  inspect: ['--feature', '--child', '--format'],
  raise: FLAGS,
  reset: ['--feature', '--child', '--gate', '--rationale', '--format'],
};

export interface KickbackBudgetDispatch {
  kind: 'kickback-budget';
  action: 'inspect' | 'raise' | 'reset';
  feature: string;
  child?: string;
  gate?: string;
  by?: number;
  rationale?: string;
  format: 'human' | 'json';
}

/** Parse the explicit operator budget-recovery command without booting the pipeline. */
export function detectKickbackBudgetCommand(
  argv: string[],
  reportInvalid?: (message: string) => void,
): KickbackBudgetDispatch | null {
  if (argv[2] !== 'kickback-budget') return null;
  const actionToken = argv[3];
  if (actionToken === undefined) {
    reportInvalid?.('kickback-budget: missing action; expected inspect, raise, or reset.');
    return null;
  }
  if (!(ACTIONS as readonly string[]).includes(actionToken)) {
    reportInvalid?.(
      `kickback-budget: unknown action ${JSON.stringify(actionToken)}; expected inspect, raise, or reset.`,
    );
    return null;
  }
  const action = actionToken as KickbackBudgetDispatch['action'];
  const values = new Map<string, string>();
  for (let i = 4; i < argv.length; i += 2) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (!flag?.startsWith('--')) {
      reportInvalid?.(`kickback-budget: unexpected argument ${JSON.stringify(flag)}.`);
      return null;
    }
    if (!(FLAGS as readonly string[]).includes(flag)) {
      reportInvalid?.(`kickback-budget: unknown option ${flag}.`);
      return null;
    }
    if (!ACTION_FLAGS[action].includes(flag)) {
      const support = flag === '--gate' ? 'raise and reset' : flag === '--by' ? 'raise' : ACTIONS.join(', ');
      reportInvalid?.(`kickback-budget: ${flag} is only supported for ${support}.`);
      return null;
    }
    if (values.has(flag)) {
      reportInvalid?.(`kickback-budget: repeated option ${flag}.`);
      return null;
    }
    if (value === undefined || (flag !== '--rationale' && value.startsWith('--'))) {
      reportInvalid?.(`kickback-budget: missing value for ${flag}.`);
      return null;
    }
    values.set(flag, value);
  }
  const feature = values.get('--feature');
  const format = values.get('--format') ?? 'human';
  if (!feature) {
    reportInvalid?.('kickback-budget: missing required --feature.');
    return null;
  }
  if (feature.includes('/') || feature === '.' || feature === '..') {
    reportInvalid?.('kickback-budget: invalid --feature; it must name one feature worktree.');
    return null;
  }
  if (format !== 'human' && format !== 'json') {
    reportInvalid?.('kickback-budget: invalid --format; expected human or json.');
    return null;
  }
  const child = values.get('--child');
  if (child !== undefined && parseChildId(child) === undefined) {
    reportInvalid?.('kickback-budget: invalid --child; expected an integer from 1 to 9.');
    return null;
  }
  if (action === 'inspect') {
    return { kind: 'kickback-budget', action, feature, format, ...(child === undefined ? {} : { child }) };
  }
  const gate = values.get('--gate');
  const rationale = values.get('--rationale');
  if (!gate) {
    reportInvalid?.('kickback-budget: missing required --gate.');
    return null;
  }
  if (!(KICKBACK_BUDGET_GATES as readonly string[]).includes(gate)) {
    reportInvalid?.(`kickback-budget: invalid --gate ${JSON.stringify(gate)}.`);
    return null;
  }
  if (!rationale) {
    reportInvalid?.('kickback-budget: missing required --rationale.');
    return null;
  }
  if (!isAcceptableOperatorRationale(rationale)) {
    reportInvalid?.('kickback-budget: invalid --rationale; it must be non-empty and at most 2000 bytes.');
    return null;
  }
  if (gate === 'restack' && child === undefined) {
    reportInvalid?.('kickback-budget: missing required --child for --gate restack.');
    return null;
  }
  if (action === 'raise') {
    const rawBy = values.get('--by');
    if (!rawBy) {
      reportInvalid?.('kickback-budget: missing required --by.');
      return null;
    }
    const by = Number(rawBy);
    if (!Number.isSafeInteger(by) || by <= 0) {
      reportInvalid?.('kickback-budget: invalid --by; expected a positive safe integer.');
      return null;
    }
    return {
      kind: 'kickback-budget',
      action,
      feature,
      gate,
      by,
      rationale,
      format,
      ...(child === undefined ? {} : { child }),
    };
  }
  return {
    kind: 'kickback-budget',
    action,
    feature,
    gate,
    rationale,
    format,
    ...(child === undefined ? {} : { child }),
  };
}
