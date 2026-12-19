import { isAcceptableOperatorRationale, MAX_OPERATOR_RATIONALE_BYTES } from './cli-operator-authority.js';
import { MAX_CHILD_ID, parseChildId, type ChildId } from './child-context.js';

/** Gates accepted by `kickback-budget raise|reset --gate`. */
export const KICKBACK_BUDGET_GATES = ['build_review', 'prd_audit', 'architecture_review_as_built', 'restack'] as const;

export const KICKBACK_BUDGET_ACTIONS = ['inspect', 'raise', 'reset'] as const;
const FLAGS = ['--feature', '--child', '--gate', '--by', '--rationale', '--format'] as const;
export const KICKBACK_BUDGET_ACTION_FLAGS: Record<KickbackBudgetDispatch['action'], readonly string[]> = {
  inspect: ['--feature', '--child', '--format'],
  raise: FLAGS,
  reset: ['--feature', '--child', '--gate', '--rationale', '--format'],
};

export function kickbackBudgetActionsForFlag(flag: string): KickbackBudgetDispatch['action'][] {
  return KICKBACK_BUDGET_ACTIONS.filter((action) => KICKBACK_BUDGET_ACTION_FLAGS[action].includes(flag));
}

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

export type KickbackBudgetSyntaxError =
  | { kind: 'missing-gate' }
  | { kind: 'invalid-gate'; raw: string }
  | { kind: 'missing-rationale' }
  | { kind: 'invalid-rationale' }
  | { kind: 'invalid-child'; raw: string }
  | { kind: 'restack-child-required' };

export type KickbackBudgetSyntax =
  | { ok: true; child?: ChildId; gate?: (typeof KICKBACK_BUDGET_GATES)[number]; rationale?: string }
  | { ok: false; error: KickbackBudgetSyntaxError };

/** Validate the value syntax shared by the pre-dispatch detector and dispatcher. */
export function validateKickbackBudgetSyntax(
  command: Pick<KickbackBudgetDispatch, 'action' | 'child' | 'gate' | 'rationale'>,
): KickbackBudgetSyntax {
  const child = command.child === undefined ? undefined : parseChildId(command.child);
  if (command.child !== undefined && child === undefined)
    return { ok: false, error: { kind: 'invalid-child', raw: command.child } };
  if (command.action === 'inspect') return { ok: true, ...(child === undefined ? {} : { child }) };
  if (!command.gate) return { ok: false, error: { kind: 'missing-gate' } };
  if (!(KICKBACK_BUDGET_GATES as readonly string[]).includes(command.gate))
    return { ok: false, error: { kind: 'invalid-gate', raw: command.gate } };
  if (!command.rationale) return { ok: false, error: { kind: 'missing-rationale' } };
  if (!isAcceptableOperatorRationale(command.rationale)) return { ok: false, error: { kind: 'invalid-rationale' } };
  if (command.gate === 'restack' && child === undefined)
    return { ok: false, error: { kind: 'restack-child-required' } };
  return {
    ok: true,
    gate: command.gate as (typeof KICKBACK_BUDGET_GATES)[number],
    rationale: command.rationale.trim(),
    ...(child === undefined ? {} : { child }),
  };
}

function reportSyntaxError(
  error: KickbackBudgetSyntaxError,
  reportInvalid: ((message: string) => void) | undefined,
): void {
  if (error.kind === 'invalid-child')
    reportInvalid?.(`kickback-budget: invalid --child; expected an integer from 1 to ${MAX_CHILD_ID}.`);
  else if (error.kind === 'missing-gate') reportInvalid?.('kickback-budget: missing required --gate.');
  else if (error.kind === 'invalid-gate')
    reportInvalid?.(`kickback-budget: invalid --gate ${JSON.stringify(error.raw)}.`);
  else if (error.kind === 'missing-rationale') reportInvalid?.('kickback-budget: missing required --rationale.');
  else if (error.kind === 'invalid-rationale')
    reportInvalid?.(
      `kickback-budget: invalid --rationale; it must be non-empty and at most ${MAX_OPERATOR_RATIONALE_BYTES} bytes.`,
    );
  else reportInvalid?.('kickback-budget: missing required --child for --gate restack.');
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
  if (!(KICKBACK_BUDGET_ACTIONS as readonly string[]).includes(actionToken)) {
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
    if (!KICKBACK_BUDGET_ACTION_FLAGS[action].includes(flag)) {
      const support = kickbackBudgetActionsForFlag(flag).join(' and ');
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
  if (action === 'inspect') {
    const syntax = validateKickbackBudgetSyntax({ action, child });
    if (!syntax.ok) {
      reportSyntaxError(syntax.error, reportInvalid);
      return null;
    }
    return { kind: 'kickback-budget', action, feature, format, ...(child === undefined ? {} : { child }) };
  }
  const gate = values.get('--gate');
  const rationale = values.get('--rationale');
  const syntax = validateKickbackBudgetSyntax({ action, child, gate, rationale });
  if (!syntax.ok) {
    reportSyntaxError(syntax.error, reportInvalid);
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
